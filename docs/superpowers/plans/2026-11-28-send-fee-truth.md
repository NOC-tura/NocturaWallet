# Send Fee Truth Implementation Plan — r3

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Revision r3 (2026-11-28) — re-review of r2 (approved, 7 Minor) folded in**

- **R1:** the rent is READ, not enforced — said so in the Goal and D11 ("as the network reports it"; same trust as the balances shown). Each rent read now also has a FLOOR (half the value measured 2026-11-28), so a wrong-low answer is refused like a wrong-high one. No simulation cross-check (coordinator).
- **R2:** the token-account rent is validated only for token sends; a bad token-rent read no longer blocks a SOL send.
- **R3:** once an attempt landed and failed, #21 keeps "Fee paid" (network fee only) even if a later Retry expires.
- **R4:** the refusal copy no longer says "Go back" (#21 has only Done): "Start the send again."
- **R5:** the hook's retry-all assertion sits inside `waitFor`. **R6:** note on the `known` narrowing. **R7:** the extension's stale rent constants are a named follow-up, not this PR.
- Phone check: a devnet SOL send from an account already below the minimum (settles D13's condition).

**Revision r2 (2026-11-28) — change log against r1**

- **Review I1 + owner:** the Noctura markup is carried in the intent like the price (`markupLamports`), shown from the carried value on every screen, and the signer refuses (`E_SEND_FEE_CHANGED`, nothing broadcast) when the live markup differs at sign time. #12 subscribes to the presale store so its figure cannot be stale.
- **Review I2 + owner:** SOL MAX follows the speed (a tier change after MAX recomputes the amount). #12 refuses any send that would take the account from rent-exempt to 1…(minimum − 1) lamports, with an explanation.
- **New finding while doing I2 (measured 2026-11-28 on mainnet AND devnet):** `getMinimumBalanceForRentExemption(0)` = **650 240** and `(165)` = **1 488 440** — NOT the 890 880 / 2 039 280 in `core/solana/transfer.ts`, which `core/presale/limits.ts:29-34` documents as UPPER BOUNDS ("never the exact rent"). r1's rent row (0.00203928 SOL) would have shown a wrong figure. r2 reads both minimums from the chain on #12, carries the token-account rent in the intent, and uses the core constants only as sanity ceilings.
- **Review I3:** the one existing assertion that changes is named, with the reason (run 2026-11-28: the 8 affected suites pass today, 96 tests). `mockResolveCreateAta` gets a default at declaration.
- **Review I4:** the core vitest suite is in the gates (`web` and `extension` runners, the two CI uses), with `estimatePriorityFees` cases incl. `RpcForbidden`.
- **Review I5:** the signer pin (D8) runs over SOL / token / token + account creation in `sendSigner.test.ts`; #21 has a committed createAta test.
- **Minor M1–M9:** unused import/const removals named (M1); final `handleReview` code (M2); retry gives feedback and works for an unusable value (M3); #21 lists the same rows as #20, and a landed-but-failed transaction reads "Fee paid" with the network fee only (M4, coordinator ruling); #19 says so when its fee differs from #12's (M5); the recipient hint is not shown under a recipient error (M6); a token send without SOL for fee + rent is refused on #12 (M7); the extension note is corrected (M8); the design-file check no longer uses a line count (M9).
- **Owner:** chip ETAs (~30 s / ~10 s / ~3 s) are REMOVED. Copy approved: "Noctura fee", "Recipient token account", "Speed · network fee", "—" + "Enter the recipient to see the fee". **Coordinator:** no "included" phrasing — the "Priority" row on #19/#20 is the speed's name only; #12 has no Priority row (the selected chip says it).

**Goal:** Every screen of the mobile transparent Send flow (#12 → #19 → #20 → Unlock modal → #21) shows exactly what is signed, because the compute-unit price and the Noctura markup are read once on #12, carried in the intent, and bound to the signature (the signer uses the carried price and refuses a different markup). The token-account rent is the one figure that is read, not enforced: it is shown as the network reported it on #12 — the same trust as the balances — within stated bounds.

**Architecture:** #12 makes one read per open: the three tier prices (one `getRecentPrioritizationFees` call), the two rent minimums, and — for a token with a valid recipient — whether the recipient's token account must be created. The chosen tier's price, the markup and the token-account rent travel in `TransferIntent`. One pure helper, `sendFeeFor(intent)`, turns the intent into the fee with the same `computeUnitLimitFor` × price arithmetic the signer uses; every screen renders from it. #19 simulates and #21 signs with the carried price; neither estimates. The signer compares the carried markup with the one its own builder is about to charge, in the same synchronous step, and refuses on a difference.

**Tech Stack:** React Native 0.84 / TypeScript strict, TanStack Query v5, Zustand, jest + @testing-library/react-native (app), vitest (core, through `web/` and `extension/`), `core/solana/{priorityFee,transfer}.ts` (shared — ADDITIVE changes only).

**Spec:** no separate spec file. The brief is "Problem and evidence" + "Decisions" below (owner decisions 2026-11-28, review `send-fee-plan-review.md`, coordinator rulings). Design: `/home/user/Downloads/index.html` + `/home/user/Downloads/screen.md` (#12, #19, #20, #21), updated in Task 5.

---

## Problem and evidence (verified on a phone and on chain, 2026-11-28)

- Displayed: a static table duplicated in `SendScreen.tsx:71-77`, `TxSimulateScreen.tsx:72-77`, `TxConfirmScreen.tsx:23-28` — base 5 000 + normal 0 / fast 15 000 / urgent 50 000 lamports. A fourth hand-written compute-unit table sits in `TransactionStatusScreen.tsx:366-367`.
- Signed: `estimatePriorityFee(connection, level)` (floor 50 000 / 150 000 / 500 000 µL/CU, ceiling 20M / 40M / 76M) × the REQUESTED limit from `computeUnitLimitFor` (SOL 1 000, SPL 40 000, SPL + createAta 65 000) = `networkFeeLamports(1, price, limit)`, plus `getTransferMarkupLamports()` (0 before TGE) as a separate transfer.
- Evidence: a Normal SPL send showed "Fee 0.000005 SOL · Priority 0 SOL" on #12/#19/#20 and paid 7 000 lamports (sig `TwXm2muGBLDEzwqnfkzi4BKD4urxmcVSwktYfbiFbUdbAys4kPRLxWeFpdSkWqdXMEH4L5cdAbNs6KHuBJDYwSF`; price 50 000, limit 40 000 → 5 000 + 2 000).
- The price is estimated twice (#19, #21) and again on every resubmit. #21's `priorityFeeUsed` holds the LATEST estimate, which can differ from the price of an earlier attempt that actually landed (correction to the bug report: it is not 0 on `alreadyLanded`).
- SOL MAX on #12 subtracts the static fee; and nothing in `src/` stops a send that leaves 1…(rent minimum − 1) lamports, which the runtime refuses (`InsufficientFundsForRent`) — the user pays the fee for a failed transaction (#19 offers "Continue anyway", #21 sends with `skipPreflight`).
- The markup is read live at five points (`feeEngine.getEffectiveFee` reads `usePresaleStore.getState()`), never carried. Latent today (always 0n: `setTgeStatus` has no caller, default `'pre_tge'`).
- Same class, found while reading: #19's "After" ignores the rent the sender pays when the recipient's token account is created and prints "0 SOL" when negative; #19/#20 never show the markup; #21 says "Fee paid" before anything is confirmed.

## Decisions (each with its reason)

- **D1 — one read when #12 opens.** New `estimatePriorityFees(reader)` in core returns `{normal, fast, urgent}` from a single `getRecentPrioritizationFees` call. Read with `staleTime: Infinity`, `gcTime: 0`, no focus/reconnect refetch: the figure a user looks at never changes under them and Back from #19 keeps the same price. (No global invalidation touches these keys, and the Send modal unmounts on close — review §1.)
- **D2 — the intent carries inputs, not a computed fee.** `priorityFeeMicroLamports: number`, `markupLamports: string`, `tokenAccountRentLamports: string`. The fee is a function of them plus (token, createAta, tier); #19 may correct `createAta`, so a pre-computed fee could drift while one helper deriving it everywhere cannot.
- **D3 — every carried value is re-checked where it is used** (`SendFeeError`, `E_SEND_FEE`): price an integer in `[FLOOR[tier], CEILING[tier]]`; markup a non-negative integer string; for a token send, rent an integer string within D11's band (not checked for SOL, which never uses it). Navigation params are a new hop after the estimator's clamp, and the clamp exists so nothing can drain a balance through fees. #19 fails, #20 disables Send, #21 signs nothing.
- **D4 — createAta is resolved on #12** (one `getAccountInfo` once a token and a valid recipient are chosen): the limit, the fee and the rent row depend on it. **Until known, "—"** with "Enter the recipient to see the fee" (owner-approved). #19 re-reads it (freshest read; the create instruction is NOT idempotent) and shows the fee for ITS answer; if that differs from #12's it says so (M5); on RPC failure it keeps #12's answer.
- **D5 — a failed read is a state, not a default.** In the app the estimator returns the floors on RPC failure (the app's `Connection` never throws `RpcForbidden`), which is still exact because the floor is what gets signed. A rejected price read, a failed rent read, a failed account read, or a value outside its bounds → "—" + "Fee unavailable · tap to retry"; the tap shows "Estimating…" while it runs. CTA and SOL MAX stay disabled.
- **D6 — no expiry on the carried price.** Bounded by floor and ceiling (≤ 0.005 SOL priority); blockhash fresh at sign time; #21 makes at most 3 attempts at the same price, then "expired". A stale price costs time, never money.
- **D7 — vocabulary.** "Network fee" is the whole network fee (5 000 + priority) on every screen — the explorer's number. No separate priority amount and no "included" phrasing (coordinator). Chips: name + that speed's whole network fee, no ETA (owner). Rows that appear only when they apply: "Recipient token account" (rent, when created), "Noctura fee" (when > 0). #12 has no Priority row; #19/#20 keep the "Priority" label with the speed's name ("Normal" / "Fast" / "Instant").
- **D8 — #21 does not read `meta.fee`.** It would cost a `getTransaction` that can be null at `confirmed`; the fee is `5 000 × signatures + ceil(price × limit / 1e6)` by protocol. Every attempt #21 issues carries the same price and limit, so the figure is right on `alreadyLanded` too. A test drives the REAL signer for SOL / token / token + account creation and checks the helper against the ComputeBudget values it emitted.
- **D9 — #21 rows (coordinator ruling).** Same rows as #20. Once any attempt of this screen landed and failed, that stays shown ("Fee paid", network fee only) even if a later Retry expires — the fee was paid (R3). Confirmed → "Fee paid" + rent row (when created) + Noctura fee row (when > 0). Landed but failed → "Fee paid", network fee ONLY (the fee was charged; rent and markup were not). Still in flight (broadcasting / slow) → "Network fee" + the same conditional rows. Failed without landing (expired) → no fee rows: nothing was charged. *(The last line is this plan's call, not ruled on.)*
- **D10 — markup: carried and enforced at the signer (owner).** #12 reads `getTransferMarkupLamports()` at render, re-rendering on the presale store's `tgeStatus` / `isZeroFeeEligible`; the value at Review goes into the intent. `submitTransparentTransfer` takes `expectedMarkupLamports` and compares it with `getTransferMarkupLamports()` immediately before it builds the instructions, with no `await` in between — the builder's own `appMarkup()` therefore reads the same store state. A difference throws `SendFeeChangedError` (`E_SEND_FEE_CHANGED`): nothing built, signed or sent; not retryable; the user restarts. #21 also checks before the keychain is asked, so no biometric prompt precedes a refusal.
- **D11 — rent minimums are read from the chain (owner: "the real minimum, not a guess"), within a band.** `getMinimumBalanceForRentExemption(0)` and `(165)` on #12. Each is accepted only as an integer between a FLOOR and its core constant (the documented upper bound): account 325 120 … 890 880, token account 744 220 … 2 039 280. The floors are half of what both clusters returned on 2026-11-28 (650 240 / 1 488 440). Why half: rent has only ever gone down (6 960 → 5 080 lamports per byte, −27 %), so the band leaves room for a further cut larger than the last one without a release, while a zero or near-zero answer — which would understate the rent row and hollow out D13 — is refused. A value outside the band is "Fee unavailable", fail-closed. **What this is and is not (re-review R1):** the price and the markup are bound to what is signed; the rent is what the RPC said on #12, the same trust as the balances the wallet shows. The runtime charges the real rent whatever was displayed, so a wrong read can misstate the row but cannot make the send cost more than the chain's rent. No simulation cross-check (coordinator). The token-account rent is carried and is checked only for token sends (R2); the account minimum is used on #12 only.
- **D12 — SOL MAX follows the speed (owner).** MAX sets a flag; while it is set the amount is recomputed whenever the exact total changes (speed, markup, balance); a manual edit, a token change or a Pay-URI amount clears it. MAX = balance − exact total, which leaves exactly 0 (allowed).
- **D13 — the rent window (owner).** With `left = SOL balance − (amount, SOL only) − exact total`: `left < 0` → not enough (SOL: the existing "short by"; token: "Not enough SOL for the fees — short by …", M7); `0 < left < minimum` while the balance is currently ≥ minimum → refused with "send everything or leave at least the minimum". The `balance ≥ minimum` condition is the runtime's own rule: it refuses the transition from rent-exempt to rent-paying, but lets an account that is already below the minimum keep spending down. *(Stated from knowledge of the runtime's rent-state transition check; the reviewer should confirm it — if wrong, drop the condition, which only makes the rule stricter.)*

## Out of scope (stated loudly — do NOT fix here)

- **A SOL send that creates a NEW system account with less than the minimum** (recipient side) also fails on chain; the extension refuses it (`prepare.ts:363`, `recipient-below-rent`). It needs a recipient-existence read on #12; separate change. #19's simulation reports it.
- **Extension:** `prepare.ts:296-352` estimates once and prices the built message — exact from its #19 on; on quote expiry it re-prepares VISIBLY with an "updated" notice (`extension/src/app/screens/Confirm.tsx:202,292,301,400`). Its #12 (`Send.tsx:363`) shows `~0.000005 SOL` (base only, marked approximate); its MAX uses a worst-case bound. **FOLLOW-UP, its own issue (re-review R7), not this PR:** it treats the 890 880 / 2 039 280 constants as exact (`prepare.ts:334, 357-364`) — an overstated rent row (by 550 840 lamports today) and a stricter window than the chain's: the same wrong-figure class on another surface.
- **Web:** no send flow; `web/src/presale/useBuy.ts:104` estimates at build time. Not affected.
- **Mobile presale buy** (`presaleBuyModule.ts:234,286`): fee display not audited.
- The shielded Send variant.

## Global Constraints

- Do NOT run `npx prettier --write`, `git stash`, or kill any process. Do not push. Commit only at the end of each task, on branch `fix/send-fee-truth`.
- TypeScript strict: no `any`, no `@ts-ignore`. No `// TODO`. Amounts are `bigint` lamports (strings in the intent — navigation params must be serialisable); the compute-unit price is an integer `number`.
- All new user-visible copy is English and lives in `src/copy/sendFee.ts`.
- Honesty rule: a figure is shown only when it is the one that will be signed or charged; otherwise "—" / "Estimating…". Never a guessed number, never a made-up 0, never a constant where the chain has the real value.
- `core/` changes are additive only. `estimatePriorityFee` keeps its signature and behaviour. `TOKEN_ACCOUNT_RENT_LAMPORTS` / `SYSTEM_ACCOUNT_RENT_LAMPORTS` are NOT changed (the extension and presale use them as bounds).
- Never publish the TGE date (`node scripts/check-no-tge-date.mjs`).
- Tests: follow `src/screens/transparent/__tests__/` (screens lazy-`require` modules; tests `jest.mock` them; mock-factory variables are named `mock…`). NO jest fake timers with async `act` (hangs on Node 22 CI) — real timers and `waitFor`. `@solana/web3.js` is the manual mock under the app's jest.
- Mutation-check every new test: break the code it guards, see it FAIL, restore. Record the mutations in the commit body.
- An existing assertion may change ONLY where this plan names it (Task 3 step 1a). Anything else that goes red is a finding to report, not to adjust.
- Gates, at the end of EVERY task (record the lint baseline before Task 1):

```bash
npx tsc --noEmit
npm run lint:ci 2>&1 | grep problems        # ✖ 143 problems (0 errors, 143 warnings) — before and after
node scripts/check-no-tge-date.mjs
npx jest --forceExit                                                         # Node 24
TZ=UTC /usr/bin/node node_modules/.bin/jest --forceExit --maxWorkers=3      # Node 22
# core/ is ignored by the root jest; CI runs it through web/ and extension/ (`npm run verify` on any core/** change):
(cd web && npx vitest run core/solana)                                       # verified working 2026-11-28
(cd extension && npx vitest run core/solana core/fees)
```

- Commit trailer: `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`

## Review Focus

1. **A token is selected and the recipient is not yet valid** → "—" and the hint, never the 40 000-unit figure. Task 2.
2. **The recipient's token account must be created** → the 65 000 limit and the rent AS READ FROM THE CHAIN (0.00148844 SOL today) on #12/#19/#20/#21, subtracted from "After". Tasks 1–4.
3. **MAX, then a speed change** → the amount follows; **an amount leaving 1…(minimum − 1) lamports** → refused with the explanation, at both boundaries. Task 2.
4. **Expiry → resubmit, and an earlier attempt that landed** → every attempt signs the carried price; the fee row is that figure. Task 4.
5. **The markup changes between #12 and signing** → nothing is built, signed or sent; the user is told to restart. Task 4.

Not covered by a test (reviewer: read the code): the user leaving #12 open for a long time (D6, accepted); a rent rate change between #12 and execution (a protocol feature activation — the simulation on #19 would show it); D13's `balance ≥ minimum` condition against a real cluster.

## File Structure

| File | Change | Responsibility |
|---|---|---|
| `core/solana/priorityFee.ts` | modify | export `FLOOR`; add `estimatePriorityFees` |
| `core/solana/__tests__/priorityFee.test.ts` | modify | vitest cases for the new function |
| `src/modules/solana/priorityFee.ts` | modify | re-export `FLOOR`; `Connection`-typed `estimatePriorityFees` |
| `src/modules/solana/sendFee.ts` | create | `sendFeeFor`, `SendFee`, `SendFeeError`, `SendFeeChangedError` |
| `src/copy/sendFee.ts` | create | fee copy + `solAmount` |
| `src/types/transfer.ts` | modify | three carried fields |
| `src/hooks/useSendFeeQuote.ts` | create | #12's one read: prices, rent minimums, createAta |
| `src/hooks/useTransferMarkupLamports.ts` | create | the live markup, re-rendering on the presale store |
| `src/screens/transparent/SendScreen.tsx` | modify | chips, fee card, MAX-follows-speed, the SOL-left rules, intent |
| `src/screens/transparent/TxSimulateScreen.tsx` | modify | simulate with the carried price; delta card from the helper |
| `src/screens/transparent/TxConfirmScreen.tsx` | modify | rows + Unlock `networkFee` from the helper |
| `src/modules/solana/sendTransaction.ts` | modify | `expectedMarkupLamports` + the refusal |
| `src/screens/transparent/TransactionStatusScreen.tsx` | modify | sign with the carried values; fee rows |
| `/home/user/Downloads/index.html`, `screen.md` | modify (Task 5) | design, with `*.bak-2026-11-28` |

Fixture values used throughout the tests (the chain's figures on 2026-11-28): `RENT = {account: 650_240, tokenAccount: 1_488_440}`; floors `{normal: 50_000, fast: 150_000, urgent: 500_000}`.

---

### Task 1: The tier estimator and the one fee helper

**Files:**
- Modify: `core/solana/priorityFee.ts`, `core/solana/__tests__/priorityFee.test.ts`
- Modify: `src/modules/solana/priorityFee.ts`
- Create: `src/modules/solana/sendFee.ts`, `src/copy/sendFee.ts`
- Test: `src/modules/solana/__tests__/priorityFee.test.ts`, `src/modules/solana/__tests__/sendFee.test.ts` (new), `src/modules/solana/__tests__/sendSigner.test.ts`

**Interfaces:**
- Consumes: `computeUnitLimitFor`, `networkFeeLamports`, `TOKEN_ACCOUNT_RENT_LAMPORTS` from `core/solana/transfer.ts`; `CEILING`, `PriorityLevel` from `core/solana/priorityFee.ts`.
- Produces:
  - core: `export const FLOOR`; `export async function estimatePriorityFees(reader: FeeReader): Promise<Record<PriorityLevel, number>>`
  - `src/modules/solana/priorityFee.ts`: `estimatePriorityFees(connection: Connection)`, `FLOOR`
  - `src/modules/solana/sendFee.ts`:
    ```ts
    export interface SendFeeInput {tokenMint: string; createAta: boolean; priorityLevel: PriorityLevel; priorityFeeMicroLamports: number; markupLamports: string; tokenAccountRentLamports: string}
    export interface SendFee {networkLamports: bigint; markupLamports: bigint; rentLamports: bigint; totalLamports: bigint}
    export class SendFeeError extends Error {readonly code: 'E_SEND_FEE'}
    export class SendFeeChangedError extends Error {readonly code: 'E_SEND_FEE_CHANGED'}
    export function sendComputeUnitLimit(input: Pick<SendFeeInput, 'tokenMint' | 'createAta'>): number
    export function sendFeeFor(input: SendFeeInput): SendFee
    export const ACCOUNT_RENT_FLOOR_LAMPORTS = 325_120n; export const TOKEN_ACCOUNT_RENT_FLOOR_LAMPORTS = 744_220n;
    ```
  - `src/copy/sendFee.ts`: `FEE_ESTIMATING`, `FEE_NEEDS_RECIPIENT`, `FEE_RETRY`, `FEE_ROW_MARKUP`, `FEE_ROW_RENT`, `SEND_FEE_INVALID`, `SEND_FEE_CHANGED`, `FEE_NOTE_ACCOUNT_NEW`, `FEE_NOTE_ACCOUNT_EXISTS`, `TIER_LABEL`, `solAmount(lamports)`, `feeShortLine(shortBy)`, `belowMinimumLine(left, minimum, isSol)`

- [ ] **Step 0: Record the baseline**

```bash
cd /home/user/Solana/Project/NocturaWallet
npm run lint:ci 2>&1 | grep problems     # ✖ 143 problems (0 errors, 143 warnings)
npx tsc --noEmit && echo TSC_OK
(cd web && npx vitest run core/solana) | tail -4
```

- [ ] **Step 1: Write the failing tests**

(a) Append to `core/solana/__tests__/priorityFee.test.ts` (vitest; add `estimatePriorityFees`, `FLOOR`, `CEILING` to the import):

```ts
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

  it('an ordinary failure gives the floors', async () => {
    expect(await estimatePriorityFees({getRecentPrioritizationFees: async () => Promise.reject(new Error('timeout'))})).toEqual({normal: 50_000, fast: 150_000, urgent: 500_000});
  });

  it('a 403 is not swallowed', async () => {
    await expect(estimatePriorityFees({getRecentPrioritizationFees: async () => Promise.reject(new RpcForbidden('getRecentPrioritizationFees'))})).rejects.toBeInstanceOf(RpcForbidden);
  });
});
```

(b) Append to `src/modules/solana/__tests__/priorityFee.test.ts` (app jest; it has `conn(fees)`; add `estimatePriorityFees` to the import) — proves the app wrapper loads under the app's runner:

```ts
describe('estimatePriorityFees, as the app imports it', () => {
  it('one read, three tiers; floors when the network is quiet', async () => {
    const c = conn([0, 0, 0]);
    expect(await estimatePriorityFees(c)).toEqual({normal: 50_000, fast: 150_000, urgent: 500_000});
    expect((c as unknown as {getRecentPrioritizationFees: jest.Mock}).getRecentPrioritizationFees).toHaveBeenCalledTimes(1);
  });
});
```

(c) Create `src/modules/solana/__tests__/sendFee.test.ts`:

```ts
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
    expect(new SendFeeChangedError().message).toMatch(/Nothing was sent/);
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
```

(d) Append to `src/modules/solana/__tests__/sendSigner.test.ts` (it runs the REAL `submitTransparentTransfer` and the real `transactionBuilder`, with `sol()` / `spl()` builders, `A1`, `TEST_MINT`; add the imports at the top):

```ts
import {ComputeBudgetProgram} from '@solana/web3.js';
import {networkFeeLamports} from '../../../../core/solana/transfer';
import {sendFeeFor} from '../sendFee';

// send-fee-truth D8: the helper prices exactly the ComputeBudget values the real signer emits — on every branch
it.each([
  ['SOL', () => ({...sol(1, A1), priorityFee: 50_000}), {tokenMint: 'native', createAta: false}, 5_050n],
  ['token', () => ({...spl(1, A1), priorityFee: 50_000}), {tokenMint: TEST_MINT, createAta: false}, 7_000n],
  ['token + account creation', () => ({...spl(1, A1), createAta: true, priorityFee: 50_000}), {tokenMint: TEST_MINT, createAta: true}, 8_250n],
] as const)('send-fee-truth D8 (%s): shown network fee = 5 000 + signed price × signed limit', async (_name, params, shape, expected) => {
  const price = jest.mocked(ComputeBudgetProgram.setComputeUnitPrice);
  const limit = jest.mocked(ComputeBudgetProgram.setComputeUnitLimit);
  price.mockClear();
  limit.mockClear();
  await submitTransparentTransfer(params());
  const signedPrice = Number(price.mock.calls[0]![0].microLamports);
  const signedLimit = limit.mock.calls[0]![0].units;
  expect(signedPrice).toBe(50_000);
  const shown = sendFeeFor({...shape, priorityLevel: 'normal', priorityFeeMicroLamports: 50_000, markupLamports: '0', tokenAccountRentLamports: '1488440'});
  expect(shown.networkLamports).toBe(networkFeeLamports(1, signedPrice, signedLimit));
  expect(shown.networkLamports).toBe(expected);
});
```

- [ ] **Step 2: Run them — they must fail**

```bash
npx jest src/modules/solana/__tests__/priorityFee.test.ts src/modules/solana/__tests__/sendFee.test.ts src/modules/solana/__tests__/sendSigner.test.ts --forceExit
(cd web && npx vitest run core/solana/__tests__/priorityFee)
```
Expected: FAIL — `estimatePriorityFees` / `FLOOR` not exported; `Cannot find module '../sendFee'`.

- [ ] **Step 3: Implement**

`core/solana/priorityFee.ts` — `const FLOOR` becomes `export const FLOOR`; replace everything below `percentile` with:

```ts
/** The RPC is untrusted: non-finite and negative samples are discarded before any percentile. */
function sortedSamples(recent: {prioritizationFee: number}[]): number[] {
  return recent
    .map(r => r.prioritizationFee)
    .filter(f => Number.isFinite(f) && f >= 0)
    .sort((a, b) => a - b);
}

/** One tier's price from sorted samples: its percentile, floored and clamped. */
function priceFor(sortedAsc: number[], level: PriorityLevel): number {
  return Math.min(Math.max(percentile(sortedAsc, PERCENTILE[level]), FLOOR[level]), CEILING[level]);
}

/**
 * Compute-unit price (micro-lamports/CU) for a tier: the per-tier percentile of
 * recent prioritization fees, floored to a per-tier minimum and clamped to a
 * per-tier ceiling. Never throws — an RPC failure returns the floor so the send
 * proceeds.
 *
 * The RPC is untrusted: non-finite and negative samples are discarded, and the
 * result is clamped, so no RPC response can inflate the fee without bound.
 */
export async function estimatePriorityFee(reader: FeeReader, level: PriorityLevel): Promise<number> {
  try {
    return priceFor(sortedSamples(await reader.getRecentPrioritizationFees()), level);
  } catch (e) {
    // A 403 is terminal (spec §4): the send stops rather than proceeding on the floor.
    if (e instanceof RpcForbidden) throw e;
    return FLOOR[level];
  }
}

/**
 * All three tiers from ONE read, so the tiers a screen shows side by side come from the same
 * samples. Same rule, floor, ceiling and failure behaviour as estimatePriorityFee.
 */
export async function estimatePriorityFees(reader: FeeReader): Promise<Record<PriorityLevel, number>> {
  try {
    const sorted = sortedSamples(await reader.getRecentPrioritizationFees());
    return {normal: priceFor(sorted, 'normal'), fast: priceFor(sorted, 'fast'), urgent: priceFor(sorted, 'urgent')};
  } catch (e) {
    if (e instanceof RpcForbidden) throw e;
    return {...FLOOR};
  }
}
```

`src/modules/solana/priorityFee.ts` — add `FLOOR` to the re-export list; import `estimatePriorityFees as coreEstimatePriorityFees` alongside the existing core import; append:

```ts
/** All three tiers from one read — #12 calls this once per Send (send-fee-truth D1). */
export const estimatePriorityFees = (connection: Connection) => coreEstimatePriorityFees(connection);
```

Create `src/copy/sendFee.ts`:

```ts
/** Copy of the transparent Send's fee rows and refusals (send-fee-truth, 2026-11-28). English only. */
import {formatTokenAmount} from '../utils/parseTokenAmount';
import type {PriorityLevel} from '../../core/solana/priorityFee';

const SOL_DECIMALS = 9;

/** #12, while the price / rent / recipient account is being read */
export const FEE_ESTIMATING = 'Estimating…';
/** #12, a token is selected and no valid recipient yet: the fee depends on the recipient's token account */
export const FEE_NEEDS_RECIPIENT = 'Enter the recipient to see the fee';
/** #12, a read failed — a button */
export const FEE_RETRY = 'Fee unavailable · tap to retry';
export const FEE_ROW_MARKUP = 'Noctura fee';
export const FEE_ROW_RENT = 'Recipient token account';
/** #19 / #20 / #21: a carried value is not usable */
export const SEND_FEE_INVALID = 'The fee for this send could not be verified. Start the send again. (E_SEND_FEE)';
/** #21 / the signer: the Noctura fee is not the one that was shown. #21 offers only Done here, so the copy names no button it lacks (R4). */
export const SEND_FEE_CHANGED = 'The Noctura fee changed since you reviewed this send. Nothing was sent. Start the send again. (E_SEND_FEE_CHANGED)';
/** #19, its account read differs from #12's */
export const FEE_NOTE_ACCOUNT_NEW = "The recipient's token account has to be created — the fee is higher than on the previous screen.";
export const FEE_NOTE_ACCOUNT_EXISTS = "The recipient's token account already exists — the fee is lower than on the previous screen.";

export const TIER_LABEL: Record<PriorityLevel, string> = {normal: 'Normal', fast: 'Fast', urgent: 'Instant'};

export function solAmount(lamports: bigint): string {
  return `${formatTokenAmount(lamports, SOL_DECIMALS)} SOL`;
}

/** #12, a token send whose SOL does not cover the network fee, the rent and the Noctura fee */
export function feeShortLine(shortBy: bigint): string {
  return `Not enough SOL for the fees — short by ${solAmount(shortBy)}`;
}

/** #12 (owner 2026-11-28): the send would leave a balance the network refuses — more than nothing, less than the minimum */
export function belowMinimumLine(left: bigint, minimum: bigint, isSol: boolean): string {
  return isSol
    ? `This would leave ${solAmount(left)} on the account. An account must hold at least ${solAmount(minimum)} or nothing — send everything (MAX) or leave at least ${solAmount(minimum)}.`
    : `After the fees this account would hold ${solAmount(left)}. An account must hold at least ${solAmount(minimum)} or nothing — add SOL before sending.`;
}
```

Create `src/modules/solana/sendFee.ts`:

```ts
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
```

- [ ] **Step 4: Run — all pass**

Same two commands as Step 2. Expected: PASS, including every pre-existing `estimatePriorityFee` case in BOTH runners (the refactor must not change one).

- [ ] **Step 5: Mutation checks (mutate → the named test FAILS → restore)**

| Mutation | Test that must fail |
|---|---|
| `sendFee.ts`: limit always `computeUnitLimitFor({kind: 'spl', createAta: false})` | "creating the recipient token account…", D8 (token + account creation) |
| `sendFee.ts`: `rentLamports = TOKEN_ACCOUNT_RENT_LAMPORTS` when created (the constant, not the carried read) | "…the CARRIED rent" |
| `sendFee.ts`: drop `price > CEILING[...]` | "price above the tier ceiling" |
| `sendFee.ts`: drop the rent floor comparison | "rent below the floor" |
| `sendFee.ts`: validate the rent outside the `!== 'native'` branch | "R2: a SOL send never uses the token-account rent" |
| `sendFee.ts`: `totalLamports: networkLamports` | markup test, createAta test |
| core: `estimatePriorityFees` calls `estimatePriorityFee` three times | "reads once…" (vitest) |
| core: `estimatePriorityFees` `catch` returns the floors without the `RpcForbidden` rethrow | "a 403 is not swallowed" (vitest) |
| `sendTransaction.ts:83`: `computeUnitLimitFor({kind: 'spl', createAta: false})` hard-coded | D8 (token + account creation) |
| `sendTransaction.ts:82`: SOL limit `2_000` | D8 (SOL) |

- [ ] **Step 6: Gates, then commit**

```bash
git add core/solana/priorityFee.ts core/solana/__tests__/priorityFee.test.ts src/modules/solana/priorityFee.ts src/modules/solana/sendFee.ts src/copy/sendFee.ts src/modules/solana/__tests__/priorityFee.test.ts src/modules/solana/__tests__/sendFee.test.ts src/modules/solana/__tests__/sendSigner.test.ts
git commit -m "feat(solana): one fee helper for a transparent send and a three-tier price read

sendFeeFor prices a send from the carried price, markup and token-account rent with the limit the
signer requests. estimatePriorityFees returns all three tiers from one read.

Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
```

---

### Task 2: #12 reads once, shows the real fee, and refuses what the network would refuse

**Files:**
- Modify: `src/types/transfer.ts`
- Create: `src/hooks/useSendFeeQuote.ts`, `src/hooks/useTransferMarkupLamports.ts`
- Modify: `src/screens/transparent/SendScreen.tsx`
- Test: `src/hooks/__tests__/useSendFeeQuote.test.tsx`, `src/hooks/__tests__/useTransferMarkupLamports.test.tsx` (new); `src/screens/transparent/__tests__/SendScreen.test.tsx`, `SendScreen.mainNeverRead.test.tsx`; fixtures in `TxSimulateScreen.test.tsx`, `TxConfirmScreen.test.tsx`, `TransactionStatusScreen.test.tsx`, `src/modules/solana/__tests__/transferRisk.test.ts`

**Interfaces:**
- Consumes (Task 1): `estimatePriorityFees(connection)`, `sendFeeFor`, `SendFee`, copy. Existing: `resolveCreateAta`, `getTransferMarkupLamports` (`transactionBuilder`), `getConnection`, `usePresaleStore`, `TOKEN_ACCOUNT_SIZE` / `TOKEN_ACCOUNT_RENT_LAMPORTS` / `SYSTEM_ACCOUNT_RENT_LAMPORTS` (core).
- Produces:
  - `TransferIntent`: `priorityFeeMicroLamports: number`, `markupLamports: string`, `tokenAccountRentLamports: string` (all required); `createAta` now means "resolved on #12" (false for SOL).
  - ```ts
    export type TierPrices = Record<PriorityLevel, number>;
    export interface RentMinimums {account: number; tokenAccount: number | null}   // null: the token-account read was outside its band (a token send is then 'error'; a SOL send is not affected)
    export type SendFeeQuote =
      | {status: 'loading'}
      | {status: 'error'}
      | {status: 'needs-recipient'; prices: TierPrices; rent: RentMinimums}
      | {status: 'ready'; prices: TierPrices; rent: RentMinimums; createAta: boolean};
    export function useSendFeeQuote(tokenMint: string, recipient: string | null): {quote: SendFeeQuote; retry: () => void};
    export function useTransferMarkupLamports(): bigint;
    ```
  - testIDs on #12: `send-chip-normal|fast|urgent`, `send-chip-fee-normal|fast|urgent`, `send-fee-network`, `send-fee-rent`, `send-fee-markup`, `send-fee-note`, `send-fee-retry`, `send-fee-short`, `send-below-minimum`.

- [ ] **Step 1: Add the intent fields and extend the fixtures**

In `src/types/transfer.ts`, inside `TransferIntent`, replace the `createAta: boolean;` line with:

```ts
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
```

Add `priorityFeeMicroLamports: 50_000, markupLamports: '0', tokenAccountRentLamports: '1488440',` to the `intent` fixture in `TxSimulateScreen.test.tsx`, `TxConfirmScreen.test.tsx`, `TransactionStatusScreen.test.tsx` and to every `TransferIntent` literal in `transferRisk.test.ts` (`npx tsc --noEmit` lists any other).

- [ ] **Step 2: Write the failing hook tests**

Create `src/hooks/__tests__/useSendFeeQuote.test.tsx`:

```tsx
/** send-fee-truth D1/D4/D5/D11: #12's one read — tier prices, rent minimums, and whether the recipient's token account is created. */
import React from 'react';
import {act, renderHook, waitFor} from '@testing-library/react-native';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';

const mockEstimate = jest.fn();
const mockRent = jest.fn();
const mockResolveCreateAta = jest.fn();
jest.mock('../../modules/solana/priorityFee', () => ({estimatePriorityFees: () => mockEstimate()}));
jest.mock('../../modules/solana/connection', () => ({getConnection: () => ({getMinimumBalanceForRentExemption: (n: number) => mockRent(n)})}));
jest.mock('../../modules/solana/transactionBuilder', () => ({
  resolveCreateAta: (_c: unknown, recipient: {toBase58(): string}, mint: {toBase58(): string}) => mockResolveCreateAta(recipient.toBase58(), mint.toBase58()),
}));

import {useSendFeeQuote} from '../useSendFeeQuote';

const PRICES = {normal: 50_000, fast: 150_000, urgent: 500_000};
const RENT = {account: 650_240, tokenAccount: 1_488_440};
const NOC = 'B61SyRxF2b8JwSLZHgEUF6rtn6NUikkrK1EMEgP6nhXW';
const RECIPIENT = 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk';
const chainRent = async (n: number) => (n === 0 ? RENT.account : RENT.tokenAccount);

let qc: QueryClient;
function wrapper({children}: {children: React.ReactNode}) {
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}
beforeEach(() => {
  qc = new QueryClient();
  mockEstimate.mockReset().mockResolvedValue(PRICES);
  mockRent.mockReset().mockImplementation(chainRent);
  mockResolveCreateAta.mockReset().mockResolvedValue(false);
});
afterEach(() => qc.clear());

it('SOL: loading, then ready with the chain\'s rent minimums and createAta false — no recipient, no account read', async () => {
  const {result} = renderHook(() => useSendFeeQuote('native', null), {wrapper});
  expect(result.current.quote).toEqual({status: 'loading'});
  await waitFor(() => expect(result.current.quote.status).toBe('ready'));
  expect(result.current.quote).toEqual({status: 'ready', prices: PRICES, rent: RENT, createAta: false});
  expect(mockRent.mock.calls.map(c => c[0]).sort()).toEqual([0, 165]);
  expect(mockResolveCreateAta).not.toHaveBeenCalled();
});

it('a token without a valid recipient: needs-recipient — prices and rent known, the fee is not', async () => {
  const {result} = renderHook(() => useSendFeeQuote(NOC, null), {wrapper});
  await waitFor(() => expect(result.current.quote.status).toBe('needs-recipient'));
  expect(mockResolveCreateAta).not.toHaveBeenCalled();
});

it('a token with a recipient: ready carries what the account read said (true = it will be created)', async () => {
  mockResolveCreateAta.mockResolvedValue(true);
  const {result} = renderHook(() => useSendFeeQuote(NOC, RECIPIENT), {wrapper});
  await waitFor(() => expect(result.current.quote.status).toBe('ready'));
  expect(result.current.quote).toEqual({status: 'ready', prices: PRICES, rent: RENT, createAta: true});
  expect(mockResolveCreateAta).toHaveBeenCalledWith(RECIPIENT, NOC);
});

it('the price and the rent are read ONCE: a token change and a recipient change do not read them again', async () => {
  const {result, rerender} = renderHook(({mint, to}: {mint: string; to: string | null}) => useSendFeeQuote(mint, to), {wrapper, initialProps: {mint: 'native', to: null as string | null}});
  await waitFor(() => expect(result.current.quote.status).toBe('ready'));
  rerender({mint: NOC, to: RECIPIENT});
  await waitFor(() => expect(result.current.quote.status).toBe('ready'));
  rerender({mint: 'native', to: RECIPIENT});
  expect(mockEstimate).toHaveBeenCalledTimes(1);
  expect(mockRent).toHaveBeenCalledTimes(2);
});

it('a failed price read: error; retry reads again and says loading while it runs (M3)', async () => {
  mockEstimate.mockRejectedValueOnce(new Error('403'));
  const {result} = renderHook(() => useSendFeeQuote('native', null), {wrapper});
  await waitFor(() => expect(result.current.quote).toEqual({status: 'error'}));
  let release: (v: typeof PRICES) => void = () => undefined;
  mockEstimate.mockImplementationOnce(() => new Promise(r => (release = r)));
  act(() => result.current.retry());
  await waitFor(() => expect(result.current.quote).toEqual({status: 'loading'}));
  await act(async () => release(PRICES));
  await waitFor(() => expect(result.current.quote.status).toBe('ready'));
});

it('a failed account read: error (never a guessed createAta); retry re-reads the account only', async () => {
  mockResolveCreateAta.mockRejectedValueOnce(new Error('rpc'));
  const {result} = renderHook(() => useSendFeeQuote(NOC, RECIPIENT), {wrapper});
  await waitFor(() => expect(result.current.quote).toEqual({status: 'error'}));
  act(() => result.current.retry());
  await waitFor(() => expect(result.current.quote.status).toBe('ready'));
  expect(mockEstimate).toHaveBeenCalledTimes(1);
  expect(mockResolveCreateAta).toHaveBeenCalledTimes(2);
});

it.each([
  ['zero', 0],
  ['below the floor (half the 2026-11-28 figure)', 325_119],
  ['above the documented upper bound (890 880)', 890_881],
  ['a float', 650_240.5],
])('D11: an account minimum the chain could not have meant (%s) is an error, never used', async (_name, bad) => {
  mockRent.mockImplementation(async (n: number) => (n === 0 ? bad : RENT.tokenAccount));
  const {result} = renderHook(() => useSendFeeQuote('native', null), {wrapper});
  await waitFor(() => expect(result.current.quote).toEqual({status: 'error'}));
});

it('R2: an unusable TOKEN-account rent does not stop a SOL send (tokenAccount null); a token send is an error', async () => {
  mockRent.mockImplementation(async (n: number) => (n === 0 ? RENT.account : 100));
  const sol = renderHook(() => useSendFeeQuote('native', null), {wrapper});
  await waitFor(() => expect(sol.result.current.quote.status).toBe('ready'));
  expect(sol.result.current.quote).toEqual({status: 'ready', prices: PRICES, rent: {account: RENT.account, tokenAccount: null}, createAta: false});
  const token = renderHook(() => useSendFeeQuote(NOC, null), {wrapper});
  await waitFor(() => expect(token.result.current.quote).toEqual({status: 'error'}));
});

it('M3: retry with nothing failed (the screen found a value unusable) re-reads the prices and the rent', async () => {
  const {result} = renderHook(() => useSendFeeQuote('native', null), {wrapper});
  await waitFor(() => expect(result.current.quote.status).toBe('ready'));
  act(() => result.current.retry());
  // R5: both refetches are awaited — the rent one may start after the price one
  await waitFor(() => {
    expect(mockEstimate).toHaveBeenCalledTimes(2);
    expect(mockRent).toHaveBeenCalledTimes(4);
  });
});
```

Create `src/hooks/__tests__/useTransferMarkupLamports.test.tsx`:

```tsx
/** send-fee-truth D10 (review I1): the markup #12 shows follows the presale store — never a value frozen at first render. */
import {act, renderHook} from '@testing-library/react-native';
import {usePresaleStore} from '../../store/zustand/presaleStore';
import {getTransferMarkupLamports} from '../../modules/solana/transactionBuilder';
import {useTransferMarkupLamports} from '../useTransferMarkupLamports';

afterEach(() => usePresaleStore.setState({tgeStatus: 'pre_tge', isZeroFeeEligible: false}));

it('before TGE: 0; the store flips → the hook re-renders with the fee the builders now charge', () => {
  usePresaleStore.setState({tgeStatus: 'pre_tge', isZeroFeeEligible: false});
  const {result} = renderHook(() => useTransferMarkupLamports());
  expect(result.current).toBe(0n);
  act(() => usePresaleStore.setState({tgeStatus: 'claimable', isZeroFeeEligible: false}));
  expect(result.current).toBe(getTransferMarkupLamports());
  expect(result.current).toBeGreaterThan(0n);
  act(() => usePresaleStore.setState({isZeroFeeEligible: true}));
  expect(result.current).toBe(0n);
});
```

(This file uses the real store and fee engine, as `src/modules/solana/__tests__/transactionBuilder.test.ts` does — copy that file's `jest.mock` header if the store needs the MMKV mock.)

Run both → FAIL (modules missing).

- [ ] **Step 3: Implement the hooks**

Create `src/hooks/useTransferMarkupLamports.ts`:

```ts
/**
 * send-fee-truth D10: the Noctura markup a transparent Send is charged right now. getTransferMarkupLamports()
 * reads the presale store without subscribing, so a value taken once would go stale when the TGE status or
 * the zero-fee eligibility arrives; the two selectors below exist only to re-render when either changes.
 */
import {usePresaleStore} from '../store/zustand/presaleStore';
import {getTransferMarkupLamports} from '../modules/solana/transactionBuilder';

export function useTransferMarkupLamports(): bigint {
  usePresaleStore(s => s.tgeStatus);
  usePresaleStore(s => s.isZeroFeeEligible);
  return getTransferMarkupLamports();
}
```

Create `src/hooks/useSendFeeQuote.ts`:

```ts
/**
 * send-fee-truth (owner 2026-11-28): what #12 must know to show what will be signed and charged.
 *  - the three tier prices, from ONE read made when #12 opens (D1) — never refreshed under the user:
 *    the chosen one travels in the intent and is the price #21 signs;
 *  - the chain's two rent-exempt minimums (D11): a plain account's (the balance a send may not leave
 *    the account under) and a token account's (what creating the recipient's account costs). Read, not
 *    assumed: the constants in core are documented upper bounds and are used here only as ceilings;
 *  - for a token, whether the recipient's token account will be created (D4). Unknown until there is a
 *    valid recipient → 'needs-recipient'.
 * A failed or implausible read is 'error' — never a default (D5). A read in flight is 'loading', also
 * after a retry. `quote` is a new object on every render: put its fields in a dependency list
 * (`prices` and `rent` are referentially stable while their read's result is).
 */
import {useCallback} from 'react';
import {useQuery} from '@tanstack/react-query';
import {PublicKey} from '@solana/web3.js';
import {getConnection} from '../modules/solana/connection';
import {estimatePriorityFees} from '../modules/solana/priorityFee';
import {resolveCreateAta} from '../modules/solana/transactionBuilder';
import type {PriorityLevel} from '../../core/solana/priorityFee';
import {SYSTEM_ACCOUNT_RENT_LAMPORTS, TOKEN_ACCOUNT_RENT_LAMPORTS, TOKEN_ACCOUNT_SIZE} from '../../core/solana/transfer';
import {ACCOUNT_RENT_FLOOR_LAMPORTS, TOKEN_ACCOUNT_RENT_FLOOR_LAMPORTS} from '../modules/solana/sendFee';

export type TierPrices = Record<PriorityLevel, number>;

export interface RentMinimums {
  /** getMinimumBalanceForRentExemption(0): a balance must be 0 or at least this */
  account: number;
  /**
   * getMinimumBalanceForRentExemption(165): the sender pays this when the recipient's token account is created.
   * null when the read was outside its band — a token send is then 'error'; a SOL send never uses it (R2).
   */
  tokenAccount: number | null;
}

export type SendFeeQuote =
  | {status: 'loading'}
  | {status: 'error'}
  | {status: 'needs-recipient'; prices: TierPrices; rent: RentMinimums}
  | {status: 'ready'; prices: TierPrices; rent: RentMinimums; createAta: boolean};

/** one read per mounted #12: never stale, dropped when #12 closes, no automatic retry or refetch */
const ONCE = {staleTime: Infinity, gcTime: 0, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false} as const;

/** D11: an integer inside [floor, ceiling] — see the band's reasoning at ACCOUNT_RENT_FLOOR_LAMPORTS */
function plausible(value: number, floor: bigint, ceiling: bigint): boolean {
  return Number.isSafeInteger(value) && BigInt(value) >= floor && BigInt(value) <= ceiling;
}

async function readRentMinimums(): Promise<RentMinimums> {
  const connection = getConnection();
  const [account, tokenAccount] = await Promise.all([
    connection.getMinimumBalanceForRentExemption(0),
    connection.getMinimumBalanceForRentExemption(TOKEN_ACCOUNT_SIZE),
  ]);
  // every send needs the account minimum (D13); only a token send needs the token-account rent (R2)
  if (!plausible(account, ACCOUNT_RENT_FLOOR_LAMPORTS, SYSTEM_ACCOUNT_RENT_LAMPORTS)) {
    throw new Error('account rent minimum outside its band');
  }
  return {account, tokenAccount: plausible(tokenAccount, TOKEN_ACCOUNT_RENT_FLOOR_LAMPORTS, TOKEN_ACCOUNT_RENT_LAMPORTS) ? tokenAccount : null};
}

export function useSendFeeQuote(tokenMint: string, recipient: string | null): {quote: SendFeeQuote; retry: () => void} {
  const isToken = tokenMint !== 'native';
  const needsAccountRead = isToken && recipient !== null;
  const prices = useQuery({queryKey: ['sendFeePrices'], queryFn: () => estimatePriorityFees(getConnection()), ...ONCE});
  const rent = useQuery({queryKey: ['sendRentMinimums'], queryFn: readRentMinimums, ...ONCE});
  const account = useQuery({
    queryKey: ['sendCreateAta', tokenMint, recipient],
    queryFn: () => resolveCreateAta(getConnection(), new PublicKey(recipient ?? ''), new PublicKey(tokenMint)),
    enabled: needsAccountRead,
    ...ONCE,
  });
  // a read that failed and is not being retried right now; a retry in flight reads as loading (M3)
  const pricesFailed = prices.isError && !prices.isFetching;
  const rentFailed = rent.isError && !rent.isFetching;
  const accountFailed = needsAccountRead && account.isError && !account.isFetching;
  const refetchPrices = prices.refetch;
  const refetchRent = rent.refetch;
  const refetchAccount = account.refetch;
  const retry = useCallback(() => {
    // nothing failed and the screen still asks: it found a value unusable — read the prices and the rent again
    const all = !pricesFailed && !rentFailed && !accountFailed;
    if (pricesFailed || all) refetchPrices().catch(() => undefined);
    if (rentFailed || all) refetchRent().catch(() => undefined);
    if (accountFailed) refetchAccount().catch(() => undefined);
  }, [pricesFailed, rentFailed, accountFailed, refetchPrices, refetchRent, refetchAccount]);

  let quote: SendFeeQuote;
  if (pricesFailed || rentFailed || accountFailed) {
    quote = {status: 'error'};
  } else if (prices.data === undefined || rent.data === undefined || prices.isFetching || rent.isFetching) {
    quote = {status: 'loading'};
  } else if (isToken && rent.data.tokenAccount === null) {
    quote = {status: 'error'}; // R2: the token-account rent is unusable, and this send would need it
  } else if (!isToken) {
    quote = {status: 'ready', prices: prices.data, rent: rent.data, createAta: false};
  } else if (recipient === null) {
    quote = {status: 'needs-recipient', prices: prices.data, rent: rent.data};
  } else if (account.data === undefined || account.isFetching) {
    quote = {status: 'loading'};
  } else {
    quote = {status: 'ready', prices: prices.data, rent: rent.data, createAta: account.data};
  }
  return {quote, retry};
}
```

Run both hook tests → PASS.

- [ ] **Step 4: Write the failing #12 tests**

In BOTH `SendScreen.test.tsx` and `SendScreen.mainNeverRead.test.tsx`, next to the `useAccountPublicData` mock, add (default = ready and markup 0, so every existing test keeps its behaviour):

```tsx
// send-fee-truth: #12's one read — ready at the floors with the chain's rent minimums unless a test says otherwise
const READY_QUOTE = {status: 'ready', prices: {normal: 50_000, fast: 150_000, urgent: 500_000}, rent: {account: 650_240, tokenAccount: 1_488_440}, createAta: false};
const mockQuote: {current: unknown} = {current: READY_QUOTE};
const mockQuoteRetry = jest.fn();
const mockQuoteArgs = jest.fn((_mint: string, _recipient: string | null) => undefined);
jest.mock('../../../hooks/useSendFeeQuote', () => ({
  useSendFeeQuote: (mint: string, recipient: string | null) => {
    mockQuoteArgs(mint, recipient);
    return {quote: mockQuote.current, retry: mockQuoteRetry};
  },
}));
// the Noctura fee #12 shows and hands on (the hook's own test covers the store subscription)
const mockMarkup = {current: 0n};
jest.mock('../../../hooks/useTransferMarkupLamports', () => ({useTransferMarkupLamports: () => mockMarkup.current}));
```

In those two files' `transactionBuilder` mock, `getTransferMarkupLamports` is no longer read by #12; leave the mock as it is (it is harmless) — do not delete its comment in this task.

Append to `SendScreen.test.tsx`:

```tsx
describe('send-fee-truth — #12 shows what will be signed and refuses what the network would (owner 2026-11-28)', () => {
  const FOREIGN = 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk';
  const NOC = 'B61SyRxF2b8JwSLZHgEUF6rtn6NUikkrK1EMEgP6nhXW';
  const text = (r: ReturnType<typeof render>, id: string): string => {
    const children: unknown = r.getByTestId(id).props.children;
    return Array.isArray(children) ? children.join('') : String(children);
  };
  const disabled = (r: ReturnType<typeof render>): boolean => r.getByTestId('review-button').props.accessibilityState?.disabled === true;
  const fillSol = (r: ReturnType<typeof render>, amount: string) => {
    fireEvent.changeText(r.getByTestId('recipient-input'), FOREIGN);
    fireEvent.changeText(r.getByTestId('amount-input'), amount);
  };
  const withNoc = (sol: string) => ({...READY_1_SOL, solBalance: sol, tokenBalances: {[NOC]: '5000000000'}});
  beforeEach(() => {
    mockSendSelected.current = MAIN_SRC;
    mockSendList.current = null;
    mockSendPublic.current = READY_1_SOL;
    mockQuote.current = READY_QUOTE;
    mockMarkup.current = 0n;
    mockQuoteRetry.mockClear();
    mockQuoteArgs.mockClear();
  });

  it('SOL: each chip is the speed\'s name and its whole network fee — no ETA, no "+", no table', () => {
    const r = render(<SendScreen onReview={jest.fn()} />);
    expect(text(r, 'send-chip-fee-normal')).toBe('0.00000505 SOL');
    expect(text(r, 'send-chip-fee-fast')).toBe('0.00000515 SOL');
    expect(text(r, 'send-chip-fee-urgent')).toBe('0.0000055 SOL');
    expect(text(r, 'send-fee-network')).toBe('0.00000505 SOL');
    expect(r.getByText('Speed · network fee')).toBeTruthy();
    expect(r.queryByText(/~\d+ s|\+0\.000015 SOL|\+0\.00005 SOL|base fee|included/)).toBeNull();
  });

  it('a congested read (fast = 1 000 000) moves the Fast chip and, once selected, the row', () => {
    mockQuote.current = {...READY_QUOTE, prices: {normal: 50_000, fast: 1_000_000, urgent: 5_000_000}};
    const r = render(<SendScreen onReview={jest.fn()} />);
    expect(text(r, 'send-chip-fee-fast')).toBe('0.000006 SOL');
    fireEvent.press(r.getByTestId('send-chip-fast'));
    expect(text(r, 'send-fee-network')).toBe('0.000006 SOL');
  });

  it('the intent carries the selected speed\'s price, the markup shown and the rent read — the numbers #21 signs with', () => {
    mockMarkup.current = 20_000n;
    const onReview = jest.fn();
    const r = render(<SendScreen onReview={onReview} />);
    fillSol(r, '0.001');
    fireEvent.press(r.getByTestId('send-chip-urgent'));
    fireEvent.press(r.getByTestId('review-button'));
    expect(onReview).toHaveBeenCalledWith(expect.objectContaining({priorityLevel: 'urgent', priorityFeeMicroLamports: 500_000, markupLamports: '20000', tokenAccountRentLamports: '1488440', createAta: false}));
  });

  it('D10: a markup is its own row, part of MAX, and follows the hook (never frozen at first render)', () => {
    const r = render(<SendScreen onReview={jest.fn()} />);
    expect(r.queryByTestId('send-fee-markup')).toBeNull(); // 0: no zero-value line
    mockMarkup.current = 20_000n;
    r.rerender(<SendScreen onReview={jest.fn()} />);
    expect(text(r, 'send-fee-markup')).toBe('0.00002 SOL');
    expect(text(r, 'send-fee-network')).toBe('0.00000505 SOL');
    fireEvent.press(r.getByTestId('max-button'));
    expect(r.getByTestId('amount-input').props.value).toBe('0.99997495'); // 1 SOL − 5 050 − 20 000
  });

  it('D12: SOL MAX leaves exactly the real total, and FOLLOWS the speed — Instant, then Normal', () => {
    const r = render(<SendScreen onReview={jest.fn()} />);
    fireEvent.press(r.getByTestId('send-chip-urgent'));
    fireEvent.press(r.getByTestId('max-button'));
    expect(r.getByTestId('amount-input').props.value).toBe('0.9999945'); // − 5 500
    fireEvent.press(r.getByTestId('send-chip-normal'));
    expect(r.getByTestId('amount-input').props.value).toBe('0.99999495'); // − 5 050: nothing is left behind
    fireEvent.changeText(r.getByTestId('recipient-input'), FOREIGN);
    expect(disabled(r)).toBe(false);
  });

  it('D12 control: a hand-typed amount does not follow the speed, also after an earlier MAX', () => {
    const r = render(<SendScreen onReview={jest.fn()} />);
    fireEvent.press(r.getByTestId('max-button'));
    fireEvent.changeText(r.getByTestId('amount-input'), '0.5');
    fireEvent.press(r.getByTestId('send-chip-urgent'));
    expect(r.getByTestId('amount-input').props.value).toBe('0.5');
  });

  it('SOL: an amount that leaves less than the real fee is short (the old table allowed it)', () => {
    const r = render(<SendScreen onReview={jest.fn()} />);
    fillSol(r, '0.999995'); // leaves 5 000: the base fee alone, 50 short
    expect(disabled(r)).toBe(true);
    expect(r.getByText(/short by/)).toBeTruthy();
  });

  it('D13: a SOL amount that would leave 450 lamports is refused, with the explanation and the chain\'s minimum', () => {
    const r = render(<SendScreen onReview={jest.fn()} />);
    fillSol(r, '0.9999945'); // 1 SOL − 5 050 − 999 994 500 = 450
    expect(disabled(r)).toBe(true);
    expect(text(r, 'send-below-minimum')).toBe('This would leave 0.00000045 SOL on the account. An account must hold at least 0.00065024 SOL or nothing — send everything (MAX) or leave at least 0.00065024 SOL.');
  });

  it('D13 boundaries: leaving exactly the minimum is allowed; one lamport less is refused; leaving 0 is allowed', () => {
    const r = render(<SendScreen onReview={jest.fn()} />);
    fillSol(r, '0.99934471'); // leaves 650 240
    expect(disabled(r)).toBe(false);
    expect(r.queryByTestId('send-below-minimum')).toBeNull();
    fireEvent.changeText(r.getByTestId('amount-input'), '0.999344711'); // leaves 650 239
    expect(disabled(r)).toBe(true);
    fireEvent.changeText(r.getByTestId('amount-input'), '0.99999495'); // leaves 0
    expect(disabled(r)).toBe(false);
  });

  it('D13: an account already under the minimum may keep spending (the network allows it)', () => {
    mockSendPublic.current = {...READY_1_SOL, solBalance: '500000'};
    const r = render(<SendScreen onReview={jest.fn()} />);
    fillSol(r, '0.0001'); // leaves 394 950 — below 650 240, but so was the balance
    expect(r.queryByTestId('send-below-minimum')).toBeNull();
    expect(disabled(r)).toBe(false);
  });

  it('M7: a token send without SOL for the fee is refused on #12 with the shortfall', () => {
    mockSendPublic.current = withNoc('5000');
    const r = render(<SendScreen onReview={jest.fn()} initialMint={NOC} />);
    fillSol(r, '1');
    expect(text(r, 'send-fee-short')).toBe('Not enough SOL for the fees — short by 0.000002 SOL'); // 7 000 − 5 000
    expect(disabled(r)).toBe(true);
  });

  it('D13: a token send whose fees would leave the SOL balance under the minimum is refused', () => {
    mockSendPublic.current = withNoc('1000000');
    mockQuote.current = {...READY_QUOTE, createAta: true}; // total 8 250 + 1 488 440 → leaves... short
    const r = render(<SendScreen onReview={jest.fn()} initialMint={NOC} />);
    fillSol(r, '1');
    expect(text(r, 'send-fee-short')).toBe('Not enough SOL for the fees — short by 0.00049669 SOL'); // 1 496 690 − 1 000 000
    mockSendPublic.current = withNoc('1600000'); // leaves 103 310
    r.rerender(<SendScreen onReview={jest.fn()} initialMint={NOC} />);
    expect(text(r, 'send-below-minimum')).toBe('After the fees this account would hold 0.00010331 SOL. An account must hold at least 0.00065024 SOL or nothing — add SOL before sending.');
    expect(disabled(r)).toBe(true);
  });

  it('while reading: "Estimating…", chips "—", MAX does nothing, the CTA is disabled', () => {
    mockQuote.current = {status: 'loading'};
    const r = render(<SendScreen onReview={jest.fn()} />);
    expect(text(r, 'send-fee-network')).toBe('Estimating…');
    expect(text(r, 'send-chip-fee-normal')).toBe('—');
    fireEvent.press(r.getByTestId('max-button'));
    expect(r.getByTestId('amount-input').props.value).toBe('');
    fillSol(r, '0.001');
    expect(disabled(r)).toBe(true);
  });

  it('the read failed: "—", "Fee unavailable · tap to retry" retries, the CTA is disabled', () => {
    mockQuote.current = {status: 'error'};
    const r = render(<SendScreen onReview={jest.fn()} />);
    expect(text(r, 'send-fee-network')).toBe('—');
    fireEvent.press(r.getByTestId('send-fee-retry'));
    expect(mockQuoteRetry).toHaveBeenCalledTimes(1);
    fillSol(r, '0.001');
    expect(disabled(r)).toBe(true);
  });

  it('Review Focus 1: a token and no recipient → "—" and the hint, never a figure', () => {
    mockQuote.current = {status: 'needs-recipient', prices: READY_QUOTE.prices, rent: READY_QUOTE.rent};
    mockSendPublic.current = withNoc('1000000000');
    const r = render(<SendScreen onReview={jest.fn()} initialMint={NOC} />);
    expect(text(r, 'send-fee-network')).toBe('—');
    expect(text(r, 'send-chip-fee-normal')).toBe('—');
    expect(text(r, 'send-fee-note')).toBe('Enter the recipient to see the fee');
    expect(r.queryByTestId('send-fee-retry')).toBeNull();
  });

  it('M6: under a recipient error the hint is not shown (the error already says what is wrong)', () => {
    mockQuote.current = {status: 'needs-recipient', prices: READY_QUOTE.prices, rent: READY_QUOTE.rent};
    mockSendPublic.current = withNoc('1000000000');
    const r = render(<SendScreen onReview={jest.fn()} initialMint={NOC} />);
    fireEvent.changeText(r.getByTestId('recipient-input'), 'not-an-address');
    fireEvent(r.getByTestId('recipient-input'), 'blur');
    expect(r.queryByTestId('send-fee-note')).toBeNull();
    expect(text(r, 'send-fee-network')).toBe('—');
  });

  it('Review Focus 2: the recipient account must be created → the 65 000-unit fee and the rent the chain reported; the intent says createAta', () => {
    mockQuote.current = {...READY_QUOTE, createAta: true};
    mockSendPublic.current = withNoc('1000000000');
    const onReview = jest.fn();
    const r = render(<SendScreen onReview={onReview} initialMint={NOC} />);
    expect(text(r, 'send-fee-network')).toBe('0.00000825 SOL');
    expect(text(r, 'send-fee-rent')).toBe('0.00148844 SOL');
    fillSol(r, '1');
    fireEvent.press(r.getByTestId('review-button'));
    expect(onReview).toHaveBeenCalledWith(expect.objectContaining({createAta: true, priorityFeeMicroLamports: 50_000, tokenAccountRentLamports: '1488440'}));
    expect(mockQuoteArgs).toHaveBeenLastCalledWith(NOC, FOREIGN);
  });

  it('R2: a SOL send goes through with the token-account rent unread (null) and carries "0" for it', () => {
    mockQuote.current = {...READY_QUOTE, rent: {account: 650_240, tokenAccount: null}};
    const onReview = jest.fn();
    const r = render(<SendScreen onReview={onReview} />);
    expect(text(r, 'send-fee-network')).toBe('0.00000505 SOL');
    fillSol(r, '0.001');
    fireEvent.press(r.getByTestId('review-button'));
    expect(onReview).toHaveBeenCalledWith(expect.objectContaining({tokenMint: 'native', tokenAccountRentLamports: '0'}));
  });

  it('an existing token account: 0.000007 SOL (the 2026-11-28 on-chain figure) and no rent row', () => {
    mockSendPublic.current = withNoc('1000000000');
    const r = render(<SendScreen onReview={jest.fn()} initialMint={NOC} />);
    expect(text(r, 'send-fee-network')).toBe('0.000007 SOL');
    expect(r.queryByTestId('send-fee-rent')).toBeNull();
  });

  it('a price the estimator could not have produced is not shown, cannot be sent, and the retry re-reads', () => {
    mockQuote.current = {...READY_QUOTE, prices: {normal: 0, fast: 150_000, urgent: 500_000}};
    const r = render(<SendScreen onReview={jest.fn()} />);
    expect(text(r, 'send-fee-network')).toBe('—');
    fireEvent.press(r.getByTestId('send-fee-retry'));
    expect(mockQuoteRetry).toHaveBeenCalledTimes(1);
    fillSol(r, '0.001');
    expect(disabled(r)).toBe(true);
  });
});
```

Run: `npx jest src/screens/transparent/__tests__/SendScreen.test.tsx --forceExit` → the new describe FAILS; every older test still passes.

- [ ] **Step 5: Implement #12**

In `src/screens/transparent/SendScreen.tsx`:

(a) Delete the whole "Fee constants" comment block, `BASE_FEE_LAMPORTS`, `PRIORITY_FEE_LAMPORTS`, `getTotalNetworkFee` (lines 45-81), the local `type PriorityLevel`, and the `getTransferMarkupLamports` import. Add:

```ts
import {useSendFeeQuote} from '../../hooks/useSendFeeQuote';
import {useTransferMarkupLamports} from '../../hooks/useTransferMarkupLamports';
import {sendFeeFor, type SendFee} from '../../modules/solana/sendFee';
import {FEE_ESTIMATING, FEE_NEEDS_RECIPIENT, FEE_RETRY, FEE_ROW_MARKUP, FEE_ROW_RENT, TIER_LABEL, belowMinimumLine, feeShortLine, solAmount} from '../../copy/sendFee';
import type {PriorityLevel} from '../../../core/solana/priorityFee';
```

In place of the deleted block:

```ts
// send-fee-truth (owner 2026-11-28): no fee table here. Each speed's price and the chain's rent minimums are
// read once when #12 opens (useSendFeeQuote); the fee is sendFeeFor(…) — the arithmetic of the transaction
// that is signed — and the chosen price, the Noctura fee shown and the rent read travel in the intent.
// A figure that is not known yet is "—", never a number.
const SPEEDS: readonly PriorityLevel[] = ['normal', 'fast', 'urgent'];
```

(b) Add state next to `amount`: `const [amountIsMax, setAmountIsMax] = useState(false);`

(c) Directly AFTER the `recipientAddress` memo (the hook takes it), add:

```ts
  const {quote, retry: retryQuote} = useSendFeeQuote(selectedMint, recipientAddress);
  const markupLamports = useTransferMarkupLamports();
  const quotePrices = quote.status === 'ready' ? quote.prices : null;
  const quoteCreateAta = quote.status === 'ready' ? quote.createAta : false;
  // R2: null only on a SOL send whose token-rent read was unusable — it is never used there, and travels as '0'
  const tokenAccountRent = quote.status === 'ready' ? String(quote.rent.tokenAccount ?? 0) : '0';
  const minimumBalance = quote.status === 'ready' ? BigInt(quote.rent.account) : null;
  // every speed's fee for THIS token and recipient; null while an input is unknown or a value is unusable
  const tierFees = useMemo<Record<PriorityLevel, SendFee> | null>(() => {
    if (quotePrices === null) return null;
    const one = (level: PriorityLevel): SendFee =>
      sendFeeFor({
        tokenMint: selectedMint,
        createAta: quoteCreateAta,
        priorityLevel: level,
        priorityFeeMicroLamports: quotePrices[level],
        markupLamports: markupLamports.toString(),
        tokenAccountRentLamports: tokenAccountRent,
      });
    try {
      return {normal: one('normal'), fast: one('fast'), urgent: one('urgent')};
    } catch {
      return null; // SendFeeError: shown as unavailable below
    }
  }, [quotePrices, tokenAccountRent, quoteCreateAta, selectedMint, markupLamports]);
  const selectedFee = tierFees !== null ? tierFees[priorityLevel] : null;
  // the price that goes into the intent — null exactly when selectedFee is
  const reviewPrice = quotePrices !== null ? quotePrices[priorityLevel] : null;
```

(d) Replace the `insufficientBalance` and `shortBy` memos with (plain derived values; they are cheap). R6: the code relies on TypeScript narrowing `parsedAmount` through the const alias `known` (three uses); if `tsc` objects, inline `publicReady && parsedAmount !== null` at that use — never a non-null assertion:

```ts
  // ── What this Send leaves in SOL (send-fee-truth D13) ───────────────────────────────────────────
  const parsedAmount = useMemo<bigint | null>(() => {
    if (!amount.trim()) return null;
    try {
      const parsed = parseTokenAmount(amount, selectedToken.decimals);
      return parsed > 0n ? parsed : null;
    } catch {
      return null;
    }
  }, [amount, selectedToken.decimals]);
  const solBalanceLamports = useMemo<bigint>(() => {
    try {
      return BigInt(solBalance);
    } catch {
      return 0n;
    }
  }, [solBalance]);
  const isSolSend = selectedMint === SOL_MINT;
  // review 2A I1: computed only from a balance that was actually read, and only from the fee that will be signed
  const known = publicReady && parsedAmount !== null;
  const solLeft = known && selectedFee !== null ? solBalanceLamports - (isSolSend ? parsedAmount : 0n) - selectedFee.totalLamports : null;
  const tokenShortBy = known && !isSolSend && parsedAmount > selectedBalance ? parsedAmount - selectedBalance : 0n;
  // SOL: short of amount + the exact total; with the fee still unknown, short of the amount alone
  const solShortBy = !known || !isSolSend ? 0n : solLeft !== null ? (solLeft < 0n ? -solLeft : 0n) : parsedAmount > selectedBalance ? parsedAmount - selectedBalance : 0n;
  const shortBy = isSolSend ? solShortBy : tokenShortBy;
  const insufficientBalance = shortBy > 0n;
  // a token send that the token balance covers and the SOL balance does not (M7)
  const feeShortBy = !isSolSend && tokenShortBy === 0n && solLeft !== null && solLeft < 0n ? -solLeft : 0n;
  // the network refuses a send that takes a rent-exempt account to 1…(minimum − 1) lamports; an account
  // already under the minimum may keep spending down
  const belowMinimum =
    solLeft !== null && minimumBalance !== null && solLeft > 0n && solLeft < minimumBalance && solBalanceLamports >= minimumBalance;
```

(e) MAX (D12) — replace `handleMaxAmount` and add the follower:

```ts
  // the SOL amount MAX means right now: everything but the exact total; null while it cannot be known
  const maxSolAmount = isSolSend && publicReady && selectedFee !== null ? selectedBalance - selectedFee.totalLamports : null;

  const handleMaxAmount = useCallback(() => {
    // review 2A I1: an unknown balance (loading, failed) never fills the amount with a made-up 0
    if (!publicReady) return;
    if (selectedMint === SOL_MINT) {
      // send-fee-truth: MAX is computed only from the fee that will be signed — unknown fee, no MAX
      if (maxSolAmount === null) return;
      setLinkAck(false);
      setAmountIsMax(true);
      setAmount(formatTokenAmount(maxSolAmount > 0n ? maxSolAmount : 0n, SOL_DECIMALS));
    } else {
      setLinkAck(false);
      setAmountIsMax(false);
      setAmount(formatTokenAmount(selectedBalance, selectedToken.decimals));
    }
  }, [publicReady, selectedMint, selectedBalance, selectedToken.decimals, maxSolAmount]);

  // D12 (owner 2026-11-28): after MAX the amount follows the exact total — a speed change, a markup change
  // or a new balance recomputes it, so MAX never leaves a remainder the network refuses. A manual edit,
  // a token change or a Pay-URI amount ends it.
  useEffect(() => {
    if (!amountIsMax || maxSolAmount === null) return;
    const next = formatTokenAmount(maxSolAmount > 0n ? maxSolAmount : 0n, SOL_DECIMALS);
    if (next !== amount) {
      setAmount(next);
      setLinkAck(false); // review r1 m5: a changed amount needs its own second tap
    }
  }, [amountIsMax, maxSolAmount, amount]);
```

and clear the flag where the amount is set by anything else: in `handleAmountChange` add `setAmountIsMax(false);`; in `handleRecipientBlur` next to `if (result.amount) setAmount(result.amount);` make it `if (result.amount) { setAmountIsMax(false); setAmount(result.amount); }`; in the `TokenPickerSheet` `onSelect` (line ~788, where the amount is cleared) add `setAmountIsMax(false);`.

(f) `canReview` — first lines and dependency list:

```ts
  const canReview = useMemo(() => {
    if (source === null || !publicReady || selectedFee === null) return false;
    if (!recipient.trim() || parsedAmount === null) return false;
    if (insufficientBalance || feeShortBy > 0n || belowMinimum) return false;
    const validation = validateRecipientInput(recipient);
    if (validation.type === 'invalid' || validation.type === 'non_solana' || validation.type === 'shielded') {
      return false;
    }
    return true;
  }, [source, publicReady, selectedFee, recipient, parsedAmount, insufficientBalance, feeShortBy, belowMinimum]);
```

(`selectedFee !== null` already implies the quote is ready; `parsedAmount === null` covers the old empty / non-positive / over-precision cases.)

(g) `handleReview` — final code of the changed parts (M2):

```ts
    if (!canReview || source === null || reviewPrice === null) return;
```
```ts
      priorityLevel,
      // send-fee-truth: read when #12 opened and shown above — #19 simulates with them, #21 signs with them
      priorityFeeMicroLamports: reviewPrice,
      markupLamports: markupLamports.toString(),
      tokenAccountRentLamports: tokenAccountRent,
      createAta: selectedMint !== SOL_MINT && quoteCreateAta,
```

Dependency array: replace nothing, ADD `reviewPrice, tokenAccountRent, markupLamports, quoteCreateAta` (all primitives — `quote` itself is never listed).

(h) Delete `networkFeeDisplay`. MAX button: `disabled={!publicReady || (isSolSend && maxSolAmount === null)}` — the same expression in `accessibilityState` and for the `opacity-40` class.

(i) Under the existing "Insufficient balance — short by" block (inside the Amount section), add:

```tsx
            {feeShortBy > 0n ? (
              <View className="flex-row items-center gap-2 mt-2">
                <AlertTriangle size={12} color="#FF5C6A" strokeWidth={2} />
                <Text variant="caption" className="text-danger flex-1" testID="send-fee-short">
                  {feeShortLine(feeShortBy)}
                </Text>
              </View>
            ) : null}
            {belowMinimum && solLeft !== null && minimumBalance !== null ? (
              <View className="flex-row items-start gap-2 mt-2">
                <AlertTriangle size={12} color="#FF5C6A" strokeWidth={2} />
                <Text variant="caption" className="text-danger flex-1" testID="send-below-minimum">
                  {belowMinimumLine(solLeft, minimumBalance, isSolSend)}
                </Text>
              </View>
            ) : null}
```

(j) Chips — the overline becomes `Speed · network fee`; replace the three `PriorityChip` usages:

```tsx
            <View className="flex-row gap-2">
              {SPEEDS.map(level => (
                <PriorityChip
                  key={level}
                  level={level}
                  label={TIER_LABEL[level]}
                  fee={tierFees !== null ? solAmount(tierFees[level].networkLamports) : VALUE_UNKNOWN}
                  active={priorityLevel === level}
                  onPress={() => setPriorityLevel(level)}
                />
              ))}
            </View>
```

`PriorityChip`: remove the `eta` and `delta` props and the ETA `Text` (owner: ETAs removed); add `fee: string`; `testID={`send-chip-${level}`}` on the `Pressable`, `testID={`send-chip-fee-${level}`}` on the fee `Text`, `accessibilityLabel={`${label}, network fee ${fee}`}`.

(k) Fee card — replace the whole "Fee row" `View`:

```tsx
          {/* Fee card — send-fee-truth: only figures that will be signed or charged; otherwise a state, never a number */}
          <View className="rounded-md bg-bg-surface-1 border border-bg-surface-3 p-4 gap-2 mb-4">
            <View className="flex-row items-center justify-between">
              <Text variant="body-sm" className="text-fg-secondary">
                Network fee
              </Text>
              <Text variant="body-sm" numeral className="text-fg-primary" testID="send-fee-network">
                {selectedFee !== null ? solAmount(selectedFee.networkLamports) : quote.status === 'loading' ? FEE_ESTIMATING : VALUE_UNKNOWN}
              </Text>
            </View>
            {selectedFee !== null && selectedFee.rentLamports > 0n ? (
              <View className="flex-row items-center justify-between">
                <Text variant="body-sm" className="text-fg-secondary">
                  {FEE_ROW_RENT}
                </Text>
                <Text variant="body-sm" numeral className="text-fg-primary" testID="send-fee-rent">
                  {solAmount(selectedFee.rentLamports)}
                </Text>
              </View>
            ) : null}
            {selectedFee !== null && selectedFee.markupLamports > 0n ? (
              <View className="flex-row items-center justify-between">
                <Text variant="body-sm" className="text-fg-secondary">
                  {FEE_ROW_MARKUP}
                </Text>
                <Text variant="body-sm" numeral className="text-fg-primary" testID="send-fee-markup">
                  {solAmount(selectedFee.markupLamports)}
                </Text>
              </View>
            ) : null}
            {quote.status === 'needs-recipient' && !recipientError ? (
              <Text variant="caption" className="text-fg-tertiary" testID="send-fee-note">
                {FEE_NEEDS_RECIPIENT}
              </Text>
            ) : quote.status === 'error' || (quote.status === 'ready' && selectedFee === null) ? (
              <Pressable onPress={retryQuote} accessibilityRole="button" testID="send-fee-retry" hitSlop={8}>
                <Text variant="caption" className="text-fg-secondary">
                  {FEE_RETRY}
                </Text>
              </Pressable>
            ) : null}
          </View>
```

(l) Update the component's doc comment: add "fee-estimating / fee-unavailable / fee-needs-recipient / fee-short / below-minimum" to the implemented states.

- [ ] **Step 6: Run — all pass**

Run: `npx jest src/screens/transparent/__tests__/SendScreen src/hooks/__tests__/useSendFeeQuote.test.tsx src/hooks/__tests__/useTransferMarkupLamports.test.tsx src/screens/transparent/__tests__/sendChainSource.test.ts --forceExit`
Expected: PASS, with NO existing assertion edited. (Verified 2026-11-28: no existing #12 test asserts a fee figure, an ETA or a chip string; their fixtures — 1 SOL, and 3 000 000 lamports with 0.001 SOL / 0.001 TEST — leave more than the minimum. A pre-existing test that goes red is a finding: report it.)

- [ ] **Step 7: Mutation checks**

| Mutation | Test that must fail |
|---|---|
| intent: `priorityFeeMicroLamports: quotePrices.normal` | "the intent carries the selected speed's price…" |
| intent: `markupLamports: '0'` | same test |
| `tierFees` deps without `markupLamports` | "D10: a markup … follows the hook" |
| remove the MAX follower effect | "D12 … FOLLOWS the speed" |
| `handleAmountChange` without `setAmountIsMax(false)` | "D12 control" |
| MAX: subtract `5_000n` | "D12 …", "D10 …" |
| `belowMinimum`: `solLeft <= minimumBalance` | "D13 boundaries" (exactly the minimum) |
| `belowMinimum`: `solLeft >= 0n` | "D13 boundaries" (leaving 0) |
| `belowMinimum` without `solBalanceLamports >= minimumBalance` | "D13: an account already under the minimum…" |
| `canReview` without `belowMinimum` / without `feeShortBy` | D13 / M7 tests |
| `minimumBalance = 890_880n` (the constant) | "D13 boundaries" (0.99934471 allowed), the message tests |
| network row shows `solAmount(5_000n)` when unknown | Review Focus 1 |
| hint without `!recipientError` | M6 test |
| hook: `queryKey: ['sendFeePrices', tokenMint]` | "read ONCE" |
| hook: an errored account read treated as `createAta: true` | "a failed account read" |
| hook: `plausible` without the ceiling | "D11 … above the documented upper bound" |
| hook: `plausible` without the floor | "D11 … below the floor" |
| hook: throw when the TOKEN rent is implausible (r2's behaviour) | "R2: an unusable TOKEN-account rent does not stop a SOL send" |
| hook: `pricesFailed = prices.isError` | "a failed price read … says loading while it runs" |
| `useTransferMarkupLamports` without the two selectors | its test |

- [ ] **Step 8: Gates, then commit**

```bash
git add src/types/transfer.ts src/hooks/useSendFeeQuote.ts src/hooks/useTransferMarkupLamports.ts src/hooks/__tests__/useSendFeeQuote.test.tsx src/hooks/__tests__/useTransferMarkupLamports.test.tsx src/screens/transparent/SendScreen.tsx src/screens/transparent/__tests__ src/modules/solana/__tests__/transferRisk.test.ts
git commit -m "fix(send): #12 reads the fee inputs once and shows what will be signed

The static tier table and the chip ETAs are gone. Chips, the fee card, MAX and the balance checks
use sendFeeFor with the read price, the live Noctura fee and the chain's rent minimums; all three
travel in the intent. MAX follows the speed; a send that would leave less than the rent-exempt
minimum, or a token send without SOL for the fees, is refused with the reason.

Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
```

---

### Task 3: #19, #20 and the Unlock modal use the carried values

**Files:**
- Modify: `src/screens/transparent/TxSimulateScreen.tsx`, `src/screens/transparent/TxConfirmScreen.tsx`
- Test: `src/screens/transparent/__tests__/TxSimulateScreen.test.tsx`, `TxConfirmScreen.test.tsx`

**Interfaces:**
- Consumes: the three carried intent fields, `sendFeeFor`, `sendComputeUnitLimit`, `solAmount`, `TIER_LABEL`, `FEE_ROW_MARKUP`, `FEE_ROW_RENT`, `FEE_NOTE_ACCOUNT_NEW`, `FEE_NOTE_ACCOUNT_EXISTS`, `SEND_FEE_INVALID`, `VALUE_UNKNOWN` (`src/copy/accounts.ts`). Neither screen reads the live markup.
- Produces: #19 hands on `{...intent, createAta: <its own answer>}`, the carried fields untouched. `UnlockSend.networkFee` = `solAmount(fee.networkLamports)`. testIDs: `tx-simulate-fee`, `tx-simulate-priority`, `tx-simulate-rent`, `tx-simulate-markup`, `tx-simulate-after`, `tx-simulate-fee-note`; `tx-confirm-fee`, `tx-confirm-priority`, `tx-confirm-rent`, `tx-confirm-markup`.

- [ ] **Step 1: #19 tests**

(a) **The one existing assertion that changes (review I3).** In `TxSimulateScreen.test.tsx`: DELETE the `jest.mock('../../../modules/solana/priorityFee', …)` block (the screen no longer loads the estimator) and replace the `transactionBuilder` mock with:

```tsx
const mockResolveCreateAta = jest.fn().mockResolvedValue(false); // default at declaration: older token-path tests must not see undefined
const mockBuildSol = jest.fn().mockResolvedValue({});
const mockBuildSpl = jest.fn().mockResolvedValue({});
jest.mock('../../../modules/solana/transactionBuilder', () => ({
  buildTransferTx: (p: unknown) => mockBuildSol(p),
  buildSPLTransferTx: (p: unknown) => mockBuildSpl(p),
  resolveCreateAta: (...a: unknown[]) => mockResolveCreateAta(...a),
  resolveSourceTokenAccount: jest.fn().mockResolvedValue(null),
}));
```

Then, in the existing test `'M1d (spec §3.3, §4.2, plan A8): the SOURCE is the sender, its balance gives "After"…'` (lines 182-196), make exactly these edits and no others:

| Line | Old | New | Why |
|---|---|---|---|
| 183-184 | `const {buildTransferTx} = require('…/transactionBuilder') as {buildTransferTx: jest.Mock}; buildTransferTx.mockClear();` | `mockBuildSol.mockClear();` | the mock's `buildTransferTx` is now a plain function forwarding to `mockBuildSol`; `.mockClear` on it would be a TypeError |
| 192-193 | `buildTransferTx` (twice) | `mockBuildSol` | same |
| 194 | `// 3,000,000 − 1,000,000 sent − 5,000 base fee − 0 priority = 1,995,000 lamports` | `// 3,000,000 − 1,000,000 sent − 5,050 network fee (5,000 + 50,000 µL × 1,000 CU) = 1,994,950 lamports` | the test's own fixture price (50 000) was always what the simulation used; the displayed "After" ignored it |
| 195 | `'0.001995 SOL'` | `'0.00199495 SOL'` | the old figure was the bug: "After" computed from the static table (priority 0) |

State this assertion change in the commit body. Verified 2026-11-28 by running the suite: all 9 tests in the file pass today, and this is the only one that asserts a fee-derived figure or touches `buildTransferTx` as a mock. No other existing #19 or #20 assertion changes (#20's `'shows detail rows for network, fee, priority, from, to'` checks labels only — "Fee" and "Priority" are kept).

(b) Append:

```tsx
describe('send-fee-truth — #19 simulates and shows the carried values (owner 2026-11-28)', () => {
  const NOC = 'B61SyRxF2b8JwSLZHgEUF6rtn6NUikkrK1EMEgP6nhXW';
  const TO = 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk';
  const FROM = 'So11111111111111111111111111111111111111112';
  const token = {...intent, recipient: TO, tokenMint: NOC, tokenSymbol: 'NOC', amount: '1', from: {...intent.from, address: FROM}, sourceBalances: {solBalance: '10000000', tokenBalances: {[NOC]: '5000000000'}}};
  const show = (i: typeof intent, onContinue = jest.fn()) => render(withSafeArea(<TxSimulateScreen intent={i} onContinue={onContinue} onCancel={jest.fn()} />));
  const ready = (r: ReturnType<typeof render>) => waitFor(() => expect(r.getByTestId('tx-simulate-continue').props.accessibilityLabel).toBe('Continue to confirm'));
  const value = (r: ReturnType<typeof render>, id: string): unknown => r.getByTestId(id).props.children;

  beforeEach(() => {
    mockResolveCreateAta.mockReset().mockResolvedValue(false);
    mockBuildSol.mockClear();
    mockBuildSpl.mockClear();
  });

  it('the on-chain case: Normal token send at 50 000 → built with price 50 000 / limit 40 000, shown as 0.000007 SOL', async () => {
    const r = show(token);
    await ready(r);
    expect(mockBuildSpl).toHaveBeenCalledWith(expect.objectContaining({priorityFee: 50_000, computeUnitLimit: 40_000, createAta: false}));
    expect(value(r, 'tx-simulate-fee')).toBe('− 0.000007 SOL');
    expect(value(r, 'tx-simulate-priority')).toBe('Normal');
    expect(value(r, 'tx-simulate-after')).toBe('0.009993 SOL'); // 10 000 000 − 7 000
    expect(r.queryByTestId('tx-simulate-rent')).toBeNull();
    expect(r.queryByTestId('tx-simulate-markup')).toBeNull();
    expect(r.queryByTestId('tx-simulate-fee-note')).toBeNull();
  });

  it('a carried price above the floor is the one simulated and shown (fast, 1 000 000 → 0.000045 SOL)', async () => {
    const r = show({...token, priorityLevel: 'fast' as const, priorityFeeMicroLamports: 1_000_000});
    await ready(r);
    expect(mockBuildSpl).toHaveBeenCalledWith(expect.objectContaining({priorityFee: 1_000_000}));
    expect(value(r, 'tx-simulate-fee')).toBe('− 0.000045 SOL');
    expect(value(r, 'tx-simulate-priority')).toBe('Fast');
  });

  it('SOL: limit 1 000 → 0.00000505 SOL; After = balance − amount − fee', async () => {
    const r = show({...intent, recipient: TO, from: {...intent.from, address: FROM}});
    await ready(r);
    expect(mockBuildSol).toHaveBeenCalledWith(expect.objectContaining({priorityFee: 50_000, computeUnitLimit: 1_000}));
    expect(value(r, 'tx-simulate-fee')).toBe('− 0.00000505 SOL');
    expect(value(r, 'tx-simulate-after')).toBe('0.99899495 SOL'); // 1 SOL − 0.001 − 5 050
  });

  it('Review Focus 2 + M5: #19 finds the account must be created (#12 said no) → the 65 000 fee, the CARRIED rent, After less both, a note that the fee changed; the carried values are untouched and #20 gets createAta true', async () => {
    mockResolveCreateAta.mockResolvedValue(true);
    const onContinue = jest.fn();
    const r = show(token, onContinue);
    await ready(r);
    expect(mockBuildSpl).toHaveBeenCalledWith(expect.objectContaining({priorityFee: 50_000, computeUnitLimit: 65_000, createAta: true}));
    expect(value(r, 'tx-simulate-fee')).toBe('− 0.00000825 SOL');
    expect(value(r, 'tx-simulate-rent')).toBe('− 0.00148844 SOL');
    expect(value(r, 'tx-simulate-after')).toBe('0.00850331 SOL'); // 10 000 000 − 8 250 − 1 488 440
    expect(value(r, 'tx-simulate-fee-note')).toBe("The recipient's token account has to be created — the fee is higher than on the previous screen.");
    fireEvent.press(r.getByTestId('tx-simulate-continue'));
    await waitFor(() => expect(onContinue).toHaveBeenCalledWith({...token, createAta: true}));
  });

  it('M5 the other way: #12 said create, #19 finds the account → the lower fee, no rent row, the note', async () => {
    const r = show({...token, createAta: true});
    await ready(r);
    expect(value(r, 'tx-simulate-fee')).toBe('− 0.000007 SOL');
    expect(r.queryByTestId('tx-simulate-rent')).toBeNull();
    expect(value(r, 'tx-simulate-fee-note')).toBe("The recipient's token account already exists — the fee is lower than on the previous screen.");
  });

  it('the account read fails on #19 → #12\'s answer is kept (never a blind true), no note', async () => {
    mockResolveCreateAta.mockRejectedValue(new Error('rpc'));
    const r = show(token);
    await ready(r);
    expect(mockBuildSpl).toHaveBeenCalledWith(expect.objectContaining({createAta: false, computeUnitLimit: 40_000}));
    expect(r.queryByTestId('tx-simulate-fee-note')).toBeNull();
  });

  it('the CARRIED markup is its own row and leaves After — #19 does not read the live one', async () => {
    const r = show({...token, markupLamports: '20000'});
    await ready(r);
    expect(value(r, 'tx-simulate-fee')).toBe('− 0.000007 SOL');
    expect(value(r, 'tx-simulate-markup')).toBe('− 0.00002 SOL');
    expect(value(r, 'tx-simulate-after')).toBe('0.009973 SOL');
  });

  it('a balance that does not cover it: After is "—", never "0 SOL"', async () => {
    const r = show({...token, sourceBalances: {solBalance: '1000', tokenBalances: {}}});
    await ready(r);
    expect(value(r, 'tx-simulate-after')).toBe('—');
  });

  it.each([
    ['price 0', {priorityFeeMicroLamports: 0}],
    ['markup not a number', {markupLamports: 'x'}],
    ['rent above its bound', {tokenAccountRentLamports: '9999999'}],
  ])('Review Focus: an unusable carried value (%s) → nothing is built, the screen fails with E_SEND_FEE', async (_name, over) => {
    const r = show({...token, ...over});
    await waitFor(() => expect(r.getByText(/E_SEND_FEE\)/)).toBeTruthy());
    expect(mockBuildSpl).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: #20 tests**

`TxConfirmScreen.test.tsx` needs no new module mock (#20 does not read the live markup). Append:

```tsx
describe('send-fee-truth — #20 and the Unlock modal show the carried fee (owner 2026-11-28)', () => {
  const NOC = 'B61SyRxF2b8JwSLZHgEUF6rtn6NUikkrK1EMEgP6nhXW';
  const token = {...intent, tokenMint: NOC, tokenSymbol: 'NOC', amount: '1', sourceBalances: {solBalance: '10000000', tokenBalances: {[NOC]: '900000000000'}}};
  const show = (i: typeof intent) => render(withSafeArea(<TxConfirmScreen intent={i} onBroadcast={jest.fn()} onCancel={jest.fn()} />));
  const navigate = () => (jest.requireMock('@react-navigation/native') as {useNavigation: () => {navigate: jest.Mock}}).useNavigation().navigate;
  const value = (r: ReturnType<typeof render>, id: string): unknown => r.getByTestId(id).props.children;
  beforeEach(() => navigate().mockClear());

  it('the on-chain case: Fee 0.000007 SOL, Priority "Normal", no other fee rows', () => {
    const r = show(token);
    expect(value(r, 'tx-confirm-fee')).toBe('0.000007 SOL');
    expect(value(r, 'tx-confirm-priority')).toBe('Normal');
    expect(r.queryByTestId('tx-confirm-rent')).toBeNull();
    expect(r.queryByTestId('tx-confirm-markup')).toBeNull();
  });

  it('createAta from #19 → the 65 000 fee and the carried rent; a carried markup → its row', () => {
    const r = show({...token, createAta: true, markupLamports: '20000'});
    expect(value(r, 'tx-confirm-fee')).toBe('0.00000825 SOL');
    expect(value(r, 'tx-confirm-rent')).toBe('0.00148844 SOL');
    expect(value(r, 'tx-confirm-markup')).toBe('0.00002 SOL');
  });

  it('the Unlock modal gets the same network fee (Instant at a congested 5 000 000 → 0.000205 SOL)', async () => {
    const r = show({...token, priorityLevel: 'urgent' as const, priorityFeeMicroLamports: 5_000_000});
    expect(value(r, 'tx-confirm-priority')).toBe('Instant');
    fireEvent.press(r.getByTestId('tx-confirm-send'));
    await waitFor(() => expect(navigate()).toHaveBeenCalledWith('UnlockSend', expect.objectContaining({networkFee: '0.000205 SOL'})));
  });

  it('an unusable carried price → the fee reads "—", Send is disabled, the reason is shown', () => {
    const r = show({...token, priorityFeeMicroLamports: 99_000_000});
    expect(value(r, 'tx-confirm-fee')).toBe('—');
    expect(r.getByText(/E_SEND_FEE\)/)).toBeTruthy();
    expect(r.getByTestId('tx-confirm-send').props.accessibilityState?.disabled).toBe(true);
  });
});
```

(`tx-confirm-send` exists — `TxConfirmScreen.test.tsx:121`; `DetailRow` puts `testID` on the value `Text` — `TxConfirmScreen.tsx:240`; the `useNavigation` mock returns one shared object, so `navigate()` reads the mock the screen called. Add `waitFor` to the file's `@testing-library/react-native` import.)

Run both suites → the new describes FAIL; the edited M1d test FAILS on `0.00199495 SOL` (the screen still uses the table).

- [ ] **Step 3: Implement #19**

In `src/screens/transparent/TxSimulateScreen.tsx`:

(a) Remove: the `estimatePriorityFee` lazy declaration and its `require`; the "Fee constants" block (`BASE_FEE_LAMPORTS`, `PRIORITY_FEE_LAMPORTS`); the `priorityLamports` const and the long comment above it; the static `import {computeUnitLimitFor} from '…/transactionBuilder'`; **`formatTokenAmount` from the `parseTokenAmount` import (line 13) and `const solBalance = intent.sourceBalances.solBalance;` (line 103) — both become unused, and two new lint warnings would break the 143 gate (M1).** Keep `const SOL_DECIMALS = 9;`. Add:

```ts
import {sendComputeUnitLimit, sendFeeFor} from '../../modules/solana/sendFee';
import {FEE_NOTE_ACCOUNT_EXISTS, FEE_NOTE_ACCOUNT_NEW, FEE_ROW_MARKUP, FEE_ROW_RENT, TIER_LABEL, solAmount} from '../../copy/sendFee';
```

and add `VALUE_UNKNOWN` to the existing `'../../copy/accounts'` import.

(b) Replace `DeltaInfo` and add its one builder (module scope):

```ts
interface DeltaInfo {
  sending: string;
  /** the whole network fee (5 000 + priority) — the figure #20, the Unlock modal and #21 repeat */
  fee: string;
  /** rent of the recipient's new token account; null unless this Send creates it */
  rent: string | null;
  /** the Noctura fee; null when none is charged (never a zero-value line) */
  markup: string | null;
  after: string;
  /** M5: set when #19's account read differs from #12's — the fee is not the one the previous screen showed */
  note: string | null;
}

/**
 * send-fee-truth: the delta card of THIS transaction — the carried price, markup and rent, and the limit of
 * the createAta value #19 hands on. Throws SendFeeError for an unusable carried value. "After" is the
 * source's SOL after the amount (SOL only), the network fee, the rent and the markup; a result below zero
 * (a balance read on #12 that no longer covers it) is unknown, not "0".
 */
function deltaFor(intent: TransferIntent, createAta: boolean): DeltaInfo {
  const fee = sendFeeFor({...intent, createAta});
  let after = VALUE_UNKNOWN;
  try {
    const sent = intent.tokenMint === 'native' ? parseTokenAmount(intent.amount, SOL_DECIMALS) : 0n;
    const left = BigInt(intent.sourceBalances.solBalance) - sent - fee.totalLamports;
    if (left >= 0n) after = solAmount(left);
  } catch {
    after = VALUE_UNKNOWN;
  }
  return {
    sending: `${intent.amount} ${intent.tokenSymbol}`,
    fee: solAmount(fee.networkLamports),
    rent: fee.rentLamports > 0n ? solAmount(fee.rentLamports) : null,
    markup: fee.markupLamports > 0n ? solAmount(fee.markupLamports) : null,
    after,
    note: intent.tokenMint === 'native' || createAta === intent.createAta ? null : createAta ? FEE_NOTE_ACCOUNT_NEW : FEE_NOTE_ACCOUNT_EXISTS,
  };
}
```

(c) In the effect: remove `_estimatePriorityFee`. The createAta `catch` comment becomes "RPC failure — keep #12's own read (intent.createAta); the simulation below surfaces any resulting problem." Replace the block from `// Same estimator and same CU budget…` through the `computeUnitLimit` const with:

```ts
          // send-fee-truth: the price is the one #12 read and the user saw — never estimated again here.
          // deltaFor validates the carried values (SendFeeError → the failed state below) BEFORE anything is built.
          const delta = deltaFor(intent, effectiveCreateAta);
          const priorityFee = intent.priorityFeeMicroLamports;
          const computeUnitLimit = sendComputeUnitLimit({tokenMint: intent.tokenMint, createAta: effectiveCreateAta});
```

In the `result.success` branch delete everything from `// Compute balance delta strings` through the `afterStr` const; set state with `setSimState({kind: 'ready', checks, delta});`.

(d) The modules-absent branch — replace its body after `if (cancelled) return;`:

```ts
        try {
          setSimState({kind: 'ready', checks: [], delta: deltaFor(intent, intent.createAta)});
        } catch (err) {
          setSimState({kind: 'failed', reason: err instanceof Error ? err.message : 'Simulation failed'});
        }
```

(e) The delta card:

```tsx
              <DeltaRow label="Sending" value={`− ${simState.delta.sending}`} negative />
              <DeltaRow label="Network fee" value={`− ${simState.delta.fee}`} negative testID="tx-simulate-fee" />
              <DeltaRow label="Priority" value={TIER_LABEL[intent.priorityLevel]} testID="tx-simulate-priority" />
              {simState.delta.rent !== null ? (
                <DeltaRow label={FEE_ROW_RENT} value={`− ${simState.delta.rent}`} negative testID="tx-simulate-rent" />
              ) : null}
              {simState.delta.markup !== null ? (
                <DeltaRow label={FEE_ROW_MARKUP} value={`− ${simState.delta.markup}`} negative testID="tx-simulate-markup" />
              ) : null}
              {simState.delta.note !== null ? (
                <Text variant="caption" className="text-warning mt-1" testID="tx-simulate-fee-note">
                  {simState.delta.note}
                </Text>
              ) : null}
              {/* Divider */}
              <View className="border-t border-bg-surface-3 my-2" />
              <DeltaRow label="After" value={simState.delta.after} positive testID="tx-simulate-after" />
```

`DeltaRow` (line 661): add `testID?: string` to `DeltaRowProps` and pass it to the value `Text`. The Priority row is the speed's name and carries no amount: the priority is inside the network fee above it.

- [ ] **Step 4: Implement #20**

In `src/screens/transparent/TxConfirmScreen.tsx`:

(a) Delete the "Fee constants" block (`BASE_FEE_LAMPORTS`, `PRIORITY_FEE_LAMPORTS`, `SOL_DECIMALS`), the `priorityLamports` const, and the now-unused `formatTokenAmount` import (line 8). Add:

```ts
import {sendFeeFor, type SendFee} from '../../modules/solana/sendFee';
import {FEE_ROW_MARKUP, FEE_ROW_RENT, SEND_FEE_INVALID, TIER_LABEL, solAmount} from '../../copy/sendFee';
```

and `VALUE_UNKNOWN` to the `'../../copy/accounts'` import.

(b) In the component, replacing `priorityLamports`:

```ts
  // send-fee-truth: the fee of the transaction #21 will sign — the carried price, markup and rent, #19's
  // createAta. An unusable carried value is shown as unknown and Send stays disabled (D3).
  let fee: SendFee | null = null;
  try {
    fee = sendFeeFor(intent);
  } catch {
    fee = null;
  }
  const networkFee = fee !== null ? solAmount(fee.networkLamports) : null;

  const sendDisabled = sending || fee === null || (highValue && typedConfirm !== TYPED_CONFIRM_SENTINEL);
```

(c) `handleSend`: after `if (sending) return;` add `if (networkFee === null) return;` (before `setSending(true)`); delete the `feeSOL` const; pass `networkFee` to `rootNav.navigate('UnlockSend', {…, networkFee})`; add `networkFee` to the dependency array.

(d) Rows (replace the old Fee and Priority rows):

```tsx
          <DetailRow label="Fee" value={networkFee ?? VALUE_UNKNOWN} testID="tx-confirm-fee" />
          <DetailRow label="Priority" value={TIER_LABEL[intent.priorityLevel]} testID="tx-confirm-priority" />
          {fee !== null && fee.rentLamports > 0n ? (
            <DetailRow label={FEE_ROW_RENT} value={solAmount(fee.rentLamports)} testID="tx-confirm-rent" />
          ) : null}
          {fee !== null && fee.markupLamports > 0n ? (
            <DetailRow label={FEE_ROW_MARKUP} value={solAmount(fee.markupLamports)} testID="tx-confirm-markup" />
          ) : null}
```

and directly under the detail `Card`:

```tsx
        {fee === null ? (
          <Text variant="caption" className="text-danger mb-4" accessibilityRole="alert">
            {SEND_FEE_INVALID}
          </Text>
        ) : null}
```

- [ ] **Step 5: Run — all pass**

Run: `npx jest src/screens/transparent/__tests__/TxSimulateScreen.test.tsx src/screens/transparent/__tests__/TxConfirmScreen.test.tsx --forceExit`
Expected: PASS — new tests, the edited M1d test at `0.00199495 SOL`, and every other existing test unchanged.

- [ ] **Step 6: Mutation checks**

| Mutation | Test that must fail |
|---|---|
| #19: `const priorityFee = 50_000` | "a carried price above the floor…" |
| #19: `sendComputeUnitLimit({…, createAta: intent.createAta})` | Review Focus 2 + M5 |
| #19: `deltaFor(intent, intent.createAta)` in the success path | Review Focus 2 + M5 (fee, rent, note) |
| #19: `note: null` always | both M5 tests |
| #19: createAta `catch` sets `true` | "the account read fails on #19" |
| #19: `after` → `'0 SOL'` when negative | "After is '—'" |
| #19: `deltaFor` moved after the build | the three "unusable carried value" cases |
| #19: restore the old table for "After" | the edited M1d test (`0.00199495`) |
| #20: `networkFee: solAmount(5_000n)` to Unlock | "the Unlock modal gets the same network fee" |
| #20: `sendDisabled` without `fee === null` | "an unusable carried price" |

- [ ] **Step 7: Gates, then commit**

```bash
git add src/screens/transparent/TxSimulateScreen.tsx src/screens/transparent/TxConfirmScreen.tsx src/screens/transparent/__tests__/TxSimulateScreen.test.tsx src/screens/transparent/__tests__/TxConfirmScreen.test.tsx
git commit -m "fix(send): #19 and #20 simulate and show the carried values

#19 no longer estimates: it simulates with the intent's price and the limit of its own createAta
read; the delta card (network fee, token-account rent, Noctura fee, After) comes from sendFeeFor,
and it says so when its account read changes the fee. #20 and the Unlock modal show the same fee.

Intended assertion change: TxSimulateScreen 'M1d … its balance gives After' now expects
0.00199495 SOL (was 0.001995): the old figure came from the static table (priority 0) while the
simulation already used 50 000 µL/CU.

Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
```

---

### Task 4: The signer enforces the carried markup; #21 signs every attempt with the carried values

**Files:**
- Modify: `src/modules/solana/sendTransaction.ts`, `src/screens/transparent/TransactionStatusScreen.tsx`
- Test: `src/modules/solana/__tests__/sendSigner.test.ts`, `submitTransaction.test.ts`; `src/screens/transparent/__tests__/TransactionStatusScreen.test.tsx`, `sendChainSource.test.ts`

**Interfaces:**
- Consumes: the carried intent fields, `sendFeeFor`, `SendFeeChangedError`, `solAmount`, `FEE_ROW_*`, `getTransferMarkupLamports`.
- Produces: `SendTransparentParams` (both variants) gains `expectedMarkupLamports: bigint`. #21 testIDs: `tx-status-fee` (+ `tx-status-fee-label`), `tx-status-rent`, `tx-status-markup`.

- [ ] **Step 1: Signer tests (fail first)**

In `sendSigner.test.ts`: add `expectedMarkupLamports: 0n,` to the `sol()` and `spl()` builders; in `submitTransaction.test.ts` add it to the one call. Add to `sendSigner.test.ts` (imports at the top: `usePresaleStore` from `'../../../store/zustand/presaleStore'`, `getTransferMarkupLamports` from `'../transactionBuilder'`, `SendFeeChangedError` from `'../sendFee'`):

```ts
describe('send-fee-truth D10 — the signer signs only the Noctura fee the user was shown (owner 2026-11-28)', () => {
  afterEach(() => usePresaleStore.setState({tgeStatus: 'pre_tge', isZeroFeeEligible: false}));

  it('Review Focus 5: shown 0, charged now > 0 → E_SEND_FEE_CHANGED; nothing built, signed or sent; the key is zero-filled', async () => {
    usePresaleStore.setState({tgeStatus: 'claimable', isZeroFeeEligible: false});
    expect(getTransferMarkupLamports()).toBeGreaterThan(0n);
    await expect(submitTransparentTransfer(sol(1, A1))).rejects.toBeInstanceOf(SendFeeChangedError);
    await expect(submitTransparentTransfer(spl(1, A1))).rejects.toMatchObject({code: 'E_SEND_FEE_CHANGED'});
    expect(mockBlockhash).not.toHaveBeenCalled();
    expect(mockSendRaw).not.toHaveBeenCalled();
    expect(mockSecrets.every(allZero)).toBe(true);
  });

  it('the other direction: shown > 0, charged now 0 → refused as well (the shown total would be wrong)', async () => {
    await expect(submitTransparentTransfer({...sol(1, A1), expectedMarkupLamports: 20_000n})).rejects.toMatchObject({code: 'E_SEND_FEE_CHANGED'});
    expect(mockSendRaw).not.toHaveBeenCalled();
  });

  it('positive control: the shown fee is the live one → signed and sent', async () => {
    usePresaleStore.setState({tgeStatus: 'claimable', isZeroFeeEligible: false});
    await expect(submitTransparentTransfer({...sol(1, A1), expectedMarkupLamports: getTransferMarkupLamports()})).resolves.toEqual({signature: 'SIG', lastValidBlockHeight: 1});
    expect(mockSendRaw).toHaveBeenCalledTimes(1);
  });
});
```

Run → FAIL (tsc: unknown property; then no refusal).

- [ ] **Step 2: Implement the signer check**

In `src/modules/solana/sendTransaction.ts`: add to BOTH variants of `SendTransparentParams`:

```ts
      /** send-fee-truth D10: the Noctura fee the user was shown (the intent's) — a different live fee stops the send */
      expectedMarkupLamports: bigint;
```

add `getTransferMarkupLamports` to the `'./transactionBuilder'` import and `import {SendFeeChangedError} from './sendFee';`, and insert immediately BEFORE `const instructions =` (after the awaited `resolveSourceTokenAccount`):

```ts
    // send-fee-truth D10 (owner 2026-11-28): the builders below read the Noctura fee from the fee store.
    // It is compared with the fee the user was shown HERE, with no await between this line and the
    // build, so both read the same store state. A difference signs nothing: the user starts again.
    if (getTransferMarkupLamports() !== params.expectedMarkupLamports) {
      throw new SendFeeChangedError();
    }
```

Update the function's doc comment ("…refuse unless it is `expectedSigner` (M1d) and the live Noctura fee is `expectedMarkupLamports`…"). Run the two signer suites → PASS (including Task 1's D8 cases).

- [ ] **Step 3: #21 tests (fail first)**

In `TransactionStatusScreen.test.tsx`: DELETE the `jest.mock('../../../modules/solana/priorityFee', …)` block and add:

```tsx
// the LIVE Noctura fee at sign time (the carried one is intent.markupLamports)
const mockLiveMarkup = {current: 0n};
jest.mock('../../../modules/solana/transactionBuilder', () => ({getTransferMarkupLamports: () => mockLiveMarkup.current}));
```

Append:

```tsx
describe('send-fee-truth — #21 signs with the carried values and shows those fees (owner 2026-11-28)', () => {
  const NOC = 'B61SyRxF2b8JwSLZHgEUF6rtn6NUikkrK1EMEgP6nhXW';
  const TO = 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk';
  const token = {...intent, recipient: TO, tokenMint: NOC, tokenSymbol: 'NOC', amount: '1'};
  const show = (i: typeof intent) => render(withSafeArea(<TransactionStatusScreen intent={i} onDashboard={jest.fn()} onViewDetails={jest.fn()} />));
  const value = (r: ReturnType<typeof render>, id: string): unknown => r.getByTestId(id).props.children;
  beforeEach(() => {
    mockLiveMarkup.current = 0n;
  });

  it('the carried price and markup are what the signer gets — a congested fast price (1 000 000) as is', async () => {
    mockSubmit.mockResolvedValueOnce({signature: 'S', lastValidBlockHeight: 1000});
    const r = show({...token, priorityLevel: 'fast' as const, priorityFeeMicroLamports: 1_000_000});
    await waitFor(() => expect(r.getByText('Sent successfully')).toBeTruthy());
    expect(mockSubmit).toHaveBeenCalledWith(expect.objectContaining({kind: 'spl', priorityFee: 1_000_000, createAta: false, expectedMarkupLamports: 0n}));
    expect(value(r, 'tx-status-fee')).toBe('0.000045 SOL');
    expect(value(r, 'tx-status-fee-label')).toBe('Fee paid');
    expect(r.queryByTestId('tx-status-rent')).toBeNull();
    expect(r.queryByTestId('tx-status-markup')).toBeNull();
  });

  it('the on-chain case: Normal token send at 50 000 → "Fee paid 0.000007 SOL"', async () => {
    mockSubmit.mockResolvedValueOnce({signature: 'S', lastValidBlockHeight: 1000});
    const r = show(token);
    await waitFor(() => expect(r.getByText('Sent successfully')).toBeTruthy());
    expect(value(r, 'tx-status-fee')).toBe('0.000007 SOL');
  });

  it('Review Focus 2 (review I5): createAta → the signer gets createAta true; confirmed shows the 65 000 fee, the rent and the markup rows, as #20 did', async () => {
    mockLiveMarkup.current = 20_000n;
    mockSubmit.mockResolvedValueOnce({signature: 'S', lastValidBlockHeight: 1000});
    const r = show({...token, createAta: true, markupLamports: '20000'});
    await waitFor(() => expect(r.getByText('Sent successfully')).toBeTruthy());
    expect(mockSubmit).toHaveBeenCalledWith(expect.objectContaining({createAta: true, priorityFee: 50_000, expectedMarkupLamports: 20_000n}));
    expect(value(r, 'tx-status-fee')).toBe('0.00000825 SOL');
    expect(value(r, 'tx-status-rent')).toBe('0.00148844 SOL');
    expect(value(r, 'tx-status-markup')).toBe('0.00002 SOL');
  });

  it('Review Focus 4: expiry → resubmit signs the SAME price again', async () => {
    mockSubmit.mockResolvedValueOnce({signature: 'S1', lastValidBlockHeight: 10}).mockResolvedValueOnce({signature: 'S2', lastValidBlockHeight: 20});
    mockGetSignatureStatus.mockResolvedValue({value: null});
    mockGetBlockHeight.mockResolvedValue(100);
    const r = show({...token, priorityFeeMicroLamports: 77_000});
    await waitFor(() => expect(mockSubmit).toHaveBeenCalledTimes(2), {timeout: 10_000});
    expect(mockSubmit.mock.calls.map(c => c[0].priorityFee)).toEqual([77_000, 77_000]);
    r.unmount();
  }, 15_000);

  it('Review Focus 4: an earlier attempt landed (adopted, not re-sent) → the fee row is that attempt\'s fee', async () => {
    mockSubmit.mockResolvedValueOnce({signature: 'S1', lastValidBlockHeight: 10});
    mockGetBlockHeight.mockResolvedValue(100);
    // pending while #21 polls; confirmed once the expiry check has run — i.e. for findLandedSignature's look
    mockGetSignatureStatus.mockImplementation(async () =>
      mockGetBlockHeight.mock.calls.length > 0 ? {value: {confirmationStatus: 'confirmed', slot: 77}} : {value: null},
    );
    const r = show({...token, priorityFeeMicroLamports: 77_000});
    await waitFor(() => expect(r.getByText('Sent successfully')).toBeTruthy(), {timeout: 10_000});
    expect(mockSubmit).toHaveBeenCalledTimes(1);
    expect(value(r, 'tx-status-fee')).toBe('0.00000808 SOL'); // 5 000 + 77 000 × 40 000 / 1e6
    r.unmount();
  }, 15_000);

  it('D9: in flight the row is "Network fee" with the rows that will apply', async () => {
    mockSubmit.mockResolvedValueOnce({signature: 'S', lastValidBlockHeight: 1000});
    mockGetSignatureStatus.mockResolvedValue({value: null});
    const r = show({...token, createAta: true});
    await waitFor(() => expect(value(r, 'tx-status-fee-label')).toBe('Network fee'));
    expect(value(r, 'tx-status-fee')).toBe('0.00000825 SOL');
    expect(value(r, 'tx-status-rent')).toBe('0.00148844 SOL');
    r.unmount();
  });

  it('D9 (coordinator): landed but failed → "Fee paid" with the network fee ONLY — the rent and the Noctura fee were not charged', async () => {
    mockLiveMarkup.current = 20_000n;
    mockSubmit.mockResolvedValueOnce({signature: 'S', lastValidBlockHeight: 1000});
    mockGetSignatureStatus.mockResolvedValue({value: {confirmationStatus: 'confirmed', slot: 9, err: {InstructionError: [1, 'Custom']}}});
    const r = show({...token, createAta: true, markupLamports: '20000'});
    await waitFor(() => expect(r.getByText('Transaction failed')).toBeTruthy());
    expect(value(r, 'tx-status-fee-label')).toBe('Fee paid');
    expect(value(r, 'tx-status-fee')).toBe('0.00000825 SOL');
    expect(r.queryByTestId('tx-status-rent')).toBeNull();
    expect(r.queryByTestId('tx-status-markup')).toBeNull();
  });

  it('R3: landed-failed, then Retry that is still in flight → the row stays "Fee paid", network fee only', async () => {
    mockSubmit.mockResolvedValueOnce({signature: 'S1', lastValidBlockHeight: 1000}).mockResolvedValueOnce({signature: 'S2', lastValidBlockHeight: 1000});
    mockGetSignatureStatus.mockResolvedValue({value: {confirmationStatus: 'confirmed', slot: 9, err: {InstructionError: [1, 'Custom']}}});
    const r = show({...token, createAta: true});
    await waitFor(() => expect(r.getByText('Transaction failed')).toBeTruthy());
    mockGetSignatureStatus.mockResolvedValue({value: null}); // the retry's own signature is pending; the failed one stays failed for findLandedSignature (err → skipped)
    fireEvent.press(r.getByTestId('tx-status-retry'));
    await waitFor(() => expect(mockSubmit).toHaveBeenCalledTimes(2));
    expect(value(r, 'tx-status-fee-label')).toBe('Fee paid');
    expect(r.queryByTestId('tx-status-rent')).toBeNull();
    r.unmount();
  });

  it('D9: expired without landing → no fee rows (nothing was charged)', async () => {
    // three attempts, each Once: jest.clearAllMocks() in this file's beforeEach does not undo a persistent mockResolvedValue
    mockSubmit
      .mockResolvedValueOnce({signature: 'S1', lastValidBlockHeight: 10})
      .mockResolvedValueOnce({signature: 'S2', lastValidBlockHeight: 10})
      .mockResolvedValueOnce({signature: 'S3', lastValidBlockHeight: 10});
    mockGetSignatureStatus.mockResolvedValue({value: null});
    mockGetBlockHeight.mockResolvedValue(100);
    const r = show(token);
    await waitFor(() => expect(r.getByText(/Transaction expired/)).toBeTruthy(), {timeout: 25_000});
    expect(r.queryByTestId('tx-status-fee')).toBeNull();
    r.unmount();
  }, 30_000);

  it('Review Focus 5 (owner): the live Noctura fee differs from the one shown → the keychain is never asked, nothing is submitted, the reason is shown, no Retry', async () => {
    mockLiveMarkup.current = 20_000n;
    const r = show(token); // carried '0'
    await waitFor(() => expect(r.getByText(/E_SEND_FEE_CHANGED/)).toBeTruthy());
    expect(r.getByText(/Nothing was sent/)).toBeTruthy();
    expect(mockSubmit).not.toHaveBeenCalled();
    expect(r.queryByTestId('tx-status-retry')).toBeNull();
  });

  it('the signer\'s own refusal (the fee changed between #21\'s check and the build) is not retryable either', async () => {
    mockSubmit.mockRejectedValueOnce(Object.assign(new Error('The Noctura fee changed … (E_SEND_FEE_CHANGED)'), {code: 'E_SEND_FEE_CHANGED'}));
    const r = show(token);
    await waitFor(() => expect(r.getByText(/E_SEND_FEE_CHANGED/)).toBeTruthy());
    expect(r.queryByTestId('tx-status-retry')).toBeNull();
  });

  it('an unusable carried price → nothing is signed, E_SEND_FEE, no Retry', async () => {
    const r = show({...token, priorityFeeMicroLamports: 0});
    await waitFor(() => expect(r.getByText(/E_SEND_FEE\)/)).toBeTruthy());
    expect(mockSubmit).not.toHaveBeenCalled();
    expect(r.queryByTestId('tx-status-retry')).toBeNull();
  });
});
```

(The "expired" test takes ~15 s on real timers: three attempts × ~5 s, like the existing expiry test. If the suite's wall time is a concern, keep it — it is the only test of that branch.)

Add to `sendChainSource.test.ts`:

```ts
// send-fee-truth (owner 2026-11-28): the fee inputs are read once, on #12 — #19, #20 and #21 neither estimate nor keep a table
it.each(['TxSimulateScreen.tsx', 'TxConfirmScreen.tsx', 'TransactionStatusScreen.tsx'])('%s takes the fee from the intent: no estimator, no table', f => {
  const src = read(f);
  expect(src).not.toMatch(/estimatePriorityFee|PRIORITY_FEE_LAMPORTS|BASE_FEE_LAMPORTS|CU_LIMIT|40_000|65_000|RENT_LAMPORTS/);
  expect(src).toMatch(/sendFeeFor/);
});

it.each(['TxSimulateScreen.tsx', 'TxConfirmScreen.tsx'])('%s shows the CARRIED Noctura fee: it never reads the live one', f => {
  expect(read(f)).not.toMatch(/getTransferMarkupLamports|useTransferMarkupLamports|feeEngine/);
});

it('#12 keeps no fee table, no ETA and no rent constant; positive control: it is the one screen that reads the inputs', () => {
  const src = read('SendScreen.tsx');
  expect(src).not.toMatch(/PRIORITY_FEE_LAMPORTS|BASE_FEE_LAMPORTS|0\.000015|0\.00005|~30 s|~10 s|~3 s|RENT_LAMPORTS/);
  expect(src).toMatch(/useSendFeeQuote/);
  expect(src).toMatch(/useTransferMarkupLamports/);
});
```

Run → the new tests FAIL.

- [ ] **Step 4: Implement #21**

In `src/screens/transparent/TransactionStatusScreen.tsx`:

(a) Delete `BASE_FEE_LAMPORTS`, the `estimatePriorityFee` lazy declaration and `require`, the `priorityFeeUsed` state, the "Dynamic fee display" block (`CU_LIMIT`, `computeFeeLamports`, `feePaid`), and `formatTokenAmount` from the import (unused afterwards — check with tsc/lint). Add:

```ts
import {getTransferMarkupLamports} from '../../modules/solana/transactionBuilder';
import {SendFeeChangedError, sendFeeFor, type SendFee} from '../../modules/solana/sendFee';
import {FEE_ROW_MARKUP, FEE_ROW_RENT, solAmount} from '../../copy/sendFee';
```

`NOT_RETRYABLE_CODES` becomes `['E_SEND_SCHEME', 'E_SEND_SIGNER_MISMATCH', 'E_SEND_FEE', 'E_SEND_FEE_CHANGED']` (extend its comment: "…the same scheme, the same key, the same carried fee").

Add state: `const [landedFailed, setLandedFailed] = useState(false);`. Do NOT reset it at the top of `run` (R3): once an attempt of this screen landed and failed, its fee was paid, and a later Retry that expires must not erase that row. A Retry that then confirms shows the success rows (`stage === 'success'` takes precedence below).

(b) In `run`, right after the scheme check and before `buildParams`:

```ts
      // send-fee-truth (owner 2026-11-28): the price, the Noctura fee and the rent are the ones #12 read and
      // every screen showed. They are checked once, before the keychain is asked; every attempt below — the
      // first, each resubmit, a Retry — signs with them. Nothing here estimates. A Noctura fee that is no
      // longer the one shown stops the send (the signer checks it again at the build).
      let expectedMarkupLamports: bigint;
      try {
        expectedMarkupLamports = sendFeeFor(intent).markupLamports;
        if (getTransferMarkupLamports() !== expectedMarkupLamports) {
          throw new SendFeeChangedError();
        }
      } catch (e) {
        setNotRetryable(true);
        setErrorMessage(e instanceof Error ? e.message : 'Transaction failed');
        setStage('failed');
        return;
      }
      const carriedPrice = intent.priorityFeeMicroLamports;
```

Add `expectedMarkupLamports,` to BOTH objects in `buildParams`.

(c) In `attemptSubmit` delete the `const fee = estimatePriorityFee ? … : 0;` and `setPriorityFeeUsed(fee);` lines; call `submitTransparentTransfer!(buildParams(carriedPrice))`.

(d) In the poll loop's `if (r?.value?.err) {` branch add `setLandedFailed(true);` before `setErrorMessage`.

(e) Derived display values, replacing the deleted block:

```ts
  // send-fee-truth D8/D9: every attempt this screen issues carries the same price and limit, so the fee of
  // whichever signature landed — also an adopted earlier one — is this figure.
  let fee: SendFee | null = null;
  try {
    fee = sendFeeFor(intent);
  } catch {
    fee = null;
  }
  // confirmed → what was paid; landed but failed → the network fee was charged, the rent and the Noctura
  // fee were not; in flight → what it will take; failed without landing (expired) → nothing was charged
  // R3: an earlier attempt that landed and failed keeps its "Fee paid" through a later Retry, unless that Retry confirms
  const landedFailedShown = landedFailed && stage !== 'success';
  const feeCharged = stage === 'success' || landedFailedShown;
  const showFeeRows = fee !== null && (stage !== 'failed' || landedFailed);
  const showExtraRows = showFeeRows && !landedFailedShown;
```

(f) Meta grid — replace the `Fee paid` row:

```tsx
            {fee !== null && showFeeRows ? (
              <MetaRow label={feeCharged ? 'Fee paid' : 'Network fee'} value={solAmount(fee.networkLamports)} testID="tx-status-fee" />
            ) : null}
            {fee !== null && showExtraRows && fee.rentLamports > 0n ? (
              <MetaRow label={FEE_ROW_RENT} value={solAmount(fee.rentLamports)} testID="tx-status-rent" wide />
            ) : null}
            {fee !== null && showExtraRows && fee.markupLamports > 0n ? (
              <MetaRow label={FEE_ROW_MARKUP} value={solAmount(fee.markupLamports)} testID="tx-status-markup" wide />
            ) : null}
```

`MetaRow` (line 565): add `testID?: string` (value `Text` gets `testID`, label `Text` gets `` `${testID}-label` `` when given) and `wide?: boolean` — the label's fixed `w-[76px]` does not fit "Recipient token account"; with `wide` the label has no fixed width and the value is right-aligned (`cn('text-fg-tertiary', !wide && 'w-[76px]')` on the label, `wide && 'text-right'` on the value).

- [ ] **Step 5: Run — all pass**

Run: `npx jest src/screens/transparent/__tests__/TransactionStatusScreen.test.tsx src/screens/transparent/__tests__/sendChainSource.test.ts src/modules/solana/__tests__/sendSigner.test.ts src/modules/solana/__tests__/submitTransaction.test.ts --forceExit`
Expected: PASS, old and new. No existing #21 assertion changes (verified: none asserts a fee figure or "Fee paid"; the deleted `estimatePriorityFee` mock was setup only).

- [ ] **Step 6: Mutation checks**

| Mutation | Test that must fail |
|---|---|
| signer: remove the `getTransferMarkupLamports() !== …` check | all three D10 signer tests but the control |
| signer: check only `>` (charged more), not `!==` | "the other direction" |
| signer: move the check after `sendRawTransaction` | "nothing built, signed or sent" |
| #21: `buildParams(50_000)` | "the carried price…", "expiry → resubmit signs the SAME price" |
| #21: remove the pre-flight comparison with the live Noctura fee | Review Focus 5 (#21): `mockSubmit` was called |
| #21: `buildParams` passes `expectedMarkupLamports: 0n` instead of the carried value | "createAta → … `expectedMarkupLamports: 20_000n`" |
| #21: drop `'E_SEND_FEE_CHANGED'` from `NOT_RETRYABLE_CODES` | "the signer's own refusal … not retryable" |
| #21: `showExtraRows = showFeeRows` | "landed but failed → network fee ONLY" |
| #21: `setLandedFailed(false)` at the top of `run` | "R3: landed-failed, then Retry…" |
| #21: `feeCharged = stage === 'success'` | same test (label) |
| #21: `showFeeRows = fee !== null` | "expired without landing → no fee rows" |
| #21: rent row from `TOKEN_ACCOUNT_RENT_LAMPORTS` | I5 test (`0.00148844`), and the source test (`RENT_LAMPORTS` is banned) |
| re-add an `estimatePriorityFee` import to #21 | the source test |

- [ ] **Step 7: Gates, then commit**

```bash
git add src/modules/solana/sendTransaction.ts src/screens/transparent/TransactionStatusScreen.tsx src/modules/solana/__tests__/sendSigner.test.ts src/modules/solana/__tests__/submitTransaction.test.ts src/screens/transparent/__tests__/TransactionStatusScreen.test.tsx src/screens/transparent/__tests__/sendChainSource.test.ts
git commit -m "fix(send): #21 signs every attempt with the carried values; the signer refuses a changed Noctura fee

No estimate on #21: the first submit, each resubmit and a Retry use the intent's price, so the fee
row is exact for whichever signature lands. The signer compares the Noctura fee the user was shown
with the one it is about to charge and signs nothing on a difference. #21 lists the rows #20
showed; a failed-on-chain send reads Fee paid with the network fee only.

Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
```

---

### Task 5: Design files, leftovers, full gates

**Files:**
- Modify: `/home/user/Downloads/index.html`, `/home/user/Downloads/screen.md` (the owner's design, outside the repo — not committed)
- Verify: whole repo

- [ ] **Step 1: Dated backups (never overwrite an existing one; latest existing is `*.bak-2026-11-27`)**

```bash
cd /home/user/Downloads
for f in index.html screen.md; do
  b="$f.bak-2026-11-28"; [ -e "$b" ] && b="$f.bak-2026-11-28b"; [ -e "$b" ] && { echo "backup name taken: $b"; exit 1; }
  cp -p "$f" "$b" && cmp "$f" "$b" && echo "backup ok: $b"
done
```

- [ ] **Step 2: Update `index.html` (English copy only)**

Find the places: `grep -n 'class="delta"\|class="eta"\|~30 s\|~10 s\|~3 s\|Normal · base fee\|priority fee\|~0.000005 SOL\|− 0.000005 SOL\|>0.000005 SOL<\|Fee paid' index.html`. For each hit read 30 lines of context and identify the screen FIRST; change only the transparent Send flow: #12 (~7443-7457, ~7510, ~7604, ~7700, ~7756-7770, ~7825-7839, ~7885), #19 (~10638, ~10824), #20 (~10969-10990, ~11060, ~11131, ~11206), #21 (find by its "Fee paid" row). Leave every other screen's "0.000005 SOL" alone (claim ~12534, presale ~12584, history ~13878/14309/14365, detail #27 ~14774-14904, speed-up/cancel ~19493-23576, the Make-public screen ~9295-9432).

The mockups show a SOL send on a quiet network; use these figures:

| Place | Old | New |
|---|---|---|
| #12 chips | name · ETA (`~30 s` / `~10 s` / `~3 s`) · `base fee` / `+0.000015 SOL` / `+0.00005 SOL` | name · fee only: `Normal` `0.00000505 SOL` / `Fast` `0.00000515 SOL` / `Instant` `0.0000055 SOL` — **delete the ETA element from every chip** |
| #12 chip overline | `Speed · priority fee` | `Speed · network fee` |
| #12 fee card | `Network fee ~0.000005 SOL` + `Priority · Normal · base fee` | one row `Network fee 0.00000505 SOL` (no "~": exact). **Delete the Priority row.** |
| #19 delta | `Network fee − 0.000005 SOL`, `Priority − …` | `Network fee − 0.00000505 SOL`, `Priority Normal` (name only, no amount, no minus) |
| #20 | `Fee 0.000005 SOL`, `Priority …` | `Fee 0.00000505 SOL`, `Priority Normal`; if a #20 mockup has its own chip row (~10982-10990), make it name + fee like #12's |
| #21 | `Fee paid 0.000005 SOL` (success mockup) | `Fee paid 0.00000505 SOL`; in a broadcasting / slow mockup the label is `Network fee` |

In ONE token-send mockup of #12 (if one exists; otherwise only in the notes) show the conditional row `Recipient token account 0.00148844 SOL` with `Network fee 0.00000825 SOL`.

Add this bullet to the #12 states list / notes block (match the surrounding `<li>` markup), and the two shorter ones to #19/#20 and #21:

```html
<li>12 · fee truth <i>(2026-11-28)</i> · every fee figure is the one that will be signed: 5,000 lamports + priority price × the transaction's compute limit; the price of each speed, the Noctura fee and the network's rent minimums are read once when Send opens and carried to #19 / #20 / the unlock sheet / #21 · chips: speed name + its whole network fee, no time estimate (figures here: a SOL send on a quiet network) · rows that appear only when they apply: "Recipient token account" (one-time rent of the recipient's new token account, as the network reports it — 0.00148844 SOL on 2026-11-28) and "Noctura fee" · reading: "Estimating…" · a token and no valid recipient yet: "—" + "Enter the recipient to see the fee" · read failed: "—" + "Fee unavailable · tap to retry" (CTA and SOL MAX disabled) · MAX follows the speed: after MAX, changing the speed recomputes the amount · refused with a reason: "Not enough SOL for the fees — short by …" (token send) and "This would leave … on the account. An account must hold at least 0.00065024 SOL or nothing — send everything (MAX) or leave at least 0.00065024 SOL." (the minimum is read from the network)</li>
```
```html
<li>19 / 20 · fee truth <i>(2026-11-28)</i> · #19 never estimates — it simulates with the price carried from #12 · rows: Network fee (whole) · Priority (the speed's name) · Recipient token account and Noctura fee only when they apply · After = SOL balance − amount (SOL only) − all of them, "—" when the balance does not cover it · if #19 finds the recipient's token account must (or need not) be created, the fee changes and a line under the rows says so · a fee that cannot be verified: "—", Send disabled</li>
```
```html
<li>21 · fee truth <i>(2026-11-28)</i> · every attempt (first, resubmit, Retry) is signed with the carried price · rows as on #20: "Network fee" while broadcasting / slow, "Fee paid" once confirmed, plus Recipient token account / Noctura fee when they apply · landed but failed: "Fee paid" with the network fee only · expired: no fee rows · if the Noctura fee changed since review: nothing is sent — "The Noctura fee changed since you reviewed this send. Nothing was sent. Start the send again."</li>
```

- [ ] **Step 3: Update `screen.md`**

Append to the #12 section (next to the "Stale balance (post-M1d fixes…)" paragraph, ~line 183), as its own paragraph:

```
Fee truth (2026-11-28, owner decision): no fee figure in the Send flow comes from a table. When #12 opens it reads, once: the priority price of each speed (Normal / Fast / Instant — Normal keeps a floor price for reliability, so it is not "base fee" any more), the Noctura fee, and the network's two rent minimums. The network fee is 5,000 lamports + price × the transaction's compute limit (SOL 1,000 · token 40,000 · token + creating the recipient's token account 65,000) and is exact: the chosen price, the Noctura fee and the rent are carried to #19, #20, the unlock sheet and #21; #19 simulates with the price and #21 signs with it on every attempt. Chips: speed name + its whole network fee, no time estimate; overline "Speed · network fee". Fee card: "Network fee" (whole), and only when they apply "Recipient token account" (one-time rent, paid by the sender, as the network reports it) and "Noctura fee". No Priority row on #12. States: reading → "Estimating…"; a token and no valid recipient yet → "—" and "Enter the recipient to see the fee" (the fee depends on whether the recipient's token account exists; not shown under a recipient error); read failed → "—" and "Fee unavailable · tap to retry", CTA and SOL MAX disabled. SOL MAX = balance − the exact total, and it follows the speed: after MAX a speed change recomputes the amount; a manual edit ends it. Refusals (CTA disabled, red line under the amount): a token send without SOL for the fees → "Not enough SOL for the fees — short by …"; any send that would leave the account with more than nothing and less than the network's minimum for an account → "This would leave … on the account. An account must hold at least … or nothing — send everything (MAX) or leave at least …." (token send: "After the fees this account would hold …. An account must hold at least … or nothing — add SOL before sending.").
```

Append to the #19 section (~line 270), the #20 section and the #21 section (~line 510) respectively:

```
Fee truth (2026-11-28): #19 never estimates — it simulates with the price carried from #12. Balance delta rows: Sending · Network fee (whole) · Priority (the speed's name, no amount) · Recipient token account and Noctura fee only when they apply · After = SOL balance − amount (SOL only) − all of them; "—" when the balance read on #12 does not cover it. If #19 finds the recipient's token account must (or need not) be created, it shows the fee for that and a line says the fee is higher (lower) than on the previous screen.
```
```
Fee truth (2026-11-28): #20's Fee row and the unlock sheet's "Network fee" are the same whole network fee as #19; Priority is the speed's name; Recipient token account / Noctura fee rows only when they apply. A fee that cannot be verified reads "—" and Send is disabled.
```
```
Fee truth (2026-11-28): #21 signs every attempt (first, resubmit, Retry) with the carried price and refuses to sign — nothing is sent — if the Noctura fee is no longer the one shown ("The Noctura fee changed since you reviewed this send. Nothing was sent. Start the send again."). Rows as on #20: "Network fee" while broadcasting / slow and "Fee paid" once confirmed, with Recipient token account / Noctura fee when they apply; landed but failed → "Fee paid" with the network fee only (kept through a later Retry unless that one confirms); expired → no fee rows.
```

Verify (no line counts — the files grow by design):

```bash
cd /home/user/Downloads
sed -n '7400,7900p;10950,11000p' index.html | grep -n 'base fee\|+0.000015 SOL\|+0.00005 SOL\|~30 s\|~10 s\|~3 s\|priority fee'   # expected: no output
grep -c 'fee truth' index.html      # expected: 3
grep -c 'Fee truth' screen.md       # expected: 4
```

- [ ] **Step 4: Leftover sweep in the repo**

```bash
cd /home/user/Solana/Project/NocturaWallet
grep -rn "PRIORITY_FEE_LAMPORTS\|+0.000015\|+0.00005 SOL\|priorityFeeUsed\|~30 s\|~10 s" src --include=*.ts --include=*.tsx
grep -rn "estimatePriorityFee\b" src --include=*.ts --include=*.tsx | grep -v __tests__
grep -rn "TOKEN_ACCOUNT_RENT_LAMPORTS\|SYSTEM_ACCOUNT_RENT_LAMPORTS" src --include=*.ts --include=*.tsx | grep -v __tests__
```

Expected: the first prints nothing. The second prints only `src/modules/solana/priorityFee.ts` and `src/modules/presale/presaleBuyModule.ts` (out of scope). The third prints only `src/modules/solana/sendFee.ts` and `src/hooks/useSendFeeQuote.ts` — as ceilings, never as displayed figures. In `SendScreen.test.tsx` / `SendScreen.mainNeverRead.test.tsx` the `getTransferMarkupLamports` entry of the `transactionBuilder` mock and its comment are now dead (the screen reads the hook): remove them.

- [ ] **Step 5: Full gates and the final commit**

```bash
npx tsc --noEmit
npm run lint:ci 2>&1 | grep problems        # ✖ 143 problems (0 errors, 143 warnings)
node scripts/check-no-tge-date.mjs
npx jest --forceExit
TZ=UTC /usr/bin/node node_modules/.bin/jest --forceExit --maxWorkers=3
(cd web && npm run test)                     # CI's web verify includes this; core/solana runs inside it
(cd extension && npm run test)               # likewise; the extension imports core/solana/priorityFee and transfer
git status --short
git commit -am "chore(send): remove the dead markup mock left by the fee-truth change

Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"   # skip if nothing changed
```

CI additionally runs `npm run verify` (build, bundle scans, reproducibility) in `web/` and `extension/` on any `core/**` change; the core edit here is additive, so the test step is the relevant part — run the full `verify` in both before pushing if time allows.

- [ ] **Step 6: Phone check (owner, before merge) — for the PR description**

1. SOL send, Normal: #12 chip and fee = #19 = #20 = unlock sheet = #21 "Fee paid" = explorer fee.
2. Token send to an address that already holds the token: 0.000007 SOL on a quiet network; explorer fee equal.
3. Token send to a fresh address: "Recipient token account 0.00148844 SOL" on #12/#19/#20/#21; the explorer shows that exact amount moved to the new account.
4. SOL MAX at Instant, then switch to Normal: the amount changes; the send confirms and the account is at 0.
5. Type a SOL amount that leaves a few hundred lamports: refused on #12 with the explanation.
6. Token selected, recipient empty: "—" and the hint. No time estimates on the chips.
7. **Devnet build — settles D13's condition:** a SOL send from an account whose balance is ALREADY below the minimum (0.00065024 SOL). Such an account cannot be made by funding a fresh address (the network refuses a transfer that creates one), so use an existing sub-minimum account if the owner has one; if none can be found, record in the PR that this check was not possible. Expected: #12 shows no minimum refusal, #19's simulation passes, the send confirms. If the simulation FAILS with a rent error, the `balance ≥ minimum` condition is wrong: remove it (one line and its test) before merge.
8. Airplane mode before opening Send: "Fee unavailable · tap to retry" (the rent read fails) — never a silent figure.

---

## Self-review notes

- Review I1 → D10, Tasks 2 (hook + carry), 3 (carried only), 4 (signer + #21). I2 → D12/D13, Task 2. I3 → Task 3 step 1a. I4 → gates + Task 1 step 1a. I5 → Task 1 step 1d, Task 4 step 3.
- M1 → Task 3 step 3a / 4a. M2 → Task 2 step 5g. M3 → hook (`isFetching`, retry-all) + two hook tests + one screen test. M4 → D9, Task 4. M5 → `note`, Task 3. M6 → Task 2 step 5k + test. M7 → `feeShortBy`, Task 2. M8 → Out of scope. M9 → Task 5 step 3 verify.
- Owner: markup carried + refusal (D10); MAX follows speed (D12); rent window with the chain's minimum (D11, D13); ETAs removed; copy as approved. Coordinator: #21 rows = #20's; landed-failed = "Fee paid", network only; no "included".
- This plan's own calls, for the owner to veto: D9's last line (expired → no fee rows); D13's `balance ≥ minimum` condition; the "Priority" row on #19/#20 reduced to the speed's name (kept because the design and an existing test have the label); #12 has no Priority row; the rent band (a rent above the core constants, or below half of today's figure, blocks sending until a release).
