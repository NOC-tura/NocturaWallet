import {SendFeeChangedError, SendFeeError, sendComputeUnitLimit, sendFeeFor, type SendFeeInput} from '../sendFee';
import {belowMinimumLine, feeShortLine, solAmount} from '../../../copy/sendFee';

const NOC = 'B61SyRxF2b8JwSLZHgEUF6rtn6NUikkrK1EMEgP6nhXW';
// 1 488 440 = getMinimumBalanceForRentExemption(165) on mainnet and devnet, 2026-11-28
const spl = (over: Partial<SendFeeInput> = {}): SendFeeInput => ({tokenMint: NOC, createAta: false, priorityLevel: 'normal', priorityFeeMicroLamports: 50_000, markupLamports: '0', tokenAccountRentLamports: '1488440', ...over});

describe('sendFeeFor — the fee that is signed', () => {
  it('the on-chain case (sig TwXm2m…, 2026-11-28): Normal token send, price 50 000, limit 40 000 → 7 000 lamports', () => {
    expect(sendFeeFor(spl())).toEqual({networkLamports: 7_000n, markupLamports: 0n, rentLamports: 0n, totalLamports: 7_000n});
  });

  it('SOL uses the 1 000-unit limit (5 000 + 50); createAta and the rent mean nothing for SOL', () => {
    expect(sendFeeFor(spl({tokenMint: 'native', createAta: true}))).toEqual({networkLamports: 5_050n, markupLamports: 0n, rentLamports: 0n, totalLamports: 5_050n});
    expect(sendComputeUnitLimit({tokenMint: 'native', createAta: true})).toBe(1_000);
  });

  it('creating the recipient token account: the 65 000 limit and the CARRIED rent, both in the total', () => {
    expect(sendFeeFor(spl({createAta: true}))).toEqual({networkLamports: 8_250n, markupLamports: 0n, rentLamports: 1_488_440n, totalLamports: 1_496_690n});
  });

  it('a price above the floor is used as carried (no table): fast at 1 000 000 → 5 000 + 40 000', () => {
    expect(sendFeeFor(spl({priorityLevel: 'fast', priorityFeeMicroLamports: 1_000_000})).networkLamports).toBe(45_000n);
  });

  it('the carried markup is its own line and part of the total, never part of the network fee', () => {
    expect(sendFeeFor(spl({markupLamports: '20000'}))).toEqual({networkLamports: 7_000n, markupLamports: 20_000n, rentLamports: 0n, totalLamports: 27_000n});
  });

  it.each([
    ['price zero', {priorityFeeMicroLamports: 0}],
    ['price below the tier floor', {priorityFeeMicroLamports: 49_999}],
    ['price a float', {priorityFeeMicroLamports: 50_000.5}],
    ['price NaN', {priorityFeeMicroLamports: Number.NaN}],
    ['price above the tier ceiling', {priorityFeeMicroLamports: 20_000_001}],
    ['markup negative', {markupLamports: '-1'}],
    ['markup not a number', {markupLamports: '1e3'}],
    ['markup empty', {markupLamports: ''}],
    ['rent zero', {tokenAccountRentLamports: '0'}],
    ['rent below the floor (half the 2026-11-28 figure)', {tokenAccountRentLamports: '744219'}],
    ['rent above the documented upper bound', {tokenAccountRentLamports: '2039281'}],
    ['rent not a number', {tokenAccountRentLamports: 'abc'}],
  ] as const)('refuses a carried value #12 could not have produced: %s', (_name, over) => {
    expect(() => sendFeeFor(spl(over))).toThrow(SendFeeError);
  });

  it('the price bounds are per tier: 20 000 001 is refused for normal and accepted for fast', () => {
    expect(() => sendFeeFor(spl({priorityLevel: 'fast', priorityFeeMicroLamports: 20_000_001}))).not.toThrow();
  });

  it('the rent band is inclusive: 744 220 and 2 039 280 are accepted', () => {
    expect(() => sendFeeFor(spl({tokenAccountRentLamports: '744220'}))).not.toThrow();
    expect(() => sendFeeFor(spl({tokenAccountRentLamports: '2039280'}))).not.toThrow();
  });

  it('R2: a SOL send never uses the token-account rent — an unusable one does not stop it', () => {
    expect(sendFeeFor(spl({tokenMint: 'native', tokenAccountRentLamports: '0'})).totalLamports).toBe(5_050n);
  });

  it('the errors carry their codes', () => {
    expect(new SendFeeError().code).toBe('E_SEND_FEE');
    expect(new SendFeeChangedError().code).toBe('E_SEND_FEE_CHANGED');
    expect(new SendFeeChangedError().message).toMatch(/No funds were sent\. Start the send again\./); // Q6 (was /Nothing was sent/)
  });
});

describe('fee copy', () => {
  it('formats lamports as SOL without rounding', () => {
    expect(solAmount(7_000n)).toBe('0.000007 SOL');
    expect(solAmount(5_050n)).toBe('0.00000505 SOL');
    expect(solAmount(1_488_440n)).toBe('0.00148844 SOL');
  });
  it('the SOL-left lines name the real figures', () => {
    expect(feeShortLine(2_000n)).toBe('Not enough SOL for the fees — short by 0.000002 SOL');
    expect(belowMinimumLine(450n, 650_240n, true)).toBe('This would leave 0.00000045 SOL on the account. An account must hold at least 0.00065024 SOL or nothing — send everything (MAX) or leave at least 0.00065024 SOL.');
    expect(belowMinimumLine(93_000n, 650_240n, false)).toBe('After the fees this account would hold 0.000093 SOL. An account must hold at least 0.00065024 SOL or nothing — add SOL before sending.');
  });
});
