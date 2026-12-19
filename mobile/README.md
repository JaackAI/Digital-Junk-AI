# Digital Junk AI — Mobile

Android and iOS client for **Digital Junk AI**, built with React Native, Expo and
TypeScript. It is a separate application from the Python/Streamlit desktop app in
the repository root; no Python code or database is shared or modified.

> Your AI-powered digital decluttering assistant.

## Status

Milestone 1 (application foundation) is complete:

- Expo Router navigation with a custom floating bottom tab bar
- Dark navy + teal theme system with Inter typography
- Reusable UI kit (cards, stat tiles, tags, buttons, progress, charts)
- Seven screens: Home, Scanner, Duplicates, AI Intelligence, Analytics,
  History, Settings
- Settings persisted locally with AsyncStorage
- Responsive layouts driven by measured containers, not hard-coded widths

The Python backend is still a Streamlit application with **no JSON API**, so the
client runs in **sample-data mode**. Every fabricated value is isolated in
`services/sampleData.ts` and is always accompanied by the `SampleDataBanner`.
Turning on "Enable backend requests" in Settings makes the app call the real
endpoints described by `services/api/digitalJunkApi.ts`; failures are shown as
errors, never disguised as sample data.

## Project structure

```
app/                    Expo Router routes
  _layout.tsx           Root stack, fonts, theme provider, splash
  (tabs)/_layout.tsx    Bottom tab navigator
  (tabs)/index.tsx      Home dashboard
  (tabs)/scanner.tsx    Smart scanner
  (tabs)/duplicates.tsx Duplicate finder
  (tabs)/intelligence.tsx  AI file intelligence
  (tabs)/analytics.tsx  Storage analytics
  history.tsx           Scan history (stack screen)
  settings.tsx          Settings (stack screen)
components/             Reusable UI components
  charts/               SVG donut, bar and line charts
constants/              Design tokens, tab config, formatters
hooks/                  useTheme, useSettings, useDashboardData, useHaptics
services/               API client, sample data, settings and haptics
types/                  Shared domain types
assets/                 Icons, splash and adaptive-icon artwork
```

## Run the app

```bash
cd mobile
npm install            # if node_modules is missing
npm start              # Expo dev server (Metro, port 8081)
npm run android        # open in an Android emulator/device
npm run ios            # open in the iOS simulator (macOS)
npm run web            # run in a browser for quick UI checks
```

Expo Go can load the app, but a development build is required once a library
with native code is added:

```bash
npx expo run:android
npx expo run:ios
```

## Quality checks

```bash
npx tsc --noEmit       # typecheck
npx expo lint          # lint
npx expo-doctor        # dependency/config diagnostics
```

## Product rules

- Never fabricate AI output; the intelligence screen states explicitly that no
  inference service is connected.
- The client never deletes files. Duplicate results are review-only.
- Sample data must always be visibly labelled as such.
