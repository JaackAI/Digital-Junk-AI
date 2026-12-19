import React, { useEffect, useRef, useState } from 'react';
import {
  Pressable,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';

import { AppButton } from '@/components/AppButton';
import { Card } from '@/components/Card';
import { ProgressBar } from '@/components/ProgressBar';
import { Screen } from '@/components/Screen';
import { SectionHeader } from '@/components/SectionHeader';
import { Tag } from '@/components/Tag';
import { TopBar } from '@/components/TopBar';
import { useHaptics } from '@/hooks/useHaptics';
import { useSettings } from '@/hooks/useSettings';
import { useTheme } from '@/hooks/useTheme';

type DepthOption = 'quick' | 'standard' | 'deep';

const DEPTH_OPTIONS: { key: DepthOption; label: string; caption: string }[] = [
  { key: 'quick', label: 'Quick', caption: 'Names and sizes only' },
  { key: 'standard', label: 'Standard', caption: 'Adds hashing and metadata' },
  { key: 'deep', label: 'Deep', caption: 'Adds perceptual hashes and content extraction' },
];

const PHASES = ['scanning', 'hashing', 'extracting', 'indexing'] as const;

export default function ScannerScreen() {
  const theme = useTheme();
  const haptics = useHaptics();
  const { settings } = useSettings();

  const [directory, setDirectory] = useState('');
  const [depth, setDepth] = useState<DepthOption>(settings.defaultScanDepth);
  const [includeHidden, setIncludeHidden] = useState(false);
  const [includeSystem, setIncludeSystem] = useState(false);
  const [perceptualHashes, setPerceptualHashes] = useState(true);
  const [extractContent, setExtractContent] = useState(false);

  const [previewing, setPreviewing] = useState(false);
  const [progress, setProgress] = useState(0);
  const [phaseIndex, setPhaseIndex] = useState(0);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const elapsed = useRef(0);

  useEffect(
    () => () => {
      if (timer.current) {
        clearInterval(timer.current);
      }
    },
    []
  );

  const backendReady = settings.backendEnabled && settings.backendUrl.trim().length > 0;

  const stopTimer = () => {
    if (timer.current) {
      clearInterval(timer.current);
      timer.current = null;
    }
  };

  const startPreview = () => {
    stopTimer();
    setPreviewing(true);
    setProgress(0);
    setPhaseIndex(0);
    elapsed.current = 0;
    haptics.impact();

    timer.current = setInterval(() => {
      elapsed.current = Math.min(elapsed.current + 0.02 + Math.random() * 0.03, 1);
      const next = elapsed.current;

      setProgress(next);
      setPhaseIndex(Math.min(Math.floor(next * PHASES.length), PHASES.length - 1));

      if (next >= 1) {
        stopTimer();
        setPreviewing(false);
        haptics.notify();
      }
    }, 120);
  };

  const canStart = directory.trim().length > 0 && !previewing;

  return (
    <Screen testID="scanner-screen">
      <TopBar
        title="Smart Scanner"
        subtitle="Index a directory and build a storage profile"
      />

      <Card
        title="Target directory"
        subtitle="Absolute path on the machine running the backend"
      >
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
          <MaterialCommunityIcons name="folder-search-outline" size={18} color={theme.colors.textMuted} />
          <TextInput
            value={directory}
            onChangeText={setDirectory}
            placeholder="/Users/you/Downloads"
            placeholderTextColor={theme.colors.textMuted}
            autoCapitalize="none"
            autoCorrect={false}
            style={[theme.typography.body, styles.input, { color: theme.colors.text }]}
            testID="scanner-directory-input"
          />
        </View>

        <Text style={[theme.typography.micro, { color: theme.colors.textMuted, marginTop: 14, marginBottom: 8 }]}>
          SCAN DEPTH
        </Text>

        <View style={styles.depthRow}>
          {DEPTH_OPTIONS.map((option) => {
            const selected = depth === option.key;
            return (
              <Pressable
                key={option.key}
                onPress={() => setDepth(option.key)}
                accessibilityRole="radio"
                accessibilityState={{ selected }}
                style={[
                  styles.depthOption,
                  {
                    backgroundColor: selected ? theme.colors.accentSoft : theme.colors.surfaceMuted,
                    borderColor: selected ? theme.colors.accentStrong : theme.colors.border,
                    borderRadius: theme.radius.md,
                  },
                ]}
              >
                <Text
                  style={[
                    theme.typography.bodyStrong,
                    { color: selected ? theme.colors.accent : theme.colors.textSecondary },
                  ]}
                >
                  {option.label}
                </Text>
                <Text
                  style={[
                    theme.typography.micro,
                    { color: theme.colors.textMuted, marginTop: 4, lineHeight: 14 },
                  ]}
                >
                  {option.caption}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </Card>

      <SectionHeader title="Options" />

      <Card padded={false}>
        <OptionRow
          icon="eye-off-outline"
          label="Include hidden files"
          caption="Files starting with a dot"
          value={includeHidden}
          onValueChange={setIncludeHidden}
        />
        <OptionRow
          icon="cog-outline"
          label="Include system files"
          caption="OS and application resources"
          value={includeSystem}
          onValueChange={setIncludeSystem}
        />
        <OptionRow
          icon="image-multiple-outline"
          label="Perceptual hashing"
          caption="Detects visually similar images"
          value={perceptualHashes}
          onValueChange={setPerceptualHashes}
        />
        <OptionRow
          icon="file-document-outline"
          label="Extract content"
          caption="Reads text from documents (slower)"
          value={extractContent}
          onValueChange={setExtractContent}
          last
        />
      </Card>

      {previewing || progress >= 1 ? (
        <Card title="Progress" subtitle="Interface preview">
          <ProgressBar
            value={progress}
            label={`Phase: ${PHASES[phaseIndex]}`}
            color={theme.colors.accent}
          />
          <View style={styles.phaseRow}>
            {PHASES.map((phase, index) => (
              <Tag
                key={phase}
                label={phase.toUpperCase()}
                tone={index <= phaseIndex ? 'accent' : 'neutral'}
              />
            ))}
          </View>
        </Card>
      ) : null}

      <Card>
        {backendReady ? (
          <>
            <Text style={[theme.typography.body, { color: theme.colors.textSecondary }]}>
              A scan request will be sent to the configured backend
              ({settings.backendUrl}).
            </Text>
            <AppButton
              label="Start scan"
              icon="radar"
              size="lg"
              fullWidth
              disabled={!canStart}
              onPress={startPreview}
              style={{ marginTop: 16 }}
              testID="scanner-start"
            />
          </>
        ) : (
          <>
            <View style={styles.noticeRow}>
              <MaterialCommunityIcons name="lan-disconnect" size={18} color={theme.colors.warning} />
              <Text style={[theme.typography.caption, { color: theme.colors.warning, flex: 1, marginLeft: 8 }]}>
                No backend connected. The Python backend still exposes a Streamlit UI and no JSON API,
                so a real scan cannot be started yet.
              </Text>
            </View>

            <AppButton
              label="Preview interface"
              variant="secondary"
              size="lg"
              fullWidth
              disabled={!canStart}
              onPress={startPreview}
              style={{ marginTop: 16 }}
              testID="scanner-preview"
            />

            <Text
              style={[
                theme.typography.micro,
                { color: theme.colors.textMuted, marginTop: 10, textAlign: 'center' },
              ]}
            >
              Runs the interface animation only — no files are read and no results are stored.
            </Text>
          </>
        )}
      </Card>
    </Screen>
  );
}

interface OptionRowProps {
  icon: React.ComponentProps<typeof MaterialCommunityIcons>['name'];
  label: string;
  caption: string;
  value: boolean;
  onValueChange: (value: boolean) => void;
  last?: boolean;
}

function OptionRow({ icon, label, caption, value, onValueChange, last }: OptionRowProps) {
  const theme = useTheme();

  return (
    <View
      style={[
        styles.optionRow,
        {
          borderBottomWidth: last ? 0 : 1,
          borderBottomColor: theme.colors.border,
          padding: theme.spacing.md,
        },
      ]}
    >
      <View
        style={[
          styles.optionIcon,
          {
            backgroundColor: theme.colors.surfaceMuted,
            borderRadius: theme.radius.sm,
          },
        ]}
      >
        <MaterialCommunityIcons name={icon} size={18} color={theme.colors.textSecondary} />
      </View>

      <View style={styles.optionText}>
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
  depthRow: {
    flexDirection: 'row',
    gap: 8,
  },
  depthOption: {
    flex: 1,
    borderWidth: 1,
    padding: 12,
  },
  optionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  optionIcon: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  optionText: {
    flex: 1,
  },
  noticeRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  phaseRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 12,
  },
});
