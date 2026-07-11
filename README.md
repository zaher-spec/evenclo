# evenclo Check-in — mobile app (Android / iOS / iPadOS)

Offline-first QR check-in app for evenclo events.

## Setup
```bash
npx create-expo-app evenclo-checkin --template blank
cd evenclo-checkin
npx expo install expo-camera expo-sqlite expo-secure-store expo-keep-awake expo-haptics
npm i @react-navigation/native @react-navigation/native-stack @react-navigation/bottom-tabs react-native-screens react-native-safe-area-context
```
Then copy this repo's `App.js` and `src/` over the generated project, set `API_BASE` in `src/config.js`, and run `npx expo start`.

## Internal distribution
```bash
npm i -g eas-cli && eas login
eas build --profile preview --platform all   # APK + TestFlight-ready IPA
```

## Architecture
- `src/api.js` — bearer-token client (token in SecureStore)
- `src/db.js` — SQLite mirror of the attendee list + offline scan queue
- `src/sync.js` — full-list pull (paginated), queue drain via POST /checkin/sync (first-scan-wins server-side)
- Kiosk mode: PIN-locked, keep-awake, front/rear camera, IN/OUT, works fully offline against the local mirror
