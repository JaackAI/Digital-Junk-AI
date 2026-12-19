/**
 * Digital Junk AI — design tokens.
 *
 * Single source of truth for colour, spacing, radius and typography.
 * The palette is intentionally dark-first: the product ships a premium
 * "control room" aesthetic rather than following the OS light/dark toggle.
 */

export const colors = {
  /** Page background (deepest layer). */
  background: '#070B18',
  /** Slightly lifted background used for grouped sections. */
  backgroundElevated: '#0B1224',
  /** Card / surface fill. */
  surface: '#111A2E',
  /** Surface used for nested elements inside a card. */
  surfaceMuted: '#16203A',
  /** Border hairline on surfaces. */
  border: '#1F2B47',
  /** Border hairline on emphasised surfaces. */
  borderStrong: '#2A3A5E',

  /** Primary accent — teal. */
  accent: '#2DD4BF',
  accentSoft: 'rgba(45, 212, 191, 0.14)',
  accentSofter: 'rgba(45, 212, 191, 0.07)',
  accentStrong: '#14B8A6',

  /** Secondary accent used for charts and highlights. */
  secondary: '#60A5FA',
  secondarySoft: 'rgba(96, 165, 250, 0.14)',

  /** Tertiary data colours for chart series. */
  tertiary: '#A78BFA',
  quaternary: '#FBBF24',
  danger: '#F87171',
  dangerSoft: 'rgba(248, 113, 113, 0.14)',
  success: '#34D399',
  successSoft: 'rgba(52, 211, 153, 0.14)',
  warning: '#FBBF24',

  /** Text. */
  text: '#EAF0FB',
  textSecondary: '#A9B6CE',
  textMuted: '#6F7E9B',
  textInverse: '#06121F',

  /** Overlay used for the sample-data notice. */
  overlay: 'rgba(7, 11, 24, 0.72)',
} as const;

export const spacing = {
  xxs: 4,
  xs: 8,
  sm: 12,
  md: 16,
  lg: 20,
  xl: 24,
  xxl: 32,
  xxxl: 40,
} as const;

export const radius = {
  sm: 10,
  md: 14,
  lg: 18,
  xl: 24,
  pill: 999,
} as const;

export const fonts = {
  regular: 'Inter_400Regular',
  medium: 'Inter_500Medium',
  semibold: 'Inter_600SemiBold',
  bold: 'Inter_700Bold',
} as const;

export const typography = {
  display: { fontFamily: fonts.bold, fontSize: 30, lineHeight: 36, fontWeight: '700' as const, letterSpacing: -0.6 },
  title: { fontFamily: fonts.bold, fontSize: 22, lineHeight: 28, fontWeight: '700' as const, letterSpacing: -0.4 },
  heading: { fontFamily: fonts.semibold, fontSize: 17, lineHeight: 23, fontWeight: '600' as const, letterSpacing: -0.2 },
  body: { fontFamily: fonts.regular, fontSize: 15, lineHeight: 22, fontWeight: '400' as const },
  bodyStrong: { fontFamily: fonts.semibold, fontSize: 15, lineHeight: 22, fontWeight: '600' as const },
  caption: { fontFamily: fonts.medium, fontSize: 13, lineHeight: 18, fontWeight: '500' as const },
  micro: { fontFamily: fonts.semibold, fontSize: 11, lineHeight: 15, fontWeight: '600' as const, letterSpacing: 0.6 },
  numeric: { fontFamily: fonts.bold, fontSize: 26, lineHeight: 30, fontWeight: '700' as const, letterSpacing: -0.5 },
} as const;

/** Shadow presets (iOS/Android differences are handled by elevation + shadow). */
export const shadows = {
  card: {
    shadowColor: '#000000',
    shadowOpacity: 0.35,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 8 },
    elevation: 4,
  },
  raised: {
    shadowColor: '#000000',
    shadowOpacity: 0.45,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 12 },
    elevation: 8,
  },
} as const;

export const theme = {
  colors,
  spacing,
  radius,
  typography,
  shadows,
} as const;

export type Theme = typeof theme;
export type ThemeColor = keyof typeof colors;
