import {create} from 'zustand';
import {persist, createJSONStorage} from 'zustand/middleware';
import {mmkvPublicStorage} from '../mmkv/publicAdapter';
import type {PresalePurchaseRecord} from '../../../core/presale/record';

/** A presale buy that was SIGNED and whose outcome the chain has not yet given. */
export interface OpenPresaleBuy {
  signature: string;
  lastValidBlockHeight: number;
  /** what the coordinator is told when this signature lands (txHash === signature); record.buyerAddress owns the entry */
  record: PresalePurchaseRecord;
}

function isOpenBuy(x: unknown): x is OpenPresaleBuy {
  if (typeof x !== 'object' || x === null) {
    return false;
  }
  const b = x as {signature?: unknown; lastValidBlockHeight?: unknown; record?: unknown};
  if (typeof b.signature !== 'string' || typeof b.lastValidBlockHeight !== 'number' || !Number.isFinite(b.lastValidBlockHeight)) {
    return false;
  }
  if (typeof b.record !== 'object' || b.record === null) {
    return false;
  }
  const r = b.record as {txHash?: unknown; buyerAddress?: unknown};
  return typeof r.buyerAddress === 'string' && typeof r.txHash === 'string';
}

interface PresaleOpenBuyState {
  buys: OpenPresaleBuy[];
  /** signatures this device has already sent to the coordinator — never sent again (newest last, bounded) */
  recorded: string[];
}

/**
 * Persisted to mmkvPublic: a signature, a block height and the purchase record are public data (they are on
 * chain or sent to the coordinator in clear; the buyer address and the referrer are in mmkvPublic already).
 * The SIGNED BYTES are never stored — a signed transaction on disk would be replayable while its blockhash
 * lives. Persisted so that an app restart does not forget a buy that may still land, nor what it recorded.
 * Read and written only through modules/presale/openBuys.ts.
 */
export const usePresaleOpenBuyStore = create<PresaleOpenBuyState>()(
  persist((): PresaleOpenBuyState => ({buys: [], recorded: []}), {
    name: 'noctura-presale-open-buys',
    version: 1,
    // every payload reaches the sanitising merge below, whatever its version: a bump must never empty the lists
    migrate: (persisted: unknown): unknown => persisted,
    storage: createJSONStorage(() => mmkvPublicStorage),
    // Whatever is on disk is untrusted shape: keep only well-formed entries so a gate caller can never throw on one.
    merge: (persisted, current): PresaleOpenBuyState => {
      const p = (persisted ?? {}) as {buys?: unknown; recorded?: unknown};
      const buys = Array.isArray(p.buys) ? p.buys.filter(isOpenBuy) : [];
      const recorded = Array.isArray(p.recorded) ? p.recorded.filter((x): x is string => typeof x === 'string') : [];
      return {...current, buys, recorded};
    },
  }),
);
