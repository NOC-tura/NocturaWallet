import type {Connection} from '@solana/web3.js';

/**
 * Thrown when a screen unmounts (or the user navigates away) between deciding
 * to submit and actually broadcasting. Callers treat it as "abandon quietly",
 * never as a failure the user should retry.
 */
export class CancelledError extends Error {
  constructor() {
    super('submit cancelled');
    this.name = 'CancelledError';
  }
}

/**
 * Final batch (b)/Q5: the broadcast threw AFTER the transaction was signed. The RPC may have accepted it
 * before the error (a connection reset, a timeout), so it can still land until its blockhash expires.
 * Carries the signature — known locally the moment the transaction is signed — so the caller can watch
 * it and adopt it, and never signs a second transaction while this one could still land.
 */
export class SendMaybeSentError extends Error {
  readonly code = 'E_SEND_MAYBE_SENT' as const;
  constructor(
    readonly signature: string,
    readonly lastValidBlockHeight: number,
    readonly broadcastError: unknown,
  ) {
    super(broadcastError instanceof Error ? broadcastError.message : 'the broadcast failed after signing');
    this.name = 'SendMaybeSentError';
  }
}

/** The signature and expiry of an error thrown after signing, or null. Keyed on the code, as #21's other checks are. */
export function maybeSentOf(e: unknown): {signature: string; lastValidBlockHeight: number} | null {
  if (typeof e !== 'object' || e === null) return null;
  const {code, signature, lastValidBlockHeight} = e as {code?: unknown; signature?: unknown; lastValidBlockHeight?: unknown};
  if (code !== 'E_SEND_MAYBE_SENT' || typeof signature !== 'string' || signature.length === 0 || typeof lastValidBlockHeight !== 'number') {
    return null;
  }
  return {signature, lastValidBlockHeight};
}

export interface LandedSignature {
  signature: string;
  slot: number | null;
}

/**
 * Fix round 2 R1: what a look-up over this screen's signatures found.
 *  - 'landed': one of them is confirmed / finalized without an error — adopt it, never sign again;
 *  - 'none': every one was ASKED and none can land any more — not found, or landed and failed (a reverted
 *    transaction moved no funds) — signing again is allowed;
 *  - 'unknown': at least one could not be asked (any RPC error) or is only `processed` (it may still
 *    confirm), and none landed. Signing again is NOT allowed, and nothing may say it did not arrive.
 * An empty list is 'none' (nothing was ever issued).
 */
export type LandedLookup = ({kind: 'landed'} & LandedSignature) | {kind: 'none'} | {kind: 'unknown'};

/** Thrown by a caller that needed a 'none' before signing again and got 'unknown' — nothing was signed. */
export class LandedLookupUnavailableError extends Error {
  readonly code = 'E_SEND_LOOKUP_UNAVAILABLE' as const;
  constructor(message: string) {
    super(message);
    this.name = 'LandedLookupUnavailableError';
  }
}

/**
 * Look for a landed attempt among `signatures` (see LandedLookup).
 *
 * Guards the retry path against double-sending. A send can be reported as
 * failed while the transaction is still in flight (a connection reset after the
 * RPC accepted it, a blockhash-expiry timeout, a status poll that misses a tx
 * older than the RPC's status cache). Re-broadcasting then produces a SECOND
 * distinct signature, and both can land — the user pays twice.
 *
 * Call this before any re-broadcast: adopt 'landed', sign again only on 'none'.
 *
 * Fix round 2 R2: `searchTransactionHistory: true` — the node's status cache holds only the last ~300
 * slots (about two minutes); a phone that was locked or backgrounded longer would otherwise get "not
 * found" for a transaction that is on chain. (The 500 ms poll on the screens may stay cache-only: every
 * decision to sign again or to declare expiry goes through here.)
 *
 * R1: an RPC failure is 'unknown', never "not landed" — it used to be swallowed into null, which a caller
 * read as proof and then signed a second transaction on a flaky connection.
 */
export async function findLandedSignature(
  connection: Connection,
  signatures: string[],
): Promise<LandedLookup> {
  let unknown = false;
  for (const signature of signatures) {
    try {
      const status = await connection.getSignatureStatus(signature, {searchTransactionHistory: true});
      const value = status?.value;
      if (!value) continue;
      // Check err FIRST: a landed-but-failed tx has both err and a
      // confirmationStatus, and must never be reported as a success.
      if (value.err) continue;
      if (value.confirmationStatus === 'confirmed' || value.confirmationStatus === 'finalized') {
        return {kind: 'landed', signature, slot: value.slot ?? null};
      }
      // processed only: it may still confirm — not a 'none'
      unknown = true;
    } catch {
      // An RPC failure tells us nothing — keep looking (another may have landed), but never claim "none".
      unknown = true;
    }
  }
  return unknown ? {kind: 'unknown'} : {kind: 'none'};
}
