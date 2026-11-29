import React, {useEffect, useRef, useState} from 'react';
import {View, Pressable, ScrollView, ActivityIndicator} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import {
  ArrowLeft,
  Check,
  AlertTriangle,
  Info,
  ArrowRight,
} from 'lucide-react-native';
import {PublicKey} from '@solana/web3.js';
import {Text, Button, Card} from '../../components/ui';
import {parseTokenAmount} from '../../utils/parseTokenAmount';
import {fromLine, VALUE_UNKNOWN} from '../../copy/accounts';
import {SendFeeError, sendComputeUnitLimit, sendFeeFor} from '../../modules/solana/sendFee';
import {FEE_NOTE_ACCOUNT_EXISTS, FEE_NOTE_ACCOUNT_NEW, FEE_ROW_MARKUP, FEE_ROW_RENT, TIER_LABEL, solAmount} from '../../copy/sendFee';
import {shortAccountAddress} from '../../modules/accounts/accountList';
import {cn} from '../../utils/cn';
import type {TransferIntent} from '../../types/transfer';
import type {TransferCheck} from '../../modules/solana/simulationChecks';
import {CHAIN} from '../../constants/chain';

// ── Lazy imports — wrapped in try/catch so Jest/stub envs don't crash ────────
let getConnection: (() => import('@solana/web3.js').Connection) | null = null;
let simulateTransaction:
  | ((
      connection: import('@solana/web3.js').Connection,
      tx: import('@solana/web3.js').VersionedTransaction,
    ) => Promise<{success: boolean; error?: {code: string; message: string; action: string}}>)
  | null = null;
let buildTransferTx:
  | typeof import('../../modules/solana/transactionBuilder').buildTransferTx
  | null = null;
let buildSPLTransferTx:
  | typeof import('../../modules/solana/transactionBuilder').buildSPLTransferTx
  | null = null;
let resolveCreateAta:
  | typeof import('../../modules/solana/transactionBuilder').resolveCreateAta
  | null = null;
let resolveSourceTokenAccount:
  | typeof import('../../modules/solana/transactionBuilder').resolveSourceTokenAccount
  | null = null;
// Derived from the real function rather than hand-written, so a signature
// change is a type error here instead of a silent drift. The hand-written
// 1-arg version is why this screen never passed the instructions.
let deriveTransferChecks:
  | typeof import('../../modules/solana/simulationChecks').deriveTransferChecks
  | null = null;

try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  getConnection = require('../../modules/solana/connection').getConnection;
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  simulateTransaction = require('../../modules/solana/simulation').simulateTransaction;
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  buildTransferTx = require('../../modules/solana/transactionBuilder').buildTransferTx;
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  buildSPLTransferTx = require('../../modules/solana/transactionBuilder').buildSPLTransferTx;
  resolveCreateAta = require('../../modules/solana/transactionBuilder').resolveCreateAta;
  resolveSourceTokenAccount = require('../../modules/solana/transactionBuilder').resolveSourceTokenAccount;
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  deriveTransferChecks = require('../../modules/solana/simulationChecks').deriveTransferChecks;
} catch {
  // Modules unavailable in test/stub environment — no-op
}

const SOL_DECIMALS = 9;

// ── State machine ────────────────────────────────────────────────────────────
interface DeltaInfo {
  sending: string;
  /** the whole network fee (5 000 + priority) — the figure #20, the Unlock modal and #21 repeat */
  fee: string;
  /** rent of the recipient's new token account; null unless this Send creates it */
  rent: string | null;
  /** the Noctura fee; null when none is charged (never a zero-value line) */
  markup: string | null;
  after: string;
  /** M5: set when #19's account read differs from #12's — the fee is not the one the previous screen showed */
  note: string | null;
}

/**
 * send-fee-truth: the delta card of THIS transaction — the carried price, markup and rent, and the limit of
 * the createAta value #19 hands on. Throws SendFeeError for an unusable carried value. "After" is the
 * source's SOL after the amount (SOL only), the network fee, the rent and the markup; a result below zero
 * (a balance read on #12 that no longer covers it) is unknown, not "0".
 */
function deltaFor(intent: TransferIntent, createAta: boolean): DeltaInfo {
  const fee = sendFeeFor({...intent, createAta});
  let after = VALUE_UNKNOWN;
  try {
    const sent = intent.tokenMint === 'native' ? parseTokenAmount(intent.amount, SOL_DECIMALS) : 0n;
    const left = BigInt(intent.sourceBalances.solBalance) - sent - fee.totalLamports;
    if (left >= 0n) after = solAmount(left);
  } catch {
    after = VALUE_UNKNOWN;
  }
  return {
    sending: `${intent.amount} ${intent.tokenSymbol}`,
    fee: solAmount(fee.networkLamports),
    rent: fee.rentLamports > 0n ? solAmount(fee.rentLamports) : null,
    markup: fee.markupLamports > 0n ? solAmount(fee.markupLamports) : null,
    after,
    note: intent.tokenMint === 'native' || createAta === intent.createAta ? null : createAta ? FEE_NOTE_ACCOUNT_NEW : FEE_NOTE_ACCOUNT_EXISTS,
  };
}

type SimState =
  | 'simulating'
  /** createAta: the value the delta was priced with — the one #20 receives (priced and handed on together) */
  | {kind: 'ready'; checks: TransferCheck[]; delta: DeltaInfo; createAta: boolean}
  /** feeInvalid (m3): a carried fee value is unusable — Retry repeats it and #20 refuses it, so only Cancel is offered */
  | {kind: 'failed'; reason: string; feeInvalid?: boolean};

/** m3: the failed state of an error — a SendFeeError (keyed on its code) is the fee-invalid one */
function failedFor(err: unknown): SimState {
  const feeInvalid = err instanceof SendFeeError || (typeof err === 'object' && err !== null && (err as {code?: unknown}).code === 'E_SEND_FEE');
  return {kind: 'failed', reason: err instanceof Error ? err.message : 'Simulation failed', feeInvalid};
}

// ── Props ────────────────────────────────────────────────────────────────────
interface TxSimulateScreenProps {
  intent: TransferIntent;
  onContinue: (intent: TransferIntent) => void;
  onCancel: () => void;
}

export function TxSimulateScreen({intent, onContinue, onCancel}: TxSimulateScreenProps) {
  // M1d (spec §3.3, plan A8): the sender and its balance are the intent's source, captured at #12
  const publicKey = intent.from.address;

  const [simState, setSimState] = useState<SimState>('simulating');
  const [retryCount, setRetryCount] = useState(0);
  const [resolvedCreateAta, setResolvedCreateAta] = useState(intent.createAta);

  // Debounce ref — cardinal rule #6: 500ms minimum on flow-advancing CTAs
  const lastTapRef = useRef(0);

  // Accent text class derived from intent.mode prop (not global store), since
  // this screen is passed the intent directly and may be used in either flow.
  const accentText =
    intent.mode === 'shielded' ? 'text-accent-shielded' : 'text-accent-transparent';

  // ── Run-simulation effect (on mount + retry) ──────────────────────────────
  useEffect(() => {
    let cancelled = false;
    setSimState('simulating');

    const run = async () => {
      // Capture module references as local consts so TypeScript can narrow them.
      const _getConnection = getConnection;
      const _simulateTransaction = simulateTransaction;
      const _buildTransferTx = buildTransferTx;
      const _buildSPLTransferTx = buildSPLTransferTx;
      const _deriveTransferChecks = deriveTransferChecks;

      const modulesLoaded =
        !!_getConnection &&
        !!_simulateTransaction &&
        !!_buildTransferTx &&
        !!_buildSPLTransferTx &&
        !!_deriveTransferChecks;

      if (modulesLoaded && !publicKey) {
        // Review m5: publicKey is the intent's source address (M1d), so this is an empty-address
        // guard — a malformed intent, a real error and not a test/stub env. Do NOT fall through to
        // the best-effort stub path.
        if (cancelled) return;
        setSimState({kind: 'failed', reason: 'Wallet not loaded'});
        return;
      }

      if (
        modulesLoaded &&
        publicKey &&
        _getConnection &&
        _simulateTransaction &&
        _buildTransferTx &&
        _buildSPLTransferTx &&
        _deriveTransferChecks
      ) {
        try {
          const connection = _getConnection();
          const sender = new PublicKey(publicKey);
          const recipientPk = new PublicKey(intent.recipient);
          const isSpl = intent.tokenMint !== 'native';

          let effectiveCreateAta = intent.createAta;
          if (isSpl && resolveCreateAta) {
            try {
              effectiveCreateAta = await resolveCreateAta(
                connection,
                recipientPk,
                new PublicKey(intent.tokenMint),
              );
            } catch {
              // RPC failure — effectiveCreateAta stays #12's own read (intent.createAta); the
              // simulation below surfaces any resulting problem.
            }
            if (cancelled) return;
            setResolvedCreateAta(effectiveCreateAta);
          }

          // Resolve the actual source token account: this wallet may hold the
          // mint in a non-canonical account (not its ATA). Without this the
          // simulation references a non-existent ATA → AccountNotFound.
          let effectiveSource: PublicKey | undefined;
          if (isSpl && resolveSourceTokenAccount) {
            try {
              const src = await resolveSourceTokenAccount(
                connection,
                sender,
                new PublicKey(intent.tokenMint),
              );
              effectiveSource = src ?? undefined;
            } catch {
              // RPC blip — fall back to the canonical ATA in the builder.
              effectiveSource = undefined;
            }
            if (cancelled) return;
          }

          // send-fee-truth: the price is the one #12 read and the user saw — never estimated again here.
          // deltaFor validates the carried values (SendFeeError → the failed state below) BEFORE anything is built.
          const delta = deltaFor(intent, effectiveCreateAta);
          const priorityFee = intent.priorityFeeMicroLamports;
          const computeUnitLimit = sendComputeUnitLimit({tokenMint: intent.tokenMint, createAta: effectiveCreateAta});

          const tx = isSpl
            ? await _buildSPLTransferTx({
                sender,
                recipient: recipientPk,
                mint: new PublicKey(intent.tokenMint),
                amount: parseTokenAmount(intent.amount, intent.decimals),
                decimals: intent.decimals,
                createAta: effectiveCreateAta,
                sourceTokenAccount: effectiveSource,
                priorityFee,
                computeUnitLimit,
              })
            : await _buildTransferTx({
                sender,
                recipient: recipientPk,
                lamports: parseTokenAmount(intent.amount, SOL_DECIMALS),
                priorityFee,
                computeUnitLimit,
              });

          const result = await _simulateTransaction(connection, tx);
          if (cancelled) return;

          if (result.success) {
            // Pass the ACTUAL instructions so the contract/approval rows are
            // derived rather than hardcoded PASS.
            // An uninspectable transaction yields NO instructions, which
            // checkInstructions reports as inconclusive — never as a pass.
            const message = tx.message as unknown as
              | {
                  compiledInstructions?: {programIdIndex: number; data: Uint8Array}[];
                  staticAccountKeys?: {toBase58: () => string}[];
                }
              | undefined;
            const staticKeys = message?.staticAccountKeys;
            const inspectable = (message?.compiledInstructions ?? []).map(i => ({
              programId: staticKeys?.[i.programIdIndex]?.toBase58() ?? '',
              data: i.data,
            }));
            const checks = await _deriveTransferChecks(recipientPk, inspectable);
            if (cancelled) return;

            setSimState({kind: 'ready', checks, delta, createAta: effectiveCreateAta});
          } else {
            if (cancelled) return;
            const reason =
              result.error?.action ?? result.error?.message ?? 'Simulation failed';
            setSimState({kind: 'failed', reason});
          }
        } catch (err) {
          if (cancelled) return;
          setSimState(failedFor(err));
        }
      } else {
        // Modules absent (test/stub env only) — set ready with best-effort delta.
        // NOTE: this branch is intentionally unreachable in production because the
        // modulesLoaded && !publicKey guard above handles an empty source address.
        if (cancelled) return;
        try {
          setSimState({kind: 'ready', checks: [], delta: deltaFor(intent, intent.createAta), createAta: intent.createAta});
        } catch (err) {
          setSimState(failedFor(err));
        }
      }
    };

    run().catch(() => {
      // run() handles its own errors internally and sets state; this catch is
      // a safety net so the unhandled-rejection linter rule doesn't fire.
    });
    return () => {
      cancelled = true;
    };
  }, [retryCount]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Debounced handlers — cardinal rule #6: 500ms tap guard ──────────────────
  const handleContinue = () => {
    const now = Date.now();
    if (now - lastTapRef.current < 500) return;
    // carried Minor (d): stamp only a tap that advances — a tap refused by the state check must not swallow the next one
    if (typeof simState !== 'object' || simState.kind !== 'ready') return;
    lastTapRef.current = now;
    onContinue({...intent, createAta: simState.createAta});
  };

  const handleContinueAnyway = () => {
    const now = Date.now();
    if (now - lastTapRef.current < 500) return;
    lastTapRef.current = now;
    onContinue({...intent, createAta: resolvedCreateAta});
  };

  const handleRetry = () => {
    const now = Date.now();
    if (now - lastTapRef.current < 500) return;
    lastTapRef.current = now;
    setRetryCount(c => c + 1);
  };

  const isSimulating = simState === 'simulating';
  // m2: #19's account read differed from #12's — the fee #20 will show is not #12's, so say so in the failed state too
  // ("Continue anyway" hands on resolvedCreateAta). Not for an unusable fee: there is no fee to compare.
  const failedNote =
    typeof simState === 'object' && simState.kind === 'failed' && !simState.feeInvalid && intent.tokenMint !== 'native' && resolvedCreateAta !== intent.createAta
      ? resolvedCreateAta
        ? FEE_NOTE_ACCOUNT_NEW
        : FEE_NOTE_ACCOUNT_EXISTS
      : null;

  // ── Eyebrow text ──────────────────────────────────────────────────────────
  const eyebrowContent = (() => {
    if (isSimulating) {
      return (
        <View className="flex-row items-center gap-1 mb-2">
          <ActivityIndicator size="small" color={intent.mode === 'shielded' ? '#5BE3C2' : '#B084FC'} style={{transform: [{scale: 0.7}]}} />
          <Text variant="caption" className={accentText}>
            {intent.mode === 'shielded'
              ? 'Simulating the private transfer'
              : `Simulating on ${CHAIN.short} RPC`}
          </Text>
        </View>
      );
    }
    if (typeof simState === 'object' && simState.kind === 'ready') {
      return (
        <View className="flex-row items-center gap-1 mb-2">
          <Check size={12} color="#3FD68B" strokeWidth={2.5} />
          <Text variant="caption" className="text-success">
            {intent.mode === 'shielded' ? 'Private simulation passed' : 'Simulation passed'}
          </Text>
        </View>
      );
    }
    if (typeof simState === 'object' && simState.kind === 'failed') {
      return (
        <View className="flex-row items-center gap-1 mb-2">
          <AlertTriangle size={12} color="#FF5C6A" strokeWidth={2} />
          <Text variant="caption" className="text-danger">
            {simState.reason}
          </Text>
        </View>
      );
    }
    return null;
  })();

  // ── Shielded badge for top bar ────────────────────────────────────────────
  const titleContent =
    intent.mode === 'shielded' ? (
      <View className="flex-row items-center gap-2 flex-1 ml-1">
        <Text variant="overline" className="text-accent-shielded">
          Private
        </Text>
        <Text variant="h2">Review</Text>
      </View>
    ) : (
      <Text variant="h2" className="ml-1 flex-1">
        Review transfer
      </Text>
    );

  return (
    <SafeAreaView edges={['top', 'bottom', 'left', 'right']} className="flex-1 bg-bg-base">
      {/* Top bar */}
      <View className="flex-row items-center px-4 py-3 min-h-touch-min">
        <Pressable
          onPress={onCancel}
          accessibilityRole="button"
          accessibilityLabel="Back"
          className="w-12 h-12 items-center justify-center -ml-2">
          <ArrowLeft size={22} color="#A8ACB5" strokeWidth={1.75} />
        </Pressable>
        {titleContent}
        <View className="px-2 py-1 rounded-pill bg-bg-surface-2">
          <Text variant="caption" className="text-fg-tertiary">
            3 of 4
          </Text>
        </View>
      </View>

      <ScrollView
        className="flex-1"
        contentContainerClassName="px-5 pb-6 gap-3"
        showsVerticalScrollIndicator={false}>

        {/* Intent card */}
        <Card padding="p-4">
          {eyebrowContent}
          <View className="flex-row items-center gap-2 flex-wrap">
            <Text variant="body-lg" numeral className="text-fg-primary font-geist-semibold">
              {intent.amount} {intent.tokenSymbol}
            </Text>
            <Text variant="body-sm" mono className="text-fg-tertiary">
              →
            </Text>
            <Text variant="body-sm" mono className="text-fg-secondary">
              {shortAccountAddress(intent.recipient)}
            </Text>
          </View>
          <Text variant="caption" className="text-fg-tertiary mt-2" testID="tx-simulate-from">
            {fromLine(intent.from.label, shortAccountAddress(intent.from.address), intent.from.isMain)}
          </Text>
        </Card>

        {/* State-specific content */}
        {isSimulating ? (
          <>
            {/* Skeleton card 1 */}
            <Card padding="p-4" className="gap-3">
              <View className="h-3 rounded-md bg-bg-surface-3 w-1/3 opacity-60" />
              <View className="h-3 rounded-md bg-bg-surface-3 w-full opacity-40" />
              <View className="h-3 rounded-md bg-bg-surface-3 w-2/3 opacity-40" />
              <View className="h-3 rounded-md bg-bg-surface-3 w-full opacity-40" />
            </Card>

            {/* Skeleton card 2 */}
            <Card padding="p-4" className="gap-3">
              <View className="h-3 rounded-md bg-bg-surface-3 w-1/3 opacity-60" />
              <View className="h-3 rounded-md bg-bg-surface-3 w-1/2 opacity-40" />
            </Card>
          </>
        ) : typeof simState === 'object' && simState.kind === 'ready' ? (
          <>
            {/* Check card */}
            <Card padding="p-4">
              <Text variant="overline" className="mb-3">
                What this transaction does
              </Text>
              {simState.checks.length === 0 ? (
                <View className="flex-row items-center gap-2 py-1">
                  <Info size={14} color="#A8ACB5" strokeWidth={1.75} />
                  <Text variant="body-sm" className="text-fg-tertiary">
                    No checks available
                  </Text>
                </View>
              ) : (
                simState.checks.map((check, idx) => (
                  <CheckRow key={idx} check={check} isFirst={idx === 0} />
                ))
              )}
            </Card>

            {/* Balance delta card */}
            <Card padding="p-4">
              <Text variant="overline" className="mb-3">
                Balance delta
              </Text>
              <DeltaRow label="Sending" value={`− ${simState.delta.sending}`} negative />
              <DeltaRow label="Network fee" value={`− ${simState.delta.fee}`} negative testID="tx-simulate-fee" />
              <DeltaRow label="Priority" value={TIER_LABEL[intent.priorityLevel]} testID="tx-simulate-priority" />
              {simState.delta.rent !== null ? (
                <DeltaRow label={FEE_ROW_RENT} value={`− ${simState.delta.rent}`} negative testID="tx-simulate-rent" />
              ) : null}
              {simState.delta.markup !== null ? (
                <DeltaRow label={FEE_ROW_MARKUP} value={`− ${simState.delta.markup}`} negative testID="tx-simulate-markup" />
              ) : null}
              {simState.delta.note !== null ? (
                <Text variant="caption" className="text-warning mt-1" testID="tx-simulate-fee-note">
                  {simState.delta.note}
                </Text>
              ) : null}
              {/* Divider */}
              <View className="border-t border-bg-surface-3 my-2" />
              <DeltaRow label="After" value={simState.delta.after} positive testID="tx-simulate-after" />
            </Card>
          </>
        ) : typeof simState === 'object' && simState.kind === 'failed' ? (
          /* No cards in the failed state — the sticky bar below handles CTAs; m2: the fee-differs note when it applies */
          failedNote !== null ? (
            <Text variant="caption" className="text-warning" testID="tx-simulate-fee-note">
              {failedNote}
            </Text>
          ) : null
        ) : null}
      </ScrollView>

      {/* Sticky CTA bar */}
      <View className="px-6 pb-8 pt-2 bg-bg-base border-t border-bg-surface-2 gap-3">
        {isSimulating ? (
          <>
            <Button label="Simulating…" variant="primary" disabled onPress={() => {}} testID="tx-simulate-continue" />
            <Button label="Cancel" variant="tertiary" onPress={onCancel} testID="tx-simulate-cancel" />
          </>
        ) : typeof simState === 'object' && simState.kind === 'ready' ? (
          <>
            <Pressable
              onPress={handleContinue}
              accessibilityRole="button"
              accessibilityLabel="Continue to confirm"
              testID="tx-simulate-continue"
              className={cn(
                'min-h-touch-rec rounded-pill items-center justify-center flex-row gap-2',
                intent.mode === 'shielded'
                  ? 'bg-accent-shielded active:opacity-90'
                  : 'bg-accent-transparent active:opacity-90',
              )}>
              <ArrowRight
                size={18}
                color="#0A0A0A"
                strokeWidth={2}
              />
              <Text variant="body-lg" className="font-geist-semibold text-bg-base">
                Continue to confirm
              </Text>
            </Pressable>
            <Button label="Cancel" variant="tertiary" onPress={onCancel} testID="tx-simulate-cancel" />
          </>
        ) : typeof simState === 'object' && simState.kind === 'failed' && simState.feeInvalid ? (
          /* m3: an unusable carried fee — Retry would repeat it and #20 would refuse it: only Cancel */
          <Button label="Cancel" variant="primary" onPress={onCancel} testID="tx-simulate-cancel" />
        ) : typeof simState === 'object' && simState.kind === 'failed' ? (
          <>
            <Button
              label="Retry"
              variant="primary"
              loading={false}
              onPress={handleRetry}
              testID="tx-simulate-retry"
            />
            <Pressable
              onPress={handleContinueAnyway}
              accessibilityRole="button"
              accessibilityLabel="Continue anyway"
              testID="tx-simulate-continue"
              className="min-h-touch-rec rounded-pill items-center justify-center bg-bg-surface-2 active:opacity-90">
              <Text variant="body-lg" className="font-geist-semibold text-warning">
                Continue anyway
              </Text>
            </Pressable>
            <Button label="Cancel" variant="tertiary" onPress={onCancel} testID="tx-simulate-cancel" />
          </>
        ) : null}
      </View>
    </SafeAreaView>
  );
}

// ── Check row sub-component ───────────────────────────────────────────────────

interface CheckRowProps {
  check: TransferCheck;
  isFirst: boolean;
}

function CheckRow({check, isFirst}: CheckRowProps) {
  const iconColor =
    check.status === 'ok' ? '#3FD68B' : check.status === 'warn' ? '#F5A623' : '#FF5C6A';
  const iconBgClass =
    check.status === 'ok'
      ? 'bg-[rgba(63,214,139,0.16)]'
      : check.status === 'warn'
      ? 'bg-[rgba(245,166,35,0.16)]'
      : 'bg-[rgba(255,92,106,0.16)]';
  const badgeTextClass =
    check.status === 'ok'
      ? 'text-success'
      : check.status === 'warn'
      ? 'text-warning'
      : 'text-danger';
  const badge = check.status === 'ok' ? 'PASS' : check.status === 'warn' ? 'CHECK' : 'FAIL';
  const Icon = check.status === 'ok' ? Check : check.status === 'warn' ? Info : AlertTriangle;

  return (
    <View
      className={cn(
        'flex-row items-start gap-3 py-3',
        !isFirst && 'border-t border-bg-surface-2',
      )}>
      <View
        className={cn(
          'w-7 h-7 rounded-full items-center justify-center mt-0.5 flex-shrink-0',
          iconBgClass,
        )}>
        <Icon size={14} color={iconColor} strokeWidth={2} />
      </View>
      <View className="flex-1 gap-0.5">
        <Text variant="body-sm" className="text-fg-primary">
          {check.title}
        </Text>
        <Text variant="caption" mono className="text-fg-tertiary">
          {check.meta}
        </Text>
      </View>
      <View className="flex-shrink-0 pt-0.5">
        <Text variant="caption" className={cn('font-geist-semibold', badgeTextClass)}>
          {badge}
        </Text>
      </View>
    </View>
  );
}

// ── Delta row sub-component ───────────────────────────────────────────────────

interface DeltaRowProps {
  label: string;
  value: string;
  negative?: boolean;
  positive?: boolean;
  testID?: string;
}

function DeltaRow({label, value, negative, positive, testID}: DeltaRowProps) {
  const valueClass = negative ? 'text-danger' : positive ? 'text-success' : 'text-fg-primary';
  return (
    <View className="flex-row items-center justify-between py-1">
      <Text variant="body-sm" className="text-fg-secondary">
        {label}
      </Text>
      <Text variant="body-sm" numeral className={cn('font-geist-semibold', valueClass)} testID={testID}>
        {value}
      </Text>
    </View>
  );
}
