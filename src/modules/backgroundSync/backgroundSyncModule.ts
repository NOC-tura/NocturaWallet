import {getConnection} from '../solana/connection';
import {getBalance, getBalanceAtSlot, getTokenAccounts, getTokenAccountsAtSlot} from '../solana/queries';
import type {AtSlot} from '../solana/queries';
import {sumTokenBalancesByMint} from '../solana/tokenBalances';
import {useWalletStore} from '../../store/zustand/walletStore';
import {PublicKey} from '@solana/web3.js';
import {NOC_MINT} from '../../constants/programs';
import {TokenManager} from '../tokens/tokenModule';
import {fetchTokenMetadata, loadCachedMetadata, saveCachedMetadata} from '../tokens/tokenMetadata';
import {redactUrlSecrets} from '../../utils/redactSecrets';

const tokenManager = new TokenManager();

export interface SyncResult {
  success: boolean;
  /** true when exactly one of the two reads failed (success is false then) */
  partial: boolean;
  solBalance?: string;
  tokenCount?: number;
  timestamp: number;
  error?: string;
}

/**
 * Final review m1: ONE sync in flight. The dashboard, #12 Send, Swap and #16 Make private all call
 * forceSync; without this, a slow read that succeeded after a newer one wrote the OLDER figures under a
 * fresh lastSyncedAt (shown as current), and a slow failure marked a seconds-old figure stale. A caller
 * during a running sync for the same wallet gets that sync's promise; the slot is cleared when it settles.
 * A call for another wallet (wipe / import mid-read) starts its own read — the old one ends 'wallet changed'.
 */
type SyncEntry = {
  publicKey: string;
  /** the slot every read of this sync must have been answered at (or after); null = no floor */
  minSlot: number | null;
  promise: Promise<SyncResult>;
};
let inFlight: SyncEntry | null = null;

export function forceSync(): Promise<SyncResult> {
  const publicKey = useWalletStore.getState().publicKey;
  if (!publicKey) {
    return Promise.resolve({success: false, partial: false, timestamp: Date.now(), error: 'No wallet loaded'});
  }
  return startOrJoin(publicKey, null);
}

function startOrJoin(publicKey: string, minSlot: number | null): Promise<SyncResult> {
  if (inFlight && inFlight.publicKey === publicKey) {
    return inFlight.promise;
  }
  const entry: SyncEntry = {
    publicKey,
    minSlot,
    promise: runSync(publicKey, minSlot).finally(() => {
      if (inFlight === entry) inFlight = null;
    }),
  };
  inFlight = entry;
  return entry.promise;
}

/** how many running syncs forceFreshSync waits out before it joins whatever runs (a bound, not a loop) */
const FRESH_MAX_WAITS = 3;

/**
 * A sync whose figures reflect a change the caller knows has happened (a presale buy landed at `minSlot`).
 * - A plain forceSync during a running read would join it, and that read may have been answered before
 *   the change: its figure would be written under a fresh lastSyncedAt and shown as current. So a running
 *   read is waited out, unless it already carries a floor at or above `minSlot`.
 * - Starting after the change is not enough either (phone check 2026-12-06 review I1): a load-balanced
 *   node still behind the landed slot answers with the old balance. With `minSlot`, every read must be
 *   answered at that slot or later; a node behind it is asked once more, then the sync FAILS (the figure
 *   is drawn stale, never the old one as current).
 * - Without a slot (`null`) only the first guarantee holds: the running read is waited out once, then this
 *   joins or starts a read.
 * runSync never rejects, so the waits need no rejection handling.
 */
export async function forceFreshSync(minSlot: number | null = null): Promise<SyncResult> {
  const publicKey = useWalletStore.getState().publicKey;
  if (!publicKey) {
    return forceSync();
  }
  let waited = false;
  for (let i = 0; i < FRESH_MAX_WAITS; i++) {
    const running = inFlight;
    if (!running || running.publicKey !== publicKey) {
      break;
    }
    const vouches = minSlot !== null && running.minSlot !== null && running.minSlot >= minSlot;
    if (vouches || (minSlot === null && waited)) {
      return running.promise;
    }
    await running.promise;
    waited = true;
  }
  // re-review N1: the wallet may have changed during a wait (wipe / import) — never start a read for the old one
  if (useWalletStore.getState().publicKey !== publicKey) {
    return forceSync();
  }
  return startOrJoin(publicKey, minSlot);
}

/** the pause before a node found behind the landed slot is asked again */
export const BEHIND_RETRY_MS = 1000;

/** `read` answered at `minSlot` or later — asked twice at most; otherwise it fails like a failed read */
async function atOrAfter<T>(read: () => Promise<AtSlot<T>>, minSlot: number): Promise<T> {
  let r = await read();
  if (r.slot < minSlot) {
    await new Promise(res => setTimeout(res, BEHIND_RETRY_MS));
    r = await read();
    if (r.slot < minSlot) {
      throw new Error(`node behind slot ${minSlot} (answered at ${r.slot})`);
    }
  }
  return r.value;
}

async function runSync(publicKey: string, minSlot: number | null): Promise<SyncResult> {

  // Fix round 1 / 2: the wallet this sync belongs to. A wipe or import while the reads are in flight must
  // not let the old wallet's figures (or its failure) land on the new store.
  const walletChanged = (): boolean => useWalletStore.getState().publicKey !== publicKey;
  const changedResult = (): SyncResult => ({
    success: false,
    partial: false,
    timestamp: Date.now(),
    error: 'wallet changed',
  });
  // Fix round 1 / 1: set once the balances are written; a later throw must not label them stale.
  let wrote = false;

  try {
    const connection = getConnection();
    const pk = new PublicKey(publicKey);

    const [solBalance, tokenAccounts] = await Promise.allSettled(
      minSlot === null
        ? [getBalance(connection, pk), getTokenAccounts(connection, pk)]
        : [
            atOrAfter(() => getBalanceAtSlot(connection, pk), minSlot),
            atOrAfter(() => getTokenAccountsAtSlot(connection, pk), minSlot),
          ],
    );

    // post-M1d R1 / r2-5: a sync counts only when EVERY read succeeded. A partial or total failure writes
    // nothing — not the balances, not the token list — so every figure keeps the age of the last fully
    // successful sync, and a fresh half never sits under an old age. Both reasons are surfaced (rate limit /
    // wrong cluster / network down show differently on the two endpoints); identical ones are deduplicated.
    if (walletChanged()) {
      return changedResult();
    }
    if (solBalance.status === 'rejected' || tokenAccounts.status === 'rejected') {
      const reasonOf = (r: PromiseSettledResult<unknown>): string | null =>
        r.status === 'rejected' ? (r.reason instanceof Error ? r.reason.message : String(r.reason)) : null;
      const solReason = reasonOf(solBalance);
      const tokenReason = reasonOf(tokenAccounts);
      const partial = solReason === null || tokenReason === null;
      // Redacted here rather than at the display site: this string is returned into app state as well as
      // shown in an Alert, and the RPC endpoint carries the Helius API key in its query string.
      const reason = redactUrlSecrets(
        solReason !== null && tokenReason !== null
          ? solReason === tokenReason
            ? solReason
            : `sol: ${solReason}; tokens: ${tokenReason}`
          : solReason !== null
            ? `sol: ${solReason}`
            : `tokens: ${tokenReason}`,
      );
      if (__DEV__) {
        console.warn('[forceSync] a read failed:', reason);
      }
      useWalletStore.getState().markSyncFailed();
      return {success: false, partial, timestamp: Date.now(), error: reason};
    }

    const sol = solBalance.value.toString();
    // Sum per mint — an owner can hold one mint across several token accounts, which this wallet routinely does.
    const tokens = sumTokenBalancesByMint(tokenAccounts.value);
    // review r1-3: the token read succeeded, so "no NOC account" is a read of zero — never the store's old
    // figure (which would be shown as current under this sync's fresh lastSyncedAt)
    const nocBalance = tokens[NOC_MINT] ?? '0';

    useWalletStore.getState().updateBalances(sol, nocBalance, tokens);
    wrote = true;

    // Populate the dashboard's token-metadata list from the held accounts so
    // SPL tokens (USDC, etc.) actually render — updateBalances only stores the
    // mint→amount map, not the per-token metadata the list iterates over.
    // Load the Jupiter verified list so verified (non-core) held tokens pass
    // buildDisplayTokens' trust filter. Best-effort — it caches internally.
    try {
      await tokenManager.fetchVerifiedList();
    } catch {
      // verified list unavailable — only core tokens will show this sync
    }

    // Resolve name/symbol/logo for held non-core mints via Helius DAS, warm-
    // starting from the MMKV cache so a failed/slow fetch still shows logos.
    const heldMints = tokenAccounts.value
      .filter(t => t.amount !== '0' && t.mint !== NOC_MINT)
      .map(t => t.mint);
    let meta = loadCachedMetadata();
    try {
      const resolved = await fetchTokenMetadata(heldMints);
      meta = {...meta, ...resolved};
      saveCachedMetadata(meta);
    } catch {
      // DAS unavailable — keep the cached metadata
    }

    if (walletChanged()) {
      return changedResult();
    }
    useWalletStore
      .getState()
      .setTokens(tokenManager.buildDisplayTokens(tokenAccounts.value, meta));

    return {
      success: true,
      partial: false,
      solBalance: sol,
      tokenCount: tokenAccounts.value.length,
      timestamp: Date.now(),
    };
  } catch (e) {
    const msg = redactUrlSecrets(e instanceof Error ? e.message : String(e));
    if (__DEV__) {
      console.warn('[forceSync] threw:', msg);
    }
    if (!wrote && !walletChanged()) {
      useWalletStore.getState().markSyncFailed();
    }
    return {success: false, partial: false, timestamp: Date.now(), error: msg};
  }
}

export function registerBackgroundTask(): void {
  // Stub — real BGTaskScheduler (iOS) / WorkManager (Android) registration
  // requires native code. Foreground sync on app open is the primary mechanism.
}

export function lastSyncedAt(): number | null {
  return useWalletStore.getState().lastSyncedAt;
}
