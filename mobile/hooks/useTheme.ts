import { useContext } from 'react';

import { ThemeContext } from '@/components/ThemeProvider';
import type { Theme } from '@/constants/theme';

/**
 * Access the active design tokens.
 *
 * The app is dark-first, so the theme does not change with the OS setting;
 * the hook exists so screens never reach into raw colour constants.
 */
export function useTheme(): Theme {
  return useContext(ThemeContext);
}
