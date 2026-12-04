/**
 * The dashboard's presale sync asks nothing in a build without presale (S13: the devnet build):
 * no coordinator stats, no on-chain allocation, no TGE read. Mainnet is the positive control.
 */
import React from 'react';
import {render, waitFor} from '@testing-library/react-native';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';

const mockStats = jest.fn(async () => ({displayStage: 1, pricePerNocUsd: 0.01, soldInStageBase: '0', stageCapacityBase: '1', isPaused: false}));
const mockAlloc = jest.fn(async () => ({tokensPurchasedBase: '0', referralBonusBase: '0'}));
const mockOnChain = jest.fn(async () => ({exists: false}));
const mockTge = jest.fn(async () => 0);
jest.mock('../../modules/presale/presaleModule', () => ({
  fetchPresaleStats: () => mockStats(),
  fetchUserAllocation: () => mockAlloc(),
}));
jest.mock('../../modules/presale/presaleBuyModule', () => ({
  fetchOnChainAllocation: () => mockOnChain(),
  fetchTgeTimestamp: () => mockTge(),
}));
jest.mock('../../store/zustand/walletStore', () => ({
  useWalletStore: (sel: (s: {publicKey: string}) => unknown) => sel({publicKey: '7iQkaB129HR4mWZ8tNxF6jqLK3sP8eM2vRgCd4Y7abcd'}),
}));
jest.mock('../../store/zustand/presaleStore', () => ({
  usePresaleStore: (sel: (s: Record<string, () => void>) => unknown) =>
    sel({setStageInfo: () => {}, setAllocation: () => {}, setTgeTimestamp: () => {}}),
}));
const mockListOpen = jest.fn((_buyer: string): Array<{signature: string}> => []);
const mockSettle = jest.fn(async (_buyer: string) => ({landed: [] as Array<{signature: string}>, open: [] as Array<{signature: string}>}));
jest.mock('../../modules/presale/openBuys', () => ({
  listOpenBuys: (buyer: string) => mockListOpen(buyer),
  settleOpenBuys: (buyer: string) => mockSettle(buyer),
}));
const ADDRESS = '7iQkaB129HR4mWZ8tNxF6jqLK3sP8eM2vRgCd4Y7abcd'; // the mocked wallet store's publicKey
let mockPresale = false;
jest.mock('../../constants/chain', () => ({isPresaleEnabled: () => mockPresale}));

import {usePresaleSync} from '../usePresaleSync';

function Probe() {
  usePresaleSync();
  return null;
}
function mount() {
  const qc = new QueryClient({defaultOptions: {queries: {retry: false}}});
  return render(
    <QueryClientProvider client={qc}>
      <Probe />
    </QueryClientProvider>,
  );
}

beforeEach(() => jest.clearAllMocks());

it('devnet (no presale): not one presale request', async () => {
  mockPresale = false;
  const r = mount();
  await new Promise(res => setTimeout(res, 50));
  expect(mockStats).not.toHaveBeenCalled();
  expect(mockOnChain).not.toHaveBeenCalled();
  expect(mockAlloc).not.toHaveBeenCalled();
  expect(mockTge).not.toHaveBeenCalled();
  r.unmount();
});

it('mainnet (control): the stats, the allocation and the TGE are read', async () => {
  mockPresale = true;
  const r = mount();
  await waitFor(() => {
    expect(mockStats).toHaveBeenCalled();
    expect(mockOnChain).toHaveBeenCalled();
    expect(mockTge).toHaveBeenCalled();
  });
  r.unmount();
});

describe('presale-buy-resend (ruling O5): open buys are settled once when the dashboard mounts', () => {
  const view = (qc: QueryClient) => (
    <QueryClientProvider client={qc}>
      <Probe />
    </QueryClientProvider>
  );
  afterEach(() => {
    // persistent implementations are used below — put the "nothing open" defaults back
    mockListOpen.mockImplementation(() => []);
    mockSettle.mockImplementation(async () => ({landed: [], open: []}));
  });

  it('5d (Review Focus 3): this wallet has an open buy that STAYS open → exactly ONE settle for this wallet, however often the hook re-renders', async () => {
    mockPresale = true;
    mockListOpen.mockImplementation(() => [{signature: 'A'}]); // persistent: every call says "one is open"
    mockSettle.mockImplementation(async () => ({landed: [], open: [{signature: 'A'}]}));
    const qc = new QueryClient({defaultOptions: {queries: {retry: false}}});
    const r = render(view(qc));
    await waitFor(() => expect(mockSettle).toHaveBeenCalledTimes(1));
    expect(mockSettle).toHaveBeenCalledWith(ADDRESS);
    expect(mockListOpen).toHaveBeenCalledWith(ADDRESS);
    await waitFor(() => {
      expect(mockStats).toHaveBeenCalled();
      expect(mockOnChain).toHaveBeenCalled();
      expect(mockTge).toHaveBeenCalled();
    });
    r.rerender(view(qc));
    await new Promise(res => setTimeout(res, 50));
    expect(mockSettle).toHaveBeenCalledTimes(1); // once per mount — a settle on every render would be 2+
    r.unmount();
  });

  it('5h: the settle finds that the buy landed → the allocation is read again', async () => {
    mockPresale = true;
    mockListOpen.mockImplementation(() => [{signature: 'A'}]);
    // the settle answers only after the first allocation read has finished: an invalidation that arrives while
    // the first read is still in flight is (rightly) joined to it by TanStack Query and would prove nothing
    mockSettle.mockImplementation(async () => {
      await new Promise(res => setTimeout(res, 100));
      return {landed: [{signature: 'A'}], open: []};
    });
    const qc = new QueryClient({defaultOptions: {queries: {retry: false}}});
    const r = render(view(qc));
    await waitFor(() => expect(mockSettle).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mockOnChain.mock.calls.length).toBeGreaterThanOrEqual(2));
    r.unmount();
  });

  it('5e: nothing open → the chain is not asked at all', async () => {
    mockPresale = true;
    const r = mount();
    await waitFor(() => expect(mockStats).toHaveBeenCalled());
    expect(mockSettle).not.toHaveBeenCalled();
    r.unmount();
  });

  it('5f: a build without presale (devnet) → the registry is not even consulted', async () => {
    mockPresale = false;
    mockListOpen.mockImplementation(() => [{signature: 'A'}]);
    const r = mount();
    await new Promise(res => setTimeout(res, 50));
    expect(mockListOpen).not.toHaveBeenCalled();
    expect(mockSettle).not.toHaveBeenCalled();
    r.unmount();
  });
});
