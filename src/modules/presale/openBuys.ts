/**
 * Signed presale buys whose outcome is not yet known (presale-buy-resend, 2026-11-29).
 *
 * A buy enters when it is SIGNED (before its first broadcast) and leaves only when the chain has answered:
 *  - it landed → recorded with the coordinator, the captured referrer cleared;
 *  - its blockhash expired more than EXPIRY_MARGIN_BLOCKS ago AND a history look-up made after that height
 *    read did not find it → it can no longer land;
 *  - it landed and FAILED (nothing moved). The watching status screen sees the confirmed error and drops it at
 *    once (PresaleBuyStatusScreen). A settle cannot tell it from not-found (the look-up reports only a landed
 *    success), so there it stays open until expiry plus margin — the cautious choice.
 * While a wallet has an entry nothing new may be signed for it: not by the status screen, not by a new buy
 * flow, not after an app restart. Entries belong to a buyer (record.buyerAddress): another wallet's entries
 * never gate this one.
 *
 * recordLandedBuy is the ONE recorder. It remembers the signatures it sent (`recorded`, persisted), so a
 * signature is sent to the coordinator at most once from this device, whoever notices it first and however
 * often — the watching screen, the confirm screen's settle, the dashboard's settle.
 */
import {getConnection} from '../solana/connection';
import {findLandedSignature, type LandedLookup} from '../solana/landedSignature';
import {withTimeout} from '../solana/withTimeout';
import {recordPresalePurchase} from './presaleModule';
import {usePresaleOpenBuyStore, type OpenPresaleBuy} from '../../store/zustand/presaleOpenBuyStore';
import {useReferralCaptureStore} from '../../store/zustand/referralCaptureStore';
import type {PresalePurchaseRecord} from '../../../core/presale/record';

export type {OpenPresaleBuy};

/**
 * "Expired" is believed only this many blocks past lastValidBlockHeight (about 12 s): the height and the
 * look-up can be answered by different nodes, one behind the other.
 */
export const EXPIRY_MARGIN_BLOCKS = 30;
export const SETTLE_READ_TIMEOUT_MS = 8_000;
export const SETTLE_LOOKUP_TIMEOUT_MS = 15_000;
/** how many recorded signatures are remembered */
export const RECORDED_MEMORY = 200;

const state = () => usePresaleOpenBuyStore.getState();

/** The open buys of ONE wallet. */
export function listOpenBuys(buyer: string): OpenPresaleBuy[] {
  return state().buys.filter(b => b.record.buyerAddress === buyer);
}

export function addOpenBuy(buy: OpenPresaleBuy): void {
  const {buys} = state();
  if (buys.some(b => b.signature === buy.signature)) {
    return;
  }
  usePresaleOpenBuyStore.setState({buys: [...buys, buy]});
}

export function dropOpenBuys(signatures: readonly string[]): void {
  const {buys} = state();
  const kept = buys.filter(b => !signatures.includes(b.signature));
  if (kept.length !== buys.length) {
    usePresaleOpenBuyStore.setState({buys: kept});
  }
}

/**
 * The ONE place a landed buy is recorded. `fallback` is the record a status screen kept for a signature whose
 * entry was dropped as dead (a node that was behind). Synchronous: the entry is removed and the signature
 * remembered before anything is sent, so two callers cannot both send it. True when it was sent now.
 */
export function recordLandedBuy(signature: string, fallback?: PresalePurchaseRecord): boolean {
  const {buys, recorded} = state();
  const entry = buys.find(b => b.signature === signature);
  if (recorded.includes(signature)) {
    dropOpenBuys([signature]);
    return false;
  }
  const record = entry?.record ?? fallback;
  if (!record) {
    return false;
  }
  usePresaleOpenBuyStore.setState({
    buys: buys.filter(b => b.signature !== signature),
    recorded: [...recorded, signature].slice(-RECORDED_MEMORY),
  });
  if (record.buyerAddress) {
    // best-effort archive; never throws (core/presale/record.ts)
    // the real recordPresalePurchase is async and never throws synchronously (mocks must return a Promise)
    recordPresalePurchase(record).catch(() => undefined);
  }
  // A referred purchase consumes the captured referrer (the on-chain bonus is one-time).
  if (record.referrerAddress) {
    useReferralCaptureStore.getState().clearCapturedReferrer();
  }
  return true;
}

export interface SettledBuys {
  /** landed since the last look: now recorded and removed */
  landed: Array<OpenPresaleBuy & {slot: number | null}>;
  /** may still land, or could not be asked about — nothing new may be signed */
  open: OpenPresaleBuy[];
}

/**
 * Bumped by every wipe (resetOpenBuys). A settle reads it before its first await and again after every await:
 * a settle that began before a wipe writes nothing after it (final review M1).
 */
let wipeEpoch = 0;

/**
 * Ask the chain about every open buy of `buyer`. Bounded; never throws; no RPC call when none is open.
 * A wipe during its awaits ends it without a write — no record, no `recorded`, no drop, no POST — and it
 * returns all its buys as open: the caller, stale now, is refused (the safe direction).
 */
export async function settleOpenBuys(buyer: string): Promise<SettledBuys> {
  const epoch = wipeEpoch;
  const buys = listOpenBuys(buyer);
  const settled: SettledBuys = {landed: [], open: []};
  if (buys.length === 0) {
    return settled;
  }
  const wiped = (): SettledBuys | null => (epoch !== wipeEpoch ? {landed: [], open: buys} : null);
  const connection = getConnection();
  // the height FIRST: a buy that is past its expiry at this read cannot land after it, so the look-up below is final
  let height: number | null = null;
  try {
    height = await withTimeout(connection.getBlockHeight(), SETTLE_READ_TIMEOUT_MS, 'block height read');
  } catch {
    height = null;
  }
  for (const buy of buys) {
    const afterWipe = wiped();
    if (afterWipe) {
      return afterWipe;
    }
    let found: LandedLookup;
    try {
      found = await withTimeout(findLandedSignature(connection, [buy.signature]), SETTLE_LOOKUP_TIMEOUT_MS, 'presale look-up');
    } catch {
      found = {kind: 'unknown'};
    }
    const wipedDuringLookUp = wiped();
    if (wipedDuringLookUp) {
      return wipedDuringLookUp;
    }
    if (found.kind === 'landed') {
      // the entry's own record as fallback: a concurrent settle may have dropped it as dead during our await
      recordLandedBuy(buy.signature, buy.record); // sends it unless this device already did; removes the entry either way
      settled.landed.push({...buy, slot: found.slot});
    } else if (found.kind === 'none' && height !== null && height > buy.lastValidBlockHeight + EXPIRY_MARGIN_BLOCKS) {
      dropOpenBuys([buy.signature]);
    } else {
      settled.open.push(buy);
    }
  }
  return settled;
}

/**
 * Wallet wipe: forget everything, in memory and on disk. A settle still in flight writes nothing after this
 * (the wipe epoch). Deliberately NOT covered: a signer whose onSigned fires after the wipe still registers its
 * buy (addOpenBuy) — that buy may land and must gate — and it needs the seed to have been read before the wipe.
 */
export function resetOpenBuys(): void {
  wipeEpoch++;
  usePresaleOpenBuyStore.setState({buys: [], recorded: []});
}

// ── "A buy is in flight" — read by the navigator's Home tab ─────────────────
const inFlightOwners = new Set<object>();

/** A mounted status screen says whether its buy is being prepared, sent, pending or checked. */
export function setPresaleBuyInFlight(owner: object, inFlight: boolean): void {
  if (inFlight) {
    inFlightOwners.add(owner);
  } else {
    inFlightOwners.delete(owner);
  }
}

export function presaleBuyInFlight(): boolean {
  return inFlightOwners.size > 0;
}

// ── "A signer has started but its buy is not in the registry yet" — read by every gate ──────────
/**
 * The registry gates a new signature only once a buy is IN it (onSigned). Between a gate and that moment a
 * signer can run for a long time (the keychain, then the pre-sign reads) — and the screen that started it can
 * be unmounted meanwhile (session expiry resets to Unlock). This marker outlives the screen: it is released
 * only when the buy is registered or the signer settles (resolves, rejects or throws), NEVER at unmount.
 * Every gate that would allow a new signature refuses while it is pending, exactly as over an open buy: both the
 * confirm screen's and the status screen's pre-sign gate read it.
 * keychainManager.retrieveSeed() — the biometric prompt — has no timeout, so the marker stays pending for as long
 * as the prompt is open, plus at most about 48 s of reads (signAndBroadcast in presaleBuyModule.ts: four bounded pre-sign reads — referrer, priority fee, treasury, blockhash — of PRE_SIGN_READ_TIMEOUT_MS = 12 s each). That is deliberate: a timeout there would be wrong,
 * because the signer could still sign after it. It fails in the safe direction: if the call never returns, every
 * buy is refused until the app restarts.
 * Not per buyer: a signer that has not signed yet has no record — the cautious choice is to gate every wallet.
 * Not cleared by resetOpenBuys (a wipe): the signer still runs and still may sign; it releases itself.
 */
const unregisteredSigns = new Set<object>();

/** Call synchronously, right after the gate and before the signer starts. Returns the release (idempotent). */
export function beginUnregisteredSign(): () => void {
  const token = {};
  unregisteredSigns.add(token);
  return () => {
    unregisteredSigns.delete(token);
  };
}

export function unregisteredSignPending(): boolean {
  return unregisteredSigns.size > 0;
}

/** Tests only: a signer mock that never settles would otherwise gate every later test in the file. */
export function resetUnregisteredSignsForTests(): void {
  unregisteredSigns.clear();
}
