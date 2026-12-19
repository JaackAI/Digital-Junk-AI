import React, { useEffect, useState } from 'react';
import { Platform, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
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
import { ApiError } from '@/services/api/client';
import { MobileApi } from '@/services/api/mobileApi';
import type { CapabilitiesResponse } from '@/services/api/types';
import {
  clearToken,
  hasStoredToken,
  isTokenStorageAvailable,
  readToken,
  saveToken,
} from '@/services/auth/tokenStorage';

type ConnectionState =
  | { kind: 'idle' }
  | { kind: 'not_configured' }
  | { kind: 'connecting' }
  | { kind: 'authenticated'; version: string; capabilities: CapabilitiesResponse }
  | { kind: 'auth_failed'; message: string }
  | { kind: 'unreachable'; message: string }
  | { kind: 'server_error'; message: string }
  | { kind: 'invalid_url'; message: string };

function validateBackendUrl(
  raw: string
): { ok: true; normalized: string } | { ok: false; message: string } {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, message: 'Enter a backend URL first.' };
  }

  const match = /^(https?):\/\/([^/\s?#]+)([/?#]\S*)?$/i.exec(trimmed);
  if (!match || match[2].length === 0) {
    return {
      ok: false,
      message: 'Use a full URL beginning with http:// or https://.',
    };
  }

  // Strip duplicate trailing slashes without altering the rest of the URL.
  const normalized = trimmed.replace(/\/+$/, '');
  return { ok: true, normalized };
}

function isLoopbackUrl(raw: string): boolean {
  const match = /^https?:\/\/([^/:?#]+)/i.exec(raw.trim());
  if (!match) {
    return false;
  }
  const host = match[1].toLowerCase();
  return host === 'localhost' || host === '127.0.0.1';
}

function connectionFromError(error: unknown): ConnectionState {
  if (error instanceof ApiError) {
    if (error.isAuthError) {
      return {
        kind: 'auth_failed',
        message: error.message || 'The token was rejected by the backend.',
      };
    }
    if (error.isNetworkError) {
      return {
        kind: 'unreachable',
        message:
          'The backend did not respond. Check the URL and that the server is running.',
      };
    }
    if (error.status >= 500) {
      return { kind: 'server_error', message: error.message };
    }
    return { kind: 'server_error', message: error.message };
  }

  return {
    kind: 'unreachable',
    message: 'Unable to reach the backend.',
  };
}

const CONNECTION_TAG: Record<
  ConnectionState['kind'],
  { label: string; tone: 'neutral' | 'accent' | 'success' | 'warning' | 'danger' }
> = {
  idle: { label: 'NOT TESTED', tone: 'neutral' },
  not_configured: { label: 'NOT CONFIGURED', tone: 'neutral' },
  connecting: { label: 'CONNECTING', tone: 'accent' },
  authenticated: { label: 'AUTHENTICATED', tone: 'success' },
  auth_failed: { label: 'AUTH FAILED', tone: 'danger' },
  unreachable: { label: 'UNREACHABLE', tone: 'warning' },
  server_error: { label: 'SERVER ERROR', tone: 'danger' },
  invalid_url: { label: 'INVALID URL', tone: 'warning' },
};

function connectionMessage(state: ConnectionState): string {
  switch (state.kind) {
    case 'idle':
      return 'Run a test to verify the backend and your token.';
    case 'not_configured':
      return 'Enter a backend URL to run a connection test.';
    case 'connecting':
      return 'Contacting /api/health, then /api/capabilities…';
    case 'authenticated':
      return `Reachable and authenticated (API v${state.version}).`;
    case 'auth_failed':
      return state.message;
    case 'unreachable':
      return state.message;
    case 'server_error':
      return state.message;
    case 'invalid_url':
      return state.message;
  }
}

export default function SettingsScreen() {
  const theme = useTheme();
  const { settings, hydrated, update, reset } = useSettings();
  const [urlDraft, setUrlDraft] = useState<string | null>(null);
  const urlValue = urlDraft ?? settings.backendUrl;

  const [urlError, setUrlError] = useState<string | null>(null);

  const [tokenDraft, setTokenDraft] = useState('');
  const [tokenConfigured, setTokenConfigured] = useState<boolean | null>(null);
  const [tokenStorageReady, setTokenStorageReady] = useState<boolean | null>(null);
  const [tokenBusy, setTokenBusy] = useState(false);
  const [tokenMessage, setTokenMessage] = useState<string | null>(null);
  const [tokenMessageIsError, setTokenMessageIsError] = useState(false);

  const [connection, setConnection] = useState<ConnectionState>({ kind: 'idle' });

  useEffect(() => {
    let active = true;

    Promise.all([isTokenStorageAvailable(), hasStoredToken()]).then(
      ([available, hasToken]) => {
        if (!active) {
          return;
        }
        setTokenStorageReady(available);
        setTokenConfigured(hasToken);
      }
    );

    return () => {
      active = false;
    };
  }, []);

  const backendReady = settings.backendEnabled && settings.backendUrl.trim().length > 0;
  const showAndroidHint = Platform.OS === 'android' && isLoopbackUrl(urlValue);

  const handleSaveUrl = () => {
    const parsed = validateBackendUrl(urlValue);
    if (!parsed.ok) {
      setUrlError(parsed.message);
      return;
    }

    setUrlError(null);
    void update({ backendUrl: parsed.normalized });
    setUrlDraft(null);
  };

  const handleSaveToken = async () => {
    if (tokenDraft.trim().length === 0) {
      setTokenMessage('Enter a token before saving.');
      setTokenMessageIsError(true);
      return;
    }

    setTokenBusy(true);
    const result = await saveToken(tokenDraft);
    setTokenBusy(false);

    if (result.ok) {
      // Never keep the token in component state after saving.
      setTokenDraft('');
      setTokenConfigured(true);
      setTokenMessage('Token saved to secure storage.');
      setTokenMessageIsError(false);
      setConnection({ kind: 'idle' });
      return;
    }

    setTokenMessage(
      result.reason === 'unavailable'
        ? 'Secure storage is unavailable on this platform, so the token was not saved.'
        : 'The token could not be saved securely. Try again.'
    );
    setTokenMessageIsError(true);
  };

  const handleClearToken = async () => {
    setTokenBusy(true);
    const result = await clearToken();
    setTokenBusy(false);

    if (result.ok) {
      setTokenDraft('');
      setTokenConfigured(false);
      setTokenMessage('Token cleared from secure storage.');
      setTokenMessageIsError(false);
      setConnection({ kind: 'idle' });
      return;
    }

    setTokenMessage(
      result.reason === 'unavailable'
        ? 'Secure storage is unavailable on this platform.'
        : 'The token could not be cleared. Try again.'
    );
    setTokenMessageIsError(true);
  };

  const handleTestConnection = async () => {
    const parsed = validateBackendUrl(urlValue);
    if (!parsed.ok) {
      setConnection(
        parsed.message === 'Enter a backend URL first.'
          ? { kind: 'not_configured' }
          : { kind: 'invalid_url', message: parsed.message }
      );
      return;
    }

    setConnection({ kind: 'connecting' });

    // Read straight from secure storage; the value is never put in state.
    const token = await readToken();
    const api = MobileApi.fromOptions({
      baseUrl: parsed.normalized,
      token,
      timeoutMs: 10_000,
    });

    let health;
    try {
      health = await api.health();
    } catch (error) {
      setConnection(connectionFromError(error));
      return;
    }

    if (!token) {
      // Reachability alone is not authentication.
      setConnection({
        kind: 'auth_failed',
        message:
          'Backend reachable, but no token is configured. Save a token to authenticate.',
      });
      return;
    }

    try {
      const capabilities = await api.capabilities();
      setConnection({
        kind: 'authenticated',
        version: health.version,
        capabilities,
      });
    } catch (error) {
      setConnection(connectionFromError(error));
    }
  };

  const tag = CONNECTION_TAG[connection.kind];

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
            onChangeText={(value) => {
              setUrlDraft(value);
              setUrlError(null);
            }}
            placeholder="http://127.0.0.1:8000"
            placeholderTextColor={theme.colors.textMuted}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            style={[theme.typography.body, styles.input, { color: theme.colors.text }]}
            testID="settings-backend-url"
          />
        </View>

        {urlError ? (
          <Text
            style={[theme.typography.caption, { color: theme.colors.danger, marginTop: 8 }]}
            testID="settings-url-error"
          >
            {urlError}
          </Text>
        ) : null}

        {showAndroidHint ? (
          <Text style={[theme.typography.caption, { color: theme.colors.textMuted, marginTop: 8 }]}>
            Android emulator: use http://10.0.2.2:PORT to reach your computer&apos;s localhost.
          </Text>
        ) : null}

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
          onPress={handleSaveUrl}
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
                : 'Enable the backend and save a URL to leave sample-data mode.'
              : 'Loading preferences…'}
          </Text>
        </View>
      </Card>

      <SectionHeader
        title="Authentication"
        subtitle="Bearer token stored in the device secure store"
      />

      <Card>
        <Text style={[theme.typography.caption, { color: theme.colors.textSecondary }]}>
          This is a single backend-wide token, not a per-user account. Anyone who possesses it can
          access this server&apos;s protected data and operations, so keep it private.
        </Text>

        <View
          style={[
            styles.inputWrap,
            {
              backgroundColor: theme.colors.surfaceMuted,
              borderColor: theme.colors.border,
              borderRadius: theme.radius.md,
              marginTop: 14,
            },
          ]}
        >
          <MaterialCommunityIcons name="key-variant" size={18} color={theme.colors.textMuted} />
          <TextInput
            value={tokenDraft}
            onChangeText={setTokenDraft}
            placeholder="Paste bearer token"
            placeholderTextColor={theme.colors.textMuted}
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
            style={[theme.typography.body, styles.input, { color: theme.colors.text }]}
            testID="settings-token-input"
          />
        </View>

        <View style={styles.buttonRow}>
          <AppButton
            label="Save token"
            icon="shield-key-outline"
            variant="secondary"
            onPress={() => {
              void handleSaveToken();
            }}
            disabled={tokenBusy || tokenStorageReady === false}
            loading={tokenBusy}
            style={styles.buttonHalf}
            testID="settings-save-token"
          />
          <AppButton
            label="Clear token"
            icon="delete-outline"
            variant="ghost"
            onPress={() => {
              void handleClearToken();
            }}
            disabled={tokenBusy || tokenConfigured === false}
            style={styles.buttonHalf}
            testID="settings-clear-token"
          />
        </View>

        <View style={styles.statusRow}>
          <Tag
            label={
              tokenConfigured === null
                ? 'CHECKING'
                : tokenConfigured
                  ? 'TOKEN CONFIGURED'
                  : 'NO TOKEN'
            }
            tone={tokenConfigured ? 'success' : 'neutral'}
          />
          <Text style={[theme.typography.micro, { color: theme.colors.textMuted, flex: 1 }]}>
            {tokenStorageReady === false
              ? 'Secure storage is unavailable on this platform; the token cannot be stored.'
              : 'The saved token is never shown again after saving.'}
          </Text>
        </View>

        {tokenMessage ? (
          <Text
            style={[
              theme.typography.caption,
              {
                color: tokenMessageIsError ? theme.colors.danger : theme.colors.success,
                marginTop: 10,
              },
            ]}
            testID="settings-token-message"
          >
            {tokenMessage}
          </Text>
        ) : null}
      </Card>

      <SectionHeader
        title="Connection test"
        subtitle="Checks /api/health, then authenticated /api/capabilities"
      />

      <Card>
        <View style={styles.statusRow}>
          <Tag label={tag.label} tone={tag.tone} />
          <Text
            style={[theme.typography.micro, { color: theme.colors.textMuted, flex: 1 }]}
            testID="settings-connection-status"
          >
            {connectionMessage(connection)}
          </Text>
        </View>

        {connection.kind === 'authenticated' ? (
          <Text style={[theme.typography.caption, { color: theme.colors.textSecondary, marginTop: 12 }]}>
            {`Text extraction: ${connection.capabilities.textExtraction ? 'available' : 'unavailable'} · `}
            {`Mobile near-duplicates: ${
              connection.capabilities.mobile.nearDuplicates.available ? 'available' : 'unavailable'
            } · `}
            {`Content upload: ${connection.capabilities.mobile.contentUpload.replace(/_/g, ' ')}`}
          </Text>
        ) : null}

        <AppButton
          label="Test connection"
          icon="lan-connect"
          variant="secondary"
          fullWidth
          onPress={() => {
            void handleTestConnection();
          }}
          loading={connection.kind === 'connecting'}
          disabled={connection.kind === 'connecting'}
          style={{ marginTop: 16 }}
          testID="settings-test-connection"
        />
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
  buttonRow: {
    flexDirection: 'row',
    gap: 12,
    marginTop: 14,
  },
  buttonHalf: {
    flex: 1,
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
