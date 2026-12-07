import React, {useState, useCallback} from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  Alert,
} from 'react-native';
import {useNavigation} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {keychainManager} from '../../modules/keychain/keychainModule';
import {useWalletStore} from '../../store/zustand/walletStore';
import {usePublicSettingsStore} from '../../store/zustand/publicSettingsStore';
import {useSecureSettingsStore} from '../../store/zustand/secureSettingsStore';
import {useShieldedStore} from '../../store/zustand/shieldedStore';
import {useSessionStore} from '../../store/zustand/sessionStore';
import {clearAllStores} from '../../store/mmkv/instances';
import {resetOpenBuys} from '../../modules/presale/openBuys';
import {isShieldedEnabled} from '../../constants/features';
import {a0WipeRisk} from '../../modules/shielded/a0/noteStore';

type RootStackParamList = {
  Onboarding: undefined;
};

type NavProp = NativeStackNavigationProp<RootStackParamList>;

const CONFIRM_WORD = 'DELETE';

export function WipeWalletScreen() {
  const navigation = useNavigation<NavProp>();
  const [confirmText, setConfirmText] = useState('');
  const [wiping, setWiping] = useState(false);

  // The A0 note store, read without writing (spec §8): an unspent or pending note — or a store
  // that cannot be read, which may hold one — must raise the warning. Only the shielded build
  // can hold A0 notes (the production app never runs A0 and has its own app data).
  const [shieldedRisk] = useState(() => (isShieldedEnabled() ? a0WipeRisk() : 'none'));
  const hasShieldedFunds = shieldedRisk !== 'none';

  const canWipe = confirmText === CONFIRM_WORD && !wiping;

  const handleWipe = useCallback(async () => {
    if (!canWipe) {
      return;
    }
    setWiping(true);
    try {
      await keychainManager.wipeKeys();
      useWalletStore.getState().reset();
      usePublicSettingsStore.getState().reset();
      useSecureSettingsStore.getState().reset();
      useShieldedStore.getState().reset();
      // the presale open-buy registry belongs to the wallet being wiped: left in memory it would gate the
      // next wallet and write itself back to storage
      resetOpenBuys();
      // Resetting the Zustand stores does not clear MMKV: shielded notes, the
      // merkle sync cache, the address book, the derivation scheme and the
      // PIN-lockout counters live there and used to survive a wipe.
      clearAllStores();
      useSessionStore.getState().lock();
      navigation.reset({
        index: 0,
        routes: [{name: 'Onboarding'}],
      });
    } catch {
      setWiping(false);
      Alert.alert(
        'Wipe failed',
        'An error occurred while wiping the wallet. Please try again.',
      );
    }
  }, [canWipe, navigation]);

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <View style={styles.section}>
        <Text style={styles.title}>Wipe Wallet</Text>

        {hasShieldedFunds && (
          <View style={styles.shieldedWarningBox} testID="shielded-warning">
            <Text style={styles.shieldedWarningText}>
              {shieldedRisk === 'notes'
                ? 'You have funds in your private balance, or a deposit that is still landing. Wiping deletes them from this device: only your recovery phrase restores them. Without it, these funds will be PERMANENTLY LOST.'
                : 'Your private balance could not be read, so it may hold funds. Wiping deletes them from this device: only your recovery phrase restores them. Without it, these funds will be PERMANENTLY LOST.'}
            </Text>
          </View>
        )}

        <View style={styles.warningBox} testID="wipe-warning">
          <Text style={styles.warningText}>
            This will permanently delete your wallet, keys, and all data from this
            device.
          </Text>
        </View>

        <Text style={styles.instructionText}>
          Type{' '}
          <Text style={styles.deleteWord}>{CONFIRM_WORD}</Text>
          {' '}to confirm:
        </Text>

        <TextInput
          testID="delete-input"
          style={styles.input}
          value={confirmText}
          onChangeText={setConfirmText}
          placeholder="Type DELETE here"
          placeholderTextColor="#555"
          autoCapitalize="characters"
          autoCorrect={false}
          editable={!wiping}
          accessibilityLabel="Type DELETE to confirm"
        />

        <TouchableOpacity
          testID="wipe-button"
          style={[styles.wipeButton, !canWipe && styles.wipeButtonDisabled]}
          onPress={() => {
            void handleWipe();
          }}
          disabled={!canWipe}
          activeOpacity={0.8}
          accessibilityLabel="Wipe wallet">
          <Text style={styles.wipeButtonText}>
            {wiping ? 'Wiping…' : 'Wipe Wallet'}
          </Text>
        </TouchableOpacity>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {flex: 1, backgroundColor: '#0C0C14'},
  content: {paddingBottom: 40},
  section: {
    margin: 20,
    gap: 16,
  },
  title: {
    fontSize: 22,
    fontWeight: '700',
    color: '#FF4D4D',
    marginBottom: 4,
  },
  shieldedWarningBox: {
    padding: 14,
    backgroundColor: '#FF9A0022',
    borderWidth: 1,
    borderColor: '#FF9A00',
    borderRadius: 8,
  },
  shieldedWarningText: {
    color: '#FF9A00',
    fontSize: 14,
    lineHeight: 20,
  },
  warningBox: {
    padding: 14,
    backgroundColor: '#FF4D4D22',
    borderWidth: 1,
    borderColor: '#FF4D4D',
    borderRadius: 8,
  },
  warningText: {
    color: '#FF4D4D',
    fontSize: 14,
    lineHeight: 20,
  },
  instructionText: {
    fontSize: 15,
    color: '#CCCCCC',
    marginTop: 8,
  },
  deleteWord: {
    color: '#FF4D4D',
    fontWeight: '700',
    fontFamily: 'monospace',
  },
  input: {
    height: 48,
    borderWidth: 1,
    borderColor: '#333',
    borderRadius: 8,
    paddingHorizontal: 14,
    color: '#FFFFFF',
    fontSize: 16,
    backgroundColor: '#1E1E2E',
    fontFamily: 'monospace',
  },
  wipeButton: {
    height: 50,
    borderRadius: 10,
    backgroundColor: '#FF4D4D',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 8,
  },
  wipeButtonDisabled: {
    backgroundColor: '#4D1A1A',
    opacity: 0.6,
  },
  wipeButtonText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '700',
  },
});
