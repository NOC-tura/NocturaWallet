import {useEffect} from 'react';
import {useQuery, useQueryClient, type QueryClient} from '@tanstack/react-query';
import {PublicKey} from '@solana/web3.js';
import {fetchPresaleStats, fetchUserAllocation} from '../modules/presale/presaleModule';
import {fetchOnChainAllocation, fetchTgeTimestamp} from '../modules/presale/presaleBuyModule';
import {listOpenBuys, settleOpenBuys} from '../modules/presale/openBuys';
import {usePresaleStore} from '../store/zustand/presaleStore';
import {useWalletStore} from '../store/zustand/walletStore';
import {isPresaleEnabled} from '../constants/chain';
import {forceFreshSync} from '../modules/backgroundSync/backgroundSyncModule';

/**
 * Resolve the user's presale allocation, preferring the AUTHORITATIVE on-chain
 * `total_tokens` (matches the website + what's claimable at TGE; already
 * includes any referral bonus, so it's reported as the full purchased amount
 * with a 0 bonus to avoid double-counting). Falls back to the coordinator DB
 * sum only when there's no on-chain allocation account or the RPC read fails.
 */
async function resolveAllocation(
  address: string,
): Promise<{tokensPurchasedBase: string; referralBonusBase: string}> {
  try {
    const onChain = await fetchOnChainAllocation(new PublicKey(address));
    if (onChain.exists) {
      return {tokensPurchasedBase: onChain.totalTokensBase, referralBonusBase: '0'};
    }
  } catch {
    // RPC/decoding failure → fall through to the coordinator DB sum.
  }
  return fetchUserAllocation(address);
}

/**
 * Read again everything a landed presale buy changed. THE one way to do it, called wherever this device learns
 * that a buy landed (the status screen, the confirm screen's notice, the dashboard's settle). Never throws.
 * - The allocation, every wallet's, from the chain (final review I1/M5): a read still in flight would swallow
 *   a bare invalidation (TanStack joins it and its success clears isInvalidated, so the pre-buy figure is kept
 *   as fresh) — cancel it first, then read again.
 * - The main account's SOL (phone check 2026-12-06: after a buy the dashboard and the presale screen still
 *   showed the pre-buy "Available" until the next 60 s sync). forceFreshSync with the landed slot, not
 *   forceSync: a sync already running may have read the balance before the buy landed, and a node behind
 *   that slot answers with the old balance — either would keep the pre-buy figure as current.
 */
export function refreshAfterLandedBuy(queryClient: QueryClient, landedSlot: number | null): void {
  queryClient
    .cancelQueries({queryKey: ['presaleAllocation']})
    .then(() => queryClient.invalidateQueries({queryKey: ['presaleAllocation']}))
    .catch(() => undefined);
  forceFreshSync(landedSlot).catch(() => undefined);
}

/** The highest known slot of landed buys — the floor a balance read must reach to include all of them. */
export function highestSlot(landed: ReadonlyArray<{slot: number | null}>): number | null {
  let max: number | null = null;
  for (const b of landed) {
    if (b.slot !== null && (max === null || b.slot > max)) max = b.slot;
  }
  return max;
}

/**
 * Fetches live presale stage/price/progress (+ the user's allocation) from the
 * coordinator and writes it into presaleStore. Mounted by the dashboard. A
 * fetch failure leaves the last (persisted) store values intact. Returns
 * `isPaused` so the dashboard can hide the banner when the presale is paused.
 */
export function usePresaleSync(): {isPaused: boolean} {
  const address = useWalletStore(s => s.publicKey);
  // Presale exists on mainnet only (S13): the devnet build asks nothing about it.
  const presale = isPresaleEnabled();
  const setStageInfo = usePresaleStore(s => s.setStageInfo);
  const setAllocation = usePresaleStore(s => s.setAllocation);
  const setTgeTimestamp = usePresaleStore(s => s.setTgeTimestamp);
  const queryClient = useQueryClient();

  const statsQ = useQuery({
    queryKey: ['presaleStats'],
    queryFn: fetchPresaleStats,
    enabled: presale,
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: 1,
  });

  const allocQ = useQuery({
    queryKey: ['presaleAllocation', address],
    queryFn: () => resolveAllocation(address as string),
    enabled: presale && address != null,
    staleTime: 60_000,
    retry: 1,
  });

  // The on-chain TGE timestamp ~never changes, so cache it for an hour.
  const tgeQ = useQuery({
    queryKey: ['tgeTimestamp'],
    queryFn: fetchTgeTimestamp,
    enabled: presale,
    staleTime: 60 * 60_000,
    retry: 1,
  });

  // presale-buy-resend (ruling O5): a presale buy that was signed and whose outcome was never seen — the app
  // was closed, or its status screen was left — is settled once when the dashboard mounts: recorded with the
  // coordinator if it landed, forgotten if it can no longer land. Bounded by timeouts, never throws, and it
  // asks the chain nothing when this wallet has no open buy.
  useEffect(() => {
    if (!presale || address == null || listOpenBuys(address).length === 0) {
      return;
    }
    void settleOpenBuys(address).then(settled => {
      if (settled.landed.length > 0) {
        refreshAfterLandedBuy(queryClient, highestSlot(settled.landed));
      }
    });
  }, [presale, address, queryClient]);

  useEffect(() => {
    if (tgeQ.data != null) {
      setTgeTimestamp(tgeQ.data);
    }
  }, [tgeQ.data, setTgeTimestamp]);

  useEffect(() => {
    if (!statsQ.data) {
      return;
    }
    setStageInfo({
      currentStage: statsQ.data.displayStage,
      pricePerNoc: String(statsQ.data.pricePerNocUsd),
      soldInStage: statsQ.data.soldInStageBase,
      stageCapacity: statsQ.data.stageCapacityBase,
    });
  }, [statsQ.data, setStageInfo]);

  useEffect(() => {
    if (!allocQ.data) {
      return;
    }
    setAllocation({
      tokensPurchased: allocQ.data.tokensPurchasedBase,
      claimedTokens: '0',
      referralBonusTokens: allocQ.data.referralBonusBase,
      isZeroFeeEligible: false,
    });
  }, [allocQ.data, setAllocation]);

  return {isPaused: statsQ.data?.isPaused ?? false};
}
