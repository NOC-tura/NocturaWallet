import React from 'react';
import {render, fireEvent, waitFor} from '@testing-library/react-native';
import {SafeAreaProvider} from 'react-native-safe-area-context';
import type {TransferIntent} from '../../../types/transfer';

// ── Module mocks (jest.mock is hoisted above all imports) ─────────────────────

jest.mock('../../../modules/solana/sendTransaction', () => ({}));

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

jest.mock('../../../modules/keyDerivation/derivationScheme', () => ({
  loadTransparentScheme: jest.fn().mockReturnValue({kind: 'slip10', account: 0}),
}));

jest.mock('../../../modules/session/pendingAuth', () => ({
  awaitUserAuth: jest.fn().mockResolvedValue(true),
}));

jest.mock('../../../modules/addressBook/addressBookModule', () => ({
  addressBook: {
    findByAddress: jest.fn().mockReturnValue(null),
    addContact: jest.fn(),
  },
}));

// M1d (plan A8): #20 reads the source's balances from the intent, no longer walletStore

// Mock react-navigation — TxConfirmScreen calls useNavigation to get rootNav
jest.mock('@react-navigation/native', () => ({
  useNavigation: jest.fn().mockReturnValue({
    navigate: jest.fn(),
  }),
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
import {TxConfirmScreen} from '../TxConfirmScreen';
import {addressBook} from '../../../modules/addressBook/addressBookModule';

// Typed aliases for jest.Mock calls — avoids TS2352 cast errors.
const mockFindByAddress = jest.mocked(addressBook.findByAddress);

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
  from: {scheme: 'slip10:0', address: 'So11111111111111111111111111111111111111112', label: 'Account 1', isMain: true}, // M1d: #20's From row is the intent's source
  sourceBalances: {solBalance: '10000000000', tokenBalances: {}}, // M1d (plan A8): the source's balances (were the walletStore mock's 10 SOL)
  linksAccounts: [], // post-M1d §4: no own-account link in this Send
};

// ── Tests ─────────────────────────────────────────────────────────────────────

it('renders the confirm header', () => {
  const {getByText} = render(
    withSafeArea(
      <TxConfirmScreen intent={intent} onBroadcast={jest.fn()} onCancel={jest.fn()} />,
    ),
  );
  expect(getByText('Confirm')).toBeTruthy();
});

it('headline text matches /Send 0\\.001 SOL to/', () => {
  const {getByText} = render(
    withSafeArea(
      <TxConfirmScreen intent={intent} onBroadcast={jest.fn()} onCancel={jest.fn()} />,
    ),
  );
  // Headline contains "Send 0.001 SOL to <formatted address>"
  expect(getByText(/Send 0\.001 SOL to/)).toBeTruthy();
});

it('renders the send and cancel buttons', () => {
  const {getByTestId} = render(
    withSafeArea(
      <TxConfirmScreen intent={intent} onBroadcast={jest.fn()} onCancel={jest.fn()} />,
    ),
  );
  expect(getByTestId('tx-confirm-send')).toBeTruthy();
  expect(getByTestId('tx-confirm-cancel')).toBeTruthy();
});

it('calls onCancel when Cancel button is pressed', () => {
  const onCancel = jest.fn();
  const {getByTestId} = render(
    withSafeArea(
      <TxConfirmScreen intent={intent} onBroadcast={jest.fn()} onCancel={onCancel} />,
    ),
  );
  const cancelBtn = getByTestId('tx-confirm-cancel');
  fireEvent.press(cancelBtn);
  expect(onCancel).toHaveBeenCalledTimes(1);
});

it('shows detail rows for network, fee, priority, from, to', () => {
  const {getByText} = render(
    withSafeArea(
      <TxConfirmScreen intent={intent} onBroadcast={jest.fn()} onCancel={jest.fn()} />,
    ),
  );
  expect(getByText('Network')).toBeTruthy();
  expect(getByText('Solana mainnet')).toBeTruthy();
  expect(getByText('Network fee')).toBeTruthy(); // final batch (c): was 'Fee' — #20 now says "Network fee" like every other screen
  expect(getByText('Priority')).toBeTruthy();
  expect(getByText('From')).toBeTruthy();
  expect(getByText('To')).toBeTruthy();
});

// ── High-value gate tests ─────────────────────────────────────────────────────

it('shows high-value card and disables send when amount > 5% of balance', () => {
  // solBalance '1000000000' = 1 SOL (1e9 lamports), amount '0.5' = 5e8 lamports = 50%
  const highValueIntent = {...intent, amount: '0.5', sourceBalances: {solBalance: '1000000000', tokenBalances: {}}}; // M1d (plan A8): 1 SOL on the SOURCE (was set on the walletStore mock)

  const {getByTestId} = render(
    withSafeArea(
      <TxConfirmScreen intent={highValueIntent} onBroadcast={jest.fn()} onCancel={jest.fn()} />,
    ),
  );

  expect(getByTestId('tx-confirm-highvalue')).toBeTruthy();
  const sendBtn = getByTestId('tx-confirm-send');
  expect(sendBtn.props.accessibilityState?.disabled).toBe(true);
});

it('enables send after typing CONFIRM in the typed-confirm input', () => {
  const highValueIntent = {...intent, amount: '0.5', sourceBalances: {solBalance: '1000000000', tokenBalances: {}}}; // M1d (plan A8): 1 SOL on the SOURCE (was set on the walletStore mock)

  const {getByTestId} = render(
    withSafeArea(
      <TxConfirmScreen intent={highValueIntent} onBroadcast={jest.fn()} onCancel={jest.fn()} />,
    ),
  );

  // Send is disabled before typing
  expect(getByTestId('tx-confirm-send').props.accessibilityState?.disabled).toBe(true);

  // Type the sentinel
  fireEvent.changeText(getByTestId('tx-confirm-typed-input'), 'CONFIRM');

  // Send is now enabled
  expect(getByTestId('tx-confirm-send').props.accessibilityState?.disabled).toBe(false);
});

it('does not show high-value card for a small transfer', () => {
  // solBalance '10000000000' = 10 SOL, amount '0.001' = tiny fraction
  // M1d (plan A8): the intent's 10 SOL source balance is the default

  const {queryByTestId, getByTestId} = render(
    withSafeArea(
      <TxConfirmScreen intent={intent} onBroadcast={jest.fn()} onCancel={jest.fn()} />,
    ),
  );

  expect(queryByTestId('tx-confirm-highvalue')).toBeNull();
  // Send button should be enabled (not disabled)
  expect(getByTestId('tx-confirm-send').props.accessibilityState?.disabled).toBe(false);
});

// ── First-time recipient tests ────────────────────────────────────────────────

it('shows add-contact prompt when recipient is not in address book', () => {
  // M1d (plan A8): the intent's 10 SOL source balance is the default (the walletStore mock is gone)
  mockFindByAddress.mockReturnValue(null);

  const {getByTestId} = render(
    withSafeArea(
      <TxConfirmScreen intent={intent} onBroadcast={jest.fn()} onCancel={jest.fn()} />,
    ),
  );

  expect(getByTestId('tx-confirm-add-contact')).toBeTruthy();
});

it('hides the first-time prompt after pressing Skip', () => {
  // M1d (plan A8): the intent's 10 SOL source balance is the default (the walletStore mock is gone)
  mockFindByAddress.mockReturnValue(null);

  const {getByTestId, queryByTestId} = render(
    withSafeArea(
      <TxConfirmScreen intent={intent} onBroadcast={jest.fn()} onCancel={jest.fn()} />,
    ),
  );

  expect(getByTestId('tx-confirm-add-contact')).toBeTruthy();
  fireEvent.press(getByTestId('tx-confirm-skip-contact'));
  expect(queryByTestId('tx-confirm-add-contact')).toBeNull();
});

it('hides the first-time prompt after pressing Add', () => {
  // M1d (plan A8): the intent's 10 SOL source balance is the default (the walletStore mock is gone)
  mockFindByAddress.mockReturnValue(null);

  const {getByTestId, queryByTestId} = render(
    withSafeArea(
      <TxConfirmScreen intent={intent} onBroadcast={jest.fn()} onCancel={jest.fn()} />,
    ),
  );

  expect(getByTestId('tx-confirm-add-contact')).toBeTruthy();
  fireEvent.press(getByTestId('tx-confirm-add-contact'));
  expect(queryByTestId('tx-confirm-add-contact')).toBeNull();
});

it('the devnet build names devnet in the Network row, never "Solana mainnet" (S13)', () => {
  mockNetwork.current = 'devnet';
  try {
    const {getByText, queryByText} = render(
      withSafeArea(<TxConfirmScreen intent={intent} onBroadcast={jest.fn()} onCancel={jest.fn()} />),
    );
    expect(getByText('Solana devnet')).toBeTruthy();
    expect(queryByText(/mainnet/i)).toBeNull();
  } finally {
    mockNetwork.current = 'mainnet-beta';
  }
});

it('M1d (plan A7): the From row names the source account — "Account 4 · 3YqEpf…JXT94k"; main "Account 1 (main) · …"', () => {
  const from = {scheme: 'slip10:3', address: '3YqEpfo3c818GhvbQ1UmVY1nJxw16vtu4JB9peJXT94k', label: 'Account 4', isMain: false};
  const r = render(withSafeArea(<TxConfirmScreen intent={{...intent, from}} onBroadcast={jest.fn()} onCancel={jest.fn()} />));
  expect(r.getByTestId('tx-confirm-from')).toHaveTextContent('Account 4 · 3YqEpf…JXT94k');
  const m = render(withSafeArea(<TxConfirmScreen intent={intent} onBroadcast={jest.fn()} onCancel={jest.fn()} />));
  expect(m.getByTestId('tx-confirm-from')).toHaveTextContent('Account 1 (main) · So1111…111112');
});

it('M1d (plan A8): the high-value gate reads the SOURCE\'s balance (0.5 SOL of a 0.6 SOL source)', () => {
  const r = render(
    withSafeArea(
      <TxConfirmScreen intent={{...intent, amount: '0.5', sourceBalances: {solBalance: '600000000', tokenBalances: {}}}} onBroadcast={jest.fn()} onCancel={jest.fn()} />,
    ),
  );
  expect(r.getByTestId('tx-confirm-highvalue')).toBeTruthy();
});

it('M1d review M10: the recipient uses the same 6…6 short form as the From row', () => {
  const to = 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk';
  const r = render(withSafeArea(<TxConfirmScreen intent={{...intent, recipient: to}} onBroadcast={jest.fn()} onCancel={jest.fn()} />));
  expect(r.getAllByText(/HAgk14…3DKpqk/).length).toBeGreaterThanOrEqual(1); // the recipient row (the From row is another address)
  expect(r.queryByText(/HAgk14\.\.\./)).toBeNull();
});

describe('send-fee-truth — #20 and the Unlock modal show the carried fee (owner 2026-11-28)', () => {
  const NOC = 'B61SyRxF2b8JwSLZHgEUF6rtn6NUikkrK1EMEgP6nhXW';
  const token = {...intent, tokenMint: NOC, tokenSymbol: 'NOC', amount: '1', sourceBalances: {solBalance: '10000000', tokenBalances: {[NOC]: '900000000000'}}};
  const show = (i: TransferIntent) => render(withSafeArea(<TxConfirmScreen intent={i} onBroadcast={jest.fn()} onCancel={jest.fn()} />));
  const navigate = () => (jest.requireMock('@react-navigation/native') as {useNavigation: () => {navigate: jest.Mock}}).useNavigation().navigate;
  const value = (r: ReturnType<typeof render>, id: string): unknown => r.getByTestId(id).props.children;
  beforeEach(() => navigate().mockClear());

  it('the on-chain case: Fee 0.000007 SOL, Priority "Normal", no other fee rows', () => {
    const r = show(token);
    expect(value(r, 'tx-confirm-fee')).toBe('0.000007 SOL');
    expect(value(r, 'tx-confirm-priority')).toBe('Normal');
    expect(r.queryByTestId('tx-confirm-rent')).toBeNull();
    expect(r.queryByTestId('tx-confirm-markup')).toBeNull();
  });

  it('createAta from #19 → the 65 000 fee and the carried rent; a carried markup → its row', () => {
    const r = show({...token, createAta: true, markupLamports: '20000'});
    expect(value(r, 'tx-confirm-fee')).toBe('0.00000825 SOL');
    expect(value(r, 'tx-confirm-rent')).toBe('0.00148844 SOL');
    expect(value(r, 'tx-confirm-markup')).toBe('0.00002 SOL');
  });

  it('the Unlock modal gets the same network fee (Instant at a congested 5 000 000 → 0.000205 SOL)', async () => {
    const r = show({...token, priorityLevel: 'urgent' as const, priorityFeeMicroLamports: 5_000_000});
    expect(value(r, 'tx-confirm-priority')).toBe('Instant');
    fireEvent.press(r.getByTestId('tx-confirm-send'));
    await waitFor(() => expect(navigate()).toHaveBeenCalledWith('UnlockSend', expect.objectContaining({networkFee: '0.000205 SOL'})));
  });

  it('an unusable carried price → the fee reads "—", Send is disabled, the reason is shown', () => {
    const r = show({...token, priorityFeeMicroLamports: 99_000_000});
    expect(value(r, 'tx-confirm-fee')).toBe('—');
    expect(r.getByText(/E_SEND_FEE\)/)).toBeTruthy();
    expect(r.getByTestId('tx-confirm-send').props.accessibilityState?.disabled).toBe(true);
  });
});

describe('final fix batch — #20 Total in SOL (owner 2026-11-29), "Network fee" label, the Unlock sheet\'s rows (Q2)', () => {
  const NOC = 'B61SyRxF2b8JwSLZHgEUF6rtn6NUikkrK1EMEgP6nhXW';
  const token = {...intent, tokenMint: NOC, tokenSymbol: 'NOC', amount: '1', sourceBalances: {solBalance: '10000000', tokenBalances: {[NOC]: '900000000000'}}};
  const show = (i: TransferIntent) => render(withSafeArea(<TxConfirmScreen intent={i} onBroadcast={jest.fn()} onCancel={jest.fn()} />));
  const navigate = () => (jest.requireMock('@react-navigation/native') as {useNavigation: () => {navigate: jest.Mock}}).useNavigation().navigate;
  const value = (r: ReturnType<typeof render>, id: string): unknown => r.getByTestId(id).props.children;
  const unlockParams = async (r: ReturnType<typeof render>): Promise<Record<string, unknown>> => {
    fireEvent.press(r.getByTestId('tx-confirm-send'));
    await waitFor(() => expect(navigate()).toHaveBeenCalledWith('UnlockSend', expect.anything()));
    return navigate().mock.calls.find(c => c[0] === 'UnlockSend')![1] as Record<string, unknown>;
  };
  beforeEach(() => navigate().mockClear());

  it('(c) the network-fee row is labelled "Network fee", never "Fee"', () => {
    const r = show(intent);
    expect(r.getByText('Network fee')).toBeTruthy();
    expect(r.queryByText('Fee')).toBeNull();
  });

  it('SOL: Total = amount + network fee, exact (0.001 + 0.00000505)', () => {
    const r = show(intent);
    expect(value(r, 'tx-confirm-total')).toBe('0.00100505 SOL');
    expect(r.queryByTestId('tx-confirm-total-fees')).toBeNull();
  });

  it('SOL with a Noctura fee: Total = amount + network fee + Noctura fee (0.001 + 0.00000505 + 0.00002)', () => {
    const r = show({...intent, markupLamports: '20000'});
    expect(value(r, 'tx-confirm-total')).toBe('0.00102505 SOL');
  });

  it('SOL with createAta set: no rent is taken, none is added (the Total is what sendFeeFor charges)', () => {
    const r = show({...intent, createAta: true});
    expect(value(r, 'tx-confirm-total')).toBe('0.00100505 SOL');
  });

  it('token: Total is the token amount; the SOL it takes is its own row — network fee + rent + Noctura fee, never added to the tokens', () => {
    const r = show({...token, createAta: true, markupLamports: '20000'});
    expect(value(r, 'tx-confirm-total')).toBe('1 NOC');
    expect(r.getByText('Total fees (SOL)')).toBeTruthy();
    expect(value(r, 'tx-confirm-total-fees')).toBe('0.00151669 SOL'); // 8 250 + 1 488 440 + 20 000
  });

  it('token without account creation or Noctura fee: Total fees = the network fee alone', () => {
    const r = show(token);
    expect(value(r, 'tx-confirm-total-fees')).toBe('0.000007 SOL');
  });

  it('an unusable carried value: the Total reads "—"', () => {
    const r = show({...intent, priorityFeeMicroLamports: 99_000_000});
    expect(value(r, 'tx-confirm-total')).toBe('—');
  });

  it('Q2: the Unlock sheet gets the rent and the Noctura fee when they apply, from the same carried values', async () => {
    const r = show({...token, createAta: true, markupLamports: '20000'});
    const p = await unlockParams(r);
    expect(p).toMatchObject({networkFee: '0.00000825 SOL', recipientAccountRent: '0.00148844 SOL', nocturaFee: '0.00002 SOL'});
  });

  it('Q2: nothing to add → no rent / Noctura fee params (never a zero row)', async () => {
    const r = show(token);
    const p = await unlockParams(r);
    expect(p.networkFee).toBe('0.000007 SOL');
    expect(p.recipientAccountRent).toBeUndefined();
    expect(p.nocturaFee).toBeUndefined();
  });
});
