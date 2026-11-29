import React, {useState, useCallback, useEffect, useMemo, useRef} from 'react';
import {
  View,
  TextInput,
  Pressable,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
  AccessibilityInfo,
} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import {useNavigation} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {
  ArrowLeft,
  ChevronDown,
  ScanLine,
  ClipboardPaste,
  X,
  AlertTriangle,
  Check,
  Lock,
  BookUser,
} from 'lucide-react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import {Text} from '../../components/ui';
import {TokenLogo} from '../../components/TokenLogo';
import {validateRecipientInput} from '../../utils/validateAddress';
import {parseTokenAmount, formatTokenAmount} from '../../utils/parseTokenAmount';
import {useAccountList, useRefreshAccounts, useSelectedAccount} from '../../hooks/useSelectedAccount';
import {NO_PUBLIC_DATA, useAccountPublicData} from '../../hooks/useAccountPublicData';
import {LINK_TAP_AGAIN, LINK_WARNING_BODY, LINK_WARNING_TITLE, SEND_BALANCE_CHECKING, SEND_BALANCE_RETRY, SEND_BALANCE_STALE, VALUE_UNKNOWN} from '../../copy/accounts';
import {forceSync} from '../../modules/backgroundSync/backgroundSyncModule';
import {linkedParticipants, linkingWarningApplies} from '../../modules/accounts/linking';
import {addressBook} from '../../modules/addressBook/addressBookModule';
import type {Contact} from '../../modules/addressBook/types';
import {formatAddress} from '../../utils/formatAddress';
import {awaitContactSelection} from '../../modules/session/pendingContactSelect';
import type {RootStackParamList} from '../../types/navigation';
import {NOC_MINT, NOC_DECIMALS} from '../../constants/programs';
import {cn} from '../../utils/cn';
import {TokenPickerSheet} from '../../components/TokenPickerSheet';
import {useSendFeeQuote} from '../../hooks/useSendFeeQuote';
import {useTransferMarkupLamports} from '../../hooks/useTransferMarkupLamports';
import {sendFeeFor, type SendFee} from '../../modules/solana/sendFee';
import {FEE_ESTIMATING, FEE_NEEDS_RECIPIENT, FEE_RETRY, FEE_ROW_MARKUP, FEE_ROW_RENT, SEND_SHORT_FEE_UNKNOWN, TIER_LABEL, belowMinimumLine, feeShortLine, solAmount} from '../../copy/sendFee';
import type {PriorityLevel} from '../../../core/solana/priorityFee';

// send-fee-truth (owner 2026-11-28): no fee table here. Each speed's price and the chain's rent minimums are
// read once when #12 opens (useSendFeeQuote); the fee is sendFeeFor(…) — the arithmetic of the transaction
// that is signed — and the chosen price, the Noctura fee shown and the rent read travel in the intent.
// A figure that is not known yet is "—", never a number.
const SPEEDS: readonly PriorityLevel[] = ['normal', 'fast', 'urgent'];

const SOL_DECIMALS = 9;
const SOL_MINT = 'native';

interface TokenInfo {
  mint: string;
  symbol: string;
  name: string;
  decimals: number;
  logoUri?: string;
}

const SOL_TOKEN: TokenInfo = {mint: SOL_MINT, symbol: 'SOL', name: 'Solana', decimals: SOL_DECIMALS};

export interface SendScreenProps {
  onReview: (intent: import('../../types/transfer').TransferIntent) => void;
  onBack?: () => void;
  initialMint?: string;
}

/**
 * #12 Send — input form only.
 *
 * Collects token, recipient, amount, priority; validates; then calls
 * onReview(intent) to hand off to TxSimulateScreen (#19) → TxConfirmScreen (#20).
 *
 * Visual states implemented:
 *   - idle (empty form)
 *   - invalid-recipient (red border + helper)
 *   - insufficient-balance (red amount + helper)
 *   - fee-estimating / fee-unavailable / fee-needs-recipient / fee-short / below-minimum (send-fee-truth)
 *
 * Deferred (separate migrations):
 *   - Shielded variant (#12.2 — privacy meter + ZK fee row)
 *   - First-time recipient banner + checksum highlight
 *   - QR scanner integration (#14 still placeholder)
 *   - Bottom-sheet token picker (TokenPickerSheet)
 */
export function SendScreen({onReview, onBack, initialMint}: SendScreenProps) {
  // M1d (spec §3.3, Review Focus 2): the source is the account selected when #12 OPENS — captured
  // once; a later selection change never moves this Send. Its balances are that account's own.
  const liveSelected = useSelectedAccount();
  const [source, setSource] = useState(liveSelected);
  // review m2: an account not known yet on the first render is captured when it first resolves —
  // only a null source is ever replaced, so a captured one never moves
  useEffect(() => {
    if (source === null && liveSelected !== null) {
      setSource(liveSelected);
    }
  }, [source, liveSelected]);
  // review r1 m6: re-read the registry once as #12 opens — a reservation made since is in the seed set
  const refreshAccountList = useRefreshAccounts();
  useEffect(() => {
    refreshAccountList();
  }, [refreshAccountList]);
  const {data: publicData, refetch: refetchPublic} = useAccountPublicData(source);
  const publicReady = publicData.status === 'ready';
  // owner 2A (2026-11-22): a failed read shows "tap to retry", never a figure; one read in flight at a time
  // (review 2A m2: the row says "Checking balance…" while it runs, so a tap is never silent).
  // post-M1d R4: the MAIN account's figures are walletStore's — its retry is the main sync (refetch is a
  // no-op for main). post-M1d §7 (final review m2): the in-flight flag belongs to ONE source account — a
  // read started for one source can neither block nor later reset another's (as History's m5). The source
  // moves only null → account and no retry row exists while it is null, so today the guard cannot bite;
  // it is kept so a future source change cannot inherit a stale flag.
  const retryingRef = useRef(false);
  const [retrying, setRetrying] = useState(false);
  const generationRef = useRef(0);
  const sourceAddress = source?.address ?? null;
  useEffect(() => {
    generationRef.current += 1;
    retryingRef.current = false;
    setRetrying(false);
  }, [sourceAddress]);
  const refetchPublicRef = useRef(refetchPublic);
  refetchPublicRef.current = refetchPublic;
  const sourceIsMain = source?.isMain ?? null;
  const retryPublic = useCallback(() => {
    if (retryingRef.current || sourceIsMain === null) return;
    retryingRef.current = true;
    setRetrying(true);
    const generation = generationRef.current;
    const read: Promise<boolean> = sourceIsMain
      ? forceSync().then(
          r => r.success,
          () => false,
        )
      : refetchPublicRef.current();
    read
      .catch(() => false)
      .finally(() => {
        if (generation !== generationRef.current) return;
        retryingRef.current = false;
        setRetrying(false);
      });
  }, [sourceIsMain]);
  const {solBalance, nocBalance, tokenBalances} = publicData.status === 'ready' ? publicData : NO_PUBLIC_DATA;
  // final review m3: while stale, the last read's token LIST (labels only) stays, so a selected USDC / TEST
  // does not fall back to SOL; its balance is still refused (publicReady gates MAX, short-by and the CTA).
  const storeTokens =
    publicData.status === 'ready' || publicData.status === 'stale' ? publicData.tokens : NO_PUBLIC_DATA.tokens;
  const rootNav = useNavigation<NativeStackNavigationProp<RootStackParamList>>();

  // Default token list: ALWAYS include SOL + NOC even if not in the dynamic
  // storeTokens array. Matches Dashboard's default-tokens pattern — primary
  // native + wallet's own token always pinned. Other SPL tokens (USDC, BONK,
  // etc.) appear when actually held on-chain.
  const availableTokens: TokenInfo[] = useMemo(() => {
    const splTokens: TokenInfo[] = storeTokens.map(t => ({
      mint: t.mint,
      symbol: t.symbol,
      name: t.name,
      decimals: t.decimals,
      logoUri: t.logoUri,
    }));
    const hasNoc = splTokens.some(t => t.mint === NOC_MINT);
    if (!hasNoc) {
      splTokens.unshift({
        mint: NOC_MINT,
        symbol: 'NOC',
        name: 'Noctura',
        decimals: NOC_DECIMALS,
      });
    }
    return [SOL_TOKEN, ...splTokens];
  }, [storeTokens]);

  // Debounce ref — cardinal rule #6: 500ms minimum on send/sign buttons
  const lastTapRef = useRef(0);

  const [recipient, setRecipient] = useState('');
  const [recipientError, setRecipientError] = useState('');
  const [suggestions, setSuggestions] = useState<Contact[]>([]);
  const [selectedMint, setSelectedMint] = useState(initialMint ?? SOL_MINT);
  const [amount, setAmount] = useState('');
  const [amountIsMax, setAmountIsMax] = useState(false);
  const [priorityLevel, setPriorityLevel] = useState<PriorityLevel>('normal');
  const [pickerVisible, setPickerVisible] = useState(false);

  const selectedToken = useMemo(
    () => availableTokens.find(t => t.mint === selectedMint) ?? SOL_TOKEN,
    [availableTokens, selectedMint],
  );

  const selectedBalance = useMemo<bigint>(() => {
    if (selectedMint === SOL_MINT) {
      try {
        return BigInt(solBalance);
      } catch {
        return 0n;
      }
    }
    const raw = tokenBalances[selectedMint] ?? '0';
    try {
      return BigInt(raw);
    } catch {
      return 0n;
    }
  }, [selectedMint, solBalance, tokenBalances]);

  // M1d (spec §4.4, M1 spec §10 C2): both ends accounts of this seed, different, one an exit (or a
  // pending exit, plan A2) → the warning, and the CTA needs a second tap. Local only, no request.
  const accountList = useAccountList();
  const [linkAck, setLinkAck] = useState(false);
  const recipientAddress = useMemo(() => {
    if (!recipient.trim()) return null;
    const v = validateRecipientInput(recipient);
    return v.type === 'solana' || v.type === 'solana_pay' ? (v.address ?? null) : null;
  }, [recipient]);
  const {quote, retry: retryQuote} = useSendFeeQuote(selectedMint, recipientAddress);
  const markupLamports = useTransferMarkupLamports();
  const quotePrices = quote.status === 'ready' ? quote.prices : null;
  const quoteCreateAta = quote.status === 'ready' ? quote.createAta : false;
  // R2: null only on a SOL send whose token-rent read was unusable — it is never used there, and travels as '0'
  const tokenAccountRent = quote.status === 'ready' ? String(quote.rent.tokenAccount ?? 0) : '0';
  const minimumBalance = quote.status === 'ready' ? BigInt(quote.rent.account) : null;
  // every speed's fee for THIS token and recipient; null while an input is unknown or a value is unusable
  const tierFees = useMemo<Record<PriorityLevel, SendFee> | null>(() => {
    if (quotePrices === null) return null;
    const one = (level: PriorityLevel): SendFee =>
      sendFeeFor({
        tokenMint: selectedMint,
        createAta: quoteCreateAta,
        priorityLevel: level,
        priorityFeeMicroLamports: quotePrices[level],
        markupLamports: markupLamports.toString(),
        tokenAccountRentLamports: tokenAccountRent,
      });
    try {
      return {normal: one('normal'), fast: one('fast'), urgent: one('urgent')};
    } catch {
      return null; // SendFeeError: shown as unavailable below
    }
  }, [quotePrices, tokenAccountRent, quoteCreateAta, selectedMint, markupLamports]);
  const selectedFee = tierFees !== null ? tierFees[priorityLevel] : null;
  // the price that goes into the intent — null exactly when selectedFee is
  const reviewPrice = quotePrices !== null ? quotePrices[priorityLevel] : null;
  const linkWarn =
    source !== null && accountList !== null && linkingWarningApplies(accountList.seed, source.address, recipientAddress);
  const handleAmountChange = useCallback((text: string) => {
    setAmountIsMax(false);
    setAmount(text);
    setLinkAck(false);
  }, []);

  // ── What this Send leaves in SOL (send-fee-truth D13) ───────────────────────────────────────────
  const parsedAmount = useMemo<bigint | null>(() => {
    if (!amount.trim()) return null;
    try {
      const parsed = parseTokenAmount(amount, selectedToken.decimals);
      return parsed > 0n ? parsed : null;
    } catch {
      return null;
    }
  }, [amount, selectedToken.decimals]);
  const solBalanceLamports = useMemo<bigint>(() => {
    try {
      return BigInt(solBalance);
    } catch {
      return 0n;
    }
  }, [solBalance]);
  const isSolSend = selectedMint === SOL_MINT;
  // review 2A I1: computed only from a balance that was actually read, and only from the fee that will be signed
  const known = publicReady && parsedAmount !== null;
  const solLeft = known && selectedFee !== null ? solBalanceLamports - (isSolSend ? parsedAmount : 0n) - selectedFee.totalLamports : null;
  const tokenShortBy = known && !isSolSend && parsedAmount > selectedBalance ? parsedAmount - selectedBalance : 0n;
  // SOL: short of amount + the exact total; with the fee still unknown, short of the amount alone
  const solShortBy = !known || !isSolSend ? 0n : solLeft !== null ? (solLeft < 0n ? -solLeft : 0n) : parsedAmount > selectedBalance ? parsedAmount - selectedBalance : 0n;
  const shortBy = isSolSend ? solShortBy : tokenShortBy;
  const insufficientBalance = shortBy > 0n;
  // a token send that the token balance covers and the SOL balance does not (M7)
  const feeShortBy = !isSolSend && tokenShortBy === 0n && solLeft !== null && solLeft < 0n ? -solLeft : 0n;
  // the network refuses a send that takes a rent-exempt account to 1…(minimum − 1) lamports; an account
  // already under the minimum may keep spending down
  const belowMinimum =
    solLeft !== null && minimumBalance !== null && solLeft > 0n && solLeft < minimumBalance && solBalanceLamports >= minimumBalance;

  // the SOL amount MAX means right now: everything but the exact total; null while it cannot be known
  const maxSolAmount = isSolSend && publicReady && selectedFee !== null ? selectedBalance - selectedFee.totalLamports : null;

  const handleMaxAmount = useCallback(() => {
    // review 2A I1: an unknown balance (loading, failed) never fills the amount with a made-up 0
    if (!publicReady) return;
    if (selectedMint === SOL_MINT) {
      // send-fee-truth: MAX is computed only from the fee that will be signed — unknown fee, no MAX
      if (maxSolAmount === null) return;
      setLinkAck(false);
      setAmountIsMax(true);
      setAmount(formatTokenAmount(maxSolAmount > 0n ? maxSolAmount : 0n, SOL_DECIMALS));
    } else {
      setLinkAck(false);
      setAmountIsMax(false);
      setAmount(formatTokenAmount(selectedBalance, selectedToken.decimals));
    }
  }, [publicReady, selectedMint, selectedBalance, selectedToken.decimals, maxSolAmount]);

  // D12 (owner 2026-11-28): after MAX the amount follows the exact total — a speed change, a markup change
  // or a new balance recomputes it, so MAX never leaves a remainder the network refuses. A manual edit,
  // a token change or a Pay-URI amount ends it.
  useEffect(() => {
    if (!amountIsMax || maxSolAmount === null) return;
    const next = formatTokenAmount(maxSolAmount > 0n ? maxSolAmount : 0n, SOL_DECIMALS);
    if (next !== amount) {
      setAmount(next);
      setLinkAck(false); // review r1 m5: a changed amount needs its own second tap
    }
  }, [amountIsMax, maxSolAmount, amount]);

  const handleRecipientChange = useCallback(
    (text: string) => {
      setLinkAck(false);
      setRecipient(text);
      if (recipientError) setRecipientError('');
      if (text.trim().length >= 1) {
        try {
          const matches = addressBook.findByName(text).slice(0, 3);
          setSuggestions(matches);
        } catch {
          setSuggestions([]);
        }
      } else {
        setSuggestions([]);
      }
    },
    [recipientError],
  );

  const handleSelectSuggestion = useCallback((contact: Contact) => {
    setLinkAck(false);
    setRecipient(contact.address);
    setSuggestions([]);
    setRecipientError('');
  }, []);

  const handleRecipientBlur = useCallback(() => {
    if (!recipient) {
      setRecipientError('');
      return;
    }
    const result = validateRecipientInput(recipient);
    if (result.type === 'invalid' || result.type === 'non_solana') {
      setRecipientError(result.error ?? 'Invalid recipient address');
    } else if (result.type === 'shielded') {
      setRecipientError('Use a private transfer for private addresses');
    } else {
      setRecipientError('');
      if (result.type === 'solana_pay' && result.address) {
        setLinkAck(false);
        setRecipient(result.address);
        if (result.amount) {
          setAmountIsMax(false);
          setAmount(result.amount);
        }
      }
    }
  }, [recipient]);

  const handlePaste = useCallback(async () => {
    try {
      const clip = await Clipboard.getString();
      if (clip) handleRecipientChange(clip.trim());
    } catch {
      // best-effort
    }
  }, [handleRecipientChange]);

  const handleClearRecipient = useCallback(() => {
    setLinkAck(false);
    setRecipient('');
    setRecipientError('');
    setSuggestions([]);
  }, []);

  const handleQrScan = useCallback(() => {
    rootNav.navigate('ScanModal');
  }, [rootNav]);

  const handleOpenAddressBook = useCallback(async () => {
    const promise = awaitContactSelection();
    rootNav.navigate('AddressBookModal');
    const contact = await promise;
    if (contact) {
      handleRecipientChange(contact.address);
    }
  }, [rootNav, handleRecipientChange]);

  const canReview = useMemo(() => {
    if (source === null || !publicReady || selectedFee === null) return false;
    if (!recipient.trim() || parsedAmount === null) return false;
    if (insufficientBalance || feeShortBy > 0n || belowMinimum) return false;
    const validation = validateRecipientInput(recipient);
    if (validation.type === 'invalid' || validation.type === 'non_solana' || validation.type === 'shielded') {
      return false;
    }
    return true;
  }, [source, publicReady, selectedFee, recipient, parsedAmount, insufficientBalance, feeShortBy, belowMinimum]);

  const handleReview = useCallback(() => {
    const now = Date.now();
    if (now - lastTapRef.current < 500) return;
    lastTapRef.current = now;
    if (!canReview || source === null || reviewPrice === null) return;
    // M1d (spec §4.4): the first tap only acknowledges the warning; the second one goes on to #19
    if (linkWarn && !linkAck) {
      setLinkAck(true);
      // re-review N2: announced once, here — a live region on the CTA would read every amount keystroke
      AccessibilityInfo.announceForAccessibility(LINK_TAP_AGAIN);
      return;
    }
    // review M1: #12 stays mounted under #19 — every later attempt needs its own second tap
    setLinkAck(false);
    onReview({
      mode: 'transparent',
      recipient,
      amount,
      tokenMint: selectedMint,
      tokenSymbol: selectedToken.symbol,
      decimals: selectedToken.decimals,
      priorityLevel,
      // send-fee-truth: read when #12 opened and shown above — #19 simulates with them, #21 signs with them
      priorityFeeMicroLamports: reviewPrice,
      markupLamports: markupLamports.toString(),
      tokenAccountRentLamports: tokenAccountRent,
      createAta: selectedMint !== SOL_MINT && quoteCreateAta,
      from: {scheme: source.scheme, address: source.address, label: source.label, isMain: source.isMain},
      sourceBalances: {solBalance, tokenBalances},
      // post-M1d §4: the accounts this Send links, from the same registry read that showed the warning
      linksAccounts: accountList !== null ? linkedParticipants(accountList.seed, source.address, recipientAddress) : [],
    });
  }, [canReview, linkWarn, linkAck, source, recipient, amount, selectedMint, selectedToken.symbol, selectedToken.decimals, priorityLevel, onReview, solBalance, tokenBalances, accountList, recipientAddress, reviewPrice, tokenAccountRent, markupLamports, quoteCreateAta]);

  const maxEnabled = publicReady && !(isSolSend && maxSolAmount === null);

  const validation = recipient ? validateRecipientInput(recipient) : null;
  const validRecipient =
    validation !== null &&
    validation.type !== 'invalid' &&
    validation.type !== 'non_solana' &&
    validation.type !== 'shielded';

  return (
    <SafeAreaView
      edges={['top', 'left', 'right']}
      className="flex-1 bg-bg-base">
      {/* Top bar */}
      <View className="flex-row items-center px-4 py-3 min-h-touch-min">
        <Pressable
          onPress={onBack}
          accessibilityRole="button"
          accessibilityLabel="Back"
          className="w-12 h-12 items-center justify-center -ml-2">
          <ArrowLeft size={22} color="#A8ACB5" strokeWidth={1.75} />
        </Pressable>
        <Text variant="h1" className="ml-1 flex-1">
          Send
        </Text>
      </View>

      <KeyboardAvoidingView
        className="flex-1"
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView
          className="flex-1"
          contentContainerClassName="px-5 pb-6"
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}>
          {/* Token picker */}
          <View className="mb-4">
            <Text variant="overline" className="mb-2">
              Token
            </Text>
            <Pressable
              onPress={() => setPickerVisible(true)}
              accessibilityRole="button"
              accessibilityLabel={`Token ${selectedToken.symbol}, tap to change`}
              testID="token-picker"
              className="flex-row items-center gap-3 p-4 rounded-md bg-bg-surface-1 border border-bg-surface-3 active:bg-bg-surface-2">
              <TokenLogo symbol={selectedToken.symbol} isNoc={selectedToken.mint === NOC_MINT} logoUri={selectedToken.logoUri} />
              <Text variant="body-lg" className="flex-1 text-fg-primary">
                {selectedToken.symbol}
              </Text>
              <ChevronDown size={18} color="#A8ACB5" strokeWidth={1.75} />
            </Pressable>
          </View>

          {/* Recipient */}
          <View className="mb-4">
            <Text
              variant="overline"
              className={cn('mb-2', recipientError && 'text-danger')}>
              Recipient
            </Text>
            <View
              className={cn(
                'rounded-md border bg-bg-surface-1 p-4 gap-2',
                recipientError && 'border-danger',
                !recipientError && validRecipient && 'border-success',
                !recipientError && !validRecipient && 'border-bg-surface-3',
              )}>
              <TextInput
                testID="recipient-input"
                value={recipient}
                onChangeText={handleRecipientChange}
                onBlur={handleRecipientBlur}
                placeholder="Solana address or .sol domain"
                placeholderTextColor="#6E727A"
                autoCapitalize="none"
                autoCorrect={false}
                spellCheck={false}
                accessibilityLabel="Recipient address"
                className="font-geist-mono text-body-sm text-fg-primary"
                style={{minHeight: 22}}
              />
              <View className="flex-row items-center gap-1">
                {recipient ? (
                  <Pressable
                    onPress={handleClearRecipient}
                    accessibilityRole="button"
                    accessibilityLabel="Clear"
                    className="w-9 h-9 items-center justify-center rounded-pill active:bg-bg-surface-2">
                    <X size={18} color="#A8ACB5" strokeWidth={1.75} />
                  </Pressable>
                ) : (
                  <Pressable
                    onPress={handlePaste}
                    accessibilityRole="button"
                    accessibilityLabel="Paste"
                    className="w-9 h-9 items-center justify-center rounded-pill active:bg-bg-surface-2">
                    <ClipboardPaste size={18} color="#A8ACB5" strokeWidth={1.75} />
                  </Pressable>
                )}
                <Pressable
                  onPress={handleQrScan}
                  accessibilityRole="button"
                  accessibilityLabel="Scan QR"
                  testID="qr-scan-button"
                  className="w-9 h-9 items-center justify-center rounded-pill active:bg-bg-surface-2">
                  <ScanLine size={18} color="#A8ACB5" strokeWidth={1.75} />
                </Pressable>
                <Pressable
                  onPress={handleOpenAddressBook}
                  accessibilityRole="button"
                  accessibilityLabel="Address book"
                  testID="address-book-button"
                  className="w-9 h-9 items-center justify-center rounded-pill active:bg-bg-surface-2">
                  <BookUser size={18} color="#A8ACB5" strokeWidth={1.75} />
                </Pressable>
              </View>
            </View>
            {recipientError ? (
              <View className="flex-row items-center gap-2 mt-2">
                <AlertTriangle size={12} color="#FF5C6A" strokeWidth={2} />
                <Text variant="caption" className="text-danger flex-1">
                  {recipientError}
                </Text>
              </View>
            ) : validRecipient && recipient.length > 0 ? (
              <View className="flex-row items-center gap-2 mt-2">
                <Check size={12} color="#3FD68B" strokeWidth={2.5} />
                <Text variant="caption" className="text-success flex-1">
                  Valid address
                </Text>
              </View>
            ) : null}

            {/* Address book suggestions */}
            {suggestions.length > 0 ? (
              <View className="mt-2 rounded-md bg-bg-surface-1 border border-bg-surface-3 overflow-hidden">
                {suggestions.map(s => (
                  <Pressable
                    key={s.id}
                    onPress={() => handleSelectSuggestion(s)}
                    testID="address-suggestion"
                    className="px-4 py-3 active:bg-bg-surface-2 border-b border-bg-surface-3 last:border-b-0">
                    <Text variant="body-sm" className="text-fg-primary">
                      {s.name}
                    </Text>
                    <Text variant="caption" mono className="text-fg-tertiary mt-0.5">
                      {formatAddress(s.address)}
                    </Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
          </View>

          {linkWarn ? (
            <View
              className="rounded-md p-4 mb-4 bg-[rgba(242,181,59,0.10)] border-l-2 border-l-warning"
              testID="send-link-warning"
              accessibilityRole="alert"
              accessibilityLiveRegion="polite">
              <View className="flex-row items-center gap-2 mb-1">
                <AlertTriangle size={14} color="#F2B53B" strokeWidth={2} />
                <Text variant="body-sm" className="font-geist-semibold text-warning flex-1">
                  {LINK_WARNING_TITLE}
                </Text>
              </View>
              <Text variant="body-sm" className="text-fg-secondary">
                {LINK_WARNING_BODY}
              </Text>
            </View>
          ) : null}

          {/* Amount */}
          <View className="mb-4">
            <Text
              variant="overline"
              className={cn('mb-2', insufficientBalance && 'text-danger')}>
              Amount
            </Text>
            <View
              className={cn(
                'rounded-md border bg-bg-surface-1 p-4',
                insufficientBalance && 'border-danger',
                !insufficientBalance && 'border-bg-surface-3',
              )}>
              <View className="flex-row items-baseline gap-3">
                <TextInput
                  testID="amount-input"
                  value={amount}
                  onChangeText={handleAmountChange}
                  placeholder="0.000000"
                  placeholderTextColor="#6E727A"
                  keyboardType="decimal-pad"
                  accessibilityLabel="Amount"
                  className={cn(
                    'flex-1 font-geist text-balance-lg',
                    insufficientBalance ? 'text-danger' : 'text-fg-primary',
                  )}
                />
                <Pressable
                  onPress={handleMaxAmount}
                  disabled={!maxEnabled}
                  accessibilityRole="button"
                  accessibilityLabel="Max"
                  accessibilityState={{disabled: !maxEnabled}}
                  testID="max-button"
                  className={cn(
                    'px-3 py-1.5 rounded-pill bg-accent-transparent-tint active:opacity-80',
                    !maxEnabled && 'opacity-40', // review 2A re-review m1: a disabled MAX looks disabled
                  )}>
                  <Text
                    variant="overline"
                    className="text-accent-transparent">
                    MAX
                  </Text>
                </Pressable>
              </View>
              {publicData.status === 'error' || publicData.status === 'stale' ? (
                <Pressable
                  onPress={retryPublic}
                  disabled={retrying}
                  accessibilityRole="button"
                  accessibilityState={{disabled: retrying, busy: retrying}}
                  testID="send-balance-retry"
                  className="flex-row items-center mt-2"
                  hitSlop={8}>
                  <Text variant="body-sm" className="text-fg-secondary">
                    {retrying
                      ? SEND_BALANCE_CHECKING
                      : publicData.status === 'stale'
                        ? SEND_BALANCE_STALE // post-M1d §3.2: a stale figure is not usable for sending
                        : SEND_BALANCE_RETRY}
                  </Text>
                </Pressable>
              ) : (
                <View className="flex-row items-center mt-2">
                  <Text variant="body-sm" className="text-fg-secondary">
                    Available{' '}
                  </Text>
                  <Text variant="body-sm" numeral className="font-geist-semibold text-fg-primary" testID="send-available">
                    {publicReady ? formatTokenAmount(selectedBalance, selectedToken.decimals) : VALUE_UNKNOWN} {selectedToken.symbol}
                  </Text>
                </View>
              )}
            </View>
            {insufficientBalance ? (
              <View className="flex-row items-center gap-2 mt-2">
                <AlertTriangle size={12} color="#FF5C6A" strokeWidth={2} />
                {isSolSend && selectedFee === null ? (
                  // the fee is unknown: amount − balance would understate the shortfall by the fee — no figure
                  <Text variant="caption" className="text-danger flex-1" testID="send-short-no-figure">
                    {SEND_SHORT_FEE_UNKNOWN}
                  </Text>
                ) : (
                  <Text variant="caption" className="text-danger flex-1">
                    Insufficient balance — short by{' '}
                    <Text variant="caption" numeral className="text-danger">
                      {formatTokenAmount(shortBy, selectedToken.decimals)} {selectedToken.symbol}
                    </Text>
                  </Text>
                )}
              </View>
            ) : null}
            {feeShortBy > 0n ? (
              <View className="flex-row items-center gap-2 mt-2">
                <AlertTriangle size={12} color="#FF5C6A" strokeWidth={2} />
                <Text variant="caption" className="text-danger flex-1" testID="send-fee-short">
                  {feeShortLine(feeShortBy)}
                </Text>
              </View>
            ) : null}
            {belowMinimum && solLeft !== null && minimumBalance !== null ? (
              <View className="flex-row items-start gap-2 mt-2">
                <AlertTriangle size={12} color="#FF5C6A" strokeWidth={2} />
                <Text variant="caption" className="text-danger flex-1" testID="send-below-minimum">
                  {belowMinimumLine(solLeft, minimumBalance, isSolSend)}
                </Text>
              </View>
            ) : null}
          </View>

          {/* Priority chips */}
          <View className="mb-4">
            <Text variant="overline" className="mb-2">
              Speed · network fee
            </Text>
            <View className="flex-row gap-2">
              {SPEEDS.map(level => (
                <PriorityChip
                  key={level}
                  level={level}
                  label={TIER_LABEL[level]}
                  fee={tierFees !== null ? solAmount(tierFees[level].networkLamports) : VALUE_UNKNOWN}
                  active={priorityLevel === level}
                  onPress={() => setPriorityLevel(level)}
                />
              ))}
            </View>
          </View>

          {/* Fee card — send-fee-truth: only figures that will be signed or charged; otherwise a state, never a number */}
          <View className="rounded-md bg-bg-surface-1 border border-bg-surface-3 p-4 gap-2 mb-4">
            <View className="flex-row items-center justify-between">
              <Text variant="body-sm" className="text-fg-secondary">
                Network fee
              </Text>
              <Text variant="body-sm" numeral className="text-fg-primary" testID="send-fee-network">
                {selectedFee !== null ? solAmount(selectedFee.networkLamports) : quote.status === 'loading' ? FEE_ESTIMATING : VALUE_UNKNOWN}
              </Text>
            </View>
            {selectedFee !== null && selectedFee.rentLamports > 0n ? (
              <View className="flex-row items-center justify-between">
                <Text variant="body-sm" className="text-fg-secondary">
                  {FEE_ROW_RENT}
                </Text>
                <Text variant="body-sm" numeral className="text-fg-primary" testID="send-fee-rent">
                  {solAmount(selectedFee.rentLamports)}
                </Text>
              </View>
            ) : null}
            {selectedFee !== null && selectedFee.markupLamports > 0n ? (
              <View className="flex-row items-center justify-between">
                <Text variant="body-sm" className="text-fg-secondary">
                  {FEE_ROW_MARKUP}
                </Text>
                <Text variant="body-sm" numeral className="text-fg-primary" testID="send-fee-markup">
                  {solAmount(selectedFee.markupLamports)}
                </Text>
              </View>
            ) : null}
            {quote.status === 'needs-recipient' && !recipientError ? (
              <Text variant="caption" className="text-fg-tertiary" testID="send-fee-note">
                {FEE_NEEDS_RECIPIENT}
              </Text>
            ) : quote.status === 'error' || (quote.status === 'ready' && selectedFee === null) ? (
              <Pressable onPress={retryQuote} accessibilityRole="button" testID="send-fee-retry" hitSlop={8}>
                <Text variant="caption" className="text-fg-secondary">
                  {FEE_RETRY}
                </Text>
              </Pressable>
            ) : null}
          </View>
        </ScrollView>

        {/* Sticky CTA */}
        <View className="px-6 pb-8 pt-2 bg-bg-base border-t border-bg-surface-2">
          <Pressable
            onPress={handleReview}
            disabled={!canReview}
            accessibilityRole="button"
            testID="review-button"
            accessibilityLabel={linkWarn && linkAck ? LINK_TAP_AGAIN : `Send ${selectedToken.symbol}`}
            className={cn(
              'min-h-touch-rec rounded-pill items-center justify-center flex-row gap-2',
              canReview ? 'bg-accent-transparent active:opacity-90' : 'bg-bg-surface-3',
            )}>
            {!canReview && recipient && amount ? (
              <Lock
                size={18}
                color={canReview ? '#0A0A0A' : '#6E727A'}
                strokeWidth={2}
              />
            ) : null}
            <Text
              variant="body-lg"
              className={cn(
                'font-geist-semibold',
                canReview ? 'text-bg-base' : 'text-fg-disabled',
              )}>
              {linkWarn && linkAck
                ? LINK_TAP_AGAIN
                : amount.trim() && canReview
                  ? `Send ${amount} ${selectedToken.symbol}`
                  : `Send ${selectedToken.symbol}`}
            </Text>
          </Pressable>
        </View>
      </KeyboardAvoidingView>

      <TokenPickerSheet
        visible={pickerVisible}
        title="Select token"
        tokens={availableTokens}
        selectedMint={selectedMint}
        balances={{native: solBalance, [NOC_MINT]: nocBalance, ...tokenBalances}}
        balancesKnown={publicReady}
        onSelect={mint => {
          setSelectedMint(mint);
          setAmount('');
          setAmountIsMax(false);
          setLinkAck(false);
          setPickerVisible(false);
        }}
        onClose={() => setPickerVisible(false)}
      />
    </SafeAreaView>
  );
}

// ── Priority chip ──────────────────────────────────────────────────────────

interface PriorityChipProps {
  level: PriorityLevel;
  label: string;
  fee: string;
  active: boolean;
  onPress: () => void;
}

function PriorityChip({level, label, fee, active, onPress}: PriorityChipProps) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityState={{selected: active}}
      accessibilityLabel={fee === VALUE_UNKNOWN ? label : `${label}, network fee ${fee}`}
      testID={`send-chip-${level}`}
      className={cn(
        'flex-1 rounded-md p-3 border items-center gap-1',
        active
          ? 'bg-bg-surface-3 border-accent-transparent'
          : 'bg-bg-surface-1 border-bg-surface-3 active:bg-bg-surface-2',
      )}>
      <Text
        variant="body-sm"
        className={cn(
          'font-geist-semibold',
          active ? 'text-fg-primary' : 'text-fg-secondary',
        )}>
        {label}
      </Text>
      <Text variant="caption" numeral className="text-fg-tertiary" testID={`send-chip-fee-${level}`}>
        {fee}
      </Text>
    </Pressable>
  );
}
