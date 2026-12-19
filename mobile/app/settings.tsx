import React, { useState } from 'react';
import { StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import { MaterialCommunityIcons } from '@expo/vector-icons';

import { AppButton } from '@/components/AppButton';
import { Card } from '@/components/Card';
import { Screen } from '@/components/Screen';
import { SectionHeader } from '@/components/SectionHeader';
import { Tag } from '@/components/Tag';
import { TopBar } from '@/components/TopBar';
import { useSettings } from '@/hooks/useSettings';
import { useTheme } from '@/hooks/useTheme';

export default function SettingsScreen() {
  const theme = useTheme();
  const { settings, hydrated, update, reset } = useSettings();
  const [urlDraft, setUrlDraft] = useState<string | null>(null);
  const urlValue = urlDraft ?? settings.backendUrl;

  const backendReady = settings.backendEnabled && settings.backendUrl.trim().length > 0;

  return (
    <Screen testID="settings-screen">
      <TopBar
        title="Settings"
        subtitle="Preferences and backend connection"
        showBack
        onBack={() => router.back()}
      />

      <SectionHeader title="Backend" subtitle="Connect the mobile client to the Python backend" />

      <Card>
        <View
          style={[
            styles.inputWrap,
            {
              backgroundColor: theme.colors.surfaceMuted,
              borderColor: theme.colors.border,
              borderRadius: theme.radius.md,
            },
          ]}
        >
          <MaterialCommunityIcons name="server-network-outline" size={18} color={theme.colors.textMuted} />
          <TextInput
            value={urlValue}
            onChangeText={setUrlDraft}
            placeholder="http://127.0.0.1:8000"
            placeholderTextColor={theme.colors.textMuted}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            style={[theme.typography.body, styles.input, { color: theme.colors.text }]}
            testID="settings-backend-url"
          />
        </View>

        <View style={styles.switchRow}>
          <View style={styles.switchText}>
            <Text style={[theme.typography.bodyStrong, { color: theme.colors.text }]}>
              Enable backend requests
            </Text>
            <Text style={[theme.typography.caption, { color: theme.colors.textMuted, marginTop: 2 }]}>
              When off, the app stays in sample-data mode.
            </Text>
          </View>
          <Switch
            value={settings.backendEnabled}
            onValueChange={(value) => update({ backendEnabled: value })}
            trackColor={{ false: theme.colors.surfaceMuted, true: theme.colors.accentStrong }}
            thumbColor={settings.backendEnabled ? theme.colors.accent : theme.colors.textMuted}
            accessibilityLabel="Enable backend requests"
          />
        </View>

        <AppButton
          label="Save backend URL"
          icon="content-save-outline"
          variant="secondary"
          fullWidth
          onPress={() => {
            void update({ backendUrl: urlValue.trim() });
            setUrlDraft(null);
          }}
          style={{ marginTop: 16 }}
          testID="settings-save-url"
        />

        <View style={styles.statusRow}>
          <Tag
            label={backendReady ? 'CONNECTED MODE' : 'SAMPLE DATA MODE'}
            tone={backendReady ? 'accent' : 'neutral'}
          />
          <Text style={[theme.typography.micro, { color: theme.colors.textMuted, flex: 1 }]}>
            {hydrated
              ? backendReady
                ? 'Requests will be sent to the configured URL.'
                : 'The Python backend has no JSON API yet.'
              : 'Loading preferences…'}
          </Text>
        </View>
      </Card>

      <SectionHeader title="Preferences" />

      <Card padded={false}>
        <PreferenceRow
          icon="vibrate"
          label="Haptic feedback"
          caption="Short confirmation on primary actions"
          value={settings.hapticsEnabled}
          onValueChange={(value) => update({ hapticsEnabled: value })}
        />
        <PreferenceRow
          icon="chart-arc"
          label="Usage analytics"
          caption="Off by default — no data leaves the device"
          value={settings.analyticsEnabled}
          onValueChange={(value) => update({ analyticsEnabled: value })}
          last
        />
      </Card>

      <SectionHeader title="About" />

      <Card>
        <View style={styles.aboutRow}>
          <MaterialCommunityIcons name="broom" size={22} color={theme.colors.accent} />
          <View style={styles.aboutText}>
            <Text style={[theme.typography.bodyStrong, { color: theme.colors.text }]}>
              Digital Junk AI
            </Text>
            <Text style={[theme.typography.caption, { color: theme.colors.textMuted, marginTop: 2 }]}>
              Your AI-powered digital decluttering assistant.
            </Text>
          </View>
        </View>

        <Text style={[theme.typography.caption, { color: theme.colors.textMuted, marginTop: 14 }]}>
          This client never deletes files. It reports what is duplicated so you can decide what to
          remove yourself.
        </Text>

        <AppButton
          label="Reset preferences"
          variant="danger"
          fullWidth
          onPress={() => {
            void reset();
          }}
          style={{ marginTop: 16 }}
          testID="settings-reset"
        />
      </Card>
    </Screen>
  );
}

interface PreferenceRowProps {
  icon: React.ComponentProps<typeof MaterialCommunityIcons>['name'];
  label: string;
  caption: string;
  value: boolean;
  onValueChange: (value: boolean) => void;
  last?: boolean;
}

function PreferenceRow({ icon, label, caption, value, onValueChange, last }: PreferenceRowProps) {
  const theme = useTheme();

  return (
    <View
      style={[
        styles.preferenceRow,
        {
          borderBottomWidth: last ? 0 : 1,
          borderBottomColor: theme.colors.border,
          padding: theme.spacing.md,
        },
      ]}
    >
      <View
        style={[
          styles.preferenceIcon,
          {
            backgroundColor: theme.colors.surfaceMuted,
            borderRadius: theme.radius.sm,
          },
        ]}
      >
        <MaterialCommunityIcons name={icon} size={18} color={theme.colors.textSecondary} />
      </View>

      <View style={styles.preferenceText}>
        <Text style={[theme.typography.bodyStrong, { color: theme.colors.text }]}>{label}</Text>
        <Text style={[theme.typography.caption, { color: theme.colors.textMuted, marginTop: 2 }]}>
          {caption}
        </Text>
      </View>

      <Switch
        value={value}
        onValueChange={onValueChange}
        trackColor={{ false: theme.colors.surfaceMuted, true: theme.colors.accentStrong }}
        thumbColor={value ? theme.colors.accent : theme.colors.textMuted}
        accessibilityLabel={label}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  inputWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  input: {
    flex: 1,
    padding: 0,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginTop: 18,
  },
  switchText: {
    flex: 1,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 16,
  },
  preferenceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  preferenceIcon: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  preferenceText: {
    flex: 1,
  },
  aboutRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  aboutText: {
    flex: 1,
  },
});
