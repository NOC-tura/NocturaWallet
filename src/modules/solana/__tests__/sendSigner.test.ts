/**
 * M1d spec §3.3 (plan A16): a Send signs from the scheme it names, and only when that key derives
 * the account's address. The addresses are the repo's offline vectors
 * (src/modules/shielded/a0/__tests__/fixtures/a0-account-vectors.json, "abandon … about"), not
 * computed by the code under test. Review r1 m8/m9: the seed and the secret are captured where they
 * are made (the real functions, wrapped) and their CONTENTS are checked after the call.
 */
import {ComputeBudgetProgram, Keypair, PublicKey} from '@solana/web3.js';
import {networkFeeLamports} from '../../../../core/solana/transfer';
import {SendFeeChangedError, sendFeeFor} from '../sendFee';
import {usePresaleStore} from '../../../store/zustand/presaleStore';
import {getTransferMarkupLamports} from '../transactionBuilder';
import {SendSignerMismatchError, submitTransparentTransfer} from '../sendTransaction';
import {KeychainManager} from '../../keychain/keychainModule';
import {SendMaybeSentError, maybeSentOf} from '../landedSignature';
import {base58} from '@scure/base';

const ABANDON = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const MAIN = 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk'; // slip10:0
const A1 = 'Hh8QwFUA6MtVu1qAoq12ucvFHNwCcVTV7hpWjeY1Hztb'; // slip10:1

const mockSendRaw = jest.fn(async () => 'SIG');
const mockBlockhash = jest.fn(async () => ({blockhash: 'bh', lastValidBlockHeight: 1}));
jest.mock('../connection', () => ({
  getConnection: () => ({getLatestBlockhash: mockBlockhash, sendRawTransaction: mockSendRaw}),
}));
// review I1: the SPL path resolves the holding account of the SIGNER (the source), never main's
const mockResolveSource = jest.fn(async (..._args: unknown[]) => null);
jest.mock('../transactionBuilder', () => {
  const actual = jest.requireActual<typeof import('../transactionBuilder')>('../transactionBuilder');
  return {...actual, resolveSourceTokenAccount: (...args: unknown[]) => mockResolveSource(...args)};
});
const mockSeeds: Uint8Array[] = [];
jest.mock('../../keyDerivation/mnemonicUtils', () => {
  const actual = jest.requireActual<typeof import('../../keyDerivation/mnemonicUtils')>('../../keyDerivation/mnemonicUtils');
  return {
    ...actual,
    mnemonicToSeed: async (m: string) => {
      const seed = await actual.mnemonicToSeed(m);
      mockSeeds.push(seed);
      return seed;
    },
  };
});
const mockSecrets: Uint8Array[] = [];
const mockDerive = {throws: false};
jest.mock('../../keyDerivation/transparent', () => {
  const actual = jest.requireActual<typeof import('../../keyDerivation/transparent')>('../../keyDerivation/transparent');
  return {
    ...actual,
    deriveTransparentKeypair: (seed: Uint8Array, scheme: Parameters<typeof actual.deriveTransparentKeypair>[1]) => {
      if (mockDerive.throws) {
        throw new Error('derivation failed');
      }
      const kp = actual.deriveTransparentKeypair(seed, scheme);
      mockSecrets.push(kp.secretKey);
      return kp;
    },
  };
});

const sol = (account: number, expectedSigner: string) => ({
  kind: 'sol' as const,
  recipient: new PublicKey(MAIN),
  lamports: 1_000n,
  priorityFee: 0,
  scheme: {kind: 'slip10' as const, account},
  expectedSigner,
  expectedMarkupLamports: 0n,
});
const TEST_MINT = 'ERkpCFGaoWmeZPhKTUHumrqHTP1QmyHVhMJUnxbRPKCs';
const spl = (account: number, expectedSigner: string) => ({
  kind: 'spl' as const,
  recipient: new PublicKey(MAIN),
  mint: new PublicKey(TEST_MINT),
  amount: 1_000n,
  decimals: 9,
  createAta: false,
  priorityFee: 0,
  scheme: {kind: 'slip10' as const, account},
  expectedSigner,
  expectedMarkupLamports: 0n,
});
const allZero = (b: Uint8Array): boolean => b.every(x => x === 0);

beforeEach(() => {
  mockSendRaw.mockClear();
  mockBlockhash.mockClear();
  mockResolveSource.mockClear();
  (Keypair.fromSecretKey as jest.Mock).mockClear();
  mockSeeds.length = 0;
  mockSecrets.length = 0;
  mockDerive.throws = false;
  jest.spyOn(KeychainManager.prototype, 'retrieveSeed').mockResolvedValue(ABANDON);
});
afterEach(() => jest.restoreAllMocks());

it('signs from the named scheme when its key derives the account\'s address (slip10:1 → Hh8Q…)', async () => {
  await expect(submitTransparentTransfer(sol(1, A1))).resolves.toEqual({signature: 'SIG', lastValidBlockHeight: 1});
  expect(mockSendRaw).toHaveBeenCalledTimes(1);
});

it('Review Focus 2: a key that does not derive the address → E_SEND_SIGNER_MISMATCH; no key object, nothing built, signed or sent', async () => {
  const run = submitTransparentTransfer(sol(1, MAIN));
  await expect(run).rejects.toBeInstanceOf(SendSignerMismatchError);
  await expect(submitTransparentTransfer(sol(1, MAIN))).rejects.toMatchObject({code: 'E_SEND_SIGNER_MISMATCH'});
  expect(Keypair.fromSecretKey).not.toHaveBeenCalled();
  expect(mockBlockhash).not.toHaveBeenCalled();
  expect(mockSendRaw).not.toHaveBeenCalled();
});

it('the seed and the secret key are zero-filled — their contents, on the refusal as on the send', async () => {
  await expect(submitTransparentTransfer(sol(1, MAIN))).rejects.toBeInstanceOf(SendSignerMismatchError);
  expect(mockSeeds).toHaveLength(1);
  expect(mockSecrets).toHaveLength(1);
  expect(allZero(mockSeeds[0]!) && mockSeeds[0]!.length === 64).toBe(true);
  expect(allZero(mockSecrets[0]!) && mockSecrets[0]!.length === 64).toBe(true);
  await submitTransparentTransfer(sol(1, A1));
  expect(mockSeeds.every(allZero) && mockSecrets.every(allZero)).toBe(true);
});

it('review r1 m8: a derivation that throws still zero-fills the seed; nothing is sent', async () => {
  mockDerive.throws = true;
  await expect(submitTransparentTransfer(sol(1, A1))).rejects.toThrow('derivation failed');
  expect(mockSeeds).toHaveLength(1);
  expect(allZero(mockSeeds[0]!)).toBe(true);
  expect(mockSendRaw).not.toHaveBeenCalled();
});

describe('review I1: a token sent from a non-main account', () => {
  it('a key that does not derive the address → E_SEND_SIGNER_MISMATCH on the SPL path too; no holding account resolved, nothing sent', async () => {
    await expect(submitTransparentTransfer(spl(1, MAIN))).rejects.toMatchObject({code: 'E_SEND_SIGNER_MISMATCH'});
    expect(Keypair.fromSecretKey).not.toHaveBeenCalled();
    expect(mockResolveSource).not.toHaveBeenCalled();
    expect(mockBlockhash).not.toHaveBeenCalled();
    expect(mockSendRaw).not.toHaveBeenCalled();
    expect(mockSeeds.every(allZero) && mockSecrets.every(allZero)).toBe(true);
  });

  it('a match spends from the SOURCE\'s holding account (owner = Hh8Q…, not main) and sends', async () => {
    await expect(submitTransparentTransfer(spl(1, A1))).resolves.toEqual({signature: 'SIG', lastValidBlockHeight: 1});
    expect(mockResolveSource).toHaveBeenCalledTimes(1);
    const [, owner, mint, amount] = mockResolveSource.mock.calls[0]! as [unknown, PublicKey, PublicKey, bigint];
    // the repo's web3.js mock names a byte-built key `mock-pubkey-…`, so the owner is compared by its bytes
    expect(Buffer.from(owner.toBytes()).equals(Buffer.from(base58.decode(A1)))).toBe(true);
    expect(Buffer.from(owner.toBytes()).equals(Buffer.from(base58.decode(MAIN)))).toBe(false);
    expect(mint.toBase58()).toBe(TEST_MINT);
    expect(amount).toBe(1_000n);
    expect(mockSendRaw).toHaveBeenCalledTimes(1);
  });
});

// send-fee-truth D8: the helper prices exactly the ComputeBudget values the real signer emits — on every branch
it.each([
  ['SOL', () => ({...sol(1, A1), priorityFee: 50_000}), {tokenMint: 'native', createAta: false}, 5_050n],
  ['token', () => ({...spl(1, A1), priorityFee: 50_000}), {tokenMint: TEST_MINT, createAta: false}, 7_000n],
  ['token + account creation', () => ({...spl(1, A1), createAta: true, priorityFee: 50_000}), {tokenMint: TEST_MINT, createAta: true}, 8_250n],
] as const)('send-fee-truth D8 (%s): shown network fee = 5 000 + signed price × signed limit', async (_name, params, shape, expected) => {
  const price = jest.mocked(ComputeBudgetProgram.setComputeUnitPrice);
  const limit = jest.mocked(ComputeBudgetProgram.setComputeUnitLimit);
  price.mockClear();
  limit.mockClear();
  await submitTransparentTransfer(params());
  const signedPrice = Number(price.mock.calls[0]![0].microLamports);
  const signedLimit = limit.mock.calls[0]![0].units;
  expect(signedPrice).toBe(50_000);
  const shown = sendFeeFor({...shape, priorityLevel: 'normal', priorityFeeMicroLamports: 50_000, markupLamports: '0', tokenAccountRentLamports: '1488440'});
  expect(shown.networkLamports).toBe(networkFeeLamports(1, signedPrice, signedLimit));
  expect(shown.networkLamports).toBe(expected);
});

describe('send-fee-truth D10 — the signer signs only the Noctura fee the user was shown (owner 2026-11-28)', () => {
  afterEach(() => usePresaleStore.setState({tgeStatus: 'pre_tge', isZeroFeeEligible: false}));

  it('Review Focus 5: shown 0, charged now > 0 → E_SEND_FEE_CHANGED; nothing built, signed or sent; the key is zero-filled', async () => {
    usePresaleStore.setState({tgeStatus: 'claimable', isZeroFeeEligible: false});
    expect(getTransferMarkupLamports()).toBeGreaterThan(0n);
    await expect(submitTransparentTransfer(sol(1, A1))).rejects.toBeInstanceOf(SendFeeChangedError);
    await expect(submitTransparentTransfer(spl(1, A1))).rejects.toMatchObject({code: 'E_SEND_FEE_CHANGED'});
    expect(mockBlockhash).not.toHaveBeenCalled();
    expect(mockSendRaw).not.toHaveBeenCalled();
    expect(mockSecrets.every(allZero)).toBe(true);
  });

  it('the other direction: shown > 0, charged now 0 → refused as well (the shown total would be wrong)', async () => {
    await expect(submitTransparentTransfer({...sol(1, A1), expectedMarkupLamports: 20_000n})).rejects.toMatchObject({code: 'E_SEND_FEE_CHANGED'});
    expect(mockSendRaw).not.toHaveBeenCalled();
  });

  it('review I2: the fee changes WHILE the source account is being resolved → refused; nothing built or sent (the check is after that await)', async () => {
    mockResolveSource.mockImplementationOnce(async () => {
      usePresaleStore.setState({tgeStatus: 'claimable', isZeroFeeEligible: false});
      return null;
    });
    await expect(submitTransparentTransfer(spl(1, A1))).rejects.toMatchObject({code: 'E_SEND_FEE_CHANGED'});
    expect(mockResolveSource).toHaveBeenCalledTimes(1);
    expect(mockBlockhash).not.toHaveBeenCalled();
    expect(mockSendRaw).not.toHaveBeenCalled();
    expect(mockSecrets.every(allZero)).toBe(true);
  });

  it('positive control: the shown fee is the live one → signed and sent', async () => {
    usePresaleStore.setState({tgeStatus: 'claimable', isZeroFeeEligible: false});
    await expect(submitTransparentTransfer({...sol(1, A1), expectedMarkupLamports: getTransferMarkupLamports()})).resolves.toEqual({signature: 'SIG', lastValidBlockHeight: 1});
    expect(mockSendRaw).toHaveBeenCalledTimes(1);
  });
});

describe('final batch (b)/Q5 — a broadcast that throws after signing reports the signature it signed', () => {
  const SIGNED = base58.encode(new Uint8Array(64).fill(0xab)); // the web3.js mock's tx.sign() fills the signature with 0xab

  it('sendRawTransaction throws → SendMaybeSentError with the locally known signature, the blockhash expiry and the RPC error; the key is zero-filled', async () => {
    const reset = new Error('socket hang up');
    mockSendRaw.mockRejectedValueOnce(reset);
    const err: unknown = await submitTransparentTransfer(sol(1, A1)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SendMaybeSentError);
    expect(err).toMatchObject({code: 'E_SEND_MAYBE_SENT', signature: SIGNED, lastValidBlockHeight: 1, broadcastError: reset});
    expect(maybeSentOf(err)).toEqual({signature: SIGNED, lastValidBlockHeight: 1});
    expect(mockSendRaw).toHaveBeenCalledTimes(1);
    expect(mockSecrets.every(allZero)).toBe(true);
  });

  it('negative control: a failure BEFORE signing (the blockhash read) is a plain error with no signature — nothing exists that could land', async () => {
    mockBlockhash.mockRejectedValueOnce(new Error('rpc down'));
    const err: unknown = await submitTransparentTransfer(sol(1, A1)).catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(SendMaybeSentError);
    expect(maybeSentOf(err)).toBeNull();
    expect(mockSendRaw).not.toHaveBeenCalled();
  });

  it('maybeSentOf keys on the code and needs a signature', () => {
    expect(maybeSentOf(Object.assign(new Error('x'), {code: 'E_SEND_MAYBE_SENT', signature: 'S', lastValidBlockHeight: 9}))).toEqual({signature: 'S', lastValidBlockHeight: 9});
    expect(maybeSentOf(Object.assign(new Error('x'), {signature: 'S', lastValidBlockHeight: 9}))).toBeNull();
    expect(maybeSentOf(Object.assign(new Error('x'), {code: 'E_SEND_MAYBE_SENT', signature: '', lastValidBlockHeight: 9}))).toBeNull();
    expect(maybeSentOf(null)).toBeNull();
  });
});
