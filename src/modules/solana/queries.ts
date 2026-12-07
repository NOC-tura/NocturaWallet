import {Connection, PublicKey} from '@solana/web3.js';
import {rpcLimiter} from './rpcLimiter';
import type {TokenAccount} from './types';

// TOKEN_PROGRAM_ID constant — matches @solana/web3.js export
const TOKEN_PROGRAM_ID = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');

/**
 * Get SOL balance in lamports as BigInt.
 */
export async function getBalance(
  connection: Connection,
  publicKey: PublicKey,
): Promise<bigint> {
  return rpcLimiter.execute(`getBalance:${publicKey.toBase58()}`, async () => {
    const result = await connection.getBalance(publicKey);
    return BigInt(result);
  });
}

/** A read and the slot the node answered it at (`context.slot`). */
export interface AtSlot<T> {
  value: T;
  slot: number;
}

/**
 * SOL balance in lamports with the slot it was read at — for a caller that must know the node has seen a
 * given slot (a presale buy that just landed).
 */
export async function getBalanceAtSlot(connection: Connection, publicKey: PublicKey): Promise<AtSlot<bigint>> {
  // its own limiter key (re-review N2): the limiter hands a caller the in-flight promise of the same key, and
  // a plain getBalance answer has no slot — sharing the key would pass the floor check vacuously
  return rpcLimiter.execute(`getBalanceAtSlot:${publicKey.toBase58()}`, async () => {
    const r = await connection.getBalanceAndContext(publicKey);
    return {value: BigInt(r.value), slot: r.context.slot};
  });
}

/**
 * Batch SOL balances for many owners in ONE RPC call (getMultipleAccountsInfo).
 * Returns lamports per input pubkey (0n for a null/missing account). Throws if
 * the RPC call itself fails (caller distinguishes this from a genuine 0).
 */
export async function getMultipleBalances(
  connection: Connection,
  publicKeys: PublicKey[],
): Promise<bigint[]> {
  if (publicKeys.length === 0) {
    return [];
  }
  return rpcLimiter.execute(`getMultipleBalances:${publicKeys.length}`, async () => {
    const infos = await connection.getMultipleAccountsInfo(publicKeys);
    return infos.map(info => BigInt(info?.lamports ?? 0));
  });
}

/**
 * One token program's accounts of an owner — the bare read: no limiter key and no time limit. The
 * history's source list (`historyReads.ts`, history spec §3.1) calls it under its own keys and its
 * own time limit; `getTokenAccounts` below is the dashboard's read and is unchanged.
 */
export async function tokenAccountsOf(connection: Connection, owner: PublicKey, programId: PublicKey): Promise<TokenAccount[]> {
  return (await readTokenAccounts(connection, owner, programId)).accounts;
}

/** tokenAccountsOf with the slot the node answered at. */
async function tokenAccountsAtSlotOf(
  connection: Connection,
  owner: PublicKey,
  programId: PublicKey,
): Promise<AtSlot<TokenAccount[]>> {
  const r = await readTokenAccounts(connection, owner, programId);
  return {value: r.accounts, slot: r.context.slot};
}

async function readTokenAccounts(
  connection: Connection,
  owner: PublicKey,
  programId: PublicKey,
): Promise<{accounts: TokenAccount[]; context: {slot: number}}> {
  // getParsedTokenAccountsByOwner returns jsonParsed data with typed info,
  // avoiding manual binary decoding of SPL Token account layout.
  const response = await connection.getParsedTokenAccountsByOwner(owner, {programId});
  const accounts = response.value.map(item => {
    const info = item.account.data.parsed.info as {
      mint: string;
      owner: string;
      tokenAmount: {amount: string; decimals: number};
    };
    return {
      mint: info.mint,
      owner: info.owner,
      amount: info.tokenAmount.amount,
      decimals: info.tokenAmount.decimals,
      address: item.pubkey.toBase58(),
    };
  });
  return {accounts, context: response.context};
}

/**
 * Get all SPL token accounts for an owner (the classic Token program).
 * Uses getParsedTokenAccountsByOwner for jsonParsed encoding (returns typed data).
 */
export async function getTokenAccounts(
  connection: Connection,
  owner: PublicKey,
): Promise<TokenAccount[]> {
  return rpcLimiter.execute(`getTokenAccounts:${owner.toBase58()}`, () => tokenAccountsOf(connection, owner, TOKEN_PROGRAM_ID));
}

/** getTokenAccounts with the slot the node answered at (its own limiter key, as getBalanceAtSlot). */
export async function getTokenAccountsAtSlot(connection: Connection, owner: PublicKey): Promise<AtSlot<TokenAccount[]>> {
  return rpcLimiter.execute(`getTokenAccountsAtSlot:${owner.toBase58()}`, () =>
    tokenAccountsAtSlotOf(connection, owner, TOKEN_PROGRAM_ID),
  );
}

export interface AccountInfoSummary {
  exists: boolean;
  executable: boolean;
}

/**
 * Minimal account lookup — whether an address exists on-chain and whether it is
 * an executable (program) account. Used by the simulation risk checks.
 */
export async function getAccountInfo(
  connection: Connection,
  publicKey: PublicKey,
): Promise<AccountInfoSummary> {
  return rpcLimiter.execute(`getAccountInfo:${publicKey.toBase58()}`, async () => {
    const info = await connection.getAccountInfo(publicKey);
    return {exists: info != null, executable: info?.executable === true};
  });
}
