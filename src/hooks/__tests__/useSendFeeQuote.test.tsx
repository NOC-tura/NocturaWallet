/** send-fee-truth D1/D4/D5/D11: #12's one read — tier prices, rent minimums, and whether the recipient's token account is created. */
import React from 'react';
import {act, renderHook, waitFor} from '@testing-library/react-native';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';

const mockEstimate = jest.fn();
const mockRent = jest.fn();
const mockResolveCreateAta = jest.fn();
jest.mock('../../modules/solana/priorityFee', () => ({estimatePriorityFees: () => mockEstimate()}));
jest.mock('../../modules/solana/connection', () => ({getConnection: () => ({getMinimumBalanceForRentExemption: (n: number) => mockRent(n)})}));
jest.mock('../../modules/solana/transactionBuilder', () => ({
  resolveCreateAta: (_c: unknown, recipient: {toBase58(): string}, mint: {toBase58(): string}) => mockResolveCreateAta(recipient.toBase58(), mint.toBase58()),
}));

import {useSendFeeQuote} from '../useSendFeeQuote';

const PRICES = {normal: 50_000, fast: 150_000, urgent: 500_000};
const RENT = {account: 650_240, tokenAccount: 1_488_440};
const NOC = 'B61SyRxF2b8JwSLZHgEUF6rtn6NUikkrK1EMEgP6nhXW';
const RECIPIENT = 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk';
const chainRent = async (n: number) => (n === 0 ? RENT.account : RENT.tokenAccount);

let qc: QueryClient;
function wrapper({children}: {children: React.ReactNode}) {
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}
beforeEach(() => {
  qc = new QueryClient();
  mockEstimate.mockReset().mockResolvedValue(PRICES);
  mockRent.mockReset().mockImplementation(chainRent);
  mockResolveCreateAta.mockReset().mockResolvedValue(false);
});
afterEach(() => qc.clear());

it('SOL: loading, then ready with the chain\'s rent minimums and createAta false — no recipient, no account read', async () => {
  const {result} = renderHook(() => useSendFeeQuote('native', null), {wrapper});
  expect(result.current.quote).toEqual({status: 'loading'});
  await waitFor(() => expect(result.current.quote.status).toBe('ready'));
  expect(result.current.quote).toEqual({status: 'ready', prices: PRICES, rent: RENT, createAta: false});
  expect(mockRent.mock.calls.map(c => c[0]).sort()).toEqual([0, 165]);
  expect(mockResolveCreateAta).not.toHaveBeenCalled();
});

it('a token without a valid recipient: needs-recipient — prices and rent known, the fee is not', async () => {
  const {result} = renderHook(() => useSendFeeQuote(NOC, null), {wrapper});
  await waitFor(() => expect(result.current.quote.status).toBe('needs-recipient'));
  expect(mockResolveCreateAta).not.toHaveBeenCalled();
});

it('a token with a recipient: ready carries what the account read said (true = it will be created)', async () => {
  mockResolveCreateAta.mockResolvedValue(true);
  const {result} = renderHook(() => useSendFeeQuote(NOC, RECIPIENT), {wrapper});
  await waitFor(() => expect(result.current.quote.status).toBe('ready'));
  expect(result.current.quote).toEqual({status: 'ready', prices: PRICES, rent: RENT, createAta: true});
  expect(mockResolveCreateAta).toHaveBeenCalledWith(RECIPIENT, NOC);
});

it('the price and the rent are read ONCE: a token change and a recipient change do not read them again', async () => {
  const {result, rerender} = renderHook(({mint, to}: {mint: string; to: string | null}) => useSendFeeQuote(mint, to), {wrapper, initialProps: {mint: 'native', to: null as string | null}});
  await waitFor(() => expect(result.current.quote.status).toBe('ready'));
  rerender({mint: NOC, to: RECIPIENT});
  await waitFor(() => expect(result.current.quote.status).toBe('ready'));
  rerender({mint: 'native', to: RECIPIENT});
  expect(mockEstimate).toHaveBeenCalledTimes(1);
  expect(mockRent).toHaveBeenCalledTimes(2);
});

it('a failed price read: error; retry reads again and says loading while it runs (M3)', async () => {
  mockEstimate.mockRejectedValueOnce(new Error('403'));
  const {result} = renderHook(() => useSendFeeQuote('native', null), {wrapper});
  await waitFor(() => expect(result.current.quote).toEqual({status: 'error'}));
  let release: (v: typeof PRICES) => void = () => undefined;
  mockEstimate.mockImplementationOnce(() => new Promise(r => (release = r)));
  act(() => result.current.retry());
  await waitFor(() => expect(result.current.quote).toEqual({status: 'loading'}));
  await act(async () => release(PRICES));
  await waitFor(() => expect(result.current.quote.status).toBe('ready'));
});

it('M6: a second retry tap while the first is still reading does not start another read', async () => {
  mockEstimate.mockRejectedValueOnce(new Error('403'));
  const {result} = renderHook(() => useSendFeeQuote('native', null), {wrapper});
  await waitFor(() => expect(result.current.quote).toEqual({status: 'error'}));
  mockEstimate.mockImplementationOnce(() => new Promise(() => undefined));
  act(() => result.current.retry());
  await waitFor(() => expect(result.current.quote).toEqual({status: 'loading'}));
  act(() => result.current.retry());
  expect(mockEstimate).toHaveBeenCalledTimes(2); // the first read + the one retry
  expect(mockRent).toHaveBeenCalledTimes(2); // the rent was read once (its two calls), never again
});

// review I1: after a GOOD read, a failed re-read leaves the query in 'error' WITH data; its retry must still say loading
it('M3 after data: a re-read of the prices that failed, then retried, says loading while it runs (not error)', async () => {
  const {result} = renderHook(() => useSendFeeQuote('native', null), {wrapper});
  await waitFor(() => expect(result.current.quote.status).toBe('ready'));
  mockEstimate.mockRejectedValueOnce(new Error('403'));
  act(() => result.current.retry());
  await waitFor(() => expect(result.current.quote).toEqual({status: 'error'}));
  let release: (v: typeof PRICES) => void = () => undefined;
  mockEstimate.mockImplementationOnce(() => new Promise(r => (release = r)));
  act(() => result.current.retry());
  await waitFor(() => expect(result.current.quote).toEqual({status: 'loading'}));
  await act(async () => release(PRICES));
  await waitFor(() => expect(result.current.quote.status).toBe('ready'));
});

it('M3 after data: a re-read of the rent that failed, then retried, says loading while it runs (not error)', async () => {
  const {result} = renderHook(() => useSendFeeQuote('native', null), {wrapper});
  await waitFor(() => expect(result.current.quote.status).toBe('ready'));
  mockRent.mockRejectedValue(new Error('rpc'));
  act(() => result.current.retry());
  await waitFor(() => expect(result.current.quote).toEqual({status: 'error'}));
  let release: (v: number) => void = () => undefined;
  mockRent.mockImplementation((n: number) => (n === 0 ? new Promise<number>(r => (release = r)) : chainRent(n)));
  act(() => result.current.retry());
  await waitFor(() => expect(result.current.quote).toEqual({status: 'loading'}));
  mockRent.mockImplementation(chainRent);
  await act(async () => release(RENT.account));
  await waitFor(() => expect(result.current.quote.status).toBe('ready'));
});

it('a failed account read: error (never a guessed createAta); retry re-reads the account only', async () => {
  mockResolveCreateAta.mockRejectedValueOnce(new Error('rpc'));
  const {result} = renderHook(() => useSendFeeQuote(NOC, RECIPIENT), {wrapper});
  await waitFor(() => expect(result.current.quote).toEqual({status: 'error'}));
  act(() => result.current.retry());
  await waitFor(() => expect(result.current.quote.status).toBe('ready'));
  expect(mockEstimate).toHaveBeenCalledTimes(1);
  expect(mockResolveCreateAta).toHaveBeenCalledTimes(2);
});

it.each([
  ['zero', 0],
  ['below the floor (half the 2026-11-28 figure)', 325_119],
  ['above the documented upper bound (890 880)', 890_881],
  ['a float', 650_240.5],
])('D11: an account minimum the chain could not have meant (%s) is an error, never used', async (_name, bad) => {
  mockRent.mockImplementation(async (n: number) => (n === 0 ? bad : RENT.tokenAccount));
  const {result} = renderHook(() => useSendFeeQuote('native', null), {wrapper});
  await waitFor(() => expect(result.current.quote).toEqual({status: 'error'}));
});

it('R2: an unusable TOKEN-account rent does not stop a SOL send (tokenAccount null); a token send is an error', async () => {
  mockRent.mockImplementation(async (n: number) => (n === 0 ? RENT.account : 100));
  const sol = renderHook(() => useSendFeeQuote('native', null), {wrapper});
  await waitFor(() => expect(sol.result.current.quote.status).toBe('ready'));
  expect(sol.result.current.quote).toEqual({status: 'ready', prices: PRICES, rent: {account: RENT.account, tokenAccount: null}, createAta: false});
  const token = renderHook(() => useSendFeeQuote(NOC, null), {wrapper});
  await waitFor(() => expect(token.result.current.quote).toEqual({status: 'error'}));
});

it('M3: retry with nothing failed (the screen found a value unusable) re-reads the prices and the rent', async () => {
  const {result} = renderHook(() => useSendFeeQuote('native', null), {wrapper});
  await waitFor(() => expect(result.current.quote.status).toBe('ready'));
  act(() => result.current.retry());
  // R5: both refetches are awaited — the rent one may start after the price one
  await waitFor(() => {
    expect(mockEstimate).toHaveBeenCalledTimes(2);
    expect(mockRent).toHaveBeenCalledTimes(4);
  });
  // final-batch (d): end with the re-reads settled, not in flight (their late state update was an act() warning)
  await waitFor(() => expect(result.current.quote.status).toBe('ready'));
});

it('final-batch (d): a SOL send whose token-account rent is out of band — retry is the "nothing failed" re-read of the prices AND the rent (pins the isToken term of rentOutOfBand)', async () => {
  mockRent.mockImplementation(async (n: number) => (n === 0 ? RENT.account : 100));
  const {result} = renderHook(() => useSendFeeQuote('native', null), {wrapper});
  await waitFor(() => expect(result.current.quote.status).toBe('ready'));
  act(() => result.current.retry());
  await waitFor(() => {
    expect(mockEstimate).toHaveBeenCalledTimes(2); // without the isToken term only the rent would be read again
    expect(mockRent).toHaveBeenCalledTimes(4);
  });
  await waitFor(() => expect(result.current.quote.status).toBe('ready'));
});

describe('final review I1 — the reads belong to ONE mounted #12, not to the session', () => {
  it('a second #12 mounted while the first is still mounted (Done leaves the old Send stack underneath) reads the prices, the rent and the recipient account again', async () => {
    mockResolveCreateAta.mockResolvedValue(true);
    const first = renderHook(() => useSendFeeQuote(NOC, RECIPIENT), {wrapper});
    await waitFor(() => expect(first.result.current.quote).toEqual({status: 'ready', prices: PRICES, rent: RENT, createAta: true}));
    // between the two Sends: the network got busier and the first Send created the recipient's token account
    const LATER = {normal: 60_000, fast: 400_000, urgent: 2_000_000};
    mockEstimate.mockResolvedValue(LATER);
    mockResolveCreateAta.mockResolvedValue(false);
    const second = renderHook(() => useSendFeeQuote(NOC, RECIPIENT), {wrapper});
    await waitFor(() => expect(second.result.current.quote).toEqual({status: 'ready', prices: LATER, rent: RENT, createAta: false}));
    expect(mockEstimate).toHaveBeenCalledTimes(2);
    expect(mockRent).toHaveBeenCalledTimes(4);
    expect(mockResolveCreateAta).toHaveBeenCalledTimes(2);
    // the first mount keeps its own reads (they belong to it)
    expect(first.result.current.quote).toEqual({status: 'ready', prices: PRICES, rent: RENT, createAta: true});
    first.unmount();
    second.unmount();
  });

  it('control: one mount re-rendered keeps its one read', async () => {
    const r = renderHook(({to}: {to: string}) => useSendFeeQuote(NOC, to), {wrapper, initialProps: {to: RECIPIENT}});
    await waitFor(() => expect(r.result.current.quote.status).toBe('ready'));
    r.rerender({to: RECIPIENT});
    await waitFor(() => expect(r.result.current.quote.status).toBe('ready'));
    expect(mockEstimate).toHaveBeenCalledTimes(1);
    expect(mockRent).toHaveBeenCalledTimes(2);
    expect(mockResolveCreateAta).toHaveBeenCalledTimes(1);
  });
});

it('review 3 B: retry for a failed price read runs while the account read is still in flight, and a second tap does not double-fire it', async () => {
  let release: (v: boolean) => void = () => undefined;
  mockResolveCreateAta.mockImplementation(() => new Promise<boolean>(res => { release = res; }));
  mockEstimate.mockRejectedValueOnce(new Error('rpc'));
  const {result} = renderHook(() => useSendFeeQuote(NOC, RECIPIENT), {wrapper});
  await waitFor(() => expect(result.current.quote).toEqual({status: 'error'}));
  expect(mockResolveCreateAta).toHaveBeenCalledTimes(1); // the account read has not settled
  mockEstimate.mockImplementationOnce(() => new Promise(() => undefined)); // the retry's read stays in flight
  // three taps in ONE act, before any re-render: the read must be joined, never restarted
  await act(async () => {
    result.current.retry();
    result.current.retry();
    result.current.retry();
  });
  await waitFor(() => expect(result.current.quote).toEqual({status: 'loading'})); // lets react-query's batched notification land inside act
  expect(mockEstimate).toHaveBeenCalledTimes(2);
  expect(mockResolveCreateAta).toHaveBeenCalledTimes(1);
  await act(async () => release(true));
  await waitFor(() => expect(result.current.quote).toEqual({status: 'loading'})); // the retried price read is still running
});

it('review 3 B (R2): an out-of-band token-account rent is repeated by retry even while the account read is in flight', async () => {
  let release: (v: boolean) => void = () => undefined;
  mockResolveCreateAta.mockImplementation(() => new Promise<boolean>(res => { release = res; }));
  mockRent.mockImplementation(async (n: number) => (n === 0 ? RENT.account : 100));
  const {result} = renderHook(() => useSendFeeQuote(NOC, RECIPIENT), {wrapper});
  await waitFor(() => expect(result.current.quote).toEqual({status: 'error'}));
  expect(mockRent).toHaveBeenCalledTimes(2);
  mockRent.mockImplementation(chainRent); // the chain now answers sensibly
  await act(async () => {
    result.current.retry();
  });
  await waitFor(() => expect(mockRent).toHaveBeenCalledTimes(4));
  expect(mockEstimate).toHaveBeenCalledTimes(1); // only the rent
  await act(async () => release(false));
  await waitFor(() => expect(result.current.quote.status).toBe('ready'));
});

it('review 3 B: an account retry in flight is not a reason to re-read the prices or the rent under the user', async () => {
  mockResolveCreateAta.mockRejectedValueOnce(new Error('rpc'));
  const {result} = renderHook(() => useSendFeeQuote(NOC, RECIPIENT), {wrapper});
  await waitFor(() => expect(result.current.quote).toEqual({status: 'error'}));
  mockResolveCreateAta.mockImplementationOnce(() => new Promise(() => undefined));
  await act(async () => {
    result.current.retry();
  });
  await waitFor(() => expect(result.current.quote).toEqual({status: 'loading'}));
  await act(async () => {
    result.current.retry();
  });
  expect(mockEstimate).toHaveBeenCalledTimes(1);
  expect(mockRent).toHaveBeenCalledTimes(2);
  expect(mockResolveCreateAta).toHaveBeenCalledTimes(2);
});

it('review 3 B: taps before any re-render join the read already running — also when the query holds data (the screen found a value unusable)', async () => {
  const {result} = renderHook(() => useSendFeeQuote('native', null), {wrapper});
  await waitFor(() => expect(result.current.quote.status).toBe('ready'));
  mockEstimate.mockImplementationOnce(() => new Promise(() => undefined));
  await act(async () => {
    result.current.retry();
    result.current.retry();
    result.current.retry();
  });
  await waitFor(() => expect(result.current.quote).toEqual({status: 'loading'}));
  expect(mockEstimate).toHaveBeenCalledTimes(2); // the first read + ONE re-read
  expect(mockRent).toHaveBeenCalledTimes(4); // the first two + ONE re-read's two
});

it('review 3 B (R2): an out-of-band token-account rent with no account read in flight re-reads the rent only, not the prices', async () => {
  mockRent.mockImplementation(async (n: number) => (n === 0 ? RENT.account : 100));
  const {result} = renderHook(() => useSendFeeQuote(NOC, null), {wrapper});
  await waitFor(() => expect(result.current.quote).toEqual({status: 'error'}));
  mockRent.mockImplementation(chainRent);
  await act(async () => {
    result.current.retry();
  });
  await waitFor(() => expect(result.current.quote.status).toBe('needs-recipient'));
  expect(mockEstimate).toHaveBeenCalledTimes(1);
  expect(mockRent).toHaveBeenCalledTimes(4);
});
