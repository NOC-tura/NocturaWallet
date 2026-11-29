import React, {useEffect, useRef, useState} from 'react';
import {
  View,
  Pressable,
  ActivityIndicator,
  Linking,
  ScrollView,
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
import {useReferralCaptureStore} from '../../store/zustand/referralCaptureStore';
import {useResolvedPrices} from '../../hooks/useResolvedPrices';
import {PRESALE_STAGE_PRICES} from '../../constants/presale';
import {CancelledError, LandedLookupUnavailableError} from '../../modules/solana/landedSignature';
import {TX_LOOKUP_UNAVAILABLE} from '../../copy/sendFee';
import {
  estimateNocForSol,
  estimateNocForUsd,
  type submitPresaleBuySol as SubmitPresaleBuySol,
  type submitPresaleBuyStablecoin as SubmitPresaleBuyStablecoin,
  type StablecoinToken,
} from '../../modules/presale/presaleBuyModule';

// ── In-file constants ─────────────────────────────────────────────────────────
const SOL_DECIMALS = 9;
const MAX_ATTEMPTS = 3;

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
let recordPresalePurchase:
  | typeof import('../../modules/presale/presaleModule').recordPresalePurchase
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
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  recordPresalePurchase = require('../../modules/presale/presaleModule').recordPresalePurchase;
} catch {
  // Modules unavailable in test/stub environment — no-op
}

// ── Types ─────────────────────────────────────────────────────────────────────
type Stage = 'submitting' | 'broadcasting' | 'success' | 'failed' | 'stuck';

export interface PresaleBuyStatusScreenProps {
  paymentToken: 'SOL' | StablecoinToken;
  amountBaseUnits: string;
  onDashboard: () => void;
  onViewDetails?: (signature: string) => void;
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
  onViewDetails,
}: PresaleBuyStatusScreenProps) {
  const [stage, setStage] = useState<Stage>('submitting');
  const [signature, setSignature] = useState<string | null>(null);
  const [slot, setSlot] = useState<number | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);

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
  const nocEstimate = isSol
    ? estimateNocForSol(solAmount, solUsd, stagePriceUsd)
    : estimateNocForUsd(stableAmount, stagePriceUsd);

  // Keep refs to the latest values for use inside the async closures.
  const signatureRef = useRef<string | null>(null);
  signatureRef.current = signature;

  /** Every signature broadcast by this screen — checked before any re-broadcast. */
  const issuedSignatures = useRef<string[]>([]);
  /** True while a submit is in flight — blocks a second Retry from racing it. */
  const submitInFlight = useRef(false);
  const recordedRef = useRef(false);
  // The referrer credited by the submitted tx (null when none) — captured from
  // the submit result so onSuccess can record it + clear the capture store.
  const effectiveReferrerRef = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    // On success: best-effort archive + refresh the allocation. Never throws.
    const onSuccess = (sig: string) => {
      if (recordedRef.current) {
        return;
      }
      recordedRef.current = true;
      const effectiveReferrer = effectiveReferrerRef.current;
      if (recordPresalePurchase && publicKey) {
        void recordPresalePurchase({
          txHash: sig,
          buyerAddress: publicKey,
          paymentToken,
          paymentAmount,
          nocAmount: nocEstimate,
          usdValue,
          stage: displayStage,
          referrerAddress: effectiveReferrer ?? undefined,
        });
      }
      // A referred purchase consumes the captured referrer (the on-chain bonus
      // is one-time) — clear it so a later buy doesn't try to re-register.
      if (effectiveReferrer) {
        useReferralCaptureStore.getState().clearCapturedReferrer();
      }
      queryClient.invalidateQueries({queryKey: ['presaleAllocation']});
    };

    const run = async () => {
      setStage('submitting');
      setErrorMessage(null);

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

      // Adopt an earlier attempt that already landed rather than buying twice.
      // A presale buy moves real mainnet funds, and a send can surface as
      // "failed" while the tx is still in flight.
      const attemptSubmit = async () => {
        const landed = await findLandedSignature!(
          getConnection!(),
          issuedSignatures.current,
        );
        if (landed.kind === 'landed') return {kind: 'alreadyLanded' as const, landed};
        // fix round 2 R1: an earlier buy that could not be asked about may still land — buy nothing
        if (landed.kind === 'unknown') throw new LandedLookupUnavailableError(TX_LOOKUP_UNAVAILABLE);

        if (cancelled) throw new CancelledError();
        submitInFlight.current = true;
        try {
          const sent = isSol
            ? await submitPresaleBuySol!(units, scheme)
            : await submitPresaleBuyStablecoin!(paymentToken, units, scheme);
          issuedSignatures.current.push(sent.signature);
          return {kind: 'broadcast' as const, sent};
        } finally {
          submitInFlight.current = false;
        }
      };

      let attempt = 1;
      let result: {
        signature: string;
        lastValidBlockHeight: number;
        effectiveReferrerAddress: string | null;
      };

      try {
        const outcome = await attemptSubmit();
        if (outcome.kind === 'alreadyLanded') {
          if (!cancelled) {
            setSignature(outcome.landed.signature);
            setStage('success');
          }
          return;
        }
        result = outcome.sent;
      } catch (e) {
        if (cancelled || e instanceof CancelledError) return;
        setErrorMessage(e instanceof Error ? e.message : 'Transaction failed');
        setStage('failed');
        return;
      }

      if (cancelled) return;
      effectiveReferrerRef.current = result.effectiveReferrerAddress;
      setSignature(result.signature);
      setStage('broadcasting');

      let sig = result.signature;
      let lastValidBlockHeight = result.lastValidBlockHeight;
      let attemptStartMs = Date.now();
      let stuckSet = false;
      let i = 0;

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
            setErrorMessage(mapErr(r.value.err));
            setStage('failed');
            return;
          }
          const st = r?.value?.confirmationStatus;
          if (st === 'confirmed' || st === 'finalized') {
            setSlot(r?.value?.slot ?? null);
            setStage('success');
            onSuccess(sig);
            return;
          }
        } catch {
          // status hiccup — continue
        }

        // Expiry check every ~10 iterations (~5 s)
        if (i % 10 === 0) {
          try {
            const h = await getConnection!().getBlockHeight();
            if (!cancelled && h > lastValidBlockHeight) {
              if (attempt < MAX_ATTEMPTS) {
                attempt++;
                let resubmitResult: {
                  signature: string;
                  lastValidBlockHeight: number;
                  effectiveReferrerAddress: string | null;
                };
                try {
                  const outcome = await attemptSubmit();
                  if (outcome.kind === 'alreadyLanded') {
                    if (!cancelled) {
                      setSignature(outcome.landed.signature);
                      setStage('success');
                    }
                    return;
                  }
                  resubmitResult = outcome.sent;
                } catch (e) {
                  if (cancelled || e instanceof CancelledError) return;
                  // R1: could not ask whether the expired attempt landed — sign nothing, keep watching and ask
                  // again at the next expiry check (the 90 s "stuck" state offers Done meanwhile)
                  if (e instanceof LandedLookupUnavailableError) {
                    attempt--;
                    continue;
                  }
                  setErrorMessage(e instanceof Error ? e.message : 'Transaction failed');
                  setStage('failed');
                  return;
                }
                if (cancelled) return;
                sig = resubmitResult.signature;
                lastValidBlockHeight = resubmitResult.lastValidBlockHeight;
                setSignature(sig);
                setStage('broadcasting');
                attemptStartMs = Date.now();
                stuckSet = false;
                i = 0;
                continue;
              } else {
                setErrorMessage(
                  "Transaction expired — the network didn't include it in time. Tap Retry.",
                );
                setStage('failed');
                return;
              }
            }
          } catch {
            // block-height hiccup — skip this check
          }
        }

        if (!stuckSet && Date.now() - attemptStartMs >= 90_000) {
          stuckSet = true;
          setStage('stuck');
        }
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

  // ── Derived display values ─────────────────────────────────────────────────
  const truncatedSig =
    signature && signature.length > 16
      ? `${signature.slice(0, 8)}...${signature.slice(-8)}`
      : (signature ?? '');

  // ── Per-stage copy ─────────────────────────────────────────────────────────
  const COPY: Record<Stage, {label: string; sub: string; warn?: boolean}> = {
    submitting:   {label: 'Order pending', sub: 'Submitted to Solana mainnet · waiting for first confirmation'},
    broadcasting: {label: 'Order pending', sub: 'Submitted to Solana mainnet · waiting for first confirmation'},
    success:      {label: 'Purchase complete', sub: 'Confirmed on Solana mainnet'},
    failed:       {label: 'Purchase failed', sub: errorMessage ?? 'The transaction did not go through.'},
    stuck:        {label: 'Taking longer than usual', sub: 'Network is congested · the tx is in the mempool but hasn\'t been included yet', warn: true},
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

        {/* NOC figure card — the bought NOC (success) or the order amount (pending) */}
        <View className="w-full bg-bg-surface-1 rounded-2xl p-5 items-center gap-3 mt-2">
          <Text variant="overline" className="text-fg-tertiary">
            {stage === 'success' ? 'You received' : 'You buy'}
          </Text>
          <View className="flex-row items-baseline gap-2">
            <Text className="text-fg-primary font-geist-semibold" style={{fontSize: 28}}>
              ≈ {formatNoc(nocEstimate)}
            </Text>
            <Text variant="body" className="text-fg-secondary">
              NOC
            </Text>
          </View>
          <Text variant="caption" className="text-fg-tertiary">
            Paid{' '}
            {isSol
              ? `${formatSol(solAmount)} SOL${solUsd > 0 ? ` · ~$${formatUsd(usdValue)}` : ''}`
              : `${formatStable(stableAmount)} ${paymentToken}`}
          </Text>
        </View>

        {/* Receipt grid */}
        <View className="w-full bg-bg-surface-1 rounded-lg px-5 mt-3">
          <MetaRow label="Stage" value={`Stage ${displayStage} · $${formatUsd(stagePriceUsd)}/NOC`} isFirst />
          {publicKey ? <MetaRow label="Buyer" value={formatAddress(publicKey)} mono /> : null}
          {signature ? (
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
        {(stage === 'submitting' || stage === 'broadcasting') ? (
          <>
            <Button label="Order pending…" variant="primary" disabled onPress={() => {}} />
            <Text variant="caption" className="text-fg-tertiary text-center">
              Don't close the app · this usually takes 8–12 s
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
                testID="presale-status-done"
                onPress={onDashboard}
              />
            </View>
          </View>
        ) : stage === 'failed' ? (
          <>
            <Button
              label="Retry"
              variant="primary"
              testID="presale-status-retry"
              onPress={() => {
                if (submitInFlight.current) return;
                setRetryCount(c => c + 1);
              }}
            />
            <Button
              label="Cancel"
              variant="secondary"
              testID="presale-status-cancel"
              onPress={onDashboard}
            />
          </>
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
              testID="presale-status-done"
              onPress={onDashboard}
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
  if (stage === 'stuck') return (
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
