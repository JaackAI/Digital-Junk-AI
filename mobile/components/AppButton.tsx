import React from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';

import { useHaptics } from '@/hooks/useHaptics';
import { useTheme } from '@/hooks/useTheme';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface AppButtonProps {
  label: string;
  onPress?: () => void;
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: React.ComponentProps<typeof MaterialCommunityIcons>['name'];
  disabled?: boolean;
  loading?: boolean;
  fullWidth?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export function AppButton({
  label,
  onPress,
  variant = 'primary',
  size = 'md',
  icon,
  disabled = false,
  loading = false,
  fullWidth = false,
  style,
  testID,
}: AppButtonProps) {
  const theme = useTheme();
  const haptics = useHaptics();
  const isDisabled = disabled || loading;

  const handlePress = () => {
    if (!onPress) {
      return;
    }

    haptics.select();
    onPress();
  };

  const palette = {
    primary: { background: theme.colors.accent, text: theme.colors.textInverse, border: theme.colors.accent },
    secondary: { background: theme.colors.surfaceMuted, text: theme.colors.text, border: theme.colors.border },
    ghost: { background: 'transparent', text: theme.colors.textSecondary, border: theme.colors.border },
    danger: { background: theme.colors.dangerSoft, text: theme.colors.danger, border: theme.colors.danger },
  }[variant];

  const sizing = {
    sm: { paddingVertical: 8, paddingHorizontal: 12, font: theme.typography.caption },
    md: { paddingVertical: 12, paddingHorizontal: 16, font: theme.typography.bodyStrong },
    lg: { paddingVertical: 16, paddingHorizontal: 22, font: theme.typography.bodyStrong },
  }[size];

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityState={{ disabled: isDisabled }}
      onPress={isDisabled ? undefined : handlePress}
      style={({ pressed }) => [
        styles.button,
        {
          backgroundColor: palette.background,
          borderColor: palette.border,
          borderRadius: theme.radius.md,
          paddingVertical: sizing.paddingVertical,
          paddingHorizontal: sizing.paddingHorizontal,
          opacity: isDisabled ? 0.45 : pressed ? 0.82 : 1,
          alignSelf: fullWidth ? 'stretch' : 'flex-start',
        },
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator size="small" color={palette.text} />
      ) : (
        <View style={styles.content}>
          {icon ? (
            <MaterialCommunityIcons name={icon} size={18} color={palette.text} />
          ) : null}
          <Text style={[sizing.font, { color: palette.text }]}>{label}</Text>
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  content: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
});
