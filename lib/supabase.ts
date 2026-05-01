import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL!;
const supabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY!;

// SecureStore has a 2048-byte limit per value.
// Large tokens (e.g. JWTs) are stored in AsyncStorage with only
// the lookup key stored in SecureStore.
const SECURE_STORE_KEY_PREFIX = 'supabase_key_ref_';

const ExpoSecureStoreAdapter = {
  getItem: async (key: string): Promise<string | null> => {
    try {
      const refKey = await SecureStore.getItemAsync(SECURE_STORE_KEY_PREFIX + key);
      if (refKey) {
        // value was too large and is stored in AsyncStorage
        return await AsyncStorage.getItem(refKey);
      }
      // try direct SecureStore value
      return await SecureStore.getItemAsync(key);
    } catch {
      return await AsyncStorage.getItem(key);
    }
  },

  setItem: async (key: string, value: string): Promise<void> => {
    try {
      if (value.length > 2048) {
        const asyncKey = `supabase_large_${key}`;
        await AsyncStorage.setItem(asyncKey, value);
        await SecureStore.setItemAsync(SECURE_STORE_KEY_PREFIX + key, asyncKey);
      } else {
        await SecureStore.setItemAsync(key, value);
      }
    } catch {
      await AsyncStorage.setItem(key, value);
    }
  },

  removeItem: async (key: string): Promise<void> => {
    try {
      const refKey = await SecureStore.getItemAsync(SECURE_STORE_KEY_PREFIX + key);
      if (refKey) {
        await AsyncStorage.removeItem(refKey);
        await SecureStore.deleteItemAsync(SECURE_STORE_KEY_PREFIX + key);
      } else {
        await SecureStore.deleteItemAsync(key);
      }
    } catch {
      await AsyncStorage.removeItem(key);
    }
  },
};

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    storage: ExpoSecureStoreAdapter,
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false,
  },
});
