import React from 'react';
import {
  ScrollView,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useTheme } from '@/hooks/useTheme';

export interface ScreenProps {
  children: React.ReactNode;
  /** Optional scroll behaviour; disable for screens that own their list. */
  scroll?: boolean;
  /** Extra padding at the bottom to clear the tab bar / floating button. */
  bottomInset?: number;
  contentContainerStyle?: StyleProp<ViewStyle>;
  testID?: string;
}

/**
 * Root screen container: gradient background, safe-area handling and the
 * standard content rhythm used by every page.
 */
export function Screen({
  children,
  scroll = true,
  bottomInset = 0,
  contentContainerStyle,
  testID,
}: ScreenProps) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();

  const body = (
    <View
      style={[
        styles.content,
        {
          paddingBottom: bottomInset + insets.bottom + theme.spacing.xl,
          paddingTop: theme.spacing.md,
        },
        contentContainerStyle,
      ]}
    >
      {children}
    </View>
  );

  return (
    <LinearGradient
      colors={[theme.colors.background, theme.colors.backgroundElevated]}
      start={{ x: 0.1, y: 0 }}
      end={{ x: 0.9, y: 1 }}
      style={[styles.root, { paddingTop: insets.top }]}
      testID={testID}
    >
      {scroll ? (
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          {body}
        </ScrollView>
      ) : (
        body
      )}
    </LinearGradient>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
  },
  content: {
    paddingHorizontal: 20,
    gap: 16,
  },
});
