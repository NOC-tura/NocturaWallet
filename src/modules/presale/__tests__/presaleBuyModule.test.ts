// presale-buy-resend: every bounded call ends after at most 60 ms in this suite (the real bounds are asserted in 1h)
jest.mock('../../solana/withTimeout', () => {
  const actual = jest.requireActual('../../solana/withTimeout') as typeof import('../../solana/withTimeout');
  return {...actual, withTimeout: <T,>(p: Promise<T>, ms: number, label?: string) => actual.withTimeout(p, Math.min(ms, 60), label)};
});
import {PublicKey, SystemProgram} from '@solana/web3.js';
import {
  derivePresalePdas,
  buildSolPurchaseInstruction,
  estimateNocForSol,
  MIN_PURCHASE_USD,
  MAX_PURCHASE_USD,
} from '../presaleBuyModule';
import {PROGRAM_ID, ADMIN_ADDRESS, SOL_TREASURY, PYTH_SOL_USD_ACCOUNT} from '../../../constants/programs';

const USER = new PublicKey('KnZ5bRuaCb3JEAYgt9CJ69eWQ7i5dp5cASbTmLj39qr');
const PROGRAM = new PublicKey(PROGRAM_ID);

describe('derivePresalePdas', () => {
  it('derives config from ADMIN, user/allocation from the buyer, referrer from default', () => {
    const pdas = derivePresalePdas(USER);
    const [config] = PublicKey.findProgramAddressSync([Buffer.from('config'), new PublicKey(ADMIN_ADDRESS).toBytes()], PROGRAM);
    const [userAccount] = PublicKey.findProgramAddressSync([Buffer.from('user'), USER.toBytes()], PROGRAM);
    const [userAllocation] = PublicKey.findProgramAddressSync([Buffer.from('allocation'), USER.toBytes()], PROGRAM);
    const [referrer] = PublicKey.findProgramAddressSync([Buffer.from('allocation'), PublicKey.default.toBytes()], PROGRAM);
    expect(pdas.config.toBase58()).toBe(config.toBase58());
    expect(pdas.userAccount.toBase58()).toBe(userAccount.toBase58());
    expect(pdas.userAllocation.toBase58()).toBe(userAllocation.toBase58());
    expect(pdas.referrerAllocation.toBase58()).toBe(referrer.toBase58());
  });
});

const TREASURY = new PublicKey('6Zia7b1b3NTFMQ8Kd588m8GJioMhY3YLbtcLwbB5o6Vd');

describe('buildSolPurchaseInstruction', () => {
  it('encodes the discriminator + u64-LE lamports and orders the 8 accounts', () => {
    const lamports = 2_000_000_000n; // 2 SOL
    const {referrerAllocation} = derivePresalePdas(USER);
    const ix = buildSolPurchaseInstruction(USER, lamports, referrerAllocation, TREASURY);
    // data: 8-byte discriminator + 8-byte u64 LE
    expect([...ix.data.subarray(0, 8)]).toEqual([161, 153, 65, 238, 160, 236, 43, 165]);
    // 2_000_000_000 = 0x7735_9400 → LE bytes
    expect([...ix.data.subarray(8, 16)]).toEqual([0x00, 0x94, 0x35, 0x77, 0x00, 0x00, 0x00, 0x00]);
    expect(ix.data.length).toBe(16);
    expect(ix.programId.toBase58()).toBe(PROGRAM_ID);
    const pdas = derivePresalePdas(USER);
    const expected = [
      [pdas.config.toBase58(), false, true],
      [pdas.userAccount.toBase58(), false, true],
      [pdas.userAllocation.toBase58(), false, true],
      [pdas.referrerAllocation.toBase58(), false, true],
      [PYTH_SOL_USD_ACCOUNT, false, false],
      [USER.toBase58(), true, true],
      [SOL_TREASURY, false, true],
      [SystemProgram.programId.toBase58(), false, false],
    ];
    expect(ix.keys.map(k => [k.pubkey.toBase58(), k.isSigner, k.isWritable])).toEqual(expected);
  });

  it('rejects a lamports value out of u64 range', () => {
    const {referrerAllocation} = derivePresalePdas(USER);
    expect(() => buildSolPurchaseInstruction(USER, -1n, referrerAllocation, TREASURY)).toThrow();
    expect(() => buildSolPurchaseInstruction(USER, 2n ** 64n, referrerAllocation, TREASURY)).toThrow();
  });
});

describe('estimateNocForSol', () => {
  it('computes NOC = sol*usd/stagePrice', () => {
    expect(estimateNocForSol(2, 150, 0.1501)).toBeCloseTo(1998.667, 2);
    expect(estimateNocForSol(1, 150, 0)).toBe(0);
  });
  it('MIN_PURCHASE_USD is $10 and MAX_PURCHASE_USD is $50,000', () => {
    expect(MIN_PURCHASE_USD).toBe(10);
    expect(MAX_PURCHASE_USD).toBe(50_000);
  });
});

import {VersionedTransaction} from '@solana/web3.js';
import {buildSolPurchaseTx} from '../presaleBuyModule';
import * as connectionMod from '../../solana/connection';
import * as presaleBuyModuleForTreasury from '../presaleBuyModule';
import {useReferralCaptureStore as referralStoreForBuildTests} from '../../../store/zustand/referralCaptureStore';

describe('buildSolPurchaseTx', () => {
  it('builds a VersionedTransaction with the purchase instruction and the user as payer', async () => {
    referralStoreForBuildTests.getState().clearCapturedReferrer();
    jest.spyOn(presaleBuyModuleForTreasury, 'fetchTreasury').mockResolvedValue(TREASURY);
    jest.spyOn(connectionMod, 'getConnection').mockReturnValue({
      getLatestBlockhash: async () => ({blockhash: '11111111111111111111111111111111', lastValidBlockHeight: 1}),
      // resolveReferrer (no captured referrer) reads the allocation account.
      getAccountInfo: async () => null,
    } as never);
    const tx = await buildSolPurchaseTx(USER, 2_000_000_000n);
    expect(tx).toBeInstanceOf(VersionedTransaction);
    // payer is the first static account key
    expect(tx.message.staticAccountKeys[0].toBase58()).toBe(USER.toBase58());
  });
});

import {buildStablecoinPurchaseInstruction, estimateNocForUsd} from '../presaleBuyModule';
import {USDC_MINT, USDT_MINT} from '../../tokens/coreTokens';
import {findAssociatedTokenAddress} from '../../solana/transactionBuilder';

const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const ADMIN = new PublicKey(ADMIN_ADDRESS);

describe('buildStablecoinPurchaseInstruction', () => {
  // The destination test lives in core/presale/__tests__/buyInstructions.test.ts, not
  // here: __mocks__/@solana/web3.js stubs findProgramAddressSync on the first 16 bytes of
  // the seed, so the treasury's ATA and the admin's ATA are the SAME value in this suite.
  // A test written here would be green and empty — which is how the regression survived.

  it.each([
    ['USDC', USDC_MINT, [150, 34, 181, 239, 229, 123, 187, 128]],
    ['USDT', USDT_MINT, [209, 3, 170, 172, 219, 182, 149, 89]],
  ] as const)('builds the %s instruction with the right disc, amount, and 10 accounts', (token, mint, disc) => {
    const amount = 25_000_000n; // 25 USDC/USDT (6 dp)
    const {referrerAllocation} = derivePresalePdas(USER);
    const ix = buildStablecoinPurchaseInstruction(USER, token, amount, referrerAllocation, TREASURY, findAssociatedTokenAddress(USER, new PublicKey(mint)));
    expect([...ix.data.subarray(0, 8)]).toEqual(disc);
    // 25_000_000 = 0x017D7840 → LE
    expect([...ix.data.subarray(8, 16)]).toEqual([0x40, 0x78, 0x7d, 0x01, 0x00, 0x00, 0x00, 0x00]);
    expect(ix.data.length).toBe(16);
    expect(ix.programId.toBase58()).toBe(PROGRAM_ID);
    const pdas = derivePresalePdas(USER);
    const userAta = findAssociatedTokenAddress(USER, new PublicKey(mint)).toBase58();
    const adminAta = findAssociatedTokenAddress(ADMIN, new PublicKey(mint)).toBase58();
    const expected = [
      [pdas.config.toBase58(), false, true],
      [pdas.userAccount.toBase58(), false, true],
      [pdas.userAllocation.toBase58(), false, true],
      [pdas.referrerAllocation.toBase58(), false, true],
      [userAta, false, true],
      [adminAta, false, true],
      [mint, false, false],
      [USER.toBase58(), true, true],
      [TOKEN_PROGRAM, false, false],
      [SystemProgram.programId.toBase58(), false, false],
    ];
    expect(ix.keys.map(k => [k.pubkey.toBase58(), k.isSigner, k.isWritable])).toEqual(expected);
  });
});

describe('estimateNocForUsd', () => {
  it('computes NOC = usd/stagePrice (stablecoin is 1:1 USD)', () => {
    expect(estimateNocForUsd(40, 0.1501)).toBeCloseTo(266.489, 2);
    expect(estimateNocForUsd(10, 0)).toBe(0);
  });
});

import {buildStablecoinPurchaseTx} from '../presaleBuyModule';

describe('buildStablecoinPurchaseTx', () => {
  it('builds a VersionedTransaction with the user as payer', async () => {
    referralStoreForBuildTests.getState().clearCapturedReferrer();
    jest.spyOn(presaleBuyModuleForTreasury, 'fetchTreasury').mockResolvedValue(TREASURY);
    jest.spyOn(connectionMod, 'getConnection').mockReturnValue({
      getLatestBlockhash: async () => ({blockhash: '11111111111111111111111111111111', lastValidBlockHeight: 1}),
      getAccountInfo: async () => null,
    } as never);
    const tx = await buildStablecoinPurchaseTx(USER, 'USDC', 25_000_000n);
    expect(tx.message.staticAccountKeys[0].toBase58()).toBe(USER.toBase58());
  });
});

import {fetchOnChainAllocation} from '../presaleBuyModule';

function allocBufferWithOwner(total: bigint, owner: Uint8Array): Buffer {
  const buf = Buffer.alloc(117);
  buf.set(owner, 8);
  let rem = total;
  for (let i = 0; i < 8; i++) {
    buf[40 + i] = Number(rem & 0xffn);
    rem >>= 8n;
  }
  return buf;
}

describe('fetchOnChainAllocation', () => {
  it('cannot decode under this mock, and that is a property OF THE MOCK', () => {
    // A tripwire, not a comment. __mocks__/@solana/web3.js.ts gives a PublicKey built
    // from a base58 STRING 32 zero bytes, and one built from BYTES a synthetic
    // "mock-pubkey-…" base58. The two can therefore never compare equal, so the
    // positional control in core/presale/allocation.ts — which checks that the pubkey
    // at offset 8 is the user this PDA was derived from — can never pass here.
    //
    // That is why the decode itself is tested in core/presale/__tests__/allocation.test.ts,
    // which runs under vitest against the REAL @solana/web3.js. This is the same
    // blindness that once hid the treasury-ATA bug behind 1219 green tests.
    //
    // When someone fixes the mock, this test fails and sends them here.
    expect(new PublicKey('KnZ5bRuaCb3JEAYgt9CJ69eWQ7i5dp5cASbTmLj39qr').toBytes()).toEqual(
      new Uint8Array(32).fill(0),
    );
    expect(new PublicKey(new Uint8Array(32).fill(7)).toBase58()).toMatch(/^mock-pubkey-/);
  });

  it('propagates the layout control instead of swallowing it at the module boundary', async () => {
    // The wrapper must not turn a throw into a number. usePresaleSync catches it and
    // falls back to the coordinator's sum, which is a decision made there, in the open.
    jest.spyOn(presaleBuyModuleForTreasury, 'fetchTreasury').mockResolvedValue(TREASURY);
    jest.spyOn(connectionMod, 'getConnection').mockReturnValue({
      getAccountInfo: async () => ({data: allocBufferWithOwner(697401732177n, new Uint8Array(32))}),
    } as never);
    await expect(fetchOnChainAllocation(USER)).rejects.toThrow(/Allocation layout check failed/);
  });

  it('returns 0 / exists:false when the allocation account does not exist', async () => {
    // Reached before the control, so this one still measures something here: absence is
    // reported as absence rather than as a zero allocation.
    jest.spyOn(presaleBuyModuleForTreasury, 'fetchTreasury').mockResolvedValue(TREASURY);
    jest.spyOn(connectionMod, 'getConnection').mockReturnValue({
      getAccountInfo: async () => null,
    } as never);
    const r = await fetchOnChainAllocation(USER);
    expect(r).toEqual({totalTokensBase: '0', referralBonusBase: null, exists: false});
  });
});

import {fetchTgeTimestamp} from '../presaleBuyModule';

function configBufferWithTge(tge: bigint): Buffer {
  // Config account: tge_timestamp is an i64 LE at byte offset 201.
  const buf = Buffer.alloc(209);
  let rem = tge;
  for (let i = 0; i < 8; i++) {
    buf[201 + i] = Number(rem & 0xffn);
    rem >>= 8n;
  }
  return buf;
}

describe('fetchTgeTimestamp', () => {
  it('decodes tge_timestamp (i64 LE at offset 201) from the config account', async () => {
    jest.spyOn(presaleBuyModuleForTreasury, 'fetchTreasury').mockResolvedValue(TREASURY);
    jest.spyOn(connectionMod, 'getConnection').mockReturnValue({
      getAccountInfo: async () => ({data: configBufferWithTge(1893456000n)}),
    } as never);
    expect(await fetchTgeTimestamp()).toBe(1893456000);
  });

  it('returns null when the config account does not exist', async () => {
    jest.spyOn(presaleBuyModuleForTreasury, 'fetchTreasury').mockResolvedValue(TREASURY);
    jest.spyOn(connectionMod, 'getConnection').mockReturnValue({
      getAccountInfo: async () => null,
    } as never);
    expect(await fetchTgeTimestamp()).toBeNull();
  });

  it('returns null when the account data is too short', async () => {
    jest.spyOn(presaleBuyModuleForTreasury, 'fetchTreasury').mockResolvedValue(TREASURY);
    jest.spyOn(connectionMod, 'getConnection').mockReturnValue({
      getAccountInfo: async () => ({data: Buffer.alloc(208)}),
    } as never);
    expect(await fetchTgeTimestamp()).toBeNull();
  });
});

// ===========================================================================
// Task 3: register_referrer ix + allocation read + resolveReferrer
// ===========================================================================

import {
  buildRegisterReferrerInstruction,
  REGISTER_REFERRER_DISCRIMINATOR,
  fetchAllocationRef,
  resolveReferrer,
} from '../presaleBuyModule';
import * as presaleBuyModule from '../presaleBuyModule';

// A referral wallet whose bytes are meaningful (not the all-zero bytes a
// string-constructed PublicKey carries in the mock), so we can assert that the
// register instruction actually serializes the 32 referrer bytes.
const REF_BYTES = new Uint8Array(32).map((_, i) => (i * 7 + 3) & 0xff);
const REF = new PublicKey(REF_BYTES);
const REF_B58 = REF.toBase58();

// A REAL base58 address for resolveReferrer's `capturedReferrer` arg — the
// validity check (captureIsValid / parseReferralInput) base58-decodes the
// captured string and asserts 32 bytes, so it must be a genuine pubkey string
// (REF_B58 above is the mock's `mock-pubkey-…` placeholder, not valid base58).
const CAPTURED_REF = '6Zia7b1b3NTFMQ8Kd588m8GJioMhY3YLbtcLwbB5o6Vd';

/**
 * Craft a 117-byte PresaleAllocation buffer with purchase_count (u32 LE @56)
 * and an optional referrer pubkey (32 bytes @84).
 */
function allocBuffer(purchaseCount: number, referrer: PublicKey | null): Buffer {
  const buf = Buffer.alloc(117);
  buf[56] = purchaseCount & 0xff;
  buf[57] = (purchaseCount >>> 8) & 0xff;
  buf[58] = (purchaseCount >>> 16) & 0xff;
  buf[59] = (purchaseCount >>> 24) & 0xff;
  if (referrer) {
    Buffer.from(referrer.toBytes()).copy(buf, 84);
  }
  return buf;
}

describe('buildRegisterReferrerInstruction', () => {
  it('encodes the disc + 32-byte referrer arg and orders the 4 accounts', () => {
    const ix = buildRegisterReferrerInstruction(USER, REF);
    expect(REGISTER_REFERRER_DISCRIMINATOR).toEqual([122, 229, 215, 169, 100, 145, 198, 120]);
    expect([...ix.data.subarray(0, 8)]).toEqual([122, 229, 215, 169, 100, 145, 198, 120]);
    expect([...ix.data.subarray(8, 40)]).toEqual([...REF.toBytes()]);
    expect(ix.data.length).toBe(40);
    expect(ix.programId.toBase58()).toBe(PROGRAM_ID);
    const pdas = derivePresalePdas(USER);
    const expected = [
      [pdas.userAccount.toBase58(), false, true],
      [pdas.userAllocation.toBase58(), false, true],
      [USER.toBase58(), true, true],
      [SystemProgram.programId.toBase58(), false, false],
    ];
    expect(ix.keys.map(k => [k.pubkey.toBase58(), k.isSigner, k.isWritable])).toEqual(expected);
  });
});

describe('fetchAllocationRef', () => {
  it('decodes purchase_count (u32 LE @56) and referrer (@84) from the allocation', async () => {
    jest.spyOn(presaleBuyModuleForTreasury, 'fetchTreasury').mockResolvedValue(TREASURY);
    jest.spyOn(connectionMod, 'getConnection').mockReturnValue({
      getAccountInfo: async () => ({data: allocBuffer(1, REF)}),
    } as never);
    const r = await fetchAllocationRef(USER);
    expect(r).toEqual({exists: true, referrer: REF_B58, purchaseCount: 1});
  });

  it('returns referrer:null when the 32 referrer bytes are all zero', async () => {
    jest.spyOn(presaleBuyModuleForTreasury, 'fetchTreasury').mockResolvedValue(TREASURY);
    jest.spyOn(connectionMod, 'getConnection').mockReturnValue({
      getAccountInfo: async () => ({data: allocBuffer(3, null)}),
    } as never);
    const r = await fetchAllocationRef(USER);
    expect(r).toEqual({exists: true, referrer: null, purchaseCount: 3});
  });

  it('returns exists:false when no account / too-short data', async () => {
    jest.spyOn(presaleBuyModuleForTreasury, 'fetchTreasury').mockResolvedValue(TREASURY);
    jest.spyOn(connectionMod, 'getConnection').mockReturnValue({
      getAccountInfo: async () => null,
    } as never);
    expect(await fetchAllocationRef(USER)).toEqual({exists: false, referrer: null, purchaseCount: 0});

    jest.spyOn(presaleBuyModuleForTreasury, 'fetchTreasury').mockResolvedValue(TREASURY);
    jest.spyOn(connectionMod, 'getConnection').mockReturnValue({
      getAccountInfo: async () => ({data: Buffer.alloc(115)}),
    } as never);
    expect(await fetchAllocationRef(USER)).toEqual({exists: false, referrer: null, purchaseCount: 0});
  });
});

describe('resolveReferrer', () => {
  afterEach(() => jest.restoreAllMocks());

  it('no allocation + captured REF → registers REF; referrerAllocation == PDA(REF)', async () => {
    jest
      .spyOn(presaleBuyModule, 'fetchAllocationRef')
      .mockResolvedValue({exists: false, referrer: null, purchaseCount: 0});
    const r = await resolveReferrer(USER, CAPTURED_REF);
    const [pdaRef] = PublicKey.findProgramAddressSync(
      [Buffer.from('allocation'), new PublicKey(CAPTURED_REF).toBytes()],
      PROGRAM,
    );
    expect(r.registerReferrer?.toBase58()).toBe(CAPTURED_REF);
    expect(r.effectiveReferrerAddress).toBe(CAPTURED_REF);
    expect(r.referrerAllocation.toBase58()).toBe(pdaRef.toBase58());
    // CORRECTNESS INVARIANT: referrerAllocation is the PDA of the SAME key we register.
    const [pdaOfRegistered] = PublicKey.findProgramAddressSync(
      [Buffer.from('allocation'), r.registerReferrer!.toBytes()],
      PROGRAM,
    );
    expect(r.referrerAllocation.toBase58()).toBe(pdaOfRegistered.toBase58());
  });

  it('on-chain referrer R2 set → no register; referrerAllocation == PDA(R2); effective R2', async () => {
    const r2Bytes = new Uint8Array(32).map((_, i) => (i + 11) & 0xff);
    const R2 = new PublicKey(r2Bytes);
    jest
      .spyOn(presaleBuyModule, 'fetchAllocationRef')
      .mockResolvedValue({exists: true, referrer: R2.toBase58(), purchaseCount: 2});
    const r = await resolveReferrer(USER, CAPTURED_REF);
    const [pdaR2] = PublicKey.findProgramAddressSync(
      [Buffer.from('allocation'), new PublicKey(R2.toBase58()).toBytes()],
      PROGRAM,
    );
    expect(r.registerReferrer).toBeNull();
    expect(r.effectiveReferrerAddress).toBe(R2.toBase58());
    expect(r.referrerAllocation.toBase58()).toBe(pdaR2.toBase58());
  });

  it('purchase_count 1, captured REF, no on-chain → no register, effective null, PDA(default)', async () => {
    jest
      .spyOn(presaleBuyModule, 'fetchAllocationRef')
      .mockResolvedValue({exists: true, referrer: null, purchaseCount: 1});
    const r = await resolveReferrer(USER, CAPTURED_REF);
    const [pdaDefault] = PublicKey.findProgramAddressSync(
      [Buffer.from('allocation'), PublicKey.default.toBytes()],
      PROGRAM,
    );
    expect(r.registerReferrer).toBeNull();
    expect(r.effectiveReferrerAddress).toBeNull();
    expect(r.referrerAllocation.toBase58()).toBe(pdaDefault.toBase58());
  });

  it('captured == self → ignored (no register, effective null)', async () => {
    jest
      .spyOn(presaleBuyModule, 'fetchAllocationRef')
      .mockResolvedValue({exists: false, referrer: null, purchaseCount: 0});
    const r = await resolveReferrer(USER, USER.toBase58());
    expect(r.registerReferrer).toBeNull();
    expect(r.effectiveReferrerAddress).toBeNull();
  });

  it('captured junk → ignored (no register, effective null)', async () => {
    jest
      .spyOn(presaleBuyModule, 'fetchAllocationRef')
      .mockResolvedValue({exists: false, referrer: null, purchaseCount: 0});
    const r = await resolveReferrer(USER, 'not-a-real-address');
    expect(r.registerReferrer).toBeNull();
    expect(r.effectiveReferrerAddress).toBeNull();
  });
});

// ===========================================================================
// Task 4: bundle register_referrer + real referrer_allocation into the buy tx
// ===========================================================================

import {
  submitPresaleBuySol,
  submitPresaleBuyStablecoin,
} from '../presaleBuyModule';
import {useReferralCaptureStore} from '../../../store/zustand/referralCaptureStore';
import {base58} from '@scure/base';
import {estimatePriorityFee} from '../../solana/priorityFee';
import {maybeSentOf} from '../../solana/landedSignature';
import {PRE_SIGN_READ_TIMEOUT_MS, BROADCAST_TRY_TIMEOUT_MS} from '../presaleBuyModule';

// Stub the connection + signing dependencies the submit* path reaches into so we
// can build (and inspect) the tx without real RPC / keychain.
jest.mock('../../keychain/keychainModule', () => ({
  KeychainManager: jest.fn().mockImplementation(() => ({
    retrieveSeed: jest.fn().mockResolvedValue('test mnemonic'),
  })),
}));
jest.mock('../../keyDerivation/mnemonicUtils', () => ({
  mnemonicToSeed: jest.fn().mockResolvedValue(new Uint8Array(64)),
}));
jest.mock('../../keyDerivation/transparent', () => {
  const {Keypair} = jest.requireActual('@solana/web3.js');
  return {
    deriveTransparentKeypair: jest.fn(() => {
      const kp = Keypair.fromSeed(
        new Uint8Array(32).map((_, i) => (i * 13 + 1) & 0xff),
      );
      return {secretKey: kp.secretKey, publicKey: kp.publicKey};
    }),
  };
});
jest.mock('../../session/zeroize', () => ({zeroize: jest.fn()}));
jest.mock('../../solana/priorityFee', () => ({
  estimatePriorityFee: jest.fn().mockResolvedValue(0),
}));

// The submit* path derives the signer from the (mocked) keypair above; that
// fixed public key is the `user` resolveReferrer/the purchase ix actually sees.
const SUBMIT_SIGNER = (() => {
  const {Keypair} = jest.requireActual('@solana/web3.js');
  return Keypair.fromSeed(new Uint8Array(32).map((_, i) => (i * 13 + 1) & 0xff))
    .publicKey as PublicKey;
})();

const SCHEME = {kind: 'slip10', account: 0} as const;

function mockConnectionForSubmit() {
  jest.spyOn(presaleBuyModuleForTreasury, 'fetchTreasury').mockResolvedValue(TREASURY);
    jest.spyOn(connectionMod, 'getConnection').mockReturnValue({
    getLatestBlockhash: async () => ({
      blockhash: '11111111111111111111111111111111',
      lastValidBlockHeight: 1,
    }),
    sendRawTransaction: async () => 'sig-deadbeef',
  } as never);
}

/**
 * Recover the program's (presale) instructions from a compiled v0 message so we
 * can assert instruction count + ordering + the referrer_allocation account at
 * index 3 of the purchase instruction. Under the test web3.js build the
 * compiled message preserves the original `instructions` (programId + keys +
 * data), so we read those directly and filter to the presale program.
 */
function programIxs(tx: VersionedTransaction): {data: Uint8Array; accountKeys: string[]}[] {
  const message = tx.message as unknown as {
    instructions: {programId: PublicKey; keys: {pubkey: PublicKey}[]; data: Uint8Array}[];
  };
  return message.instructions
    .filter(ix => ix.programId.toBase58() === PROGRAM_ID)
    .map(ix => ({
      data: Buffer.from(ix.data),
      accountKeys: ix.keys.map(k => k.pubkey.toBase58()),
    }));
}

describe('Task 4 — bundle register_referrer into the buy tx', () => {
  beforeEach(() => {
    useReferralCaptureStore.getState().clearCapturedReferrer();
    mockConnectionForSubmit();
  });
  afterEach(() => {
    useReferralCaptureStore.getState().clearCapturedReferrer();
    jest.restoreAllMocks();
  });

  describe('buildSolPurchaseTx', () => {
    it('first-time captured referrer → 2 instructions [register, purchase], purchase acct#3 == PDA(captured)', async () => {
      useReferralCaptureStore.getState().setCapturedReferrer(CAPTURED_REF);
      jest
        .spyOn(presaleBuyModule, 'fetchAllocationRef')
        .mockResolvedValue({exists: false, referrer: null, purchaseCount: 0});
      const tx = await buildSolPurchaseTx(SUBMIT_SIGNER, 2_000_000_000n);
      const ixs = programIxs(tx);
      expect(ixs.length).toBe(2);
      expect([...ixs[0].data.subarray(0, 8)]).toEqual(REGISTER_REFERRER_DISCRIMINATOR);
      expect([...ixs[1].data.subarray(0, 8)]).toEqual([161, 153, 65, 238, 160, 236, 43, 165]);
      const [pdaRef] = PublicKey.findProgramAddressSync(
        [Buffer.from('allocation'), new PublicKey(CAPTURED_REF).toBytes()],
        PROGRAM,
      );
      expect(ixs[1].accountKeys[3]).toBe(pdaRef.toBase58());
    });

    it('no captured referrer → exactly 1 instruction (purchase), acct#3 == default PDA', async () => {
      jest
        .spyOn(presaleBuyModule, 'fetchAllocationRef')
        .mockResolvedValue({exists: false, referrer: null, purchaseCount: 0});
      const tx = await buildSolPurchaseTx(SUBMIT_SIGNER, 2_000_000_000n);
      const ixs = programIxs(tx);
      expect(ixs.length).toBe(1);
      expect([...ixs[0].data.subarray(0, 8)]).toEqual([161, 153, 65, 238, 160, 236, 43, 165]);
      const [pdaDefault] = PublicKey.findProgramAddressSync(
        [Buffer.from('allocation'), PublicKey.default.toBytes()],
        PROGRAM,
      );
      expect(ixs[0].accountKeys[3]).toBe(pdaDefault.toBase58());
    });
  });

  describe('buildStablecoinPurchaseTx', () => {
    it('first-time captured referrer → 2 instructions [register, purchase], purchase acct#3 == PDA(captured)', async () => {
      useReferralCaptureStore.getState().setCapturedReferrer(CAPTURED_REF);
      jest
        .spyOn(presaleBuyModule, 'fetchAllocationRef')
        .mockResolvedValue({exists: false, referrer: null, purchaseCount: 0});
      const tx = await buildStablecoinPurchaseTx(SUBMIT_SIGNER, 'USDC', 25_000_000n);
      const ixs = programIxs(tx);
      expect(ixs.length).toBe(2);
      expect([...ixs[0].data.subarray(0, 8)]).toEqual(REGISTER_REFERRER_DISCRIMINATOR);
      expect([...ixs[1].data.subarray(0, 8)]).toEqual([150, 34, 181, 239, 229, 123, 187, 128]);
      const [pdaRef] = PublicKey.findProgramAddressSync(
        [Buffer.from('allocation'), new PublicKey(CAPTURED_REF).toBytes()],
        PROGRAM,
      );
      expect(ixs[1].accountKeys[3]).toBe(pdaRef.toBase58());
    });

    it('no captured referrer → exactly 1 instruction (purchase), acct#3 == default PDA', async () => {
      jest
        .spyOn(presaleBuyModule, 'fetchAllocationRef')
        .mockResolvedValue({exists: false, referrer: null, purchaseCount: 0});
      const tx = await buildStablecoinPurchaseTx(SUBMIT_SIGNER, 'USDC', 25_000_000n);
      const ixs = programIxs(tx);
      expect(ixs.length).toBe(1);
      const [pdaDefault] = PublicKey.findProgramAddressSync(
        [Buffer.from('allocation'), PublicKey.default.toBytes()],
        PROGRAM,
      );
      expect(ixs[0].accountKeys[3]).toBe(pdaDefault.toBase58());
    });
  });

  describe('submitPresaleBuySol', () => {
    it('bundles register + purchase and returns effectiveReferrerAddress', async () => {
      useReferralCaptureStore.getState().setCapturedReferrer(CAPTURED_REF);
      jest
        .spyOn(presaleBuyModule, 'fetchAllocationRef')
        .mockResolvedValue({exists: false, referrer: null, purchaseCount: 0});
      const res = await submitPresaleBuySol(2_000_000_000n, SCHEME);
      expect(res.signature).toBe(base58.encode(new Uint8Array(64).fill(0xab)));
      expect(res.lastValidBlockHeight).toBe(1);
      expect(res.effectiveReferrerAddress).toBe(CAPTURED_REF);
    });

    it('no captured referrer → effectiveReferrerAddress null', async () => {
      jest
        .spyOn(presaleBuyModule, 'fetchAllocationRef')
        .mockResolvedValue({exists: false, referrer: null, purchaseCount: 0});
      const res = await submitPresaleBuySol(2_000_000_000n, SCHEME);
      expect(res.effectiveReferrerAddress).toBeNull();
    });
  });

  describe('submitPresaleBuyStablecoin', () => {
    it('bundles register + purchase and returns effectiveReferrerAddress', async () => {
      useReferralCaptureStore.getState().setCapturedReferrer(CAPTURED_REF);
      jest
        .spyOn(presaleBuyModule, 'fetchAllocationRef')
        .mockResolvedValue({exists: false, referrer: null, purchaseCount: 0});
      const res = await submitPresaleBuyStablecoin('USDC', 25_000_000n, SCHEME);
      expect(res.signature).toBe(base58.encode(new Uint8Array(64).fill(0xab)));
      expect(res.lastValidBlockHeight).toBe(1);
      expect(res.effectiveReferrerAddress).toBe(CAPTURED_REF);
    });

    it('no captured referrer → effectiveReferrerAddress null', async () => {
      jest
        .spyOn(presaleBuyModule, 'fetchAllocationRef')
        .mockResolvedValue({exists: false, referrer: null, purchaseCount: 0});
      const res = await submitPresaleBuyStablecoin('USDC', 25_000_000n, SCHEME);
      expect(res.effectiveReferrerAddress).toBeNull();
    });
  });

  describe('presale-buy-resend: the signed buy is reported at once and every call is bounded', () => {
    // the web3.js mock's tx.sign() fills the signature with 0xab (__mocks__/@solana/web3.js.ts)
    const SIGNED = base58.encode(new Uint8Array(64).fill(0xab));
    const never = () => new Promise<never>(() => undefined);
    const connectionWith = (send: jest.Mock, blockhash: () => Promise<unknown> = async () => ({blockhash: '11111111111111111111111111111111', lastValidBlockHeight: 7})) =>
      jest.spyOn(connectionMod, 'getConnection').mockReturnValue({getLatestBlockhash: blockhash, sendRawTransaction: send} as never);
    const noAllocation = () =>
      jest.spyOn(presaleBuyModule, 'fetchAllocationRef').mockResolvedValue({exists: false, referrer: null, purchaseCount: 0});

    it('1a: every try throws → maybe-sent with the locally known signature, the expiry and the referrer', async () => {
      useReferralCaptureStore.getState().setCapturedReferrer(CAPTURED_REF);
      noAllocation();
      const send = jest.fn(async () => {
        throw new Error('socket hang up');
      });
      connectionWith(send);
      const err = await submitPresaleBuySol(2_000_000_000n, SCHEME).catch((e: unknown) => e);
      expect(maybeSentOf(err)).toEqual({signature: SIGNED, lastValidBlockHeight: 7});
      expect((err as {effectiveReferrerAddress?: unknown}).effectiveReferrerAddress).toBe(CAPTURED_REF);
      expect((err as Error).message).toBe('socket hang up');
      expect(send).toHaveBeenCalledTimes(3);
    }, 15_000);

    it('1b (Review Focus 1): try 1 throws, tries 2–3 are refused by preflight → still maybe-sent', async () => {
      noAllocation();
      const send = jest.fn().mockRejectedValueOnce(new Error('timeout')).mockRejectedValue(new Error('Transaction simulation failed: This transaction has already been processed'));
      connectionWith(send);
      const err = await submitPresaleBuySol(2_000_000_000n, SCHEME).catch((e: unknown) => e);
      expect(maybeSentOf(err)).toEqual({signature: SIGNED, lastValidBlockHeight: 7});
      expect((err as {effectiveReferrerAddress?: unknown}).effectiveReferrerAddress).toBeNull();
    }, 15_000);

    it('1c: try 1 throws, try 2 succeeds → a normal return with the LOCAL signature; the same bytes were sent both times', async () => {
      noAllocation();
      const send = jest.fn().mockRejectedValueOnce(new Error('timeout')).mockResolvedValue('whatever-the-node-says');
      connectionWith(send);
      const res = await submitPresaleBuySol(2_000_000_000n, SCHEME);
      expect(res).toEqual({signature: SIGNED, lastValidBlockHeight: 7, effectiveReferrerAddress: null});
      expect(send).toHaveBeenCalledTimes(2);
      expect(send.mock.calls[1][0]).toBe(send.mock.calls[0][0]);
    }, 15_000);

    it('1d: the stablecoin signer does the same', async () => {
      useReferralCaptureStore.getState().setCapturedReferrer(CAPTURED_REF);
      noAllocation();
      const send = jest.fn(async () => {
        throw new Error('socket hang up');
      });
      connectionWith(send);
      const onSigned = jest.fn();
      const err = await submitPresaleBuyStablecoin('USDC', 25_000_000n, SCHEME, {onSigned}).catch((e: unknown) => e);
      expect(maybeSentOf(err)).toEqual({signature: SIGNED, lastValidBlockHeight: 7});
      expect((err as {effectiveReferrerAddress?: unknown}).effectiveReferrerAddress).toBe(CAPTURED_REF);
      expect(onSigned).toHaveBeenCalledTimes(1);
    }, 15_000);

    it('1e (control): the blockhash read fails → a plain error, onSigned never called, nothing broadcast', async () => {
      noAllocation();
      const send = jest.fn();
      const onSigned = jest.fn();
      connectionWith(send, async () => {
        throw new Error('rpc down');
      });
      const err = await submitPresaleBuySol(2_000_000_000n, SCHEME, {onSigned}).catch((e: unknown) => e);
      expect((err as Error).message).toBe('rpc down');
      expect(maybeSentOf(err)).toBeNull();
      expect(onSigned).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
    });

    it('1f (Review Focus 2): a broadcast try that never settles → three bounded tries, then maybe-sent', async () => {
      noAllocation();
      const send = jest.fn(never);
      connectionWith(send);
      const err = await submitPresaleBuySol(2_000_000_000n, SCHEME).catch((e: unknown) => e);
      expect(maybeSentOf(err)).toEqual({signature: SIGNED, lastValidBlockHeight: 7});
      expect(send).toHaveBeenCalledTimes(3);
    }, 15_000);

    describe.each(['blockhash', 'referrer', 'priority fee', 'treasury'] as const)('1g: the %s read never settles', which => {
      it('→ a plain timeout error; nothing signed, nothing broadcast', async () => {
        noAllocation();
        const send = jest.fn();
        const onSigned = jest.fn();
        connectionWith(send, which === 'blockhash' ? never : undefined);
        if (which === 'referrer') jest.spyOn(presaleBuyModule, 'resolveReferrer').mockImplementation(never);
        if (which === 'treasury') jest.spyOn(presaleBuyModule, 'fetchTreasury').mockImplementation(never);
        if (which === 'priority fee') (estimatePriorityFee as jest.Mock).mockImplementationOnce(never);
        const err = await submitPresaleBuySol(2_000_000_000n, SCHEME, {onSigned}).catch((e: unknown) => e);
        expect((err as Error).name).toBe('TimeoutError');
        expect((err as Error).message).toContain(`${which} read timed out`);
        expect(maybeSentOf(err)).toBeNull();
        expect(onSigned).not.toHaveBeenCalled();
        expect(send).not.toHaveBeenCalled();
      });
    });

    it('1k: mutating the bytes handed to onSigned cannot change what is broadcast', async () => {
      noAllocation();
      const send = jest.fn(async (_raw: Uint8Array) => 'x');
      connectionWith(send);
      await submitPresaleBuySol(2_000_000_000n, SCHEME, {onSigned: s => s.rawTransaction.fill(0)});
      expect(send.mock.calls[0][0].some(b => b !== 0)).toBe(true);
    });

    it('1h: the real bounds — three tries fit inside a blockhash (about 60 s)', () => {
      expect(PRE_SIGN_READ_TIMEOUT_MS).toBe(12_000);
      expect(BROADCAST_TRY_TIMEOUT_MS).toBe(12_000);
      expect(3 * (BROADCAST_TRY_TIMEOUT_MS + 800)).toBeLessThan(45_000);
    });

    it('1i: onSigned gets the signature, expiry, referrer and the bytes BEFORE the first broadcast', async () => {
      useReferralCaptureStore.getState().setCapturedReferrer(CAPTURED_REF);
      noAllocation();
      const order: string[] = [];
      // typed parameter: `send.mock.calls[0][0]` below must type-check (TS2493 on a parameterless mock)
      const send = jest.fn(async (_raw: Uint8Array) => {
        order.push('send');
        return 'x';
      });
      connectionWith(send);
      const onSigned = jest.fn(() => {
        order.push('signed');
      });
      await submitPresaleBuySol(2_000_000_000n, SCHEME, {onSigned});
      expect(order).toEqual(['signed', 'send']);
      expect(onSigned).toHaveBeenCalledWith({signature: SIGNED, lastValidBlockHeight: 7, effectiveReferrerAddress: CAPTURED_REF, rawTransaction: send.mock.calls[0][0]});
    });

    it('1j: onSigned throws → nothing is broadcast and the error is plain (the buy cannot have left the device)', async () => {
      noAllocation();
      const send = jest.fn();
      connectionWith(send);
      const err = await submitPresaleBuySol(2_000_000_000n, SCHEME, {
        onSigned: () => {
          throw new Error('registry write failed');
        },
      }).catch((e: unknown) => e);
      expect((err as Error).message).toBe('registry write failed');
      expect(maybeSentOf(err)).toBeNull();
      expect(send).not.toHaveBeenCalled();
    });
  });
});
