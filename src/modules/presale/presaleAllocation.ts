import {formatBalanceForDisplay} from '../../utils/parseTokenAmount';

const NOC_DECIMALS = 9;

/**
 * Pure helper for the pre-TGE presale allocation card: total = purchased +
 * referral bonus (both 9-dec base-unit strings from presaleStore). Hidden when
 * the total is zero or a value is malformed.
 */
export function presaleAllocationDisplay(a: {
  tokensPurchased: string;
  referralBonusTokens: string;
}): {show: boolean; nocText: string} {
  let total: bigint;
  try {
    total = BigInt(a.tokensPurchased || '0') + BigInt(a.referralBonusTokens || '0');
  } catch {
    return {show: false, nocText: ''};
  }
  if (total <= 0n) {
    return {show: false, nocText: ''};
  }
  // 2026-12-06 (owner): cut to the 2 shown decimals, never rounded up — the card must never show more NOC than
  // the chain recorded (the purchase receipt cuts the same way, so the two figures add up). Below 0.01 the
  // formatter's "<0.01" stays.
  const unit = 10n ** BigInt(NOC_DECIMALS - 2);
  const shown = total >= unit ? total - (total % unit) : total;
  return {show: true, nocText: formatBalanceForDisplay(shown.toString(), NOC_DECIMALS, 2)};
}
