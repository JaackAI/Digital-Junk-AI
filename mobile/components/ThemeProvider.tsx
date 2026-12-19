import React, { createContext, useContext, useMemo } from 'react';

import { theme, type Theme } from '@/constants/theme';

const ThemeContext = createContext<Theme>(theme);

export interface ThemeProviderProps {
  children: React.ReactNode;
}

export function ThemeProvider({ children }: ThemeProviderProps) {
  const value = useMemo<Theme>(() => theme, []);

  return (
    <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
  );
}

export function useThemeContext(): Theme {
  return useContext(ThemeContext);
}

export { ThemeContext };
