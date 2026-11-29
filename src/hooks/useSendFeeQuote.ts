/**
 * send-fee-truth (owner 2026-11-28): what #12 must know to show what will be signed and charged.
 *  - the three tier prices, from ONE read made when #12 mounts (D1) — never refreshed under the user:
 *    the chosen one travels in the intent and is the price #21 signs;
 *  - the chain's two rent-exempt minimums (D11): a plain account's (the balance a send may not leave
 *    the account under) and a token account's (what creating the recipient's account costs). Read, not
 *    assumed: the constants in core are documented upper bounds and are used here only as ceilings;
 *  - for a token, whether the recipient's token account will be created (D4). Unknown until there is a
 *    valid recipient → 'needs-recipient'.
 * Every read belongs to ONE mounted #12 (final review I1): its query keys carry a per-mount id. D1 assumed the
 * Send modal unmounts on close, but Done on #21 navigates to the dashboard and leaves the old Send stack — and
 * its #12 — mounted underneath, so session-wide keys (gcTime 0 never fires while an observer lives) handed the
 * next Send the first Send's prices, rent and recipient-account answer. A new #12 now reads everything again.
 * A failed or implausible read is 'error' — never a default (D5). A read in flight is 'loading', also
 * after a retry. `quote` is a new object on every render: put its fields in a dependency list
 * (`prices` and `rent` are referentially stable while their read's result is).
 */
import {useCallback, useId} from 'react';
import {useQuery} from '@tanstack/react-query';
import {PublicKey} from '@solana/web3.js';
import {getConnection} from '../modules/solana/connection';
import {estimatePriorityFees} from '../modules/solana/priorityFee';
import {resolveCreateAta} from '../modules/solana/transactionBuilder';
import type {PriorityLevel} from '../../core/solana/priorityFee';
import {SYSTEM_ACCOUNT_RENT_LAMPORTS, TOKEN_ACCOUNT_RENT_LAMPORTS, TOKEN_ACCOUNT_SIZE} from '../../core/solana/transfer';
import {ACCOUNT_RENT_FLOOR_LAMPORTS, TOKEN_ACCOUNT_RENT_FLOOR_LAMPORTS} from '../modules/solana/sendFee';

export type TierPrices = Record<PriorityLevel, number>;

export interface RentMinimums {
  /** getMinimumBalanceForRentExemption(0): a balance must be 0 or at least this */
  account: number;
  /**
   * getMinimumBalanceForRentExemption(165): the sender pays this when the recipient's token account is created.
   * null when the read was outside its band — a token send is then 'error'; a SOL send never uses it (R2).
   */
  tokenAccount: number | null;
}

export type SendFeeQuote =
  | {status: 'loading'}
  | {status: 'error'}
  | {status: 'needs-recipient'; prices: TierPrices; rent: RentMinimums}
  | {status: 'ready'; prices: TierPrices; rent: RentMinimums; createAta: boolean};

/** one read per mounted #12 (the keys carry its mount id): never stale, dropped when #12 unmounts, no automatic retry or refetch */
const ONCE = {staleTime: Infinity, gcTime: 0, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false} as const;

/** D11: an integer inside [floor, ceiling] — see the band's reasoning at ACCOUNT_RENT_FLOOR_LAMPORTS */
function plausible(value: number, floor: bigint, ceiling: bigint): boolean {
  return Number.isSafeInteger(value) && BigInt(value) >= floor && BigInt(value) <= ceiling;
}

async function readRentMinimums(): Promise<RentMinimums> {
  const connection = getConnection();
  const [account, tokenAccount] = await Promise.all([
    connection.getMinimumBalanceForRentExemption(0),
    connection.getMinimumBalanceForRentExemption(TOKEN_ACCOUNT_SIZE),
  ]);
  // every send needs the account minimum (D13); only a token send needs the token-account rent (R2)
  if (!plausible(account, ACCOUNT_RENT_FLOOR_LAMPORTS, SYSTEM_ACCOUNT_RENT_LAMPORTS)) {
    throw new Error('account rent minimum outside its band');
  }
  return {account, tokenAccount: plausible(tokenAccount, TOKEN_ACCOUNT_RENT_FLOOR_LAMPORTS, TOKEN_ACCOUNT_RENT_LAMPORTS) ? tokenAccount : null};
}

export function useSendFeeQuote(tokenMint: string, recipient: string | null): {quote: SendFeeQuote; retry: () => void} {
  const isToken = tokenMint !== 'native';
  const needsAccountRead = isToken && recipient !== null;
  // final review I1: stable for this mount, new for every later #12 — so a later Send never reuses an earlier one's reads
  const mountId = useId();
  const prices = useQuery({queryKey: ['sendFeePrices', mountId], queryFn: () => estimatePriorityFees(getConnection()), ...ONCE});
  const rent = useQuery({queryKey: ['sendRentMinimums', mountId], queryFn: readRentMinimums, ...ONCE});
  const account = useQuery({
    queryKey: ['sendCreateAta', mountId, tokenMint, recipient],
    queryFn: () => resolveCreateAta(getConnection(), new PublicKey(recipient ?? ''), new PublicKey(tokenMint)),
    enabled: needsAccountRead,
    ...ONCE,
  });
  // a read that failed and is not being retried right now; a retry in flight reads as loading (M3)
  const pricesFailed = prices.isError && !prices.isFetching;
  const rentFailed = rent.isError && !rent.isFetching;
  const accountFailed = needsAccountRead && account.isError && !account.isFetching;
  const refetchPrices = prices.refetch;
  const refetchRent = rent.refetch;
  const refetchAccount = account.refetch;
  const retry = useCallback(() => {
    // Double-tap protection is structural: cancelRefetch false joins a read already running instead of
    // cancelling and restarting it, so no guard here depends on a re-render having happened.
    const again = {cancelRefetch: false};
    // a token send whose token-account rent came back outside its band: that read is what to repeat
    const rentOutOfBand = isToken && rent.data !== undefined && rent.data.tokenAccount === null;
    // nothing failed, nothing is running and the screen still asks: it found a value unusable — read the prices
    // and the rent again. (A retry in flight reads as 'not failed'; an account retry in flight is not a reason
    // to re-read the prices under the user.)
    const all = !pricesFailed && !rentFailed && !accountFailed && !rentOutOfBand && !prices.isFetching && !rent.isFetching && !account.isFetching;
    if (pricesFailed || all) refetchPrices(again).catch(() => undefined);
    if (rentFailed || rentOutOfBand || all) refetchRent(again).catch(() => undefined);
    if (accountFailed) refetchAccount(again).catch(() => undefined);
  }, [isToken, pricesFailed, rentFailed, accountFailed, rent.data, refetchPrices, refetchRent, refetchAccount, prices.isFetching, rent.isFetching, account.isFetching]);

  let quote: SendFeeQuote;
  if (pricesFailed || rentFailed || accountFailed) {
    quote = {status: 'error'};
  } else if (prices.data === undefined || rent.data === undefined || prices.isFetching || rent.isFetching) {
    quote = {status: 'loading'};
  } else if (isToken && rent.data.tokenAccount === null) {
    quote = {status: 'error'}; // R2: the token-account rent is unusable, and this send would need it
  } else if (!isToken) {
    quote = {status: 'ready', prices: prices.data, rent: rent.data, createAta: false};
  } else if (recipient === null) {
    quote = {status: 'needs-recipient', prices: prices.data, rent: rent.data};
  } else if (account.data === undefined || account.isFetching) {
    quote = {status: 'loading'};
  } else {
    quote = {status: 'ready', prices: prices.data, rent: rent.data, createAta: account.data};
  }
  return {quote, retry};
}
