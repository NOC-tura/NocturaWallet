/**
 * presale-buy-resend (review I3): a buy signed earlier — on another status screen or before the app was
 * closed — that may still land must stop a new authorisation, and the user must be told why.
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
jest.mock('../../../modules/presale/presaleBuyModule', () => ({
  estimateNocForSol: () => 1000,
  estimateNocForUsd: () => 1000,
  buildSolPurchaseTx: jest.fn(async () => ({})),
  buildStablecoinPurchaseTx: jest.fn(async () => ({})),
}));
jest.mock('../../../modules/solana/simulation', () => ({simulateTransaction: jest.fn(async () => ({success: true}))}));
const mockStatus = jest.fn();
const mockHeight = jest.fn();
jest.mock('../../../modules/solana/connection', () => ({getConnection: () => ({getSignatureStatus: mockStatus, getBlockHeight: mockHeight})}));
const mockRecord = jest.fn(async (_rec: unknown) => undefined);
jest.mock('../../../modules/presale/presaleModule', () => ({recordPresalePurchase: (rec: unknown) => mockRecord(rec)}));
jest.mock('../../../hooks/useResolvedPrices', () => ({useResolvedPrices: () => ({prices: {native: {usd: 100}}, havePrices: true})}));
const mockAuth = jest.fn(async () => true);
jest.mock('../../../modules/session/pendingAuth', () => ({awaitUserAuth: () => mockAuth()}));
const mockNavigate = jest.fn();
const mockIsFocused = jest.fn(() => true);
jest.mock('@react-navigation/native', () => ({useNavigation: () => ({navigate: mockNavigate, isFocused: () => mockIsFocused()})}));
jest.mock('../../../store/mmkv/instances', () => ({
  mmkvPublic: {set: jest.fn(), getString: jest.fn(), getBoolean: jest.fn().mockReturnValue(false), remove: jest.fn()},
  mmkvSecure: jest.fn().mockReturnValue(null),
  initSecureMmkv: jest.fn(),
  onSecureMmkvReady: jest.fn(),
  onSecureMmkvReset: jest.fn(),
}));

import {PresaleBuyConfirmScreen} from '../PresaleBuyConfirmScreen';
import {useWalletStore} from '../../../store/zustand/walletStore';
import {usePresaleOpenBuyStore} from '../../../store/zustand/presaleOpenBuyStore';
import {addOpenBuy, beginUnregisteredSign, resetUnregisteredSignsForTests} from '../../../modules/presale/openBuys';

const BUYER = 'So11111111111111111111111111111111111111112';
const openBuy = (signature: string, lastValidBlockHeight: number) => ({
  signature,
  lastValidBlockHeight,
  record: {txHash: signature, buyerAddress: BUYER, paymentToken: 'SOL' as const, paymentAmount: 1, nocAmount: 1000, usdValue: 100, stage: 1},
});
/** the Presale screen's allocation read, under the confirm screen: its first answer is held until the test releases it */
let mockAllocation = jest.fn<Promise<string>, []>();
let answerFirstAllocation: (v: string) => void = () => undefined;
function Allocation() {
  useQuery({queryKey: ['presaleAllocation', BUYER], queryFn: () => mockAllocation(), staleTime: 60_000});
  return null;
}
let queryClient = new QueryClient();
const show = (onAuthorized = jest.fn()) => ({
  onAuthorized,
  ...render(
    <QueryClientProvider client={queryClient}>
      <Allocation />
      <SafeAreaProvider initialMetrics={{insets: {top: 0, bottom: 0, left: 0, right: 0}, frame: {x: 0, y: 0, width: 0, height: 0}}}>
        <PresaleBuyConfirmScreen paymentToken="SOL" amountBaseUnits="1000000000" onAuthorized={onAuthorized} onCancel={jest.fn()} />
      </SafeAreaProvider>
    </QueryClientProvider>,
  ),
});
const ready = async (r: ReturnType<typeof show>) => waitFor(() => expect(r.getByText('Confirm & Buy')).toBeTruthy());

afterEach(() => resetUnregisteredSignsForTests());

beforeEach(() => {
  mockFreshSync.mockClear();
  mockStatus.mockReset();
  mockHeight.mockReset();
  mockAuth.mockClear();
  mockNavigate.mockClear();
  mockRecord.mockClear();
  mockIsFocused.mockReset().mockReturnValue(true);
  queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
  mockAllocation = jest
    .fn<Promise<string>, []>()
    .mockImplementationOnce(() => new Promise<string>(res => (answerFirstAllocation = res)))
    .mockImplementation(async () => 'AFTER');
  usePresaleOpenBuyStore.setState({buys: [], recorded: []});
  useWalletStore.setState({publicKey: BUYER});
});

it('5a (Review Focus 5): an earlier buy may still land → no biometric prompt, no authorisation; the reason and a Solscan link are shown; the button works again', async () => {
  addOpenBuy(openBuy('OLD', 1000));
  mockStatus.mockResolvedValue({value: null});
  mockHeight.mockResolvedValue(0);
  const r = show();
  await ready(r);
  fireEvent.press(r.getByTestId('presale-confirm-buy'));
  await waitFor(() => expect(r.getByTestId('presale-confirm-earlier')).toBeTruthy());
  expect(r.getByText('An earlier purchase is still being checked')).toBeTruthy();
  expect(r.getByTestId('presale-confirm-earlier-solscan')).toBeTruthy();
  expect(r.getByText('View the earlier purchase on Solscan →')).toBeTruthy();
  expect(mockAuth).not.toHaveBeenCalled();
  expect(mockNavigate).not.toHaveBeenCalled();
  expect(r.onAuthorized).not.toHaveBeenCalled();
  await waitFor(() => expect(r.getByTestId('presale-confirm-buy').props.accessibilityState?.disabled).not.toBe(true));
});

it('5b: the earlier buy has just arrived → said so, recorded once, nothing authorised; a second tap (registry clear) authorises', async () => {
  addOpenBuy(openBuy('OLD', 1000));
  mockStatus.mockResolvedValue({value: {confirmationStatus: 'confirmed', slot: 3}});
  mockHeight.mockResolvedValue(0);
  const r = show();
  await ready(r);
  fireEvent.press(r.getByTestId('presale-confirm-buy'));
  await waitFor(() => expect(r.getByText('An earlier purchase has arrived')).toBeTruthy());
  expect(mockRecord).toHaveBeenCalledTimes(1);
  expect(r.onAuthorized).not.toHaveBeenCalled();
  await new Promise(res => setTimeout(res, 550)); // the 500 ms tap debounce
  fireEvent.press(r.getByTestId('presale-confirm-buy'));
  await waitFor(() => expect(r.onAuthorized).toHaveBeenCalledTimes(1));
  expect(mockAuth).toHaveBeenCalledTimes(1);
});

it('5c (control): no open buy → the chain is not asked and the buy is authorised as before', async () => {
  const r = show();
  await ready(r);
  fireEvent.press(r.getByTestId('presale-confirm-buy'));
  await waitFor(() => expect(r.onAuthorized).toHaveBeenCalledTimes(1));
  expect(mockHeight).not.toHaveBeenCalled();
  expect(r.queryByTestId('presale-confirm-earlier')).toBeNull();
});

it('5i: a signer has started and not registered its buy yet (marker pending) → nothing authorised, the reason is shown, no Solscan link; released → authorises', async () => {
  const release = beginUnregisteredSign();
  try {
    addOpenBuy(openBuy('OLD', 1000)); // an open buy too: only the SYNCHRONOUS marker read can refuse without asking the chain
    mockStatus.mockResolvedValue({value: null});
    mockHeight.mockResolvedValue(0);
    const r = show();
    await ready(r);
    fireEvent.press(r.getByTestId('presale-confirm-buy'));
    await waitFor(() => expect(r.getByTestId('presale-confirm-earlier')).toBeTruthy());
    expect(r.getByText('An earlier purchase is still being checked')).toBeTruthy();
    expect(r.queryByTestId('presale-confirm-earlier-solscan')).toBeNull();
    expect(mockStatus).not.toHaveBeenCalled();
    expect(mockHeight).not.toHaveBeenCalled();
    expect(mockAuth).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(r.onAuthorized).not.toHaveBeenCalled();
    await waitFor(() => expect(r.getByTestId('presale-confirm-buy').props.accessibilityState?.disabled).not.toBe(true));
    release();
    usePresaleOpenBuyStore.setState({buys: [], recorded: []});
    await new Promise(res => setTimeout(res, 550));
    fireEvent.press(r.getByTestId('presale-confirm-buy'));
    await waitFor(() => expect(r.onAuthorized).toHaveBeenCalledTimes(1));
  } finally {
    release();
  }
});

it('5j: a signer starts while the chain is being asked (the earlier buy is dropped as dead) → the marker is read again after the await: nothing authorised', async () => {
  addOpenBuy(openBuy('DEAD', 0));
  mockStatus.mockResolvedValue({value: null});
  let releaseHeight: (h: number) => void = () => undefined;
  mockHeight.mockReturnValue(new Promise<number>(res => { releaseHeight = res; }));
  const r = show();
  await ready(r);
  fireEvent.press(r.getByTestId('presale-confirm-buy'));
  const release = beginUnregisteredSign(); // another screen's signer starts during our await
  try {
    releaseHeight(10_000_000);
    await waitFor(() => expect(r.getByTestId('presale-confirm-earlier')).toBeTruthy());
    expect(mockAuth).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(r.onAuthorized).not.toHaveBeenCalled();
  } finally {
    release();
  }
});

it('5k: a buy is registered during the settle await (no marker) → the registry is read again after it: refused, with a link to that buy', async () => {
  addOpenBuy(openBuy('DEAD', 0));
  mockStatus.mockResolvedValue({value: null});
  let releaseHeight: (h: number) => void = () => undefined;
  mockHeight.mockReturnValue(new Promise<number>(res => { releaseHeight = res; }));
  const r = show();
  await ready(r);
  fireEvent.press(r.getByTestId('presale-confirm-buy'));
  addOpenBuy(openBuy('NEW', 10_000_000_000)); // another signer registers its buy during our await; it holds no marker any more
  releaseHeight(10_000_000);
  await waitFor(() => expect(r.getByTestId('presale-confirm-earlier')).toBeTruthy());
  expect(r.getByText('An earlier purchase is still being checked')).toBeTruthy();
  expect(r.getByText('View the earlier purchase on Solscan →')).toBeTruthy();
  expect(mockAuth).not.toHaveBeenCalled();
  expect(mockNavigate).not.toHaveBeenCalled();
  expect(r.onAuthorized).not.toHaveBeenCalled();
});

it('5l: two earlier buys, one has landed and one is still open → the notice says "still being checked", not "arrived"', async () => {
  addOpenBuy(openBuy('LANDED', 1000));
  addOpenBuy(openBuy('OPEN', 1000));
  mockStatus.mockImplementation(async (sig: string) => (sig === 'LANDED' ? {value: {confirmationStatus: 'confirmed', slot: 3}} : {value: null}));
  mockHeight.mockResolvedValue(0);
  const r = show();
  await ready(r);
  fireEvent.press(r.getByTestId('presale-confirm-buy'));
  await waitFor(() => expect(r.getByTestId('presale-confirm-earlier')).toBeTruthy());
  expect(r.getByText('An earlier purchase is still being checked')).toBeTruthy();
  expect(r.queryByText('An earlier purchase has arrived')).toBeNull();
  expect(r.onAuthorized).not.toHaveBeenCalled();
});

describe('final review fixes', () => {
  it('I1: the earlier buy has arrived → the allocation the notice points to is read again — an in-flight first read is discarded, not joined', async () => {
    addOpenBuy(openBuy('OLD', 1000));
    mockStatus.mockResolvedValue({value: {confirmationStatus: 'confirmed', slot: 3}});
    mockHeight.mockResolvedValue(0);
    const r = show();
    await ready(r);
    expect(mockAllocation).toHaveBeenCalledTimes(1); // the first read, still pending
    fireEvent.press(r.getByTestId('presale-confirm-buy'));
    await waitFor(() => expect(r.getByText('An earlier purchase has arrived')).toBeTruthy());
    expect(mockFreshSync).toHaveBeenCalledTimes(1); // the main SOL balance is read again too
    expect(mockFreshSync).toHaveBeenCalledWith(3); // … from the landed slot on
    await act(async () => answerFirstAllocation('BEFORE')); // the pre-buy answer arrives late
    await waitFor(() => expect(mockAllocation).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(queryClient.getQueryData(['presaleAllocation', BUYER])).toBe('AFTER'));
  });

  it('I1 (control): an earlier buy still open → the allocation is not read again', async () => {
    addOpenBuy(openBuy('OLD', 1000));
    mockStatus.mockResolvedValue({value: null});
    mockHeight.mockResolvedValue(0);
    const r = show();
    await ready(r);
    fireEvent.press(r.getByTestId('presale-confirm-buy'));
    await waitFor(() => expect(r.getByText('An earlier purchase is still being checked')).toBeTruthy());
    await act(async () => answerFirstAllocation('BEFORE'));
    await new Promise(res => setTimeout(res, 50));
    expect(mockAllocation).toHaveBeenCalledTimes(1);
    expect(mockFreshSync).not.toHaveBeenCalled(); // nothing landed: no balance re-read either
  });

  const heldSettle = () => {
    addOpenBuy(openBuy('DEAD', 0)); // will be dropped as dead: the gate would then clear
    mockStatus.mockResolvedValue({value: null});
    let releaseHeight: (h: number) => void = () => undefined;
    mockHeight.mockReturnValue(new Promise<number>(res => { releaseHeight = res; }));
    return (h: number) => releaseHeight(h);
  };

  it('M6a: the screen is left (unmounted) while the gate asks the chain; the gate then clears → no unlock modal, nothing authorised', async () => {
    const releaseHeight = heldSettle();
    const r = show();
    await ready(r);
    fireEvent.press(r.getByTestId('presale-confirm-buy'));
    r.unmount(); // Back
    await act(async () => releaseHeight(10_000_000));
    await new Promise(res => setTimeout(res, 50));
    expect(mockAuth).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(r.onAuthorized).not.toHaveBeenCalled();
  });

  it('M6b: the screen loses focus while the gate asks the chain → no unlock modal; when it is back, Confirm & Buy works again', async () => {
    const releaseHeight = heldSettle();
    const r = show();
    await ready(r);
    fireEvent.press(r.getByTestId('presale-confirm-buy'));
    mockIsFocused.mockReturnValue(false); // another tab
    await act(async () => releaseHeight(10_000_000));
    await new Promise(res => setTimeout(res, 50));
    expect(mockAuth).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(r.onAuthorized).not.toHaveBeenCalled();
    mockIsFocused.mockReturnValue(true);
    await waitFor(() => expect(r.getByTestId('presale-confirm-buy').props.accessibilityState?.disabled).not.toBe(true));
    await new Promise(res => setTimeout(res, 550)); // the 500 ms tap debounce
    fireEvent.press(r.getByTestId('presale-confirm-buy')); // the registry is clear now (DEAD was dropped)
    await waitFor(() => expect(r.onAuthorized).toHaveBeenCalledTimes(1));
    expect(mockAuth).toHaveBeenCalledTimes(1);
  });
});
