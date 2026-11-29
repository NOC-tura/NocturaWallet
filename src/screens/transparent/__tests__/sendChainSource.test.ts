/**
 * M1d Review Focus 2 (review r1 m10): #19, #20 and #21 read the source ONLY from the intent — never the
 * live selection, never walletStore — so a selection change cannot move an in-flight Send. A source
 * check, with its positive control (#12 does read the live selection, once, at open).
 */
import * as fs from 'fs';
import * as path from 'path';

const read = (f: string): string => fs.readFileSync(path.resolve(__dirname, '..', f), 'utf8');

it.each(['TxSimulateScreen.tsx', 'TxConfirmScreen.tsx', 'TransactionStatusScreen.tsx'])('%s imports neither the selection hooks nor walletStore', f => {
  const src = read(f);
  // review m6: every way to the live selection or the wallet default, not only the hook's name
  expect(src).not.toMatch(/useSelectedAccount|selectedAccount|walletStore|useAccounts|useAccountList|readAccountsState|loadTransparentScheme/);
  expect(src).toMatch(/intent\.from/);
});

it('positive control: #12 reads the selection (and captures it in state)', () => {
  expect(read('SendScreen.tsx')).toMatch(/useState\(liveSelected\)/);
});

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
