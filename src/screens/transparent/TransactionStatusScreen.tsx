import React, {useEffect, useRef, useState} from 'react';
import {
  Alert,
  BackHandler,
  View,
  Pressable,
  ActivityIndicator,
  Linking,
  ScrollView,
} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import Clipboard from '@react-native-clipboard/clipboard';
import {Check, X, AlertTriangle, Copy} from 'lucide-react-native';
import {Text, Button} from '../../components/ui';
import {cn} from '../../utils/cn';
import {getExplorerUrl} from '../../utils/explorerUrl';
import {CHAIN} from '../../constants/chain';
import {formatAddress} from '../../utils/formatAddress';
import {ERROR_CODES} from '../../constants/errors';
import {parseTokenAmount} from '../../utils/parseTokenAmount';
import type {TransferIntent} from '../../types/transfer';
import {CancelledError, maybeSentOf} from '../../modules/solana/landedSignature';
import {sendSchemeError} from '../../copy/accounts';
import {queryClient} from '../../app/queryClient';
import {recordConfirmedSendLinks} from '../../modules/accounts/linkQueue';
import {parseA0Scheme} from '../../modules/shielded/a0/accountRegistry';
import {getTransferMarkupLamports} from '../../modules/solana/transactionBuilder';
import {SendFeeChangedError, sendFeeFor, type SendFee} from '../../modules/solana/sendFee';
import {
  FEE_ROW_MARKUP,
  FEE_ROW_RENT,
  TX_MAYBE_SENT,
  TX_MAYBE_SENT_CAPTION,
  TX_MAYBE_SENT_CTA,
  TX_MAYBE_SENT_EXPIRED,
  TX_MAYBE_SENT_SUB,
  TX_BACK_BLOCKED_BODY,
  TX_BACK_BLOCKED_TITLE,
  TX_LOOKUP_UNAVAILABLE,
  TX_LOOKUP_UNAVAILABLE_TITLE,
  TX_LEFT_NOT_RESENT,
  TX_RESENDING,
  TX_RESENDING_SUB,
  TX_UNREACHABLE,
  TX_UNREACHABLE_SUB,
  TX_PREPARING,
  TX_PREPARING_CTA,
  TX_PREPARING_SUB,
  solAmount,
} from '../../copy/sendFee';

// ── In-file constants ─────────────────────────────────────────────────────────
const SOL_DECIMALS = 9;
const MAX_ATTEMPTS = 3;
/**
 * Fix round 2 Rm1: how long #21 waits for ANY usable answer (a block height, and at expiry a look-up that
 * could be answered) before it offers Done. A blockhash lives 150 blocks — about 60–90 s — and #21 checks
 * expiry every ~5 s, so a network that answers settles every attempt well inside 120 s; 120 s with no usable
 * answer means the network cannot be asked, not that it is slow. Done then leaves the transaction watched by
 * nobody, never re-sent.
 */
export const UNREACHABLE_DONE_MS = 120_000;

/**
 * Review m1: refusals made before anything is signed that a Retry would only repeat (the same scheme,
 * the same key, the same carried fee) — #21 offers Done, not Retry, for these.
 */
const NOT_RETRYABLE_CODES: readonly string[] = ['E_SEND_SCHEME', 'E_SEND_SIGNER_MISMATCH', 'E_SEND_FEE', 'E_SEND_FEE_CHANGED'];

/** R1: internal — a resubmit's look-up could not be answered; the poll keeps watching (never shown, never retried by the user). */
class LookupPending extends Error {}

/** M1d (re-review n1): keyed on the error's `code`, never on its message text. */
function isNotRetryable(e: unknown): boolean {
  if (typeof e !== 'object' || e === null || !('code' in e)) {
    return false;
  }
  const code = (e as {code: unknown}).code;
  return typeof code === 'string' && NOT_RETRYABLE_CODES.includes(code);
}

// ── Lazy imports — wrapped in try/catch so Jest/stub envs don't crash ─────────
let submitTransparentTransfer:
  | typeof import('../../modules/solana/sendTransaction').submitTransparentTransfer
  | null = null;
let getConnection:
  | typeof import('../../modules/solana/connection').getConnection
  | null = null;
let findLandedSignature:
  | typeof import('../../modules/solana/landedSignature').findLandedSignature
  | null = null;

try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  submitTransparentTransfer = require('../../modules/solana/sendTransaction').submitTransparentTransfer;
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  getConnection = require('../../modules/solana/connection').getConnection;
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  findLandedSignature = require('../../modules/solana/landedSignature').findLandedSignature;
} catch {
  // Modules unavailable in test/stub environment — no-op
}

/**
 * Result of a submit attempt: an earlier tx already landed, or a transaction was signed and broadcast.
 * `maybeSent` (Q5): the broadcast threw after signing — the network may or may not have it; #21 watches it
 * like any broadcast, but says so, and offers Retry only once its blockhash has expired without it landing.
 */
type SubmitOutcome =
  | {kind: 'alreadyLanded'; signature: string; slot: number | null}
  /** R1: the look-up could not be answered — nothing was signed; keep watching and ask again */
  | {kind: 'lookupUnknown'}
  /** N1: the user left with Done — nothing may be signed any more */
  | {kind: 'stopped'}
  | {kind: 'broadcast'; signature: string; lastValidBlockHeight: number; maybeSent: boolean};

// ── Types ─────────────────────────────────────────────────────────────────────
type Stage = 'submitting' | 'broadcasting' | 'checking' | 'success' | 'failed' | 'stuck' | 'unreachable';

/** Item 3: while these run, Back would drop the watch and let #20 sign a second transaction */
const IN_FLIGHT: readonly Stage[] = ['submitting', 'broadcasting', 'checking'];

export interface TransactionStatusScreenProps {
  intent: TransferIntent;
  onDashboard: () => void;
  onViewDetails?: (signature: string) => void;
  /**
   * Whether #21 is the screen on top. Done pushes the tabs above the Send modal and leaves #21 mounted, so
   * its Back handling must exist only while it is focused — otherwise it swallowed Back everywhere above it
   * (presale-buy-resend review I1). Default true.
   */
  isFocused?: boolean;
}

// ── Private helpers ───────────────────────────────────────────────────────────
function mapErr(err: unknown): string {
  const errStr = JSON.stringify(err);
  if (errStr.includes('InsufficientFunds')) {
    return ERROR_CODES.INSUFFICIENT_SOL.message;
  } else if (errStr.includes('AccountNotFound')) {
    return ERROR_CODES.INVALID_ADDRESS.message;
  }
  return ERROR_CODES.TX_SEND_FAILED.message;
}

// ── Component ─────────────────────────────────────────────────────────────────
export function TransactionStatusScreen({
  intent,
  onDashboard,
  onViewDetails,
  isFocused = true,
}: TransactionStatusScreenProps) {
  const [stage, setStage] = useState<Stage>('submitting');
  const [signature, setSignature] = useState<string | null>(null);
  const [slot, setSlot] = useState<number | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [notRetryable, setNotRetryable] = useState(false);
  /** R1: a Retry's look-up could not be answered — an earlier attempt may still land */
  const [lookupUnknown, setLookupUnknown] = useState(false);
  /** Rm2: some attempt of this screen was issued — a later "submitting" is a re-send, not a first send */
  const [issuedAny, setIssuedAny] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  /**
   * Final batch (a): how many attempts of this screen landed AND failed. Each one was charged its network fee,
   * so "Fee paid" is the sum over them (plus the confirmed one, when there is one).
   */
  const [landedFailedCount, setLandedFailedCount] = useState(0);
  const landedFailed = landedFailedCount > 0;

  // Keep a ref to the latest signature for use inside the async poll closure
  const signatureRef = useRef<string | null>(null);
  signatureRef.current = signature;

  /**
   * Every signature this screen has broadcast, across all attempts and retries.
   * Checked before any re-broadcast so a transaction that already landed is
   * adopted instead of sent a second time. Survives re-renders and the effect
   * re-running on retry.
   */
  const issuedSignatures = useRef<string[]>([]);
  /** True while a submit is in flight — blocks a second Retry from racing it. */
  const submitInFlight = useRef(false);
  /**
   * Fix round 3 N1: set by Done / Back-as-Done in ANY state. Done pushes the dashboard and leaves this screen
   * mounted with its loop running; from then on it may keep watching and adopting, but it never asks the
   * keychain or broadcasts again — the user was told to check History before sending again.
   */
  const signingStopped = useRef(false);
  const leave = () => {
    signingStopped.current = true;
    onDashboard();
  };

  // M1d review M1: once the send is confirmed, the SOURCE account's public data is stale — drop it so the
  // dashboard (mounted under this modal) re-reads at once instead of showing the pre-send figure for up to
  // 60 s. The main account's figures keep their existing sync path.
  useEffect(() => {
    if (stage === 'success') {
      queryClient.invalidateQueries({queryKey: ['accountSnapshot', intent.from.address]}).catch(() => undefined);
      queryClient.invalidateQueries({queryKey: ['txHistory', intent.from.address]}).catch(() => undefined);
      // final review 11: the recipient's history too — when it is one of this wallet's accounts its #26 must not
      // run 60 s behind (for any other address no such entry exists, and nothing happens)
      queryClient.invalidateQueries({queryKey: ['txHistory', intent.recipient]}).catch(() => undefined);
    }
  }, [stage, intent.from.address, intent.recipient]);

  // post-M1d spec §4 (P3): a CONFIRMED Send between two accounts of this seed links them on chain — tag
  // every fresh-exit account taking part. Only here: 'success' is a confirmed/finalized status with no err
  // (or an adopted landed signature). Never on cancel, failure, a landed-but-failed tx (R14) or 'stuck';
  // a late confirmation tags only while this screen is mounted (R15). The write never fails the Send.
  const linksAccounts = intent.linksAccounts;
  useEffect(() => {
    if (stage !== 'success' || linksAccounts.length === 0) {
      return;
    }
    try {
      recordConfirmedSendLinks(linksAccounts);
    } catch {
      // the queue never throws; a mocked or broken one must not turn a successful Send into an error
    }
  }, [stage, linksAccounts]);

  useEffect(() => {
    let cancelled = false;

    const run = async () => {
      setStage('submitting');
      setErrorMessage(null);
      setNotRetryable(false);
      setLookupUnknown(false);

      // Guard: in stub/test env all required modules may be null — exit gracefully
      if (
        !submitTransparentTransfer ||
        !getConnection ||
        !findLandedSignature
      ) {
        return;
      }

      // M1d (spec §3.3, plan A16): the source's scheme, parsed strictly — never the wallet default
      const scheme = parseA0Scheme(intent.from.scheme);
      if (scheme === null) {
        setNotRetryable(true);
        setErrorMessage(sendSchemeError(intent.from.scheme));
        setStage('failed');
        return;
      }

      // review I1 (ruling): a Retry first asks whether an earlier attempt of this screen already landed (the
      // status can read "expired" while the transaction is on chain). An adopted attempt is a success; the
      // fee pre-flight below must never call a transfer that landed "No funds were sent".
      if (issuedSignatures.current.length > 0) {
        try {
          const landed = await findLandedSignature(getConnection(), issuedSignatures.current);
          if (cancelled) return;
          if (landed.kind === 'landed') {
            setSignature(landed.signature);
            setSlot(landed.slot);
            setStage('success');
            return;
          }
          // R1: the network could not say whether an earlier attempt landed — sign nothing
          if (landed.kind === 'unknown') {
            setLookupUnknown(true);
            setErrorMessage(TX_LOOKUP_UNAVAILABLE);
            setStage('failed');
            return;
          }
        } catch (e) {
          if (cancelled) return;
          setErrorMessage(e instanceof Error ? e.message : 'Transaction failed');
          setStage('failed');
          return;
        }
      }

      // send-fee-truth (owner 2026-11-28): the price, the Noctura fee and the rent are the ones #12 read and
      // every screen showed. They are checked once, before the keychain is asked; every attempt below — the
      // first, each resubmit, a Retry — signs with them. Nothing here estimates. A Noctura fee that is no
      // longer the one shown stops the send (the signer checks it again at the build).
      let expectedMarkupLamports: bigint;
      try {
        expectedMarkupLamports = sendFeeFor(intent).markupLamports;
        if (getTransferMarkupLamports() !== expectedMarkupLamports) {
          throw new SendFeeChangedError();
        }
      } catch (e) {
        setNotRetryable(true);
        setErrorMessage(e instanceof Error ? e.message : 'Transaction failed');
        setStage('failed');
        return;
      }
      const carriedPrice = intent.priorityFeeMicroLamports;

      // Import PublicKey lazily inline to avoid top-level crash in test env
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const {PublicKey} = require('@solana/web3.js') as typeof import('@solana/web3.js');

      const buildParams = (priorityFee: number) =>
        intent.tokenMint === 'native'
          ? {
              kind: 'sol' as const,
              recipient: new PublicKey(intent.recipient),
              lamports: parseTokenAmount(intent.amount, SOL_DECIMALS),
              priorityFee,
              scheme,
              expectedSigner: intent.from.address,
              expectedMarkupLamports,
            }
          : {
              kind: 'spl' as const,
              recipient: new PublicKey(intent.recipient),
              mint: new PublicKey(intent.tokenMint),
              amount: parseTokenAmount(intent.amount, intent.decimals),
              decimals: intent.decimals,
              createAta: intent.createAta,
              priorityFee,
              scheme,
              expectedSigner: intent.from.address,
              expectedMarkupLamports,
            };

      /**
       * `lookUpFirst`: before spending anything, adopt an earlier attempt that already landed. A send can
       * surface as "failed" while the tx is still in flight (connection reset after the RPC accepted it,
       * blockhash-expiry timeout, a status poll that missed it) — re-broadcasting then pays twice. The FIRST
       * attempt of a run skips it (n1): the Retry look-up above has just asked the same question with no
       * await in between, and a first send has nothing to look up.
       */
      const attemptSubmit = async (lookUpFirst: boolean): Promise<SubmitOutcome> => {
        if (lookUpFirst) {
          const landed = await findLandedSignature!(getConnection!(), issuedSignatures.current);
          if (landed.kind === 'landed') {
            return {kind: 'alreadyLanded', signature: landed.signature, slot: landed.slot};
          }
          // R1: only a 'none' allows signing again
          if (landed.kind === 'unknown') {
            return {kind: 'lookupUnknown'};
          }
        }

        // Re-check cancellation immediately before broadcasting. The effect
        // cleanup sets `cancelled`, but an await already in progress would
        // otherwise still reach sendRawTransaction and move real funds.
        if (cancelled) throw new CancelledError();
        // N1: checked before the keychain is asked (submitTransparentTransfer reads the seed first)
        if (signingStopped.current) return {kind: 'stopped'};

        submitInFlight.current = true;
        try {
          const sent = await submitTransparentTransfer!(buildParams(carriedPrice));
          issuedSignatures.current.push(sent.signature);
          setIssuedAny(true);
          return {kind: 'broadcast', ...sent, maybeSent: false};
        } catch (e) {
          // Q5: thrown after signing — the transaction exists and may land. Record it (a later look-up adopts
          // it) and watch it; any other error happened before anything could reach the network.
          const maybe = maybeSentOf(e);
          if (maybe === null) throw e;
          issuedSignatures.current.push(maybe.signature);
          setIssuedAny(true);
          return {kind: 'broadcast', ...maybe, maybeSent: true};
        } finally {
          submitInFlight.current = false;
        }
      };

      let attempt = 1;
      let result: {signature: string; lastValidBlockHeight: number; maybeSent: boolean};

      try {
        const outcome = await attemptSubmit(false);
        if (outcome.kind === 'lookupUnknown') return; // unreachable: lookUpFirst is false
        if (outcome.kind === 'stopped') {
          if (!cancelled) {
            setNotRetryable(true);
            setErrorMessage(TX_LEFT_NOT_RESENT);
            setStage('failed');
          }
          return;
        }
        if (outcome.kind === 'alreadyLanded') {
          if (!cancelled) {
            setSignature(outcome.signature);
            setSlot(outcome.slot);
            setStage('success');
          }
          return;
        }
        result = outcome;
      } catch (e) {
        if (cancelled || e instanceof CancelledError) return;
        setNotRetryable(isNotRetryable(e));
        setErrorMessage(e instanceof Error ? e.message : 'Transaction failed');
        setStage('failed');
        return;
      }

      if (cancelled) return;
      setSignature(result.signature);
      setStage(result.maybeSent ? 'checking' : 'broadcasting');

      let sig = result.signature;
      let lastValidBlockHeight = result.lastValidBlockHeight;
      let maybeSent = result.maybeSent;
      let attemptStartMs = Date.now();
      let stuckSet = false;
      let i = 0;
      // Rm1: the last moment the network gave a usable answer (see UNREACHABLE_DONE_MS)
      let lastAnswerMs = Date.now();
      let unreachableSet = false;
      const watching = (): Stage => (maybeSent ? 'checking' : stuckSet ? 'stuck' : 'broadcasting');
      const answered = () => {
        lastAnswerMs = Date.now();
        if (unreachableSet) {
          unreachableSet = false;
          setStage(watching());
        }
      };

      while (!cancelled) {
        await new Promise(r => setTimeout(r, 500));
        if (cancelled) return;
        i++;

        try {
          const r = await getConnection!().getSignatureStatus(sig);
          if (cancelled) return;
          // A landed-but-failed tx has BOTH confirmationStatus AND err — check
          // err FIRST so an on-chain failure is never reported as success.
          if (r?.value?.err) {
            setLandedFailedCount(c => c + 1);
            setErrorMessage(mapErr(r.value.err));
            setStage('failed');
            return;
          }
          const st = r?.value?.confirmationStatus;
          if (st === 'confirmed' || st === 'finalized') {
            setSlot(r?.value?.slot ?? null);
            setStage('success');
            return;
          }
        } catch {
          // status hiccup — continue
        }

        // Expiry check every ~10 iterations (~5 s)
        if (i % 10 === 0) {
          try {
            const h = await getConnection!().getBlockHeight();
            if (!cancelled && h <= lastValidBlockHeight) answered(); // still valid: a usable answer
            if (!cancelled && h > lastValidBlockHeight && (maybeSent || attempt >= MAX_ATTEMPTS)) {
              // Q5 / the last attempt: the signature can no longer land. One last look (it, or an earlier
              // attempt, may have landed unseen); then — and only on a 'none' — the user may Retry.
              const landed = await findLandedSignature!(getConnection!(), issuedSignatures.current);
              if (cancelled) return;
              if (landed.kind === 'landed') {
                setSignature(landed.signature);
                setSlot(landed.slot);
                setStage('success');
                return;
              }
              if (landed.kind === 'none') {
                setErrorMessage(
                  maybeSent ? TX_MAYBE_SENT_EXPIRED : "Transaction expired — the network didn't include it in time. Tap Retry.",
                );
                setStage('failed');
                return;
              }
              // R1: could not ask — never "can no longer arrive"; keep watching, ask again at the next check
            } else if (!cancelled && h > lastValidBlockHeight) {
              // an earlier attempt left (attempt < MAX_ATTEMPTS): resubmit, after a look-up that must say 'none'
              attempt++;
              let resubmitResult: {signature: string; lastValidBlockHeight: number; maybeSent: boolean};
              try {
                const outcome = await attemptSubmit(true);
                if (outcome.kind === 'lookupUnknown') {
                  // R1: could not ask whether the expired attempt landed — sign nothing; ask again next check
                  attempt--;
                  throw new LookupPending();
                }
                if (outcome.kind === 'stopped') {
                  // N1: the user left — the expired attempt did not land and nothing is sent again from here
                  if (!cancelled) {
                    setNotRetryable(true);
                    setErrorMessage(TX_LEFT_NOT_RESENT);
                    setStage('failed');
                  }
                  return;
                }
                if (outcome.kind === 'alreadyLanded') {
                  if (!cancelled) {
                    setSignature(outcome.signature);
                    setSlot(outcome.slot);
                    setStage('success');
                  }
                  return;
                }
                resubmitResult = outcome;
              } catch (e) {
                if (e instanceof LookupPending) throw e; // to the block-height catch: keep watching
                if (cancelled || e instanceof CancelledError) return;
                setNotRetryable(isNotRetryable(e));
                setErrorMessage(e instanceof Error ? e.message : 'Transaction failed');
                setStage('failed');
                return;
              }
              if (cancelled) return;
              answered();
              sig = resubmitResult.signature;
              lastValidBlockHeight = resubmitResult.lastValidBlockHeight;
              maybeSent = resubmitResult.maybeSent;
              setSignature(sig);
              setStage(maybeSent ? 'checking' : 'broadcasting');
              attemptStartMs = Date.now();
              lastAnswerMs = Date.now();
              stuckSet = false;
              i = 0;
              continue;
            }
          } catch {
            // block-height hiccup, or a look-up that could not be answered — skip this check
          }
        }

        // Rm1: no usable answer for UNREACHABLE_DONE_MS → offer Done (never Retry); keep watching meanwhile
        if (!unreachableSet && Date.now() - lastAnswerMs >= UNREACHABLE_DONE_MS) {
          unreachableSet = true;
          setStage('unreachable');
        }

        // a maybe-sent attempt keeps its own copy ("checking") until it lands or expires
        if (!stuckSet && !maybeSent && Date.now() - attemptStartMs >= 90_000) {
          stuckSet = true;
          if (!unreachableSet) setStage('stuck');
        }
      }
    };

    run().catch(() => {
      // Handled inside run() — no unhandled rejection
    });

    return () => {
      cancelled = true;
    };
  }, [intent, retryCount]);

  // ── Derived display values ─────────────────────────────────────────────────
  const truncatedSig =
    signature && signature.length > 16
      ? `${signature.slice(0, 8)}...${signature.slice(-8)}`
      : (signature ?? '');

  // send-fee-truth D8/D9: every attempt this screen issues carries the same price and limit, so the fee of
  // whichever signature landed — also an adopted earlier one — is this figure.
  let fee: SendFee | null = null;
  try {
    fee = sendFeeFor(intent);
  } catch {
    fee = null;
  }
  // confirmed → what was paid; landed but failed → the network fee was charged, the rent and the Noctura
  // fee were not; in flight → what it will take; failed without landing (expired) → nothing was charged
  // R3: an earlier attempt that landed and failed keeps its "Fee paid" through a later Retry, unless that Retry confirms
  const landedFailedShown = landedFailed && stage !== 'success';
  const feeCharged = stage === 'success' || landedFailedShown;
  const showFeeRows = fee !== null && (stage !== 'failed' || landedFailed);
  const showExtraRows = showFeeRows && !landedFailedShown;
  // final batch (a): "Fee paid" = the network fee of EVERY landed attempt — each landed-failed one, plus the
  // confirmed one (an adopted signature is that one). Every attempt carries the same price and limit (D8).
  // While in flight with no landed attempt it is the one fee this send will take.
  const feesCharged = BigInt(landedFailedCount + (stage === 'success' ? 1 : 0));
  const networkFeeShown = fee === null ? null : feeCharged ? fee.networkLamports * feesCharged : fee.networkLamports;

  // ── Per-stage copy ─────────────────────────────────────────────────────────
  const COPY: Record<Stage, {label: string; sub: string; warn?: boolean}> = {
    // Rm2: "Nothing has been sent yet" only while no attempt was ever issued
    submitting:   issuedAny ? {label: TX_RESENDING, sub: TX_RESENDING_SUB} : {label: TX_PREPARING, sub: TX_PREPARING_SUB},
    broadcasting: {label: 'Broadcasting transaction…', sub: `Submitted to ${CHAIN.label} · waiting for first confirmation`},
    checking:     {label: TX_MAYBE_SENT, sub: TX_MAYBE_SENT_SUB, warn: true},
    unreachable:  {label: TX_UNREACHABLE, sub: TX_UNREACHABLE_SUB, warn: true},
    success:      {label: 'Sent successfully', sub: `Confirmed on ${CHAIN.label}`},
    failed:       {label: lookupUnknown ? TX_LOOKUP_UNAVAILABLE_TITLE : 'Transaction failed', sub: errorMessage ?? 'The transaction did not go through.'},
    stuck:        {label: 'Taking longer than usual', sub: 'Network is congested · the tx is in the mempool but hasn\'t been included yet', warn: true},
  };
  const copy = COPY[stage];

  // Item 3 (fix round 2): hardware / predictive Back. While #21 prepares, sends or checks, leaving would drop
  // issuedSignatures and let #20 sign a second transaction — refused. Where an earlier attempt may still land
  // and Done is offered (slow, network unreachable, a Retry look-up that could not be answered) Back is Done:
  // to the dashboard, never back to #20. Otherwise the navigator's default. The screen's iOS swipe is off
  // (Navigator: gestureEnabled false); #21 draws no header back.
  const backBlocked = IN_FLIGHT.includes(stage);
  const backIsDone = stage === 'stuck' || stage === 'unreachable' || (stage === 'failed' && lookupUnknown);
  useEffect(() => {
    if (!isFocused) {
      return;
    }
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (backBlocked) {
        Alert.alert(TX_BACK_BLOCKED_TITLE, TX_BACK_BLOCKED_BODY);
        return true;
      }
      if (backIsDone) {
        leave();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [isFocused, backBlocked, backIsDone, onDashboard]); // eslint-disable-line react-hooks/exhaustive-deps -- leave() only wraps onDashboard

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
          <StatusRing stage={stage} />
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

        {/* Amount card */}
        <View className="w-full bg-bg-surface-1 rounded-2xl p-5 items-center gap-3 mt-2">
          <Text variant="overline" className="text-fg-tertiary">
            Amount
          </Text>
          <View className="flex-row items-baseline gap-2">
            <Text className="text-fg-primary font-geist-semibold" style={{fontSize: 28}}>
              {intent.amount}
            </Text>
            <Text variant="body" className="text-fg-secondary">
              {intent.tokenSymbol}
            </Text>
          </View>
          <Text variant="caption" className="text-fg-tertiary">
            To {formatAddress(intent.recipient)}
          </Text>
        </View>

        {/* Meta grid — only when we have a signature */}
        {signature ? (
          <View className="w-full bg-bg-surface-1 rounded-lg px-5 mt-3">
            <MetaRow label="Tx hash" value={truncatedSig} mono onCopy={handleCopySig} />
            <MetaRow label="Slot" value={slot != null ? String(slot) : '—'} mono />
            {networkFeeShown !== null && showFeeRows ? (
              <MetaRow label={feeCharged ? 'Fee paid' : 'Network fee'} value={solAmount(networkFeeShown)} testID="tx-status-fee" />
            ) : null}
            {fee !== null && showExtraRows && fee.rentLamports > 0n ? (
              <MetaRow label={FEE_ROW_RENT} value={solAmount(fee.rentLamports)} testID="tx-status-rent" wide />
            ) : null}
            {fee !== null && showExtraRows && fee.markupLamports > 0n ? (
              <MetaRow label={FEE_ROW_MARKUP} value={solAmount(fee.markupLamports)} testID="tx-status-markup" wide />
            ) : null}
          </View>
        ) : null}

        <View className="flex-1" />
      </ScrollView>

      {/* Sticky footer */}
      <View className="px-6 pb-2 pt-2 gap-2">
        {IN_FLIGHT.includes(stage) ? (
          <>
            {/* Q5: no Retry while a signed transaction could still land — the footer only waits */}
            <Button
              label={stage === 'submitting' ? TX_PREPARING_CTA : stage === 'checking' ? TX_MAYBE_SENT_CTA : 'Broadcasting…'}
              variant="primary"
              disabled
              testID="tx-status-wait"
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
                testID="tx-status-details"
                onPress={() => {
                  if (onViewDetails && signature) {
                    onViewDetails(signature);
                  } else if (signature) {
                    Linking.openURL(getExplorerUrl(signature)).catch(() => {});
                  }
                }}
              />
            </View>
            <View className="flex-1">
              <Button
                label="Done"
                variant="primary"
                testID="tx-status-done"
                onPress={leave}
              />
            </View>
          </View>
        ) : stage === 'failed' ? (
          <>
            {notRetryable ? null : (
              <Button
                label="Retry"
                variant="primary"
                testID="tx-status-retry"
                onPress={() => {
                  // Ignore repeat taps while a submit is still in flight — the
                  // effect cleanup cannot recall a broadcast already sent.
                  if (submitInFlight.current) return;
                  setRetryCount(c => c + 1);
                }}
              />
            )}
            <Button
              label="Done"
              variant="secondary"
              testID="tx-status-done"
              onPress={leave}
            />
          </>
        ) : stage === 'unreachable' ? (
          /* Rm1: only Done — the watched transaction may still land, so nothing here sends it again */
          <Button label="Done" variant="primary" testID="tx-status-done" onPress={leave} />
        ) : (
          /* stuck */
          <>
            <Pressable
              onPress={() => {
                if (signature) {
                  Linking.openURL(getExplorerUrl(signature)).catch(() => {});
                }
              }}>
              <Text className="text-accent-transparent text-center">
                View on Solscan →
              </Text>
            </Pressable>
            <Button
              label="Done"
              variant="primary"
              testID="tx-status-done"
              onPress={leave}
            />
          </>
        )}
      </View>
    </SafeAreaView>
  );
}

// ── StatusRing sub-component ──────────────────────────────────────────────────
function StatusRing({stage}: {stage: Stage}) {
  if (stage === 'success') return (
    <View className="w-32 h-32 rounded-full items-center justify-center border-2 border-success bg-[rgba(63,214,139,0.12)]">
      <Check size={56} color="#3FD68B" strokeWidth={2} />
    </View>
  );
  if (stage === 'failed') return (
    <View className="w-32 h-32 rounded-full items-center justify-center border-2 border-danger bg-[rgba(248,113,113,0.10)]">
      <X size={56} color="#F87171" strokeWidth={2} />
    </View>
  );
  if (stage === 'stuck' || stage === 'unreachable') return (
    <View className="w-32 h-32 rounded-full items-center justify-center bg-[rgba(242,181,59,0.08)]" style={{borderWidth: 1.5, borderColor: '#F2B53B', borderStyle: 'dashed'}}>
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
function MetaRow({label, value, mono, onCopy, testID, wide}: {label: string; value: string; mono?: boolean; onCopy?: () => void; testID?: string; wide?: boolean}) {
  return (
    <View className="flex-row items-center gap-3 py-3 border-t border-bg-surface-3">
      <Text variant="overline" className={cn('text-fg-tertiary', !wide && 'w-[76px]')} testID={testID ? `${testID}-label` : undefined}>
        {label}
      </Text>
      <Text
        variant="body-sm"
        className={cn('flex-1 text-fg-primary', mono && 'font-geist-mono text-fg-secondary', wide && 'text-right')}
        testID={testID}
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
