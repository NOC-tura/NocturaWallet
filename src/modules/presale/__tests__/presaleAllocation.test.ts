import {presaleAllocationDisplay} from '../presaleAllocation';
import {formatBalanceForDisplay} from '../../../utils/parseTokenAmount';

describe('presaleAllocationDisplay', () => {
  it('hides when there is no allocation', () => {
    expect(presaleAllocationDisplay({tokensPurchased: '0', referralBonusTokens: '0'}).show).toBe(false);
    expect(presaleAllocationDisplay({tokensPurchased: '', referralBonusTokens: ''}).show).toBe(false);
  });

  it('shows the purchased amount when there is no bonus', () => {
    const r = presaleAllocationDisplay({tokensPurchased: '176282478348', referralBonusTokens: '0'});
    expect(r.show).toBe(true);
    expect(r.nocText).toBe(formatBalanceForDisplay('176282478348', 9, 2));
  });

  it('sums purchased + referral bonus (base units)', () => {
    const r = presaleAllocationDisplay({tokensPurchased: '100000000000', referralBonusTokens: '10000000000'});
    expect(r.show).toBe(true);
    // 100 NOC + 10 NOC = 110 NOC
    expect(r.nocText).toBe(formatBalanceForDisplay('110000000000', 9, 2));
  });

  it('is resilient to a malformed stored value', () => {
    expect(presaleAllocationDisplay({tokensPurchased: 'oops', referralBonusTokens: '0'}).show).toBe(false);
  });

  it('post-M1d §7: an allocation below the shown precision reads "<0.01"', () => {
    expect(presaleAllocationDisplay({tokensPurchased: '100', referralBonusTokens: '0'})).toEqual({show: true, nocText: '<0.01'});
  });

  it('2026-12-06: cut to 2 decimals, never rounded up (399.669… on the phone read 399.67)', () => {
    expect(presaleAllocationDisplay({tokensPurchased: '399669999999', referralBonusTokens: '0'}).nocText).toBe('399.66');
    expect(presaleAllocationDisplay({tokensPurchased: '82544970019', referralBonusTokens: '0'}).nocText).toBe('82.54');
    expect(presaleAllocationDisplay({tokensPurchased: '82549999999', referralBonusTokens: '0'}).nocText).toBe('82.54');
    expect(presaleAllocationDisplay({tokensPurchased: '10000000', referralBonusTokens: '0'}).nocText).toBe('0.01');
    // no carry into the whole part: 1.999… is 1.99, never 2
    expect(presaleAllocationDisplay({tokensPurchased: '1999999999', referralBonusTokens: '0'}).nocText).toBe('1.99');
    // the cut is on the SUM: 0.006 + 0.006 = 0.012 → 0.01
    expect(presaleAllocationDisplay({tokensPurchased: '6000000', referralBonusTokens: '6000000'}).nocText).toBe('0.01');
    // beyond Number's exact range: still exact (bigint)
    expect(presaleAllocationDisplay({tokensPurchased: '123456789012345678999', referralBonusTokens: '0'}).nocText).toBe('123,456,789,012.34');
  });
});
