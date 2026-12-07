import React, {useEffect, useRef, useState} from 'react';
import {
  View,
  Pressable,
  ActivityIndicator,
  Linking,
  ScrollView,
  BackHandler,
  Alert,
} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import Clipboard from '@react-native-clipboard/clipboard';
import {Check, X, AlertTriangle, Copy} from 'lucide-react-native';
import {useQueryClient} from '@tanstack/react-query';
import {Text, Button} from '../../components/ui';
import {cn} from '../../utils/cn';
import {getExplorerUrl} from '../../utils/explorerUrl';
import {formatAddress} from '../../utils/formatAddress';
import {ERROR_CODES} from '../../constants/errors';
import {useWalletStore} from '../../store/zustand/walletStore';
import {usePresaleStore} from '../../store/zustand/presaleStore';
import {useResolvedPrices} from '../../hooks/useResolvedPrices';
import {highestSlot, refreshAfterLandedBuy} from '../../hooks/usePresaleSync';
import {forceFreshSync} from '../../modules/backgroundSync/backgroundSyncModule';
import {readLandedBuyReceipt, type LandedBuyReceipt} from '../../modules/presale/landedBuyReceipt';
import {PRESALE_STAGE_PRICES} from '../../constants/presale';
import {maybeSentOf, type LandedLookup} from '../../modules/solana/landedSignature';
import {withTimeout} from '../../modules/solana/withTimeout';
import {
  addOpenBuy,
  dropOpenBuys,
  recordLandedBuy,
  settleOpenBuys,
  setPresaleBuyInFlight,
  EXPIRY_MARGIN_BLOCKS,
  listOpenBuys,
  beginUnregisteredSign,
  unregisteredSignPending,
} from '../../modules/presale/openBuys';
import type {PresalePurchaseRecord} from '../../../core/presale/record';
import {
  TX_LOOKUP_UNAVAILABLE,
  TX_LOOKUP_UNAVAILABLE_TITLE,
  TX_MAYBE_SENT,
  TX_MAYBE_SENT_CTA,
  TX_MAYBE_SENT_CAPTION,
  TX_PREPARING_SUB,
  TX_PREPARING_CTA,
  TX_UNREACHABLE,
} from '../../copy/sendFee';
import {
  BUY_PREPARING,
  BUY_SENDING,
  BUY_SENDING_SUB,
  BUY_SENDING_CTA,
  BUY_RESENDING,
  BUY_RESENDING_SUB,
  BUY_STUCK_SUB,
  BUY_MAYBE_SENT_SUB,
  BUY_MAYBE_SENT_EXPIRED,
  BUY_EXPIRED,
  BUY_UNREACHABLE_SUB,
  buyPreSignFailed,
  BUY_LEFT_NOT_REBOUGHT,
  BUY_EARLIER_OPEN_TITLE,
  BUY_EARLIER_OPEN,
  BUY_EARLIER_ARRIVED_TITLE,
  BUY_EARLIER_ARRIVED,
  BUY_SOLSCAN_LINK,
  BUY_EARLIER_SOLSCAN_LINK,
  BUY_BACK_BLOCKED_TITLE,
  BUY_BACK_BLOCKED_BODY,
} from '../../copy/presaleBuy';
import {
  estimateNocForSol,
  estimateNocForUsd,
  type submitPresaleBuySol as SubmitPresaleBuySol,
  type submitPresaleBuyStablecoin as SubmitPresaleBuyStablecoin,
  type StablecoinToken,
} from '../../modules/presale/presaleBuyModule';

// ── In-file constants ─────────────────────────────────────────────────────────
const SOL_DECIMALS = 9;
/** no usable answer from the network for this long → the screen offers Done (never Retry) */
export const UNREACHABLE_DONE_MS = 120_000;
const POLL_MS = 500;
/** a screen the user left keeps watching, slowly */
const LEFT_POLL_MS = 5_000;
/** React Native's fetch has no timeout — every read here is bounded; a timeout is "no answer" */
const RPC_READ_TIMEOUT_MS = 8_000;
/** reading the landed buy's own transaction for its receipt: tries, and the pause between them */
const RECEIPT_TRIES = 6;
const RECEIPT_RETRY_MS = 2_000;
const LOOKUP_TIMEOUT_MS = 15_000;

// ── Lazy imports — wrapped in try/catch so Jest/stub envs don't crash ─────────
let submitPresaleBuySol: typeof SubmitPresaleBuySol | null = null;
let submitPresaleBuyStablecoin: typeof SubmitPresaleBuyStablecoin | null = null;
let loadTransparentScheme:
  | typeof import('../../modules/keyDerivation/derivationScheme').loadTransparentScheme
  | null = null;
let getConnection:
  | typeof import('../../modules/solana/connection').getConnection
  | null = null;
let findLandedSignature:
  | typeof import('../../modules/solana/landedSignature').findLandedSignature
  | null = null;

try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  submitPresaleBuySol = require('../../modules/presale/presaleBuyModule').submitPresaleBuySol;
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  submitPresaleBuyStablecoin = require('../../modules/presale/presaleBuyModule').submitPresaleBuyStablecoin;
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  loadTransparentScheme = require('../../modules/keyDerivation/derivationScheme').loadTransparentScheme;
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  getConnection = require('../../modules/solana/connection').getConnection;
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  findLandedSignature = require('../../modules/solana/landedSignature').findLandedSignature;
} catch {
  // Modules unavailable in test/stub environment — no-op
}

// ── Types ─────────────────────────────────────────────────────────────────────
type Stage = 'submitting' | 'sending' | 'broadcasting' | 'checking' | 'success' | 'failed' | 'stuck' | 'unreachable';

/** while these run, leaving would drop the watch — Back and the Home tab are refused */
const IN_FLIGHT: readonly Stage[] = ['submitting', 'sending', 'broadcasting', 'checking'];

/** the one transaction an authorisation produced */
interface SignedBuy {
  signature: string;
  lastValidBlockHeight: number;
  /** the signed bytes, when the signer reported them — re-sent while the blockhash is valid */
  rawTransaction: Uint8Array | null;
}
/** 'sending': signed, the signer is still broadcasting · 'accepted' · 'maybe': the broadcast failed after signing */
type Broadcast = 'sending' | 'accepted' | 'maybe';

/** the referrer a maybe-sent error carries (PresaleBuyMaybeSentError), read by shape: the module is mocked in tests */
function referrerOf(e: unknown): string | null {
  if (typeof e !== 'object' || e === null) return null;
  const r = (e as {effectiveReferrerAddress?: unknown}).effectiveReferrerAddress;
  return typeof r === 'string' && r.length > 0 ? r : null;
}

export interface PresaleBuyStatusScreenProps {
  paymentToken: 'SOL' | StablecoinToken;
  amountBaseUnits: string;
  /** leave while a buy may still land: the navigator keeps this screen mounted (it watches and records) */
  onDashboard: () => void;
  /** leave after a final result: the navigator removes Presale → Confirm → Status */
  onClose: () => void;
  onViewDetails?: (signature: string) => void;
  /**
   * Whether this screen is the one on top. Done can leave it mounted under a new dashboard, so its Back
   * handling must exist only while it is focused. Default true (a screen rendered on its own).
   */
  isFocused?: boolean;
}

// ── Private helpers ───────────────────────────────────────────────────────────
/** total: never throws (undefined, BigInt and circular values fall back to TX_SEND_FAILED) */
function mapErr(err: unknown): string {
  let errStr: string | undefined;
  try {
    errStr = JSON.stringify(err);
  } catch {
    errStr = undefined;
  }
  if (typeof errStr !== 'string') return ERROR_CODES.TX_SEND_FAILED.message;
  if (errStr.includes('InsufficientFunds')) {
    return ERROR_CODES.INSUFFICIENT_SOL.message;
  } else if (errStr.includes('AccountNotFound')) {
    return ERROR_CODES.INVALID_ADDRESS.message;
  }
  return ERROR_CODES.TX_SEND_FAILED.message;
}

/**
 * A read that got no answer: a bounded read that timed out (withTimeout's TimeoutError, by its name — every instance carries it), RN's
 * fetch ("Network request failed") or Node's ("fetch failed"). A bare "timeout" in another error's message (a
 * biometric prompt, say) is NOT a network failure.
 */
function isNetworkFailure(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === 'TimeoutError') return true;
  const m = err.message.toLowerCase();
  return m.includes('network request failed') || m.includes('fetch failed');
}

function safeBigInt(v: string): bigint {
  try {
    return v ? BigInt(v) : 0n;
  } catch {
    return 0n;
  }
}

function formatNoc(value: number): string {
  return value.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/** the chain's figure, shown without "≈": cut (never rounded up) to 2 decimals — never more than was recorded */
function formatNocExact(base: bigint): string {
  return formatNoc(Number(base / 10_000_000n) / 100);
}

function formatUsd(value: number): string {
  return value.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatSol(sol: number): string {
  return String(Number(sol.toFixed(SOL_DECIMALS)));
}

function formatStable(value: number): string {
  return String(Number(value.toFixed(6)));
}

// ── Component ─────────────────────────────────────────────────────────────────
export function PresaleBuyStatusScreen({
  paymentToken,
  amountBaseUnits,
  onDashboard,
  onClose,
  onViewDetails,
  isFocused = true,
}: PresaleBuyStatusScreenProps) {
  const [stage, setStage] = useState<Stage>('submitting');
  const [signature, setSignature] = useState<string | null>(null);
  const [slot, setSlot] = useState<number | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  /** the failed state offers no Retry (the screen was left, or an earlier purchase arrived) */
  const [notRetryable, setNotRetryable] = useState(false);
  /** the user left with Done / Back while the buy may still land (the screen stays mounted underneath) */
  const [left, setLeft] = useState(false);
  /** the failed state's title when it is not "Purchase failed" */
  const [failedTitle, setFailedTitle] = useState<string | null>(null);
  /**
   * The signature of an EARLIER purchase that stopped this run (it may still land, or it has just arrived).
   * Never put in `signature`: nothing was signed for THIS order, so the receipt must show no Tx hash for it.
   */
  const [earlierSignature, setEarlierSignature] = useState<string | null>(null);
  /** some attempt of this screen was signed — a later "submitting" is a Retry */
  const [issuedAny, setIssuedAny] = useState(false);
  /**
   * True while the signer runs (it can still be inside its broadcast tries after the poll has already shown a
   * confirmed error). Retry is disabled meanwhile — a new run must not race the one still signing/sending.
   */
  const [signerRunning, setSignerRunning] = useState(false);
  /**
   * THE guard (re-review R1): set synchronously when the signer starts, so a Retry tap handled before the next
   * commit — while the handler still sees `signerRunning === false` — is refused. `signerRunning` is only the
   * rendered side of it (disabled + "Sending…"); both are set and cleared together.
   */
  const submitInFlight = useRef(false);

  const publicKey = useWalletStore(s => s.publicKey);
  const queryClient = useQueryClient();

  // Stage / price for the success figure + the best-effort coordinator record.
  const currentStage = usePresaleStore(s => s.currentStage);
  const pricePerNoc = usePresaleStore(s => s.pricePerNoc);
  const displayStage = currentStage ?? 1;
  const stagePriceUsd =
    pricePerNoc != null && Number(pricePerNoc) > 0
      ? Number(pricePerNoc)
      : PRESALE_STAGE_PRICES[0];

  const {prices} = useResolvedPrices();
  const solUsd = prices.native?.usd ?? 0;

  const isSol = paymentToken === 'SOL';
  const units = safeBigInt(amountBaseUnits);
  const solAmount = Number(units) / 1e9;
  const stableAmount = Number(units) / 1e6;
  const paymentAmount = isSol ? solAmount : stableAmount;
  const usdValue = isSol ? solAmount * solUsd : stableAmount;
  const liveNocEstimate = isSol
    ? estimateNocForSol(solAmount, solUsd, stagePriceUsd)
    : estimateNocForUsd(stableAmount, stagePriceUsd);
  /**
   * Phone check 2026-12-06: the figure was re-priced on every price tick, so a finished purchase showed a
   * changing amount. The estimate is taken ONCE, at the first render that has a price, and kept for this
   * order; once it lands, the chain's own receipt replaces it.
   */
  const frozenEstimate = useRef<{noc: number; usd: number} | null>(null);
  if (frozenEstimate.current === null && (!isSol || solUsd > 0)) {
    frozenEstimate.current = {noc: liveNocEstimate, usd: usdValue};
  }
  const nocEstimate = frozenEstimate.current?.noc ?? liveNocEstimate;
  const usdEstimate = frozenEstimate.current?.usd ?? usdValue;
  /** what the landed buy recorded, read from its transaction — null until read (or when it cannot be) */
  const [receipt, setReceipt] = useState<LandedBuyReceipt | null>(null);

  // the receipt of THIS order's landed buy (never an earlier purchase's: that one hides the figure card)
  useEffect(() => {
    if (stage !== 'success' || signature === null || getConnection === null) return;
    const connect = getConnection;
    let cancelled = false;
    const read = async () => {
      for (let i = 0; i < RECEIPT_TRIES && !cancelled; i++) {
        if (i > 0) await new Promise(res => setTimeout(res, RECEIPT_RETRY_MS));
        if (cancelled) return;
        try {
          const got = await withTimeout(readLandedBuyReceipt(connect(), signature), RPC_READ_TIMEOUT_MS, 'buy receipt');
          if (cancelled) return;
          if (got !== null) {
            setReceipt(got);
            return;
          }
        } catch {
          // no answer — try again; after the last try the estimate stays, marked as one
        }
      }
    };
    read().catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [stage, signature]);

  /** every signature this screen signed, across Retries — asked about before anything is signed again */
  const issued = useRef<string[]>([]);
  /** what the coordinator gets for each of them — handed to the registry as the fallback when it had dropped the entry as dead */
  const records = useRef(new Map<string, PresalePurchaseRecord>());
  /**
   * Set by Done / Back in ANY state. Where a buy may still land the screen stays mounted and keeps watching
   * and recording, but from then on it never asks the keychain again.
   */
  const signingStopped = useRef(false);
  /** this screen's key in the "a buy is in flight" flag the navigator's Home tab reads */
  const watchOwner = useRef({}).current;
  /**
   * The lock between the registry gate and onSigned (task-4 review): a signer that has started but whose buy is
   * not in the registry yet. The stage cannot be that lock — on a Retry the signer starts in the same task as
   * the gate, before the passive effects of the "submitting" render run: the stage-driven flag is still false
   * and the Back listener and a queued Done tap are still the "failed" render's (close). Set synchronously with the signer; cleared when the buy is
   * watched (it is in the registry, or the signer has returned) or the signer ends. While it is set, the Home tab
   * (a second key in the same flag), Back and Done are all refused.
   */
  const signerUnregistered = useRef(false);
  /** some attempt of this screen reached onSigned (a signature existed) — a later pre-sign failure says "Nothing new" */
  const anyAttemptSigned = useRef(false);
  const signerOwner = useRef({}).current;
  const lockSigner = (locked: boolean) => {
    signerUnregistered.current = locked;
    setPresaleBuyInFlight(signerOwner, locked);
  };

  useEffect(() => {
    let cancelled = false;

    /** The ONE way to success — the poll and every adoption. Recorded once per signature (the registry). */
    const succeed = (sig: string, landedSlot: number | null) => {
      // The registry decides (re-review R1): it sends the record unless this device already sent this signature
      // — e.g. the confirm screen's or the dashboard's settle got there first. The kept record is only the
      // fallback for an entry that was dropped as expired by a node that was behind.
      recordLandedBuy(sig, records.current.get(sig));
      records.current.delete(sig);
      refreshAfterLandedBuy(queryClient, landedSlot);
      setSignature(sig);
      setSlot(landedSlot);
      setStage('success');
    };

    const fail = (message: string, o: {title?: string; retry?: boolean} = {}) => {
      setFailedTitle(o.title ?? null);
      setNotRetryable(o.retry === false);
      setErrorMessage(message);
      setStage('failed');
    };

    const run = async () => {
      setStage('submitting');
      setErrorMessage(null);
      setNotRetryable(false);
      setFailedTitle(null);
      setEarlierSignature(null);

      // Guard: in stub/test env all required modules may be null — exit gracefully
      if (
        !submitPresaleBuySol ||
        !submitPresaleBuyStablecoin ||
        !loadTransparentScheme ||
        !getConnection ||
        !findLandedSignature
      ) {
        return;
      }

      const scheme = loadTransparentScheme();
      const lookUp = async (): Promise<LandedLookup> => {
        try {
          return await withTimeout(findLandedSignature!(getConnection!(), issued.current), LOOKUP_TIMEOUT_MS, 'presale look-up');
        } catch {
          return {kind: 'unknown'};
        }
      };

      // ── Before anything is signed ──────────────────────────────────────────
      if (!publicKey) {
        fail('Wallet not loaded');
        return;
      }
      // 1. This screen's own earlier attempts (a Retry). A buy can be reported expired while it is on chain.
      if (issued.current.length > 0) {
        const own = await lookUp();
        if (cancelled) return;
        if (own.kind === 'landed') {
          succeed(own.signature, own.slot);
          return;
        }
        if (own.kind === 'unknown') {
          fail(TX_LOOKUP_UNAVAILABLE, {title: TX_LOOKUP_UNAVAILABLE_TITLE});
          return;
        }
        // 'none' drops nothing here (re-review R7): whether an entry is dead is the registry's rule, below
      }
      // 2. Every open buy of this wallet — this screen's, another status screen's, an earlier run of the app.
      const earlier = await settleOpenBuys(publicKey);
      if (cancelled) return;
      // Defence only — unreachable today: every path that offers Retry has already removed this screen's own
      // signatures from the registry (landed → recorded, confirmed error / past-margin 'none' → dropped), and
      // step 1 adopts an own landed buy first. Kept so a future path that leaves an own entry open still adopts
      // it as THIS order's success instead of calling it "an earlier purchase".
      const mine = earlier.landed.find(b => issued.current.includes(b.signature));
      if (mine) {
        succeed(mine.signature, mine.slot);
        return;
      }
      if (earlier.landed.length > 0) {
        refreshAfterLandedBuy(queryClient, highestSlot(earlier.landed));
        setEarlierSignature(earlier.landed[0].signature);
        fail(BUY_EARLIER_ARRIVED, {title: BUY_EARLIER_ARRIVED_TITLE, retry: false});
        return;
      }
      // settled.open is a snapshot from before its awaits: a buy signed meanwhile (another screen) is only in
      // the registry — read it again now, with nothing awaited between here and the signer
      const stillOpen = [
        ...earlier.open,
        ...listOpenBuys(publicKey).filter(b => !earlier.open.some(o => o.signature === b.signature)),
      ];
      if (stillOpen.length > 0) {
        setEarlierSignature(stillOpen[0].signature);
        fail(BUY_EARLIER_OPEN, {title: BUY_EARLIER_OPEN_TITLE});
        return;
      }
      // …and a signer that has started (on any screen, mounted or not) whose buy is not in the registry yet:
      // it may still sign — refused exactly as over an open buy (it has no signature to link to yet)
      if (unregisteredSignPending()) {
        fail(BUY_EARLIER_OPEN, {title: BUY_EARLIER_OPEN_TITLE});
        return;
      }
      // 3. The user left this screen with Done: it never signs again.
      if (signingStopped.current) {
        fail(BUY_LEFT_NOT_REBOUGHT, {retry: false});
        return;
      }

      // ── Sign ONE transaction ───────────────────────────────────────────────
      // No await between the `cancelled` checks above and the signer call below.
      // Only an attempt that reaches the signer starts with a clean card: nothing from an earlier attempt (its Tx
      // hash, slot, Solscan link) may sit beside this one's result. A run refused at a gate above ("Could not check
      // yet", "closed before it finished") keeps the earlier attempt's hash and link — the user's outside check.
      setSignature(null);
      setSlot(null);
      // review M2: this attempt is priced now — a Retry minutes later must not keep the first attempt's estimate
      frozenEstimate.current = null;
      // an object field, not a `let`: it is assigned only inside callbacks, and TypeScript would keep a `let`
      // narrowed to 'sending' in this function's body (TS2367 on every later comparison)
      const broadcast: {state: Broadcast} = {state: 'sending'};
      /** set the moment the signer reports a signed buy (onSigned) — from then on a signature exists */
      const reached: {signed: boolean} = {signed: false};
      const sign = () =>
        new Promise<SignedBuy>((resolve, reject) => {
          let registered = false;
          /** the module-level marker (openBuys) — released when the buy is registered or the signer settles */
          let releaseUnregistered: () => void = () => undefined;
          type Signed = {signature: string; lastValidBlockHeight: number; effectiveReferrerAddress: string | null; rawTransaction?: Uint8Array};
          const recordOf = (s: Signed): PresalePurchaseRecord => ({
            txHash: s.signature,
            buyerAddress: publicKey, // non-null: checked before signing; it also keys the registry entry
            paymentToken,
            paymentAmount,
            nocAmount: nocEstimate,
            usdValue,
            stage: displayStage,
            referrerAddress: s.effectiveReferrerAddress ?? undefined,
          });
          /** this screen watches `s` from now on (with or without its registry entry) */
          const watch = (s: Signed, record: PresalePurchaseRecord) => {
            records.current.set(s.signature, record);
            issued.current.push(s.signature);
            anyAttemptSigned.current = true; // a signer that never called onSigned still produced a signature
            registered = true;
            lockSigner(false); // watched from here: the stage (in flight) and the registry take over
            setIssuedAny(true);
            resolve({signature: s.signature, lastValidBlockHeight: s.lastValidBlockHeight, rawTransaction: s.rawTransaction ?? null});
          };
          /** from onSigned: a throw here stops the signer before its first broadcast (nothing reached the network) */
          const register = (s: Signed) => {
            if (registered) return;
            const record = recordOf(s);
            // the registry first: if it cannot be written, the signer is stopped before its first broadcast
            addOpenBuy({signature: s.signature, lastValidBlockHeight: s.lastValidBlockHeight, record});
            releaseUnregistered(); // in the registry: the registry gates from here
            watch(s, record);
          };
          /**
           * After the signer returned or threw past signing: the buy may already be on the network, so a registry
           * that cannot be written must not leave it unwatched (the screen would hang on "Preparing"). The screen
           * still watches and records it from the record it kept.
           */
          const registerAfterBroadcast = (s: Signed) => {
            if (registered) return;
            try {
              register(s);
            } catch {
              watch(s, recordOf(s));
            }
          };
          // the marker, the lock and the guard in the same synchronous block as the gate above (no await between)
          releaseUnregistered = beginUnregisteredSign();
          submitInFlight.current = true;
          lockSigner(true);
          setSignerRunning(true);
          const opts = {
            onSigned: (s: Signed) => {
              reached.signed = true;
              anyAttemptSigned.current = true;
              register(s);
            },
          };
          let signing: ReturnType<typeof SubmitPresaleBuySol>;
          try {
            signing = isSol
              ? submitPresaleBuySol!(units, scheme, opts)
              : submitPresaleBuyStablecoin!(paymentToken, units, scheme, opts);
          } catch (e) {
            // a signer that throws synchronously goes through the same chain: rejected, released (review M1)
            signing = Promise.reject(e);
          }
          signing
            .then(
              accepted => {
                registerAfterBroadcast(accepted); // a signer that did not call onSigned
                broadcast.state = 'accepted';
              },
              (e: unknown) => {
                const maybe = maybeSentOf(e);
                if (maybe !== null) {
                  registerAfterBroadcast({...maybe, effectiveReferrerAddress: referrerOf(e)});
                  broadcast.state = 'maybe';
                } else if (registered) {
                  // cannot happen with the real signer (after onSigned every error is maybe-sent) — be safe
                  broadcast.state = 'maybe';
                } else {
                  reject(e); // before signing: nothing can have reached the network
                }
              },
            )
            .finally(() => {
              releaseUnregistered(); // NEVER at unmount: only registered (above) or settled (here)
              submitInFlight.current = false;
              lockSigner(false);
              setSignerRunning(false);
            });
        });

      let signed: SignedBuy;
      try {
        signed = await sign();
      } catch (e) {
        if (cancelled) return;
        // Only a plain rejection reaches here (a maybe-sent one is watched above). Before onSigned nothing was
        // signed; after it (onSigned threw: the registry could not be written) a signature exists, unsent.
        // On a Retry after a signed attempt, "no funds were sent" is not this screen's to say: "Nothing new was signed."
        if (!reached.signed) {
          const lead = isNetworkFailure(e)
            ? 'network'
            : mapErr(e) === ERROR_CODES.INSUFFICIENT_SOL.message
              ? 'insufficientSol'
              : 'prepare';
          fail(buyPreSignFailed(lead, anyAttemptSigned.current));
          return;
        }
        fail(e instanceof Error ? e.message : 'Transaction failed');
        return;
      }
      if (cancelled) return;

      // ── Watch it — from the moment it is signed, whatever the signer is still doing ──────────────
      const sig = signed.signature;
      const lastValidBlockHeight = signed.lastValidBlockHeight;
      setSignature(sig);
      const startMs = Date.now();
      let stuckSet = false;
      let i = 0;
      let lastAnswerMs = Date.now();
      let unreachableSet = false;
      const watching = (): Stage =>
        broadcast.state === 'maybe' ? 'checking' : stuckSet ? 'stuck' : broadcast.state === 'sending' ? 'sending' : 'broadcasting';
      setStage(watching());

      while (!cancelled) {
        const leftNow = signingStopped.current;
        await new Promise(r => setTimeout(r, leftNow ? LEFT_POLL_MS : POLL_MS));
        if (cancelled) return;
        i++;

        try {
          const r = await withTimeout(getConnection!().getSignatureStatus(sig), RPC_READ_TIMEOUT_MS, 'signature status');
          if (cancelled) return;
          // Final only at confirmed / finalized (re-review R6): a result seen at `processed` can sit on a
          // fork that is abandoned — neither a success nor a failure yet.
          const st = r?.value?.confirmationStatus;
          if (st === 'confirmed' || st === 'finalized') {
            // A landed-but-failed tx has BOTH confirmationStatus AND err — check
            // err FIRST so an on-chain failure is never reported as success.
            if (r?.value?.err) {
              dropOpenBuys([sig]); // it landed and failed: it moved nothing but the fee, and cannot land again
              // review M4: the fee did leave the account — read the SOL balance again, from that slot on
              forceFreshSync(r.value.slot ?? null).catch(() => undefined);
              // a left screen never signs again (final review M7): no Retry that could only refuse
              fail(mapErr(r.value.err), {retry: !signingStopped.current});
              return;
            }
            succeed(sig, r?.value?.slot ?? null);
            return;
          }
        } catch {
          // no answer (an error or a timeout) — continue
        }

        // every ~5 s: is it still valid?
        if (leftNow || i % 10 === 0) {
          try {
            const h = await withTimeout(getConnection!().getBlockHeight(), RPC_READ_TIMEOUT_MS, 'block height');
            if (cancelled) return;
            if (h <= lastValidBlockHeight + EXPIRY_MARGIN_BLOCKS) {
              lastAnswerMs = Date.now();
              unreachableSet = false;
              // D12: the SAME signed bytes again while they can still land — this can never buy twice
              if (h <= lastValidBlockHeight && broadcast.state !== 'sending' && signed.rawTransaction !== null) {
                withTimeout(
                  getConnection!().sendRawTransaction(signed.rawTransaction, {skipPreflight: false, maxRetries: 2}),
                  RPC_READ_TIMEOUT_MS,
                  'presale re-broadcast',
                ).catch(() => undefined);
              }
            } else {
              // D10: past the margin it can no longer land. One look through history, made AFTER that height.
              const landed = await lookUp();
              if (cancelled) return;
              if (landed.kind === 'landed') {
                succeed(landed.signature, landed.slot);
                return;
              }
              if (landed.kind === 'none') {
                dropOpenBuys(issued.current);
                if (signingStopped.current) {
                  fail(BUY_LEFT_NOT_REBOUGHT, {retry: false});
                } else {
                  // only here may a Retry — the user's choice — sign a new transaction
                  fail(broadcast.state === 'maybe' ? BUY_MAYBE_SENT_EXPIRED : BUY_EXPIRED);
                }
                return;
              }
              // could not ask — never "can no longer arrive"; keep watching, ask again at the next check
            }
          } catch {
            // no answer — skip this check
          }
        }

        if (!unreachableSet && Date.now() - lastAnswerMs >= UNREACHABLE_DONE_MS) {
          unreachableSet = true;
        }
        // a maybe-sent buy keeps its own copy ("checking") until it lands or expires
        if (!stuckSet && broadcast.state !== 'maybe' && Date.now() - startMs >= 90_000) {
          stuckSet = true;
        }
        setStage(unreachableSet ? 'unreachable' : watching());
      }
    };

    run().catch(() => {
      // Handled inside run() — no unhandled rejection
    });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [amountBaseUnits, retryCount]);

  // ── May this screen be left? ───────────────────────────────────────────────
  const inFlight = IN_FLIGHT.includes(stage);
  /** the loop is still WATCHING a buy that may land (re-review R2: not a `failed` state — its run has ended) */
  const mayLand = inFlight || stage === 'stuck' || stage === 'unreachable';
  // Ruling O4: the navigator's Home tab is refused only while a buy is in flight on a screen the user is
  // still on (modules/presale/openBuys.ts). Slow, unreachable, final, or left with Done: the tab pops.
  useEffect(() => {
    setPresaleBuyInFlight(watchOwner, inFlight && !left);
  }, [watchOwner, inFlight, left]);
  useEffect(
    () => () => {
      setPresaleBuyInFlight(watchOwner, false);
      setPresaleBuyInFlight(signerOwner, false);
    },
    [watchOwner, signerOwner],
  );

  /** leave, keep watching (D7): the screen stays mounted and never signs again */
  const leave = () => {
    signingStopped.current = true;
    setLeft(true);
    onDashboard();
  };
  /** leave for good — a final result, or a failed run that watches nothing: the navigator removes this screen */
  const close = () => {
    signingStopped.current = true;
    onClose();
  };
  /** Done and Back. Refused while a started signer's buy is not watched yet (a tap the old render still takes). */
  const done = () => {
    if (signerUnregistered.current) {
      Alert.alert(BUY_BACK_BLOCKED_TITLE, BUY_BACK_BLOCKED_BODY);
      return;
    }
    if (mayLand) {
      leave();
    } else {
      close();
    }
  };
  const openSolscan = () => {
    if (signature) {
      Linking.openURL(getExplorerUrl(signature)).catch(() => {});
    }
  };
  /**
   * Not a failure (ruling 2026-12-04): the run stopped without a verdict on any purchase — "Could not check
   * yet", "An earlier purchase is still being checked", "An earlier purchase has arrived". Warning ring.
   */
  const notice = stage === 'failed' && failedTitle !== null;
  /** …and of those, the two that are about ANOTHER purchase: this order's figures and hash are not shown */
  const earlierNotice = stage === 'failed' && earlierSignature !== null;
  /** the chain's own figures replace the estimate only on THIS order's success */
  const shownReceipt = stage === 'success' ? receipt : null;

  // Ruling 2026-12-04: `left` is about a screen the user is NOT on. When this screen is focused again (Back on
  // the dashboard that Done pushed), it is the screen on top once more: Back and the Home tab must agree, so
  // both are refused while its buy is in flight. It still never signs again (signingStopped stays set).
  useEffect(() => {
    if (isFocused) {
      setLeft(false);
    }
  }, [isFocused]);

  // Hardware / predictive Back. While the buy is prepared, sent or checked, leaving would drop the watch —
  // refused. In every other state Back is Done (D7): while the loop still watches a buy that may land the
  // screen is kept and stops signing; otherwise it is closed. The confirm screen below is never returned to. The iOS swipe
  // is off for this route (Navigator: gestureEnabled false); the screen draws no header back.
  useEffect(() => {
    if (!isFocused) {
      return;
    }
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (inFlight) {
        Alert.alert(BUY_BACK_BLOCKED_TITLE, BUY_BACK_BLOCKED_BODY);
      } else {
        done();
      }
      return true;
    });
    return () => sub.remove();
  }, [isFocused, inFlight, mayLand, onDashboard, onClose]); // eslint-disable-line react-hooks/exhaustive-deps -- done() only wraps onDashboard / onClose, reads mayLand, and reads the signerUnregistered ref (a ref needs no dep)

  // ── Derived display values ─────────────────────────────────────────────────
  const truncatedSig =
    signature && signature.length > 16
      ? `${signature.slice(0, 8)}...${signature.slice(-8)}`
      : (signature ?? '');

  // ── Per-stage copy ─────────────────────────────────────────────────────────
  const COPY: Record<Stage, {label: string; sub: string; warn?: boolean}> = {
    // "Nothing has been sent yet" only while nothing was ever signed
    submitting:   issuedAny ? {label: BUY_RESENDING, sub: BUY_RESENDING_SUB} : {label: BUY_PREPARING, sub: TX_PREPARING_SUB},
    sending:      {label: BUY_SENDING, sub: BUY_SENDING_SUB},
    broadcasting: {label: 'Order pending', sub: 'Submitted to Solana mainnet · waiting for first confirmation'},
    checking:     {label: TX_MAYBE_SENT, sub: BUY_MAYBE_SENT_SUB, warn: true},
    unreachable:  {label: TX_UNREACHABLE, sub: BUY_UNREACHABLE_SUB, warn: true},
    success:      {label: 'Purchase complete', sub: 'Confirmed on Solana mainnet'},
    // never "Purchase failed" while a buy may still land: those states carry their own title
    failed:       {label: failedTitle ?? 'Purchase failed', sub: errorMessage ?? 'The transaction did not go through.'},
    stuck:        {label: 'Taking longer than usual', sub: BUY_STUCK_SUB, warn: true},
  };
  const copy = COPY[stage];

  // ── Copy helper ────────────────────────────────────────────────────────────
  const handleCopySig = () => {
    if (!signature) return;
    try {
      Clipboard.setString(signature);
      setTimeout(() => Clipboard.setString(''), 30_000);
    } catch {
      // clipboard unavailable — no-op
    }
  };

  // ── Single return ──────────────────────────────────────────────────────────
  return (
    <SafeAreaView className="flex-1 bg-bg-base">
      {/* Top bar */}
      <View className="flex-row items-center px-4 py-3">
        <View className="flex-1" />
        {stage === 'success' ? (
          <View className="px-2 py-0.5 rounded-pill bg-[rgba(63,214,139,0.16)]">
            <Text variant="overline" className="text-success">
              CONFIRMED
            </Text>
          </View>
        ) : stage === 'stuck' ? (
          <View className="px-2 py-0.5 rounded-pill bg-[rgba(242,181,59,0.16)]">
            <Text variant="overline" className="text-warning">
              SLOW
            </Text>
          </View>
        ) : null}
      </View>

      <ScrollView contentContainerClassName="flex-grow items-center px-5 pb-8">
        {/* Hero */}
        <View className="items-center justify-center py-8 gap-5 w-full">
          <StatusRing stage={stage} notice={notice} />
          <Text variant="h1" className="text-center">
            {copy.label}
          </Text>
          <Text
            variant="body-sm"
            className={cn('text-center', copy.warn ? 'text-warning' : 'text-fg-secondary')}
            style={{maxWidth: 300}}>
            {copy.sub}
          </Text>
        </View>

        {/* NOC figure card — the bought NOC (success) or the order amount (pending) */}
        {earlierNotice ? null : (
          <View testID="presale-status-figure" className="w-full bg-bg-surface-1 rounded-2xl p-5 items-center gap-3 mt-2">
            <Text variant="overline" className="text-fg-tertiary">
              {stage === 'success' ? 'You received' : 'You buy'}
            </Text>
            <View className="flex-row items-baseline gap-2">
              <Text testID="presale-status-noc" className="text-fg-primary font-geist-semibold" style={{fontSize: 28}}>
                {shownReceipt ? formatNocExact(shownReceipt.nocBase) : `≈ ${formatNoc(nocEstimate)}`}
              </Text>
              <Text variant="body" className="text-fg-secondary">
                NOC
              </Text>
            </View>
            <Text variant="caption" className="text-fg-tertiary">
              {stage === 'success' ? 'Paid' : 'You pay'}{' '}
              {isSol
                ? `${formatSol(solAmount)} SOL${
                    shownReceipt?.usdCents != null
                      ? ` · $${formatUsd(Number(shownReceipt.usdCents) / 100)}`
                      : solUsd > 0
                        ? ` · ~$${formatUsd(usdEstimate)}`
                        : ''
                  }`
                : `${formatStable(stableAmount)} ${paymentToken}`}
            </Text>
          </View>
        )}

        {/* Receipt grid */}
        <View className="w-full bg-bg-surface-1 rounded-lg px-5 mt-3">
          <MetaRow label="Stage" value={`Stage ${displayStage} · $${formatUsd(stagePriceUsd)}/NOC`} isFirst />
          {publicKey ? <MetaRow label="Buyer" value={formatAddress(publicKey)} mono /> : null}
          {signature && !earlierNotice ? (
            <>
              <MetaRow label="Tx hash" value={truncatedSig} mono onCopy={handleCopySig} />
              <MetaRow label="Slot" value={slot != null ? String(slot) : '—'} mono />
            </>
          ) : null}
        </View>

        <View className="flex-1" />
      </ScrollView>

      {/* Sticky footer */}
      <View className="px-6 pb-2 pt-2 gap-2">
        {inFlight ? (
          <>
            {/* no Retry and no Done while a signed buy could still land — the footer only waits */}
            <Button
              label={stage === 'submitting' ? TX_PREPARING_CTA : stage === 'sending' ? BUY_SENDING_CTA : stage === 'checking' ? TX_MAYBE_SENT_CTA : 'Order pending…'}
              variant="primary"
              disabled
              testID="presale-status-wait"
              onPress={() => {}}
            />
            <Text variant="caption" className="text-fg-tertiary text-center">
              {stage === 'checking' ? TX_MAYBE_SENT_CAPTION : "Don't close the app · this usually takes 8–12 s"}
            </Text>
          </>
        ) : stage === 'success' ? (
          <View className="flex-row gap-2">
            <View className="flex-1">
              <Button
                label="View details"
                variant="secondary"
                testID="presale-status-details"
                onPress={() => {
                  if (onViewDetails && signature) {
                    onViewDetails(signature);
                  } else {
                    openSolscan();
                  }
                }}
              />
            </View>
            <View className="flex-1">
              <Button label="Done" variant="primary" testID="presale-status-done" onPress={done} />
            </View>
          </View>
        ) : (
          /* failed · unreachable · stuck — the same shape: the one outside check, Retry where it is safe, Done */
          <>
            {earlierNotice && earlierSignature ? (
              /* the earlier purchase's own link — labelled as such, never shown as this order's Tx hash */
              <Pressable
                testID="presale-status-earlier-solscan"
                onPress={() => {
                  Linking.openURL(getExplorerUrl(earlierSignature)).catch(() => {});
                }}>
                <Text className="text-accent-transparent text-center">{BUY_EARLIER_SOLSCAN_LINK}</Text>
              </Pressable>
            ) : signature ? (
              <Pressable onPress={openSolscan} testID="presale-status-solscan">
                <Text className="text-accent-transparent text-center">{BUY_SOLSCAN_LINK}</Text>
              </Pressable>
            ) : null}
            {stage === 'failed' && !notRetryable ? (
              <Button
                label={signerRunning ? BUY_SENDING_CTA : 'Retry'}
                variant="primary"
                testID="presale-status-retry"
                // no Retry may start while the signer still runs: disabled for the user, and guarded in the handler
                disabled={signerRunning}
                onPress={() => {
                  if (submitInFlight.current) return;
                  setRetryCount(c => c + 1);
                }}
              />
            ) : null}
            <Button
              label="Done"
              variant={stage === 'failed' && !notRetryable ? 'secondary' : 'primary'}
              testID="presale-status-done"
              onPress={done}
            />
          </>
        )}
      </View>
    </SafeAreaView>
  );
}

// ── StatusRing sub-component ──────────────────────────────────────────────────
function StatusRing({stage, notice}: {stage: Stage; notice: boolean}) {
  if (stage === 'success') return (
    <View className="w-32 h-32 rounded-full items-center justify-center border-2 border-success bg-[rgba(63,214,139,0.12)]">
      <Check size={56} color="#3FD68B" strokeWidth={2} />
    </View>
  );
  if (stage === 'failed' && !notice) return (
    <View testID="presale-status-ring-failed" className="w-32 h-32 rounded-full items-center justify-center border-2 border-danger bg-[rgba(248,113,113,0.10)]">
      <X size={56} color="#F87171" strokeWidth={2} />
    </View>
  );
  if (stage === 'stuck' || stage === 'unreachable' || (stage === 'failed' && notice)) return (
    <View testID="presale-status-ring-warning" className="w-32 h-32 rounded-full items-center justify-center bg-[rgba(242,181,59,0.08)]" style={{borderWidth: 1.5, borderColor: '#F2B53B', borderStyle: 'dashed'}}>
      <AlertTriangle size={52} color="#F2B53B" strokeWidth={1.75} />
    </View>
  );
  return (
    <View className="w-32 h-32 rounded-full items-center justify-center border border-[rgba(176,132,252,0.35)]">
      <ActivityIndicator size="large" color="#B084FC" />
    </View>
  );
}

// ── MetaRow sub-component ─────────────────────────────────────────────────────
function MetaRow({label, value, mono, onCopy, isFirst}: {label: string; value: string; mono?: boolean; onCopy?: () => void; isFirst?: boolean}) {
  return (
    <View className={cn('flex-row items-center gap-3 py-3', !isFirst && 'border-t border-bg-surface-3')}>
      <Text variant="overline" className="text-fg-tertiary w-[76px]">
        {label}
      </Text>
      <Text
        variant="body-sm"
        className={cn('flex-1 text-fg-primary', mono && 'font-geist-mono text-fg-secondary')}
        numberOfLines={1}>
        {value}
      </Text>
      {onCopy ? (
        <Pressable
          onPress={onCopy}
          className="w-8 h-8 rounded-sm items-center justify-center bg-bg-surface-2"
          accessibilityLabel={`Copy ${label}`}>
          <Copy size={14} color="#A8ACB5" strokeWidth={1.75} />
        </Pressable>
      ) : null}
    </View>
  );
}
