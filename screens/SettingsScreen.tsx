import React, { useState } from 'react';
import { ActivityIndicator, Alert, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { useAuth } from '../context/AuthContext';

type Props = {
  biometricAvailable: boolean;
  biometricEnabled: boolean;
  biometricLabel: string;
  onToggleBiometric: (enabled: boolean) => Promise<void>;
};

export default function SettingsScreen({
  biometricAvailable,
  biometricEnabled,
  biometricLabel,
  onToggleBiometric,
}: Props) {
  const { signOut } = useAuth();
  const [saving, setSaving] = useState(false);

  const toggleBiometric = async (next: boolean) => {
    if (!biometricAvailable && next) {
      Alert.alert(
        'Unavailable',
        `${biometricLabel} is not available. Enable a device passcode and enroll biometrics first.`,
      );
      return;
    }

    setSaving(true);
    try {
      await onToggleBiometric(next);
    } finally {
      setSaving(false);
    }
  };

  return (
    <View style={styles.root}>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.title}>Settings</Text>
        <Text style={styles.description}>
          Manage app lock preferences. Biometric unlock protects your existing session.
        </Text>

        <View style={styles.card}>
          <View style={styles.row}>
            <View style={styles.textBlock}>
              <Text style={styles.itemTitle}>Use {biometricLabel}</Text>
              <Text style={styles.itemSubtitle}>
                Ask for biometric unlock at launch and after returning to the app.
              </Text>
            </View>
            {saving ? (
              <ActivityIndicator size="small" color="#4F46E5" />
            ) : (
              <Switch
                value={biometricEnabled}
                onValueChange={(value) => {
                  void toggleBiometric(value);
                }}
                disabled={saving}
              />
            )}
          </View>

          {!biometricAvailable ? (
            <Text style={styles.warning}>
              This device does not currently allow biometric unlock for this app.
            </Text>
          ) : null}
        </View>

        <View style={styles.card}>
          <Text style={styles.itemTitle}>Account</Text>
          <Text
            style={styles.signOut}
            onPress={() => {
              void signOut();
            }}
          >
            Sign Out
          </Text>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#F5F7FA',
  },
  content: {
    padding: 20,
    paddingTop: 60,
    paddingBottom: 40,
  },
  title: {
    fontSize: 26,
    fontWeight: '700',
    color: '#1A1A2E',
  },
  description: {
    marginTop: 8,
    fontSize: 14,
    color: '#6B7280',
    lineHeight: 20,
    marginBottom: 18,
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E5E7EB',
    padding: 16,
    marginBottom: 12,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  textBlock: {
    flex: 1,
    marginRight: 12,
  },
  itemTitle: {
    fontSize: 16,
    fontWeight: '600',
    color: '#1F2937',
  },
  itemSubtitle: {
    fontSize: 13,
    color: '#6B7280',
    marginTop: 4,
    lineHeight: 18,
  },
  warning: {
    marginTop: 12,
    fontSize: 12,
    color: '#B45309',
  },
  signOut: {
    marginTop: 10,
    fontSize: 15,
    fontWeight: '600',
    color: '#DC2626',
  },
});
