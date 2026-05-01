import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  AppStateStatus,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';
import * as LocalAuthentication from 'expo-local-authentication';
import { AuthProvider, useAuth } from './context/AuthContext';
import LoginScreen from './screens/LoginScreen';
import UploadScreen from './screens/UploadScreen';
import SettingsScreen from './screens/SettingsScreen';

SplashScreen.preventAutoHideAsync();

const BIOMETRIC_PREF_KEY = 'biometric_lock_enabled_v1';
const RELOCK_AFTER_MS = 30_000;

type TabId = 'upload' | 'settings';

function getBiometricLabel(types: LocalAuthentication.AuthenticationType[]) {
  if (types.includes(LocalAuthentication.AuthenticationType.FACIAL_RECOGNITION)) {
    return 'Face ID';
  }
  if (types.includes(LocalAuthentication.AuthenticationType.FINGERPRINT)) {
    return 'Fingerprint';
  }
  if (types.includes(LocalAuthentication.AuthenticationType.IRIS)) {
    return 'Iris';
  }
  return 'Biometric';
}

function AuthenticatedTabs() {
  const { state, signOut } = useAuth();
  const appStateRef = useRef<AppStateStatus>(AppState.currentState);
  const backgroundAtRef = useRef<number | null>(null);
  const biometricPromptShownRef = useRef(false);

  const [tab, setTab] = useState<TabId>('upload');
  const [biometricReady, setBiometricReady] = useState(false);
  const [biometricAvailable, setBiometricAvailable] = useState(false);
  const [biometricEnabled, setBiometricEnabled] = useState(false);
  const [biometricLabel, setBiometricLabel] = useState('Biometric');
  const [locked, setLocked] = useState(false);
  const [unlocking, setUnlocking] = useState(false);

  const updateBiometricEnabled = useCallback(async (enabled: boolean) => {
    if (enabled && !biometricAvailable) {
      Alert.alert('Unavailable', 'Biometric authentication is not available on this device.');
      return;
    }
    await AsyncStorage.setItem(BIOMETRIC_PREF_KEY, enabled ? 'true' : 'false');
    setBiometricEnabled(enabled);
    setLocked(enabled);
  }, [biometricAvailable]);

  const requestUnlock = useCallback(async () => {
    setUnlocking(true);
    try {
      const result = await LocalAuthentication.authenticateAsync({
        promptMessage: 'Unlock Food Costing',
        cancelLabel: 'Cancel',
        fallbackLabel: 'Use Passcode',
        disableDeviceFallback: false,
      });
      if (result.success) {
        setLocked(false);
      }
    } finally {
      setUnlocking(false);
    }
  }, []);

  useEffect(() => {
    if (state.status !== 'authenticated') return;
    let active = true;
    biometricPromptShownRef.current = false;

    const loadBiometricState = async () => {
      const [hasHardware, isEnrolled, supportedTypes, stored] = await Promise.all([
        LocalAuthentication.hasHardwareAsync(),
        LocalAuthentication.isEnrolledAsync(),
        LocalAuthentication.supportedAuthenticationTypesAsync(),
        AsyncStorage.getItem(BIOMETRIC_PREF_KEY),
      ]);
      if (!active) return;

      const available = hasHardware && isEnrolled && supportedTypes.length > 0;
      setBiometricAvailable(available);
      setBiometricLabel(getBiometricLabel(supportedTypes));

      const enabled = stored === 'true' && available;
      setBiometricEnabled(enabled);
      setLocked(enabled);
      setBiometricReady(true);

      if (stored === null && available && !biometricPromptShownRef.current) {
        biometricPromptShownRef.current = true;
        Alert.alert(
          'Enable biometric unlock',
          `Use ${getBiometricLabel(supportedTypes)} to unlock the app on launch and app return?`,
          [
            {
              text: 'Not now',
              style: 'cancel',
              onPress: () => {
                void AsyncStorage.setItem(BIOMETRIC_PREF_KEY, 'false');
                setBiometricEnabled(false);
                setLocked(false);
              },
            },
            {
              text: 'Enable',
              onPress: () => {
                void AsyncStorage.setItem(BIOMETRIC_PREF_KEY, 'true');
                setBiometricEnabled(true);
                setLocked(true);
              },
            },
          ],
        );
      }
    };

    void loadBiometricState();

    return () => {
      active = false;
    };
  }, [state.status]);

  useEffect(() => {
    if (!biometricReady || !biometricEnabled || !locked) return;
    if (unlocking) return;
    void requestUnlock();
  }, [biometricReady, biometricEnabled, locked, unlocking, requestUnlock]);

  useEffect(() => {
    if (!biometricReady) return;
    const sub = AppState.addEventListener('change', (nextState) => {
      const previousState = appStateRef.current;
      if (nextState === 'background' || nextState === 'inactive') {
        backgroundAtRef.current = Date.now();
      } else if (nextState === 'active' && previousState !== 'active' && biometricEnabled) {
        const elapsedMs = backgroundAtRef.current ? Date.now() - backgroundAtRef.current : 0;
        if (elapsedMs >= RELOCK_AFTER_MS) {
          setLocked(true);
        }
      }
      appStateRef.current = nextState;
    });

    return () => sub.remove();
  }, [biometricEnabled, biometricReady]);

  const tabLabel = useMemo(
    () => ({
      upload: 'Upload',
      settings: 'Settings',
    }),
    [],
  );

  if (state.status !== 'authenticated') return null;

  if (!biometricReady) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator size="small" color="#4F46E5" />
      </View>
    );
  }

  if (biometricEnabled && locked) {
    return (
      <View style={styles.lockedRoot}>
        <Text style={styles.lockedTitle}>App Locked</Text>
        <Text style={styles.lockedSubtitle}>
          Unlock with {biometricLabel} or your device passcode.
        </Text>
        <TouchableOpacity
          style={[styles.unlockButton, unlocking && styles.unlockButtonDisabled]}
          onPress={() => {
            void requestUnlock();
          }}
          disabled={unlocking}
        >
          {unlocking ? (
            <ActivityIndicator color="#FFFFFF" />
          ) : (
            <Text style={styles.unlockButtonText}>Unlock</Text>
          )}
        </TouchableOpacity>
        <TouchableOpacity
          style={styles.lockedSignOutButton}
          onPress={() => {
            void signOut();
          }}
        >
          <Text style={styles.lockedSignOutText}>Sign Out</Text>
        </TouchableOpacity>
      </View>
    );
  }

  return (
    <View style={styles.authRoot}>
      <View style={styles.screen}>
        {tab === 'upload' ? (
          <UploadScreen tenants={state.tenants} tenant={state.tenant} />
        ) : (
          <SettingsScreen
            biometricAvailable={biometricAvailable}
            biometricEnabled={biometricEnabled}
            biometricLabel={biometricLabel}
            onToggleBiometric={updateBiometricEnabled}
          />
        )}
      </View>

      <View style={styles.tabBar}>
        {(['upload', 'settings'] as const).map((item) => {
          const selected = tab === item;
          return (
            <TouchableOpacity
              key={item}
              style={styles.tabButton}
              onPress={() => setTab(item)}
              activeOpacity={0.8}
            >
              <Text style={[styles.tabText, selected && styles.tabTextSelected]}>
                {tabLabel[item]}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  );
}

function RootNavigator() {
  const { state } = useAuth();

  useEffect(() => {
    if (state.status !== 'loading') {
      SplashScreen.hideAsync();
    }
  }, [state.status]);

  if (state.status === 'loading') {
    return null;
  }

  if (state.status === 'unauthenticated') {
    return <LoginScreen />;
  }

  return <AuthenticatedTabs />;
}

export default function App() {
  return (
    <AuthProvider>
      <StatusBar style="auto" />
      <RootNavigator />
    </AuthProvider>
  );
}

const styles = StyleSheet.create({
  authRoot: {
    flex: 1,
    backgroundColor: '#F5F7FA',
  },
  screen: {
    flex: 1,
  },
  tabBar: {
    flexDirection: 'row',
    borderTopWidth: 1,
    borderTopColor: '#E5E7EB',
    backgroundColor: '#FFFFFF',
    paddingBottom: 10,
    paddingTop: 6,
  },
  tabButton: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
  },
  tabText: {
    fontSize: 14,
    color: '#6B7280',
    fontWeight: '500',
  },
  tabTextSelected: {
    color: '#4F46E5',
    fontWeight: '700',
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#F5F7FA',
  },
  lockedRoot: {
    flex: 1,
    backgroundColor: '#F5F7FA',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 28,
  },
  lockedTitle: {
    fontSize: 26,
    fontWeight: '700',
    color: '#1A1A2E',
    marginBottom: 10,
  },
  lockedSubtitle: {
    fontSize: 15,
    color: '#6B7280',
    textAlign: 'center',
    marginBottom: 22,
  },
  unlockButton: {
    minWidth: 180,
    backgroundColor: '#4F46E5',
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: 'center',
  },
  unlockButtonDisabled: {
    opacity: 0.7,
  },
  unlockButtonText: {
    color: '#FFFFFF',
    fontWeight: '700',
    fontSize: 16,
  },
  lockedSignOutButton: {
    marginTop: 14,
    paddingVertical: 8,
    paddingHorizontal: 12,
  },
  lockedSignOutText: {
    color: '#6B7280',
    fontSize: 14,
  },
});
