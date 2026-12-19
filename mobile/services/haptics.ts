/**
 * Haptic feedback service.
 *
 * The user can disable haptics in Settings, so the preference is mirrored in
 * a module-level flag that is cheap to read from any component. Vibrations are
 * skipped on web and on devices without a taptic engine — failures are
 * swallowed because feedback must never break an interaction.
 */

import { Platform } from 'react-native';
import * as Haptics from 'expo-haptics';

let enabled = true;

export function setHapticsEnabled(value: boolean): void {
  enabled = value;
}

export function isHapticsEnabled(): boolean {
  return enabled;
}

export async function selection(): Promise<void> {
  if (!enabled || Platform.OS === 'web') {
    return;
  }

  try {
    await Haptics.selectionAsync();
  } catch {
    // Ignore: unsupported device or permission issue.
  }
}

export async function impact(
  style: Haptics.ImpactFeedbackStyle = Haptics.ImpactFeedbackStyle.Light
): Promise<void> {
  if (!enabled || Platform.OS === 'web') {
    return;
  }

  try {
    await Haptics.impactAsync(style);
  } catch {
    // Ignore: unsupported device or permission issue.
  }
}

export async function notify(
  type: Haptics.NotificationFeedbackType = Haptics.NotificationFeedbackType.Success
): Promise<void> {
  if (!enabled || Platform.OS === 'web') {
    return;
  }

  try {
    await Haptics.notificationAsync(type);
  } catch {
    // Ignore: unsupported device or permission issue.
  }
}
