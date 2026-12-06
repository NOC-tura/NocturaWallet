/**
 * presale-buy-resend (2026-11-29). A presale buy is real mainnet money: one probe per way it could be bought
 * twice or lost. Real timers; only Date.now is moved (no jest fake timers: they hang with async act on
 * Node 22 CI). Bounded reads end after at most 300 ms here.
 */
import React from 'react';
import {render, waitFor, fireEvent, act} from '@testing-library/react-native';
import {SafeAreaProvider} from 'react-native-safe-area-context';
import {QueryClient, QueryClientProvider, useQuery} from '@tanstack/react-query';

const mockFreshSync = jest.fn<Promise<unknown>, [number | null]>(async () => ({success: true, partial: false, timestamp: 0}));
jest.mock('../../../modules/backgroundSync/backgroundSyncModule', () => ({forceFreshSync: (slot: number | null) => mockFreshSync(slot)}));
jest.mock('../../../modules/solana/withTimeout', () => {
  const actual = jest.requireActual('../../../modules/solana/withTimeout') as typeof import('../../../modules/solana/withTimeout');
  return {...actual, withTimeout: <T,>(p: Promise<T>, ms: number, label?: string) => actual.withTimeout(p, Math.min(ms, 300), label)};
});
const mockSubmitSol = jest.fn();
const mockSubmitStable = jest.fn();
jest.mock('../../../modules/presale/presaleBuyModule', () => ({
  submitPresaleBuySol: (...a: unknown[]) => mockSubmitSol(...a),
  submitPresaleBuyStablecoin: (...a: unknown[]) => mockSubmitStable(...a),
  estimateNocForSol: (sol: number, usd: number) => sol * usd * 10, // 1000 at the default $100
  estimateNocForUsd: () => 1000,
}));
jest.mock('../../../modules/keyDerivation/derivationScheme', () => ({loadTransparentScheme: () => ({kind: 'slip10', account: 0})}));
const mockRecord = jest.fn(async (_rec: unknown) => undefined);
jest.mock('../../../modules/presale/presaleModule', () => ({recordPresalePurchase: (rec: unknown) => mockRecord(rec)}));
let mockSolUsd = 100;
jest.mock('../../../hooks/useResolvedPrices', () => ({useResolvedPrices: () => ({prices: {native: {usd: mockSolUsd}}, havePrices: true})}));
const mockStatus = jest.fn();
const mockHeight = jest.fn();
const mockResend = jest.fn();
const mockTx = jest.fn();
jest.mock('../../../modules/solana/connection', () => ({
  getConnection: () => ({getSignatureStatus: mockStatus, getBlockHeight: mockHeight, sendRawTransaction: mockResend, getTransaction: mockTx}),
}));
jest.mock('../../../store/mmkv/instances', () => ({
  mmkvPublic: {set: jest.fn(), getString: jest.fn(), getBoolean: jest.fn().mockReturnValue(false), remove: jest.fn()},
  mmkvSecure: jest.fn().mockReturnValue(null),
  initSecureMmkv: jest.fn(),
  onSecureMmkvReady: jest.fn(),
  onSecureMmkvReset: jest.fn(),
}));

import {PresaleBuyStatusScreen} from '../PresaleBuyStatusScreen';
import {useWalletStore} from '../../../store/zustand/walletStore';
import {useReferralCaptureStore} from '../../../store/zustand/referralCaptureStore';
import {usePresaleOpenBuyStore} from '../../../store/zustand/presaleOpenBuyStore';
import {
  addOpenBuy,
  listOpenBuys,
  settleOpenBuys,
  presaleBuyInFlight,
  unregisteredSignPending,
  resetUnregisteredSignsForTests,
} from '../../../modules/presale/openBuys';

const {SendMaybeSentError} = jest.requireActual('../../../modules/solana/landedSignature') as typeof import('../../../modules/solana/landedSignature');
const {BackHandler, Alert} = jest.requireActual('react-native') as typeof import('react-native');

const BUYER = 'Buyer1111111111111111111111111111111111111';
const REF = 'Ref11111111111111111111111111111111111111111';
const RAW = new Uint8Array([1, 2, 3]);
const sent = (signature: string, lastValidBlockHeight: number, effectiveReferrerAddress: string | null = null) => ({signature, lastValidBlockHeight, effectiveReferrerAddress});
const maybeSent = (signature: string, lastValidBlockHeight: number, referrer: string | null) =>
  Object.assign(new SendMaybeSentError(signature, lastValidBlockHeight, new Error('socket hang up')), {effectiveReferrerAddress: referrer});
/** a signer as Task 1 built it: it reports the signed buy first; then its broadcast ends as told */
const signs =
  (signature: string, lastValidBlockHeight: number, referrer: string | null, end: 'accepted' | 'maybe' | 'never') =>
  async (...a: unknown[]) => {
    const opts = a[a.length - 1] as {onSigned?: (s: object) => void} | undefined;
    opts?.onSigned?.({signature, lastValidBlockHeight, effectiveReferrerAddress: referrer, rawTransaction: RAW});
    if (end === 'never') return new Promise(() => undefined);
    if (end === 'maybe') throw maybeSent(signature, lastValidBlockHeight, referrer);
    return sent(signature, lastValidBlockHeight, referrer);
  };
const NOT_FOUND = {value: null};
const confirmed = (slot: number) => ({value: {confirmationStatus: 'confirmed', slot}});
const LANDED_FAILED = {value: {confirmationStatus: 'confirmed', slot: 9, err: {InstructionError: [0, 'Custom']}}};
const rpcDown = async () => {
  throw new Error('rpc down');
};
const never = () => new Promise<never>(() => undefined);
/** the poll is cache-only (no config); every decision goes through the history look-up */
const statusBy = (poll: (sig: string) => unknown, history: (sig: string) => unknown) =>
  mockStatus.mockImplementation(async (sig: string, cfg?: {searchTransactionHistory?: boolean}) => (cfg?.searchTransactionHistory ? history(sig) : poll(sig)));
const openBuy = (signature: string, lastValidBlockHeight: number) => ({
  signature,
  lastValidBlockHeight,
  record: {txHash: signature, buyerAddress: BUYER, paymentToken: 'SOL' as const, paymentAmount: 1, nocAmount: 1000, usdValue: 100, stage: 1},
});

let backHandlers: Array<() => boolean | null | undefined> = [];
let addListener: jest.SpyInstance;
let alertSpy: jest.SpyInstance;
let nowSpy: jest.SpyInstance | null = null;
const jumpClock = (ms: number) => {
  const realNow = Date.now.bind(Date);
  nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => realNow() + ms);
};
const pressBack = () => backHandlers[backHandlers.length - 1]?.();
const tick = (ms: number) =>
  act(async () => {
    await new Promise(r => setTimeout(r, ms));
  });

interface Handlers {
  onDashboard: jest.Mock;
  onClose: jest.Mock;
}
const screen = (h: Handlers, paymentToken: 'SOL' | 'USDC' = 'SOL', isFocused = true) => (
  <QueryClientProvider client={new QueryClient()}>
    <SafeAreaProvider initialMetrics={{insets: {top: 0, bottom: 0, left: 0, right: 0}, frame: {x: 0, y: 0, width: 0, height: 0}}}>
      <PresaleBuyStatusScreen paymentToken={paymentToken} amountBaseUnits="1000000000" onDashboard={h.onDashboard} onClose={h.onClose} isFocused={isFocused} />
    </SafeAreaProvider>
  </QueryClientProvider>
);
const show = (paymentToken: 'SOL' | 'USDC' = 'SOL') => {
  const h: Handlers = {onDashboard: jest.fn(), onClose: jest.fn()};
  return {...render(screen(h, paymentToken)), ...h};
};

beforeEach(() => {
  mockFreshSync.mockClear();
  mockTx.mockReset().mockResolvedValue(null);
  mockSolUsd = 100;
  mockSubmitSol.mockReset();
  mockSubmitStable.mockReset();
  mockStatus.mockReset();
  mockHeight.mockReset();
  mockResend.mockReset().mockResolvedValue('x');
  mockRecord.mockClear();
  usePresaleOpenBuyStore.setState({buys: [], recorded: []});
  resetUnregisteredSignsForTests();
  useWalletStore.setState({publicKey: BUYER});
  useReferralCaptureStore.getState().clearCapturedReferrer();
  backHandlers = [];
  addListener = jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_e, h) => {
    backHandlers.push(h);
    return {remove: () => (backHandlers = backHandlers.filter(x => x !== h))};
  });
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
});
afterEach(() => {
  addListener.mockRestore();
  alertSpy.mockRestore();
  nowSpy?.mockRestore();
  nowSpy = null;
});

describe('C2 — the copy is true at every moment and nothing can hang the screen', () => {
  it('3a: before signing "Preparing your order…" / "Nothing has been sent yet"; once signed "Sending your order…" (never "Nothing has been sent yet"), the buy is in the registry; accepted → "Order pending"', async () => {
    let release: () => void = () => undefined;
    mockSubmitSol.mockImplementationOnce(async (...a: unknown[]) => {
      await new Promise<void>(res => (release = res));
      return signs('P1', 1000, null, 'never')(...a);
    });
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByText('Preparing your order…')).toBeTruthy(), {timeout: 5_000});
    expect(r.getByText('Nothing has been sent yet')).toBeTruthy();
    expect(listOpenBuys(BUYER)).toEqual([]);
    await act(async () => release());
    await waitFor(() => expect(r.getByText('Sending your order…')).toBeTruthy(), {timeout: 5_000});
    expect(r.queryByText('Nothing has been sent yet')).toBeNull();
    expect(listOpenBuys(BUYER).map(b => b.signature)).toEqual(['P1']);
    r.unmount();

    mockSubmitSol.mockImplementationOnce(signs('P2', 1000, null, 'accepted'));
    usePresaleOpenBuyStore.setState({buys: [], recorded: []});
    const s = show();
    await waitFor(() => expect(s.getByText('Order pending')).toBeTruthy(), {timeout: 5_000});
    s.unmount();
  });

  it('3b (Review Focus 4, RV2): the signer never returns after signing → the buy is watched anyway: it confirms → "Purchase complete", recorded once', async () => {
    useReferralCaptureStore.getState().setCapturedReferrer(REF);
    mockSubmitSol.mockImplementationOnce(signs('P1', 1000, REF, 'never'));
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByText('Sending your order…')).toBeTruthy());
    // watched from the registry, not only from this screen's memory
    expect(listOpenBuys(BUYER).map(b => b.signature)).toEqual(['P1']);
    mockStatus.mockResolvedValue(confirmed(41));
    await waitFor(() => expect(r.getByText('Purchase complete')).toBeTruthy());
    expect(r.getByText('41')).toBeTruthy();
    expect(mockRecord).toHaveBeenCalledTimes(1);
    expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({txHash: 'P1', buyerAddress: BUYER, paymentToken: 'SOL', referrerAddress: REF}));
    expect(useReferralCaptureStore.getState().capturedReferrer).toBeNull();
    expect(listOpenBuys(BUYER)).toEqual([]);
    r.unmount();
  });

  it('3c (RV1): reads that never settle are bounded → after UNREACHABLE_DONE_MS "Can\'t reach the network", Done and the Solscan link, no Retry', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 1000, null, 'accepted'));
    mockStatus.mockImplementation(never);
    mockHeight.mockImplementation(never);
    const r = show();
    await waitFor(() => expect(r.getByText('Order pending')).toBeTruthy());
    jumpClock(121_000);
    await waitFor(() => expect(r.getByText("Can't reach the network")).toBeTruthy(), {timeout: 10_000});
    expect(r.getByText('This purchase may still arrive. Wait a few minutes, then check your allocation on the Presale screen before buying again.')).toBeTruthy();
    expect(r.getByTestId('presale-status-done')).toBeTruthy();
    expect(r.getByTestId('presale-status-solscan')).toBeTruthy();
    expect(r.queryByTestId('presale-status-retry')).toBeNull();
    expect(mockSubmitSol).toHaveBeenCalledTimes(1);
    r.unmount();
  }, 30_000);
});

describe('finding 2 — a broadcast that failed after signing is watched, never bought again while it can land', () => {
  it('3d: "May have been sent — checking", no Retry, no Done; it confirms → recorded with the referrer the error carried; 1 signature', async () => {
    mockSubmitSol.mockRejectedValueOnce(maybeSent('P1', 1000, REF)); // a signer that only throws (no onSigned)
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByText('May have been sent — checking')).toBeTruthy());
    expect(r.queryByText('Purchase failed')).toBeNull();
    expect(r.queryByTestId('presale-status-retry')).toBeNull();
    expect(r.queryByTestId('presale-status-done')).toBeNull();
    mockStatus.mockResolvedValue(confirmed(70));
    await waitFor(() => expect(r.getByText('Purchase complete')).toBeTruthy());
    expect(mockSubmitSol).toHaveBeenCalledTimes(1);
    expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({txHash: 'P1', referrerAddress: REF}));
    r.unmount();
  });

  it('3e (probe: broadcast throws, then Retry): no Retry until past the margin AND not found; the Retry asks about that signature in history before signing', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 10, null, 'maybe')).mockImplementationOnce(signs('P2', 1000, null, 'accepted'));
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByText('May have been sent — checking')).toBeTruthy());
    await waitFor(() => expect(mockHeight).toHaveBeenCalled(), {timeout: 15_000});
    expect(r.queryByTestId('presale-status-retry')).toBeNull();
    mockHeight.mockResolvedValue(100);
    await waitFor(() => expect(r.getByText(/can no longer arrive\. No funds were sent\. Tap Retry/)).toBeTruthy(), {timeout: 15_000});
    expect(mockSubmitSol).toHaveBeenCalledTimes(1);
    expect(listOpenBuys(BUYER)).toEqual([]);
    const before = mockStatus.mock.calls.length;
    fireEvent.press(r.getByTestId('presale-status-retry'));
    await waitFor(() => expect(mockSubmitSol).toHaveBeenCalledTimes(2));
    expect(mockStatus.mock.calls.slice(before).some(c => c[0] === 'P1' && (c[1] as {searchTransactionHistory?: boolean} | undefined)?.searchTransactionHistory === true)).toBe(true);
    r.unmount();
  }, 45_000);

  it('3f (probe): it expired but DID land (the poll never saw it) → adopted at expiry, recorded, never offered as a Retry', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 10, null, 'maybe'));
    statusBy(() => NOT_FOUND, sig => (sig === 'P1' ? confirmed(88) : NOT_FOUND));
    mockHeight.mockResolvedValue(100);
    const r = show();
    await waitFor(() => expect(r.getByText('May have been sent — checking')).toBeTruthy());
    await waitFor(() => expect(r.getByText('Purchase complete')).toBeTruthy(), {timeout: 15_000});
    expect(r.getByText('88')).toBeTruthy();
    expect(mockSubmitSol).toHaveBeenCalledTimes(1);
    expect(mockRecord).toHaveBeenCalledTimes(1);
    expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({txHash: 'P1'}));
    r.unmount();
  }, 30_000);

  it('3g (probe: unknown look-up): every status read rejects, the height says expired → still checking; no "No funds were sent", no Retry, the buy stays in the registry', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 10, null, 'maybe'));
    mockStatus.mockImplementation(rpcDown);
    mockHeight.mockResolvedValue(100);
    const r = show();
    await waitFor(() => expect(r.getByText('May have been sent — checking')).toBeTruthy());
    await waitFor(() => expect(mockHeight.mock.calls.length).toBeGreaterThanOrEqual(2), {timeout: 15_000});
    expect(r.getByText('May have been sent — checking')).toBeTruthy();
    expect(r.queryByText(/No funds were sent/)).toBeNull();
    expect(r.queryByTestId('presale-status-retry')).toBeNull();
    expect(listOpenBuys(BUYER).map(b => b.signature)).toEqual(['P1']);
    r.unmount();
  }, 30_000);

  it('3h: a maybe-sent error with no referrer field is still watched; recorded with no referrer', async () => {
    mockSubmitSol.mockRejectedValueOnce(new SendMaybeSentError('P1', 1000, new Error('timeout')));
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByText('May have been sent — checking')).toBeTruthy());
    mockStatus.mockResolvedValue(confirmed(5));
    await waitFor(() => expect(r.getByText('Purchase complete')).toBeTruthy());
    expect((mockRecord.mock.calls[0][0] as {referrerAddress?: string}).referrerAddress).toBeUndefined();
    r.unmount();
  });

  it('3i (control): an error before signing is "Purchase failed" with Retry at once; nothing in the registry', async () => {
    mockSubmitSol.mockRejectedValueOnce(new Error('rpc down'));
    const r = show();
    await waitFor(() => expect(r.getByText('Purchase failed')).toBeTruthy());
    expect(r.getByTestId('presale-status-retry')).toBeTruthy();
    expect(r.queryByText('May have been sent — checking')).toBeNull();
    expect(listOpenBuys(BUYER)).toEqual([]);
    // a real failure keeps the red ring and this order's figures (the control for 3p / 3t)
    expect(r.getByTestId('presale-status-ring-failed')).toBeTruthy();
    expect(r.queryByTestId('presale-status-ring-warning')).toBeNull();
    expect(r.getByTestId('presale-status-figure')).toBeTruthy();
    r.unmount();
  });

  it('3j: maybe-sent and nothing answers for UNREACHABLE_DONE_MS → "Can\'t reach the network", only Done', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 10, null, 'maybe'));
    mockStatus.mockImplementation(rpcDown);
    mockHeight.mockImplementation(rpcDown);
    const r = show();
    await waitFor(() => expect(r.getByText('May have been sent — checking')).toBeTruthy());
    expect(r.queryByTestId('presale-status-done')).toBeNull();
    jumpClock(121_000);
    await waitFor(() => expect(r.getByText("Can't reach the network")).toBeTruthy(), {timeout: 5_000});
    expect(r.getByTestId('presale-status-done')).toBeTruthy();
    expect(r.queryByTestId('presale-status-retry')).toBeNull();
    r.unmount();
  }, 20_000);

  it('3k (review I5): the stablecoin branch — USDC maybe-sent is watched and recorded as USDC', async () => {
    mockSubmitStable.mockImplementationOnce(signs('U1', 1000, null, 'maybe'));
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0);
    const r = show('USDC');
    await waitFor(() => expect(r.getByText('May have been sent — checking')).toBeTruthy());
    expect(mockSubmitStable.mock.calls[0][0]).toBe('USDC');
    mockStatus.mockResolvedValue(confirmed(12));
    await waitFor(() => expect(r.getByText('Purchase complete')).toBeTruthy());
    expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({txHash: 'U1', paymentToken: 'USDC'}));
    expect(mockSubmitSol).not.toHaveBeenCalled();
    r.unmount();
  });
});

describe('D12 — one authorisation, one signature', () => {
  it('3l (probe): the buy expires and is not on chain → NO second signature by itself: "Transaction expired" + Retry; while it was valid the SAME bytes were re-sent', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 10, null, 'accepted')).mockImplementationOnce(signs('P2', 1000, null, 'accepted'));
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(5); // still valid
    const r = show();
    await waitFor(() => expect(mockResend).toHaveBeenCalled(), {timeout: 15_000});
    expect(mockResend.mock.calls[0][0]).toBe(RAW);
    expect(r.getByText('Order pending')).toBeTruthy();
    mockHeight.mockResolvedValue(100);
    await waitFor(() => expect(r.getByText(/Transaction expired/)).toBeTruthy(), {timeout: 15_000});
    expect(r.getByTestId('presale-status-retry')).toBeTruthy();
    expect(mockSubmitSol).toHaveBeenCalledTimes(1);
    expect(mockRecord).not.toHaveBeenCalled();
    r.unmount();
  }, 45_000);

  it('3m (D10): expired but INSIDE the 30-block margin → nothing is concluded and nothing is re-sent; past it → expired', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 10, null, 'accepted'));
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(40); // 10 + 30: expired, inside the margin
    const r = show();
    await waitFor(() => expect(mockHeight.mock.calls.length).toBeGreaterThanOrEqual(2), {timeout: 20_000});
    expect(r.getByText('Order pending')).toBeTruthy();
    expect(r.queryByTestId('presale-status-retry')).toBeNull();
    expect(mockResend).not.toHaveBeenCalled();
    mockHeight.mockResolvedValue(41);
    await waitFor(() => expect(r.getByText(/Transaction expired/)).toBeTruthy(), {timeout: 15_000});
    r.unmount();
  }, 45_000);
});

describe('finding 3 — an adopted buy is recorded like a watched one', () => {
  it('3n: at expiry the look-up finds it on chain → success, its slot, ONE record with its referrer, the capture cleared, 1 signature', async () => {
    useReferralCaptureStore.getState().setCapturedReferrer(REF);
    mockSubmitSol.mockImplementationOnce(signs('P1', 10, REF, 'accepted'));
    statusBy(() => NOT_FOUND, sig => (sig === 'P1' ? confirmed(77) : NOT_FOUND));
    mockHeight.mockResolvedValue(100);
    const r = show();
    await waitFor(() => expect(r.getByText('Purchase complete')).toBeTruthy(), {timeout: 15_000});
    expect(r.getByText('77')).toBeTruthy();
    expect(mockSubmitSol).toHaveBeenCalledTimes(1);
    expect(mockRecord).toHaveBeenCalledTimes(1);
    expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({txHash: 'P1', referrerAddress: REF}));
    expect(useReferralCaptureStore.getState().capturedReferrer).toBeNull();
    r.unmount();
  }, 30_000);

  it('3o: "expired" was a lagging node — the Retry finds the buy on chain → adopted and recorded, nothing is signed', async () => {
    let visible = false;
    mockSubmitSol.mockImplementationOnce(signs('P1', 10, null, 'accepted')).mockImplementationOnce(signs('P2', 1000, null, 'accepted'));
    statusBy(() => NOT_FOUND, sig => (sig === 'P1' && visible ? confirmed(31) : NOT_FOUND));
    mockHeight.mockResolvedValue(100);
    const r = show();
    await waitFor(() => expect(r.getByTestId('presale-status-retry')).toBeTruthy(), {timeout: 15_000});
    visible = true;
    fireEvent.press(r.getByTestId('presale-status-retry'));
    await waitFor(() => expect(r.getByText('Purchase complete')).toBeTruthy());
    expect(mockSubmitSol).toHaveBeenCalledTimes(1);
    // the entry was dropped at "expired", so the screen records it from what it kept
    expect(mockRecord).toHaveBeenCalledTimes(1);
    expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({txHash: 'P1', buyerAddress: BUYER}));
    r.unmount();
  }, 30_000);

  it('M4 (2026-12-06 review): the buy lands and FAILS → the fee left the account: the SOL balance is read again from that slot; the allocation is not', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 1000, null, 'accepted'));
    mockStatus.mockResolvedValue(LANDED_FAILED);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByTestId('presale-status-retry')).toBeTruthy());
    expect(mockFreshSync).toHaveBeenCalledTimes(1);
    expect(mockFreshSync).toHaveBeenCalledWith(9);
    r.unmount();
  }, 30_000);

  it('3p: a Retry whose look-up cannot be answered → "Could not check yet" (never "Purchase failed"), nothing signed', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 1000, null, 'accepted'));
    mockStatus.mockResolvedValue(LANDED_FAILED);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByTestId('presale-status-retry')).toBeTruthy());
    mockStatus.mockImplementation(rpcDown);
    fireEvent.press(r.getByTestId('presale-status-retry'));
    await waitFor(() => expect(r.getByText('Could not check yet')).toBeTruthy());
    expect(r.queryByText('Purchase failed')).toBeNull();
    expect(mockSubmitSol).toHaveBeenCalledTimes(1);
    // not a failure: the warning ring, never the red X; it is this screen's own order, so its figures stay
    expect(r.getByTestId('presale-status-ring-warning')).toBeTruthy();
    expect(r.queryByTestId('presale-status-ring-failed')).toBeNull();
    expect(r.getByTestId('presale-status-figure')).toBeTruthy();
    // re-review R2: the run has ended and nothing is watched — Done CLOSES the screen (it used to stay forever)
    expect(presaleBuyInFlight()).toBe(false);
    fireEvent.press(r.getByTestId('presale-status-done'));
    expect(r.onClose).toHaveBeenCalledTimes(1);
    expect(r.onDashboard).not.toHaveBeenCalled();
    r.unmount();
  });
});

describe('finding 1 — after Done the screen watches and records, and never signs', () => {
  it('3q (probe, review I5): Done, then Retry on the same still-mounted screen → refused ("closed before it finished"), no Retry button, 1 signature', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 1000, null, 'accepted')).mockImplementationOnce(signs('P2', 1000, null, 'accepted'));
    mockStatus.mockResolvedValue(LANDED_FAILED);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByTestId('presale-status-retry')).toBeTruthy());
    fireEvent.press(r.getByTestId('presale-status-done')); // the navigator would pop; here the screen stays
    expect(r.onClose).toHaveBeenCalledTimes(1);
    fireEvent.press(r.getByTestId('presale-status-retry'));
    await waitFor(() => expect(r.getByText(/closed before it finished/)).toBeTruthy());
    expect(r.queryByTestId('presale-status-retry')).toBeNull();
    expect(mockSubmitSol).toHaveBeenCalledTimes(1);
    r.unmount();
  });

  it('3r: Done on "Taking longer than usual" (keeps the screen), and the buy lands afterwards → "Purchase complete", recorded once', async () => {
    useReferralCaptureStore.getState().setCapturedReferrer(REF);
    mockSubmitSol.mockImplementationOnce(signs('P1', 1000, REF, 'accepted'));
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByText('Order pending')).toBeTruthy());
    jumpClock(91_000);
    await waitFor(() => expect(r.getByText('Taking longer than usual')).toBeTruthy(), {timeout: 5_000});
    expect(r.getByText('It has not been confirmed yet.')).toBeTruthy();
    expect(r.queryByText(/mempool/)).toBeNull();
    fireEvent.press(r.getByTestId('presale-status-done'));
    expect(r.onDashboard).toHaveBeenCalledTimes(1);
    expect(r.onClose).not.toHaveBeenCalled();
    mockStatus.mockResolvedValue(confirmed(55));
    await waitFor(() => expect(r.getByText('Purchase complete')).toBeTruthy(), {timeout: 15_000}); // a left screen polls every 5 s
    expect(mockRecord).toHaveBeenCalledTimes(1);
    expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({txHash: 'P1', referrerAddress: REF}));
    r.unmount();
  }, 30_000);

  it('3s (review I5): the screen unmounts while the Retry look-up is pending; the look-up then says "not found" → nothing is signed', async () => {
    let answer: (v: unknown) => void = () => undefined;
    mockSubmitSol.mockImplementationOnce(signs('P1', 1000, null, 'accepted')).mockImplementationOnce(signs('P2', 1000, null, 'accepted'));
    mockStatus.mockResolvedValue(LANDED_FAILED);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByTestId('presale-status-retry')).toBeTruthy());
    statusBy(() => NOT_FOUND, () => new Promise(res => (answer = res)));
    fireEvent.press(r.getByTestId('presale-status-retry'));
    await tick(50);
    r.unmount();
    answer(NOT_FOUND);
    await tick(200);
    expect(mockSubmitSol).toHaveBeenCalledTimes(1);
  });
});

describe('I3 — a buy this screen did not issue blocks a new signature until the chain answers', () => {
  it('3t (Review Focus 5): an open earlier buy → "An earlier purchase is still being checked", nothing signed, warning ring, no figures of the new order, the earlier purchase\'s own link; once it has arrived → said so, recorded once, still nothing signed; once the registry is clear → Retry signs', async () => {
    addOpenBuy(openBuy('OLD', 1000));
    mockSubmitSol.mockImplementation(signs('P1', 1000, null, 'accepted'));
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByText('An earlier purchase is still being checked')).toBeTruthy());
    expect(r.getByText('It may still arrive, so nothing new was signed. Try again in a moment.')).toBeTruthy();
    expect(mockSubmitSol).not.toHaveBeenCalled();
    // not a failure, and not this order's transaction: warning ring, no figures, no Tx hash — only the
    // earlier purchase's own, labelled link
    const notAFailure = (v: typeof r) => {
      expect(v.getByTestId('presale-status-ring-warning')).toBeTruthy();
      expect(v.queryByTestId('presale-status-ring-failed')).toBeNull();
      expect(v.queryByTestId('presale-status-figure')).toBeNull();
      expect(v.queryByText('Tx hash')).toBeNull();
      expect(v.queryByText('OLD')).toBeNull();
      expect(v.queryByTestId('presale-status-solscan')).toBeNull();
      expect(v.getByTestId('presale-status-earlier-solscan')).toBeTruthy();
      expect(v.getByText('View the earlier purchase on Solscan →')).toBeTruthy();
    };
    notAFailure(r);
    fireEvent.press(r.getByTestId('presale-status-done')); // re-review R2: this state closes too
    expect(r.onClose).toHaveBeenCalledTimes(1);
    expect(r.onDashboard).not.toHaveBeenCalled();
    r.unmount();

    statusBy(() => NOT_FOUND, sig => (sig === 'OLD' ? confirmed(3) : NOT_FOUND));
    const s = show();
    await waitFor(() => expect(s.getByText('An earlier purchase has arrived')).toBeTruthy());
    notAFailure(s);
    expect(s.queryByTestId('presale-status-retry')).toBeNull();
    expect(mockRecord).toHaveBeenCalledTimes(1);
    expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({txHash: 'OLD'}));
    expect(mockSubmitSol).not.toHaveBeenCalled();
    s.unmount();

    const t = show(); // the registry is clear now
    await waitFor(() => expect(mockSubmitSol).toHaveBeenCalledTimes(1));
    t.unmount();
  });
});

describe('reviewer note (Task 2) — the settle result is a snapshot from before its awaits', () => {
  it('3z: an earlier buy is found dead, but another buy was signed while it was being asked about → nothing signed, "still being checked"', async () => {
    let answer: (v: unknown) => void = () => undefined;
    addOpenBuy(openBuy('OLD', 10));
    mockSubmitSol.mockImplementation(signs('P1', 1000, null, 'accepted'));
    statusBy(() => NOT_FOUND, () => new Promise(res => (answer = res)));
    mockHeight.mockResolvedValue(100); // OLD is past its margin: a 'none' drops it
    const r = show();
    await waitFor(() => expect(mockStatus).toHaveBeenCalled());
    addOpenBuy(openBuy('NEW', 1000)); // signed meanwhile by another screen
    await act(async () => answer(NOT_FOUND));
    await waitFor(() => expect(r.getByText('An earlier purchase is still being checked')).toBeTruthy());
    expect(listOpenBuys(BUYER).map(b => b.signature)).toEqual(['NEW']);
    expect(mockSubmitSol).not.toHaveBeenCalled();
    r.unmount();
  });
});

describe('task-3 review fixes', () => {
  it('3r2 (review fix 2): Done on "Taking longer than usual", then the buy expires and is not found → "closed before it finished", no Retry, 1 signature, registry empty', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 10, null, 'accepted')).mockImplementationOnce(signs('P2', 1000, null, 'accepted'));
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0); // still valid
    const r = show();
    await waitFor(() => expect(r.getByText('Order pending')).toBeTruthy());
    jumpClock(91_000);
    await waitFor(() => expect(r.getByText('Taking longer than usual')).toBeTruthy(), {timeout: 5_000});
    fireEvent.press(r.getByTestId('presale-status-done'));
    expect(r.onDashboard).toHaveBeenCalledTimes(1);
    mockHeight.mockResolvedValue(100); // past the margin; the history look-up says not found
    await waitFor(() => expect(r.getByText(/closed before it finished/)).toBeTruthy(), {timeout: 15_000});
    expect(r.queryByTestId('presale-status-retry')).toBeNull();
    expect(r.queryByText(/Tap Retry/)).toBeNull();
    expect(mockSubmitSol).toHaveBeenCalledTimes(1);
    expect(listOpenBuys(BUYER)).toEqual([]);
    r.unmount();
  }, 30_000);

  it('3ab (review fix 3): the poll shows a confirmed error while the signer is still running → Retry is disabled ("Sending…") and starts nothing; once the signer ends it is enabled', async () => {
    let finish: () => void = () => undefined;
    mockSubmitSol
      .mockImplementationOnce(async (...a: unknown[]) => {
        const opts = a[a.length - 1] as {onSigned?: (s: object) => void};
        opts.onSigned?.({signature: 'P1', lastValidBlockHeight: 1000, effectiveReferrerAddress: null, rawTransaction: RAW});
        await new Promise<void>(res => (finish = res)); // still inside its broadcast tries
        return sent('P1', 1000);
      })
      .mockImplementationOnce(signs('P2', 1000, null, 'accepted'));
    mockStatus.mockResolvedValue(LANDED_FAILED);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByText('Purchase failed')).toBeTruthy());
    const retry = () => r.getByTestId('presale-status-retry');
    expect(retry().props.accessibilityState?.disabled).toBe(true);
    expect(r.getByText('Sending…')).toBeTruthy();
    fireEvent.press(retry());
    await tick(300);
    expect(mockSubmitSol).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    await waitFor(() => expect(retry().props.accessibilityState?.disabled).toBe(false));
    fireEvent.press(retry());
    await waitFor(() => expect(mockSubmitSol).toHaveBeenCalledTimes(2));
    r.unmount();
  });

  it('3ad (re-review R1): a second Retry tap handled before the "submitting" commit (the handler still sees the old render) starts no second signer', async () => {
    let secondTap: () => void = () => undefined;
    mockSubmitSol
      .mockRejectedValueOnce(new Error('rpc down')) // before signing: nothing issued, the registry empty
      .mockImplementationOnce(async (...a: unknown[]) => {
        secondTap(); // the still-rendered Retry, tapped again at signer start
        // the keychain and the pre-sign reads take time: no onSigned (no registry entry) for a while yet
        await new Promise(res => setTimeout(res, 200));
        return signs('P2', 1000, null, 'never')(...a);
      })
      .mockImplementation(signs('P3', 1000, null, 'never'));
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByText('Purchase failed')).toBeTruthy());
    const staleRetry = r.getByTestId('presale-status-retry');
    // the handler of THIS render — what a tap queued before the next commit runs (closure: signerRunning false)
    let node: typeof staleRetry | null = staleRetry;
    while (node && typeof node.props.onPress !== 'function') node = node.parent;
    const staleHandler = node?.props.onPress as () => void;
    expect(typeof staleHandler).toBe('function');
    secondTap = () => act(() => staleHandler());
    fireEvent.press(staleRetry);
    await waitFor(() => expect(mockSubmitSol).toHaveBeenCalledTimes(2));
    await tick(600);
    expect(mockSubmitSol).toHaveBeenCalledTimes(2); // the first attempt + ONE Retry signer
    r.unmount();
  });

  it('3ac (review fix 5): a signer that never called onSigned returns, and the registry cannot be written → the buy is still watched and recorded; the screen does not hang on "Preparing"', async () => {
    mockSubmitSol.mockImplementationOnce(async () => sent('P1', 1000));
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0);
    const realSetState = usePresaleOpenBuyStore.setState;
    const setSpy = jest.spyOn(usePresaleOpenBuyStore, 'setState').mockImplementationOnce(() => {
      throw new Error('storage full');
    });
    const r = show();
    await waitFor(() => expect(r.getByText('Order pending')).toBeTruthy(), {timeout: 5_000});
    expect(setSpy).toHaveBeenCalled();
    setSpy.mockRestore();
    expect(usePresaleOpenBuyStore.setState).toBe(realSetState);
    expect(r.queryByText('Nothing has been sent yet')).toBeNull();
    mockStatus.mockResolvedValue(confirmed(19));
    await waitFor(() => expect(r.getByText('Purchase complete')).toBeTruthy());
    expect(mockRecord).toHaveBeenCalledTimes(1);
    expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({txHash: 'P1', buyerAddress: BUYER}));
    r.unmount();
  });
});

describe('copy and the in-flight flag', () => {
  it('3u: a Retry after an issued attempt says "Trying again…", never "Nothing has been sent yet"', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 1000, null, 'accepted')).mockImplementationOnce(() => new Promise(() => undefined));
    mockStatus.mockResolvedValue(LANDED_FAILED);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByTestId('presale-status-retry')).toBeTruthy());
    fireEvent.press(r.getByTestId('presale-status-retry'));
    await waitFor(() => expect(mockSubmitSol).toHaveBeenCalledTimes(2));
    expect(r.getByText('Trying again…')).toBeTruthy();
    expect(r.queryByText('Nothing has been sent yet')).toBeNull();
    r.unmount();
  });

  it('3v (ruling O4): the in-flight flag is set only while preparing / sending / pending / checking — not when slow, not on success, not after unmount', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 1000, null, 'accepted'));
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByText('Order pending')).toBeTruthy());
    expect(presaleBuyInFlight()).toBe(true);
    jumpClock(91_000);
    await waitFor(() => expect(r.getByText('Taking longer than usual')).toBeTruthy(), {timeout: 5_000});
    expect(presaleBuyInFlight()).toBe(false);
    mockStatus.mockResolvedValue(confirmed(1));
    await waitFor(() => expect(r.getByText('Purchase complete')).toBeTruthy());
    expect(presaleBuyInFlight()).toBe(false);
    r.unmount();

    mockSubmitSol.mockImplementationOnce(signs('P2', 1000, null, 'accepted'));
    mockStatus.mockResolvedValue(NOT_FOUND);
    const s = show();
    await waitFor(() => expect(presaleBuyInFlight()).toBe(true));
    s.unmount();
    expect(presaleBuyInFlight()).toBe(false);
  }, 20_000);
});

describe('re-review r3 — the Home tab is not refused for a screen the user has left', () => {
  it('3y (ruling O4, the `!left` half): maybe-sent → "Can\'t reach the network" → Done → the network answers again → the left screen is "checking" (in flight) underneath, but the flag stays false', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 1000, null, 'maybe'));
    mockStatus.mockImplementation(rpcDown);
    mockHeight.mockImplementation(rpcDown);
    const r = show();
    await waitFor(() => expect(r.getByText('May have been sent — checking')).toBeTruthy());
    expect(presaleBuyInFlight()).toBe(true); // positive control: on the screen, in flight
    jumpClock(121_000);
    await waitFor(() => expect(r.getByText("Can't reach the network")).toBeTruthy(), {timeout: 5_000});
    fireEvent.press(r.getByTestId('presale-status-done'));
    expect(r.onDashboard).toHaveBeenCalledTimes(1);
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0); // the network is back; the buy is still valid
    await waitFor(() => expect(r.getByText('May have been sent — checking')).toBeTruthy(), {timeout: 15_000}); // a left screen polls every 5 s
    expect(presaleBuyInFlight()).toBe(false);
    r.unmount();
  }, 40_000);
});

describe('re-review r2 — one POST per signature; an error is final only once confirmed', () => {
  it('3w (R1): Done on "Taking longer than usual"; a settle elsewhere (confirm screen / dashboard) records the buy; the still-mounted screen then sees it confirmed → "Purchase complete" and STILL one record', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 1000, REF, 'accepted'));
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByText('Order pending')).toBeTruthy());
    jumpClock(91_000);
    await waitFor(() => expect(r.getByText('Taking longer than usual')).toBeTruthy(), {timeout: 5_000});
    fireEvent.press(r.getByTestId('presale-status-done'));
    mockStatus.mockResolvedValue(confirmed(60));
    const settled = await settleOpenBuys(BUYER);
    expect(settled.landed.map(b => b.signature)).toEqual(['P1']);
    expect(mockRecord).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(r.getByText('Purchase complete')).toBeTruthy(), {timeout: 15_000});
    expect(mockRecord).toHaveBeenCalledTimes(1);
    expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({txHash: 'P1', referrerAddress: REF}));
    r.unmount();
  }, 30_000);

  it('3x (R6): "processed" is not final either way — without an error it is no success (nothing recorded), with one no failure; confirmed with the error → "Purchase failed" + Retry, the entry gone', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 1000, null, 'accepted'));
    // review fix 1: processed and NO error — a fork that may be abandoned, not "Purchase complete"
    mockStatus.mockResolvedValue({value: {confirmationStatus: 'processed', slot: 9, err: null}});
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByText('Order pending')).toBeTruthy());
    await tick(1_500); // three polls
    expect(r.getByText('Order pending')).toBeTruthy();
    expect(r.queryByText('Purchase complete')).toBeNull();
    expect(mockRecord).not.toHaveBeenCalled();
    expect(listOpenBuys(BUYER).map(b => b.signature)).toEqual(['P1']);
    mockStatus.mockResolvedValue({value: {confirmationStatus: 'processed', slot: 9, err: {InstructionError: [0, 'Custom']}}});
    await tick(1_500); // three polls
    expect(r.getByText('Order pending')).toBeTruthy();
    expect(r.queryByTestId('presale-status-retry')).toBeNull();
    expect(listOpenBuys(BUYER).map(b => b.signature)).toEqual(['P1']);
    mockStatus.mockResolvedValue(LANDED_FAILED);
    await waitFor(() => expect(r.getByText('Purchase failed')).toBeTruthy());
    expect(r.getByTestId('presale-status-retry')).toBeTruthy();
    expect(listOpenBuys(BUYER)).toEqual([]);
    r.unmount();
  });
});

describe('Back — a buy in flight cannot be dropped; otherwise Back is Done', () => {
  it('4a: Back while preparing, sending and pending is refused (an alert, no navigation)', async () => {
    let release: () => void = () => undefined;
    let accept: (v: unknown) => void = () => undefined;
    mockSubmitSol.mockImplementationOnce(async (...a: unknown[]) => {
      await new Promise<void>(res => (release = res));
      const opts = a[a.length - 1] as {onSigned?: (s: object) => void};
      opts.onSigned?.({signature: 'P1', lastValidBlockHeight: 1000, effectiveReferrerAddress: null, rawTransaction: RAW});
      return new Promise(res => (accept = res));
    });
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByText('Preparing your order…')).toBeTruthy());
    expect(pressBack()).toBe(true);
    await act(async () => release());
    await waitFor(() => expect(r.getByText('Sending your order…')).toBeTruthy());
    expect(pressBack()).toBe(true);
    await act(async () => accept(sent('P1', 1000)));
    await waitFor(() => expect(r.getByText('Order pending')).toBeTruthy());
    expect(pressBack()).toBe(true);
    expect(alertSpy).toHaveBeenCalledTimes(3);
    expect(alertSpy).toHaveBeenLastCalledWith('Purchase in progress', expect.stringMatching(/made twice/));
    expect(r.onDashboard).not.toHaveBeenCalled();
    expect(r.onClose).not.toHaveBeenCalled();
    r.unmount();
  });

  it('4b: Back while "May have been sent — checking" is refused too', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 1000, null, 'maybe'));
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByText('May have been sent — checking')).toBeTruthy());
    expect(pressBack()).toBe(true);
    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(r.onDashboard).not.toHaveBeenCalled();
    r.unmount();
  });

  it('4c: Back on "Taking longer than usual" leaves and KEEPS the screen (onDashboard); Back on success and on a plain failure CLOSES it (onClose)', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 1000, null, 'accepted'));
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByText('Order pending')).toBeTruthy());
    jumpClock(91_000);
    await waitFor(() => expect(r.getByText('Taking longer than usual')).toBeTruthy(), {timeout: 5_000});
    let handled: boolean | null | undefined;
    act(() => {
      handled = pressBack(); // leave() → setLeft: a state update
    });
    expect(handled).toBe(true);
    expect(r.onDashboard).toHaveBeenCalledTimes(1);
    expect(r.onClose).not.toHaveBeenCalled();
    mockStatus.mockResolvedValue(confirmed(2));
    await waitFor(() => expect(r.getByText('Purchase complete')).toBeTruthy(), {timeout: 15_000});
    expect(pressBack()).toBe(true);
    expect(r.onClose).toHaveBeenCalledTimes(1);
    r.unmount();
    nowSpy?.mockRestore();
    nowSpy = null;

    mockSubmitSol.mockRejectedValueOnce(new Error('rpc down'));
    const f = show();
    await waitFor(() => expect(f.getByText('Purchase failed')).toBeTruthy());
    expect(pressBack()).toBe(true);
    expect(f.onClose).toHaveBeenCalledTimes(1);
    expect(f.onDashboard).not.toHaveBeenCalled();
    expect(alertSpy).not.toHaveBeenCalled();
    f.unmount();
  }, 40_000);

  it('4d (Review Focus 6): a status screen that is not focused does not handle Back at all', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 1000, null, 'accepted'));
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0);
    const h: Handlers = {onDashboard: jest.fn(), onClose: jest.fn()};
    const r = render(screen(h, 'SOL', true));
    await waitFor(() => expect(r.getByText('Order pending')).toBeTruthy());
    expect(backHandlers.length).toBe(1);
    r.rerender(screen(h, 'SOL', false));
    await waitFor(() => expect(backHandlers.length).toBe(0));
    expect(pressBack()).toBeUndefined();
    expect(alertSpy).not.toHaveBeenCalled();
    r.unmount();
  });

  it('4l (ruling: `left` resets on focus): a left screen that is "checking" underneath is not in flight for the Home tab; when the user comes BACK to it, Back and the Home tab agree again — both refused', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 1000, null, 'maybe'));
    mockStatus.mockImplementation(rpcDown);
    mockHeight.mockImplementation(rpcDown);
    const h: Handlers = {onDashboard: jest.fn(), onClose: jest.fn()};
    const r = render(screen(h, 'SOL', true));
    await waitFor(() => expect(r.getByText('May have been sent — checking')).toBeTruthy());
    jumpClock(121_000);
    await waitFor(() => expect(r.getByText("Can't reach the network")).toBeTruthy(), {timeout: 5_000});
    fireEvent.press(r.getByTestId('presale-status-done'));
    r.rerender(screen(h, 'SOL', false)); // the dashboard is above it
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0);
    await waitFor(() => expect(r.getByText('May have been sent — checking')).toBeTruthy(), {timeout: 15_000});
    expect(presaleBuyInFlight()).toBe(false); // left: the Home tab pops
    expect(pressBack()).toBeUndefined(); // not focused: no Back handling
    r.rerender(screen(h, 'SOL', true)); // Back on the dashboard returned to it
    await waitFor(() => expect(presaleBuyInFlight()).toBe(true)); // the Home tab is refused again…
    expect(pressBack()).toBe(true); // …and so is Back
    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(h.onDashboard).toHaveBeenCalledTimes(1);
    r.unmount();
  }, 40_000);
});

describe('task-4 review concern — the lock holds from the moment the signer starts', () => {
  it('4m: a Retry signer that starts before the "submitting" render\'s effects have run (the flag and the Back listener still hold the "failed" values) — the Home-tab flag is already set, Back and the stale Done are refused; the lock ends with onSigned and with a pre-sign failure', async () => {
    const atStart: {flag: boolean | null; back: unknown; staleBack: boolean | null} = {flag: null, back: null, staleBack: null};
    let failedBack: (() => boolean | null | undefined) | undefined;
    let staleDone: () => void = () => undefined;
    let release: () => void = () => undefined;
    mockSubmitSol
      .mockRejectedValueOnce(new Error('rpc down')) // before signing: nothing issued, the registry empty
      .mockImplementationOnce(async (...a: unknown[]) => {
        // the window: the Back listener registered by the "failed" render is still the one installed
        atStart.staleBack = failedBack !== undefined && backHandlers[backHandlers.length - 1] === failedBack;
        atStart.flag = presaleBuyInFlight();
        atStart.back = pressBack();
        staleDone(); // the still-rendered Done, tapped at signer start
        await new Promise<void>(res => (release = res)); // the keychain and the pre-sign reads: no onSigned yet
        return signs('P2', 1000, null, 'never')(...a);
      });
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByText('Purchase failed')).toBeTruthy());
    expect(presaleBuyInFlight()).toBe(false); // a pre-sign failure holds no lock
    failedBack = backHandlers[backHandlers.length - 1];
    const handlerOf = (testID: string) => {
      let node: ReturnType<typeof r.getByTestId> | null = r.getByTestId(testID);
      while (node && typeof node.props.onPress !== 'function') node = node.parent;
      return node?.props.onPress as () => void;
    };
    staleDone = handlerOf('presale-status-done');
    const retryTap = handlerOf('presale-status-retry');
    expect(typeof staleDone).toBe('function');
    // The tap as the device runs it — NOT inside act(): the Retry render and the effects go through the
    // scheduler. settleOpenBuys of an empty registry resolves in microtasks, so the signer starts before the
    // passive effects of the "submitting" render run: the in-flight flag and the Back listener are still the
    // "failed" render's (as 3ad), and a tap queued meanwhile still reaches the old Done.
    // The deliberate un-act'ed tap: React reports it once ("not wrapped in act") — expected, asserted, silenced
    // for this one call only.
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    retryTap();
    const errors = errSpy.mock.calls.map(c => String(c[0]));
    errSpy.mockRestore();
    expect(errors.length).toBe(1);
    expect(errors[0]).toMatch(/not wrapped in act/);
    await waitFor(() => expect(mockSubmitSol).toHaveBeenCalledTimes(2));
    expect(atStart.staleBack).toBe(true); // the instrument: the signer did start inside the window
    expect(atStart.flag).toBe(true);
    expect(atStart.back).toBe(true);
    expect(alertSpy).toHaveBeenCalledTimes(2);
    expect(alertSpy).toHaveBeenLastCalledWith('Purchase in progress', expect.stringMatching(/made twice/));
    expect(r.onClose).not.toHaveBeenCalled();
    expect(r.onDashboard).not.toHaveBeenCalled();
    await act(async () => release());
    await waitFor(() => expect(r.getByText('Sending your order…')).toBeTruthy());
    // signed and in the registry: from here the stage alone decides — slow is not in flight
    jumpClock(91_000);
    await waitFor(() => expect(r.getByText('Taking longer than usual')).toBeTruthy(), {timeout: 5_000});
    expect(presaleBuyInFlight()).toBe(false);
    r.unmount();
  }, 20_000);

  it('4n: the screen unmounts while its signer has not signed yet → the lock goes with it (the Home tab is not refused for a screen that is gone)', async () => {
    mockSubmitSol.mockImplementationOnce(() => new Promise(() => undefined));
    const r = show();
    await waitFor(() => expect(mockSubmitSol).toHaveBeenCalledTimes(1));
    expect(presaleBuyInFlight()).toBe(true);
    r.unmount();
    expect(presaleBuyInFlight()).toBe(false);
    expect(unregisteredSignPending()).toBe(true); // …but the gate's marker does not go with it (W1)
  });
});

describe('fix round 1 — the gate marker outlives the screen (W1), a synchronous throw releases everything (M1)', () => {
  it('4o (W1): the screen unmounts mid-sign (session expiry); a new screen\'s gate refuses ("still being checked", nothing signed) until the old signer settles — a reject releases the marker, then Retry signs', async () => {
    let rejectA: (e: Error) => void = () => undefined;
    mockSubmitSol
      .mockImplementationOnce(() => new Promise((_res, rej) => (rejectA = rej)))
      .mockImplementationOnce(signs('P2', 1000, null, 'never'));
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0);
    const a = show();
    await waitFor(() => expect(mockSubmitSol).toHaveBeenCalledTimes(1));
    a.unmount();
    expect(unregisteredSignPending()).toBe(true);
    const b = show();
    await waitFor(() => expect(b.getByText('An earlier purchase is still being checked')).toBeTruthy());
    expect(b.getByText('It may still arrive, so nothing new was signed. Try again in a moment.')).toBeTruthy();
    expect(mockSubmitSol).toHaveBeenCalledTimes(1);
    await act(async () => rejectA(new Error('keychain cancelled')));
    expect(unregisteredSignPending()).toBe(false);
    fireEvent.press(b.getByTestId('presale-status-retry'));
    await waitFor(() => expect(mockSubmitSol).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(b.getByText('Sending your order…')).toBeTruthy());
    b.unmount();
  });

  it('4p (W1): the unmounted screen\'s signer registers its buy (onSigned) → the marker is released, and from then the registry gates the new screen', async () => {
    let signA: () => void = () => undefined;
    mockSubmitSol.mockImplementationOnce(async (...a: unknown[]) => {
      await new Promise<void>(res => (signA = res));
      return signs('P1', 1000, null, 'never')(...a);
    });
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0);
    const a = show();
    await waitFor(() => expect(mockSubmitSol).toHaveBeenCalledTimes(1));
    a.unmount();
    expect(unregisteredSignPending()).toBe(true);
    await act(async () => signA());
    expect(unregisteredSignPending()).toBe(false); // released by the registration, though the signer still runs
    expect(listOpenBuys(BUYER).map(b => b.signature)).toEqual(['P1']);
    const b = show();
    await waitFor(() => expect(b.getByText('An earlier purchase is still being checked')).toBeTruthy());
    expect(mockSubmitSol).toHaveBeenCalledTimes(1);
    b.unmount();
  });

  it('4q (M1, Task 3 R2): a signer that throws synchronously → "Purchase failed", the lock, the flag and the marker are all released; Retry is enabled ("Retry", not "Sending…") and signs; Back closes', async () => {
    mockSubmitSol
      .mockImplementationOnce(() => {
        throw new Error('sync boom');
      })
      .mockImplementationOnce(signs('P2', 1000, null, 'never'));
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByText('Purchase failed')).toBeTruthy());
    await waitFor(() => expect(r.getByTestId('presale-status-retry').props.accessibilityState?.disabled).toBe(false));
    expect(r.getByText('Retry')).toBeTruthy();
    expect(presaleBuyInFlight()).toBe(false);
    expect(unregisteredSignPending()).toBe(false);
    fireEvent.press(r.getByTestId('presale-status-retry'));
    await waitFor(() => expect(mockSubmitSol).toHaveBeenCalledTimes(2));
    r.unmount();

    // …and Back is not held by a lock nobody releases: it closes (a fresh registry: P2 above is open in it)
    usePresaleOpenBuyStore.setState({buys: [], recorded: []});
    mockSubmitSol.mockImplementationOnce(() => {
      throw new Error('sync boom');
    });
    const b = show();
    await waitFor(() => expect(b.getByText('Purchase failed')).toBeTruthy());
    await waitFor(() => expect(b.getByTestId('presale-status-retry').props.accessibilityState?.disabled).toBe(false));
    expect(pressBack()).toBe(true);
    expect(b.onClose).toHaveBeenCalledTimes(1);
    expect(alertSpy).not.toHaveBeenCalled();
    b.unmount();
  });
});

describe('final review M5 / M7', () => {
  /**
   * A dashboard mounted under the status screen whose FIRST allocation read is still in flight when the buy
   * lands (Done on "slow" pushed a new dashboard). A bare invalidation joins that read and keeps its pre-buy
   * answer as fresh; the refresh must discard it and read again.
   */
  const withAllocation = () => {
    let answerFirst: (v: string) => void = () => undefined;
    const alloc = jest
      .fn<Promise<string>, []>()
      .mockImplementationOnce(() => new Promise<string>(res => (answerFirst = res)))
      .mockImplementation(async () => 'AFTER');
    const qc = new QueryClient({defaultOptions: {queries: {retry: false}}});
    function Allocation() {
      useQuery({queryKey: ['presaleAllocation', BUYER], queryFn: alloc, staleTime: 60_000});
      return null;
    }
    const h: Handlers = {onDashboard: jest.fn(), onClose: jest.fn()};
    const r = render(
      <QueryClientProvider client={qc}>
        <Allocation />
        <SafeAreaProvider initialMetrics={{insets: {top: 0, bottom: 0, left: 0, right: 0}, frame: {x: 0, y: 0, width: 0, height: 0}}}>
          <PresaleBuyStatusScreen paymentToken="SOL" amountBaseUnits="1000000000" onDashboard={h.onDashboard} onClose={h.onClose} isFocused />
        </SafeAreaProvider>
      </QueryClientProvider>,
    );
    return {r, alloc, qc, answerFirst: (v: string) => answerFirst(v)};
  };

  it('M5a: this buy confirms while the first allocation read is in flight → that read is discarded and the allocation is read again', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 1000, null, 'accepted'));
    mockStatus.mockResolvedValue(confirmed(5));
    mockHeight.mockResolvedValue(0);
    const {r, alloc, qc, answerFirst} = withAllocation();
    await waitFor(() => expect(r.getByText('Purchase complete')).toBeTruthy());
    // phone check 2026-12-06: the main SOL balance is read again too, from the landed slot on
    expect(mockFreshSync).toHaveBeenCalledTimes(1);
    expect(mockFreshSync).toHaveBeenCalledWith(5);
    await act(async () => answerFirst('BEFORE')); // the pre-buy answer arrives late
    await waitFor(() => expect(alloc).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(qc.getQueryData(['presaleAllocation', BUYER])).toBe('AFTER'));
    r.unmount();
  });

  it('M5b: an earlier buy is found arrived while the first allocation read is in flight → that read is discarded and the allocation is read again', async () => {
    addOpenBuy(openBuy('OLD', 1000));
    mockStatus.mockResolvedValue(confirmed(3));
    mockHeight.mockResolvedValue(0);
    const {r, alloc, qc, answerFirst} = withAllocation();
    await waitFor(() => expect(r.getByText('An earlier purchase has arrived')).toBeTruthy());
    expect(mockSubmitSol).not.toHaveBeenCalled();
    expect(mockFreshSync).toHaveBeenCalledTimes(1); // the earlier buy spent SOL too
    expect(mockFreshSync).toHaveBeenCalledWith(3);
    await act(async () => answerFirst('BEFORE'));
    await waitFor(() => expect(alloc).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(qc.getQueryData(['presaleAllocation', BUYER])).toBe('AFTER'));
    r.unmount();
  });

  it('M7: Done on "Taking longer than usual", then the buy lands with an error → "Purchase failed" with NO Retry (a left screen never signs); the entry is gone', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 1000, null, 'accepted'));
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByText('Order pending')).toBeTruthy());
    jumpClock(91_000);
    await waitFor(() => expect(r.getByText('Taking longer than usual')).toBeTruthy(), {timeout: 5_000});
    fireEvent.press(r.getByTestId('presale-status-done'));
    expect(r.onDashboard).toHaveBeenCalledTimes(1);
    mockStatus.mockResolvedValue(LANDED_FAILED);
    await waitFor(() => expect(r.getByText('Purchase failed')).toBeTruthy(), {timeout: 15_000}); // a left screen polls every 5 s
    expect(r.queryByTestId('presale-status-retry')).toBeNull();
    expect(listOpenBuys(BUYER)).toEqual([]);
    expect(mockSubmitSol).toHaveBeenCalledTimes(1);
    r.unmount();
  }, 30_000);
});

describe('honesty fix (2026-12-06): "You pay" until success; a pre-sign failure never shows a raw error', () => {
  const NETWORK_SUB = 'Could not reach the network. Nothing was signed and no funds were sent.';
  const RAW_NETWORK = 'failed to get info about account E6a21aSvPHmXUDCwsVhSrzsUFZTws6fogYGhxgYFGtQi: TypeError: Network request failed';
  const {TimeoutError} = jest.requireActual('../../../modules/solana/withTimeout') as typeof import('../../../modules/solana/withTimeout');

  it('H1: a pre-sign network rejection (the phone\'s airplane-mode error) → the exact network sentence, no raw message, "You pay" not "Paid"', async () => {
    mockSubmitSol.mockRejectedValueOnce(new Error(RAW_NETWORK));
    const r = show();
    await waitFor(() => expect(r.getByText('Purchase failed')).toBeTruthy());
    expect(r.getByText(NETWORK_SUB)).toBeTruthy();
    expect(r.queryByText(/Nothing new was signed/)).toBeNull(); // the first attempt: the full sentence
    expect(r.queryByText(RAW_NETWORK)).toBeNull();
    expect(r.queryByText(/E6a21aSv/)).toBeNull();
    expect(r.getByText(/^You pay 1(\.0+)? SOL/)).toBeTruthy();
    expect(r.queryByText(/^Paid/)).toBeNull();
    expect(listOpenBuys(BUYER)).toEqual([]);
    r.unmount();
  });

  it('H2: every network form counts — "fetch failed" (any case), withTimeout\'s own TimeoutError, and an error NAMED TimeoutError', async () => {
    const errors = [
      new Error('TypeError: FETCH FAILED'),
      new TimeoutError('presale referrer read timed out after 8000ms'),
      Object.assign(new Error('blockhash read: no answer'), {name: 'TimeoutError'}),
    ];
    for (const e of errors) {
      mockSubmitSol.mockRejectedValueOnce(e);
      const r = show();
      await waitFor(() => expect(r.getByText('Purchase failed')).toBeTruthy());
      expect(r.getByText(NETWORK_SUB)).toBeTruthy();
      expect(r.queryByText(e.message)).toBeNull();
      r.unmount();
    }
  });

  it('H3: a pre-sign non-network rejection that maps to the generic TX_SEND_FAILED → exactly "The purchase could not be prepared. Nothing was signed…"; no raw message; "You pay"', async () => {
    mockSubmitSol.mockRejectedValueOnce(new Error('keychain cancelled'));
    const r = show();
    await waitFor(() => expect(r.getByText('Purchase failed')).toBeTruthy());
    expect(r.getByText('The purchase could not be prepared. Nothing was signed and no funds were sent.')).toBeTruthy();
    expect(r.queryByText(/Transaction failed to send/)).toBeNull();
    expect(r.queryByText('keychain cancelled')).toBeNull();
    expect(r.queryByText(NETWORK_SUB)).toBeNull();
    expect(r.getByText(/^You pay /)).toBeTruthy();
    expect(r.queryByText(/^Paid/)).toBeNull();
    r.unmount();
  });

  it('H7: only insufficient SOL keeps its specific message ("Not enough SOL. Nothing was signed…"); AccountNotFound is the generic "could not be prepared"', async () => {
    const cases: Array<[Error, string]> = [
      [Object.assign(new Error('simulation failed'), {logs: ['InsufficientFunds']}), 'Not enough SOL. Nothing was signed and no funds were sent.'],
      [Object.assign(new Error('simulation failed'), {logs: ['AccountNotFound']}), 'The purchase could not be prepared. Nothing was signed and no funds were sent.'],
    ];
    for (const [e, sub] of cases) {
      mockSubmitSol.mockRejectedValueOnce(e);
      const r = show();
      await waitFor(() => expect(r.getByText('Purchase failed')).toBeTruthy());
      expect(r.getByText(sub)).toBeTruthy();
      expect(r.queryByText(/Invalid recipient address/)).toBeNull();
      expect(r.queryByText('simulation failed')).toBeNull();
      r.unmount();
    }
  });

  it('H8 (M1): a non-network error whose message says "timeout" (a biometric prompt) gets the generic copy, not "Could not reach the network"', async () => {
    mockSubmitSol.mockRejectedValueOnce(new Error('Biometric prompt timeout'));
    const r = show();
    await waitFor(() => expect(r.getByText('Purchase failed')).toBeTruthy());
    expect(r.getByText('The purchase could not be prepared. Nothing was signed and no funds were sent.')).toBeTruthy();
    expect(r.queryByText(NETWORK_SUB)).toBeNull();
    r.unmount();
  });

  it('H9 (I1, the review probe): signed → landed failed → Retry → pre-sign reject → "Nothing new was signed.", and no earlier Tx hash or Solscan link', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1SIGNATURE', 1000, null, 'accepted'));
    mockStatus.mockResolvedValue(LANDED_FAILED);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByTestId('presale-status-retry')).toBeTruthy());
    // the positive control: the landed-failed attempt shows its own hash and link
    expect(r.getByText('Tx hash')).toBeTruthy();
    expect(r.getByTestId('presale-status-solscan')).toBeTruthy();
    mockSubmitSol.mockRejectedValueOnce(new Error(RAW_NETWORK));
    fireEvent.press(r.getByTestId('presale-status-retry'));
    await waitFor(() => expect(r.getByText('Could not reach the network. Nothing new was signed.')).toBeTruthy());
    expect(r.getByText('Purchase failed')).toBeTruthy();
    expect(r.queryByText(/Nothing was signed/)).toBeNull();
    expect(r.queryByText('Tx hash')).toBeNull();
    expect(r.queryByText('Slot')).toBeNull();
    expect(r.queryByTestId('presale-status-solscan')).toBeNull();
    expect(r.queryByText(RAW_NETWORK)).toBeNull();
    // and a generic pre-sign failure on the next Retry
    mockSubmitSol.mockRejectedValueOnce(new Error('keychain cancelled'));
    fireEvent.press(r.getByTestId('presale-status-retry'));
    await waitFor(() => expect(r.getByText('The purchase could not be prepared. Nothing new was signed.')).toBeTruthy());
    expect(r.queryByText(/Nothing was signed/)).toBeNull();
    r.unmount();
  });

  it('H10 (I1 control): a Retry after a first attempt that failed pre-sign (nothing ever signed) keeps the full "Nothing was signed and no funds were sent."', async () => {
    mockSubmitSol.mockRejectedValueOnce(new Error('keychain cancelled')).mockRejectedValueOnce(new Error(RAW_NETWORK));
    const r = show();
    await waitFor(() => expect(r.getByText('The purchase could not be prepared. Nothing was signed and no funds were sent.')).toBeTruthy());
    fireEvent.press(r.getByTestId('presale-status-retry'));
    await waitFor(() => expect(r.getByText(NETWORK_SUB)).toBeTruthy());
    expect(r.queryByText(/Nothing new was signed/)).toBeNull();
    expect(mockSubmitSol).toHaveBeenCalledTimes(2);
    r.unmount();
  });

  it('H11 (I2): a rejection JSON.stringify cannot handle (undefined, a BigInt) never traps the screen — "Purchase failed" with Retry and Done', async () => {
    const rejections: unknown[] = [undefined, {lamports: 5n}, Object.assign(new Error('Network request failed'), {lamports: 5n})];
    const subs = [
      'The purchase could not be prepared. Nothing was signed and no funds were sent.',
      'The purchase could not be prepared. Nothing was signed and no funds were sent.',
      NETWORK_SUB,
    ];
    for (let k = 0; k < rejections.length; k++) {
      mockSubmitSol.mockImplementationOnce(async () => {
        throw rejections[k];
      });
      const r = show();
      await waitFor(() => expect(r.getByText('Purchase failed')).toBeTruthy());
      expect(r.getByText(subs[k])).toBeTruthy();
      expect(r.getByTestId('presale-status-retry')).toBeTruthy();
      expect(r.getByTestId('presale-status-done')).toBeTruthy();
      r.unmount();
    }
  });

  it('H12 (M3): "Order pending" and "Taking longer than usual" say "You pay", never "Paid"', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 1000, null, 'accepted'));
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByText('Order pending')).toBeTruthy());
    expect(r.getByText(/^You pay /)).toBeTruthy();
    expect(r.queryByText(/^Paid/)).toBeNull();
    jumpClock(91_000);
    await waitFor(() => expect(r.getByText('Taking longer than usual')).toBeTruthy(), {timeout: 5_000});
    expect(r.getByText(/^You pay /)).toBeTruthy();
    expect(r.queryByText(/^Paid/)).toBeNull();
    r.unmount();
  });

  it('H13 (R1-I1): a Retry whose look-up cannot answer → "Could not check yet" KEEPS the earlier attempt\'s Tx hash and Solscan link', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1SIGNATURE', 1000, null, 'accepted'));
    mockStatus.mockResolvedValue(LANDED_FAILED);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByTestId('presale-status-retry')).toBeTruthy());
    expect(r.getByText('Tx hash')).toBeTruthy();
    mockStatus.mockImplementation(rpcDown);
    fireEvent.press(r.getByTestId('presale-status-retry'));
    await waitFor(() => expect(r.getByText('Could not check yet')).toBeTruthy());
    expect(mockSubmitSol).toHaveBeenCalledTimes(1);
    expect(r.getByText('Tx hash')).toBeTruthy();
    expect(r.getByTestId('presale-status-solscan')).toBeTruthy();
    r.unmount();
  });

  it('H14 (R1-M1): a signer that never called onSigned (accepted) → lands failed → Retry pre-sign reject says "Nothing new was signed."', async () => {
    mockSubmitSol.mockImplementationOnce(async () => sent('P1', 1000));
    mockStatus.mockResolvedValue(LANDED_FAILED);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByTestId('presale-status-retry')).toBeTruthy());
    mockSubmitSol.mockRejectedValueOnce(new Error(RAW_NETWORK));
    fireEvent.press(r.getByTestId('presale-status-retry'));
    await waitFor(() => expect(r.getByText('Could not reach the network. Nothing new was signed.')).toBeTruthy());
    expect(r.queryByText(/Nothing was signed/)).toBeNull();
    r.unmount();
  });

  it('H4: success still says "Paid …" (and "You received"), never "You pay"', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 1000, null, 'accepted'));
    mockStatus.mockResolvedValue(confirmed(7));
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByText('Purchase complete')).toBeTruthy());
    expect(r.getByText(/^Paid 1(\.0+)? SOL/)).toBeTruthy();
    expect(r.getByText('You received')).toBeTruthy();
    expect(r.queryByText(/^You pay/)).toBeNull();
    r.unmount();
  });

  it('H5: a maybe-sent buy (broadcast failed after signing, even with a network message) never says "Nothing was signed" — checking, then landed-failed', async () => {
    mockSubmitSol.mockRejectedValueOnce(
      Object.assign(new SendMaybeSentError('P1', 1000, new Error('Network request failed')), {effectiveReferrerAddress: null}),
    );
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByText('May have been sent — checking')).toBeTruthy());
    expect(r.queryByText(/Nothing was signed/)).toBeNull();
    expect(r.getByText(/^You pay /)).toBeTruthy();
    mockStatus.mockResolvedValue(LANDED_FAILED);
    await waitFor(() => expect(r.getByText('Purchase failed')).toBeTruthy(), {timeout: 5_000});
    expect(r.queryByText(/Nothing was signed/)).toBeNull();
    expect(r.queryByText(NETWORK_SUB)).toBeNull();
    r.unmount();
  });

  it('H6: onSigned was called (a signature exists) and the registry write threw → the plain rejection never says "Nothing was signed"', async () => {
    mockSubmitSol.mockImplementationOnce(async (...a: unknown[]) => {
      const opts = a[a.length - 1] as {onSigned?: (s: object) => void} | undefined;
      // the real signer: a throw from onSigned stops it before its first broadcast and is rethrown plain
      opts?.onSigned?.({signature: 'P1', lastValidBlockHeight: 1000, effectiveReferrerAddress: null, rawTransaction: RAW});
      return sent('P1', 1000);
    });
    const setSpy = jest.spyOn(usePresaleOpenBuyStore, 'setState').mockImplementationOnce(() => {
      throw new Error('storage timeout');
    });
    const r = show();
    await waitFor(() => expect(r.getByText('Purchase failed')).toBeTruthy());
    setSpy.mockRestore();
    expect(r.getByText('storage timeout')).toBeTruthy(); // the raw error stays where a signature exists
    expect(r.queryByText(/Nothing was signed/)).toBeNull();
    expect(r.queryByText(NETWORK_SUB)).toBeNull();
    r.unmount();
  });
});

describe('receipt (2026-12-06): a finished purchase shows what the chain recorded, never a re-priced estimate', () => {
  const P = '6nTTJwtDuxjv8C1JMsajYQapmPAGrC3QF1w5nu9LXJvt';
  const landedLogs = [
    `Program ${P} invoke [1]`,
    'Program log: SOL amount: 1000000000 lamports, SOL price: $6160000100 (expo: -8), USD value: 6160 cents',
    'Program log: Allocation recorded: 410666675333 tokens to user, 0 referral bonus',
    `Program ${P} success`,
  ];
  const figure = (r: ReturnType<typeof show>) => r.getByTestId('presale-status-noc');

  it('R1: the buy lands → the NOC and USD value from its own transaction, with no "≈"', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 1000, null, 'accepted'));
    mockStatus.mockResolvedValue(confirmed(5));
    mockHeight.mockResolvedValue(0);
    mockTx.mockResolvedValue({meta: {err: null, logMessages: landedLogs}});
    const r = show();
    await waitFor(() => expect(r.getByText('Purchase complete')).toBeTruthy());
    await waitFor(() => expect(figure(r).props.children).toBe('410.66')); // 410.666… cut, never rounded up
    expect(r.getByText('Paid 1 SOL · $61.60')).toBeTruthy();
    expect(mockTx).toHaveBeenCalledWith('P1', {commitment: 'confirmed', maxSupportedTransactionVersion: 0});
    r.unmount();
  });

  it('R2: the receipt cannot be read → the estimate stays, marked "≈" / "~"', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 1000, null, 'accepted'));
    mockStatus.mockResolvedValue(confirmed(5));
    mockHeight.mockResolvedValue(0);
    mockTx.mockRejectedValue(new Error('down'));
    const r = show();
    await waitFor(() => expect(r.getByText('Purchase complete')).toBeTruthy());
    await waitFor(() => expect(mockTx).toHaveBeenCalled());
    expect(figure(r).props.children).toBe('≈ 1,000.00');
    expect(r.getByText('Paid 1 SOL · ~$100.00')).toBeTruthy();
    r.unmount();
  });

  it('R3: the SOL price moves after the order was shown → the estimate does not move with it', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 1000, null, 'accepted'));
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(figure(r).props.children).toBe('≈ 1,000.00'));
    mockSolUsd = 200; // the price ticks while the order is pending
    mockStatus.mockResolvedValue(confirmed(5));
    await waitFor(() => expect(r.getByText('Purchase complete')).toBeTruthy());
    expect(figure(r).props.children).toBe('≈ 1,000.00');
    expect(r.getByText('Paid 1 SOL · ~$100.00')).toBeTruthy();
    r.unmount();
  });

  it('R5: the transaction is not served yet on the first ask → asked again, and its receipt is shown', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 1000, null, 'accepted'));
    mockStatus.mockResolvedValue(confirmed(5));
    mockHeight.mockResolvedValue(0);
    mockTx.mockResolvedValueOnce(null).mockResolvedValue({meta: {err: null, logMessages: landedLogs}});
    const r = show();
    await waitFor(() => expect(r.getByText('Purchase complete')).toBeTruthy());
    expect(figure(r).props.children).toBe('≈ 1,000.00');
    await waitFor(() => expect(figure(r).props.children).toBe('410.66'), {timeout: 10_000}); // one 2 s pause; slack for a loaded CI
    expect(mockTx).toHaveBeenCalledTimes(2);
    r.unmount();
  }, 15_000);

  it('R6 (review M2): a Retry after the price moved → that attempt is estimated at the NEW price (and then kept)', async () => {
    mockSubmitSol.mockRejectedValueOnce(new Error('Network request failed'));
    const r = show();
    await waitFor(() => expect(r.getByText('Purchase failed')).toBeTruthy());
    expect(figure(r).props.children).toBe('≈ 1,000.00');
    mockSolUsd = 200; // minutes later
    mockSubmitSol.mockImplementationOnce(signs('P2', 1000, null, 'accepted'));
    mockStatus.mockResolvedValue(confirmed(5));
    mockHeight.mockResolvedValue(0);
    fireEvent.press(r.getByTestId('presale-status-retry'));
    await waitFor(() => expect(r.getByText('Purchase complete')).toBeTruthy());
    expect(figure(r).props.children).toBe('≈ 2,000.00');
    expect(r.getByText('Paid 1 SOL · ~$200.00')).toBeTruthy();
    r.unmount();
  });

  it('R4: a transaction whose logs hold no receipt (or a failed one) → the estimate stays', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 1000, null, 'accepted'));
    mockStatus.mockResolvedValue(confirmed(5));
    mockHeight.mockResolvedValue(0);
    mockTx.mockResolvedValue({meta: {err: null, logMessages: ['Program log: nothing here']}});
    const r = show();
    await waitFor(() => expect(r.getByText('Purchase complete')).toBeTruthy());
    await waitFor(() => expect(mockTx).toHaveBeenCalled());
    await tick(50);
    expect(figure(r).props.children).toBe('≈ 1,000.00');
    r.unmount();
  });
});
