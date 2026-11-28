import React from 'react';
import {render, waitFor, fireEvent} from '@testing-library/react-native';
import {SafeAreaProvider} from 'react-native-safe-area-context';

// ── Module mocks (jest.mock is hoisted above all imports) ─────────────────────

// The chain identity, switchable per test (S13): CHAIN and the explorer link follow mockNetwork.
const mockNetwork = {current: 'mainnet-beta' as 'devnet' | 'mainnet-beta'};
jest.mock('../../../constants/chain', () => {
  const actual = jest.requireActual('../../../constants/chain');
  return {
    ...actual,
    get CHAIN() {
      return actual.chainIdentity(mockNetwork.current);
    },
    explorerTxUrl: (sig: string, explorer?: 'solscan' | 'solanaexplorer' | 'solanafm') =>
      actual.explorerTxUrl(sig, explorer, mockNetwork.current),
  };
});

jest.mock('../../../modules/solana/priorityFee', () => ({
  estimatePriorityFee: jest.fn().mockResolvedValue(10_000),
}));

jest.mock('../../../modules/solana/sendTransaction', () => ({
  submitTransparentTransfer: jest.fn().mockResolvedValue({signature: 'S', lastValidBlockHeight: 1000}),
}));

jest.mock('../../../modules/keyDerivation/derivationScheme', () => ({
  loadTransparentScheme: jest.fn(() => ({kind: 'slip10', account: 0})),
}));

// Default connection mock: getBlockHeight returns 0 (≤ lastValidBlockHeight=1000)
// so no expiry is triggered in success/failed tests.
const mockGetSignatureStatus = jest.fn().mockResolvedValue({
  value: {confirmationStatus: 'confirmed', slot: 42},
});
const mockGetBlockHeight = jest.fn().mockResolvedValue(0);

jest.mock('../../../modules/solana/connection', () => ({
  getConnection: () => ({
    getSignatureStatus: mockGetSignatureStatus,
    getBlockHeight: mockGetBlockHeight,
  }),
}));

jest.mock('react-native/Libraries/Linking/Linking', () => {
  // react-native's index reads the module's `default`; the same jest.fn under both names.
  const openURL = jest.fn(() => Promise.resolve());
  return {__esModule: true, default: {openURL}, openURL};
});

jest.mock('../../../store/mmkv/instances', () => ({
  mmkvPublic: {
    set: jest.fn(),
    getString: jest.fn(),
    getBoolean: jest.fn().mockReturnValue(false),
  },
  mmkvSecure: jest.fn().mockReturnValue(null),
  initSecureMmkv: jest.fn(),
  onSecureMmkvReady: jest.fn(),
  onSecureMmkvReset: jest.fn(), // M1d: the shared query client registers its reset hook on import
}));

// post-M1d §4: the tag write, observed here
const mockRecordLinks = jest.fn((_a: readonly string[]) => 1);
jest.mock('../../../modules/accounts/linkQueue', () => ({
  recordConfirmedSendLinks: (a: readonly string[]) => mockRecordLinks(a),
}));

// Import after mocks so the lazy require() block sees mocked modules.
import {TransactionStatusScreen} from '../TransactionStatusScreen';
import {queryClient} from '../../../app/queryClient';
import {submitTransparentTransfer} from '../../../modules/solana/sendTransaction';

const mockSubmit = jest.mocked(submitTransparentTransfer);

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
  recipient: 'Gabc1234xyz',
  amount: '0.001',
  tokenMint: 'native',
  tokenSymbol: 'SOL',
  decimals: 9,
  priorityLevel: 'normal' as const,
  createAta: false,
  priorityFeeMicroLamports: 50_000, markupLamports: '0', tokenAccountRentLamports: '1488440',
  from: {scheme: 'slip10:0', address: 'So11111111111111111111111111111111111111112', label: 'Account 1', isMain: true}, // M1d: #21 signs from the intent's source (was loadTransparentScheme())
  sourceBalances: {solBalance: '1000000000', tokenBalances: {}}, // M1d: part of the intent (unused by #21)
  linksAccounts: [], // post-M1d §4: no own-account link in this Send
};

// ── Tests ─────────────────────────────────────────────────────────────────────

beforeEach(() => {
  jest.clearAllMocks();
  // Re-apply defaults after clearAllMocks
  mockGetSignatureStatus.mockResolvedValue({
    value: {confirmationStatus: 'confirmed', slot: 42},
  });
  mockGetBlockHeight.mockResolvedValue(0);
});

it('success path: renders "Sent successfully" and tx-status-done', async () => {
  mockSubmit.mockResolvedValueOnce({signature: 'S', lastValidBlockHeight: 1000});

  const {getByText, getByTestId} = render(
    withSafeArea(
      <TransactionStatusScreen
        intent={intent}
        onDashboard={jest.fn()}
        onViewDetails={jest.fn()}
      />,
    ),
  );

  await waitFor(() => {
    expect(getByText('Sent successfully')).toBeTruthy();
  });

  expect(getByTestId('tx-status-done')).toBeTruthy();
});

it('landed-but-failed: a confirmed tx WITH err renders "Transaction failed", not success', async () => {
  mockSubmit.mockResolvedValueOnce({signature: 'S', lastValidBlockHeight: 1000});
  // On-chain failure: the tx is confirmed AND carries an err (e.g. CU exceeded).
  mockGetSignatureStatus.mockResolvedValue({
    value: {
      confirmationStatus: 'confirmed',
      slot: 42,
      err: {InstructionError: [3, 'ComputationalBudgetExceeded']},
    },
  });

  const {getByText, getByTestId, queryByText} = render(
    withSafeArea(
      <TransactionStatusScreen intent={intent} onDashboard={jest.fn()} />,
    ),
  );

  await waitFor(() => {
    expect(getByText('Transaction failed')).toBeTruthy();
  });
  expect(getByTestId('tx-status-retry')).toBeTruthy();
  expect(queryByText('Sent successfully')).toBeNull();
});

it('failure path: renders "Transaction failed" and tx-status-retry when submitTransparentTransfer rejects', async () => {
  mockSubmit.mockRejectedValueOnce(new Error('Insufficient funds'));

  const {getByText, getByTestId} = render(
    withSafeArea(
      <TransactionStatusScreen
        intent={intent}
        onDashboard={jest.fn()}
      />,
    ),
  );

  await waitFor(() => {
    expect(getByText('Transaction failed')).toBeTruthy();
  });

  expect(getByTestId('tx-status-retry')).toBeTruthy();
});

it('expiry → resubmit: calls submitTransparentTransfer a second time when blockhash expires', async () => {
  // First submit resolves with a low lastValidBlockHeight (10).
  // getBlockHeight returns 100 (> 10) so the expiry check fires.
  // getSignatureStatus stays pending so the blockhash "expires" → resubmit.
  // Second submit resolves with a higher lastValidBlockHeight (20).
  mockSubmit
    .mockResolvedValueOnce({signature: 'S1', lastValidBlockHeight: 10})
    .mockResolvedValueOnce({signature: 'S2', lastValidBlockHeight: 20});

  mockGetSignatureStatus.mockResolvedValue({value: null});
  mockGetBlockHeight.mockResolvedValue(100);

  const {unmount} = render(
    withSafeArea(
      <TransactionStatusScreen
        intent={intent}
        onDashboard={jest.fn()}
      />,
    ),
  );

  // The expiry check fires at i % 10 === 0, i.e. after 10 × 500 ms = 5 s of poll ticks.
  // We wait up to 10 s (real timers) for the second call to happen.
  await waitFor(
    () => {
      expect(mockSubmit).toHaveBeenCalledTimes(2);
    },
    {timeout: 10_000},
  );

  // Unmount so the poll loop's `cancelled` cleanup stops it — no dangling timer.
  unmount();
}, 15_000);

describe('the chain the status names and links (S13)', () => {
  const openURL = (jest.requireMock('react-native/Libraries/Linking/Linking') as {openURL: jest.Mock}).openURL;
  beforeEach(() => openURL.mockImplementation(() => Promise.resolve()));
  afterEach(() => {
    mockNetwork.current = 'mainnet-beta';
  });

  it('devnet: "Confirmed on Solana devnet", and View details opens the explorer with ?cluster=devnet', async () => {
    mockNetwork.current = 'devnet';
    mockSubmit.mockResolvedValueOnce({signature: 'S', lastValidBlockHeight: 1000});
    const {getByText, getByTestId, queryByText} = render(
      withSafeArea(<TransactionStatusScreen intent={intent} onDashboard={jest.fn()} />),
    );
    await waitFor(() => {
      expect(getByText('Confirmed on Solana devnet')).toBeTruthy();
    });
    expect(queryByText(/Solana mainnet/)).toBeNull();
    fireEvent.press(getByTestId('tx-status-details'));
    expect(openURL).toHaveBeenCalledWith('https://solscan.io/tx/S?cluster=devnet');
  });

  it('mainnet (control): "Confirmed on Solana mainnet", the link has no cluster', async () => {
    mockSubmit.mockResolvedValueOnce({signature: 'S', lastValidBlockHeight: 1000});
    const {getByText, getByTestId} = render(
      withSafeArea(<TransactionStatusScreen intent={intent} onDashboard={jest.fn()} />),
    );
    await waitFor(() => {
      expect(getByText('Confirmed on Solana mainnet')).toBeTruthy();
    });
    fireEvent.press(getByTestId('tx-status-details'));
    expect(openURL).toHaveBeenCalledWith('https://solscan.io/tx/S');
  });
});

describe('M1d — #21 signs from the intent\'s source (spec §3.3)', () => {
  const A3 = '3YqEpfo3c818GhvbQ1UmVY1nJxw16vtu4JB9peJXT94k';
  const render21 = (i: typeof intent) =>
    render(withSafeArea(<TransactionStatusScreen intent={i} onDashboard={jest.fn()} onViewDetails={jest.fn()} />));

  it('the scheme parsed from the intent and the expected signer = the source address', async () => {
    mockSubmit.mockResolvedValueOnce({signature: 'S', lastValidBlockHeight: 1000});
    render21({...intent, from: {scheme: 'slip10:3', address: A3, label: 'Account 4', isMain: false}});
    await waitFor(() => expect(mockSubmit).toHaveBeenCalled());
    expect(mockSubmit).toHaveBeenCalledWith(expect.objectContaining({scheme: {kind: 'slip10', account: 3}, expectedSigner: A3}));
  });

  it('Review Focus 2: the signer refusal is shown with its code (nothing was signed)', async () => {
    // M1d: the real error class (the module is mocked above), so the code the screen keys on is the producer's own
    const {SendSignerMismatchError} = jest.requireActual('../../../modules/solana/sendTransaction') as typeof import('../../../modules/solana/sendTransaction');
    mockSubmit.mockRejectedValueOnce(new SendSignerMismatchError(A3));
    const r = render21({...intent, from: {scheme: 'slip10:3', address: A3, label: 'Account 4', isMain: false}});
    await waitFor(() => expect(r.getByText(/E_SEND_SIGNER_MISMATCH/)).toBeTruthy());
    expect(r.getByText('Transaction failed')).toBeTruthy();
    // review m1: the same key would refuse again — Done only, no Retry (the generic failure row above keeps its Retry)
    expect(r.queryByTestId('tx-status-retry')).toBeNull();
    expect(r.getByTestId('tx-status-done')).toBeTruthy();
  });

  it('re-review n1: the no-Retry rule keys on the code, not the text — a coded error with a reworded message has no Retry; the same text without a code keeps it', async () => {
    const coded = Object.assign(new Error('the account key is not the one expected'), {code: 'E_SEND_SIGNER_MISMATCH'});
    mockSubmit.mockRejectedValueOnce(coded);
    const a = render21({...intent, from: {scheme: 'slip10:3', address: A3, label: 'Account 4', isMain: false}});
    await waitFor(() => expect(a.getByText(/not the one expected/)).toBeTruthy());
    expect(a.queryByTestId('tx-status-retry')).toBeNull();
    a.unmount();
    mockSubmit.mockRejectedValueOnce(new Error('E_SEND_SIGNER_MISMATCH: text only, no code'));
    const b = render21({...intent, from: {scheme: 'slip10:3', address: A3, label: 'Account 4', isMain: false}});
    await waitFor(() => expect(b.getByText(/text only, no code/)).toBeTruthy());
    expect(b.getByTestId('tx-status-retry')).toBeTruthy();
  });

  it('review I1: a token from a non-main intent → the SPL branch carries the source\'s scheme and expected signer', async () => {
    mockSubmit.mockResolvedValueOnce({signature: 'S', lastValidBlockHeight: 1000});
    render21({
      ...intent,
      tokenMint: 'ERkpCFGaoWmeZPhKTUHumrqHTP1QmyHVhMJUnxbRPKCs',
      tokenSymbol: 'TEST',
      from: {scheme: 'slip10:3', address: A3, label: 'Account 4', isMain: false},
    });
    await waitFor(() => expect(mockSubmit).toHaveBeenCalled());
    expect(mockSubmit).toHaveBeenCalledWith(expect.objectContaining({kind: 'spl', scheme: {kind: 'slip10', account: 3}, expectedSigner: A3}));
  });

  it('plan A16: a scheme that does not parse strictly → E_SEND_SCHEME, the keychain never asked', async () => {
    const r = render21({...intent, from: {scheme: 'slip10:01', address: A3, label: 'Account 2', isMain: false}});
    await waitFor(() => expect(r.getByText(/E_SEND_SCHEME/)).toBeTruthy());
    expect(mockSubmit).not.toHaveBeenCalled();
    expect(r.queryByTestId('tx-status-retry')).toBeNull(); // review m1: not retryable
  });
});

describe('M1d review M1 — the source account is re-read after a confirmed send', () => {
  it('success invalidates the source\'s accountSnapshot and txHistory entries', async () => {
    const spy = jest.spyOn(queryClient, 'invalidateQueries');
    const from = {scheme: 'slip10:3', address: '3YqEpfo3c818GhvbQ1UmVY1nJxw16vtu4JB9peJXT94k', label: 'Account 4', isMain: false};
    const r = render(withSafeArea(<TransactionStatusScreen intent={{...intent, from}} onDashboard={jest.fn()} onViewDetails={jest.fn()} />));
    await waitFor(() => expect(r.getByTestId('tx-status-done')).toBeTruthy());
    expect(spy).toHaveBeenCalledWith({queryKey: ['accountSnapshot', from.address]});
    expect(spy).toHaveBeenCalledWith({queryKey: ['txHistory', from.address]});
    spy.mockRestore();
  });

  // final review 11: a send to one of one's own accounts lands in THAT account's history too
  it("success also invalidates the recipient's txHistory entry (a send between one's own accounts)", async () => {
    const spy = jest.spyOn(queryClient, 'invalidateQueries');
    const r = render(withSafeArea(<TransactionStatusScreen intent={intent} onDashboard={jest.fn()} onViewDetails={jest.fn()} />));
    await waitFor(() => expect(r.getByTestId('tx-status-done')).toBeTruthy());
    expect(spy).toHaveBeenCalledWith({queryKey: ['txHistory', intent.recipient]});
    spy.mockRestore();
  });

  it('a failed send invalidates nothing', async () => {
    const spy = jest.spyOn(queryClient, 'invalidateQueries');
    mockSubmit.mockRejectedValueOnce(new Error('boom'));
    const r = render(withSafeArea(<TransactionStatusScreen intent={intent} onDashboard={jest.fn()} onViewDetails={jest.fn()} />));
    await waitFor(() => expect(r.getByTestId('tx-status-retry')).toBeTruthy());
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe('post-M1d §4 / P3 — the "linked" tag is written only on a confirmed Send', () => {
  const A3 = '3YqEpfo3c818GhvbQ1UmVY1nJxw16vtu4JB9peJXT94k';
  const linking = {...intent, linksAccounts: [A3]};
  const screen = (i: typeof linking | typeof intent = linking) =>
    render(withSafeArea(<TransactionStatusScreen intent={i} onDashboard={jest.fn()} onViewDetails={jest.fn()} />));

  it("confirmed -> written once, with the intent's accounts", async () => {
    const r = screen();
    await waitFor(() => expect(r.getByText('Sent successfully')).toBeTruthy());
    expect(mockRecordLinks).toHaveBeenCalledTimes(1);
    expect(mockRecordLinks).toHaveBeenCalledWith([A3]);
  });

  it('R14: a landed-but-failed Send (confirmed WITH err) -> nothing written', async () => {
    mockSubmit.mockResolvedValueOnce({signature: 'S', lastValidBlockHeight: 1000});
    mockGetSignatureStatus.mockResolvedValue({value: {confirmationStatus: 'confirmed', slot: 42, err: {x: 1}}});
    const r = screen();
    await waitFor(() => expect(r.getByText('Transaction failed')).toBeTruthy());
    expect(mockRecordLinks).not.toHaveBeenCalled();
  });

  it('a failed submit -> nothing written', async () => {
    mockSubmit.mockRejectedValueOnce(new Error('boom'));
    const r = screen();
    await waitFor(() => expect(r.getByTestId('tx-status-retry')).toBeTruthy());
    expect(mockRecordLinks).not.toHaveBeenCalled();
  });

  it('an unknown outcome (no status yet) -> nothing written; R15: a late confirmation while mounted -> written once', async () => {
    mockGetSignatureStatus.mockResolvedValue({value: null});
    const r = screen();
    await waitFor(() => expect(mockGetSignatureStatus.mock.calls.length).toBeGreaterThanOrEqual(2), {timeout: 4000});
    expect(mockRecordLinks).not.toHaveBeenCalled();
    mockGetSignatureStatus.mockResolvedValue({value: {confirmationStatus: 'confirmed', slot: 42}});
    await waitFor(() => expect(r.getByText('Sent successfully')).toBeTruthy(), {timeout: 4000});
    expect(mockRecordLinks).toHaveBeenCalledTimes(1);
  });

  it('cancel: unmounted before any confirmation -> nothing written, also not afterwards', async () => {
    mockGetSignatureStatus.mockResolvedValue({value: null});
    const r = screen();
    await waitFor(() => expect(mockGetSignatureStatus).toHaveBeenCalled(), {timeout: 4000});
    r.unmount();
    mockGetSignatureStatus.mockResolvedValue({value: {confirmationStatus: 'confirmed', slot: 42}});
    await new Promise(res => setTimeout(res, 1200));
    expect(mockRecordLinks).not.toHaveBeenCalled();
  });

  it('a Send that links nothing -> the queue is not touched', async () => {
    const r = screen({...intent, linksAccounts: []});
    await waitFor(() => expect(r.getByText('Sent successfully')).toBeTruthy());
    expect(mockRecordLinks).not.toHaveBeenCalled();
  });

  it('a tag write that throws never turns a successful Send into a failure', async () => {
    mockRecordLinks.mockImplementationOnce(() => {
      throw new Error('registry');
    });
    const r = screen();
    await waitFor(() => expect(r.getByText('Sent successfully')).toBeTruthy());
    expect(r.queryByText('Transaction failed')).toBeNull();
  });
});
