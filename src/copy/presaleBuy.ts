/**
 * Copy of the presale buy status screen (presale-buy-resend, 2026-11-29; owner-approved wording of the same
 * day: "Trying again…", "Wait a few minutes, then check your allocation…", no "mempool"). English only.
 * Strings identical to the transparent Send's are imported from ./sendFee by the screen.
 * Rules: "Nothing has been sent yet" only before the buy is signed; "No funds were sent" only after its
 * blockhash expired past the margin AND a history look-up did not find it.
 */

/** keychain and the reads before signing — nothing exists yet */
export const BUY_PREPARING = 'Preparing your order…';
/** signed, the signer is still handing it to the network */
export const BUY_SENDING = 'Sending your order…';
export const BUY_SENDING_SUB = 'It is signed and on its way to the network.';
export const BUY_SENDING_CTA = 'Sending…';

/** a Retry while an earlier attempt WAS issued */
export const BUY_RESENDING = 'Trying again…';
export const BUY_RESENDING_SUB = 'An earlier attempt was sent. It is checked first, so the same purchase is never made twice.';

/** 90 s without a confirmation — says only what the app knows */
export const BUY_STUCK_SUB = 'It has not been confirmed yet.';

/** the broadcast failed after the buy was signed — the network may have it */
export const BUY_MAYBE_SENT_SUB = 'The connection failed while sending. The network may still have this purchase, so it is not sent again while it can still arrive.';
/** past the margin and not found — only now may a Retry sign again */
export const BUY_MAYBE_SENT_EXPIRED = 'It did not reach the network in time and can no longer arrive. No funds were sent. Tap Retry to buy again.';
export const BUY_EXPIRED = "Transaction expired — the network didn't include it in time. No funds were sent. Tap Retry.";

/** the signer rejected before onSigned (its pre-sign reads, the keychain) — no signature exists */
export const BUY_NOTHING_SIGNED = 'Nothing was signed and no funds were sent.';
export const BUY_PRE_SIGN_NETWORK = `Could not reach the network. ${BUY_NOTHING_SIGNED}`;
/** a pre-sign rejection that maps only to the generic TX_SEND_FAILED */
export const BUY_PRE_SIGN_FAILED = `The purchase could not be prepared. ${BUY_NOTHING_SIGNED}`;
/** a pre-sign rejection with a specific mapErr message, ended with a period, then BUY_NOTHING_SIGNED */
export const buyPreSignFailed = (friendly: string): string =>
  `${/[.!?…]$/.test(friendly) ? friendly : `${friendly}.`} ${BUY_NOTHING_SIGNED}`;

/** what the user can do when the app cannot tell */
export const BUY_CHECK_LATER = 'Wait a few minutes, then check your allocation on the Presale screen before buying again.';
export const BUY_UNREACHABLE_SUB = `This purchase may still arrive. ${BUY_CHECK_LATER}`;

/** hardware Back / the Home tab while preparing, sending, pending or checking */
export const BUY_BACK_BLOCKED_TITLE = 'Purchase in progress';
export const BUY_BACK_BLOCKED_BODY = 'Stay on this screen until the result is shown. Leaving now could let the same purchase be made twice.';

/** the screen was left with Done (or Back) before the result was known — it never signs again */
export const BUY_LEFT_NOT_REBOUGHT = `This purchase was closed before it finished, so it is not sent again from here. ${BUY_CHECK_LATER}`;

/** a buy signed by another screen / before a restart has not been answered by the chain yet */
export const BUY_EARLIER_OPEN_TITLE = 'An earlier purchase is still being checked';
export const BUY_EARLIER_OPEN = 'It may still arrive, so nothing new was signed. Try again in a moment.';
/** …and one that turned out to have landed */
export const BUY_EARLIER_ARRIVED_TITLE = 'An earlier purchase has arrived';
export const BUY_EARLIER_ARRIVED = 'Nothing new was signed. Check your allocation on the Presale screen before buying again.';

export const BUY_SOLSCAN_LINK = 'View on Solscan →';
/** the link under an "earlier purchase" notice — it is that purchase's transaction, not this order's */
export const BUY_EARLIER_SOLSCAN_LINK = 'View the earlier purchase on Solscan →';
