/**
 * presale-buy-resend: the registry of signed presale buys whose outcome the chain has not yet given.
 * It gates a new signature and is the only place a landed buy is recorded — once per signature per device.
 */
jest.mock('../../solana/withTimeout', () => {
  const actual = jest.requireActual('../../solana/withTimeout') as typeof import('../../solana/withTimeout');
  return {...actual, withTimeout: <T,>(p: Promise<T>, ms: number, label?: string) => actual.withTimeout(p, Math.min(ms, 60), label)};
});
const mockStatus = jest.fn();
const mockHeight = jest.fn();
jest.mock('../../solana/connection', () => ({getConnection: () => ({getSignatureStatus: mockStatus, getBlockHeight: mockHeight})}));
const mockRecord = jest.fn(async (_rec: unknown) => undefined);
// every mock of recordPresalePurchase must return a Promise: the real function is async and never throws synchronously
jest.mock('../presaleModule', () => ({recordPresalePurchase: (rec: unknown) => mockRecord(rec)}));
const mockDisk = new Map<string, string>();
jest.mock('../../../store/mmkv/instances', () => ({
  mmkvPublic: {
    set: (k: string, v: string) => {
      mockDisk.set(k, v);
    },
    getString: (k: string) => mockDisk.get(k),
    getBoolean: () => false,
    remove: (k: string) => {
      mockDisk.delete(k);
    },
  },
  mmkvSecure: jest.fn().mockReturnValue(null),
  initSecureMmkv: jest.fn(),
  onSecureMmkvReady: jest.fn(),
  onSecureMmkvReset: jest.fn(),
}));

import {
  addOpenBuy,
  listOpenBuys,
  dropOpenBuys,
  recordLandedBuy,
  settleOpenBuys,
  resetOpenBuys,
  setPresaleBuyInFlight,
  presaleBuyInFlight,
  beginUnregisteredSign,
  unregisteredSignPending,
  resetUnregisteredSignsForTests,
  EXPIRY_MARGIN_BLOCKS,
  RECORDED_MEMORY,
} from '../openBuys';
import {usePresaleOpenBuyStore, type OpenPresaleBuy} from '../../../store/zustand/presaleOpenBuyStore';
import {useReferralCaptureStore} from '../../../store/zustand/referralCaptureStore';

const ME = 'Buyer1111111111111111111111111111111111111';
const OTHER = 'Other1111111111111111111111111111111111111';
const REF = 'Ref11111111111111111111111111111111111111111';
const recordOf = (signature: string, buyerAddress = ME, referrerAddress?: string): OpenPresaleBuy['record'] => ({
  txHash: signature,
  buyerAddress,
  paymentToken: 'SOL',
  paymentAmount: 1,
  nocAmount: 1000,
  usdValue: 100,
  stage: 1,
  referrerAddress,
});
const buy = (signature: string, lastValidBlockHeight: number, referrerAddress?: string, buyer = ME): OpenPresaleBuy => ({
  signature,
  lastValidBlockHeight,
  record: recordOf(signature, buyer, referrerAddress),
});
const sigs = (buys: OpenPresaleBuy[]) => buys.map(b => b.signature);
const NOT_FOUND = {value: null};
const confirmed = (slot: number) => ({value: {confirmationStatus: 'confirmed', slot}});
const never = () => new Promise<never>(() => undefined);

beforeEach(() => {
  usePresaleOpenBuyStore.setState({buys: [], recorded: []});
  useReferralCaptureStore.getState().clearCapturedReferrer();
  mockStatus.mockReset();
  mockHeight.mockReset();
  mockRecord.mockClear();
});

it('2a: add / list / drop; adding the same signature twice keeps one entry', () => {
  addOpenBuy(buy('A', 10));
  addOpenBuy(buy('A', 10));
  addOpenBuy(buy('B', 20));
  expect(sigs(listOpenBuys(ME))).toEqual(['A', 'B']);
  dropOpenBuys(['A']);
  expect(sigs(listOpenBuys(ME))).toEqual(['B']);
});

it('2b: recordLandedBuy records ONCE, clears the captured referrer, and a second call does nothing', () => {
  useReferralCaptureStore.getState().setCapturedReferrer(REF);
  addOpenBuy(buy('A', 10, REF));
  expect(recordLandedBuy('A')).toBe(true);
  expect(recordLandedBuy('A')).toBe(false);
  expect(mockRecord).toHaveBeenCalledTimes(1);
  expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({txHash: 'A', referrerAddress: REF}));
  expect(useReferralCaptureStore.getState().capturedReferrer).toBeNull();
  expect(listOpenBuys(ME)).toEqual([]);
});

it('2c: the open buys AND the recorded signatures are written to storage and read back by a fresh store (an app restart)', () => {
  addOpenBuy(buy('A', 10, REF));
  addOpenBuy(buy('B', 10));
  recordLandedBuy('B');
  const onDisk = mockDisk.get('noctura-presale-open-buys') as string;
  expect(onDisk).toContain('"A"');
  usePresaleOpenBuyStore.setState({buys: [], recorded: []}); // memory lost…
  mockDisk.set('noctura-presale-open-buys', onDisk); // …storage kept
  usePresaleOpenBuyStore.persist.rehydrate();
  expect(sigs(listOpenBuys(ME))).toEqual(['A']);
  expect(recordLandedBuy('B', recordOf('B'))).toBe(false); // still remembered as recorded
  expect(mockRecord).toHaveBeenCalledTimes(1);
});

it('2d: settle — a buy still inside its blockhash and not found stays open; nothing is recorded', async () => {
  addOpenBuy(buy('A', 100));
  mockHeight.mockResolvedValue(50);
  mockStatus.mockResolvedValue(NOT_FOUND);
  expect(await settleOpenBuys(ME)).toEqual({landed: [], open: [expect.objectContaining({signature: 'A'})]});
  expect(mockRecord).not.toHaveBeenCalled();
});

it('2e: settle — expired but INSIDE the margin stays open; past the margin and not found is dropped', async () => {
  addOpenBuy(buy('A', 100));
  mockStatus.mockResolvedValue(NOT_FOUND);
  mockHeight.mockResolvedValue(100 + EXPIRY_MARGIN_BLOCKS);
  expect(sigs((await settleOpenBuys(ME)).open)).toEqual(['A']);
  mockHeight.mockResolvedValue(100 + EXPIRY_MARGIN_BLOCKS + 1);
  expect(await settleOpenBuys(ME)).toEqual({landed: [], open: []});
  expect(listOpenBuys(ME)).toEqual([]);
  expect(mockRecord).not.toHaveBeenCalled();
});

it('2f: settle — the height is read BEFORE the look-up, and the look-up searches history', async () => {
  addOpenBuy(buy('A', 100));
  const order: string[] = [];
  mockHeight.mockImplementation(async () => {
    order.push('height');
    return 500;
  });
  mockStatus.mockImplementation(async () => {
    order.push('status');
    return NOT_FOUND;
  });
  await settleOpenBuys(ME);
  expect(order).toEqual(['height', 'status']);
  expect(mockStatus).toHaveBeenCalledWith('A', {searchTransactionHistory: true});
});

it('2g (Review Focus 3): settle — a buy that landed while nothing watched is recorded once, removed, and returned with its slot', async () => {
  useReferralCaptureStore.getState().setCapturedReferrer(REF);
  addOpenBuy(buy('A', 100, REF));
  mockHeight.mockResolvedValue(500);
  mockStatus.mockResolvedValue(confirmed(77));
  const first = await settleOpenBuys(ME);
  expect(first.landed).toEqual([expect.objectContaining({signature: 'A', slot: 77})]);
  expect(first.open).toEqual([]);
  expect((await settleOpenBuys(ME)).landed).toEqual([]);
  expect(mockRecord).toHaveBeenCalledTimes(1);
  expect(useReferralCaptureStore.getState().capturedReferrer).toBeNull();
});

it('2h: settle — a look-up that rejects, or a height that cannot be read, never drops a buy', async () => {
  addOpenBuy(buy('A', 100));
  mockHeight.mockResolvedValue(500);
  mockStatus.mockRejectedValue(new Error('rpc down'));
  expect(sigs((await settleOpenBuys(ME)).open)).toEqual(['A']);
  mockHeight.mockRejectedValue(new Error('rpc down'));
  mockStatus.mockResolvedValue(NOT_FOUND);
  expect(sigs((await settleOpenBuys(ME)).open)).toEqual(['A']);
});

it('2i: settle — reads that never settle end (bounded) and leave the buy open', async () => {
  addOpenBuy(buy('A', 100));
  mockHeight.mockImplementation(never);
  mockStatus.mockImplementation(never);
  expect(sigs((await settleOpenBuys(ME)).open)).toEqual(['A']);
}, 10_000);

it('2j (review R5): entries are keyed by buyer — another wallet\'s open buy is not listed, not asked about, does not gate, and stays', async () => {
  addOpenBuy(buy('THEIRS', 100, REF, OTHER));
  expect(listOpenBuys(ME)).toEqual([]);
  expect(await settleOpenBuys(ME)).toEqual({landed: [], open: []});
  expect(mockHeight).not.toHaveBeenCalled(); // nothing of mine is open: no RPC call at all
  expect(mockStatus).not.toHaveBeenCalled();
  expect(sigs(listOpenBuys(OTHER))).toEqual(['THEIRS']);
});

it('2k: the in-flight flag — true while any owner is in flight; clearing one owner keeps the other', () => {
  const a = {};
  const b = {};
  expect(presaleBuyInFlight()).toBe(false);
  setPresaleBuyInFlight(a, true);
  setPresaleBuyInFlight(b, true);
  setPresaleBuyInFlight(a, false);
  expect(presaleBuyInFlight()).toBe(true);
  setPresaleBuyInFlight(b, false);
  expect(presaleBuyInFlight()).toBe(false);
});

it('2l (review R1): exactly one POST per signature — recorded by a settle, then "recorded" again with a fallback record → nothing is sent', async () => {
  addOpenBuy(buy('A', 100));
  mockHeight.mockResolvedValue(500);
  mockStatus.mockResolvedValue(confirmed(1));
  await settleOpenBuys(ME); // e.g. the confirm screen, or the dashboard
  expect(mockRecord).toHaveBeenCalledTimes(1);
  // the status screen that signed A now sees it confirmed and hands over the record it kept
  expect(recordLandedBuy('A', recordOf('A'))).toBe(false);
  expect(mockRecord).toHaveBeenCalledTimes(1);
});

it('2m (review R1): an entry dropped as dead that later turns out to have landed is recorded from the fallback — once', () => {
  addOpenBuy(buy('A', 100, REF));
  dropOpenBuys(['A']); // "expired and not found" by a node that was behind
  expect(recordLandedBuy('A')).toBe(false); // nothing to send without a record
  expect(recordLandedBuy('A', recordOf('A', ME, REF))).toBe(true);
  expect(recordLandedBuy('A', recordOf('A', ME, REF))).toBe(false);
  expect(mockRecord).toHaveBeenCalledTimes(1);
  expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({txHash: 'A', referrerAddress: REF}));
});

it('2n: the memory of recorded signatures is bounded (the newest RECORDED_MEMORY are kept)', () => {
  for (let i = 0; i < RECORDED_MEMORY + 5; i++) {
    recordLandedBuy(`S${i}`, recordOf(`S${i}`));
  }
  const {recorded} = usePresaleOpenBuyStore.getState();
  expect(recorded.length).toBe(RECORDED_MEMORY);
  expect(recorded[recorded.length - 1]).toBe(`S${RECORDED_MEMORY + 4}`);
  expect(recorded).not.toContain('S0');
});

it('2o (review R5): resetOpenBuys (wallet wipe) empties memory and storage', () => {
  addOpenBuy(buy('A', 100));
  recordLandedBuy('B', recordOf('B'));
  expect(mockDisk.get('noctura-presale-open-buys')).toContain('"A"'); // it WAS on disk (red without persist)
  resetOpenBuys();
  expect(usePresaleOpenBuyStore.getState()).toMatchObject({buys: [], recorded: []});
  expect(mockDisk.get('noctura-presale-open-buys') ?? '').not.toContain('"A"');
});

it('2p (review I1): two concurrent settles — one drops the entry as dead, the other sees it landed → exactly one POST, one recorded signature', async () => {
  addOpenBuy(buy('A', 100));
  mockHeight.mockResolvedValue(500);
  mockStatus.mockResolvedValueOnce(NOT_FOUND).mockResolvedValueOnce(confirmed(9));
  const [s1, s2] = await Promise.all([settleOpenBuys(ME), settleOpenBuys(ME)]);
  expect(s1.landed).toEqual([]);
  expect(s2.landed).toEqual([expect.objectContaining({signature: 'A', slot: 9})]);
  expect(mockRecord).toHaveBeenCalledTimes(1);
  expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({txHash: 'A'}));
  expect(usePresaleOpenBuyStore.getState().recorded).toEqual(['A']);
});

it('2q (review M3): a recorded signature that is re-added is dropped by recordLandedBuy, which sends nothing', () => {
  addOpenBuy(buy('A', 100));
  expect(recordLandedBuy('A')).toBe(true);
  addOpenBuy(buy('A', 100)); // re-added after it was recorded
  expect(sigs(listOpenBuys(ME))).toEqual(['A']);
  expect(recordLandedBuy('A')).toBe(false);
  expect(listOpenBuys(ME)).toEqual([]);
  expect(mockRecord).toHaveBeenCalledTimes(1);
});

it('2r (review M5): a malformed entry on disk is dropped on rehydrate; listOpenBuys does not throw', () => {
  const good = buy('G', 10);
  mockDisk.set(
    'noctura-presale-open-buys',
    JSON.stringify({
      version: 1,
      state: {
        buys: [good, {signature: 'NOREC', lastValidBlockHeight: 5}, {signature: 'H', lastValidBlockHeight: 'x', record: good.record}, null, 7, {signature: 'R', lastValidBlockHeight: 5, record: {}},
          {signature: 'NOBUYER', lastValidBlockHeight: 5, record: {...good.record, buyerAddress: undefined}},
          {signature: 'NOTX', lastValidBlockHeight: 5, record: {...good.record, txHash: undefined}},
        ],
        recorded: ['X', 3],
      },
    }),
  );
  usePresaleOpenBuyStore.persist.rehydrate();
  expect(() => listOpenBuys(ME)).not.toThrow();
  expect(listOpenBuys(ME)).toEqual([good]);
  expect(usePresaleOpenBuyStore.getState().buys).toEqual([good]);
  expect(usePresaleOpenBuyStore.getState().recorded).toEqual(['X']);
});

it('2s (review M6): a payload written under another version still reaches the merge — nothing is silently emptied', () => {
  const good = buy('G', 10, REF);
  mockDisk.set('noctura-presale-open-buys', JSON.stringify({version: 0, state: {buys: [good], recorded: ['X']}}));
  usePresaleOpenBuyStore.persist.rehydrate();
  expect(listOpenBuys(ME)).toEqual([good]);
  expect(usePresaleOpenBuyStore.getState().recorded).toEqual(['X']);
});

describe('final review M1 — a settle in flight across a wipe writes nothing back', () => {
  /** the wipe as WipeWalletScreen does it, for this module: the registry reset, then every store cleared on disk */
  const wipe = () => {
    resetOpenBuys();
    mockDisk.clear();
  };

  it('2t: the wipe lands while the look-up is pending; the look-up then says confirmed → no POST, nothing recorded, nothing on disk; the buy is returned as open', async () => {
    useReferralCaptureStore.getState().setCapturedReferrer(REF);
    addOpenBuy(buy('WIPED', 100, REF));
    mockHeight.mockResolvedValue(0);
    let answer: (v: unknown) => void = () => undefined;
    mockStatus.mockImplementation(() => new Promise(res => (answer = res)));
    const settling = settleOpenBuys(ME);
    await new Promise(res => setTimeout(res, 10)); // the height is read; the look-up is pending
    expect(mockStatus).toHaveBeenCalledTimes(1);
    wipe();
    answer(confirmed(9));
    const settled = await settling;
    expect(mockRecord).not.toHaveBeenCalled();
    expect(usePresaleOpenBuyStore.getState()).toMatchObject({buys: [], recorded: []});
    expect([...mockDisk.keys()]).toEqual([]); // neither the registry nor the referral capture was written back
    expect(settled.landed).toEqual([]);
    expect(sigs(settled.open)).toEqual(['WIPED']);
  });

  it('2u: the wipe lands while the height is pending → the chain is not asked about the wiped wallet\'s buys, nothing is written', async () => {
    addOpenBuy(buy('WIPED', 100));
    let answerHeight: (h: number) => void = () => undefined;
    mockHeight.mockImplementation(() => new Promise<number>(res => (answerHeight = res)));
    mockStatus.mockResolvedValue(NOT_FOUND);
    const settling = settleOpenBuys(ME);
    await new Promise(res => setTimeout(res, 10));
    wipe();
    answerHeight(10_000); // past the margin: without the epoch the buy would be dropped (a write)
    const settled = await settling;
    expect(mockStatus).not.toHaveBeenCalled();
    expect([...mockDisk.keys()]).toEqual([]);
    expect(settled.landed).toEqual([]);
    expect(sigs(settled.open)).toEqual(['WIPED']);
  });

  it('2v (control): a wipe BEFORE a settle starts does not disturb a later settle of a new buy', async () => {
    resetOpenBuys();
    addOpenBuy(buy('NEW', 100));
    mockHeight.mockResolvedValue(0);
    mockStatus.mockResolvedValue(confirmed(4));
    const settled = await settleOpenBuys(ME);
    expect(sigs(settled.landed)).toEqual(['NEW']);
    expect(mockRecord).toHaveBeenCalledTimes(1);
    expect(usePresaleOpenBuyStore.getState().recorded).toEqual(['NEW']);
  });
});

describe('the unregistered-sign marker (Task 4 fix round 1, W1)', () => {
  beforeEach(() => resetUnregisteredSignsForTests());

  it('pending from begin until EVERY started signer has released; a release is idempotent and releases only its own sign', () => {
    expect(unregisteredSignPending()).toBe(false);
    const a = beginUnregisteredSign();
    const b = beginUnregisteredSign();
    expect(unregisteredSignPending()).toBe(true);
    a();
    a(); // twice (registered, then settled): must not release b
    expect(unregisteredSignPending()).toBe(true);
    b();
    expect(unregisteredSignPending()).toBe(false);
  });

  it('a wipe (resetOpenBuys) does not release it: the signer still runs and may still sign', () => {
    const a = beginUnregisteredSign();
    resetOpenBuys();
    expect(unregisteredSignPending()).toBe(true);
    a();
    expect(unregisteredSignPending()).toBe(false);
  });
});
