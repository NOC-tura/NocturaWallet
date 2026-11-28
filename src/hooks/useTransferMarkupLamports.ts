/**
 * send-fee-truth D10: the Noctura markup a transparent Send is charged right now. getTransferMarkupLamports()
 * reads the presale store without subscribing, so a value taken once would go stale when the TGE status or
 * the zero-fee eligibility arrives; the two selectors below exist only to re-render when either changes.
 */
import {usePresaleStore} from '../store/zustand/presaleStore';
import {getTransferMarkupLamports} from '../modules/solana/transactionBuilder';

export function useTransferMarkupLamports(): bigint {
  usePresaleStore(s => s.tgeStatus);
  usePresaleStore(s => s.isZeroFeeEligible);
  return getTransferMarkupLamports();
}
