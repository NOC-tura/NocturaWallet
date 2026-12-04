/**
 * presale-buy-resend Task 4 (2026-12-04): what the REAL navigator does around the presale buy status screen —
 * Done by state (keep it mounted under a new dashboard, or remove Presale → Confirm → Status), the isFocused
 * wiring, and the Home tab that is refused only while a buy is in flight on the screen the user is on.
 * The screens are stubbed; the head (mocks, findNested, mount) is copied from presaleRoutes.test.tsx.
 */
import React from 'react';
import {render, act, fireEvent} from '@testing-library/react-native';
import {Alert} from 'react-native';
import {setPresaleBuyInFlight} from '../../modules/presale/openBuys';
import {NavigationContainer, createNavigationContainerRef} from '@react-navigation/native';
import type {NavigationState, PartialState} from '@react-navigation/native';
import {RootNavigator} from '../Navigator';

jest.mock('../../screens/SplashScreen', () => ({SplashScreen: () => null}));
jest.mock('../../screens/dashboard/DashboardScreen', () => ({DashboardScreen: () => null}));
jest.mock('../../screens/onboarding/WelcomeScreen', () => ({WelcomeScreen: () => null}));
jest.mock('../../screens/settings/SettingsScreen', () => ({SettingsScreen: () => null}));
jest.mock('../../screens/PresaleScreen', () => ({PresaleScreen: () => null}));
// Success completes on mount, so the test sees where onboarding goes next.
jest.mock('../../screens/onboarding/SuccessScreen', () => ({
  SuccessScreen: ({onComplete}: {onComplete: () => void}) => {
    const R = jest.requireActual('react') as typeof React;
    R.useEffect(() => onComplete(), [onComplete]);
    return null;
  },
}));

let mockPresale = true;
jest.mock('../../constants/chain', () => {
  const actual = jest.requireActual('../../constants/chain');
  return {...actual, isPresaleEnabled: () => mockPresale};
});

type AnyState = NavigationState | PartialState<NavigationState> | undefined;
function findNested(state: AnyState, name: string): AnyState {
  for (const r of state?.routes ?? []) {
    if (r.name === name) {
      return r.state as AnyState;
    }
    const inner = findNested(r.state as AnyState, name);
    if (inner) {
      return inner;
    }
  }
  return undefined;
}

function mount(presale: boolean) {
  mockPresale = presale;
  const ref = createNavigationContainerRef();
  // keep the render result — the tab bar is pressed through it
  const view = render(
    <NavigationContainer ref={ref}>
      <RootNavigator />
    </NavigationContainer>,
  );
  const go = (name: string, params?: object) =>
    act(() => {
      (ref.navigate as (n: string, p?: object) => void)(name, params);
    });
  return {ref, go, view};
}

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
jest.mock('../../screens/presale/PresaleBuyConfirmScreen', () => ({PresaleBuyConfirmScreen: () => null}));

const homeRoutes = (ref: {getRootState: () => NavigationState | undefined}) =>
  ((findNested(ref.getRootState(), 'HomeTab')?.routes ?? []) as Array<{name: string}>).map(r => r.name);
// the stack pops in the next animation frame
const settle = () =>
  act(async () => {
    await new Promise(r => setTimeout(r, 60));
  });
const lastProps = () => mockPresaleStatusProps[mockPresaleStatusProps.length - 1]!;
const WATCH = {};
const BUY = {paymentToken: 'SOL', amountBaseUnits: '1000000000'};

let alertSpy: jest.SpyInstance;
beforeEach(() => {
  mockPresaleStatusProps.length = 0;
  setPresaleBuyInFlight(WATCH, false);
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
});
// restored here, not at the end of a test body: a failing test must not carry its calls into the next (review M5)
afterEach(() => alertSpy.mockRestore());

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

  it('4i (C1): while a buy is in flight, the focused Home tab is refused: the stack stays, the alert is shown', async () => {
    const {ref, go, view} = mount(true);
    go('MainTabs');
    go('PresaleBuyStatus', BUY);
    setPresaleBuyInFlight(WATCH, true);
    fireEvent.press(view.getByText('Home'));
    await settle();
    expect(homeRoutes(ref)).toEqual(['Dashboard', 'PresaleBuyStatus']);
    expect(alertSpy).toHaveBeenCalledWith('Purchase in progress', expect.stringMatching(/made twice/));
  });

  it('4j (ruling O4): after Done on a slow buy (the screen kept under a new dashboard, nothing in flight) the Home tab pops as usual', async () => {
    const {ref, go, view} = mount(true);
    go('MainTabs');
    go('PresaleBuyStatus', BUY);
    act(() => lastProps().onDashboard());
    expect(homeRoutes(ref)).toEqual(['Dashboard', 'PresaleBuyStatus', 'Dashboard']);
    fireEvent.press(view.getByText('Home'));
    await settle();
    expect(homeRoutes(ref)).toEqual(['Dashboard']);
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('4k: from another tab, the Home tab still switches back while a buy is in flight (only the focused-tab tap is refused)', async () => {
    const {ref, go, view} = mount(true);
    go('MainTabs');
    go('PresaleBuyStatus', BUY);
    setPresaleBuyInFlight(WATCH, true);
    go('MainTabs', {screen: 'PortfolioTab'});
    fireEvent.press(view.getByText('Home'));
    await settle();
    const tabs = findNested(ref.getRootState(), 'MainTabs') as NavigationState;
    expect(tabs.routes[tabs.index]?.name).toBe('HomeTab');
    expect(homeRoutes(ref)).toEqual(['Dashboard', 'PresaleBuyStatus']);
  });
});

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
    expect(ref.getRootState()?.routes.map(r => r.name)).toEqual(expect.arrayContaining(['SendModal']));
    const rootRoutes = ref.getRootState()?.routes.map(r => r.name) ?? [];
    expect(rootRoutes[rootRoutes.length - 1]).toBe('MainTabs'); // the tabs are ABOVE #21, not just somewhere
    expect(rootRoutes.indexOf('SendModal')).toBeLessThan(rootRoutes.length - 1);
    expect(mockSendStatusProps.length).toBeGreaterThan(renders); // it re-rendered: still mounted
    expect(last().isFocused).toBe(false);
  });
});
