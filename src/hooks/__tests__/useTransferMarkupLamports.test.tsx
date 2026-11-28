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
