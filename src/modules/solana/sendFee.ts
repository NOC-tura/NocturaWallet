/**
 * THE fee of a transparent Send (send-fee-truth, 2026-11-28). #12, #19, #20, the Unlock modal and #21
 * all render from this one function. It prices the transaction with the numbers the signer puts in it —
 * the carried compute-unit price and computeUnitLimitFor's limit (Solana charges price × the REQUESTED
 * limit) — and adds the two other things the sender pays: the carried Noctura markup (the signer refuses
 * to sign any other, see sendTransaction.ts) and, when the recipient's token account is created, the rent
 * #12 read from the chain.
 *
 * Imports core only (no transactionBuilder, no connection): the screens' tests mock those modules.
 */
import {CEILING, FLOOR, type PriorityLevel} from '../../../core/solana/priorityFee';
import {TOKEN_ACCOUNT_RENT_LAMPORTS, computeUnitLimitFor, networkFeeLamports} from '../../../core/solana/transfer';
import {SEND_FEE_CHANGED, SEND_FEE_INVALID} from '../../copy/sendFee';

/** The fee-bearing fields of a TransferIntent (src/types/transfer.ts), which satisfies this structurally. */
export interface SendFeeInput {
  /** 'native' for SOL, else the mint */
  tokenMint: string;
  /** the recipient's token account is created by this Send (ignored for SOL) */
  createAta: boolean;
  priorityLevel: PriorityLevel;
  /** µlamports per compute unit — read once on #12 and carried */
  priorityFeeMicroLamports: number;
  /** the Noctura fee in lamports, as #12 showed it — a decimal string */
  markupLamports: string;
  /** rent-exempt minimum of a token account, as #12 read it from the chain — a decimal string ('0' on a SOL send whose read of it was unusable) */
  tokenAccountRentLamports: string;
}

export interface SendFee {
  /** 5 000 per signature + the priority fee: what the network charges, the explorer's "fee" */
  networkLamports: bigint;
  /** the Noctura fee, a separate transfer; 0n before TGE */
  markupLamports: bigint;
  /** rent of the recipient's new token account, paid by the sender; 0n unless it is created */
  rentLamports: bigint;
  /** everything this Send takes in SOL besides the amount sent */
  totalLamports: bigint;
}

/** A carried value is not one #12 could have produced — nothing is priced, simulated or signed from it. */
export class SendFeeError extends Error {
  readonly code = 'E_SEND_FEE' as const;
  constructor() {
    super(SEND_FEE_INVALID);
    this.name = 'SendFeeError';
  }
}

/** The Noctura fee at sign time is not the one the user was shown — nothing is built, signed or sent. */
export class SendFeeChangedError extends Error {
  readonly code = 'E_SEND_FEE_CHANGED' as const;
  constructor() {
    super(SEND_FEE_CHANGED);
    this.name = 'SendFeeChangedError';
  }
}

/** A transparent Send has exactly one signer. */
const SIGNATURES = 1;

/**
 * The band a rent read is accepted in (D11). The ceilings are core's constants — the old rate, documented as
 * upper bounds (core/presale/limits.ts). The floors are HALF of what mainnet and devnet returned on 2026-11-28
 * (650 240 for a plain account, 1 488 440 for a token account): rent has only ever gone down (6 960 → 5 080
 * lamports per byte), so the band leaves room for a further cut without a release, and a zero or near-zero
 * answer is refused. The rent is read, not enforced: it is shown as the network reported it, inside this band.
 */
export const ACCOUNT_RENT_FLOOR_LAMPORTS = 325_120n;
export const TOKEN_ACCOUNT_RENT_FLOOR_LAMPORTS = 744_220n;

/** A non-negative integer written in plain digits, or the send is refused. */
function carriedLamports(value: string): bigint {
  if (!/^\d+$/.test(value)) throw new SendFeeError();
  return BigInt(value);
}

export function sendComputeUnitLimit(input: Pick<SendFeeInput, 'tokenMint' | 'createAta'>): number {
  return input.tokenMint === 'native' ? computeUnitLimitFor({kind: 'sol'}) : computeUnitLimitFor({kind: 'spl', createAta: input.createAta});
}

export function sendFeeFor(input: SendFeeInput): SendFee {
  const price = input.priorityFeeMicroLamports;
  // D3: the estimator clamps to [FLOOR, CEILING]; the bound is re-checked where the price is used
  if (!Number.isSafeInteger(price) || price < FLOOR[input.priorityLevel] || price > CEILING[input.priorityLevel]) {
    throw new SendFeeError();
  }
  const markupLamports = carriedLamports(input.markupLamports);
  const networkLamports = networkFeeLamports(SIGNATURES, price, sendComputeUnitLimit(input));
  let rentLamports = 0n;
  if (input.tokenMint !== 'native') {
    // R2: only a token send uses this rent, so only a token send is stopped by an unusable one
    const tokenAccountRent = carriedLamports(input.tokenAccountRentLamports);
    if (tokenAccountRent < TOKEN_ACCOUNT_RENT_FLOOR_LAMPORTS || tokenAccountRent > TOKEN_ACCOUNT_RENT_LAMPORTS) {
      throw new SendFeeError();
    }
    rentLamports = input.createAta ? tokenAccountRent : 0n;
  }
  return {networkLamports, markupLamports, rentLamports, totalLamports: networkLamports + markupLamports + rentLamports};
}
