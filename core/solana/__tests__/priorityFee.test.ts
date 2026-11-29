import {CEILING, FLOOR, estimatePriorityFee, estimatePriorityFees} from '../priorityFee';
import {RpcForbidden} from '../rpc';

describe('estimatePriorityFee and the coordinator', () => {
  it('an ordinary failure still yields the floor (positive control)', async () => {
    expect(await estimatePriorityFee({getRecentPrioritizationFees: async () => Promise.reject(new Error('timeout'))}, 'normal')).toBe(50_000);
  });

  it('a 403 is not swallowed', async () => {
    await expect(estimatePriorityFee({getRecentPrioritizationFees: async () => Promise.reject(new RpcForbidden('getRecentPrioritizationFees'))}, 'normal')).rejects.toBeInstanceOf(RpcForbidden);
  });
});

describe('estimatePriorityFees — one read, three tiers', () => {
  const reader = (fees: number[]) => {
    let calls = 0;
    return {
      getRecentPrioritizationFees: async () => {
        calls += 1;
        return fees.map(f => ({prioritizationFee: f}));
      },
      calls: () => calls,
    };
  };

  it('reads once and gives each tier what the single-tier estimator gives from the same samples', async () => {
    const samples = [100_000, 200_000, 300_000, 400_000, 600_000, 700_000, 800_000, 900_000, 1_000_000, 2_000_000];
    const r = reader(samples);
    const prices = await estimatePriorityFees(r);
    expect(r.calls()).toBe(1);
    expect(prices).toEqual({
      normal: await estimatePriorityFee(reader(samples), 'normal'),
      fast: await estimatePriorityFee(reader(samples), 'fast'),
      urgent: await estimatePriorityFee(reader(samples), 'urgent'),
    });
    expect(prices.normal).toBeLessThan(prices.fast);
    expect(prices.fast).toBeLessThan(prices.urgent);
  });

  it('a quiet network gives the floors; a hostile one is clamped to the ceilings', async () => {
    expect(await estimatePriorityFees(reader([0, 0, 0]))).toEqual(FLOOR);
    expect(await estimatePriorityFees(reader([Number.MAX_SAFE_INTEGER, Number.NaN, -5]))).toEqual(CEILING);
  });

  it('a fractional sample is discarded, never a price: the tiers stay whole numbers (sendFeeFor refuses a fraction)', async () => {
    // 4 samples; the fraction would be the 50th/75th/90th percentile pick if kept
    const prices = await estimatePriorityFees(reader([1_000_000.5, 1_000_000.5, 1_000_000.5, 1_000_000.5]));
    expect(prices).toEqual(FLOOR);
    const mixed = await estimatePriorityFees(reader([2_000_000, 2_000_000.5, 2_000_000, 2_000_000]));
    expect(Object.values(mixed).every(Number.isSafeInteger)).toBe(true);
    expect(mixed).toEqual({normal: 2_000_000, fast: 2_000_000, urgent: 2_000_000});
  });

  it('an ordinary failure gives the floors', async () => {
    expect(await estimatePriorityFees({getRecentPrioritizationFees: async () => Promise.reject(new Error('timeout'))})).toEqual({normal: 50_000, fast: 150_000, urgent: 500_000});
  });

  it('a 403 is not swallowed', async () => {
    await expect(estimatePriorityFees({getRecentPrioritizationFees: async () => Promise.reject(new RpcForbidden('getRecentPrioritizationFees'))})).rejects.toBeInstanceOf(RpcForbidden);
  });
});
