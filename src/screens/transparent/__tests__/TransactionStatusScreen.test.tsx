import React from 'react';
import {render, waitFor, fireEvent, act} from '@testing-library/react-native';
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

// the LIVE Noctura fee at sign time (the carried one is intent.markupLamports)
const mockLiveMarkup = {current: 0n};
jest.mock('../../../modules/solana/transactionBuilder', () => ({getTransferMarkupLamports: () => mockLiveMarkup.current}));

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
import type {TransferIntent} from '../../../types/transfer';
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

  // final review I2: the file's first render pays the cold transform/first-mount cost on CI (cold cache, coverage,
  // parallel workers) — an explicit budget like the file's other real-timer tests, not a raised global timeout
  await waitFor(
    () => {
      expect(getByText('Sent successfully')).toBeTruthy();
    },
    {timeout: 10_000},
  );

  expect(getByTestId('tx-status-done')).toBeTruthy();
}, 15_000);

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

describe('send-fee-truth — #21 signs with the carried values and shows those fees (owner 2026-11-28)', () => {
  const NOC = 'B61SyRxF2b8JwSLZHgEUF6rtn6NUikkrK1EMEgP6nhXW';
  const TO = 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk';
  const token = {...intent, recipient: TO, tokenMint: NOC, tokenSymbol: 'NOC', amount: '1'};
  const show = (i: TransferIntent) => render(withSafeArea(<TransactionStatusScreen intent={i} onDashboard={jest.fn()} onViewDetails={jest.fn()} />));
  const value = (r: ReturnType<typeof render>, id: string): unknown => r.getByTestId(id).props.children;
  beforeEach(() => {
    mockLiveMarkup.current = 0n;
  });

  it('the carried price and markup are what the signer gets — a congested fast price (1 000 000) as is', async () => {
    mockSubmit.mockResolvedValueOnce({signature: 'S', lastValidBlockHeight: 1000});
    const r = show({...token, priorityLevel: 'fast' as const, priorityFeeMicroLamports: 1_000_000});
    await waitFor(() => expect(r.getByText('Sent successfully')).toBeTruthy());
    expect(mockSubmit).toHaveBeenCalledWith(expect.objectContaining({kind: 'spl', priorityFee: 1_000_000, createAta: false, expectedMarkupLamports: 0n}));
    expect(value(r, 'tx-status-fee')).toBe('0.000045 SOL');
    expect(value(r, 'tx-status-fee-label')).toBe('Fee paid');
    expect(r.queryByTestId('tx-status-rent')).toBeNull();
    expect(r.queryByTestId('tx-status-markup')).toBeNull();
  });

  it('a SOL send carries the shown Noctura fee to the signer and lists it', async () => {
    mockLiveMarkup.current = 20_000n;
    mockSubmit.mockResolvedValueOnce({signature: 'S', lastValidBlockHeight: 1000});
    const r = show({...intent, markupLamports: '20000'});
    await waitFor(() => expect(r.getByText('Sent successfully')).toBeTruthy());
    expect(mockSubmit).toHaveBeenCalledWith(expect.objectContaining({kind: 'sol', expectedMarkupLamports: 20_000n}));
    expect(value(r, 'tx-status-markup')).toBe('0.00002 SOL');
    expect(r.queryByTestId('tx-status-rent')).toBeNull();
  });

  it('the on-chain case: Normal token send at 50 000 → "Fee paid 0.000007 SOL"', async () => {
    mockSubmit.mockResolvedValueOnce({signature: 'S', lastValidBlockHeight: 1000});
    const r = show(token);
    await waitFor(() => expect(r.getByText('Sent successfully')).toBeTruthy());
    expect(value(r, 'tx-status-fee')).toBe('0.000007 SOL');
  });

  it('Review Focus 2 (review I5): createAta → the signer gets createAta true; confirmed shows the 65 000 fee, the rent and the markup rows, as #20 did', async () => {
    mockLiveMarkup.current = 20_000n;
    mockSubmit.mockResolvedValueOnce({signature: 'S', lastValidBlockHeight: 1000});
    const r = show({...token, createAta: true, markupLamports: '20000'});
    await waitFor(() => expect(r.getByText('Sent successfully')).toBeTruthy());
    expect(mockSubmit).toHaveBeenCalledWith(expect.objectContaining({createAta: true, priorityFee: 50_000, expectedMarkupLamports: 20_000n}));
    expect(value(r, 'tx-status-fee')).toBe('0.00000825 SOL');
    expect(value(r, 'tx-status-rent')).toBe('0.00148844 SOL');
    expect(value(r, 'tx-status-markup')).toBe('0.00002 SOL');
  });

  it('Review Focus 4: expiry → resubmit signs the SAME price again', async () => {
    mockSubmit.mockResolvedValueOnce({signature: 'S1', lastValidBlockHeight: 10}).mockResolvedValueOnce({signature: 'S2', lastValidBlockHeight: 20});
    mockGetSignatureStatus.mockResolvedValue({value: null});
    mockGetBlockHeight.mockResolvedValue(100);
    const r = show({...token, priorityFeeMicroLamports: 77_000});
    await waitFor(() => expect(mockSubmit).toHaveBeenCalledTimes(2), {timeout: 10_000});
    expect(mockSubmit.mock.calls.map(c => c[0].priorityFee)).toEqual([77_000, 77_000]);
    r.unmount();
  }, 15_000);

  it("Review Focus 4: an earlier attempt landed (adopted, not re-sent) → the fee row is that attempt's fee", async () => {
    mockSubmit.mockResolvedValueOnce({signature: 'S1', lastValidBlockHeight: 10});
    mockGetBlockHeight.mockResolvedValue(100);
    // pending while #21 polls; confirmed once the expiry check has run — i.e. for findLandedSignature's look
    mockGetSignatureStatus.mockImplementation(async () =>
      mockGetBlockHeight.mock.calls.length > 0 ? {value: {confirmationStatus: 'confirmed', slot: 77}} : {value: null},
    );
    const r = show({...token, priorityFeeMicroLamports: 77_000});
    await waitFor(() => expect(r.getByText('Sent successfully')).toBeTruthy(), {timeout: 10_000});
    expect(mockSubmit).toHaveBeenCalledTimes(1);
    expect(value(r, 'tx-status-fee')).toBe('0.00000808 SOL'); // 5 000 + 77 000 × 40 000 / 1e6
    r.unmount();
  }, 15_000);

  it('D9: in flight the row is "Network fee" with the rows that will apply', async () => {
    mockSubmit.mockResolvedValueOnce({signature: 'S', lastValidBlockHeight: 1000});
    mockGetSignatureStatus.mockResolvedValue({value: null});
    const r = show({...token, createAta: true});
    await waitFor(() => expect(value(r, 'tx-status-fee-label')).toBe('Network fee'));
    expect(value(r, 'tx-status-fee')).toBe('0.00000825 SOL');
    expect(value(r, 'tx-status-rent')).toBe('0.00148844 SOL');
    r.unmount();
  });

  it('D9 (coordinator): landed but failed → "Fee paid" with the network fee ONLY — the rent and the Noctura fee were not charged', async () => {
    mockLiveMarkup.current = 20_000n;
    mockSubmit.mockResolvedValueOnce({signature: 'S', lastValidBlockHeight: 1000});
    mockGetSignatureStatus.mockResolvedValue({value: {confirmationStatus: 'confirmed', slot: 9, err: {InstructionError: [1, 'Custom']}}});
    const r = show({...token, createAta: true, markupLamports: '20000'});
    await waitFor(() => expect(r.getByText('Transaction failed')).toBeTruthy());
    expect(value(r, 'tx-status-fee-label')).toBe('Fee paid');
    expect(value(r, 'tx-status-fee')).toBe('0.00000825 SOL');
    expect(r.queryByTestId('tx-status-rent')).toBeNull();
    expect(r.queryByTestId('tx-status-markup')).toBeNull();
  });

  it('R3: landed-failed, then Retry that is still in flight → the row stays "Fee paid", network fee only', async () => {
    mockSubmit.mockResolvedValueOnce({signature: 'S1', lastValidBlockHeight: 1000}).mockResolvedValueOnce({signature: 'S2', lastValidBlockHeight: 1000});
    mockGetSignatureStatus.mockResolvedValue({value: {confirmationStatus: 'confirmed', slot: 9, err: {InstructionError: [1, 'Custom']}}});
    const r = show({...token, createAta: true, priorityFeeMicroLamports: 77_000});
    await waitFor(() => expect(r.getByText('Transaction failed')).toBeTruthy());
    mockGetSignatureStatus.mockResolvedValue({value: null}); // the retry's own signature is pending; the failed one stays failed for findLandedSignature (err → skipped)
    fireEvent.press(r.getByTestId('tx-status-retry'));
    await waitFor(() => expect(mockSubmit).toHaveBeenCalledTimes(2));
    // review I3: a Retry signs the carried price, the carried createAta and the carried Noctura fee, as the first attempt did
    expect(mockSubmit.mock.calls.map(c => [c[0].priorityFee, 'createAta' in c[0] ? c[0].createAta : null, c[0].expectedMarkupLamports])).toEqual([
      [77_000, true, 0n],
      [77_000, true, 0n],
    ]);
    expect(value(r, 'tx-status-fee-label')).toBe('Fee paid');
    expect(r.queryByTestId('tx-status-rent')).toBeNull();
    r.unmount();
  });

  it('review I3: the live Noctura fee changes between a landed-failed attempt and Retry → the Retry is not submitted, no Retry button', async () => {
    mockSubmit.mockResolvedValueOnce({signature: 'S1', lastValidBlockHeight: 1000});
    mockGetSignatureStatus.mockResolvedValue({value: {confirmationStatus: 'confirmed', slot: 9, err: {InstructionError: [1, 'Custom']}}});
    const r = show(token);
    await waitFor(() => expect(r.getByText('Transaction failed')).toBeTruthy());
    mockLiveMarkup.current = 20_000n;
    fireEvent.press(r.getByTestId('tx-status-retry'));
    await waitFor(() => expect(r.getByText(/E_SEND_FEE_CHANGED/)).toBeTruthy());
    expect(mockSubmit).toHaveBeenCalledTimes(1);
    expect(r.queryByTestId('tx-status-retry')).toBeNull();
    r.unmount();
  });

  it('m2: a Retry that confirms after a landed-failed attempt shows the success rows (rent and Noctura fee)', async () => {
    mockLiveMarkup.current = 20_000n;
    mockSubmit.mockResolvedValueOnce({signature: 'S1', lastValidBlockHeight: 1000}).mockResolvedValueOnce({signature: 'S2', lastValidBlockHeight: 1000});
    mockGetSignatureStatus.mockImplementation(async (sig: string) =>
      sig === 'S1' ? {value: {confirmationStatus: 'confirmed', slot: 9, err: {InstructionError: [1, 'Custom']}}} : {value: {confirmationStatus: 'confirmed', slot: 10}},
    );
    const r = show({...token, createAta: true, markupLamports: '20000'});
    await waitFor(() => expect(r.getByText('Transaction failed')).toBeTruthy());
    fireEvent.press(r.getByTestId('tx-status-retry'));
    await waitFor(() => expect(r.getByText('Sent successfully')).toBeTruthy());
    expect(value(r, 'tx-status-rent')).toBe('0.00148844 SOL');
    expect(value(r, 'tx-status-markup')).toBe('0.00002 SOL');
    r.unmount();
  });

  it('m1: a SOL intent that says createAta lists no recipient-account row', async () => {
    mockSubmit.mockResolvedValueOnce({signature: 'S', lastValidBlockHeight: 1000});
    const r = show({...intent, createAta: true});
    await waitFor(() => expect(r.getByText('Sent successfully')).toBeTruthy());
    expect(r.queryByTestId('tx-status-rent')).toBeNull();
  });

  it('review I1 (ruling): an earlier attempt landed but was reported failed, then the Noctura fee changes → Retry ADOPTS it: success, its rows, no refusal, no second broadcast', async () => {
    mockSubmit.mockResolvedValueOnce({signature: 'S1', lastValidBlockHeight: 10}).mockRejectedValueOnce(new Error('network reset'));
    mockGetSignatureStatus.mockResolvedValue({value: null});
    mockGetBlockHeight.mockResolvedValue(100);
    const r = show({...token, createAta: true});
    await waitFor(() => expect(r.getByText('Transaction failed')).toBeTruthy(), {timeout: 10_000});
    expect(mockSubmit).toHaveBeenCalledTimes(2);
    // S1 had landed all along; the fee then changes
    mockGetSignatureStatus.mockResolvedValue({value: {confirmationStatus: 'confirmed', slot: 55}});
    mockLiveMarkup.current = 20_000n;
    fireEvent.press(r.getByTestId('tx-status-retry'));
    await waitFor(() => expect(r.getByText('Sent successfully')).toBeTruthy());
    expect(r.queryByText(/No funds were sent/)).toBeNull(); // Q6: the refusal's copy is now "No funds were sent" (was /Nothing was sent/)
    expect(mockSubmit).toHaveBeenCalledTimes(2);
    expect(value(r, 'tx-status-fee-label')).toBe('Fee paid');
    expect(value(r, 'tx-status-rent')).toBe('0.00148844 SOL');
    r.unmount();
  }, 15_000);

  it('D9: expired without landing → no fee rows (nothing was charged)', async () => {
    // three attempts, each Once: jest.clearAllMocks() in this file's beforeEach does not undo a persistent mockResolvedValue
    mockSubmit
      .mockResolvedValueOnce({signature: 'S1', lastValidBlockHeight: 10})
      .mockResolvedValueOnce({signature: 'S2', lastValidBlockHeight: 10})
      .mockResolvedValueOnce({signature: 'S3', lastValidBlockHeight: 10});
    mockGetSignatureStatus.mockResolvedValue({value: null});
    mockGetBlockHeight.mockResolvedValue(100);
    const r = show(token);
    await waitFor(() => expect(r.getByText(/Transaction expired/)).toBeTruthy(), {timeout: 40_000}); // m7: a ~15 s path
    expect(r.queryByTestId('tx-status-fee')).toBeNull();
    r.unmount();
  }, 45_000);

  it('Review Focus 5 (owner): the live Noctura fee differs from the one shown → the keychain is never asked, nothing is submitted, the reason is shown, no Retry', async () => {
    mockLiveMarkup.current = 20_000n;
    const r = show(token); // carried '0'
    await waitFor(() => expect(r.getByText(/E_SEND_FEE_CHANGED/)).toBeTruthy());
    expect(r.getByText(/No funds were sent\. Start the send again\./)).toBeTruthy(); // Q6 (was /Nothing was sent/)
    expect(mockSubmit).not.toHaveBeenCalled();
    expect(r.queryByTestId('tx-status-retry')).toBeNull();
  });

  it("the signer's own refusal (the fee changed between #21's check and the build) is not retryable either", async () => {
    mockSubmit.mockRejectedValueOnce(Object.assign(new Error('The Noctura fee changed … (E_SEND_FEE_CHANGED)'), {code: 'E_SEND_FEE_CHANGED'}));
    const r = show(token);
    await waitFor(() => expect(r.getByText(/E_SEND_FEE_CHANGED/)).toBeTruthy());
    expect(r.queryByTestId('tx-status-retry')).toBeNull();
  });

  it('an unusable carried price → nothing is signed, E_SEND_FEE, no Retry', async () => {
    const r = show({...token, priorityFeeMicroLamports: 0});
    await waitFor(() => expect(r.getByText(/E_SEND_FEE\)/)).toBeTruthy());
    expect(mockSubmit).not.toHaveBeenCalled();
    expect(r.queryByTestId('tx-status-retry')).toBeNull();
  });
});

describe('final fix batch — fees of every landed attempt, a broadcast that threw after signing, honest stage copy', () => {
  const NOC = 'B61SyRxF2b8JwSLZHgEUF6rtn6NUikkrK1EMEgP6nhXW';
  const TO = 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk';
  const token = {...intent, recipient: TO, tokenMint: NOC, tokenSymbol: 'NOC', amount: '1'};
  const show = (i: TransferIntent) => render(withSafeArea(<TransactionStatusScreen intent={i} onDashboard={jest.fn()} onViewDetails={jest.fn()} />));
  const value = (r: ReturnType<typeof render>, id: string): unknown => r.getByTestId(id).props.children;
  const LANDED_FAILED = {value: {confirmationStatus: 'confirmed', slot: 9, err: {InstructionError: [1, 'Custom']}}};
  // the real class (the signer module is mocked above); the screen keys on its code
  const {SendMaybeSentError} = jest.requireActual('../../../modules/solana/landedSignature') as typeof import('../../../modules/solana/landedSignature');
  beforeEach(() => {
    mockLiveMarkup.current = 0n;
  });

  it('(a) landed-failed, then a Retry that confirms → "Fee paid" is BOTH network fees; rent and Noctura fee of the confirmed one only', async () => {
    mockLiveMarkup.current = 20_000n;
    mockSubmit.mockResolvedValueOnce({signature: 'S1', lastValidBlockHeight: 1000}).mockResolvedValueOnce({signature: 'S2', lastValidBlockHeight: 1000});
    mockGetSignatureStatus.mockImplementation(async (sig: string) => (sig === 'S1' ? LANDED_FAILED : {value: {confirmationStatus: 'confirmed', slot: 10}}));
    const r = show({...token, createAta: true, markupLamports: '20000'});
    await waitFor(() => expect(r.getByText('Transaction failed')).toBeTruthy());
    expect(value(r, 'tx-status-fee')).toBe('0.00000825 SOL'); // one landed attempt
    fireEvent.press(r.getByTestId('tx-status-retry'));
    await waitFor(() => expect(r.getByText('Sent successfully')).toBeTruthy());
    expect(value(r, 'tx-status-fee-label')).toBe('Fee paid');
    expect(value(r, 'tx-status-fee')).toBe('0.0000165 SOL'); // 2 × 8 250
    expect(value(r, 'tx-status-rent')).toBe('0.00148844 SOL'); // once
    expect(value(r, 'tx-status-markup')).toBe('0.00002 SOL'); // once
    r.unmount();
  });

  it('(a) two landed-failed attempts → "Fee paid" is the sum of the two, nothing else', async () => {
    mockSubmit.mockResolvedValueOnce({signature: 'S1', lastValidBlockHeight: 1000}).mockResolvedValueOnce({signature: 'S2', lastValidBlockHeight: 1000});
    mockGetSignatureStatus.mockResolvedValue(LANDED_FAILED);
    const r = show({...token, createAta: true});
    await waitFor(() => expect(r.getByText('Transaction failed')).toBeTruthy());
    fireEvent.press(r.getByTestId('tx-status-retry'));
    await waitFor(() => expect(value(r, 'tx-status-fee')).toBe('0.0000165 SOL'));
    expect(r.getByText('Transaction failed')).toBeTruthy();
    expect(mockSubmit).toHaveBeenCalledTimes(2);
    expect(r.queryByTestId('tx-status-rent')).toBeNull();
    r.unmount();
  });

  it('m4/Q6: after a landed-failed attempt, a Retry refused for a changed Noctura fee says "No funds were sent" beside the "Fee paid" row', async () => {
    mockSubmit.mockResolvedValueOnce({signature: 'S1', lastValidBlockHeight: 1000});
    mockGetSignatureStatus.mockResolvedValue(LANDED_FAILED);
    const r = show(token);
    await waitFor(() => expect(r.getByText('Transaction failed')).toBeTruthy());
    mockLiveMarkup.current = 20_000n;
    fireEvent.press(r.getByTestId('tx-status-retry'));
    await waitFor(() => expect(r.getByText(/E_SEND_FEE_CHANGED/)).toBeTruthy());
    expect(r.getByText(/No funds were sent\./)).toBeTruthy();
    expect(r.queryByText(/Nothing was sent/)).toBeNull();
    expect(value(r, 'tx-status-fee-label')).toBe('Fee paid');
    expect(value(r, 'tx-status-fee')).toBe('0.000007 SOL');
    r.unmount();
  });

  it('(b)/Q5: the broadcast throws after signing → "May have been sent — checking", no Retry; that signature is watched and, when it confirms, adopted — never sent twice', async () => {
    mockSubmit.mockRejectedValueOnce(new SendMaybeSentError('S1', 1000, new Error('socket hang up')));
    mockGetSignatureStatus.mockResolvedValue({value: null});
    const r = show(token);
    await waitFor(() => expect(r.getByText('May have been sent — checking')).toBeTruthy());
    expect(r.queryByText('Transaction failed')).toBeNull();
    expect(r.queryByTestId('tx-status-retry')).toBeNull();
    expect(r.queryByTestId('tx-status-done')).toBeNull();
    expect(value(r, 'tx-status-fee-label')).toBe('Network fee');
    await waitFor(() => expect(mockGetSignatureStatus).toHaveBeenCalledWith('S1'));
    mockGetSignatureStatus.mockResolvedValue({value: {confirmationStatus: 'confirmed', slot: 70}});
    await waitFor(() => expect(r.getByText('Sent successfully')).toBeTruthy());
    expect(mockSubmit).toHaveBeenCalledTimes(1);
    expect(value(r, 'tx-status-fee')).toBe('0.000007 SOL');
    r.unmount();
  });

  it('(b)/Q5: it never lands and its blockhash expires → only then Retry (no automatic resend); the Retry first asks about that signature', async () => {
    mockSubmit.mockRejectedValueOnce(new SendMaybeSentError('S1', 10, new Error('timeout'))).mockResolvedValueOnce({signature: 'S2', lastValidBlockHeight: 1000});
    mockGetSignatureStatus.mockResolvedValue({value: null});
    mockGetBlockHeight.mockResolvedValue(0); // not expired yet
    const r = show(token);
    await waitFor(() => expect(r.getByText('May have been sent — checking')).toBeTruthy());
    await waitFor(() => expect(mockGetBlockHeight).toHaveBeenCalled(), {timeout: 15_000}); // one expiry check ran (~5 s): still S1's to land
    expect(r.queryByTestId('tx-status-retry')).toBeNull();
    mockGetBlockHeight.mockResolvedValue(100); // now past S1's lastValidBlockHeight
    await waitFor(() => expect(r.getByText(/can no longer arrive\. No funds were sent\. Tap Retry/)).toBeTruthy(), {timeout: 15_000}); // the next check (~5 s)
    expect(mockSubmit).toHaveBeenCalledTimes(1); // expiry of a maybe-sent attempt never re-sends by itself
    expect(r.queryByTestId('tx-status-fee')).toBeNull(); // nothing landed, nothing charged
    const before = mockGetSignatureStatus.mock.calls.length;
    fireEvent.press(r.getByTestId('tx-status-retry'));
    await waitFor(() => expect(mockSubmit).toHaveBeenCalledTimes(2));
    expect(mockGetSignatureStatus.mock.calls.slice(before).map(c => c[0])).toContain('S1');
    r.unmount();
  }, 45_000);

  it('(b)/Q5 negative control: an error with no signature (thrown before signing) is "Transaction failed" with Retry at once', async () => {
    mockSubmit.mockRejectedValueOnce(Object.assign(new Error('timeout'), {lastValidBlockHeight: 10}));
    const r = show(token);
    await waitFor(() => expect(r.getByText('Transaction failed')).toBeTruthy());
    expect(r.getByTestId('tx-status-retry')).toBeTruthy();
    expect(r.queryByText('May have been sent — checking')).toBeNull();
  });

  it('m5: before anything is signed the stage says "Preparing transaction…" / nothing sent yet — not "Submitted"', async () => {
    mockSubmit.mockImplementationOnce(() => new Promise(() => undefined));
    const r = show(token);
    await waitFor(() => expect(mockSubmit).toHaveBeenCalled());
    expect(r.getByText('Preparing transaction…')).toBeTruthy();
    expect(r.getByText('Nothing has been sent yet')).toBeTruthy();
    expect(r.queryByText(/Submitted to/)).toBeNull();
    expect(r.queryByText('Broadcasting transaction…')).toBeNull();
    r.unmount();
  });

  it('n1: a Retry that adopts nothing asks about the earlier signature ONCE before signing again', async () => {
    mockSubmit.mockResolvedValueOnce({signature: 'S1', lastValidBlockHeight: 1000}).mockResolvedValueOnce({signature: 'S2', lastValidBlockHeight: 1000});
    mockGetSignatureStatus.mockImplementation(async (sig: string) => (sig === 'S1' ? LANDED_FAILED : {value: null}));
    const r = show(token);
    await waitFor(() => expect(r.getByText('Transaction failed')).toBeTruthy());
    const before = mockGetSignatureStatus.mock.calls.length;
    fireEvent.press(r.getByTestId('tx-status-retry'));
    await waitFor(() => expect(mockSubmit).toHaveBeenCalledTimes(2));
    const secondSubmitAt = mockSubmit.mock.invocationCallOrder[1];
    const lookupsBeforeResend = mockGetSignatureStatus.mock.calls
      .map((c, k) => ({sig: c[0] as string, at: mockGetSignatureStatus.mock.invocationCallOrder[k]}))
      .slice(before)
      .filter(x => x.sig === 'S1' && x.at < secondSubmitAt);
    expect(lookupsBeforeResend).toHaveLength(1);
    r.unmount();
  });
});

describe('fix round 2 — a look-up that could not be answered never signs; Back is blocked mid-send; Done when unreachable', () => {
  const NOC = 'B61SyRxF2b8JwSLZHgEUF6rtn6NUikkrK1EMEgP6nhXW';
  const TO = 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk';
  const token = {...intent, recipient: TO, tokenMint: NOC, tokenSymbol: 'NOC', amount: '1'};
  const LANDED_FAILED = {value: {confirmationStatus: 'confirmed', slot: 9, err: {InstructionError: [1, 'Custom']}}};
  const {SendMaybeSentError} = jest.requireActual('../../../modules/solana/landedSignature') as typeof import('../../../modules/solana/landedSignature');
  const {BackHandler, Alert} = jest.requireActual('react-native') as typeof import('react-native');
  const rpcDown = async () => {
    throw new Error('rpc down');
  };
  let backHandlers: Array<() => boolean | null | undefined> = [];
  let addListener: jest.SpyInstance;
  let alertSpy: jest.SpyInstance;
  let nowSpy: jest.SpyInstance | null = null;
  beforeEach(() => {
    mockLiveMarkup.current = 0n;
    // an unused *Once value from an earlier test would otherwise be this test's first submit
    mockSubmit.mockReset().mockResolvedValue({signature: 'S', lastValidBlockHeight: 1000});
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
  const pressBack = () => backHandlers[backHandlers.length - 1]!();
  const show = (i: TransferIntent, onDashboard = jest.fn()) => render(withSafeArea(<TransactionStatusScreen intent={i} onDashboard={onDashboard} onViewDetails={jest.fn()} />));

  it("R1 (the reviewer's probe): broadcast throws after signing, every status read rejects, the block height answers past expiry → no \"No funds were sent\", no Retry, no second submit; still checking", async () => {
    mockSubmit.mockRejectedValueOnce(new SendMaybeSentError('S1', 10, new Error('socket hang up')));
    mockGetSignatureStatus.mockImplementation(rpcDown);
    mockGetBlockHeight.mockResolvedValue(100);
    const r = show(token);
    await waitFor(() => expect(r.getByText('May have been sent — checking')).toBeTruthy());
    await waitFor(() => expect(mockGetBlockHeight.mock.calls.length).toBeGreaterThanOrEqual(2), {timeout: 15_000}); // two expiry checks (~10 s)
    expect(r.queryByText(/No funds were sent/)).toBeNull();
    expect(r.queryByText(/can no longer arrive/)).toBeNull();
    expect(r.queryByTestId('tx-status-retry')).toBeNull();
    expect(r.getByText('May have been sent — checking')).toBeTruthy();
    expect(mockSubmit).toHaveBeenCalledTimes(1);
    // the look-up asked again on the second check (it keeps asking)
    expect(mockGetSignatureStatus.mock.calls.filter(c => c[1]?.searchTransactionHistory === true).length).toBeGreaterThanOrEqual(2);
    r.unmount();
  }, 30_000);

  it('R1: the broadcasting path — an expired attempt whose look-up cannot be answered is NOT resubmitted', async () => {
    mockSubmit.mockResolvedValueOnce({signature: 'S1', lastValidBlockHeight: 10}).mockResolvedValueOnce({signature: 'S2', lastValidBlockHeight: 1000});
    // the poll's cache read answers "not seen"; the look-up (history search) cannot be answered
    mockGetSignatureStatus.mockImplementation(async (_sig: string, cfg?: {searchTransactionHistory?: boolean}) => {
      if (cfg?.searchTransactionHistory) throw new Error('rpc down');
      return {value: null};
    });
    mockGetBlockHeight.mockResolvedValue(100);
    const r = show(token);
    await waitFor(() => expect(mockGetBlockHeight.mock.calls.length).toBeGreaterThanOrEqual(2), {timeout: 15_000});
    expect(mockSubmit).toHaveBeenCalledTimes(1);
    expect(r.queryByText('Transaction failed')).toBeNull();
    expect(r.getByText('Broadcasting transaction…')).toBeTruthy();
    r.unmount();
  }, 30_000);

  it('R1: a Retry whose look-up cannot be answered signs nothing — "Could not check yet"; once it can be answered (not landed), the Retry signs', async () => {
    mockSubmit.mockResolvedValueOnce({signature: 'S1', lastValidBlockHeight: 1000}).mockResolvedValueOnce({signature: 'S2', lastValidBlockHeight: 1000});
    mockGetSignatureStatus.mockResolvedValue(LANDED_FAILED);
    const r = show(token);
    await waitFor(() => expect(r.getByText('Transaction failed')).toBeTruthy());
    mockGetSignatureStatus.mockImplementation(rpcDown);
    fireEvent.press(r.getByTestId('tx-status-retry'));
    await waitFor(() => expect(r.getByText('Could not check yet')).toBeTruthy());
    expect(r.getByText(/nothing new was signed/)).toBeTruthy();
    expect(r.queryByText(/No funds were sent/)).toBeNull();
    expect(mockSubmit).toHaveBeenCalledTimes(1);
    // positive control: the network answers (S1 landed and failed: none) → this Retry signs
    mockGetSignatureStatus.mockResolvedValue(LANDED_FAILED);
    fireEvent.press(r.getByTestId('tx-status-retry'));
    await waitFor(() => expect(mockSubmit).toHaveBeenCalledTimes(2));
    r.unmount();
  });

  it('Rm1: no usable answer for UNREACHABLE_DONE_MS → "Can\'t reach the network", only Done, never re-sent; Back is Done', async () => {
    mockSubmit.mockRejectedValueOnce(new SendMaybeSentError('S1', 10, new Error('timeout')));
    mockGetSignatureStatus.mockImplementation(rpcDown);
    mockGetBlockHeight.mockImplementation(rpcDown);
    const onDashboard = jest.fn();
    const r = show(token, onDashboard);
    await waitFor(() => expect(r.getByText('May have been sent — checking')).toBeTruthy());
    expect(r.queryByTestId('tx-status-done')).toBeNull();
    // the wall clock jumps past the bound (real timers keep running; only Date.now is moved)
    const realNow = Date.now.bind(Date);
    nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => realNow() + 121_000);
    await waitFor(() => expect(r.getByText("Can't reach the network")).toBeTruthy(), {timeout: 5_000});
    expect(r.getByText('This transaction may still arrive. Check History before sending again.')).toBeTruthy();
    expect(r.getByTestId('tx-status-done')).toBeTruthy();
    expect(r.queryByTestId('tx-status-retry')).toBeNull();
    expect(mockSubmit).toHaveBeenCalledTimes(1);
    expect(pressBack()).toBe(true);
    expect(onDashboard).toHaveBeenCalledTimes(1);
    r.unmount();
  }, 20_000);

  it('item 3: hardware Back while checking is refused (an alert, no navigation)', async () => {
    mockSubmit.mockRejectedValueOnce(new SendMaybeSentError('S1', 1000, new Error('timeout')));
    mockGetSignatureStatus.mockResolvedValue({value: null});
    const onDashboard = jest.fn();
    const r = show(token, onDashboard);
    await waitFor(() => expect(r.getByText('May have been sent — checking')).toBeTruthy());
    expect(pressBack()).toBe(true);
    expect(alertSpy).toHaveBeenCalledWith('Sending in progress', expect.stringMatching(/sent twice/));
    expect(onDashboard).not.toHaveBeenCalled();
    r.unmount();
  });

  it('item 3: hardware Back while preparing and while broadcasting is refused', async () => {
    let release: (v: {signature: string; lastValidBlockHeight: number}) => void = () => undefined;
    mockSubmit.mockImplementationOnce(() => new Promise(res => (release = res)));
    mockGetSignatureStatus.mockResolvedValue({value: null});
    const r = show(token);
    await waitFor(() => expect(r.getByText('Preparing transaction…')).toBeTruthy());
    expect(pressBack()).toBe(true);
    await act(async () => release({signature: 'S1', lastValidBlockHeight: 1000}));
    await waitFor(() => expect(r.getByText('Broadcasting transaction…')).toBeTruthy());
    expect(pressBack()).toBe(true);
    expect(alertSpy).toHaveBeenCalledTimes(2);
    r.unmount();
  });

  it('item 3 control: after a confirmed send Back is the navigator\'s (not blocked)', async () => {
    mockSubmit.mockResolvedValueOnce({signature: 'S', lastValidBlockHeight: 1000});
    const r = show(token);
    await waitFor(() => expect(r.getByText('Sent successfully')).toBeTruthy());
    expect(pressBack()).toBe(false);
    expect(alertSpy).not.toHaveBeenCalled();
    r.unmount();
  });

  it('6a: #21 left with Done on "slow" and no longer focused → it handles no Back at all (it used to swallow Back on the dashboard)', async () => {
    mockSubmit.mockResolvedValueOnce({signature: 'S1', lastValidBlockHeight: 1000});
    mockGetSignatureStatus.mockResolvedValue({value: null});
    mockGetBlockHeight.mockResolvedValue(0);
    const onDashboard = jest.fn();
    const ui = (isFocused: boolean) => withSafeArea(<TransactionStatusScreen intent={token} onDashboard={onDashboard} onViewDetails={jest.fn()} isFocused={isFocused} />);
    const r = render(ui(true));
    await waitFor(() => expect(r.getByText('Broadcasting transaction…')).toBeTruthy());
    const realNow = Date.now.bind(Date);
    nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => realNow() + 91_000);
    await waitFor(() => expect(r.getByText('Taking longer than usual')).toBeTruthy(), {timeout: 5_000});
    fireEvent.press(r.getByTestId('tx-status-done'));
    expect(onDashboard).toHaveBeenCalledTimes(1);
    expect(backHandlers.length).toBe(1); // positive control: focused, it does listen
    r.rerender(ui(false)); // the dashboard is above it now
    await waitFor(() => expect(backHandlers.length).toBe(0));
    expect(onDashboard).toHaveBeenCalledTimes(1);
    r.rerender(ui(true)); // focus returns (Back on the dashboard above it)
    await waitFor(() => expect(backHandlers.length).toBe(1));
    expect(pressBack()).toBe(true); // still "slow": Back is Done again
    expect(onDashboard).toHaveBeenCalledTimes(2);
    r.unmount();
  }, 20_000);

  it('Rm2: a Retry after an issued attempt says "Sending again…", never "Nothing has been sent yet"', async () => {
    mockSubmit.mockResolvedValueOnce({signature: 'S1', lastValidBlockHeight: 1000}).mockImplementationOnce(() => new Promise(() => undefined));
    mockGetSignatureStatus.mockResolvedValue(LANDED_FAILED);
    const r = show(token);
    await waitFor(() => expect(r.getByText('Transaction failed')).toBeTruthy());
    fireEvent.press(r.getByTestId('tx-status-retry'));
    await waitFor(() => expect(mockSubmit).toHaveBeenCalledTimes(2));
    expect(r.getByText('Sending again…')).toBeTruthy();
    expect(r.queryByText('Nothing has been sent yet')).toBeNull();
    r.unmount();
  });

  it("N1 (the reviewer's probe): Done on \"Can't reach the network\", then the RPC returns with the first attempt expired and not found → never signed again (1 submit)", async () => {
    mockSubmit.mockResolvedValueOnce({signature: 'S1', lastValidBlockHeight: 10}).mockResolvedValueOnce({signature: 'S2', lastValidBlockHeight: 1000});
    mockGetSignatureStatus.mockImplementation(rpcDown);
    mockGetBlockHeight.mockImplementation(rpcDown);
    const onDashboard = jest.fn();
    const r = show(token, onDashboard);
    await waitFor(() => expect(r.getByText('Broadcasting transaction…')).toBeTruthy());
    const realNow = Date.now.bind(Date);
    nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => realNow() + 121_000);
    await waitFor(() => expect(r.getByText("Can't reach the network")).toBeTruthy(), {timeout: 5_000});
    fireEvent.press(r.getByTestId('tx-status-done'));
    expect(onDashboard).toHaveBeenCalledTimes(1);
    // the screen stays mounted (Done pushes the dashboard); the network answers again: S1 expired, not found
    mockGetSignatureStatus.mockResolvedValue({value: null});
    mockGetBlockHeight.mockResolvedValue(100);
    // the next answered expiry check (~5 s) finds S1 expired and not found — the resubmit is where it would sign
    await waitFor(() => expect(r.getByText(/not sent again from here/)).toBeTruthy(), {timeout: 15_000});
    expect(mockSubmit).toHaveBeenCalledTimes(1); // the keychain is never asked again
    expect(r.queryByTestId('tx-status-retry')).toBeNull();
    r.unmount();
  }, 40_000);

  it('N1: Done on "slow" (stuck), then the attempt expires and is not found → never signed again (1 submit); Back-as-Done stops it too', async () => {
    mockSubmit.mockResolvedValueOnce({signature: 'S1', lastValidBlockHeight: 10}).mockResolvedValueOnce({signature: 'S2', lastValidBlockHeight: 1000});
    mockGetSignatureStatus.mockResolvedValue({value: null});
    mockGetBlockHeight.mockResolvedValue(0); // still valid
    const onDashboard = jest.fn();
    const r = show(token, onDashboard);
    await waitFor(() => expect(r.getByText('Broadcasting transaction…')).toBeTruthy());
    const realNow = Date.now.bind(Date);
    nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => realNow() + 91_000);
    await waitFor(() => expect(r.getByText('Taking longer than usual')).toBeTruthy(), {timeout: 5_000});
    expect(pressBack()).toBe(true); // Back = Done on slow
    expect(onDashboard).toHaveBeenCalledTimes(1);
    mockGetBlockHeight.mockResolvedValue(100); // now expired; the look-up finds nothing
    await waitFor(() => expect(r.getByText(/not sent again from here/)).toBeTruthy(), {timeout: 15_000});
    expect(mockSubmit).toHaveBeenCalledTimes(1);
    r.unmount();
  }, 40_000);
});
