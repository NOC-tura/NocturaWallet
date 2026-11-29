/** Copy of the transparent Send's fee rows and refusals (send-fee-truth, 2026-11-28). English only. */
import {formatTokenAmount} from '../utils/parseTokenAmount';
import type {PriorityLevel} from '../../core/solana/priorityFee';

const SOL_DECIMALS = 9;

/** #12, while the price / rent / recipient account is being read */
export const FEE_ESTIMATING = 'Estimating…';
/** #12, a token is selected and no valid recipient yet: the fee depends on the recipient's token account */
export const FEE_NEEDS_RECIPIENT = 'Enter the recipient to see the fee';
/** #12, a read failed — a button */
export const FEE_RETRY = 'Fee unavailable · tap to retry';
export const FEE_ROW_NETWORK = 'Network fee';
export const FEE_ROW_MARKUP = 'Noctura fee';
/** #20 (owner 2026-11-29): a SOL send's Total = amount + network fee + rent + Noctura fee, in SOL */
export const FEE_ROW_TOTAL = 'Total';
/** #20 (owner 2026-11-29): a token send shows the token amount as Total and, separately, everything it takes in SOL */
export const FEE_ROW_TOTAL_FEES = 'Total fees (SOL)';
export const FEE_ROW_RENT = 'Recipient token account';
/** #19 / #20 / #21: a carried value is not usable */
export const SEND_FEE_INVALID = 'The fee for this send could not be verified. Start the send again. (E_SEND_FEE)';
/**
 * #21 / the signer: the Noctura fee is not the one that was shown. #21 offers only Done here, so the copy names no button it lacks (R4).
 * Owner Q6 (2026-11-29): "No funds were sent", not "Nothing was sent" — after an earlier attempt that landed and failed, a
 * "Fee paid" row stands beside this line, and that network fee WAS charged.
 */
export const SEND_FEE_CHANGED = 'The Noctura fee changed since you reviewed this send. No funds were sent. Start the send again. (E_SEND_FEE_CHANGED)';
/** #19, its account read differs from #12's */
export const FEE_NOTE_ACCOUNT_NEW = "The recipient's token account has to be created — the fee is higher than on the previous screen.";
export const FEE_NOTE_ACCOUNT_EXISTS = "The recipient's token account already exists — the fee is lower than on the previous screen.";

export const TIER_LABEL: Record<PriorityLevel, string> = {normal: 'Normal', fast: 'Fast', urgent: 'Instant'};

export function solAmount(lamports: bigint): string {
  return `${formatTokenAmount(lamports, SOL_DECIMALS)} SOL`;
}

/** #12, a SOL send whose amount exceeds the balance while the fee is unknown: any figure would understate the shortfall by the fee */
export const SEND_SHORT_FEE_UNKNOWN = 'Insufficient balance — the fee is not known yet, so the amount still missing cannot be shown';

/** #12, a token send whose SOL does not cover the network fee, the rent and the Noctura fee */
export function feeShortLine(shortBy: bigint): string {
  return `Not enough SOL for the fees — short by ${solAmount(shortBy)}`;
}

/** #12 (owner 2026-11-28): the send would leave a balance the network refuses — more than nothing, less than the minimum */
export function belowMinimumLine(left: bigint, minimum: bigint, isSol: boolean): string {
  return isSol
    ? `This would leave ${solAmount(left)} on the account. An account must hold at least ${solAmount(minimum)} or nothing — send everything (MAX) or leave at least ${solAmount(minimum)}.`
    : `After the fees this account would hold ${solAmount(left)}. An account must hold at least ${solAmount(minimum)} or nothing — add SOL before sending.`;
}

/** #21 m5: keychain, fee check and blockhash — nothing has left the device yet */
export const TX_PREPARING = 'Preparing transaction…';
export const TX_PREPARING_SUB = 'Nothing has been sent yet';
export const TX_PREPARING_CTA = 'Preparing…';

/**
 * #21 Q5 (owner 2026-11-29): the broadcast failed after the transaction was signed — the network may have it.
 * #21 watches that signature and offers no Retry until its blockhash has expired without it landing.
 */
export const TX_MAYBE_SENT = 'May have been sent — checking';
export const TX_MAYBE_SENT_SUB = 'The connection failed while sending. The network may still have this transaction, so it is not sent again while it can still arrive.';
export const TX_MAYBE_SENT_CTA = 'Checking…';
export const TX_MAYBE_SENT_CAPTION = "Don't close the app · this takes up to about a minute";
/** #21 Q5: that signature's blockhash expired and it did not land — now, and only now, a Retry may sign again */
export const TX_MAYBE_SENT_EXPIRED = 'It did not reach the network in time and can no longer arrive. No funds were sent. Tap Retry to send it again.';

/**
 * Fix round 2 R1: a Retry / resubmit asked whether an earlier attempt landed and the network could not
 * answer. Nothing new was signed; the earlier one may still arrive — so no "No funds were sent" here.
 */
export const TX_LOOKUP_UNAVAILABLE = 'Could not check whether the earlier attempt arrived — nothing new was signed. Try again in a moment.';

/** Fix round 2 Rm2: #21 on a Retry, while an earlier attempt WAS issued — never "Nothing has been sent yet" */
export const TX_RESENDING = 'Sending again…';
export const TX_RESENDING_SUB = 'An earlier attempt was sent. It is checked first, so the same payment is never sent twice.';
/** Fix round 2 R1: the title of #21's failed state when a Retry's look-up could not be answered */
export const TX_LOOKUP_UNAVAILABLE_TITLE = 'Could not check yet';

/**
 * Fix round 2 Rm1: #21 could not get any usable answer from the network for UNREACHABLE_DONE_MS. The watched
 * transaction may still land, so it is never sent again from here; only Done is offered.
 */
export const TX_UNREACHABLE = "Can't reach the network";
export const TX_UNREACHABLE_SUB = 'This transaction may still arrive. Check History before sending again.';

/** Fix round 2 (item 3): hardware / gesture Back while #21 is preparing, sending or checking */
export const TX_BACK_BLOCKED_TITLE = 'Sending in progress';
export const TX_BACK_BLOCKED_BODY = 'Stay on this screen until the result is shown. Leaving now could let the same payment be sent twice.';

/**
 * Fix round 3 N1: #21 was left with Done (or Back as Done) while an attempt could still be open. From then on
 * it never signs again — it only keeps watching. Shown if the user comes back to it with no landed attempt.
 */
export const TX_LEFT_NOT_RESENT = 'This send was closed before its result was known, so it is not sent again from here. Check History before sending again.';
