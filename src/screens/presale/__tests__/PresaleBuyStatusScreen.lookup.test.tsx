/**
 * Fix round 2 R1, the other caller of findLandedSignature: a presale buy must never be bought twice because
 * the network could not say whether an earlier attempt landed.
 */
import React from 'react';
import {render, waitFor, fireEvent} from '@testing-library/react-native';
import {SafeAreaProvider} from 'react-native-safe-area-context';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';

const mockSubmitSol = jest.fn();
jest.mock('../../../modules/presale/presaleBuyModule', () => ({
  submitPresaleBuySol: (...a: unknown[]) => mockSubmitSol(...a),
  submitPresaleBuyStablecoin: jest.fn(),
  estimateNocForSol: () => 1000,
  estimateNocForUsd: () => 1000,
}));
jest.mock('../../../modules/keyDerivation/derivationScheme', () => ({loadTransparentScheme: () => ({kind: 'slip10', account: 0})}));
jest.mock('../../../modules/presale/presaleModule', () => ({recordPresalePurchase: jest.fn(async () => undefined)}));
jest.mock('../../../hooks/useResolvedPrices', () => ({useResolvedPrices: () => ({prices: {native: {usd: 100}}, havePrices: true})}));
const mockStatus = jest.fn();
const mockHeight = jest.fn();
jest.mock('../../../modules/solana/connection', () => ({
  getConnection: () => ({getSignatureStatus: mockStatus, getBlockHeight: mockHeight}),
}));
jest.mock('../../../store/mmkv/instances', () => ({
  mmkvPublic: {set: jest.fn(), getString: jest.fn(), getBoolean: jest.fn().mockReturnValue(false), remove: jest.fn()},
  mmkvSecure: jest.fn().mockReturnValue(null),
  initSecureMmkv: jest.fn(),
  onSecureMmkvReady: jest.fn(),
  onSecureMmkvReset: jest.fn(),
}));

import {PresaleBuyStatusScreen} from '../PresaleBuyStatusScreen';
import {usePresaleOpenBuyStore} from '../../../store/zustand/presaleOpenBuyStore';
import {useWalletStore} from '../../../store/zustand/walletStore';

const show = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SafeAreaProvider initialMetrics={{insets: {top: 0, bottom: 0, left: 0, right: 0}, frame: {x: 0, y: 0, width: 0, height: 0}}}>
        <PresaleBuyStatusScreen paymentToken="SOL" amountBaseUnits="1000000000" onDashboard={jest.fn()} onClose={jest.fn()} />
      </SafeAreaProvider>
    </QueryClientProvider>,
  );
const rpcDown = async () => {
  throw new Error('rpc down');
};
const LANDED_FAILED = {value: {confirmationStatus: 'confirmed', slot: 9, err: {InstructionError: [0, 'Custom']}}};

beforeEach(() => {
  usePresaleOpenBuyStore.setState({buys: [], recorded: []});
  // the screen signs nothing without a loaded wallet (it keys the open-buy registry)
  useWalletStore.setState({publicKey: 'Buyer1111111111111111111111111111111111111'});
  mockSubmitSol.mockReset();
  mockStatus.mockReset();
  mockHeight.mockReset();
});

it('R1: an expired buy whose look-up cannot be answered is NOT bought again (the poll keeps watching)', async () => {
  mockSubmitSol.mockResolvedValueOnce({signature: 'P1', lastValidBlockHeight: 10, effectiveReferrerAddress: null}).mockResolvedValueOnce({signature: 'P2', lastValidBlockHeight: 1000, effectiveReferrerAddress: null});
  mockStatus.mockImplementation(async (_s: string, cfg?: {searchTransactionHistory?: boolean}) => {
    if (cfg?.searchTransactionHistory) throw new Error('rpc down');
    return {value: null};
  });
  mockHeight.mockResolvedValue(100);
  const r = show();
  await waitFor(() => expect(mockHeight.mock.calls.length).toBeGreaterThanOrEqual(2), {timeout: 15_000});
  expect(mockSubmitSol).toHaveBeenCalledTimes(1);
  expect(r.queryByTestId('presale-status-retry')).toBeNull();
  r.unmount();
}, 30_000);

it('R1: a Retry whose look-up cannot be answered buys nothing; once answered (landed and failed), it buys', async () => {
  mockSubmitSol.mockResolvedValueOnce({signature: 'P1', lastValidBlockHeight: 1000, effectiveReferrerAddress: null}).mockResolvedValueOnce({signature: 'P2', lastValidBlockHeight: 1000, effectiveReferrerAddress: null});
  mockStatus.mockResolvedValue(LANDED_FAILED);
  mockHeight.mockResolvedValue(0);
  const r = show();
  await waitFor(() => expect(r.getByTestId('presale-status-retry')).toBeTruthy());
  mockStatus.mockImplementation(rpcDown);
  fireEvent.press(r.getByTestId('presale-status-retry'));
  await waitFor(() => expect(r.getByText(/nothing new was signed/)).toBeTruthy());
  expect(mockSubmitSol).toHaveBeenCalledTimes(1);
  mockStatus.mockResolvedValue(LANDED_FAILED);
  fireEvent.press(r.getByTestId('presale-status-retry'));
  await waitFor(() => expect(mockSubmitSol).toHaveBeenCalledTimes(2));
  r.unmount();
});
