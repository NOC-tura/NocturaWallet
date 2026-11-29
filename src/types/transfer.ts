/**
 * M1d (spec §3.3): the account a transparent Send signs from — captured when #12 opens and carried
 * #19 → #20 → #21; a later selection change never moves it.
 */
export interface SendSource {
  /** `slip10:n` | `cli` — #21 parses it strictly and derives the signer from it */
  scheme: string;
  /** the account's address — #21 refuses a key that derives anything else (E_SEND_SIGNER_MISMATCH) */
  address: string;
  /** "Account 4" */
  label: string;
  isMain: boolean;
}

/** M1d (plan A8): the source's public balances when #12 handed over (base units) — #19's "After", #20's high-value gate. */
export interface SourceBalances {
  solBalance: string;
  tokenBalances: Record<string, string>;
}

/** A pending transfer carried across the #19→#20 confirm chain. */
export interface TransferIntent {
  mode: 'transparent' | 'shielded';
  recipient: string; // base58
  amount: string; // human string, e.g. "0.001"
  tokenMint: string; // 'native' for SOL, else mint base58
  tokenSymbol: string; // 'SOL' | 'NOC' | …
  decimals: number;
  priorityLevel: 'normal' | 'fast' | 'urgent';
  /** send-fee-truth: resolved on #12 (false for SOL); #19 re-reads it and hands its answer on */
  createAta: boolean;
  /**
   * send-fee-truth (owner 2026-11-28): the three inputs of the fee, read ONCE on #12 and carried. Every
   * screen shows sendFeeFor(intent) — never a table, never a second read.
   *  - the compute-unit price (µlamports/CU) of the chosen speed: #19 simulates with it, #21 signs with it
   *    on every attempt;
   *  - the Noctura fee as #12 showed it: the signer refuses to sign if the live one differs;
   *  - the rent-exempt minimum of a token account as #12 read it from the chain: charged only when
   *    createAta, carried always so #19 can price its own createAta answer.
   * Lamports are decimal strings: navigation params must be serialisable.
   */
  priorityFeeMicroLamports: number;
  markupLamports: string;
  tokenAccountRentLamports: string;
  from: SendSource;
  sourceBalances: SourceBalances;
  /** post-M1d §4: the fresh-exit accounts this Send links (computed once on #12 from the registry read that
   *  showed the warning); [] when the warning did not apply. #21 tags them only on a confirmed outcome. */
  linksAccounts: string[];
}
