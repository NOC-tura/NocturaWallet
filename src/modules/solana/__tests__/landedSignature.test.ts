import {findLandedSignature} from '../landedSignature';

const SIG_A = 'sigA';
const SIG_B = 'sigB';

function conn(statuses: Record<string, unknown>) {
  return {
    getSignatureStatus: jest.fn(async (sig: string) => ({value: statuses[sig] ?? null})),
  } as never;
}

// fix round 2 R1: the result is three-way (landed / none / unknown); the assertions below were `null` / the
// landed object before — each `null` is now the case it really was: 'none' when every signature was asked,
// 'unknown' when one could not be (RPC error) or may still confirm (processed).
describe('findLandedSignature', () => {
  it('nothing was ever broadcast → none', async () => {
    expect(await findLandedSignature(conn({}), [])).toEqual({kind: 'none'});
  });

  it('no prior attempt landed (asked, not found) → none', async () => {
    expect(await findLandedSignature(conn({[SIG_A]: null}), [SIG_A])).toEqual({kind: 'none'});
  });

  it('finds a confirmed prior attempt so Retry does not double-send', async () => {
    // The user tapped Retry after a timeout, but the first broadcast DID land.
    // Re-broadcasting here would move the money twice.
    const c = conn({[SIG_A]: {confirmationStatus: 'confirmed', err: null, slot: 42}});
    expect(await findLandedSignature(c, [SIG_A])).toEqual({kind: 'landed', signature: SIG_A, slot: 42});
  });

  it('accepts a finalized attempt', async () => {
    const c = conn({[SIG_A]: {confirmationStatus: 'finalized', err: null, slot: 7}});
    expect(await findLandedSignature(c, [SIG_A])).toEqual({kind: 'landed', signature: SIG_A, slot: 7});
  });

  it('does NOT treat a landed-but-failed tx as landed (none: it moved no funds and cannot land again)', async () => {
    const c = conn({[SIG_A]: {confirmationStatus: 'confirmed', err: {InstructionError: [0, {}]}, slot: 9}});
    expect(await findLandedSignature(c, [SIG_A])).toEqual({kind: 'none'});
  });

  it('a merely processed tx is not landed — and not "none" either: it may still confirm (unknown)', async () => {
    const c = conn({[SIG_A]: {confirmationStatus: 'processed', err: null, slot: 3}});
    expect(await findLandedSignature(c, [SIG_A])).toEqual({kind: 'unknown'});
  });

  it('checks every prior signature, not just the newest', async () => {
    const c = conn({
      [SIG_A]: {confirmationStatus: 'confirmed', err: null, slot: 5},
      [SIG_B]: null,
    });
    expect(await findLandedSignature(c, [SIG_A, SIG_B])).toEqual({kind: 'landed', signature: SIG_A, slot: 5});
  });

  it('R1: the RPC throws → unknown, never "none" (a caller must not sign again on it)', async () => {
    const c = {
      getSignatureStatus: jest.fn(async () => {
        throw new Error('rpc down');
      }),
    } as never;
    expect(await findLandedSignature(c, [SIG_A])).toEqual({kind: 'unknown'});
  });

  it('R1: one could not be asked, another landed → landed (adopt it)', async () => {
    const c = {
      getSignatureStatus: jest.fn(async (sig: string) => {
        if (sig === SIG_A) throw new Error('rpc down');
        return {value: {confirmationStatus: 'confirmed', err: null, slot: 8}};
      }),
    } as never;
    expect(await findLandedSignature(c, [SIG_A, SIG_B])).toEqual({kind: 'landed', signature: SIG_B, slot: 8});
  });

  it('R1: one asked (not found), one could not be asked → unknown', async () => {
    const c = {
      getSignatureStatus: jest.fn(async (sig: string) => {
        if (sig === SIG_B) throw new Error('rpc down');
        return {value: null};
      }),
    } as never;
    expect(await findLandedSignature(c, [SIG_A, SIG_B])).toEqual({kind: 'unknown'});
  });

  it('R2: asks with searchTransactionHistory — the status cache alone misses a transaction older than ~2 minutes', async () => {
    const c = conn({[SIG_A]: null}) as unknown as {getSignatureStatus: jest.Mock};
    await findLandedSignature(c as never, [SIG_A]);
    expect(c.getSignatureStatus).toHaveBeenCalledWith(SIG_A, {searchTransactionHistory: true});
  });
});
