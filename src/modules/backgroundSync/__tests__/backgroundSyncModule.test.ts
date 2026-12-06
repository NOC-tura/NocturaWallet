import {forceFreshSync, forceSync, registerBackgroundTask, SyncResult} from '../backgroundSyncModule';
import {useWalletStore} from '../../../store/zustand/walletStore';

// Mock Solana connection and queries
jest.mock('../../solana/connection', () => ({
  getConnection: jest.fn(() => ({})),
}));

jest.mock('../../solana/queries', () => ({
  getBalance: jest.fn(),
  getTokenAccounts: jest.fn(),
  getBalanceAtSlot: jest.fn(),
  getTokenAccountsAtSlot: jest.fn(),
}));

// Mock TokenManager so fetchVerifiedList doesn't make real HTTP calls.
jest.mock('../../tokens/tokenModule', () => {
  return {
    TokenManager: jest.fn().mockImplementation(() => ({
      fetchVerifiedList: jest.fn().mockResolvedValue([]),
      buildDisplayTokens: jest.fn().mockReturnValue([]),
    })),
  };
});

// Mock tokenMetadata so DAS + MMKV are not touched in tests.
jest.mock('../../tokens/tokenMetadata', () => ({
  fetchTokenMetadata: jest.fn().mockResolvedValue({}),
  loadCachedMetadata: jest.fn().mockReturnValue({}),
  saveCachedMetadata: jest.fn(),
}));

import {getBalance, getBalanceAtSlot, getTokenAccounts, getTokenAccountsAtSlot} from '../../solana/queries';
import {NOC_MINT} from '../../../constants/programs';

const mockGetBalance = getBalance as jest.MockedFunction<typeof getBalance>;
const mockGetTokenAccounts = getTokenAccounts as jest.MockedFunction<typeof getTokenAccounts>;
const mockBalanceAt = getBalanceAtSlot as jest.MockedFunction<typeof getBalanceAtSlot>;
const mockTokensAt = getTokenAccountsAtSlot as jest.MockedFunction<typeof getTokenAccountsAtSlot>;

const TEST_PUBLIC_KEY = 'DRpbCBMxVnDK7maPM5tGv6MvB3v1sRMC86PZ8okm21hy';

describe('backgroundSyncModule', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // Reset wallet store
    useWalletStore.getState().reset();
  });

  describe('forceSync', () => {
    it('returns a SyncResult with success: false when no public key', async () => {
      const result = await forceSync();

      expect(result).toMatchObject<Partial<SyncResult>>({
        success: false,
        timestamp: expect.any(Number),
        error: 'No wallet loaded',
      });
    });

    it('returns a SyncResult with success: true and updates lastSyncedAt in walletStore', async () => {
      // Set up wallet with public key
      useWalletStore.getState().setPublicKey(TEST_PUBLIC_KEY);

      mockGetBalance.mockResolvedValue(BigInt(2_000_000_000)); // 2 SOL in lamports
      mockGetTokenAccounts.mockResolvedValue([
        {mint: 'TokenMint1111', owner: TEST_PUBLIC_KEY, amount: '1000', decimals: 6, address: 'TokenAddr1'},
        {mint: 'TokenMint2222', owner: TEST_PUBLIC_KEY, amount: '500', decimals: 9, address: 'TokenAddr2'},
      ]);

      const before = Date.now();
      const result = await forceSync();
      const after = Date.now();

      expect(result.success).toBe(true);
      expect(result.solBalance).toBe('2000000000');
      expect(result.tokenCount).toBe(2);
      expect(result.timestamp).toBeGreaterThanOrEqual(before);
      expect(result.timestamp).toBeLessThanOrEqual(after);

      // Verify lastSyncedAt was updated
      const lastSynced = useWalletStore.getState().lastSyncedAt;
      expect(lastSynced).not.toBeNull();
      expect(lastSynced).toBeGreaterThanOrEqual(before);
      expect(lastSynced).toBeLessThanOrEqual(after);
    });

    it('does not carry the RPC API key into the error it returns', async () => {
      // forceSync's `error` is returned into app state AND rendered verbatim in a
      // user-facing Alert on the Dashboard, so an upstream message that formats
      // the request URL would put the Helius key on screen. Asserted at the call
      // site, not only on the helper: a redaction nothing calls still passes its
      // own unit tests.
      useWalletStore.getState().setPublicKey(TEST_PUBLIC_KEY);
      const KEY = 'a852c8f4-e262-4a03-9a29-4e414edc87e5';
      const withUrl = new Error(
        `request to https://mainnet.helius-rpc.com/?api-key=${KEY} failed, reason: connect ETIMEDOUT`,
      );
      mockGetBalance.mockRejectedValue(withUrl);
      mockGetTokenAccounts.mockRejectedValue(withUrl);

      const result = await forceSync();

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
      expect(result.error).not.toContain(KEY);
      expect(result.error).toContain('<redacted>');
      // The diagnosis must survive the redaction, or the error stops being useful.
      expect(result.error).toContain('ETIMEDOUT');
    });

    // post-M1d R1 / r2-5: a partial sync is a failed sync that writes nothing (was: success with a half-old figure)
    const seedStore = () => {
      useWalletStore.getState().setPublicKey(TEST_PUBLIC_KEY);
      useWalletStore.setState({
        solBalance: '111',
        nocBalance: '222',
        tokenBalances: {OldMint: '333'},
        tokens: [{mint: 'OldMint', symbol: 'OLD', name: 'Old', decimals: 6, trust: 'verified'}],
        lastSyncedAt: 1000,
        lastSyncFailedAt: null,
      });
    };
    const unchanged = () => {
      const s = useWalletStore.getState();
      expect(s.solBalance).toBe('111');
      expect(s.nocBalance).toBe('222');
      expect(s.tokenBalances).toEqual({OldMint: '333'});
      expect(s.tokens.map(t => t.mint)).toEqual(['OldMint']); // r3 note 2: the early return comes before setTokens
      expect(s.lastSyncedAt).toBe(1000);
      expect(s.lastSyncFailedAt).toEqual(expect.any(Number));
    };

    it('R1 / r2-5: the SOL read failing alone writes nothing, keeps lastSyncedAt, sets lastSyncFailedAt', async () => {
      seedStore();
      mockGetBalance.mockRejectedValue(new Error('RPC error'));
      mockGetTokenAccounts.mockResolvedValue([
        {mint: 'TokenMint1111', owner: TEST_PUBLIC_KEY, amount: '1000', decimals: 6, address: 'TokenAddr1'},
      ]);
      const result = await forceSync();
      expect(result).toMatchObject({success: false, partial: true, error: 'sol: RPC error'});
      unchanged();
    });

    it('R1 / r2-5: the token read failing alone writes nothing — the fresh SOL figure is NOT shown under the old age', async () => {
      seedStore();
      mockGetBalance.mockResolvedValue(BigInt(2_000_000_000));
      mockGetTokenAccounts.mockRejectedValue(new Error('timeout'));
      const result = await forceSync();
      expect(result).toMatchObject({success: false, partial: true, error: 'tokens: timeout'});
      unchanged();
    });

    it('R1: both reads failing writes nothing; partial is false', async () => {
      seedStore();
      mockGetBalance.mockRejectedValue(new Error('429 Too Many Requests'));
      mockGetTokenAccounts.mockRejectedValue(new Error('429 Too Many Requests'));
      const result = await forceSync();
      expect(result).toMatchObject({success: false, partial: false, error: '429 Too Many Requests'});
      unchanged();
    });

    it('R1: a thrown sync (no connection) sets lastSyncFailedAt too', async () => {
      seedStore();
      const {getConnection} = require('../../solana/connection');
      (getConnection as jest.Mock).mockImplementationOnce(() => {
        throw new Error('Connection failed');
      });
      const result = await forceSync();
      expect(result).toMatchObject({success: false, partial: false});
      unchanged();
    });

    it('R1: a later full success writes everything and clears lastSyncFailedAt', async () => {
      seedStore();
      useWalletStore.getState().markSyncFailed();
      mockGetBalance.mockResolvedValue(BigInt(2_000_000_000));
      mockGetTokenAccounts.mockResolvedValue([]);
      const result = await forceSync();
      expect(result).toMatchObject({success: true, partial: false, solBalance: '2000000000'});
      const s = useWalletStore.getState();
      expect(s.solBalance).toBe('2000000000');
      expect(s.lastSyncedAt).toBeGreaterThan(1000);
      expect(s.lastSyncFailedAt).toBeNull();
    });

    // Rule: a successful token read that lists no NOC account is a read of zero, never the previous figure.
    it('a full success whose token read holds no NOC account → nocBalance "0", never the previous figure', async () => {
      seedStore(); // nocBalance '222'
      mockGetBalance.mockResolvedValue(BigInt(1));
      mockGetTokenAccounts.mockResolvedValue([
        {mint: 'TokenMint1111', owner: TEST_PUBLIC_KEY, amount: '1000', decimals: 6, address: 'TokenAddr1'},
      ]);
      const result = await forceSync();
      expect(result.success).toBe(true);
      expect(useWalletStore.getState().tokenBalances).toEqual({TokenMint1111: '1000'}); // positive control: this sync was written
      expect(useWalletStore.getState().nocBalance).toBe('0');
    });

    it('control: NOC held in two accounts → nocBalance is their sum', async () => {
      seedStore();
      mockGetBalance.mockResolvedValue(BigInt(1));
      mockGetTokenAccounts.mockResolvedValue([
        {mint: NOC_MINT, owner: TEST_PUBLIC_KEY, amount: '40', decimals: 9, address: 'Noc1'},
        {mint: NOC_MINT, owner: TEST_PUBLIC_KEY, amount: '2', decimals: 9, address: 'Noc2'},
      ]);
      await forceSync();
      expect(useWalletStore.getState().nocBalance).toBe('42');
    });

    it('a partial failure redacts the RPC key as a total one does', async () => {
      seedStore();
      const KEY = 'a852c8f4-e262-4a03-9a29-4e414edc87e5';
      mockGetBalance.mockRejectedValue(new Error(`request to https://mainnet.helius-rpc.com/?api-key=${KEY} failed`));
      mockGetTokenAccounts.mockResolvedValue([]);
      const result = await forceSync();
      expect(result.error).not.toContain(KEY);
      expect(result.error).toContain('<redacted>');
    });

    // Fix round 1 / 1: a throw after the write must not label the fresh figures stale
    it('a throw after the balances were written does not set lastSyncFailedAt', async () => {
      seedStore();
      mockGetBalance.mockResolvedValue(BigInt(5));
      mockGetTokenAccounts.mockResolvedValue([]);
      const {loadCachedMetadata} = require('../../tokens/tokenMetadata');
      (loadCachedMetadata as jest.Mock).mockImplementationOnce(() => {
        throw new Error('cache broke');
      });
      const result = await forceSync();
      expect(result.success).toBe(false);
      expect(useWalletStore.getState().solBalance).toBe('5'); // positive control: the write happened
      expect(useWalletStore.getState().lastSyncFailedAt).toBeNull();
    });

    // Fix round 1 / 2: a wallet reset/import while the reads are in flight
    it('a wallet change mid-read writes nothing to the new store (success path)', async () => {
      seedStore();
      mockGetBalance.mockImplementation(async () => {
        useWalletStore.getState().reset();
        useWalletStore.getState().setPublicKey('NewWallet1111');
        return BigInt(9);
      });
      mockGetTokenAccounts.mockResolvedValue([]);
      const result = await forceSync();
      expect(result).toMatchObject({success: false, partial: false, error: 'wallet changed'});
      const s = useWalletStore.getState();
      expect(s.publicKey).toBe('NewWallet1111');
      expect(s.solBalance).toBe('0');
      expect(s.lastSyncedAt).toBeNull();
      expect(s.lastSyncFailedAt).toBeNull();
    });

    it('a wallet change mid-read: the old wallet\'s failure is not marked on the new store', async () => {
      seedStore();
      mockGetBalance.mockImplementation(async () => {
        useWalletStore.getState().reset();
        useWalletStore.getState().setPublicKey('NewWallet1111');
        throw new Error('boom');
      });
      mockGetTokenAccounts.mockRejectedValue(new Error('boom'));
      const result = await forceSync();
      expect(result.error).toBe('wallet changed');
      expect(useWalletStore.getState().lastSyncFailedAt).toBeNull();
    });

    it('a wallet change, then a throw before any write: the new store is not marked failed', async () => {
      seedStore();
      const {getConnection} = require('../../solana/connection');
      (getConnection as jest.Mock).mockImplementationOnce(() => {
        useWalletStore.getState().reset();
        useWalletStore.getState().setPublicKey('NewWallet1111');
        throw new Error('Connection failed');
      });
      await forceSync();
      expect(useWalletStore.getState().lastSyncFailedAt).toBeNull();
    });

    it('a wallet change during the metadata fetch: the old wallet token list is not set on the new store', async () => {
      seedStore();
      mockGetBalance.mockResolvedValue(BigInt(5));
      mockGetTokenAccounts.mockResolvedValue([]);
      const {fetchTokenMetadata} = require('../../tokens/tokenMetadata');
      (fetchTokenMetadata as jest.Mock).mockImplementationOnce(async () => {
        useWalletStore.getState().reset();
        useWalletStore.getState().setPublicKey('NewWallet1111');
        return {};
      });
      const tm = require('../../tokens/tokenModule').TokenManager as jest.Mock;
      const built = [{mint: 'X', symbol: 'X', name: 'X', decimals: 1, trust: 'verified'}];
      (tm.mock.results as {value: {buildDisplayTokens: jest.Mock}}[]).forEach(r => r.value.buildDisplayTokens.mockReturnValue(built));
      const result = await forceSync();
      expect(result).toMatchObject({success: false, error: 'wallet changed'});
      expect(useWalletStore.getState().tokens).toEqual([]);
    });

    it('no wallet: nothing is marked failed (there is no figure to be stale)', async () => {
      const result = await forceSync();
      expect(result).toMatchObject({success: false, partial: false, error: 'No wallet loaded'});
      expect(useWalletStore.getState().lastSyncFailedAt).toBeNull();
    });

    it('handles complete failure gracefully', async () => {
      useWalletStore.getState().setPublicKey(TEST_PUBLIC_KEY);

      // Mock getConnection to throw
      const {getConnection} = require('../../solana/connection');
      (getConnection as jest.Mock).mockImplementationOnce(() => {
        throw new Error('Connection failed');
      });

      const result = await forceSync();

      expect(result.success).toBe(false);
      expect(result.timestamp).toBeGreaterThan(0);
      expect(result.solBalance).toBeUndefined();
      expect(result.error).toBe('Connection failed');
    });

    it('surfaces deduplicated RPC error when both fail with the same reason', async () => {
      useWalletStore.getState().setPublicKey(TEST_PUBLIC_KEY);

      mockGetBalance.mockRejectedValue(new Error('429 Too Many Requests'));
      mockGetTokenAccounts.mockRejectedValue(new Error('429 Too Many Requests'));

      const result = await forceSync();

      expect(result.success).toBe(false);
      expect(result.error).toBe('429 Too Many Requests');
    });

    it('concatenates BOTH RPC error reasons when they differ', async () => {
      useWalletStore.getState().setPublicKey(TEST_PUBLIC_KEY);

      mockGetBalance.mockRejectedValue(new Error('429 Too Many Requests'));
      mockGetTokenAccounts.mockRejectedValue(new Error('ECONNREFUSED'));

      const result = await forceSync();

      expect(result.success).toBe(false);
      expect(result.error).toBe('sol: 429 Too Many Requests; tokens: ECONNREFUSED');
    });
  });

  // phone check 2026-12-06: after a presale buy lands, the balance must come from a read that STARTED after it
  describe('forceFreshSync', () => {
    // a failing test here must not leave a queued once-answer for the next test (clearAllMocks keeps them)
    afterEach(() => {
      mockGetBalance.mockReset();
      mockGetTokenAccounts.mockReset();
    });
    const deferred = <T,>() => {
      let resolve!: (v: T) => void;
      let reject!: (e: unknown) => void;
      const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return {promise, resolve, reject};
    };

    it('a read in flight (answered before the change) is not joined: its figure is replaced by a new read', async () => {
      useWalletStore.getState().setPublicKey(TEST_PUBLIC_KEY);
      const before = deferred<bigint>();
      mockGetBalance.mockImplementationOnce(() => before.promise).mockResolvedValueOnce(BigInt(300));
      mockGetTokenAccounts.mockResolvedValue([]);
      const running = forceSync();
      const fresh = forceFreshSync();
      const joined = fresh === running;
      before.resolve(BigInt(700)); // the pre-buy figure arrives (resolved first: a failure leaves no read in flight)
      expect(joined).toBe(false);
      await expect(running).resolves.toMatchObject({solBalance: '700'});
      await expect(fresh).resolves.toMatchObject({success: true, solBalance: '300'});
      expect(mockGetBalance).toHaveBeenCalledTimes(2);
      expect(useWalletStore.getState().solBalance).toBe('300');
    });

    it('control: a plain forceSync at the same moment joins the read and keeps the pre-change figure', async () => {
      useWalletStore.getState().setPublicKey(TEST_PUBLIC_KEY);
      const before = deferred<bigint>();
      mockGetBalance.mockImplementationOnce(() => before.promise);
      mockGetTokenAccounts.mockResolvedValue([]);
      const running = forceSync();
      const joined = forceSync();
      before.resolve(BigInt(700));
      expect(joined).toBe(running);
      await expect(joined).resolves.toMatchObject({solBalance: '700'});
      expect(mockGetBalance).toHaveBeenCalledTimes(1);
    });

    it('nothing in flight → one read, like forceSync', async () => {
      useWalletStore.getState().setPublicKey(TEST_PUBLIC_KEY);
      mockGetBalance.mockResolvedValueOnce(BigInt(5));
      mockGetTokenAccounts.mockResolvedValue([]);
      await expect(forceFreshSync()).resolves.toMatchObject({success: true, solBalance: '5'});
      expect(mockGetBalance).toHaveBeenCalledTimes(1);
    });

    it('the read in flight fails → a new read still runs', async () => {
      useWalletStore.getState().setPublicKey(TEST_PUBLIC_KEY);
      const before = deferred<bigint>();
      mockGetBalance.mockImplementationOnce(() => before.promise).mockResolvedValueOnce(BigInt(9));
      mockGetTokenAccounts.mockResolvedValue([]);
      const running = forceSync();
      const fresh = forceFreshSync();
      before.reject(new Error('boom'));
      await expect(running).resolves.toMatchObject({success: false});
      await expect(fresh).resolves.toMatchObject({success: true, solBalance: '9'});
    });

    it('several fresh calls during one read share ONE new read', async () => {
      useWalletStore.getState().setPublicKey(TEST_PUBLIC_KEY);
      const before = deferred<bigint>();
      mockGetBalance.mockImplementationOnce(() => before.promise).mockResolvedValueOnce(BigInt(4));
      mockGetTokenAccounts.mockResolvedValue([]);
      const running = forceSync();
      const a = forceFreshSync();
      const b = forceFreshSync();
      before.resolve(BigInt(1));
      const [rr, ra, rb] = await Promise.all([running, a, b]);
      expect(rr.solBalance).toBe('1');
      expect(ra).toBe(rb);
      expect(ra.solBalance).toBe('4');
      expect(mockGetBalance).toHaveBeenCalledTimes(2);
    });

    it('no wallet → the same "No wallet loaded" result as forceSync, no read', async () => {
      await expect(forceFreshSync()).resolves.toMatchObject({success: false, error: 'No wallet loaded'});
      expect(mockGetBalance).not.toHaveBeenCalled();
    });
  });

  // 2026-12-06 review I1: a sync after a landed buy must be answered at (or after) the landed slot
  describe('forceFreshSync with the landed slot', () => {
    const deferred = <T,>() => {
      let resolve!: (v: T) => void;
      const promise = new Promise<T>(res => {
        resolve = res;
      });
      return {promise, resolve};
    };
    afterEach(() => {
      mockGetBalance.mockReset();
      mockGetTokenAccounts.mockReset();
      mockBalanceAt.mockReset();
      mockTokensAt.mockReset();
    });

    it('both reads at or after the slot → written as current', async () => {
      useWalletStore.getState().setPublicKey(TEST_PUBLIC_KEY);
      mockBalanceAt.mockResolvedValue({value: BigInt(300), slot: 100});
      mockTokensAt.mockResolvedValue({value: [], slot: 101});
      await expect(forceFreshSync(100)).resolves.toMatchObject({success: true, solBalance: '300'});
      expect(useWalletStore.getState().solBalance).toBe('300');
      expect(mockGetBalance).not.toHaveBeenCalled(); // the slot-less read is not used
    });

    it('a node behind the slot twice → nothing written, the sync FAILS (stale, never the old figure as current)', async () => {
      useWalletStore.getState().setPublicKey(TEST_PUBLIC_KEY);
      useWalletStore.getState().updateBalances('700', '0', {});
      const syncedBefore = useWalletStore.getState().lastSyncedAt;
      mockBalanceAt.mockResolvedValue({value: BigInt(700), slot: 99}); // the pre-buy answer
      mockTokensAt.mockResolvedValue({value: [], slot: 100});
      const r = await forceFreshSync(100);
      expect(r.success).toBe(false);
      expect(r.error).toContain('behind slot 100');
      expect(mockBalanceAt).toHaveBeenCalledTimes(2); // asked once more
      expect(useWalletStore.getState().lastSyncedAt).toBe(syncedBefore);
      expect(useWalletStore.getState().lastSyncFailedAt).not.toBeNull();
    });

    it('a node behind the slot, then caught up on the second ask → the new figure is written', async () => {
      useWalletStore.getState().setPublicKey(TEST_PUBLIC_KEY);
      mockBalanceAt
        .mockResolvedValueOnce({value: BigInt(700), slot: 99})
        .mockResolvedValueOnce({value: BigInt(300), slot: 100});
      mockTokensAt.mockResolvedValue({value: [], slot: 100});
      await expect(forceFreshSync(100)).resolves.toMatchObject({success: true, solBalance: '300'});
      expect(mockBalanceAt).toHaveBeenCalledTimes(2);
    });

    it('the token read behind the slot fails the sync too', async () => {
      useWalletStore.getState().setPublicKey(TEST_PUBLIC_KEY);
      mockBalanceAt.mockResolvedValue({value: BigInt(300), slot: 100});
      mockTokensAt.mockResolvedValue({value: [], slot: 50});
      await expect(forceFreshSync(100)).resolves.toMatchObject({success: false});
      expect(mockTokensAt).toHaveBeenCalledTimes(2);
    });

    it('a running sync with no floor is waited out, then a read with the floor runs', async () => {
      useWalletStore.getState().setPublicKey(TEST_PUBLIC_KEY);
      const before = deferred<bigint>();
      mockGetBalance.mockImplementationOnce(() => before.promise);
      mockGetTokenAccounts.mockResolvedValue([]);
      mockBalanceAt.mockResolvedValue({value: BigInt(300), slot: 100});
      mockTokensAt.mockResolvedValue({value: [], slot: 100});
      const running = forceSync();
      const fresh = forceFreshSync(100);
      before.resolve(BigInt(700));
      await expect(running).resolves.toMatchObject({solBalance: '700'});
      await expect(fresh).resolves.toMatchObject({success: true, solBalance: '300'});
      expect(useWalletStore.getState().solBalance).toBe('300');
    });

    it('a running sync whose floor is at or above the slot vouches for it → joined, no second read', async () => {
      useWalletStore.getState().setPublicKey(TEST_PUBLIC_KEY);
      const bal = deferred<{value: bigint; slot: number}>();
      mockBalanceAt.mockImplementationOnce(() => bal.promise);
      mockTokensAt.mockResolvedValue({value: [], slot: 120});
      const first = forceFreshSync(120);
      await Promise.resolve(); // let it register
      const second = forceFreshSync(100);
      bal.resolve({value: BigInt(300), slot: 120});
      const [a, b] = await Promise.all([first, second]);
      expect(b).toBe(a);
      expect(mockBalanceAt).toHaveBeenCalledTimes(1);
    });

    it('re-review N1: the wallet changes during the wait → no read for the OLD wallet; the new wallet\'s sync is not displaced', async () => {
      useWalletStore.getState().setPublicKey(TEST_PUBLIC_KEY);
      const before = deferred<bigint>();
      const newBal = deferred<bigint>();
      mockGetBalance.mockImplementationOnce(() => before.promise).mockImplementationOnce(() => newBal.promise);
      mockGetTokenAccounts.mockResolvedValue([]);
      mockBalanceAt.mockResolvedValue({value: BigInt(300), slot: 100});
      mockTokensAt.mockResolvedValue({value: [], slot: 100});
      const old = forceSync();
      const fresh = forceFreshSync(100);
      useWalletStore.getState().reset();
      useWalletStore.getState().setPublicKey('NewWallet1111');
      const newSync = forceSync(); // the new wallet's own read
      before.resolve(BigInt(700));
      await old;
      await Promise.resolve();
      expect(forceSync()).toBe(newSync); // still the slot holder
      newBal.resolve(BigInt(5));
      await expect(fresh).resolves.toMatchObject({solBalance: '5'}); // it joined the new wallet's read
      expect(mockBalanceAt).not.toHaveBeenCalled(); // never read for the old wallet
      expect(useWalletStore.getState().solBalance).toBe('5');
    });

    it('a running sync with a LOWER floor does not vouch → waited out, then read again with the higher floor', async () => {
      useWalletStore.getState().setPublicKey(TEST_PUBLIC_KEY);
      const bal = deferred<{value: bigint; slot: number}>();
      mockBalanceAt.mockImplementationOnce(() => bal.promise).mockResolvedValue({value: BigInt(100), slot: 130});
      mockTokensAt.mockResolvedValue({value: [], slot: 130});
      const first = forceFreshSync(100);
      await Promise.resolve();
      const second = forceFreshSync(130);
      bal.resolve({value: BigInt(300), slot: 110});
      await expect(first).resolves.toMatchObject({solBalance: '300'});
      await expect(second).resolves.toMatchObject({success: true, solBalance: '100'});
      expect(mockBalanceAt).toHaveBeenCalledTimes(2);
    });
  });

  // final review m1: one sync in flight — a caller during a running sync shares it
  describe('forceSync single-flight', () => {
    const deferred = <T,>() => {
      let resolve!: (v: T) => void;
      const promise = new Promise<T>(r => {
        resolve = r;
      });
      return {promise, resolve};
    };

    it('two concurrent calls → one RPC read, both get the same result; a call after it settles reads again', async () => {
      useWalletStore.getState().setPublicKey(TEST_PUBLIC_KEY);
      const bal = deferred<bigint>();
      mockGetBalance.mockImplementationOnce(() => bal.promise);
      mockGetTokenAccounts.mockResolvedValue([]);

      const a = forceSync();
      const b = forceSync();
      expect(b).toBe(a);
      bal.resolve(BigInt(7));
      const [ra, rb] = await Promise.all([a, b]);
      expect(ra).toBe(rb);
      expect(ra.success).toBe(true);
      expect(ra.solBalance).toBe('7');
      expect(mockGetBalance).toHaveBeenCalledTimes(1);
      expect(mockGetTokenAccounts).toHaveBeenCalledTimes(1);

      mockGetBalance.mockResolvedValueOnce(BigInt(8));
      const c = forceSync();
      expect(c).not.toBe(a);
      const rc = await c;
      expect(rc.solBalance).toBe('8');
      expect(mockGetBalance).toHaveBeenCalledTimes(2);
    });

    it('a failed sync clears the in-flight slot too (the next call reads again)', async () => {
      useWalletStore.getState().setPublicKey(TEST_PUBLIC_KEY);
      mockGetBalance.mockRejectedValueOnce(new Error('boom'));
      mockGetTokenAccounts.mockResolvedValue([]);
      const r1 = await forceSync();
      expect(r1.success).toBe(false);
      mockGetBalance.mockResolvedValueOnce(BigInt(3));
      const r2 = await forceSync();
      expect(r2.success).toBe(true);
      expect(mockGetBalance).toHaveBeenCalledTimes(2);
    });

    it('a call for ANOTHER wallet while the old one is in flight is not handed the old wallet\'s sync', async () => {
      useWalletStore.getState().setPublicKey(TEST_PUBLIC_KEY);
      const bal = deferred<bigint>();
      mockGetBalance.mockImplementationOnce(() => bal.promise);
      mockGetTokenAccounts.mockResolvedValue([]);
      const old = forceSync();
      useWalletStore.getState().reset();
      useWalletStore.getState().setPublicKey('NewWallet1111');
      mockGetBalance.mockResolvedValueOnce(BigInt(4));
      const fresh = forceSync();
      expect(fresh).not.toBe(old);
      bal.resolve(BigInt(9));
      await expect(old).resolves.toMatchObject({error: 'wallet changed'});
      await expect(fresh).resolves.toMatchObject({success: true, solBalance: '4'});
    });

    it("an old wallet's sync settling does not clear the new wallet's in-flight slot", async () => {
      useWalletStore.getState().setPublicKey(TEST_PUBLIC_KEY);
      const oldBal = deferred<bigint>();
      const newBal = deferred<bigint>();
      mockGetBalance.mockImplementationOnce(() => oldBal.promise);
      mockGetTokenAccounts.mockResolvedValue([]);
      const old = forceSync();
      useWalletStore.getState().reset();
      useWalletStore.getState().setPublicKey('NewWallet1111');
      mockGetBalance.mockImplementationOnce(() => newBal.promise);
      const fresh = forceSync();
      oldBal.resolve(BigInt(9));
      await old; // its finally runs here; the slot belongs to the new wallet's sync
      expect(forceSync()).toBe(fresh);
      newBal.resolve(BigInt(5));
      await expect(fresh).resolves.toMatchObject({success: true, solBalance: '5'});
      expect(mockGetBalance).toHaveBeenCalledTimes(2);
    });
  });

  describe('registerBackgroundTask', () => {
    it('does not throw', () => {
      expect(() => registerBackgroundTask()).not.toThrow();
    });
  });
});
