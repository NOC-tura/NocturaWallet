# Presale Buy — Never Buy Twice, Never Lose a Buy — Implementation Plan (r2)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

## Change log

**r2 — 2026-11-29**, after the Fable review (`presale-plan-review.md`: 2 Critical, 6 Important, 9 Minor) and the owner's answers.

| Review item | What changed in r2 |
|---|---|
| C1 Home-tab tap pops the stack mid-buy | Task 4: the Home tab's `tabPress` is refused while a status screen is watching a buy that may land (D11) + Navigator-level test. Backstop: the open-buy registry (Task 2). |
| C2 unbounded RPC, false "Nothing has been sent yet" | Task 1: `onSigned` callback + `withTimeout` on every signer read and broadcast try. Task 3: the screen starts watching at `onSigned`, a new `sending` stage, `withTimeout` on every read. Tests with never-settling promises. |
| I1 Send #21 stale Back listener | Task 6, its own commit, `isFocused` + Navigator wiring test. Constraint lifted for `TransactionStatusScreen.tsx` for that change only. |
| I2 `isFocused` wiring untested | Task 4 (presale) and Task 6 (Send): Navigator-level tests that fail when the prop is not passed. |
| I3 re-entry while an earlier buy may land | Task 2: a persisted registry of open buys; Task 3 and Task 5 consult it before anything is signed / authorised. It is also the single recorder (once per signature per device). "App kill" leaves Known limits. |
| I4 automatic attempts 2–3 sign unasked | D12: **no automatic new signature, ever.** One authorisation = one signed transaction; the screen re-broadcasts the SAME bytes while the blockhash is valid; a new signature exists only after the user's Retry, and only after expiry + a 30-block margin + a history look-up that said `none`. `MAX_ATTEMPTS` is removed. |
| I5 three untested guards | Task 3: tests 3s (unmount during the Retry look-up), 3q (first-run "stopped"), 3k (USDC branch). |
| I6 mutation rows | Corrected (no row claims 2g/3h for the `maybe` condition; Task 1's row is a concrete mutation). |
| M1 | Full footer JSX. M2: text anchors only, no line numbers for edits. M3: trailer rule. M4: test 3o uses a state the chain can produce. M5: Back on a final state is Done-as-close — the confirm screen is never returned to. M6: a left screen polls every 5 s. M7: backup name in a variable; the 23b "Done secondary" bullet corrected. M8: Solscan link on every state that knows a signature and is not final-success. M9: recorded in Known limits. |
| Owner Q1 | Accepted (D2). |
| Owner Q2 | D7: Done / Back keep the screen mounted only where a buy may still land; on success or a definitive failure they `popTo('Dashboard')`. |
| Owner Q3 | Copy: "Cancel" → "Done"; "Trying again…"; "Wait a few minutes, then check your allocation…" + Solscan link; the "mempool" claim is gone. |
| Owner Q4 | Task 7 Step 5: (a) airplane mode with the minimum amount, (b) ONE real minimum buy only on the owner's "zdaj"; plus Home-tab tap and Send Back checks. No fault switch in the signer. |

r1 is superseded entirely; do not execute from an r1 copy.

---

**Goal:** A presale buy (real mainnet money) is signed once per authorisation, is never signed again while an earlier one could still land — from this screen, another screen, or after an app restart — and a buy that lands is recorded exactly once.

**Architecture:** The signer reports the signed transaction the moment it exists (`onSigned`) and bounds every network call. A small persisted registry (`openBuys`) holds every signed buy until the chain has answered; it gates new signatures and is the only place a landed buy is recorded. The status screen watches from `onSigned`, re-broadcasts the same bytes, never creates a second signature by itself, and tells the navigator whether it may be left. Send's shared modules are reused unchanged; the two status loops stay separate (D1).

**Tech Stack:** React Native 0.84 / TypeScript strict / Zustand + MMKV / React Navigation 7 / Jest + @testing-library/react-native (real timers) / @solana/web3.js 1.99 / @scure/base.

**Spec:** `.superpowers/sdd/2026-11-28-send-fee-truth/final-review.md` lines 437–447; the plan review `presale-plan-review.md` (session scratchpad; its findings are restated in the Change log); the owner's answers of 2026-11-29 (Change log); the Decisions below. Reference implementation: `src/screens/transparent/TransactionStatusScreen.tsx`, `src/modules/solana/sendTransaction.ts`, `src/copy/sendFee.ts`.

## Findings, verified at the call sites (main 645bdc1)

| # | Finding | Where | Verdict |
|---|---|---|---|
| 1 | Done on "stuck" leaves the screen mounted; its loop signs again | `Navigator.tsx` `PresaleBuyStatusNav` → `navigation.navigate('Dashboard')`; `PresaleBuyStatusScreen.tsx` expiry → `attemptSubmit()` | TRUE |
| 2 | The signer loses the signature when the broadcast throws | `presaleBuyModule.ts`, both signers: three tries, then `throw lastErr` | TRUE |
| 3 | Adoption sets success without `onSuccess` | `PresaleBuyStatusScreen.tsx`, both `alreadyLanded` branches | TRUE |
| 4 | Last-attempt "Transaction expired" from the cache-only poll | same file, the `else` of `attempt < MAX_ATTEMPTS` | TRUE |
| A | No Back handling; Back mid-buy unmounts the screen | no `BackHandler` in the file; no `gestureEnabled: false` on the route | TRUE |
| B | An unknown look-up is titled "Purchase failed" | `COPY.failed` | TRUE |
| C | The Home tab pops the stack mid-buy | `createNativeStackNavigator.tsx:63-93` (`tabPress` → `popToTop` unless `defaultPrevented`); the tab bar is never hidden | TRUE (library source; not run on a device) |
| D | No RPC call is bounded | `connection.ts` builds `Connection` without a fetch timeout; `withTimeout.ts` exists and is unused here | TRUE |
| E | A new buy flow knows nothing of an earlier buy that may still land | `issuedSignatures` is a ref of one screen | TRUE |
| F | Attempts 2–3 create new signatures with no authorisation, on a `none` that a lagging node can give | the resubmit branch | TRUE |
| G | Send's #21 Back listener has no focus condition | `TransactionStatusScreen.tsx:590-603` | TRUE (review I1) |

## Decisions

- **D1 — no shared hook.** The two status loops stay separate files; Send's loop is not rewritten. Reused as they are: `findLandedSignature`, `SendMaybeSentError`, `maybeSentOf`, `withTimeout`, and the `sendFee.ts` strings that fit a purchase word for word.
- **D2 — every throw after signing is maybe-sent**, a preflight refusal included (owner Q1: the wait of about a minute is accepted). `skipPreflight: false` and three tries of the same bytes stay.
- **D3 — the signer reports the signed transaction at once**: `onSigned({signature, lastValidBlockHeight, effectiveReferrerAddress, rawTransaction})`, called after `tx.sign` + `serialize` and BEFORE the first broadcast. If the callback throws, nothing is broadcast and the error is a plain (pre-broadcast) error. The signer returns its locally computed signature, not the RPC's echo (a node's answer must not be able to redirect the watch).
- **D4 — every network call is bounded** with the existing `withTimeout`: signer reads 12 s each (a timeout is a plain error: nothing was signed), each broadcast try 12 s (three tries ≈ 38 s, inside a blockhash's life; a timeout after signing is maybe-sent), screen reads 8 s, look-ups 15 s (a timeout is `unknown`). The keychain prompt is user-driven and not bounded.
- **D5 — one registry, one recorder.** `openBuys` (persisted, MMKV public — signatures and addresses are public) holds each signed buy with the record the coordinator is to get. An entry leaves only when the chain answered: landed (→ recorded, capture cleared), landed-and-failed, or expired past the margin with a history look-up of `none`. `recordLandedBuy(signature)` removes-and-records in one synchronous step, so a signature is recorded at most once per device, across screens and restarts. (Server-side dedupe on `txHash` stays unverifiable from this repo — U1.)
- **D6 — the coordinator is told only by `POST /solana/purchase`** (best-effort, never throws). Adoption sends it; a buy that lands while no screen watches is sent by the next `settleOpenBuys()`.
- **D7 — leaving depends on the state (owner Q2).** Where a buy may still land (`stuck`, `unreachable`, a look-up that could not be answered): Done / Back call `onDashboard` (push; the screen stays mounted, watches, records, never signs — `signingStopped`). On `success` and on a definitive failure: Done / Back call `onClose` → `navigation.popTo('Dashboard')`, which removes Presale → Confirm → Status. The confirm screen is never returned to from the status screen.
- **D8 — Back.** Refused with an alert while `submitting` / `sending` / `broadcasting` / `checking`; otherwise it is Done (D7). The listener exists only while the screen is focused (`isFocused` from `useIsFocused()`); iOS swipe off.
- **D9 — 120 s without a usable answer → "Can't reach the network", Done only.** Reads are bounded (D4), so a hanging read counts as no answer.
- **D10 — "expired" is said only after `blockHeight > lastValidBlockHeight + 30` AND a history look-up made after that read said `none`.** The 30-block margin (about 12 s) covers a look-up answered by a node behind the one that gave the height.
- **D11 — the Home tab: refuse the press, do not hide the bar.** The only library path that pops the stack checks `event.defaultPrevented`, so a `tabPress` listener on `HomeTab` that calls `preventDefault()` closes it exactly, also for a programmatic `tabPress`. Hiding the bar would change the layout of a screen the owner drew with it, shift the content when it reappears, and close only the finger path. The listener refuses while any mounted status screen reports "a buy may land" (`presaleBuyWatch()`); while it is in flight it shows the same alert as Back; otherwise it is silent (Done is on the screen). If some other path still unmounts the screen, D5 prevents the second buy.
- **D12 — no automatic second signature (review I4).** Re-broadcasting the SAME signed bytes cannot buy twice by protocol (one signature executes at most once), whatever any RPC node answers. A NEW signature is safe only if the old one is provably dead, and that proof comes from RPC answers. So: automatic = same bytes only (every ~5 s while `blockHeight <= lastValidBlockHeight`); new signature = the user's Retry only, after D10. `MAX_ATTEMPTS` and the resubmit branch are deleted. Cost: under congestion the user taps Retry after about a minute instead of the app trying twice more by itself. Finding 1 disappears structurally (the loop has nothing left that signs); `signingStopped` remains as the guard on Retry.

## Known limits — NOT fixed here (say so in the PR body)

- Under the Jest web3.js mock `tx.sign()` fills the signature with `0xab`: the signer tests prove the signature is *carried*, not that it is the real transaction id (same line as Send, `sendTransaction.ts:257`).
- The registry is per device: the same seed on a second device knows nothing of the first one's open buy.
- Send's #21 has the same unbounded reads and the same automatic re-signing (D4, D12 are presale-only here). Reported for a follow-up; not changed.
- Review M9: nothing calls `useSessionStore.unlock()` / `touchActivity()` today. If auto-lock is wired later, its `navigationRef.reset` will unmount a status screen mid-buy; the registry (D5) is what will keep that from becoming a second buy.
- The new states have design notes but no drawn mockups (Task 7).

## Global Constraints

- Presale is LIVE on mainnet. No real mainnet buy without the owner saying "zdaj" at that moment.
- Honesty beats design: never "Nothing was sent", "No funds were sent" or "failed" while a buy may have landed. "Nothing has been sent yet" only before `onSigned`. "No funds were sent" only after D10.
- Never publish the TGE date (code, comments, tests, commits, design files). Gate: `node scripts/check-no-tge-date.mjs`.
- User-facing copy: English. Chat replies to the owner: Slovenian.
- TypeScript strict: no `any`, no `@ts-ignore`. No `// TODO`.
- Tests: real timers + `waitFor`; **no `jest.useFakeTimers()`**. Time jumps by spying `Date.now` only.
- Every new test is mutation-checked: break the line it guards, see it red, restore. If a listed test stays green, first re-read the row (is the mutation the one written?); only then treat the test as wrong.
- Do NOT run `npx prettier --write`, `git stash`, or kill processes. Do not push.
- No fault-injection switch, test flag or debug path in the live signer or screen.
- Shared code: `landedSignature.ts`, `sendTransaction.ts`, `withTimeout.ts`, `src/copy/sendFee.ts` are NOT edited. `TransactionStatusScreen.tsx` is edited ONLY in Task 6 (the focus condition).
- Edits are located by the quoted text, never by line number.
- Commit trailer: the attribution line your own session specifies; if it specifies none, `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. The commit blocks below show `<TRAILER>`.

## Review Focus

1. Try 1 of the broadcast times out, tries 2–3 are refused by preflight → maybe-sent, not a plain failure. (Task 1, 1b)
2. A broadcast try that never settles → the signer still ends (maybe-sent) within three bounded tries. (Task 1, 1f)
3. The registry survives an app restart and a buy that lands while nothing watches is recorded once by the next settle. (Task 2, 2c, 2g)
4. The signer hangs after `onSigned` → the screen already watches, shows no "Nothing has been sent yet", and records the buy when it lands. (Task 3, 3b)
5. A buy opened by another screen / an earlier run blocks a new signature until the chain answers. (Task 3, 3t; Task 5, 5a)
6. A stale mounted status screen must not handle Back or lose its `isFocused` wiring. (Task 4, 4d, 4g; Task 6, 6a, 6b)

## File Structure

| File | Change | Responsibility |
|---|---|---|
| `src/modules/presale/presaleBuyModule.ts` | modify | one `signAndBroadcast`; `onSigned`; timeouts; `PresaleBuyMaybeSentError` |
| `src/modules/presale/__tests__/presaleBuyModule.test.ts` | modify | signer tests |
| `src/store/zustand/presaleOpenBuyStore.ts` | create | persisted list of open buys |
| `src/modules/presale/openBuys.ts` | create | add / drop / record-once / settle; the "may be left?" watch flag |
| `src/modules/presale/__tests__/openBuys.test.ts` | create | registry tests |
| `src/copy/presaleBuy.ts` | create | presale status copy |
| `src/screens/presale/PresaleBuyStatusScreen.tsx` | modify | state machine, footer, Back |
| `src/screens/presale/__tests__/PresaleBuyStatusScreen.resend.test.tsx` | create | screen tests |
| `src/screens/presale/__tests__/PresaleBuyStatusScreen.lookup.test.tsx` | modify (one `beforeEach` line) | reset the registry between tests |
| `src/screens/presale/PresaleBuyConfirmScreen.tsx` | modify | refuse to authorise over an open buy |
| `src/screens/presale/__tests__/PresaleBuyConfirmScreen.openBuy.test.tsx` | create | its test |
| `src/app/Navigator.tsx` | modify | `isFocused`, `onClose`, `gestureEnabled`, Home `tabPress` |
| `src/app/__tests__/statusScreenWiring.test.tsx` | create | Navigator-level wiring tests (presale + Send) |
| `src/screens/transparent/TransactionStatusScreen.tsx` (+ its test) | modify (Task 6 only) | focus condition on #21's Back |
| `/home/user/Downloads/index.html`, `screen.md` | modify, dated backups | #23 and #21 notes |

---

### Task 1: The signer reports the signed buy at once and never hangs

**Files:**
- Modify: `src/modules/presale/presaleBuyModule.ts`
- Test: `src/modules/presale/__tests__/presaleBuyModule.test.ts`

**Interfaces — Produces:**

```ts
export interface SignedPresaleBuy {
  signature: string;
  lastValidBlockHeight: number;
  effectiveReferrerAddress: string | null;
  /** the signed bytes — public data; re-sending them can never buy twice */
  rawTransaction: Uint8Array;
}
export interface SubmitPresaleBuyOptions {
  /** called once, after signing and BEFORE the first broadcast; if it throws, nothing is broadcast */
  onSigned?: (signed: SignedPresaleBuy) => void;
}
export const PRE_SIGN_READ_TIMEOUT_MS = 12_000;
export const BROADCAST_TRY_TIMEOUT_MS = 12_000;
export class PresaleBuyMaybeSentError extends SendMaybeSentError {
  readonly effectiveReferrerAddress: string | null;
  constructor(signature: string, lastValidBlockHeight: number, broadcastError: unknown, effectiveReferrerAddress: string | null);
}
export function submitPresaleBuySol(solLamports: bigint, scheme: TransparentScheme, opts?: SubmitPresaleBuyOptions): Promise<{signature: string; lastValidBlockHeight: number; effectiveReferrerAddress: string | null}>;
export function submitPresaleBuyStablecoin(token: StablecoinToken, amountBaseUnits: bigint, scheme: TransparentScheme, opts?: SubmitPresaleBuyOptions): Promise<{signature: string; lastValidBlockHeight: number; effectiveReferrerAddress: string | null}>;
```

Behaviour: errors before `tx.sign` (keychain, any read, a read's timeout, a throwing `onSigned`) are plain errors. When all three broadcast tries throw or time out: `PresaleBuyMaybeSentError` (`code === 'E_SEND_MAYBE_SENT'`). The returned `signature` is the locally computed one.

- [ ] **Step 1: Write the failing tests**

At the very top of the test file (jest hoists it) add a cap so a timeout test takes milliseconds — the real constants are asserted separately in 1h:

```ts
// presale-buy-resend: every bounded call ends after at most 60 ms in this suite (the real bounds are asserted in 1h)
jest.mock('../../solana/withTimeout', () => {
  const actual = jest.requireActual('../../solana/withTimeout') as typeof import('../../solana/withTimeout');
  return {...actual, withTimeout: <T,>(p: Promise<T>, ms: number, label?: string) => actual.withTimeout(p, Math.min(ms, 60), label)};
});
```

Next to the imports above `describe('Task 4 — bundle register_referrer into the buy tx', …)` add:

```ts
import {base58} from '@scure/base';
import {maybeSentOf} from '../../solana/landedSignature';
import {PRE_SIGN_READ_TIMEOUT_MS, BROADCAST_TRY_TIMEOUT_MS} from '../presaleBuyModule';
```

In the four existing `submit*` tests replace `expect(res.signature).toBe('sig-deadbeef');` (two occurrences) with `expect(res.signature).toBe(base58.encode(new Uint8Array(64).fill(0xab)));` — D3: the signer returns its own signature.

Append inside `describe('Task 4 — …')`:

```ts
  describe('presale-buy-resend: the signed buy is reported at once and every call is bounded', () => {
    // the web3.js mock's tx.sign() fills the signature with 0xab (__mocks__/@solana/web3.js.ts)
    const SIGNED = base58.encode(new Uint8Array(64).fill(0xab));
    const never = () => new Promise<never>(() => undefined);
    const connectionWith = (send: jest.Mock, blockhash: () => Promise<unknown> = async () => ({blockhash: '11111111111111111111111111111111', lastValidBlockHeight: 7})) =>
      jest.spyOn(connectionMod, 'getConnection').mockReturnValue({getLatestBlockhash: blockhash, sendRawTransaction: send} as never);
    const noAllocation = () =>
      jest.spyOn(presaleBuyModule, 'fetchAllocationRef').mockResolvedValue({exists: false, referrer: null, purchaseCount: 0});

    it('1a: every try throws → maybe-sent with the locally known signature, the expiry and the referrer', async () => {
      useReferralCaptureStore.getState().setCapturedReferrer(CAPTURED_REF);
      noAllocation();
      const send = jest.fn(async () => {
        throw new Error('socket hang up');
      });
      connectionWith(send);
      const err = await submitPresaleBuySol(2_000_000_000n, SCHEME).catch((e: unknown) => e);
      expect(maybeSentOf(err)).toEqual({signature: SIGNED, lastValidBlockHeight: 7});
      expect((err as {effectiveReferrerAddress?: unknown}).effectiveReferrerAddress).toBe(CAPTURED_REF);
      expect((err as Error).message).toBe('socket hang up');
      expect(send).toHaveBeenCalledTimes(3);
    }, 15_000);

    it('1b (Review Focus 1): try 1 throws, tries 2–3 are refused by preflight → still maybe-sent', async () => {
      noAllocation();
      const send = jest.fn().mockRejectedValueOnce(new Error('timeout')).mockRejectedValue(new Error('Transaction simulation failed: This transaction has already been processed'));
      connectionWith(send);
      const err = await submitPresaleBuySol(2_000_000_000n, SCHEME).catch((e: unknown) => e);
      expect(maybeSentOf(err)).toEqual({signature: SIGNED, lastValidBlockHeight: 7});
      expect((err as {effectiveReferrerAddress?: unknown}).effectiveReferrerAddress).toBeNull();
    }, 15_000);

    it('1c: try 1 throws, try 2 succeeds → a normal return with the LOCAL signature; the same bytes were sent both times', async () => {
      noAllocation();
      const send = jest.fn().mockRejectedValueOnce(new Error('timeout')).mockResolvedValue('whatever-the-node-says');
      connectionWith(send);
      const res = await submitPresaleBuySol(2_000_000_000n, SCHEME);
      expect(res).toEqual({signature: SIGNED, lastValidBlockHeight: 7, effectiveReferrerAddress: null});
      expect(send).toHaveBeenCalledTimes(2);
      expect(send.mock.calls[1][0]).toBe(send.mock.calls[0][0]);
    }, 15_000);

    it('1d: the stablecoin signer does the same', async () => {
      useReferralCaptureStore.getState().setCapturedReferrer(CAPTURED_REF);
      noAllocation();
      const send = jest.fn(async () => {
        throw new Error('socket hang up');
      });
      connectionWith(send);
      const onSigned = jest.fn();
      const err = await submitPresaleBuyStablecoin('USDC', 25_000_000n, SCHEME, {onSigned}).catch((e: unknown) => e);
      expect(maybeSentOf(err)).toEqual({signature: SIGNED, lastValidBlockHeight: 7});
      expect((err as {effectiveReferrerAddress?: unknown}).effectiveReferrerAddress).toBe(CAPTURED_REF);
      expect(onSigned).toHaveBeenCalledTimes(1);
    }, 15_000);

    it('1e (control): the blockhash read fails → a plain error, onSigned never called, nothing broadcast', async () => {
      noAllocation();
      const send = jest.fn();
      const onSigned = jest.fn();
      connectionWith(send, async () => {
        throw new Error('rpc down');
      });
      const err = await submitPresaleBuySol(2_000_000_000n, SCHEME, {onSigned}).catch((e: unknown) => e);
      expect(maybeSentOf(err)).toBeNull();
      expect(onSigned).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
    });

    it('1f (Review Focus 2): a broadcast try that never settles → three bounded tries, then maybe-sent', async () => {
      noAllocation();
      const send = jest.fn(never);
      connectionWith(send);
      const err = await submitPresaleBuySol(2_000_000_000n, SCHEME).catch((e: unknown) => e);
      expect(maybeSentOf(err)).toEqual({signature: SIGNED, lastValidBlockHeight: 7});
      expect(send).toHaveBeenCalledTimes(3);
    }, 15_000);

    it('1g: a pre-sign read that never settles → a plain timeout error; nothing signed, nothing broadcast', async () => {
      noAllocation();
      const send = jest.fn();
      const onSigned = jest.fn();
      connectionWith(send, never);
      const err = await submitPresaleBuySol(2_000_000_000n, SCHEME, {onSigned}).catch((e: unknown) => e);
      expect((err as Error).name).toBe('TimeoutError');
      expect(maybeSentOf(err)).toBeNull();
      expect(onSigned).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
    });

    it('1h: the real bounds — three tries fit inside a blockhash (about 60 s)', () => {
      expect(PRE_SIGN_READ_TIMEOUT_MS).toBe(12_000);
      expect(BROADCAST_TRY_TIMEOUT_MS).toBe(12_000);
      expect(3 * (BROADCAST_TRY_TIMEOUT_MS + 800)).toBeLessThan(45_000);
    });

    it('1i: onSigned gets the signature, expiry, referrer and the bytes BEFORE the first broadcast', async () => {
      useReferralCaptureStore.getState().setCapturedReferrer(CAPTURED_REF);
      noAllocation();
      const order: string[] = [];
      const send = jest.fn(async () => {
        order.push('send');
        return 'x';
      });
      connectionWith(send);
      const onSigned = jest.fn(() => {
        order.push('signed');
      });
      await submitPresaleBuySol(2_000_000_000n, SCHEME, {onSigned});
      expect(order).toEqual(['signed', 'send']);
      expect(onSigned).toHaveBeenCalledWith({signature: SIGNED, lastValidBlockHeight: 7, effectiveReferrerAddress: CAPTURED_REF, rawTransaction: send.mock.calls[0][0]});
    });

    it('1j: onSigned throws → nothing is broadcast and the error is plain (the buy cannot have left the device)', async () => {
      noAllocation();
      const send = jest.fn();
      connectionWith(send);
      const err = await submitPresaleBuySol(2_000_000_000n, SCHEME, {
        onSigned: () => {
          throw new Error('registry write failed');
        },
      }).catch((e: unknown) => e);
      expect((err as Error).message).toBe('registry write failed');
      expect(maybeSentOf(err)).toBeNull();
      expect(send).not.toHaveBeenCalled();
    });
  });
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx jest src/modules/presale/__tests__/presaleBuyModule.test.ts --forceExit`
Expected: 1a, 1b, 1c (signature), 1d, 1f (hangs to its 15 s timeout), 1g (hangs), 1h (imports undefined), 1i, 1j FAIL, plus the two edited `'sig-deadbeef'` expectations. 1e passes for its first two assertions only if `onSigned` is ignored — note what you see.

- [ ] **Step 3: Implement**

Imports (top of `presaleBuyModule.ts`): add `type TransactionInstruction` to the `@solana/web3.js` import, and

```ts
import {base58} from '@scure/base';
import {SendMaybeSentError} from '../solana/landedSignature';
import {withTimeout} from '../solana/withTimeout';
```

Directly above `const keychainManager = new KeychainManager();` add:

```ts
/** what the signer tells its caller the moment a buy is signed */
export interface SignedPresaleBuy {
  signature: string;
  lastValidBlockHeight: number;
  effectiveReferrerAddress: string | null;
  /** the signed bytes — public data; re-sending them can never buy twice */
  rawTransaction: Uint8Array;
}
export interface SubmitPresaleBuyOptions {
  /** called once, after signing and BEFORE the first broadcast; if it throws, nothing is broadcast */
  onSigned?: (signed: SignedPresaleBuy) => void;
}

/** React Native's fetch has no timeout: each read before signing is bounded (a timeout signs nothing) */
export const PRE_SIGN_READ_TIMEOUT_MS = 12_000;
/** each of the three broadcast tries; 3 × (12 s + 0.8 s) stays inside a blockhash's life */
export const BROADCAST_TRY_TIMEOUT_MS = 12_000;

/**
 * A presale buy whose broadcast threw or timed out AFTER it was signed. The RPC may have accepted it (a
 * timeout, a reset connection, or an earlier try that got through while a later one was refused as "already
 * processed"), so it can still land until its blockhash expires. `code` is SendMaybeSentError's.
 */
export class PresaleBuyMaybeSentError extends SendMaybeSentError {
  readonly effectiveReferrerAddress: string | null;
  constructor(signature: string, lastValidBlockHeight: number, broadcastError: unknown, effectiveReferrerAddress: string | null) {
    super(signature, lastValidBlockHeight, broadcastError);
    this.name = 'PresaleBuyMaybeSentError';
    this.effectiveReferrerAddress = effectiveReferrerAddress;
  }
}

type ResolvedReferrer = Awaited<ReturnType<typeof resolveReferrer>>;
```

Replace BOTH `submitPresaleBuyStablecoin` and `submitPresaleBuySol` (the whole functions, with their doc comments) by:

```ts
/**
 * Sign ONE buy with the transparent keypair and broadcast it. The 64-byte secret key is zero-filled in
 * finally. Order: keychain → bounded reads (referrer, priority fee, blockhash, treasury) → sign → onSigned →
 * up to three bounded tries of the SAME bytes (the network dedups by signature, so a repeat cannot buy
 * twice). skipPreflight is FALSE (Helius's skipPreflight=true path is ~60 s slow for program transactions).
 *
 * From the moment it is signed the buy can land. If every try throws or times out the caller gets
 * PresaleBuyMaybeSentError — EVERY rejection, a preflight refusal too: after a first try that timed out,
 * "already processed" on the next means it is in, and the error text cannot tell the cases apart.
 */
async function signAndBroadcast(
  scheme: TransparentScheme,
  instructionsFor: (user: PublicKey, priorityFee: number, r: ResolvedReferrer, treasury: PublicKey) => TransactionInstruction[],
  opts: SubmitPresaleBuyOptions | undefined,
): Promise<{signature: string; lastValidBlockHeight: number; effectiveReferrerAddress: string | null}> {
  const mnemonic = await keychainManager.retrieveSeed();
  const seed = await mnemonicToSeed(mnemonic);
  const {secretKey} = deriveTransparentKeypair(seed, scheme);
  zeroize(seed);
  try {
    const signer = Keypair.fromSecretKey(secretKey);
    const captured = useReferralCaptureStore.getState().capturedReferrer;
    const r = await withTimeout(self.resolveReferrer(signer.publicKey, captured), PRE_SIGN_READ_TIMEOUT_MS, 'presale referrer read');
    const connection = getConnection();
    const priorityFee = await withTimeout(estimatePriorityFee(connection, 'fast'), PRE_SIGN_READ_TIMEOUT_MS, 'priority fee read');
    const {blockhash, lastValidBlockHeight} = await withTimeout(connection.getLatestBlockhash(), PRE_SIGN_READ_TIMEOUT_MS, 'blockhash read');
    const treasury = await withTimeout(self.fetchTreasury(), PRE_SIGN_READ_TIMEOUT_MS, 'presale treasury read');
    const message = new TransactionMessage({
      payerKey: signer.publicKey,
      recentBlockhash: blockhash,
      instructions: instructionsFor(signer.publicKey, priorityFee, r, treasury),
    }).compileToV0Message();
    const tx = new VersionedTransaction(message);
    tx.sign([signer]);
    const raw = tx.serialize();
    // the fee payer's signature IS the transaction id — known here, whatever the network later answers
    const signature = base58.encode(tx.signatures[0]);
    const effectiveReferrerAddress = r.effectiveReferrerAddress;
    // nothing has left the device yet: a throw here is a plain error
    opts?.onSigned?.({signature, lastValidBlockHeight, effectiveReferrerAddress, rawTransaction: raw});
    let lastErr: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await withTimeout(connection.sendRawTransaction(raw, {skipPreflight: false, maxRetries: 2}), BROADCAST_TRY_TIMEOUT_MS, 'presale broadcast');
        return {signature, lastValidBlockHeight, effectiveReferrerAddress};
      } catch (e) {
        lastErr = e;
        await new Promise(res => setTimeout(res, 800));
      }
    }
    throw new PresaleBuyMaybeSentError(signature, lastValidBlockHeight, lastErr, effectiveReferrerAddress);
  } finally {
    zeroize(secretKey);
  }
}

/** Sign + broadcast a USDC/USDT purchase (see signAndBroadcast). */
export function submitPresaleBuyStablecoin(
  token: StablecoinToken,
  amountBaseUnits: bigint,
  scheme: TransparentScheme,
  opts?: SubmitPresaleBuyOptions,
): Promise<{signature: string; lastValidBlockHeight: number; effectiveReferrerAddress: string | null}> {
  return signAndBroadcast(
    scheme,
    (user, priorityFee, r, treasury) =>
      buildStablecoinInstructions(user, token, amountBaseUnits, priorityFee, r, treasury, derivedStablecoinAccount(user, token)),
    opts,
  );
}

/** Sign + broadcast the SOL purchase (see signAndBroadcast). */
export function submitPresaleBuySol(
  solLamports: bigint,
  scheme: TransparentScheme,
  opts?: SubmitPresaleBuyOptions,
): Promise<{signature: string; lastValidBlockHeight: number; effectiveReferrerAddress: string | null}> {
  return signAndBroadcast(scheme, (user, priorityFee, r, treasury) => buildBuyInstructions(user, solLamports, priorityFee, r, treasury), opts);
}
```

The argument order of `buildBuyInstructions` and `buildStablecoinInstructions` is copied from the two functions being replaced — compare with the deleted code before saving; the existing "bundles register + purchase" tests are the check.

- [ ] **Step 4: Run to verify they pass**

Run: `npx jest src/modules/presale/__tests__/presaleBuyModule.test.ts --forceExit` — expected: PASS, all.
Run: `npx tsc --noEmit` — expected: no output.

- [ ] **Step 5: Mutation checks (each: see red, restore)**

| Mutation in `signAndBroadcast` | Must go red |
|---|---|
| final `throw` → `throw lastErr instanceof Error ? lastErr : new Error('x');` | 1a, 1b, 1d, 1f |
| `effectiveReferrerAddress` → `null` in the final `throw` | 1a, 1d |
| return the RPC's string (`return {signature: await withTimeout(…), …}`) | 1c and the two edited tests |
| re-serialize in the loop (`sendRawTransaction(tx.serialize(), …)`) | 1c (`toBe` identity) |
| remove `withTimeout` around `sendRawTransaction` | 1f (test times out) |
| remove `withTimeout` around `getLatestBlockhash` | 1g (test times out) |
| move the `opts?.onSigned?.(…)` line below the `for` loop | 1i (order), 1j |
| wrap the `onSigned` call in `try { … } catch {}` | 1j |
| move `const signature = …` + the `onSigned` call above `connection.getLatestBlockhash()` is impossible (no tx yet) — instead: wrap the whole `try` body's errors as `PresaleBuyMaybeSentError('x', 0, e, null)` in a `catch` | 1e, 1g, 1j |

- [ ] **Step 6: Commit**

```bash
git add src/modules/presale/presaleBuyModule.ts src/modules/presale/__tests__/presaleBuyModule.test.ts
git commit -m "fix(presale): the signer reports a signed buy at once, bounds every call, and never loses a signature

One signAndBroadcast for SOL and stablecoin. onSigned fires after signing and
before the first broadcast; every read and every broadcast try has a timeout;
when all three tries throw or time out the caller gets
PresaleBuyMaybeSentError (signature, expiry, referrer) instead of a bare
error. The returned signature is the locally computed one.

<TRAILER>"
```

---

### Task 2: A registry of open buys — the gate before any new signature, and the only recorder

**Files:**
- Create: `src/store/zustand/presaleOpenBuyStore.ts`
- Create: `src/modules/presale/openBuys.ts`
- Test: `src/modules/presale/__tests__/openBuys.test.ts`

**Interfaces — Produces:**

```ts
// presaleOpenBuyStore.ts
export interface OpenPresaleBuy {
  signature: string;
  lastValidBlockHeight: number;
  /** what the coordinator is told when this signature lands (txHash === signature) */
  record: PresalePurchaseRecord;
}
export const usePresaleOpenBuyStore: /* zustand */ {buys: OpenPresaleBuy[]};

// openBuys.ts
export const EXPIRY_MARGIN_BLOCKS = 30;
export const SETTLE_READ_TIMEOUT_MS = 8_000;
export const SETTLE_LOOKUP_TIMEOUT_MS = 15_000;
export function addOpenBuy(buy: OpenPresaleBuy): void;
export function listOpenBuys(): OpenPresaleBuy[];
export function dropOpenBuys(signatures: readonly string[]): void;
/** remove + record in one synchronous step; false when the signature is not open (already recorded or dropped) */
export function recordLandedBuy(signature: string): boolean;
export interface SettledBuys { landed: Array<OpenPresaleBuy & {slot: number | null}>; open: OpenPresaleBuy[] }
/** ask the chain about every open buy except `ignore`; landed ones are recorded and removed, dead ones removed */
export function settleOpenBuys(ignore?: readonly string[]): Promise<SettledBuys>;
export interface PresaleBuyWatch { inFlight: boolean }
export function setPresaleBuyWatch(owner: object, watch: PresaleBuyWatch | null): void;
/** null when no mounted status screen is watching a buy that may still land */
export function presaleBuyWatch(): PresaleBuyWatch | null;
```

- [ ] **Step 1: Write the failing tests**

`src/modules/presale/__tests__/openBuys.test.ts`:

```ts
/**
 * presale-buy-resend: the registry of signed presale buys whose outcome the chain has not yet given.
 * It gates a new signature and is the only place a landed buy is recorded (once per signature).
 */
jest.mock('../../solana/withTimeout', () => {
  const actual = jest.requireActual('../../solana/withTimeout') as typeof import('../../solana/withTimeout');
  return {...actual, withTimeout: <T,>(p: Promise<T>, ms: number, label?: string) => actual.withTimeout(p, Math.min(ms, 60), label)};
});
const mockStatus = jest.fn();
const mockHeight = jest.fn();
jest.mock('../../solana/connection', () => ({getConnection: () => ({getSignatureStatus: mockStatus, getBlockHeight: mockHeight})}));
const mockRecord = jest.fn(async (_rec: unknown) => undefined);
jest.mock('../presaleModule', () => ({recordPresalePurchase: (rec: unknown) => mockRecord(rec)}));
const mockDisk = new Map<string, string>();
jest.mock('../../../store/mmkv/instances', () => ({
  mmkvPublic: {
    set: (k: string, v: string) => void mockDisk.set(k, v),
    getString: (k: string) => mockDisk.get(k),
    getBoolean: () => false,
    remove: (k: string) => void mockDisk.delete(k),
  },
  mmkvSecure: jest.fn().mockReturnValue(null),
  initSecureMmkv: jest.fn(),
  onSecureMmkvReady: jest.fn(),
  onSecureMmkvReset: jest.fn(),
}));

import {
  addOpenBuy,
  listOpenBuys,
  dropOpenBuys,
  recordLandedBuy,
  settleOpenBuys,
  setPresaleBuyWatch,
  presaleBuyWatch,
  EXPIRY_MARGIN_BLOCKS,
} from '../openBuys';
import {usePresaleOpenBuyStore, type OpenPresaleBuy} from '../../../store/zustand/presaleOpenBuyStore';
import {useReferralCaptureStore} from '../../../store/zustand/referralCaptureStore';

const REF = 'Ref11111111111111111111111111111111111111111';
const buy = (signature: string, lastValidBlockHeight: number, referrerAddress?: string): OpenPresaleBuy => ({
  signature,
  lastValidBlockHeight,
  record: {txHash: signature, buyerAddress: 'Buyer', paymentToken: 'SOL', paymentAmount: 1, nocAmount: 1000, usdValue: 100, stage: 1, referrerAddress},
});
const NOT_FOUND = {value: null};
const confirmed = (slot: number) => ({value: {confirmationStatus: 'confirmed', slot}});
const never = () => new Promise<never>(() => undefined);

beforeEach(() => {
  usePresaleOpenBuyStore.setState({buys: []});
  useReferralCaptureStore.getState().clearCapturedReferrer();
  mockStatus.mockReset();
  mockHeight.mockReset();
  mockRecord.mockClear();
});

it('2a: add / list / drop; adding the same signature twice keeps one entry', () => {
  addOpenBuy(buy('A', 10));
  addOpenBuy(buy('A', 10));
  addOpenBuy(buy('B', 20));
  expect(listOpenBuys().map(b => b.signature)).toEqual(['A', 'B']);
  dropOpenBuys(['A']);
  expect(listOpenBuys().map(b => b.signature)).toEqual(['B']);
});

it('2b: recordLandedBuy records ONCE, clears the captured referrer, and a second call does nothing', () => {
  useReferralCaptureStore.getState().setCapturedReferrer(REF);
  addOpenBuy(buy('A', 10, REF));
  expect(recordLandedBuy('A')).toBe(true);
  expect(recordLandedBuy('A')).toBe(false);
  expect(mockRecord).toHaveBeenCalledTimes(1);
  expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({txHash: 'A', referrerAddress: REF}));
  expect(useReferralCaptureStore.getState().capturedReferrer).toBeNull();
  expect(listOpenBuys()).toEqual([]);
});

it('2c (Review Focus 3): the list is written to storage and read back by a fresh store (an app restart)', () => {
  addOpenBuy(buy('A', 10, REF));
  const onDisk = mockDisk.get('noctura-presale-open-buys');
  expect(onDisk).toContain('"A"');
  usePresaleOpenBuyStore.setState({buys: []}); // memory lost…
  mockDisk.set('noctura-presale-open-buys', onDisk as string); // …storage kept
  void usePresaleOpenBuyStore.persist.rehydrate();
  expect(listOpenBuys().map(b => b.signature)).toEqual(['A']);
});

it('2d: settle — a buy still inside its blockhash and not found stays open; nothing is recorded', async () => {
  addOpenBuy(buy('A', 100));
  mockHeight.mockResolvedValue(50);
  mockStatus.mockResolvedValue(NOT_FOUND);
  expect(await settleOpenBuys()).toEqual({landed: [], open: [expect.objectContaining({signature: 'A'})]});
  expect(mockRecord).not.toHaveBeenCalled();
});

it('2e: settle — expired but INSIDE the margin stays open; past the margin and not found is dropped', async () => {
  addOpenBuy(buy('A', 100));
  mockStatus.mockResolvedValue(NOT_FOUND);
  mockHeight.mockResolvedValue(100 + EXPIRY_MARGIN_BLOCKS);
  expect((await settleOpenBuys()).open.map(b => b.signature)).toEqual(['A']);
  mockHeight.mockResolvedValue(100 + EXPIRY_MARGIN_BLOCKS + 1);
  expect(await settleOpenBuys()).toEqual({landed: [], open: []});
  expect(listOpenBuys()).toEqual([]);
  expect(mockRecord).not.toHaveBeenCalled();
});

it('2f: settle — the height is read BEFORE the look-up (a buy that lands in between is seen by the look-up)', async () => {
  addOpenBuy(buy('A', 100));
  const order: string[] = [];
  mockHeight.mockImplementation(async () => {
    order.push('height');
    return 500;
  });
  mockStatus.mockImplementation(async () => {
    order.push('status');
    return NOT_FOUND;
  });
  await settleOpenBuys();
  expect(order).toEqual(['height', 'status']);
  expect(mockStatus).toHaveBeenCalledWith('A', {searchTransactionHistory: true});
});

it('2g (Review Focus 3): settle — a buy that landed while nothing watched is recorded once, removed, and returned with its slot', async () => {
  useReferralCaptureStore.getState().setCapturedReferrer(REF);
  addOpenBuy(buy('A', 100, REF));
  mockHeight.mockResolvedValue(500);
  mockStatus.mockResolvedValue(confirmed(77));
  const first = await settleOpenBuys();
  expect(first.landed).toEqual([expect.objectContaining({signature: 'A', slot: 77})]);
  expect(first.open).toEqual([]);
  expect((await settleOpenBuys()).landed).toEqual([]);
  expect(mockRecord).toHaveBeenCalledTimes(1);
  expect(useReferralCaptureStore.getState().capturedReferrer).toBeNull();
});

it('2h: settle — a look-up that rejects, or a height that cannot be read, never drops a buy', async () => {
  addOpenBuy(buy('A', 100));
  mockHeight.mockResolvedValue(500);
  mockStatus.mockRejectedValue(new Error('rpc down'));
  expect((await settleOpenBuys()).open.map(b => b.signature)).toEqual(['A']);
  mockHeight.mockRejectedValue(new Error('rpc down'));
  mockStatus.mockResolvedValue(NOT_FOUND);
  expect((await settleOpenBuys()).open.map(b => b.signature)).toEqual(['A']);
});

it('2i: settle — reads that never settle end (bounded) and leave the buy open', async () => {
  addOpenBuy(buy('A', 100));
  mockHeight.mockImplementation(never);
  mockStatus.mockImplementation(never);
  expect((await settleOpenBuys()).open.map(b => b.signature)).toEqual(['A']);
}, 10_000);

it('2j: settle — `ignore` leaves those signatures untouched and unasked; an empty registry asks nothing', async () => {
  expect(await settleOpenBuys()).toEqual({landed: [], open: []});
  expect(mockHeight).not.toHaveBeenCalled();
  addOpenBuy(buy('A', 100));
  expect(await settleOpenBuys(['A'])).toEqual({landed: [], open: []});
  expect(mockStatus).not.toHaveBeenCalled();
  expect(listOpenBuys().map(b => b.signature)).toEqual(['A']);
});

it('2k: the watch flag — any owner watching makes it non-null; in flight wins; clearing one owner keeps the other', () => {
  const a = {};
  const b = {};
  expect(presaleBuyWatch()).toBeNull();
  setPresaleBuyWatch(a, {inFlight: false});
  setPresaleBuyWatch(b, {inFlight: true});
  expect(presaleBuyWatch()).toEqual({inFlight: true});
  setPresaleBuyWatch(b, null);
  expect(presaleBuyWatch()).toEqual({inFlight: false});
  setPresaleBuyWatch(a, null);
  expect(presaleBuyWatch()).toBeNull();
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx jest src/modules/presale/__tests__/openBuys.test.ts --forceExit`
Expected: FAIL — `Cannot find module '../openBuys'`.

- [ ] **Step 3: Implement**

`src/store/zustand/presaleOpenBuyStore.ts`:

```ts
import {create} from 'zustand';
import {persist, createJSONStorage} from 'zustand/middleware';
import {mmkvPublicStorage} from '../mmkv/publicAdapter';
import type {PresalePurchaseRecord} from '../../../core/presale/record';

/** A presale buy that was SIGNED and whose outcome the chain has not yet given. */
export interface OpenPresaleBuy {
  signature: string;
  lastValidBlockHeight: number;
  /** what the coordinator is told when this signature lands (txHash === signature) */
  record: PresalePurchaseRecord;
}

interface PresaleOpenBuyState {
  buys: OpenPresaleBuy[];
}

/**
 * Persisted to mmkvPublic: a signature, a block height and the purchase record are public data (they are on
 * chain or sent to the coordinator in clear). Persisted so that an app restart does not forget a buy that
 * may still land. Read and written only through modules/presale/openBuys.ts.
 */
export const usePresaleOpenBuyStore = create<PresaleOpenBuyState>()(
  persist((): PresaleOpenBuyState => ({buys: []}), {
    name: 'noctura-presale-open-buys',
    storage: createJSONStorage(() => mmkvPublicStorage),
  }),
);
```

`src/modules/presale/openBuys.ts`:

```ts
/**
 * Signed presale buys whose outcome is not yet known (presale-buy-resend, 2026-11-29).
 *
 * A buy enters when it is SIGNED (before its first broadcast) and leaves only when the chain has answered:
 *  - it landed → recorded with the coordinator (once), the captured referrer cleared;
 *  - it landed and failed → nothing moved;
 *  - its blockhash expired more than EXPIRY_MARGIN_BLOCKS ago AND a history look-up made after that height
 *    read did not find it → it can no longer land.
 * While an entry exists nothing new may be signed: not by the status screen, not by a new buy flow, not
 * after an app restart. Removing and recording is one synchronous step (recordLandedBuy), so a signature is
 * recorded at most once on this device whoever notices it first.
 */
import {getConnection} from '../solana/connection';
import {findLandedSignature, type LandedLookup} from '../solana/landedSignature';
import {withTimeout} from '../solana/withTimeout';
import {recordPresalePurchase} from './presaleModule';
import {usePresaleOpenBuyStore, type OpenPresaleBuy} from '../../store/zustand/presaleOpenBuyStore';
import {useReferralCaptureStore} from '../../store/zustand/referralCaptureStore';

export type {OpenPresaleBuy};

/**
 * "Expired" is believed only this many blocks past lastValidBlockHeight (about 12 s): the height and the
 * look-up can be answered by different nodes, one behind the other.
 */
export const EXPIRY_MARGIN_BLOCKS = 30;
export const SETTLE_READ_TIMEOUT_MS = 8_000;
export const SETTLE_LOOKUP_TIMEOUT_MS = 15_000;

export function listOpenBuys(): OpenPresaleBuy[] {
  return usePresaleOpenBuyStore.getState().buys;
}

export function addOpenBuy(buy: OpenPresaleBuy): void {
  const buys = listOpenBuys();
  if (buys.some(b => b.signature === buy.signature)) {
    return;
  }
  usePresaleOpenBuyStore.setState({buys: [...buys, buy]});
}

export function dropOpenBuys(signatures: readonly string[]): void {
  const buys = listOpenBuys();
  const kept = buys.filter(b => !signatures.includes(b.signature));
  if (kept.length !== buys.length) {
    usePresaleOpenBuyStore.setState({buys: kept});
  }
}

/** Remove + record in one synchronous step. False when the signature is not open (recorded or dropped before). */
export function recordLandedBuy(signature: string): boolean {
  const buy = listOpenBuys().find(b => b.signature === signature);
  if (!buy) {
    return false;
  }
  dropOpenBuys([signature]);
  if (buy.record.buyerAddress) {
    // best-effort archive; never throws (core/presale/record.ts)
    void recordPresalePurchase(buy.record);
  }
  // A referred purchase consumes the captured referrer (the on-chain bonus is one-time).
  if (buy.record.referrerAddress) {
    useReferralCaptureStore.getState().clearCapturedReferrer();
  }
  return true;
}

export interface SettledBuys {
  /** landed since the last look: now recorded and removed */
  landed: Array<OpenPresaleBuy & {slot: number | null}>;
  /** may still land, or could not be asked about — nothing new may be signed */
  open: OpenPresaleBuy[];
}

/** Ask the chain about every open buy except `ignore`. Bounded; never throws. */
export async function settleOpenBuys(ignore: readonly string[] = []): Promise<SettledBuys> {
  const buys = listOpenBuys().filter(b => !ignore.includes(b.signature));
  const settled: SettledBuys = {landed: [], open: []};
  if (buys.length === 0) {
    return settled;
  }
  const connection = getConnection();
  // the height FIRST: a buy that is past its expiry at this read cannot land after it, so the look-up below is final
  let height: number | null = null;
  try {
    height = await withTimeout(connection.getBlockHeight(), SETTLE_READ_TIMEOUT_MS, 'block height read');
  } catch {
    height = null;
  }
  for (const buy of buys) {
    let found: LandedLookup;
    try {
      found = await withTimeout(findLandedSignature(connection, [buy.signature]), SETTLE_LOOKUP_TIMEOUT_MS, 'presale look-up');
    } catch {
      found = {kind: 'unknown'};
    }
    if (found.kind === 'landed') {
      if (recordLandedBuy(buy.signature)) {
        settled.landed.push({...buy, slot: found.slot});
      }
    } else if (found.kind === 'none' && height !== null && height > buy.lastValidBlockHeight + EXPIRY_MARGIN_BLOCKS) {
      dropOpenBuys([buy.signature]);
    } else {
      settled.open.push(buy);
    }
  }
  return settled;
}

/** What a mounted status screen says about leaving it: a buy it watches may still land. */
export interface PresaleBuyWatch {
  /** preparing / sending / pending / checking — leaving is refused with an alert */
  inFlight: boolean;
}

const watches = new Map<object, PresaleBuyWatch>();

export function setPresaleBuyWatch(owner: object, watch: PresaleBuyWatch | null): void {
  if (watch === null) {
    watches.delete(owner);
  } else {
    watches.set(owner, watch);
  }
}

/** Null when no mounted status screen is watching a buy that may still land. */
export function presaleBuyWatch(): PresaleBuyWatch | null {
  if (watches.size === 0) {
    return null;
  }
  return {inFlight: [...watches.values()].some(w => w.inFlight)};
}
```

- [ ] **Step 4: Run to verify they pass**

Run: `npx jest src/modules/presale/__tests__/openBuys.test.ts --forceExit` — expected: PASS (11).
Run: `npx tsc --noEmit` — expected: no output.

If 2c fails because `persist.rehydrate()` is asynchronous in the installed zustand, `await` it in the test — do not weaken the assertion.

- [ ] **Step 5: Mutation checks**

| Mutation in `openBuys.ts` | Must go red |
|---|---|
| `addOpenBuy`: remove the `some(...)` guard | 2a |
| `recordLandedBuy`: remove `dropOpenBuys([signature]);` | 2b (2 records), 2g |
| `recordLandedBuy`: remove the `clearCapturedReferrer()` block | 2b, 2g |
| store: remove the `persist(...)` wrapper | 2c |
| `settleOpenBuys`: `> buy.lastValidBlockHeight + EXPIRY_MARGIN_BLOCKS` → `> buy.lastValidBlockHeight` | 2e |
| `settleOpenBuys`: move the height read below the loop's look-up | 2f |
| `settleOpenBuys`: `found.kind === 'none' &&` → drop on `'unknown'` too | 2h |
| `settleOpenBuys`: `height !== null &&` removed and `height = Infinity` on a failed read | 2h (second half) |
| remove `withTimeout` around `getBlockHeight` | 2i (times out) |
| remove the `ignore` filter | 2j |
| `presaleBuyWatch`: `some` → `every` | 2k |

- [ ] **Step 6: Commit**

```bash
git add src/store/zustand/presaleOpenBuyStore.ts src/modules/presale/openBuys.ts src/modules/presale/__tests__/openBuys.test.ts
git commit -m "feat(presale): a persisted registry of signed buys whose outcome is not yet known

A buy enters when it is signed and leaves only when the chain answered
(landed, landed-and-failed, or expired past a 30-block margin and not found).
While one is open nothing new may be signed. Removing and recording is one
step, so a landed buy is recorded once per device, whoever notices it.

<TRAILER>"
```

---

### Task 3: The status screen — one signature per authorisation, watched from the moment it is signed

**Files:**
- Create: `src/copy/presaleBuy.ts`
- Modify: `src/screens/presale/PresaleBuyStatusScreen.tsx`
- Create: `src/screens/presale/__tests__/PresaleBuyStatusScreen.resend.test.tsx`
- Modify: `src/screens/presale/__tests__/PresaleBuyStatusScreen.lookup.test.tsx` (registry reset only)

**Interfaces:**
- Consumes: Task 1 (`SubmitPresaleBuyOptions.onSigned`, maybe-sent error shape), Task 2 (`addOpenBuy`, `dropOpenBuys`, `recordLandedBuy`, `settleOpenBuys`, `setPresaleBuyWatch`, `EXPIRY_MARGIN_BLOCKS`).
- Produces: props `onDashboard: () => void` (leave, keep mounted) and **`onClose: () => void`** (final states); `export const UNREACHABLE_DONE_MS = 120_000`; stages `'submitting' | 'sending' | 'broadcasting' | 'checking' | 'success' | 'failed' | 'stuck' | 'unreachable'`; module const `IN_FLIGHT`; component values `mayLand: boolean`, `leave()`, `close()`, `done()` (Task 4 uses them); testIDs `presale-status-wait`, `presale-status-retry`, `presale-status-done`, `presale-status-details`, `presale-status-solscan`.

- [ ] **Step 1: Copy file**

`src/copy/presaleBuy.ts`:

```ts
/**
 * Copy of the presale buy status screen (presale-buy-resend, 2026-11-29; owner-approved wording of the same
 * day: "Trying again…", "Wait a few minutes, then check your allocation…", no "mempool"). English only.
 * Strings identical to the transparent Send's are imported from ./sendFee by the screen.
 * Rules: "Nothing has been sent yet" only before the buy is signed; "No funds were sent" only after its
 * blockhash expired past the margin AND a history look-up did not find it.
 */

/** keychain and the reads before signing — nothing exists yet */
export const BUY_PREPARING = 'Preparing your order…';
/** signed, the signer is still handing it to the network */
export const BUY_SENDING = 'Sending your order…';
export const BUY_SENDING_SUB = 'It is signed and on its way to the network.';
export const BUY_SENDING_CTA = 'Sending…';

/** a Retry while an earlier attempt WAS issued */
export const BUY_RESENDING = 'Trying again…';
export const BUY_RESENDING_SUB = 'An earlier attempt was sent. It is checked first, so the same purchase is never made twice.';

/** 90 s without a confirmation — says only what the app knows */
export const BUY_STUCK_SUB = 'It has not been confirmed yet.';

/** the broadcast failed after the buy was signed — the network may have it */
export const BUY_MAYBE_SENT_SUB = 'The connection failed while sending. The network may still have this purchase, so it is not sent again while it can still arrive.';
/** past the margin and not found — only now may a Retry sign again */
export const BUY_MAYBE_SENT_EXPIRED = 'It did not reach the network in time and can no longer arrive. No funds were sent. Tap Retry to buy again.';
export const BUY_EXPIRED = "Transaction expired — the network didn't include it in time. No funds were sent. Tap Retry.";

/** what the user can do when the app cannot tell */
export const BUY_CHECK_LATER = 'Wait a few minutes, then check your allocation on the Presale screen before buying again.';
export const BUY_UNREACHABLE_SUB = `This purchase may still arrive. ${BUY_CHECK_LATER}`;

/** hardware Back / the Home tab while preparing, sending, pending or checking */
export const BUY_BACK_BLOCKED_TITLE = 'Purchase in progress';
export const BUY_BACK_BLOCKED_BODY = 'Stay on this screen until the result is shown. Leaving now could let the same purchase be made twice.';

/** the screen was left with Done (or Back) before the result was known — it never signs again */
export const BUY_LEFT_NOT_REBOUGHT = `This purchase was closed before it finished, so it is not sent again from here. ${BUY_CHECK_LATER}`;

/** a buy signed by another screen / before a restart has not been answered by the chain yet */
export const BUY_EARLIER_OPEN_TITLE = 'An earlier purchase is still being checked';
export const BUY_EARLIER_OPEN = 'It may still arrive, so nothing new was signed. Try again in a moment.';
/** …and one that turned out to have landed */
export const BUY_EARLIER_ARRIVED_TITLE = 'An earlier purchase has arrived';
export const BUY_EARLIER_ARRIVED = 'Nothing new was signed. Check your allocation on the Presale screen before buying again.';

export const BUY_SOLSCAN_LINK = 'View on Solscan →';
```

- [ ] **Step 2: Write the failing tests**

In `PresaleBuyStatusScreen.lookup.test.tsx` add the import `import {usePresaleOpenBuyStore} from '../../../store/zustand/presaleOpenBuyStore';` and, as the first line of its `beforeEach`, `usePresaleOpenBuyStore.setState({buys: []});` (its first test leaves a buy open on purpose; the registry now outlives a screen). Also add `onClose={jest.fn()}` to its `<PresaleBuyStatusScreen …>`.

Create `src/screens/presale/__tests__/PresaleBuyStatusScreen.resend.test.tsx`:

```tsx
/**
 * presale-buy-resend (2026-11-29). A presale buy is real mainnet money: one probe per way it could be bought
 * twice or lost. Real timers; only Date.now is moved (no jest fake timers: they hang with async act on
 * Node 22 CI). Bounded reads end after at most 300 ms here.
 */
import React from 'react';
import {render, waitFor, fireEvent, act} from '@testing-library/react-native';
import {SafeAreaProvider} from 'react-native-safe-area-context';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';

jest.mock('../../../modules/solana/withTimeout', () => {
  const actual = jest.requireActual('../../../modules/solana/withTimeout') as typeof import('../../../modules/solana/withTimeout');
  return {...actual, withTimeout: <T,>(p: Promise<T>, ms: number, label?: string) => actual.withTimeout(p, Math.min(ms, 300), label)};
});
const mockSubmitSol = jest.fn();
const mockSubmitStable = jest.fn();
jest.mock('../../../modules/presale/presaleBuyModule', () => ({
  submitPresaleBuySol: (...a: unknown[]) => mockSubmitSol(...a),
  submitPresaleBuyStablecoin: (...a: unknown[]) => mockSubmitStable(...a),
  estimateNocForSol: () => 1000,
  estimateNocForUsd: () => 1000,
}));
jest.mock('../../../modules/keyDerivation/derivationScheme', () => ({loadTransparentScheme: () => ({kind: 'slip10', account: 0})}));
const mockRecord = jest.fn(async (_rec: unknown) => undefined);
jest.mock('../../../modules/presale/presaleModule', () => ({recordPresalePurchase: (rec: unknown) => mockRecord(rec)}));
jest.mock('../../../hooks/useResolvedPrices', () => ({useResolvedPrices: () => ({prices: {native: {usd: 100}}, havePrices: true})}));
const mockStatus = jest.fn();
const mockHeight = jest.fn();
const mockResend = jest.fn();
jest.mock('../../../modules/solana/connection', () => ({
  getConnection: () => ({getSignatureStatus: mockStatus, getBlockHeight: mockHeight, sendRawTransaction: mockResend}),
}));
jest.mock('../../../store/mmkv/instances', () => ({
  mmkvPublic: {set: jest.fn(), getString: jest.fn(), getBoolean: jest.fn().mockReturnValue(false), remove: jest.fn()},
  mmkvSecure: jest.fn().mockReturnValue(null),
  initSecureMmkv: jest.fn(),
  onSecureMmkvReady: jest.fn(),
  onSecureMmkvReset: jest.fn(),
}));

import {PresaleBuyStatusScreen} from '../PresaleBuyStatusScreen';
import {useWalletStore} from '../../../store/zustand/walletStore';
import {useReferralCaptureStore} from '../../../store/zustand/referralCaptureStore';
import {usePresaleOpenBuyStore} from '../../../store/zustand/presaleOpenBuyStore';
import {addOpenBuy, listOpenBuys, presaleBuyWatch} from '../../../modules/presale/openBuys';

const {SendMaybeSentError} = jest.requireActual('../../../modules/solana/landedSignature') as typeof import('../../../modules/solana/landedSignature');
const {BackHandler, Alert} = jest.requireActual('react-native') as typeof import('react-native');

const BUYER = 'Buyer1111111111111111111111111111111111111';
const REF = 'Ref11111111111111111111111111111111111111111';
const RAW = new Uint8Array([1, 2, 3]);
const sent = (signature: string, lastValidBlockHeight: number, effectiveReferrerAddress: string | null = null) => ({signature, lastValidBlockHeight, effectiveReferrerAddress});
const maybeSent = (signature: string, lastValidBlockHeight: number, referrer: string | null) =>
  Object.assign(new SendMaybeSentError(signature, lastValidBlockHeight, new Error('socket hang up')), {effectiveReferrerAddress: referrer});
/** a signer as Task 1 built it: it reports the signed buy first; then its broadcast ends as told */
const signs =
  (signature: string, lastValidBlockHeight: number, referrer: string | null, end: 'accepted' | 'maybe' | 'never') =>
  async (...a: unknown[]) => {
    const opts = a[a.length - 1] as {onSigned?: (s: object) => void} | undefined;
    opts?.onSigned?.({signature, lastValidBlockHeight, effectiveReferrerAddress: referrer, rawTransaction: RAW});
    if (end === 'never') return new Promise(() => undefined);
    if (end === 'maybe') throw maybeSent(signature, lastValidBlockHeight, referrer);
    return sent(signature, lastValidBlockHeight, referrer);
  };
const NOT_FOUND = {value: null};
const confirmed = (slot: number) => ({value: {confirmationStatus: 'confirmed', slot}});
const LANDED_FAILED = {value: {confirmationStatus: 'confirmed', slot: 9, err: {InstructionError: [0, 'Custom']}}};
const rpcDown = async () => {
  throw new Error('rpc down');
};
const never = () => new Promise<never>(() => undefined);
/** the poll is cache-only (no config); every decision goes through the history look-up */
const statusBy = (poll: (sig: string) => unknown, history: (sig: string) => unknown) =>
  mockStatus.mockImplementation(async (sig: string, cfg?: {searchTransactionHistory?: boolean}) => (cfg?.searchTransactionHistory ? history(sig) : poll(sig)));
const openBuy = (signature: string, lastValidBlockHeight: number) => ({
  signature,
  lastValidBlockHeight,
  record: {txHash: signature, buyerAddress: BUYER, paymentToken: 'SOL' as const, paymentAmount: 1, nocAmount: 1000, usdValue: 100, stage: 1},
});

let backHandlers: Array<() => boolean | null | undefined> = [];
let addListener: jest.SpyInstance;
let alertSpy: jest.SpyInstance;
let nowSpy: jest.SpyInstance | null = null;
const jumpClock = (ms: number) => {
  const realNow = Date.now.bind(Date);
  nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => realNow() + ms);
};
const tick = (ms: number) => act(async () => void (await new Promise(r => setTimeout(r, ms))));

interface Handlers {
  onDashboard: jest.Mock;
  onClose: jest.Mock;
}
const screen = (h: Handlers, paymentToken: 'SOL' | 'USDC' = 'SOL') => (
  <QueryClientProvider client={new QueryClient()}>
    <SafeAreaProvider initialMetrics={{insets: {top: 0, bottom: 0, left: 0, right: 0}, frame: {x: 0, y: 0, width: 0, height: 0}}}>
      <PresaleBuyStatusScreen paymentToken={paymentToken} amountBaseUnits="1000000000" onDashboard={h.onDashboard} onClose={h.onClose} />
    </SafeAreaProvider>
  </QueryClientProvider>
);
const show = (paymentToken: 'SOL' | 'USDC' = 'SOL') => {
  const h: Handlers = {onDashboard: jest.fn(), onClose: jest.fn()};
  return {...render(screen(h, paymentToken)), ...h};
};

beforeEach(() => {
  mockSubmitSol.mockReset();
  mockSubmitStable.mockReset();
  mockStatus.mockReset();
  mockHeight.mockReset();
  mockResend.mockReset().mockResolvedValue('x');
  mockRecord.mockClear();
  usePresaleOpenBuyStore.setState({buys: []});
  useWalletStore.setState({publicKey: BUYER});
  useReferralCaptureStore.getState().clearCapturedReferrer();
  backHandlers = [];
  addListener = jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_e, h) => {
    backHandlers.push(h);
    return {remove: () => (backHandlers = backHandlers.filter(x => x !== h))};
  });
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
});
afterEach(() => {
  addListener.mockRestore();
  alertSpy.mockRestore();
  nowSpy?.mockRestore();
  nowSpy = null;
});

describe('C2 — the copy is true at every moment and nothing can hang the screen', () => {
  it('3a: before signing "Preparing your order…" / "Nothing has been sent yet"; once signed "Sending your order…" (never "Nothing has been sent yet"), the buy is in the registry; accepted → "Order pending"', async () => {
    let release: () => void = () => undefined;
    mockSubmitSol.mockImplementationOnce(async (...a: unknown[]) => {
      await new Promise<void>(res => (release = res));
      return signs('P1', 1000, null, 'never')(...a);
    });
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByText('Preparing your order…')).toBeTruthy());
    expect(r.getByText('Nothing has been sent yet')).toBeTruthy();
    expect(listOpenBuys()).toEqual([]);
    await act(async () => release());
    await waitFor(() => expect(r.getByText('Sending your order…')).toBeTruthy());
    expect(r.queryByText('Nothing has been sent yet')).toBeNull();
    expect(listOpenBuys().map(b => b.signature)).toEqual(['P1']);
    r.unmount();

    mockSubmitSol.mockImplementationOnce(signs('P2', 1000, null, 'accepted'));
    usePresaleOpenBuyStore.setState({buys: []});
    const s = show();
    await waitFor(() => expect(s.getByText('Order pending')).toBeTruthy());
    s.unmount();
  });

  it('3b (Review Focus 4, RV2): the signer never returns after signing → the buy is watched anyway: it confirms → "Purchase complete", recorded once', async () => {
    useReferralCaptureStore.getState().setCapturedReferrer(REF);
    mockSubmitSol.mockImplementationOnce(signs('P1', 1000, REF, 'never'));
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByText('Sending your order…')).toBeTruthy());
    mockStatus.mockResolvedValue(confirmed(41));
    await waitFor(() => expect(r.getByText('Purchase complete')).toBeTruthy());
    expect(r.getByText('41')).toBeTruthy();
    expect(mockRecord).toHaveBeenCalledTimes(1);
    expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({txHash: 'P1', buyerAddress: BUYER, paymentToken: 'SOL', referrerAddress: REF}));
    expect(useReferralCaptureStore.getState().capturedReferrer).toBeNull();
    expect(listOpenBuys()).toEqual([]);
    r.unmount();
  });

  it('3c (RV1): reads that never settle are bounded → after UNREACHABLE_DONE_MS "Can\'t reach the network", Done and the Solscan link, no Retry', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 1000, null, 'accepted'));
    mockStatus.mockImplementation(never);
    mockHeight.mockImplementation(never);
    const r = show();
    await waitFor(() => expect(r.getByText('Order pending')).toBeTruthy());
    jumpClock(121_000);
    await waitFor(() => expect(r.getByText("Can't reach the network")).toBeTruthy(), {timeout: 10_000});
    expect(r.getByText('This purchase may still arrive. Wait a few minutes, then check your allocation on the Presale screen before buying again.')).toBeTruthy();
    expect(r.getByTestId('presale-status-done')).toBeTruthy();
    expect(r.getByTestId('presale-status-solscan')).toBeTruthy();
    expect(r.queryByTestId('presale-status-retry')).toBeNull();
    expect(mockSubmitSol).toHaveBeenCalledTimes(1);
    r.unmount();
  }, 30_000);
});

describe('finding 2 — a broadcast that failed after signing is watched, never bought again while it can land', () => {
  it('3d: "May have been sent — checking", no Retry, no Done; it confirms → recorded with the referrer the error carried; 1 signature', async () => {
    mockSubmitSol.mockRejectedValueOnce(maybeSent('P1', 1000, REF)); // a signer that only throws (no onSigned)
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByText('May have been sent — checking')).toBeTruthy());
    expect(r.queryByText('Purchase failed')).toBeNull();
    expect(r.queryByTestId('presale-status-retry')).toBeNull();
    expect(r.queryByTestId('presale-status-done')).toBeNull();
    mockStatus.mockResolvedValue(confirmed(70));
    await waitFor(() => expect(r.getByText('Purchase complete')).toBeTruthy());
    expect(mockSubmitSol).toHaveBeenCalledTimes(1);
    expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({txHash: 'P1', referrerAddress: REF}));
    r.unmount();
  });

  it('3e (probe: broadcast throws, then Retry): no Retry until past the margin AND not found; the Retry asks about that signature in history before signing', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 10, null, 'maybe')).mockImplementationOnce(signs('P2', 1000, null, 'accepted'));
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByText('May have been sent — checking')).toBeTruthy());
    await waitFor(() => expect(mockHeight).toHaveBeenCalled(), {timeout: 15_000});
    expect(r.queryByTestId('presale-status-retry')).toBeNull();
    mockHeight.mockResolvedValue(100);
    await waitFor(() => expect(r.getByText(/can no longer arrive\. No funds were sent\. Tap Retry/)).toBeTruthy(), {timeout: 15_000});
    expect(mockSubmitSol).toHaveBeenCalledTimes(1);
    expect(listOpenBuys()).toEqual([]);
    const before = mockStatus.mock.calls.length;
    fireEvent.press(r.getByTestId('presale-status-retry'));
    await waitFor(() => expect(mockSubmitSol).toHaveBeenCalledTimes(2));
    expect(mockStatus.mock.calls.slice(before).some(c => c[0] === 'P1' && (c[1] as {searchTransactionHistory?: boolean} | undefined)?.searchTransactionHistory === true)).toBe(true);
    r.unmount();
  }, 45_000);

  it('3f (probe): it expired but DID land (the poll never saw it) → adopted at expiry, recorded, never offered as a Retry', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 10, null, 'maybe'));
    statusBy(() => NOT_FOUND, sig => (sig === 'P1' ? confirmed(88) : NOT_FOUND));
    mockHeight.mockResolvedValue(100);
    const r = show();
    await waitFor(() => expect(r.getByText('Purchase complete')).toBeTruthy(), {timeout: 15_000});
    expect(r.getByText('88')).toBeTruthy();
    expect(mockSubmitSol).toHaveBeenCalledTimes(1);
    expect(mockRecord).toHaveBeenCalledTimes(1);
    expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({txHash: 'P1'}));
    r.unmount();
  }, 30_000);

  it('3g (probe: unknown look-up): every status read rejects, the height says expired → still checking; no "No funds were sent", no Retry, the buy stays in the registry', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 10, null, 'maybe'));
    mockStatus.mockImplementation(rpcDown);
    mockHeight.mockResolvedValue(100);
    const r = show();
    await waitFor(() => expect(r.getByText('May have been sent — checking')).toBeTruthy());
    await waitFor(() => expect(mockHeight.mock.calls.length).toBeGreaterThanOrEqual(2), {timeout: 15_000});
    expect(r.getByText('May have been sent — checking')).toBeTruthy();
    expect(r.queryByText(/No funds were sent/)).toBeNull();
    expect(r.queryByTestId('presale-status-retry')).toBeNull();
    expect(listOpenBuys().map(b => b.signature)).toEqual(['P1']);
    r.unmount();
  }, 30_000);

  it('3h: a maybe-sent error with no referrer field is still watched; recorded with no referrer', async () => {
    mockSubmitSol.mockRejectedValueOnce(new SendMaybeSentError('P1', 1000, new Error('timeout')));
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByText('May have been sent — checking')).toBeTruthy());
    mockStatus.mockResolvedValue(confirmed(5));
    await waitFor(() => expect(r.getByText('Purchase complete')).toBeTruthy());
    expect((mockRecord.mock.calls[0][0] as {referrerAddress?: string}).referrerAddress).toBeUndefined();
    r.unmount();
  });

  it('3i (control): an error before signing is "Purchase failed" with Retry at once; nothing in the registry', async () => {
    mockSubmitSol.mockRejectedValueOnce(new Error('rpc down'));
    const r = show();
    await waitFor(() => expect(r.getByText('Purchase failed')).toBeTruthy());
    expect(r.getByTestId('presale-status-retry')).toBeTruthy();
    expect(r.queryByText('May have been sent — checking')).toBeNull();
    expect(listOpenBuys()).toEqual([]);
    r.unmount();
  });

  it('3j: maybe-sent and nothing answers for UNREACHABLE_DONE_MS → "Can\'t reach the network", only Done', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 10, null, 'maybe'));
    mockStatus.mockImplementation(rpcDown);
    mockHeight.mockImplementation(rpcDown);
    const r = show();
    await waitFor(() => expect(r.getByText('May have been sent — checking')).toBeTruthy());
    expect(r.queryByTestId('presale-status-done')).toBeNull();
    jumpClock(121_000);
    await waitFor(() => expect(r.getByText("Can't reach the network")).toBeTruthy(), {timeout: 5_000});
    expect(r.getByTestId('presale-status-done')).toBeTruthy();
    expect(r.queryByTestId('presale-status-retry')).toBeNull();
    r.unmount();
  }, 20_000);

  it('3k (review I5): the stablecoin branch — USDC maybe-sent is watched and recorded as USDC', async () => {
    mockSubmitStable.mockImplementationOnce(signs('U1', 1000, null, 'maybe'));
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0);
    const r = show('USDC');
    await waitFor(() => expect(r.getByText('May have been sent — checking')).toBeTruthy());
    expect(mockSubmitStable.mock.calls[0][0]).toBe('USDC');
    mockStatus.mockResolvedValue(confirmed(12));
    await waitFor(() => expect(r.getByText('Purchase complete')).toBeTruthy());
    expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({txHash: 'U1', paymentToken: 'USDC'}));
    expect(mockSubmitSol).not.toHaveBeenCalled();
    r.unmount();
  });
});

describe('D12 — one authorisation, one signature', () => {
  it('3l (probe): the buy expires and is not on chain → NO second signature by itself: "Transaction expired" + Retry; while it was valid the SAME bytes were re-sent', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 10, null, 'accepted')).mockImplementationOnce(signs('P2', 1000, null, 'accepted'));
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(5); // still valid
    const r = show();
    await waitFor(() => expect(mockResend).toHaveBeenCalled(), {timeout: 15_000});
    expect(mockResend.mock.calls[0][0]).toBe(RAW);
    expect(r.getByText('Order pending')).toBeTruthy();
    mockHeight.mockResolvedValue(100);
    await waitFor(() => expect(r.getByText(/Transaction expired/)).toBeTruthy(), {timeout: 15_000});
    expect(r.getByTestId('presale-status-retry')).toBeTruthy();
    expect(mockSubmitSol).toHaveBeenCalledTimes(1);
    expect(mockRecord).not.toHaveBeenCalled();
    r.unmount();
  }, 45_000);

  it('3m (D10): expired but INSIDE the 30-block margin → nothing is concluded and nothing is re-sent; past it → expired', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 10, null, 'accepted'));
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(40); // 10 + 30: expired, inside the margin
    const r = show();
    await waitFor(() => expect(mockHeight.mock.calls.length).toBeGreaterThanOrEqual(2), {timeout: 20_000});
    expect(r.getByText('Order pending')).toBeTruthy();
    expect(r.queryByTestId('presale-status-retry')).toBeNull();
    expect(mockResend).not.toHaveBeenCalled();
    mockHeight.mockResolvedValue(41);
    await waitFor(() => expect(r.getByText(/Transaction expired/)).toBeTruthy(), {timeout: 15_000});
    r.unmount();
  }, 45_000);
});

describe('finding 3 — an adopted buy is recorded like a watched one', () => {
  it('3n: at expiry the look-up finds it on chain → success, its slot, ONE record with its referrer, the capture cleared, 1 signature', async () => {
    useReferralCaptureStore.getState().setCapturedReferrer(REF);
    mockSubmitSol.mockImplementationOnce(signs('P1', 10, REF, 'accepted'));
    statusBy(() => NOT_FOUND, sig => (sig === 'P1' ? confirmed(77) : NOT_FOUND));
    mockHeight.mockResolvedValue(100);
    const r = show();
    await waitFor(() => expect(r.getByText('Purchase complete')).toBeTruthy(), {timeout: 15_000});
    expect(r.getByText('77')).toBeTruthy();
    expect(mockSubmitSol).toHaveBeenCalledTimes(1);
    expect(mockRecord).toHaveBeenCalledTimes(1);
    expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({txHash: 'P1', referrerAddress: REF}));
    expect(useReferralCaptureStore.getState().capturedReferrer).toBeNull();
    r.unmount();
  }, 30_000);

  it('3o: "expired" was a lagging node — the Retry finds the buy on chain → adopted and recorded, nothing is signed', async () => {
    let visible = false;
    mockSubmitSol.mockImplementationOnce(signs('P1', 10, null, 'accepted')).mockImplementationOnce(signs('P2', 1000, null, 'accepted'));
    statusBy(() => NOT_FOUND, sig => (sig === 'P1' && visible ? confirmed(31) : NOT_FOUND));
    mockHeight.mockResolvedValue(100);
    const r = show();
    await waitFor(() => expect(r.getByTestId('presale-status-retry')).toBeTruthy(), {timeout: 15_000});
    visible = true;
    fireEvent.press(r.getByTestId('presale-status-retry'));
    await waitFor(() => expect(r.getByText('Purchase complete')).toBeTruthy());
    expect(mockSubmitSol).toHaveBeenCalledTimes(1);
    // the entry was dropped at "expired", so the screen records it from what it kept
    expect(mockRecord).toHaveBeenCalledTimes(1);
    expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({txHash: 'P1', buyerAddress: BUYER}));
    r.unmount();
  }, 30_000);

  it('3p: a Retry whose look-up cannot be answered → "Could not check yet" (never "Purchase failed"), nothing signed', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 1000, null, 'accepted'));
    mockStatus.mockResolvedValue(LANDED_FAILED);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByTestId('presale-status-retry')).toBeTruthy());
    mockStatus.mockImplementation(rpcDown);
    fireEvent.press(r.getByTestId('presale-status-retry'));
    await waitFor(() => expect(r.getByText('Could not check yet')).toBeTruthy());
    expect(r.queryByText('Purchase failed')).toBeNull();
    expect(mockSubmitSol).toHaveBeenCalledTimes(1);
    r.unmount();
  });
});

describe('finding 1 — after Done the screen watches and records, and never signs', () => {
  it('3q (probe, review I5): Done, then Retry on the same still-mounted screen → refused ("closed before it finished"), no Retry button, 1 signature', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 1000, null, 'accepted')).mockImplementationOnce(signs('P2', 1000, null, 'accepted'));
    mockStatus.mockResolvedValue(LANDED_FAILED);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByTestId('presale-status-retry')).toBeTruthy());
    fireEvent.press(r.getByTestId('presale-status-done')); // the navigator would pop; here the screen stays
    expect(r.onClose).toHaveBeenCalledTimes(1);
    fireEvent.press(r.getByTestId('presale-status-retry'));
    await waitFor(() => expect(r.getByText(/closed before it finished/)).toBeTruthy());
    expect(r.queryByTestId('presale-status-retry')).toBeNull();
    expect(mockSubmitSol).toHaveBeenCalledTimes(1);
    r.unmount();
  });

  it('3r: Done on "Taking longer than usual" (keeps the screen), and the buy lands afterwards → "Purchase complete", recorded once', async () => {
    useReferralCaptureStore.getState().setCapturedReferrer(REF);
    mockSubmitSol.mockImplementationOnce(signs('P1', 1000, REF, 'accepted'));
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByText('Order pending')).toBeTruthy());
    jumpClock(91_000);
    await waitFor(() => expect(r.getByText('Taking longer than usual')).toBeTruthy(), {timeout: 5_000});
    expect(r.getByText('It has not been confirmed yet.')).toBeTruthy();
    expect(r.queryByText(/mempool/)).toBeNull();
    fireEvent.press(r.getByTestId('presale-status-done'));
    expect(r.onDashboard).toHaveBeenCalledTimes(1);
    expect(r.onClose).not.toHaveBeenCalled();
    mockStatus.mockResolvedValue(confirmed(55));
    await waitFor(() => expect(r.getByText('Purchase complete')).toBeTruthy(), {timeout: 15_000}); // a left screen polls every 5 s
    expect(mockRecord).toHaveBeenCalledTimes(1);
    expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({txHash: 'P1', referrerAddress: REF}));
    r.unmount();
  }, 30_000);

  it('3s (review I5): the screen unmounts while the Retry look-up is pending; the look-up then says "not found" → nothing is signed', async () => {
    let answer: (v: unknown) => void = () => undefined;
    mockSubmitSol.mockImplementationOnce(signs('P1', 1000, null, 'accepted')).mockImplementationOnce(signs('P2', 1000, null, 'accepted'));
    mockStatus.mockResolvedValue(LANDED_FAILED);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByTestId('presale-status-retry')).toBeTruthy());
    statusBy(() => NOT_FOUND, () => new Promise(res => (answer = res)));
    fireEvent.press(r.getByTestId('presale-status-retry'));
    await tick(50);
    r.unmount();
    answer(NOT_FOUND);
    await tick(200);
    expect(mockSubmitSol).toHaveBeenCalledTimes(1);
  });
});

describe('I3 — a buy this screen did not issue blocks a new signature until the chain answers', () => {
  it('3t (Review Focus 5): an open earlier buy → "An earlier purchase is still being checked", nothing signed, Solscan link; once it has arrived → said so, recorded once, still nothing signed; once the registry is clear → Retry signs', async () => {
    addOpenBuy(openBuy('OLD', 1000));
    mockSubmitSol.mockImplementation(signs('P1', 1000, null, 'accepted'));
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByText('An earlier purchase is still being checked')).toBeTruthy());
    expect(r.getByText('It may still arrive, so nothing new was signed. Try again in a moment.')).toBeTruthy();
    expect(r.getByTestId('presale-status-solscan')).toBeTruthy();
    expect(mockSubmitSol).not.toHaveBeenCalled();
    r.unmount();

    statusBy(() => NOT_FOUND, sig => (sig === 'OLD' ? confirmed(3) : NOT_FOUND));
    const s = show();
    await waitFor(() => expect(s.getByText('An earlier purchase has arrived')).toBeTruthy());
    expect(s.queryByTestId('presale-status-retry')).toBeNull();
    expect(mockRecord).toHaveBeenCalledTimes(1);
    expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({txHash: 'OLD'}));
    expect(mockSubmitSol).not.toHaveBeenCalled();
    s.unmount();

    const t = show(); // the registry is clear now
    await waitFor(() => expect(mockSubmitSol).toHaveBeenCalledTimes(1));
    t.unmount();
  });
});

describe('copy and the watch flag', () => {
  it('3u: a Retry after an issued attempt says "Trying again…", never "Nothing has been sent yet"', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 1000, null, 'accepted')).mockImplementationOnce(() => new Promise(() => undefined));
    mockStatus.mockResolvedValue(LANDED_FAILED);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByTestId('presale-status-retry')).toBeTruthy());
    fireEvent.press(r.getByTestId('presale-status-retry'));
    await waitFor(() => expect(mockSubmitSol).toHaveBeenCalledTimes(2));
    expect(r.getByText('Trying again…')).toBeTruthy();
    expect(r.queryByText('Nothing has been sent yet')).toBeNull();
    r.unmount();
  });

  it('3v: the watch flag follows the stage — in flight while pending, "may land" when slow, gone on success and on unmount', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 1000, null, 'accepted'));
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByText('Order pending')).toBeTruthy());
    expect(presaleBuyWatch()).toEqual({inFlight: true});
    jumpClock(91_000);
    await waitFor(() => expect(r.getByText('Taking longer than usual')).toBeTruthy(), {timeout: 5_000});
    expect(presaleBuyWatch()).toEqual({inFlight: false});
    mockStatus.mockResolvedValue(confirmed(1));
    await waitFor(() => expect(r.getByText('Purchase complete')).toBeTruthy());
    expect(presaleBuyWatch()).toBeNull();
    r.unmount();

    mockSubmitSol.mockImplementationOnce(signs('P2', 1000, null, 'accepted'));
    mockStatus.mockResolvedValue(NOT_FOUND);
    const s = show();
    await waitFor(() => expect(presaleBuyWatch()).toEqual({inFlight: true}));
    s.unmount();
    expect(presaleBuyWatch()).toBeNull();
  }, 20_000);
});
```

(`backHandlers` is filled by the spy and used by Task 4's tests in this file; the spies must exist now so no real native call is made. The file runs serially for about two minutes of real time — several tests wait for two or three 5 s checks. Do not shorten it with fake timers.)

- [ ] **Step 3: Run to verify they fail**

Run: `npx jest src/screens/presale --forceExit`
Expected: the new file FAILS throughout (unknown prop `onClose` under tsc; at run time: no "Preparing your order…", no "May have been sent", a second submit in 3l, no registry entries…). 3i passes already. The lookup file still passes.

- [ ] **Step 4: Implement the screen**

4.1 — Imports. Replace the two lines importing from `'../../modules/solana/landedSignature'` and `'../../copy/sendFee'` with:

```ts
import {CancelledError, maybeSentOf, type LandedLookup} from '../../modules/solana/landedSignature';
import {withTimeout} from '../../modules/solana/withTimeout';
import {
  addOpenBuy,
  dropOpenBuys,
  recordLandedBuy,
  settleOpenBuys,
  setPresaleBuyWatch,
  EXPIRY_MARGIN_BLOCKS,
} from '../../modules/presale/openBuys';
import type {PresalePurchaseRecord} from '../../../core/presale/record';
import {
  TX_LOOKUP_UNAVAILABLE,
  TX_LOOKUP_UNAVAILABLE_TITLE,
  TX_MAYBE_SENT,
  TX_MAYBE_SENT_CTA,
  TX_MAYBE_SENT_CAPTION,
  TX_PREPARING_SUB,
  TX_PREPARING_CTA,
  TX_UNREACHABLE,
} from '../../copy/sendFee';
import {
  BUY_PREPARING,
  BUY_SENDING,
  BUY_SENDING_SUB,
  BUY_SENDING_CTA,
  BUY_RESENDING,
  BUY_RESENDING_SUB,
  BUY_STUCK_SUB,
  BUY_MAYBE_SENT_SUB,
  BUY_MAYBE_SENT_EXPIRED,
  BUY_EXPIRED,
  BUY_UNREACHABLE_SUB,
  BUY_LEFT_NOT_REBOUGHT,
  BUY_EARLIER_OPEN_TITLE,
  BUY_EARLIER_OPEN,
  BUY_EARLIER_ARRIVED_TITLE,
  BUY_EARLIER_ARRIVED,
  BUY_SOLSCAN_LINK,
} from '../../copy/presaleBuy';
```

`CancelledError` stays imported only if still used; after 4.4 it is not — remove it from the import if tsc/eslint reports it unused.

4.2 — Constants and types. Replace `const MAX_ATTEMPTS = 3;` with:

```ts
/** no usable answer from the network for this long → the screen offers Done (never Retry) */
export const UNREACHABLE_DONE_MS = 120_000;
const POLL_MS = 500;
/** a screen the user left keeps watching, slowly */
const LEFT_POLL_MS = 5_000;
/** React Native's fetch has no timeout — every read here is bounded; a timeout is "no answer" */
const RPC_READ_TIMEOUT_MS = 8_000;
const LOOKUP_TIMEOUT_MS = 15_000;
```

Replace the `type Stage = …` line with:

```ts
type Stage = 'submitting' | 'sending' | 'broadcasting' | 'checking' | 'success' | 'failed' | 'stuck' | 'unreachable';

/** while these run, leaving would drop the watch — Back and the Home tab are refused */
const IN_FLIGHT: readonly Stage[] = ['submitting', 'sending', 'broadcasting', 'checking'];

/** the one transaction an authorisation produced */
interface SignedBuy {
  signature: string;
  lastValidBlockHeight: number;
  /** the signed bytes, when the signer reported them — re-sent while the blockhash is valid */
  rawTransaction: Uint8Array | null;
}
/** 'sending': signed, the signer is still broadcasting · 'accepted' · 'maybe': the broadcast failed after signing */
type Broadcast = 'sending' | 'accepted' | 'maybe';

/** the referrer a maybe-sent error carries (PresaleBuyMaybeSentError), read by shape: the module is mocked in tests */
function referrerOf(e: unknown): string | null {
  if (typeof e !== 'object' || e === null) return null;
  const r = (e as {effectiveReferrerAddress?: unknown}).effectiveReferrerAddress;
  return typeof r === 'string' && r.length > 0 ? r : null;
}
```

Props interface: add

```ts
  /** leave while a buy may still land: the navigator keeps this screen mounted (it watches and records) */
  onDashboard: () => void;
  /** leave after a final result: the navigator removes Presale → Confirm → Status */
  onClose: () => void;
```

(`onDashboard` exists — replace its line; destructure `onClose` in the component signature.)

4.3 — State and refs. After `const [retryCount, setRetryCount] = useState(0);` add:

```ts
  /** the failed state offers no Retry (the screen was left, or an earlier purchase arrived) */
  const [notRetryable, setNotRetryable] = useState(false);
  /** failed, but a buy may still land (a look-up could not be answered, or an earlier buy is open) */
  const [lookupUnknown, setLookupUnknown] = useState(false);
  /** the failed state's title when it is not "Purchase failed" */
  const [failedTitle, setFailedTitle] = useState<string | null>(null);
  /** some attempt of this screen was signed — a later "submitting" is a Retry */
  const [issuedAny, setIssuedAny] = useState(false);
```

Replace the block from `/** Every signature broadcast by this screen` through `const effectiveReferrerRef = useRef<string | null>(null);` with:

```ts
  /** every signature this screen signed, across Retries — asked about before anything is signed again */
  const issued = useRef<string[]>([]);
  /** what the coordinator gets for each of them (kept here too: the registry drops an entry it believes dead) */
  const records = useRef(new Map<string, PresalePurchaseRecord>());
  /** True while the signer runs — blocks a second Retry from racing it. */
  const submitInFlight = useRef(false);
  /**
   * Set by Done / Back in ANY state. Where a buy may still land the screen stays mounted and keeps watching
   * and recording, but from then on it never asks the keychain again.
   */
  const signingStopped = useRef(false);
  /** this screen's key in the "may be left?" flag the navigator reads */
  const watchOwner = useRef({}).current;
```

Delete `recordedRef` (the registry records once).

4.4 — Replace the whole effect (from `useEffect(() => {` + `let cancelled = false;` through its dependency array `}, [amountBaseUnits, retryCount]);`) with:

```ts
  useEffect(() => {
    let cancelled = false;

    /** The ONE way to success — the poll and every adoption. Recorded once per signature (the registry). */
    const succeed = (sig: string, landedSlot: number | null) => {
      if (!recordLandedBuy(sig)) {
        // the registry had dropped it as expired (a node that was behind) — record it from what this screen kept
        const kept = records.current.get(sig);
        if (kept) {
          addOpenBuy({signature: sig, lastValidBlockHeight: 0, record: kept});
          recordLandedBuy(sig);
        }
      }
      records.current.delete(sig);
      queryClient.invalidateQueries({queryKey: ['presaleAllocation']});
      setSignature(sig);
      setSlot(landedSlot);
      setStage('success');
    };

    const fail = (message: string, o: {title?: string; mayLand?: boolean; retry?: boolean} = {}) => {
      setFailedTitle(o.title ?? null);
      setLookupUnknown(o.mayLand === true);
      setNotRetryable(o.retry === false);
      setErrorMessage(message);
      setStage('failed');
    };

    const run = async () => {
      setStage('submitting');
      setErrorMessage(null);
      setNotRetryable(false);
      setLookupUnknown(false);
      setFailedTitle(null);

      // Guard: in stub/test env all required modules may be null — exit gracefully
      if (
        !submitPresaleBuySol ||
        !submitPresaleBuyStablecoin ||
        !loadTransparentScheme ||
        !getConnection ||
        !findLandedSignature
      ) {
        return;
      }

      const scheme = loadTransparentScheme();
      const lookUp = async (): Promise<LandedLookup> => {
        try {
          return await withTimeout(findLandedSignature!(getConnection!(), issued.current), LOOKUP_TIMEOUT_MS, 'presale look-up');
        } catch {
          return {kind: 'unknown'};
        }
      };

      // ── Before anything is signed ──────────────────────────────────────────
      // 1. This screen's own earlier attempts (a Retry). A buy can be reported expired while it is on chain.
      if (issued.current.length > 0) {
        const own = await lookUp();
        if (cancelled) return;
        if (own.kind === 'landed') {
          succeed(own.signature, own.slot);
          return;
        }
        if (own.kind === 'unknown') {
          fail(TX_LOOKUP_UNAVAILABLE, {title: TX_LOOKUP_UNAVAILABLE_TITLE, mayLand: true});
          return;
        }
        // 'none': a Retry is offered only after each of them was seen landed-and-failed or expired past the margin
        dropOpenBuys(issued.current);
      }
      // 2. Buys this screen did not sign: another status screen, or a run of the app that was closed.
      const others = await settleOpenBuys(issued.current);
      if (cancelled) return;
      if (others.landed.length > 0) {
        queryClient.invalidateQueries({queryKey: ['presaleAllocation']});
        setSignature(others.landed[0].signature);
        fail(BUY_EARLIER_ARRIVED, {title: BUY_EARLIER_ARRIVED_TITLE, retry: false});
        return;
      }
      if (others.open.length > 0) {
        setSignature(others.open[0].signature);
        fail(BUY_EARLIER_OPEN, {title: BUY_EARLIER_OPEN_TITLE, mayLand: true});
        return;
      }
      // 3. The user left this screen with Done: it never signs again.
      if (signingStopped.current) {
        fail(BUY_LEFT_NOT_REBOUGHT, {retry: false});
        return;
      }

      // ── Sign ONE transaction ───────────────────────────────────────────────
      // No await between the `cancelled` checks above and the signer call below.
      let broadcast: Broadcast = 'sending';
      const sign = () =>
        new Promise<SignedBuy>((resolve, reject) => {
          let registered = false;
          const register = (s: {signature: string; lastValidBlockHeight: number; effectiveReferrerAddress: string | null; rawTransaction?: Uint8Array}) => {
            if (registered) return;
            const record: PresalePurchaseRecord = {
              txHash: s.signature,
              buyerAddress: publicKey ?? '',
              paymentToken,
              paymentAmount,
              nocAmount: nocEstimate,
              usdValue,
              stage: displayStage,
              referrerAddress: s.effectiveReferrerAddress ?? undefined,
            };
            // the registry first: if it cannot be written, the signer is stopped before its first broadcast
            addOpenBuy({signature: s.signature, lastValidBlockHeight: s.lastValidBlockHeight, record});
            records.current.set(s.signature, record);
            issued.current.push(s.signature);
            registered = true;
            setIssuedAny(true);
            resolve({signature: s.signature, lastValidBlockHeight: s.lastValidBlockHeight, rawTransaction: s.rawTransaction ?? null});
          };
          submitInFlight.current = true;
          const opts = {onSigned: register};
          const signing = isSol
            ? submitPresaleBuySol!(units, scheme, opts)
            : submitPresaleBuyStablecoin!(paymentToken, units, scheme, opts);
          signing
            .then(
              accepted => {
                register(accepted); // a signer that did not call onSigned
                broadcast = 'accepted';
              },
              (e: unknown) => {
                const maybe = maybeSentOf(e);
                if (maybe !== null) {
                  register({...maybe, effectiveReferrerAddress: referrerOf(e)});
                  broadcast = 'maybe';
                } else if (registered) {
                  // cannot happen with the real signer (after onSigned every error is maybe-sent) — be safe
                  broadcast = 'maybe';
                } else {
                  reject(e); // before signing: nothing can have reached the network
                }
              },
            )
            .finally(() => {
              submitInFlight.current = false;
            });
        });

      let signed: SignedBuy;
      try {
        signed = await sign();
      } catch (e) {
        if (cancelled) return;
        fail(e instanceof Error ? e.message : 'Transaction failed');
        return;
      }
      if (cancelled) return;

      // ── Watch it — from the moment it is signed, whatever the signer is still doing ──────────────
      const sig = signed.signature;
      const lastValidBlockHeight = signed.lastValidBlockHeight;
      setSignature(sig);
      const startMs = Date.now();
      let stuckSet = false;
      let i = 0;
      let lastAnswerMs = Date.now();
      let unreachableSet = false;
      const watching = (): Stage =>
        broadcast === 'maybe' ? 'checking' : stuckSet ? 'stuck' : broadcast === 'sending' ? 'sending' : 'broadcasting';
      setStage(watching());

      while (!cancelled) {
        const left = signingStopped.current;
        await new Promise(r => setTimeout(r, left ? LEFT_POLL_MS : POLL_MS));
        if (cancelled) return;
        i++;

        try {
          const r = await withTimeout(getConnection!().getSignatureStatus(sig), RPC_READ_TIMEOUT_MS, 'signature status');
          if (cancelled) return;
          // A landed-but-failed tx has BOTH confirmationStatus AND err — check
          // err FIRST so an on-chain failure is never reported as success.
          if (r?.value?.err) {
            dropOpenBuys([sig]); // it landed and failed: it moved nothing and cannot land again
            fail(mapErr(r.value.err));
            return;
          }
          const st = r?.value?.confirmationStatus;
          if (st === 'confirmed' || st === 'finalized') {
            succeed(sig, r?.value?.slot ?? null);
            return;
          }
        } catch {
          // no answer (an error or a timeout) — continue
        }

        // every ~5 s: is it still valid?
        if (left || i % 10 === 0) {
          try {
            const h = await withTimeout(getConnection!().getBlockHeight(), RPC_READ_TIMEOUT_MS, 'block height');
            if (cancelled) return;
            if (h <= lastValidBlockHeight + EXPIRY_MARGIN_BLOCKS) {
              lastAnswerMs = Date.now();
              unreachableSet = false;
              // D12: the SAME signed bytes again while they can still land — this can never buy twice
              if (h <= lastValidBlockHeight && broadcast !== 'sending' && signed.rawTransaction !== null) {
                withTimeout(
                  getConnection!().sendRawTransaction(signed.rawTransaction, {skipPreflight: false, maxRetries: 2}),
                  RPC_READ_TIMEOUT_MS,
                  'presale re-broadcast',
                ).catch(() => undefined);
              }
            } else {
              // D10: past the margin it can no longer land. One look through history, made AFTER that height.
              const landed = await lookUp();
              if (cancelled) return;
              if (landed.kind === 'landed') {
                succeed(landed.signature, landed.slot);
                return;
              }
              if (landed.kind === 'none') {
                dropOpenBuys(issued.current);
                if (signingStopped.current) {
                  fail(BUY_LEFT_NOT_REBOUGHT, {retry: false});
                } else {
                  // only here may a Retry — the user's choice — sign a new transaction
                  fail(broadcast === 'maybe' ? BUY_MAYBE_SENT_EXPIRED : BUY_EXPIRED);
                }
                return;
              }
              // could not ask — never "can no longer arrive"; keep watching, ask again at the next check
            }
          } catch {
            // no answer — skip this check
          }
        }

        if (!unreachableSet && Date.now() - lastAnswerMs >= UNREACHABLE_DONE_MS) {
          unreachableSet = true;
        }
        // a maybe-sent buy keeps its own copy ("checking") until it lands or expires
        if (!stuckSet && broadcast !== 'maybe' && Date.now() - startMs >= 90_000) {
          stuckSet = true;
        }
        setStage(unreachableSet ? 'unreachable' : watching());
      }
    };

    run().catch(() => {
      // Handled inside run() — no unhandled rejection
    });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [amountBaseUnits, retryCount]);

  // ── May this screen be left? ───────────────────────────────────────────────
  const inFlight = IN_FLIGHT.includes(stage);
  /** a buy this screen knows of may still land */
  const mayLand = inFlight || stage === 'stuck' || stage === 'unreachable' || (stage === 'failed' && lookupUnknown);
  // the navigator's Home tab reads this (modules/presale/openBuys.ts): no popToTop under a buy that may land
  useEffect(() => {
    setPresaleBuyWatch(watchOwner, mayLand ? {inFlight} : null);
  }, [watchOwner, mayLand, inFlight]);
  useEffect(() => () => setPresaleBuyWatch(watchOwner, null), [watchOwner]);

  /** leave, keep watching (D7): the screen stays mounted and never signs again */
  const leave = () => {
    signingStopped.current = true;
    onDashboard();
  };
  /** leave for good after a final result: the navigator removes this screen */
  const close = () => {
    signingStopped.current = true;
    onClose();
  };
  const done = mayLand ? leave : close;
  const openSolscan = () => {
    if (signature) {
      Linking.openURL(getExplorerUrl(signature)).catch(() => {});
    }
  };
```

Delete the old `onSuccess` closure (it was inside the effect that was replaced) — recording now lives in `recordLandedBuy`.

4.5 — `COPY` becomes:

```ts
  const COPY: Record<Stage, {label: string; sub: string; warn?: boolean}> = {
    // "Nothing has been sent yet" only while nothing was ever signed
    submitting:   issuedAny ? {label: BUY_RESENDING, sub: BUY_RESENDING_SUB} : {label: BUY_PREPARING, sub: TX_PREPARING_SUB},
    sending:      {label: BUY_SENDING, sub: BUY_SENDING_SUB},
    broadcasting: {label: 'Order pending', sub: 'Submitted to Solana mainnet · waiting for first confirmation'},
    checking:     {label: TX_MAYBE_SENT, sub: BUY_MAYBE_SENT_SUB, warn: true},
    unreachable:  {label: TX_UNREACHABLE, sub: BUY_UNREACHABLE_SUB, warn: true},
    success:      {label: 'Purchase complete', sub: 'Confirmed on Solana mainnet'},
    // never "failed" while a buy may still land
    failed:       {label: failedTitle ?? 'Purchase failed', sub: errorMessage ?? 'The transaction did not go through.'},
    stuck:        {label: 'Taking longer than usual', sub: BUY_STUCK_SUB, warn: true},
  };
```

4.6 — Footer. Replace the whole `{/* Sticky footer */}` `<View>` with:

```tsx
      {/* Sticky footer */}
      <View className="px-6 pb-2 pt-2 gap-2">
        {inFlight ? (
          <>
            {/* no Retry and no Done while a signed buy could still land — the footer only waits */}
            <Button
              label={stage === 'submitting' ? TX_PREPARING_CTA : stage === 'sending' ? BUY_SENDING_CTA : stage === 'checking' ? TX_MAYBE_SENT_CTA : 'Order pending…'}
              variant="primary"
              disabled
              testID="presale-status-wait"
              onPress={() => {}}
            />
            <Text variant="caption" className="text-fg-tertiary text-center">
              {stage === 'checking' ? TX_MAYBE_SENT_CAPTION : "Don't close the app · this usually takes 8–12 s"}
            </Text>
          </>
        ) : stage === 'success' ? (
          <View className="flex-row gap-2">
            <View className="flex-1">
              <Button
                label="View details"
                variant="secondary"
                testID="presale-status-details"
                onPress={() => {
                  if (onViewDetails && signature) {
                    onViewDetails(signature);
                  } else {
                    openSolscan();
                  }
                }}
              />
            </View>
            <View className="flex-1">
              <Button label="Done" variant="primary" testID="presale-status-done" onPress={done} />
            </View>
          </View>
        ) : (
          /* failed · unreachable · stuck — the same shape: the one outside check, Retry where it is safe, Done */
          <>
            {signature ? (
              <Pressable onPress={openSolscan} testID="presale-status-solscan">
                <Text className="text-accent-transparent text-center">{BUY_SOLSCAN_LINK}</Text>
              </Pressable>
            ) : null}
            {stage === 'failed' && !notRetryable ? (
              <Button
                label="Retry"
                variant="primary"
                testID="presale-status-retry"
                onPress={() => {
                  if (submitInFlight.current) return;
                  setRetryCount(c => c + 1);
                }}
              />
            ) : null}
            <Button
              label="Done"
              variant={stage === 'failed' && !notRetryable ? 'secondary' : 'primary'}
              testID="presale-status-done"
              onPress={done}
            />
          </>
        )}
      </View>
```

Then: `grep -n "onPress={onDashboard}\|presale-status-cancel\|mempool\|MAX_ATTEMPTS\|recordedRef\|effectiveReferrerRef" src/screens/presale/PresaleBuyStatusScreen.tsx` must print nothing, and `grep -rn "presale-status-cancel" src` must print nothing.

4.7 — `StatusRing`: `if (stage === 'stuck') return (` → `if (stage === 'stuck' || stage === 'unreachable') return (`. `sending` and `checking` keep the spinner (default branch). The "SLOW" pill stays `stuck`-only. The copy-signature clipboard helper is unchanged.

- [ ] **Step 5: Run to verify they pass**

Run: `npx jest src/screens/presale --forceExit` — expected: PASS, both files (lookup: 2; resend: 22).
Run: `npx tsc --noEmit` — expected: errors ONLY at `src/app/Navigator.tsx` (`onClose` is missing in `PresaleBuyStatusNav`). Add `onClose={() => navigation.popTo('Dashboard')}` there now (Task 4 tests it) and re-run: no output.

- [ ] **Step 6: Mutation checks**

| Mutation in `PresaleBuyStatusScreen.tsx` | Must go red |
|---|---|
| `register`: remove `addOpenBuy(…)` | 3a, 3b, 3g |
| `sign`: resolve only in `.then` (do not `resolve` inside `register` when called from `onSigned`) | 3a ("Sending your order…"), 3b |
| `watching()`: drop the `'sending'` case | 3a |
| `succeed`: remove the `recordLandedBuy` block entirely | 3b, 3d, 3f, 3k, 3n, 3o, 3r |
| `succeed`: remove only the `kept` fallback | 3o |
| `succeed`: `setSlot(null)` | 3b, 3f, 3n |
| rejection handler: treat `maybe !== null` as a plain reject | 3d, 3e, 3f, 3g, 3h, 3j, 3k |
| remove `withTimeout` around `getSignatureStatus` | 3c (never reaches "Can't reach the network") |
| expiry branch: `h <= lastValidBlockHeight + EXPIRY_MARGIN_BLOCKS` → `h <= lastValidBlockHeight` | 3m |
| expiry branch: skip `lookUp()`, fail with `BUY_EXPIRED` directly | 3f, 3n |
| expiry branch: treat `'unknown'` as `'none'` | 3g |
| after `'none'`: call `setRetryCount(c => c + 1)` instead of `fail(…)` (an automatic new signature) | 3l (2 signatures) |
| remove the re-broadcast block | 3l (`mockResend`) |
| re-broadcast condition: drop `h <= lastValidBlockHeight &&` | 3m (`mockResend` called) |
| step 1: on `own.kind === 'unknown'` fall through | 3p, and lookup-file test 2 |
| step 2: remove the `others.open` branch | 3t |
| step 2: remove the `others.landed` branch | 3t |
| step 3: remove the `signingStopped` check | 3q |
| remove BOTH `if (cancelled) return;` after `lookUp()` and after `settleOpenBuys(…)` in the pre-sign part | 3s |
| `done`: always `leave` | 3q (`onClose`) |
| `done`: always `close` | 3r (`onDashboard`) |
| `COPY.submitting`: always the preparing copy | 3u |
| `mayLand` without `stage === 'stuck'` | 3v |
| remove the unmount clean-up of the watch | 3v |
| loop: `LEFT_POLL_MS` used always (ignore `left`) — a slower normal poll | none must go red; this row checks the opposite: set `left ? POLL_MS : POLL_MS` and confirm 3r still passes (M6 is a rate, not a behaviour) |

Record red/green per row in the task report.

- [ ] **Step 7: Commit**

```bash
git add src/copy/presaleBuy.ts src/screens/presale/PresaleBuyStatusScreen.tsx src/screens/presale/__tests__/PresaleBuyStatusScreen.resend.test.tsx src/screens/presale/__tests__/PresaleBuyStatusScreen.lookup.test.tsx src/app/Navigator.tsx
git commit -m "fix(presale): one signature per authorisation, watched from the moment it is signed

- The status screen never creates a second signature by itself: it re-sends
  the same signed bytes while the blockhash is valid; a new signature needs
  the user's Retry, after expiry + a 30-block margin + a history look-up.
- It watches from onSigned, so a signer still broadcasting (or hanging)
  cannot leave 'Nothing has been sent yet' on screen; every read is bounded.
- A broadcast that failed after signing is 'May have been sent — checking'.
- Every success, watched or adopted, is recorded once through the registry;
  an open buy from another screen or an earlier run blocks a new signature.
- Done keeps the screen only where a buy may still land; it never signs
  after Done. 'Cancel' is 'Done'; an unknown look-up is 'Could not check yet'.

<TRAILER>"
```

---

### Task 4: Leaving the screen — Back, Done by state, the Home tab, and the wiring

**Files:**
- Modify: `src/screens/presale/PresaleBuyStatusScreen.tsx`
- Modify: `src/app/Navigator.tsx` (`PresaleBuyStatusNav`; the `PresaleBuyStatus` route; the `HomeTab` screen)
- Test: `src/screens/presale/__tests__/PresaleBuyStatusScreen.resend.test.tsx` (append), `src/app/__tests__/statusScreenWiring.test.tsx` (create)

**Interfaces:**
- Consumes (Task 3): `inFlight`, `mayLand`, `leave`, `close`, `done`; (Task 2) `presaleBuyWatch()`.
- Produces: `PresaleBuyStatusScreenProps.isFocused?: boolean` (default `true`).

- [ ] **Step 1: Write the failing screen tests**

In the resend test file: change `screen` to `(h: Handlers, paymentToken: 'SOL' | 'USDC' = 'SOL', isFocused = true)` and pass `isFocused={isFocused}`; add `const pressBack = () => backHandlers[backHandlers.length - 1]?.();` next to `jumpClock`. Append:

```tsx
describe('Back — a buy in flight cannot be dropped; otherwise Back is Done', () => {
  it('4a: Back while preparing, sending and pending is refused (an alert, no navigation)', async () => {
    let release: () => void = () => undefined;
    let accept: (v: unknown) => void = () => undefined;
    mockSubmitSol.mockImplementationOnce(async (...a: unknown[]) => {
      await new Promise<void>(res => (release = res));
      const opts = a[a.length - 1] as {onSigned?: (s: object) => void};
      opts.onSigned?.({signature: 'P1', lastValidBlockHeight: 1000, effectiveReferrerAddress: null, rawTransaction: RAW});
      return new Promise(res => (accept = res));
    });
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByText('Preparing your order…')).toBeTruthy());
    expect(pressBack()).toBe(true);
    await act(async () => release());
    await waitFor(() => expect(r.getByText('Sending your order…')).toBeTruthy());
    expect(pressBack()).toBe(true);
    await act(async () => accept(sent('P1', 1000)));
    await waitFor(() => expect(r.getByText('Order pending')).toBeTruthy());
    expect(pressBack()).toBe(true);
    expect(alertSpy).toHaveBeenCalledTimes(3);
    expect(alertSpy).toHaveBeenLastCalledWith('Purchase in progress', expect.stringMatching(/made twice/));
    expect(r.onDashboard).not.toHaveBeenCalled();
    expect(r.onClose).not.toHaveBeenCalled();
    r.unmount();
  });

  it('4b: Back while "May have been sent — checking" is refused too', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 1000, null, 'maybe'));
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByText('May have been sent — checking')).toBeTruthy());
    expect(pressBack()).toBe(true);
    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(r.onDashboard).not.toHaveBeenCalled();
    r.unmount();
  });

  it('4c: Back on "Taking longer than usual" leaves and KEEPS the screen (onDashboard); Back on success and on a plain failure CLOSES it (onClose)', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 1000, null, 'accepted'));
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0);
    const r = show();
    await waitFor(() => expect(r.getByText('Order pending')).toBeTruthy());
    jumpClock(91_000);
    await waitFor(() => expect(r.getByText('Taking longer than usual')).toBeTruthy(), {timeout: 5_000});
    expect(pressBack()).toBe(true);
    expect(r.onDashboard).toHaveBeenCalledTimes(1);
    expect(r.onClose).not.toHaveBeenCalled();
    mockStatus.mockResolvedValue(confirmed(2));
    await waitFor(() => expect(r.getByText('Purchase complete')).toBeTruthy(), {timeout: 15_000});
    expect(pressBack()).toBe(true);
    expect(r.onClose).toHaveBeenCalledTimes(1);
    r.unmount();
    nowSpy?.mockRestore();
    nowSpy = null;

    mockSubmitSol.mockRejectedValueOnce(new Error('rpc down'));
    const f = show();
    await waitFor(() => expect(f.getByText('Purchase failed')).toBeTruthy());
    expect(pressBack()).toBe(true);
    expect(f.onClose).toHaveBeenCalledTimes(1);
    expect(f.onDashboard).not.toHaveBeenCalled();
    expect(alertSpy).not.toHaveBeenCalled();
    f.unmount();
  }, 40_000);

  it('4d (Review Focus 6): a status screen that is not focused does not handle Back at all', async () => {
    mockSubmitSol.mockImplementationOnce(signs('P1', 1000, null, 'accepted'));
    mockStatus.mockResolvedValue(NOT_FOUND);
    mockHeight.mockResolvedValue(0);
    const h: Handlers = {onDashboard: jest.fn(), onClose: jest.fn()};
    const r = render(screen(h, 'SOL', true));
    await waitFor(() => expect(r.getByText('Order pending')).toBeTruthy());
    expect(backHandlers.length).toBe(1);
    r.rerender(screen(h, 'SOL', false));
    await waitFor(() => expect(backHandlers.length).toBe(0));
    expect(pressBack()).toBeUndefined();
    expect(alertSpy).not.toHaveBeenCalled();
    r.unmount();
  });
});
```

- [ ] **Step 2: Write the failing Navigator-level tests**

Create `src/app/__tests__/statusScreenWiring.test.tsx`. Its head (imports, the screen mocks, `mockPresale`, `findNested`, `mount`) is copied from `src/app/__tests__/presaleRoutes.test.tsx` lines 1–65 — copy those lines, do not import from that file. Then make these changes and additions:

```tsx
// in mount(): keep the render result — the tab bar is pressed through it
//   const view = render(<NavigationContainer ref={ref}><RootNavigator /></NavigationContainer>);
//   return {ref, go, view};

import {fireEvent} from '@testing-library/react-native';
import {Alert} from 'react-native';
import {setPresaleBuyWatch} from '../../modules/presale/openBuys';

interface PresaleStatusProps {
  onDashboard: () => void;
  onClose: () => void;
  isFocused?: boolean;
}
const mockPresaleStatusProps: PresaleStatusProps[] = [];
jest.mock('../../screens/presale/PresaleBuyStatusScreen', () => ({
  PresaleBuyStatusScreen: (p: PresaleStatusProps) => {
    mockPresaleStatusProps.push(p);
    return null;
  },
}));
jest.mock('../../screens/presale/PresaleBuyConfirmScreen', () => ({PresaleBuyConfirmScreen: () => null}));

const homeRoutes = (ref: {getRootState: () => NavigationState}) =>
  ((findNested(ref.getRootState(), 'HomeTab')?.routes ?? []) as Array<{name: string}>).map(r => r.name);
const settle = () => act(async () => void (await new Promise(r => setTimeout(r, 60)))); // the stack pops in the next animation frame
const lastProps = () => mockPresaleStatusProps[mockPresaleStatusProps.length - 1]!;
const WATCH = {};
const BUY = {paymentToken: 'SOL', amountBaseUnits: '1000000000'};

beforeEach(() => {
  mockPresaleStatusProps.length = 0;
  setPresaleBuyWatch(WATCH, null);
});

describe('presale buy status — what the navigator does around it', () => {
  it('4e: Done where a buy may still land (onDashboard) keeps the screen mounted under a new dashboard', () => {
    const {ref, go} = mount(true);
    go('MainTabs');
    go('Presale');
    go('PresaleBuyConfirm', BUY);
    go('PresaleBuyStatus', BUY);
    expect(homeRoutes(ref)).toEqual(['Dashboard', 'Presale', 'PresaleBuyConfirm', 'PresaleBuyStatus']);
    act(() => lastProps().onDashboard());
    expect(homeRoutes(ref)).toEqual(['Dashboard', 'Presale', 'PresaleBuyConfirm', 'PresaleBuyStatus', 'Dashboard']);
  });

  it('4f: Done after a final result (onClose) removes Presale → Confirm → Status', () => {
    const {ref, go} = mount(true);
    go('MainTabs');
    go('Presale');
    go('PresaleBuyConfirm', BUY);
    go('PresaleBuyStatus', BUY);
    act(() => lastProps().onClose());
    expect(homeRoutes(ref)).toEqual(['Dashboard']);
  });

  it('4g (review I2): isFocused is wired — true on the screen, false once the dashboard is above it', () => {
    const {go} = mount(true);
    go('MainTabs');
    go('PresaleBuyStatus', BUY);
    expect(lastProps().isFocused).toBe(true);
    act(() => lastProps().onDashboard());
    expect(lastProps().isFocused).toBe(false);
  });

  it('4h (control — run this FIRST, on unchanged code): tapping the focused Home tab pops the stack to the dashboard', async () => {
    const {ref, go, view} = mount(true);
    go('MainTabs');
    go('PresaleBuyStatus', BUY);
    fireEvent.press(view.getByText('Home'));
    await settle();
    expect(homeRoutes(ref)).toEqual(['Dashboard']);
  });

  it('4i (C1): while a status screen watches a buy in flight, the Home tab is refused: the stack stays, the alert is shown', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const {ref, go, view} = mount(true);
    go('MainTabs');
    go('PresaleBuyStatus', BUY);
    setPresaleBuyWatch(WATCH, {inFlight: true});
    fireEvent.press(view.getByText('Home'));
    await settle();
    expect(homeRoutes(ref)).toEqual(['Dashboard', 'PresaleBuyStatus']);
    expect(alertSpy).toHaveBeenCalledWith('Purchase in progress', expect.stringMatching(/made twice/));
    alertSpy.mockRestore();
  });

  it('4j (C1): a buy that may land but is not in flight (slow, left with Done) → the Home tab is refused silently', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const {ref, go, view} = mount(true);
    go('MainTabs');
    go('PresaleBuyStatus', BUY);
    setPresaleBuyWatch(WATCH, {inFlight: false});
    fireEvent.press(view.getByText('Home'));
    await settle();
    expect(homeRoutes(ref)).toEqual(['Dashboard', 'PresaleBuyStatus']);
    expect(alertSpy).not.toHaveBeenCalled();
    alertSpy.mockRestore();
  });
});
```

**4h is the instrument check.** Run it alone before changing `Navigator.tsx`: `npx jest src/app/__tests__/statusScreenWiring.test.tsx --forceExit -t "4h"`. It must PASS on unchanged code. If it does not (the tab label is not found, or the frame-deferred pop does not happen under Jest), STOP and report exactly what happened — 4i and 4j prove nothing without it. Do not replace it with a weaker assertion on your own.

- [ ] **Step 3: Run to verify they fail**

Run: `npx jest src/app/__tests__/statusScreenWiring.test.tsx src/screens/presale/__tests__/PresaleBuyStatusScreen.resend.test.tsx --forceExit -t "4"`
Expected: 4a–4d FAIL (`pressBack()` undefined), 4g FAIL (`isFocused` undefined), 4i and 4j FAIL (popped to `['Dashboard']`). 4e, 4f, 4h PASS (4f through the `onClose` line added at Task 3 Step 5).

- [ ] **Step 4: Implement**

`PresaleBuyStatusScreen.tsx`: add `BackHandler` and `Alert` to the `react-native` import; add `BUY_BACK_BLOCKED_TITLE, BUY_BACK_BLOCKED_BODY` to the `presaleBuy` copy import. Props: add

```ts
  /**
   * Whether this screen is the one on top. Done can leave it mounted under a new dashboard, so its Back
   * handling must exist only while it is focused. Default true (a screen rendered on its own).
   */
  isFocused?: boolean;
```

destructure `isFocused = true`. Directly after `const openSolscan = …` add:

```ts
  // Hardware / predictive Back. While the buy is prepared, sent or checked, leaving would drop the watch —
  // refused. In every other state Back is Done (D7): where a buy may still land the screen is kept and stops
  // signing; after a final result it is closed. The confirm screen below is never returned to. The iOS swipe
  // is off for this route (Navigator: gestureEnabled false); the screen draws no header back.
  useEffect(() => {
    if (!isFocused) {
      return;
    }
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (inFlight) {
        Alert.alert(BUY_BACK_BLOCKED_TITLE, BUY_BACK_BLOCKED_BODY);
      } else {
        done();
      }
      return true;
    });
    return () => sub.remove();
  }, [isFocused, inFlight, mayLand, onDashboard, onClose]); // eslint-disable-line react-hooks/exhaustive-deps -- done() only wraps onDashboard / onClose and reads mayLand
```

`Navigator.tsx`:

- `import {useNavigation, useRoute} from '@react-navigation/native';` → add `useIsFocused`.
- Add imports: `import {Alert} from 'react-native';` (merge into the existing `react-native` import if there is one), `import {presaleBuyWatch} from '../modules/presale/openBuys';`, `import {BUY_BACK_BLOCKED_TITLE, BUY_BACK_BLOCKED_BODY} from '../copy/presaleBuy';`.
- `PresaleBuyStatusNav`: after the `route` line add `const isFocused = useIsFocused();`; the element becomes

```tsx
    <PresaleBuyStatusScreen
      paymentToken={paymentToken}
      amountBaseUnits={amountBaseUnits}
      isFocused={isFocused}
      // Where a buy may still land, Done pushes the dashboard and leaves this screen mounted: it keeps
      // watching and recording, and its own signingStopped ref — not the navigator — keeps it from signing.
      onDashboard={() => navigation.navigate('Dashboard')}
      // After a final result, Done removes Presale → Confirm → Status.
      onClose={() => navigation.popTo('Dashboard')}
      // TransactionDetail is not in DashboardStackParamList; the screen falls
      // back to Linking.openURL(explorerUrl) when onViewDetails is undefined.
      onViewDetails={undefined}
    />
```

- The route: `<DashboardNav.Screen name="PresaleBuyStatus" component={PresaleBuyStatusNav} options={{gestureEnabled: false}} />`
- The Home tab — add a `listeners` prop to `<Tabs.Screen name="HomeTab" …>` (the function form: only a tap on the ALREADY focused tab pops the stack, and switching back to Home from another tab must keep working while a buy may land):

```tsx
        // A tap on the already-focused Home tab makes the stack popToTop (native-stack does it in the next
        // frame unless the event was prevented). Under a presale status screen that is watching a buy which
        // may still land, that would unmount the watcher — refused; with the same alert as Back while the
        // buy is in flight. The open-buy registry is the backstop for any other way the screen could go.
        listeners={({navigation}) => ({
          tabPress: e => {
            const watch = presaleBuyWatch();
            if (watch === null || !navigation.isFocused()) {
              return;
            }
            e.preventDefault();
            if (watch.inFlight) {
              Alert.alert(BUY_BACK_BLOCKED_TITLE, BUY_BACK_BLOCKED_BODY);
            }
          },
        })}
```

Test 4k (write it in Step 2 with the others; it passes before and after, and goes red under its mutation):

```tsx
  it('4k: from another tab, the Home tab still switches back while a buy may land (only the focused-tab tap is refused)', async () => {
    const {ref, go, view} = mount(true);
    go('MainTabs');
    go('PresaleBuyStatus', BUY);
    setPresaleBuyWatch(WATCH, {inFlight: false});
    go('MainTabs', {screen: 'PortfolioTab'});
    fireEvent.press(view.getByText('Home'));
    await settle();
    const tabs = findNested(ref.getRootState(), 'MainTabs') as NavigationState;
    expect(tabs.routes[tabs.index]?.name).toBe('HomeTab');
    expect(homeRoutes(ref)).toEqual(['Dashboard', 'PresaleBuyStatus']);
  });
```

(If `PortfolioScreen` cannot render under this file's mocks, mock it as the other screens are mocked: `jest.mock('../../screens/PortfolioScreen', () => ({PortfolioScreen: () => null}))` with the path the Navigator imports it from.)

- [ ] **Step 5: Run to verify they pass**

Run: `npx jest src/app/__tests__ src/screens/presale --forceExit` — expected: PASS (wiring: 7; resend: 26; presaleRoutes unchanged).
Run: `npx tsc --noEmit` — expected: no output.

- [ ] **Step 6: Mutation checks**

| Mutation | Must go red |
|---|---|
| screen: handler `if (inFlight)` → `if (false)` | 4a, 4b |
| screen: `IN_FLIGHT` without `'sending'` | 4a |
| screen: `IN_FLIGHT` without `'checking'` | 4b |
| screen: handler calls `leave()` instead of `done()` | 4c (`onClose`) |
| screen: delete `if (!isFocused) return;` | 4d |
| Navigator: delete `isFocused={isFocused}` | **4g** |
| Navigator: `onClose={() => navigation.navigate('Dashboard')}` | 4f |
| Navigator: `onDashboard={() => navigation.popTo('Dashboard')}` | 4e, 4g |
| Navigator: delete `e.preventDefault();` | 4i, 4j |
| Navigator: `if (watch.inFlight)` → always alert | 4j |
| Navigator: delete `|| !navigation.isFocused()` | 4k |

- [ ] **Step 7: Commit**

```bash
git add src/screens/presale/PresaleBuyStatusScreen.tsx src/screens/presale/__tests__/PresaleBuyStatusScreen.resend.test.tsx src/app/Navigator.tsx src/app/__tests__/statusScreenWiring.test.tsx
git commit -m "fix(presale): a buy that may still land cannot be dropped by Back or by the Home tab

Back is refused with an alert while the buy is prepared, sent or checked;
otherwise it is Done. Done keeps the screen (watching, never signing) where a
buy may still land and pops to the dashboard after a final result. A tap on
the focused Home tab no longer pops the stack under a watching status screen.
The Back listener exists only while the screen is focused; iOS swipe is off.

<TRAILER>"
```

---

### Task 5: The confirm screen refuses to authorise over an open buy

**Files:**
- Modify: `src/screens/presale/PresaleBuyConfirmScreen.tsx`
- Test: `src/screens/presale/__tests__/PresaleBuyConfirmScreen.openBuy.test.tsx` (create)

**Interfaces — Consumes:** `settleOpenBuys()` (Task 2); copy `BUY_EARLIER_OPEN_TITLE`, `BUY_EARLIER_OPEN`, `BUY_EARLIER_ARRIVED_TITLE`, `BUY_EARLIER_ARRIVED`, `BUY_SOLSCAN_LINK` (Task 3). **Produces:** testIDs `presale-confirm-earlier` (the notice), `presale-confirm-earlier-solscan`.

Why here as well as in the status screen: the user is told BEFORE the biometric prompt, on the screen where they decide. The status screen's own check (Task 3, step 2 of the pre-sign part) stays as the gate that cannot be bypassed.

- [ ] **Step 1: Write the failing test**

```tsx
/**
 * presale-buy-resend (review I3): a buy signed earlier — on another status screen or before the app was
 * closed — that may still land must stop a new authorisation, and the user must be told why.
 */
import React from 'react';
import {render, waitFor, fireEvent} from '@testing-library/react-native';
import {SafeAreaProvider} from 'react-native-safe-area-context';

jest.mock('../../../modules/solana/withTimeout', () => {
  const actual = jest.requireActual('../../../modules/solana/withTimeout') as typeof import('../../../modules/solana/withTimeout');
  return {...actual, withTimeout: <T,>(p: Promise<T>, ms: number, label?: string) => actual.withTimeout(p, Math.min(ms, 300), label)};
});
jest.mock('../../../modules/presale/presaleBuyModule', () => ({
  estimateNocForSol: () => 1000,
  estimateNocForUsd: () => 1000,
  buildSolPurchaseTx: jest.fn(async () => ({})),
  buildStablecoinPurchaseTx: jest.fn(async () => ({})),
}));
jest.mock('../../../modules/solana/simulation', () => ({simulateTransaction: jest.fn(async () => ({success: true}))}));
const mockStatus = jest.fn();
const mockHeight = jest.fn();
jest.mock('../../../modules/solana/connection', () => ({getConnection: () => ({getSignatureStatus: mockStatus, getBlockHeight: mockHeight})}));
const mockRecord = jest.fn(async (_rec: unknown) => undefined);
jest.mock('../../../modules/presale/presaleModule', () => ({recordPresalePurchase: (rec: unknown) => mockRecord(rec)}));
jest.mock('../../../hooks/useResolvedPrices', () => ({useResolvedPrices: () => ({prices: {native: {usd: 100}}, havePrices: true})}));
const mockAuth = jest.fn(async () => true);
jest.mock('../../../modules/session/pendingAuth', () => ({awaitUserAuth: () => mockAuth()}));
const mockNavigate = jest.fn();
jest.mock('@react-navigation/native', () => ({useNavigation: () => ({navigate: mockNavigate})}));
jest.mock('../../../store/mmkv/instances', () => ({
  mmkvPublic: {set: jest.fn(), getString: jest.fn(), getBoolean: jest.fn().mockReturnValue(false), remove: jest.fn()},
  mmkvSecure: jest.fn().mockReturnValue(null),
  initSecureMmkv: jest.fn(),
  onSecureMmkvReady: jest.fn(),
  onSecureMmkvReset: jest.fn(),
}));

import {PresaleBuyConfirmScreen} from '../PresaleBuyConfirmScreen';
import {useWalletStore} from '../../../store/zustand/walletStore';
import {usePresaleOpenBuyStore} from '../../../store/zustand/presaleOpenBuyStore';
import {addOpenBuy} from '../../../modules/presale/openBuys';

const BUYER = 'So11111111111111111111111111111111111111112';
const openBuy = (signature: string, lastValidBlockHeight: number) => ({
  signature,
  lastValidBlockHeight,
  record: {txHash: signature, buyerAddress: BUYER, paymentToken: 'SOL' as const, paymentAmount: 1, nocAmount: 1000, usdValue: 100, stage: 1},
});
const show = (onAuthorized = jest.fn()) => ({
  onAuthorized,
  ...render(
    <SafeAreaProvider initialMetrics={{insets: {top: 0, bottom: 0, left: 0, right: 0}, frame: {x: 0, y: 0, width: 0, height: 0}}}>
      <PresaleBuyConfirmScreen paymentToken="SOL" amountBaseUnits="1000000000" onAuthorized={onAuthorized} onCancel={jest.fn()} />
    </SafeAreaProvider>,
  ),
});
const ready = async (r: ReturnType<typeof show>) => waitFor(() => expect(r.getByText('Confirm & Buy')).toBeTruthy());

beforeEach(() => {
  mockStatus.mockReset();
  mockHeight.mockReset();
  mockAuth.mockClear();
  mockNavigate.mockClear();
  mockRecord.mockClear();
  usePresaleOpenBuyStore.setState({buys: []});
  useWalletStore.setState({publicKey: BUYER});
});

it('5a (Review Focus 5): an earlier buy may still land → no biometric prompt, no authorisation; the reason and a Solscan link are shown; the button works again', async () => {
  addOpenBuy(openBuy('OLD', 1000));
  mockStatus.mockResolvedValue({value: null});
  mockHeight.mockResolvedValue(0);
  const r = show();
  await ready(r);
  fireEvent.press(r.getByTestId('presale-confirm-buy'));
  await waitFor(() => expect(r.getByTestId('presale-confirm-earlier')).toBeTruthy());
  expect(r.getByText('An earlier purchase is still being checked')).toBeTruthy();
  expect(r.getByTestId('presale-confirm-earlier-solscan')).toBeTruthy();
  expect(mockAuth).not.toHaveBeenCalled();
  expect(mockNavigate).not.toHaveBeenCalled();
  expect(r.onAuthorized).not.toHaveBeenCalled();
  await waitFor(() => expect(r.getByTestId('presale-confirm-buy').props.accessibilityState?.disabled).not.toBe(true));
});

it('5b: the earlier buy has just arrived → said so, recorded once, nothing authorised; a second tap (registry clear) authorises', async () => {
  addOpenBuy(openBuy('OLD', 1000));
  mockStatus.mockResolvedValue({value: {confirmationStatus: 'confirmed', slot: 3}});
  mockHeight.mockResolvedValue(0);
  const r = show();
  await ready(r);
  fireEvent.press(r.getByTestId('presale-confirm-buy'));
  await waitFor(() => expect(r.getByText('An earlier purchase has arrived')).toBeTruthy());
  expect(mockRecord).toHaveBeenCalledTimes(1);
  expect(r.onAuthorized).not.toHaveBeenCalled();
  await new Promise(res => setTimeout(res, 550)); // the 500 ms tap debounce
  fireEvent.press(r.getByTestId('presale-confirm-buy'));
  await waitFor(() => expect(r.onAuthorized).toHaveBeenCalledTimes(1));
  expect(mockAuth).toHaveBeenCalledTimes(1);
});

it('5c (control): no open buy → the chain is not asked and the buy is authorised as before', async () => {
  const r = show();
  await ready(r);
  fireEvent.press(r.getByTestId('presale-confirm-buy'));
  await waitFor(() => expect(r.onAuthorized).toHaveBeenCalledTimes(1));
  expect(mockHeight).not.toHaveBeenCalled();
  expect(r.queryByTestId('presale-confirm-earlier')).toBeNull();
});
```

If the `Button` component exposes its disabled state differently from `accessibilityState.disabled`, read `src/components/ui` and assert what it really exposes — keep the meaning (the button is usable again).

- [ ] **Step 2: Run to verify it fails**

Run: `npx jest src/screens/presale/__tests__/PresaleBuyConfirmScreen.openBuy.test.tsx --forceExit`
Expected: 5a, 5b FAIL (`onAuthorized` is called; no notice). 5c PASSES.

- [ ] **Step 3: Implement**

`PresaleBuyConfirmScreen.tsx` — imports: add `Linking` to the `react-native` import, and

```ts
import {settleOpenBuys} from '../../modules/presale/openBuys';
import {getExplorerUrl} from '../../utils/explorerUrl';
import {
  BUY_EARLIER_OPEN_TITLE,
  BUY_EARLIER_OPEN,
  BUY_EARLIER_ARRIVED_TITLE,
  BUY_EARLIER_ARRIVED,
  BUY_SOLSCAN_LINK,
} from '../../copy/presaleBuy';
```

State, after `const [authorizing, setAuthorizing] = useState(false);`:

```ts
  /** an earlier signed buy stopped this authorisation: it may still land, or it has just arrived */
  const [earlier, setEarlier] = useState<{kind: 'open' | 'arrived'; signature: string} | null>(null);
```

In `handleConfirm`, directly after `setAuthorizing(true);` and BEFORE `const authPromise = awaitUserAuth();`:

```ts
    // presale-buy-resend (I3): a buy signed earlier — another status screen, or before the app was closed —
    // that the chain has not answered for. Nothing is authorised over it. Bounded; never throws.
    const settled = await settleOpenBuys();
    if (settled.open.length > 0 || settled.landed.length > 0) {
      setEarlier(
        settled.open.length > 0
          ? {kind: 'open', signature: settled.open[0].signature}
          : {kind: 'arrived', signature: settled.landed[0].signature},
      );
      setAuthorizing(false);
      return;
    }
    setEarlier(null);
```

In the sticky CTA bar, as the first child of `<View className="px-5 pb-8 pt-3 gap-3 border-t border-bg-surface-2">`:

```tsx
        {earlier ? (
          <View testID="presale-confirm-earlier" className="gap-1">
            <Text variant="body-sm" className="text-warning text-center">
              {earlier.kind === 'open' ? BUY_EARLIER_OPEN_TITLE : BUY_EARLIER_ARRIVED_TITLE}
            </Text>
            <Text variant="caption" className="text-fg-secondary text-center">
              {earlier.kind === 'open' ? BUY_EARLIER_OPEN : BUY_EARLIER_ARRIVED}
            </Text>
            <Pressable
              testID="presale-confirm-earlier-solscan"
              onPress={() => {
                Linking.openURL(getExplorerUrl(earlier.signature)).catch(() => {});
              }}>
              <Text className="text-accent-transparent text-center">{BUY_SOLSCAN_LINK}</Text>
            </Pressable>
          </View>
        ) : null}
```

- [ ] **Step 4: Run to verify it passes**

Run: `npx jest src/screens/presale --forceExit` — PASS. `npx tsc --noEmit` — no output.

- [ ] **Step 5: Mutation checks**

| Mutation | Must go red |
|---|---|
| delete the `if (settled.open.length > 0 || …) { … return; }` block | 5a, 5b |
| condition without `settled.landed.length > 0` | 5b |
| move the `settleOpenBuys()` block below `rootNav.navigate('UnlockSend', …)` | 5a (`mockNavigate`) |
| do not `setAuthorizing(false)` | 5a (button), 5b (second tap) |

- [ ] **Step 6: Commit**

```bash
git add src/screens/presale/PresaleBuyConfirmScreen.tsx src/screens/presale/__tests__/PresaleBuyConfirmScreen.openBuy.test.tsx
git commit -m "fix(presale): the confirm screen refuses to authorise over an earlier buy that may still land

Before the biometric prompt it asks the chain about every open buy in the
registry. One that may still land, or that has just arrived, stops the
authorisation with the reason and a Solscan link.

<TRAILER>"
```

---

### Task 6 (separate commit): Send's #21 Back listener must not outlive its focus

The merged bug (review I1): `TransactionStatusScreen.tsx:590-603` registers `hardwareBackPress` for as long as the screen is mounted. Done pushes `MainTabs` above `SendModal`, so #21 stays mounted; after Done on slow / unreachable / "Could not check yet" its listener (newest first) swallows Back on the dashboard and inside every stack and modal above it, pushing `MainTabs` again each time — until the stage changes, or for good after "Could not check yet". No funds risk. This is the ONLY edit to `TransactionStatusScreen.tsx` in this plan.

**Files:**
- Modify: `src/screens/transparent/TransactionStatusScreen.tsx` (props; the Back effect)
- Modify: `src/app/Navigator.tsx` (`TransactionStatusScreenNav`)
- Test: `src/screens/transparent/__tests__/TransactionStatusScreen.test.tsx` (append in the `fix round 2` describe), `src/app/__tests__/statusScreenWiring.test.tsx` (append)

**Interfaces — Produces:** `TransactionStatusScreenProps.isFocused?: boolean` (default `true`).

- [ ] **Step 1: Write the failing tests**

In `TransactionStatusScreen.test.tsx`, inside `describe('fix round 2 — …')`, after the `item 3 control` test:

```tsx
  it('6a: #21 left with Done on "slow" and no longer focused → it handles no Back at all (it used to swallow Back on the dashboard)', async () => {
    mockSubmit.mockResolvedValueOnce({signature: 'S1', lastValidBlockHeight: 1000});
    mockGetSignatureStatus.mockResolvedValue({value: null});
    mockGetBlockHeight.mockResolvedValue(0);
    const onDashboard = jest.fn();
    const ui = (isFocused: boolean) => withSafeArea(<TransactionStatusScreen intent={token} onDashboard={onDashboard} onViewDetails={jest.fn()} isFocused={isFocused} />);
    const r = render(ui(true));
    await waitFor(() => expect(r.getByText('Broadcasting transaction…')).toBeTruthy());
    const realNow = Date.now.bind(Date);
    nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => realNow() + 91_000);
    await waitFor(() => expect(r.getByText('Taking longer than usual')).toBeTruthy(), {timeout: 5_000});
    fireEvent.press(r.getByTestId('tx-status-done'));
    expect(onDashboard).toHaveBeenCalledTimes(1);
    expect(backHandlers.length).toBe(1); // positive control: focused, it does listen
    r.rerender(ui(false)); // the dashboard is above it now
    await waitFor(() => expect(backHandlers.length).toBe(0));
    expect(onDashboard).toHaveBeenCalledTimes(1);
    r.unmount();
  }, 20_000);
```

In `statusScreenWiring.test.tsx` add the Send mock next to the presale one and a test:

```tsx
interface SendStatusProps {
  onDashboard: () => void;
  isFocused?: boolean;
}
const mockSendStatusProps: SendStatusProps[] = [];
jest.mock('../../screens/transparent/TransactionStatusScreen', () => ({
  TransactionStatusScreen: (p: SendStatusProps) => {
    mockSendStatusProps.push(p);
    return null;
  },
}));

describe('Send #21 — its Back listener follows focus', () => {
  it('6b (review I1/I2): isFocused is wired — true on #21, false once Done has put the tabs above it (the screen is still mounted)', () => {
    mockSendStatusProps.length = 0;
    const {ref, go} = mount(true);
    go('MainTabs');
    go('SendModal', {screen: 'TransactionStatus', params: {intent: {from: {address: 'So11111111111111111111111111111111111111112'}}}});
    const last = () => mockSendStatusProps[mockSendStatusProps.length - 1]!;
    expect(last().isFocused).toBe(true);
    const renders = mockSendStatusProps.length;
    act(() => last().onDashboard());
    expect(ref.getRootState().routes.map(r => r.name)).toEqual(expect.arrayContaining(['SendModal']));
    expect(mockSendStatusProps.length).toBeGreaterThan(renders); // it re-rendered: still mounted
    expect(last().isFocused).toBe(false);
  });
});
```

(The `intent` shape and the way `shieldedRoutes.test.tsx:286-289` navigates to `TransactionStatus` are the model. If the Send stack's other screens must be mocked for the modal to mount, mock them as that file does.)

- [ ] **Step 2: Run to verify they fail**

Run: `npx jest src/screens/transparent/__tests__/TransactionStatusScreen.test.tsx src/app/__tests__/statusScreenWiring.test.tsx --forceExit -t "6"`
Expected: 6a FAIL at `backHandlers.length` 0 (stays 1; tsc also rejects the prop), 6b FAIL (`isFocused` undefined).

- [ ] **Step 3: Implement**

`TransactionStatusScreen.tsx` — in `TransactionStatusScreenProps` add:

```ts
  /**
   * Whether #21 is the screen on top. Done pushes the tabs above the Send modal and leaves #21 mounted, so
   * its Back handling must exist only while it is focused — otherwise it swallowed Back everywhere above it
   * (presale-buy-resend review I1). Default true.
   */
  isFocused?: boolean;
```

destructure `isFocused = true` in the component signature. In the Back effect (the one that begins `const sub = BackHandler.addEventListener('hardwareBackPress', () => {`) insert as its first statement:

```ts
    if (!isFocused) {
      return;
    }
```

and add `isFocused` to its dependency array: `[isFocused, backBlocked, backIsDone, onDashboard]` (the existing `eslint-disable-line` comment stays).

`Navigator.tsx`, `TransactionStatusScreenNav`: add `const isFocused = useIsFocused();` and pass `isFocused={isFocused}` to `<TransactionStatusScreen>`. Nothing else in that function changes.

- [ ] **Step 4: Run to verify they pass**

Run: `npx jest src/screens/transparent src/app/__tests__ --forceExit` — PASS (every existing #21 test included: the default is `true`). `npx tsc --noEmit` — no output.

- [ ] **Step 5: Mutation checks**

| Mutation | Must go red |
|---|---|
| `TransactionStatusScreen.tsx`: delete `if (!isFocused) return;` | 6a |
| …: `isFocused` missing from the dependency array | 6a |
| `Navigator.tsx`: delete `isFocused={isFocused}` in `TransactionStatusScreenNav` | 6b |

- [ ] **Step 6: Commit (its own commit)**

```bash
git add src/screens/transparent/TransactionStatusScreen.tsx src/screens/transparent/__tests__/TransactionStatusScreen.test.tsx src/app/Navigator.tsx src/app/__tests__/statusScreenWiring.test.tsx
git commit -m "fix(send): #21's Back listener exists only while #21 is focused

Done pushes the tabs above the Send modal and leaves #21 mounted. After Done
on slow / unreachable / could-not-check its listener kept answering Back on
the dashboard and on every screen above it. It now follows useIsFocused().

<TRAILER>"
```

---

### Task 7: Design files, gates, phone check

**Files:** `/home/user/Downloads/index.html`, `/home/user/Downloads/screen.md` (outside the repo, not committed). No code.

- [ ] **Step 1: Back up the design files (dated, never overwritten)**

```bash
cd /home/user/Downloads
SFX=.bak-2026-11-29; for s in "" b c d e; do [ -e "index.html$SFX$s" ] || [ -e "screen.md$SFX$s" ] || { SFX="$SFX$s"; break; }; done
echo "backup suffix: $SFX"
cp -p index.html "index.html$SFX" && cp -p screen.md "screen.md$SFX"
```

Write the printed suffix into the report; Step 3's `diff` uses the same `$SFX` (run both steps in one shell, or re-set the variable by hand to the printed value).

- [ ] **Step 2: `screen.md`**

#23 — after the line `` `pending`: "Order pending" banner. `` insert one paragraph:

```
Buy status — one signature, never bought twice (2026-11-29, owner-approved): one authorisation signs ONE transaction. Before it is signed: "Preparing your order…" / "Nothing has been sent yet" (CTA "Preparing…"). Signed, being handed to the network: "Sending your order…" / "It is signed and on its way to the network." (CTA "Sending…"). Accepted: "Order pending · Submitted to Solana mainnet · waiting for first confirmation". While its blockhash is valid the SAME signed transaction is re-sent every ~5 s; a new one is never signed automatically. The broadcast failed after signing → "May have been sent — checking" (warning; "The connection failed while sending. The network may still have this purchase, so it is not sent again while it can still arrive."; CTA "Checking…"; caption "Don't close the app · this takes up to about a minute"; no Retry, no Done). 90 s unconfirmed → "Taking longer than usual" / "It has not been confirmed yet." (Solscan link, Done). No answer from the network for 120 s → "Can't reach the network" / "This purchase may still arrive. Wait a few minutes, then check your allocation on the Presale screen before buying again." (Solscan link, Done only). Expired (30 blocks past its last valid block) and not found in history → Purchase failed · "Transaction expired — the network didn't include it in time. No funds were sent. Tap Retry." or, after a failed broadcast, "It did not reach the network in time and can no longer arrive. No funds were sent. Tap Retry to buy again." (Retry + Done). A Retry first asks whether the earlier attempt arrived: arrived → Purchase complete; could not be asked → "Could not check yet" · "Could not check whether the earlier attempt arrived — nothing new was signed. Try again in a moment."; then "Trying again…". An earlier purchase (another screen, or before the app was closed) that may still arrive → "An earlier purchase is still being checked" · "It may still arrive, so nothing new was signed. Try again in a moment."; one that has arrived → "An earlier purchase has arrived" · "Nothing new was signed. Check your allocation on the Presale screen before buying again." — the same two notices appear on the confirm screen above "Confirm & Buy", before the biometric prompt. Done: where a purchase may still arrive (slow, can't reach, could not check) the screen stays open underneath, keeps checking and records the purchase if it arrives, but never signs again ("This purchase was closed before it finished, so it is not sent again from here. Wait a few minutes, then check your allocation on the Presale screen before buying again."); after Purchase complete or a definite failure Done returns to the dashboard and the buy screens are gone. The failed state's second button is "Done" (was "Cancel"). Back: refused with an alert ("Purchase in progress" · "Stay on this screen until the result is shown. Leaving now could let the same purchase be made twice.") while preparing / sending / pending / checking; otherwise Back = Done. Tapping the Home tab while a purchase may still arrive does not leave the screen (same alert while in progress). iOS swipe off.
```

#21 — append to its dated notes one line:

```
Back after Done (2026-11-29): #21 handles Back only while it is the screen on top. After Done on slow / can't reach / could not check it stays open underneath and no longer answers Back on the dashboard.
```

- [ ] **Step 3: `index.html`**

- #23 state list (the `<ul>` with the `23a … 23f` bullets): the `23b` bullet says `"Done" secondary` on pending — that contradicts "no Done while in flight". Change that phrase to `no button while pending (disabled "Order pending…" CTA) · "Done" appears only on slow / can't reach / failed / complete`, and add one `<li>` after it in the house style of #21's `1b` bullet (bold lead, `<i>(2026-11-29)</i>`, `·` separators) carrying the content of Step 2's #23 paragraph.
- "(F) Android-specific": replace the bullet `Predictive back ENABLED on 23a, 23c, 23d · disabled during in-flight broadcast (handled inside #20 / #21 chain, not here)` with `Predictive back ENABLED on 23a, 23c, 23d · buy status screen <i>(2026-11-29)</i>: refused with an alert while preparing / sending / pending / checking, otherwise Back = Done · the Home tab does not pop the stack while a purchase may still arrive · handled by the status screen and the tab navigator (it is not #21)`; make the matching edit in the "Predictive back parity" bullet.
- "(F)": the bullet `23b background polling continues even if app backgrounded · WorkManager …` describes something that is not built. Do not change it; list it in the report as a design/implementation gap that predates this work.
- #21 notes: add one `<li>` with Step 2's #21 line.

**Say loudly in the PR body and the report:** the new states (`sending`, `checking`, `can't reach the network`, `could not check yet`, the two "earlier purchase" notices on the status and confirm screens) have notes but NO drawn mockup; they reuse #21's 1b / unreachable layouts.

Verify:

```bash
cd /home/user/Downloads
diff "screen.md$SFX" screen.md | grep -c '^[<>]'
diff "index.html$SFX" index.html | grep '^[<>]' | cut -c1-120
```

Expected: `screen.md` 2 (two added lines); `index.html` only the lines named above. Any other line is an accident: restore it from the backup.

- [ ] **Step 4: Gates — run all, record the output**

```bash
cd /home/user/Solana/Project/NocturaWallet
npx tsc --noEmit
npm run lint:ci 2>&1 | grep problems
node scripts/check-no-tge-date.mjs
npx jest --forceExit
TZ=UTC /usr/bin/node node_modules/.bin/jest --forceExit --maxWorkers=3
```

Expected: `tsc` no output · lint `✖ 141 problems (0 errors, 141 warnings)` (baseline, main 645bdc1, 2026-11-29; the two new `eslint-disable-line react-hooks/exhaustive-deps` carry their reason; a higher count = a new warning: fix it) · TGE gate exits 0 · both jest runs (Node 24 via `npx`, Node 22 via `/usr/bin/node`) all green — read the summary line. New tests: module 10, registry 11, status screen 26, confirm 3, wiring 8, #21 1.

Do not run `npx prettier --write`.

- [ ] **Step 5: Phone check (owner decisions of 2026-11-29)**

Facts: presale routes exist only when `isPresaleEnabled()` (`src/constants/chain.ts`, mainnet build); the status screen mounts only after an authorised buy and then calls the real signer. There is no fault switch, and none is to be added.

**Stay on Jest only — say so in the PR body in these words:** "May have been sent — checking" after an accepted-then-lost broadcast, the expiry look-ups, adoption, "Can't reach the network", the registry across an app restart, the earlier-purchase notices.

**(a) Airplane mode, minimum amount — signs nothing.** With a funded mainnet wallet: Presale → type the on-chain minimum (so that a slip is a small, legitimate purchase) → reach the confirm screen and wait for "Confirm & Buy" (the simulation needs the network) → switch airplane mode ON → Confirm & Buy → authorise. The signer needs the referrer read and `getLatestBlockhash` before `tx.sign`, so offline nothing is signed. Check, in order:
1. "Preparing your order…" / "Nothing has been sent yet", CTA "Preparing…".
2. Hardware Back now → alert "Purchase in progress"; the screen stays.
3. Tap the **Home tab** now → the same alert; the screen stays (C1).
4. Within about 12 s (the read's bound — it must NOT hang longer): "Purchase failed" with Retry and **Done** (not Cancel), no Solscan link (nothing was signed).
5. Back or Done → the dashboard; Back on the dashboard does NOT return to the buy screens (they were popped).
6. Presale → the allocation is unchanged. Keep airplane mode on until this point; then switch it off.

Honest limit of (a): it shows the pre-sign states only. "checking" cannot be produced on a phone without a signed transaction; the owner's wording "verifying checking/Back/Home-tab states" is met for Back and Home-tab, not for checking — report it that way.

**(b) ONE real minimum mainnet buy — only when the owner says "zdaj" at that moment.** Do not start it on an earlier or a general approval. Check: "Preparing your order…" → "Sending your order…" → "Order pending" → "Purchase complete" with a Slot; tap the **Home tab during "Order pending"** → alert, the screen stays (C1 on a live buy); Done → dashboard, Back does not return to the buy screens; the allocation on the Presale screen grew once; the coordinator shows one row for the signature; a second Presale → Buy → the confirm screen shows no "earlier purchase" notice (cancel there — do not buy again).

**(c) Send, no presale involved (devnet build is enough):** make a Send that ends on "Taking longer than usual" if the network gives one (otherwise airplane mode right after the broadcast, wait 120 s for "Can't reach the network"), tap Done, then press **Back on the dashboard**: it must behave as the dashboard's Back (not jump/push the dashboard again). Before Task 6 it was swallowed.

**(d)** `gestureEnabled: false` matters on iOS only — iOS release list.

- [ ] **Step 6: Report (no commit — the design files are outside the repo)**

Gate outputs verbatim; every mutation table with red/green per row; the result of the 4h instrument check; which phone checks ran or were skipped and why; the backup suffix; the Known limits; the design gap noted in Step 3.

---

## Owner — still open

- **O1 (copy, new in r2, not yet approved):** "Sending your order…" / "It is signed and on its way to the network."; "An earlier purchase is still being checked" / "It may still arrive, so nothing new was signed. Try again in a moment."; "An earlier purchase has arrived" / "Nothing new was signed. Check your allocation on the Presale screen before buying again."
- **O2 (behaviour, D12):** the app no longer tries a second and third time by itself; after about a minute without a confirmation the user sees "Transaction expired" and taps Retry. This is the answer to review I4; say if automatic re-signing should stay instead.
- **O3 (D11):** the Home tab is refused (not hidden) while a purchase may still arrive.

## Unsettled

- **U1:** whether `POST /solana/purchase` dedupes on `txHash` server-side (coordinator repo). The client now sends at most once per signature per device.
- **U2:** test 4h depends on the tab bar and the frame-deferred `popToTop` working under Jest; the plan makes it an explicit stop-and-report check instead of assuming it.
- **U3:** `zustand` `persist.rehydrate()` may be async in the installed version (test 2c says what to do).
- **U4:** Send #21 keeps unbounded reads and automatic re-signing (Known limits) — a follow-up, not this PR.
