/**
 * What a landed presale buy actually recorded, read from its own transaction (phone check 2026-12-06: the
 * "Purchase complete" figure was an estimate re-priced every few seconds, so a finished purchase showed a
 * changing amount). The presale program writes the result in its log:
 *   "Allocation recorded: <tokens> tokens to user, <bonus> referral bonus"  (SOL; stablecoins prefix the coin)
 *   "... USD value: <cents> cents"
 * `<tokens>` is the buyer's NOC in base units; the referral bonus goes to the REFERRER's allocation, so it is
 * not the buyer's. Only lines the presale program itself logged at the top level count: a line is taken only
 * inside a "Program <presale> invoke [1]" frame and outside any nested invoke, so another program in the same
 * transaction cannot write a figure here. Anything unexpected (no transaction, an error, no line, two lines)
 * gives null — the caller keeps its estimate, marked as one.
 */
import type {Connection} from '@solana/web3.js';
import {MAINNET_PROGRAM_ID} from '../../../core/presale/addresses';

export interface LandedBuyReceipt {
  /** the buyer's NOC, base units (9 decimals) */
  nocBase: bigint;
  /** the program's USD value of the payment, in cents — null when the line is missing */
  usdCents: bigint | null;
}

const ALLOCATION_RE = /(?:^|\s)Allocation recorded: (\d+) tokens to user, \d+ referral bonus$/;
const USD_RE = /USD value: (\d+) cents$/;
const LOG_PREFIX = 'Program log: ';

/** The receipt from a transaction's log messages, or null. Pure. */
export function parseLandedBuyLogs(logs: readonly string[], programId: string = MAINNET_PROGRAM_ID): LandedBuyReceipt | null {
  // the program id is base58 (review M1): "Program log: success" is a log line, never a frame exit
  const invoke = /^Program ([1-9A-HJ-NP-Za-km-z]{32,44}) invoke \[(\d+)\]$/;
  const exit = /^Program ([1-9A-HJ-NP-Za-km-z]{32,44}) (?:success|failed: .*)$/;
  // depth of the current call stack, and whether the frame at depth 1 is the presale program
  let depth = 0;
  let inPresale = false;
  const allocations: bigint[] = [];
  const usd: bigint[] = [];
  for (const line of logs) {
    const inv = invoke.exec(line);
    if (inv) {
      depth = Number(inv[2]);
      if (depth === 1) inPresale = inv[1] === programId;
      continue;
    }
    const ex = exit.exec(line);
    if (ex) {
      depth = Math.max(0, depth - 1);
      if (depth === 0) inPresale = false;
      continue;
    }
    if (!inPresale || depth !== 1 || !line.startsWith(LOG_PREFIX)) continue;
    const msg = line.slice(LOG_PREFIX.length);
    const a = ALLOCATION_RE.exec(msg);
    if (a) allocations.push(BigInt(a[1]));
    const u = USD_RE.exec(msg);
    if (u) usd.push(BigInt(u[1]));
  }
  if (allocations.length !== 1) return null;
  return {nocBase: allocations[0], usdCents: usd.length === 1 ? usd[0] : null};
}

/** Read the landed transaction and parse it. Throws on a failed read; null when it holds no receipt. */
export async function readLandedBuyReceipt(connection: Connection, signature: string): Promise<LandedBuyReceipt | null> {
  const tx = await connection.getTransaction(signature, {commitment: 'confirmed', maxSupportedTransactionVersion: 0});
  if (!tx || !tx.meta || tx.meta.err) return null;
  return parseLandedBuyLogs(tx.meta.logMessages ?? []);
}
