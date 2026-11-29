import React from 'react';
import {render, fireEvent, waitFor} from '@testing-library/react-native';
import {SafeAreaProvider} from 'react-native-safe-area-context';
import type {TransferIntent} from '../../../types/transfer';

// ── Module mocks (jest.mock is hoisted above all imports) ─────────────────────
// These mocks intercept the lazy require() calls in the try/catch block inside
// TxSimulateScreen.tsx, making all four solana modules available so the real
// simulation path is exercised rather than the stub/best-effort fallback.

// The chain identity, switchable per test (S13).
const mockNetwork = {current: 'mainnet-beta' as 'devnet' | 'mainnet-beta'};
jest.mock('../../../constants/chain', () => {
  const actual = jest.requireActual('../../../constants/chain');
  return {
    ...actual,
    get CHAIN() {
      return actual.chainIdentity(mockNetwork.current);
    },
  };
});

jest.mock('../../../modules/solana/connection', () => ({
  getConnection: jest.fn().mockReturnValue({}),
}));

jest.mock('../../../modules/solana/simulation', () => ({
  simulateTransaction: jest.fn().mockResolvedValue({success: true}),
}));

const mockResolveCreateAta = jest.fn().mockResolvedValue(false); // default at declaration: older token-path tests must not see undefined
const mockBuildSol = jest.fn().mockResolvedValue({});
const mockBuildSpl = jest.fn().mockResolvedValue({});
jest.mock('../../../modules/solana/transactionBuilder', () => ({
  buildTransferTx: (p: unknown) => mockBuildSol(p),
  buildSPLTransferTx: (p: unknown) => mockBuildSpl(p),
  resolveCreateAta: (...a: unknown[]) => mockResolveCreateAta(...a),
  resolveSourceTokenAccount: jest.fn().mockResolvedValue(null),
}));

jest.mock('../../../modules/solana/simulationChecks', () => ({
  deriveTransferChecks: jest.fn().mockResolvedValue([]),
}));

// Mock walletStore — publicKey set so the real simulation path is taken.
jest.mock('../../../store/zustand/walletStore', () => ({
  useWalletStore: jest.fn().mockReturnValue({
    publicKey: 'GabcDEFGHIJKLMNOPQRSTUVWXYZ1234567890ABCDEF',
    solBalance: '1000000000',
  }),
}));

jest.mock('../../../store/zustand/shieldedStore', () => ({
  useShieldedStore: jest.fn((selector: (s: {mode: string}) => unknown) =>
    selector({mode: 'transparent'}),
  ),
}));

jest.mock('../../../store/mmkv/instances', () => ({
  mmkvPublic: {
    set: jest.fn(),
    getString: jest.fn(),
    getBoolean: jest.fn().mockReturnValue(false),
  },
  mmkvSecure: jest.fn().mockReturnValue(null),
  initSecureMmkv: jest.fn(),
  onSecureMmkvReady: jest.fn(),
}));

// Import after all mocks are registered so the lazy require() block inside the
// component module sees the mocked versions.
import {TxSimulateScreen} from '../TxSimulateScreen';

// ── Helpers ───────────────────────────────────────────────────────────────────

function withSafeArea(node: React.ReactElement) {
  return (
    <SafeAreaProvider
      initialMetrics={{
        insets: {top: 0, bottom: 0, left: 0, right: 0},
        frame: {x: 0, y: 0, width: 0, height: 0},
      }}>
      {node}
    </SafeAreaProvider>
  );
}

const intent = {
  mode: 'transparent' as const,
  recipient: 'Gabc',
  amount: '0.001',
  tokenMint: 'native',
  tokenSymbol: 'SOL',
  decimals: 9,
  priorityLevel: 'normal' as const,
  createAta: false,
  priorityFeeMicroLamports: 50_000, markupLamports: '0', tokenAccountRentLamports: '1488440',
  from: {scheme: 'slip10:0', address: 'GabcDEFGHIJKLMNOPQRSTUVWXYZ1234567890ABCDEF', label: 'Account 1', isMain: true}, // M1d: the sender is the intent's source (was the walletStore mock's publicKey)
  sourceBalances: {solBalance: '1000000000', tokenBalances: {}}, // M1d: "After" from the source's balances (was the walletStore mock's)
  linksAccounts: [], // post-M1d §4: no own-account link in this Send
};

// ── Tests ─────────────────────────────────────────────────────────────────────

it('renders the review-transfer header', () => {
  const {getByText} = render(
    withSafeArea(
      <TxSimulateScreen intent={intent} onContinue={jest.fn()} onCancel={jest.fn()} />,
    ),
  );
  expect(getByText('Review transfer')).toBeTruthy();
});

it('reaches ready state and shows continue + cancel buttons; pressing continue calls onContinue', async () => {
  // simulateTransaction resolves {success:true} (default mock)
  const {simulateTransaction} =
    require('../../../modules/solana/simulation') as {
      simulateTransaction: jest.Mock;
    };
  simulateTransaction.mockResolvedValueOnce({success: true});

  const onContinue = jest.fn();
  const {getByTestId} = render(
    withSafeArea(
      <TxSimulateScreen intent={intent} onContinue={onContinue} onCancel={jest.fn()} />,
    ),
  );

  // Wait for the async simulation effect to resolve and transition to ready.
  // In ready state the "Continue to confirm" Pressable is rendered.
  await waitFor(() => {
    const btn = getByTestId('tx-simulate-continue');
    expect(btn.props.accessibilityLabel).toBe('Continue to confirm');
  });

  // Cancel button also present in ready state
  expect(getByTestId('tx-simulate-cancel')).toBeTruthy();

  fireEvent.press(getByTestId('tx-simulate-continue'));

  await waitFor(() => {
    expect(onContinue).toHaveBeenCalledWith(intent);
  });
});

it('reaches failed state and shows retry button when simulation returns an error', async () => {
  // Override the default mock for this test to return failure
  const {simulateTransaction} =
    require('../../../modules/solana/simulation') as {
      simulateTransaction: jest.Mock;
    };
  simulateTransaction.mockResolvedValueOnce({
    success: false,
    error: {action: 'boom', code: 'E1', message: 'boom'},
  });

  const {getByTestId} = render(
    withSafeArea(
      <TxSimulateScreen intent={intent} onContinue={jest.fn()} onCancel={jest.fn()} />,
    ),
  );

  // Wait for the async simulation effect to resolve and transition to failed.
  // In failed state the "Retry" button with testID tx-simulate-retry is rendered.
  await waitFor(() => {
    expect(getByTestId('tx-simulate-retry')).toBeTruthy();
  });
});

it('while simulating, the eyebrow names the build\'s chain: devnet RPC on devnet, mainnet RPC on mainnet (S13)', () => {
  for (const [network, text] of [['devnet', 'Simulating on devnet RPC'], ['mainnet-beta', 'Simulating on mainnet RPC']] as const) {
    mockNetwork.current = network;
    const r = render(withSafeArea(<TxSimulateScreen intent={intent} onContinue={jest.fn()} onCancel={jest.fn()} />));
    expect(r.getByText(text)).toBeTruthy();
    r.unmount();
  }
  mockNetwork.current = 'mainnet-beta';
});

it('M1d (spec §3.3, §4.2, plan A8): the SOURCE is the sender, its balance gives "After", #19 says "From: Account 4 · …"', async () => {
  mockBuildSol.mockClear();
  const from = {scheme: 'slip10:3', address: '3YqEpfo3c818GhvbQ1UmVY1nJxw16vtu4JB9peJXT94k', label: 'Account 4', isMain: false};
  const r = render(
    withSafeArea(
      <TxSimulateScreen intent={{...intent, from, sourceBalances: {solBalance: '3000000', tokenBalances: {}}}} onContinue={jest.fn()} onCancel={jest.fn()} />,
    ),
  );
  expect(r.getByTestId('tx-simulate-from')).toHaveTextContent('From: Account 4 · 3YqEpf…JXT94k');
  await waitFor(() => expect(mockBuildSol).toHaveBeenCalled());
  expect((mockBuildSol.mock.calls[0]![0] as {sender: {toBase58(): string}}).sender.toBase58()).toBe(from.address);
  // 3,000,000 − 1,000,000 sent − 5,050 network fee (5,000 + 50,000 µL × 1,000 CU) = 1,994,950 lamports
  await waitFor(() => expect(r.getByText('0.00199495 SOL')).toBeTruthy());
});

it('M1d: the main account reads "From: Account 1 (main) · …"', () => {
  const r = render(withSafeArea(<TxSimulateScreen intent={intent} onContinue={jest.fn()} onCancel={jest.fn()} />));
  expect(r.getByTestId('tx-simulate-from')).toHaveTextContent('From: Account 1 (main) · GabcDE…ABCDEF');
});

it('M1d review M10: the recipient uses the same 6…6 short form as the From line', () => {
  const to = 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk';
  const r = render(withSafeArea(<TxSimulateScreen intent={{...intent, recipient: to}} onContinue={jest.fn()} onCancel={jest.fn()} />));
  expect(r.getByText('HAgk14…3DKpqk')).toBeTruthy();
});

describe('send-fee-truth — #19 simulates and shows the carried values (owner 2026-11-28)', () => {
  const NOC = 'B61SyRxF2b8JwSLZHgEUF6rtn6NUikkrK1EMEgP6nhXW';
  const TO = 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk';
  const FROM = 'So11111111111111111111111111111111111111112';
  const token = {...intent, recipient: TO, tokenMint: NOC, tokenSymbol: 'NOC', amount: '1', from: {...intent.from, address: FROM}, sourceBalances: {solBalance: '10000000', tokenBalances: {[NOC]: '5000000000'}}};
  const show = (i: TransferIntent, onContinue = jest.fn()) => render(withSafeArea(<TxSimulateScreen intent={i} onContinue={onContinue} onCancel={jest.fn()} />));
  const ready = (r: ReturnType<typeof render>) => waitFor(() => expect(r.getByTestId('tx-simulate-continue').props.accessibilityLabel).toBe('Continue to confirm'));
  const value = (r: ReturnType<typeof render>, id: string): unknown => r.getByTestId(id).props.children;

  beforeEach(() => {
    mockResolveCreateAta.mockReset().mockResolvedValue(false);
    mockBuildSol.mockClear();
    mockBuildSpl.mockClear();
  });

  it('the on-chain case: Normal token send at 50 000 → built with price 50 000 / limit 40 000, shown as 0.000007 SOL', async () => {
    const r = show(token);
    await ready(r);
    expect(mockBuildSpl).toHaveBeenCalledWith(expect.objectContaining({priorityFee: 50_000, computeUnitLimit: 40_000, createAta: false}));
    expect(value(r, 'tx-simulate-fee')).toBe('− 0.000007 SOL');
    expect(value(r, 'tx-simulate-priority')).toBe('Normal');
    expect(value(r, 'tx-simulate-after')).toBe('0.009993 SOL'); // 10 000 000 − 7 000
    expect(r.queryByTestId('tx-simulate-rent')).toBeNull();
    expect(r.queryByTestId('tx-simulate-markup')).toBeNull();
    expect(r.queryByTestId('tx-simulate-fee-note')).toBeNull();
  });

  it('a carried price above the floor is the one simulated and shown (fast, 1 000 000 → 0.000045 SOL)', async () => {
    const r = show({...token, priorityLevel: 'fast' as const, priorityFeeMicroLamports: 1_000_000});
    await ready(r);
    expect(mockBuildSpl).toHaveBeenCalledWith(expect.objectContaining({priorityFee: 1_000_000}));
    expect(value(r, 'tx-simulate-fee')).toBe('− 0.000045 SOL');
    expect(value(r, 'tx-simulate-priority')).toBe('Fast');
  });

  it('SOL: limit 1 000 → 0.00000505 SOL; After = balance − amount − fee', async () => {
    const r = show({...intent, recipient: TO, from: {...intent.from, address: FROM}});
    await ready(r);
    expect(mockBuildSol).toHaveBeenCalledWith(expect.objectContaining({priorityFee: 50_000, computeUnitLimit: 1_000}));
    expect(value(r, 'tx-simulate-fee')).toBe('− 0.00000505 SOL');
    expect(value(r, 'tx-simulate-after')).toBe('0.99899495 SOL'); // 1 SOL − 0.001 − 5 050
  });

  it('Review Focus 2 + M5: #19 finds the account must be created (#12 said no) → the 65 000 fee, the CARRIED rent, After less both, a note that the fee changed; the carried values are untouched and #20 gets createAta true', async () => {
    mockResolveCreateAta.mockResolvedValue(true);
    const onContinue = jest.fn();
    const r = show(token, onContinue);
    await ready(r);
    expect(mockBuildSpl).toHaveBeenCalledWith(expect.objectContaining({priorityFee: 50_000, computeUnitLimit: 65_000, createAta: true}));
    expect(value(r, 'tx-simulate-fee')).toBe('− 0.00000825 SOL');
    expect(value(r, 'tx-simulate-rent')).toBe('− 0.00148844 SOL');
    expect(value(r, 'tx-simulate-after')).toBe('0.00850331 SOL'); // 10 000 000 − 8 250 − 1 488 440
    expect(value(r, 'tx-simulate-fee-note')).toBe("The recipient's token account has to be created — the fee is higher than on the previous screen.");
    fireEvent.press(r.getByTestId('tx-simulate-continue'));
    await waitFor(() => expect(onContinue).toHaveBeenCalledWith({...token, createAta: true}));
  });

  it('M5 the other way: #12 said create, #19 finds the account → the lower fee, no rent row, the note', async () => {
    const r = show({...token, createAta: true});
    await ready(r);
    expect(value(r, 'tx-simulate-fee')).toBe('− 0.000007 SOL');
    expect(r.queryByTestId('tx-simulate-rent')).toBeNull();
    expect(value(r, 'tx-simulate-fee-note')).toBe("The recipient's token account already exists — the fee is lower than on the previous screen.");
  });

  it('the account read fails on #19 → #12\'s answer is kept (never a blind true), no note', async () => {
    mockResolveCreateAta.mockRejectedValue(new Error('rpc'));
    const r = show(token);
    await ready(r);
    expect(mockBuildSpl).toHaveBeenCalledWith(expect.objectContaining({createAta: false, computeUnitLimit: 40_000}));
    expect(r.queryByTestId('tx-simulate-fee-note')).toBeNull();
  });

  it('the CARRIED markup is its own row and leaves After — #19 does not read the live one', async () => {
    const r = show({...token, markupLamports: '20000'});
    await ready(r);
    expect(value(r, 'tx-simulate-fee')).toBe('− 0.000007 SOL');
    expect(value(r, 'tx-simulate-markup')).toBe('− 0.00002 SOL');
    expect(value(r, 'tx-simulate-after')).toBe('0.009973 SOL');
  });

  it('a balance that does not cover it: After is "—", never "0 SOL"', async () => {
    const r = show({...token, sourceBalances: {solBalance: '1000', tokenBalances: {}}});
    await ready(r);
    expect(value(r, 'tx-simulate-after')).toBe('—');
  });

  it.each([
    ['price 0', {priorityFeeMicroLamports: 0}],
    ['markup not a number', {markupLamports: 'x'}],
    ['rent above its bound', {tokenAccountRentLamports: '9999999'}],
  ])('Review Focus: an unusable carried value (%s) → nothing is built, the screen fails with E_SEND_FEE', async (_name, over) => {
    const r = show({...token, ...over});
    await waitFor(() => expect(r.getByText(/E_SEND_FEE\)/)).toBeTruthy());
    expect(mockBuildSpl).not.toHaveBeenCalled();
  });

  it('review 3 (5): a MAX SOL send leaves exactly zero → After reads "0 SOL", not "—"', async () => {
    const r = show({...intent, recipient: TO, from: {...intent.from, address: FROM}, sourceBalances: {solBalance: '1005050', tokenBalances: {}}}); // 0.001 SOL + 5 050 fee
    await ready(r);
    expect(value(r, 'tx-simulate-after')).toBe('0 SOL');
  });

  it('review 3 (6): the account read fails and #12 said create → #12\'s answer is kept: built with createAta true / 65 000, rent row, no note', async () => {
    mockResolveCreateAta.mockRejectedValue(new Error('rpc'));
    const onContinue = jest.fn();
    const r = show({...token, createAta: true}, onContinue);
    await ready(r);
    expect(mockBuildSpl).toHaveBeenCalledWith(expect.objectContaining({createAta: true, computeUnitLimit: 65_000}));
    expect(value(r, 'tx-simulate-rent')).toBe('− 0.00148844 SOL');
    expect(r.queryByTestId('tx-simulate-fee-note')).toBeNull();
    fireEvent.press(r.getByTestId('tx-simulate-continue'));
    await waitFor(() => expect(onContinue).toHaveBeenCalledWith({...token, createAta: true}));
  });

  it('review 3 (8): "Continue anyway" after a failed simulation hands on what #19\'s own account read found', async () => {
    mockResolveCreateAta.mockResolvedValue(true);
    const {simulateTransaction} = require('../../../modules/solana/simulation') as {simulateTransaction: jest.Mock};
    simulateTransaction.mockResolvedValueOnce({success: false, error: {action: 'boom', code: 'E1', message: 'boom'}});
    const onContinue = jest.fn();
    const r = show(token, onContinue);
    await waitFor(() => expect(r.getByTestId('tx-simulate-retry')).toBeTruthy());
    fireEvent.press(r.getByTestId('tx-simulate-continue'));
    await waitFor(() => expect(onContinue).toHaveBeenCalledWith({...token, createAta: true}));
  });

  it('m3: an unusable carried value → only Cancel (Retry would repeat it, #20 would refuse it)', async () => {
    const r = show({...token, priorityFeeMicroLamports: 0});
    await waitFor(() => expect(r.getByText(/E_SEND_FEE\)/)).toBeTruthy());
    expect(r.queryByTestId('tx-simulate-retry')).toBeNull();
    expect(r.queryByTestId('tx-simulate-continue')).toBeNull(); // no "Continue anyway"
    expect(r.getByTestId('tx-simulate-cancel')).toBeTruthy();
    expect(r.queryByTestId('tx-simulate-fee-note')).toBeNull();
  });

  it('m3 control: a simulation that fails for another reason keeps Retry and "Continue anyway"', async () => {
    const {simulateTransaction} = require('../../../modules/solana/simulation') as {simulateTransaction: jest.Mock};
    simulateTransaction.mockResolvedValueOnce({success: false, error: {action: 'boom', code: 'E1', message: 'boom'}});
    const r = show(token);
    await waitFor(() => expect(r.getByTestId('tx-simulate-retry')).toBeTruthy());
    expect(r.getByTestId('tx-simulate-continue').props.accessibilityLabel).toBe('Continue anyway');
  });

  it("m2: the simulation fails after #19's account read differed from #12's → the failed state still says the fee differs", async () => {
    mockResolveCreateAta.mockResolvedValue(true); // #12 said the account exists
    const {simulateTransaction} = require('../../../modules/solana/simulation') as {simulateTransaction: jest.Mock};
    simulateTransaction.mockResolvedValueOnce({success: false, error: {action: 'boom', code: 'E1', message: 'boom'}});
    const r = show(token);
    await waitFor(() => expect(r.getByTestId('tx-simulate-retry')).toBeTruthy());
    expect(value(r, 'tx-simulate-fee-note')).toBe("The recipient's token account has to be created — the fee is higher than on the previous screen.");
  });

  it('m2 control: the same answer as #12 → no note in the failed state', async () => {
    const {simulateTransaction} = require('../../../modules/solana/simulation') as {simulateTransaction: jest.Mock};
    simulateTransaction.mockResolvedValueOnce({success: false, error: {action: 'boom', code: 'E1', message: 'boom'}});
    const r = show(token);
    await waitFor(() => expect(r.getByTestId('tx-simulate-retry')).toBeTruthy());
    expect(r.queryByTestId('tx-simulate-fee-note')).toBeNull();
  });
});
