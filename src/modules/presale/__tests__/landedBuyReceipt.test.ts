import {parseLandedBuyLogs, readLandedBuyReceipt} from '../landedBuyReceipt';
import type {Connection} from '@solana/web3.js';

const P = '6nTTJwtDuxjv8C1JMsajYQapmPAGrC3QF1w5nu9LXJvt';

/** the real logs of mainnet buy 3ZqW3wqL…VayrV1wc (phone check 2026-12-06) */
const REAL_SOL_BUY = [
  'Program ComputeBudget111111111111111111111111111111 invoke [1]',
  'Program ComputeBudget111111111111111111111111111111 success',
  'Program ComputeBudget111111111111111111111111111111 invoke [1]',
  'Program ComputeBudget111111111111111111111111111111 success',
  `Program ${P} invoke [1]`,
  'Program log: Instruction: PresalePurchaseWithSol',
  'Program log: SOL amount: 200000000 lamports, SOL price: $6160000100 (expo: -8), USD value: 1232 cents',
  'Program log: Referral bonus skipped - not first purchase',
  'Program 11111111111111111111111111111111 invoke [2]',
  'Program 11111111111111111111111111111111 success',
  'Program log: Allocation recorded: 82078614257 tokens to user, 0 referral bonus',
  `Program ${P} consumed 22999 of 119700 compute units`,
  `Program ${P} success`,
];

describe('parseLandedBuyLogs', () => {
  it('the real SOL buy → its NOC and USD value', () => {
    expect(parseLandedBuyLogs(REAL_SOL_BUY)).toEqual({nocBase: 82078614257n, usdCents: 1232n});
  });

  it('a stablecoin buy (the coin prefixes the line) → its NOC and USD value', () => {
    const logs = [
      `Program ${P} invoke [1]`,
      'Program log: USDC amount: 25000000, USD value: 2500 cents',
      'Program log: USDC Allocation recorded: 166555629580 tokens to user, 8327781479 referral bonus',
      `Program ${P} success`,
    ];
    // the referral bonus goes to the referrer: the buyer's figure is the first number only
    expect(parseLandedBuyLogs(logs)).toEqual({nocBase: 166555629580n, usdCents: 2500n});
  });

  it('no USD line → the NOC with a null USD value', () => {
    const logs = [`Program ${P} invoke [1]`, 'Program log: Allocation recorded: 5 tokens to user, 0 referral bonus', `Program ${P} success`];
    expect(parseLandedBuyLogs(logs)).toEqual({nocBase: 5n, usdCents: null});
  });

  it('a line logged by ANOTHER program (top level or nested) is never taken', () => {
    const other = 'EviL111111111111111111111111111111111111111';
    const topLevel = [`Program ${other} invoke [1]`, 'Program log: Allocation recorded: 999 tokens to user, 0 referral bonus', `Program ${other} success`];
    expect(parseLandedBuyLogs(topLevel)).toBeNull();
    const nested = [
      `Program ${P} invoke [1]`,
      `Program ${other} invoke [2]`,
      'Program log: Allocation recorded: 999 tokens to user, 0 referral bonus',
      `Program ${other} success`,
      `Program ${P} success`,
    ];
    expect(parseLandedBuyLogs(nested)).toBeNull();
  });

  it('a line from another program next to the real one does not change it', () => {
    const other = 'EviL111111111111111111111111111111111111111';
    const logs = [...REAL_SOL_BUY, `Program ${other} invoke [1]`, 'Program log: Allocation recorded: 999 tokens to user, 0 referral bonus', `Program ${other} success`];
    expect(parseLandedBuyLogs(logs)).toEqual({nocBase: 82078614257n, usdCents: 1232n});
  });

  it('review M1: a nested program logging "success" / "failed …" cannot end its own frame and slip a line in', () => {
    const other = 'EviL111111111111111111111111111111111111111';
    for (const fake of ['Program log: success', 'Program log: failed: x']) {
      const logs = [
        `Program ${P} invoke [1]`,
        `Program ${other} invoke [2]`,
        fake,
        'Program log: Allocation recorded: 999 tokens to user, 0 referral bonus',
        `Program ${other} success`,
        'Program log: Allocation recorded: 5 tokens to user, 0 referral bonus',
        `Program ${P} success`,
      ];
      expect(parseLandedBuyLogs(logs)).toEqual({nocBase: 5n, usdCents: null});
    }
  });

  it('a nested program that FAILS ("failed: …") ends its frame like a success', () => {
    const other = 'EviL111111111111111111111111111111111111111';
    const logs = [
      `Program ${P} invoke [1]`,
      `Program ${other} invoke [2]`,
      'Program log: Allocation recorded: 999 tokens to user, 0 referral bonus',
      `Program ${other} failed: custom program error: 0x1`,
      'Program log: Allocation recorded: 7 tokens to user, 0 referral bonus',
      `Program ${P} success`,
    ];
    expect(parseLandedBuyLogs(logs)).toEqual({nocBase: 7n, usdCents: null});
  });

  it('two USD lines → the NOC with a null USD value', () => {
    const logs = [
      `Program ${P} invoke [1]`,
      'Program log: USD value: 1 cents',
      'Program log: USD value: 2 cents',
      'Program log: Allocation recorded: 5 tokens to user, 0 referral bonus',
      `Program ${P} success`,
    ];
    expect(parseLandedBuyLogs(logs)).toEqual({nocBase: 5n, usdCents: null});
  });

  it('no allocation line (truncated logs) or two of them → null', () => {
    expect(parseLandedBuyLogs(REAL_SOL_BUY.filter(l => !l.includes('Allocation recorded')))).toBeNull();
    const twice = [
      `Program ${P} invoke [1]`,
      'Program log: Allocation recorded: 1 tokens to user, 0 referral bonus',
      'Program log: Allocation recorded: 2 tokens to user, 0 referral bonus',
      `Program ${P} success`,
    ];
    expect(parseLandedBuyLogs(twice)).toBeNull();
    expect(parseLandedBuyLogs([])).toBeNull();
  });
});

describe('readLandedBuyReceipt', () => {
  const conn = (tx: unknown) => ({getTransaction: jest.fn(async () => tx)}) as unknown as Connection;

  it('reads the transaction and parses its logs', async () => {
    const c = conn({meta: {err: null, logMessages: REAL_SOL_BUY}});
    await expect(readLandedBuyReceipt(c, 'SIG')).resolves.toEqual({nocBase: 82078614257n, usdCents: 1232n});
    expect(c.getTransaction).toHaveBeenCalledWith('SIG', {commitment: 'confirmed', maxSupportedTransactionVersion: 0});
  });

  it('no transaction, no meta, or a failed transaction → null', async () => {
    await expect(readLandedBuyReceipt(conn(null), 'SIG')).resolves.toBeNull();
    await expect(readLandedBuyReceipt(conn({meta: null}), 'SIG')).resolves.toBeNull();
    await expect(readLandedBuyReceipt(conn({meta: {err: null, logMessages: null}}), 'SIG')).resolves.toBeNull();
    await expect(readLandedBuyReceipt(conn({meta: {err: {InstructionError: [2, 'Custom']}, logMessages: REAL_SOL_BUY}}), 'SIG')).resolves.toBeNull();
  });
});
