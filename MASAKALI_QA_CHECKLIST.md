# Masakali Music App — Complete QA & Verification Document

Verified against codebase (`src/` and `server/index.js`) and production build (`npm run build`).

## 1. Core Playback & Streaming Reliability
- [x] **Instant Start (< 1s):** Verified `warmTrack` pre-warming + `256KB` range pre-buffer in [src/hooks/useAudioEngine.js](src/hooks/useAudioEngine.js) and `streamUrlCache` + `GET /api/warm/:videoId` in [server/index.js](server/index.js).
- [x] **YouTube IFrame + CDN Fallback:** Verified HTML5 `<audio>` primary playback with backup CDN, `resolveClientBackupStream`, and hidden YouTube IFrame fallback (`playWithYouTubeIframe`) + `250ms` progress polling in [src/hooks/useAudioEngine.js](src/hooks/useAudioEngine.js), plus drag-preview/release scrubbing in [src/components/player/FullScreenPlayer.jsx](src/components/player/FullScreenPlayer.jsx) and [src/components/player/MiniPlayer.jsx](src/components/player/MiniPlayer.jsx).
- [x] **Zero Auto-Skip Loop:** Verified `consecutiveErrorsRef` caps consecutive stream-hiccup advances at `3` before pausing cleanly in [src/hooks/useAudioEngine.js](src/hooks/useAudioEngine.js).
- [x] **Mobile Background & Lock-Screen:** Verified `new AudioContextClass({ latencyHint: 'playback' })`, `visibilitychange` background stabilization, and full `navigator.mediaSession` metadata + action handlers + `setPositionState` in [src/hooks/useAudioEngine.js](src/hooks/useAudioEngine.js).

## 2. Search, Lyrics & "Masakali" Voice Assistant
- [x] **Original Song #1 Ranking:** Verified `GET /api/search` in [server/index.js](server/index.js) scores exact/official soundtrack & original singer matches above covers, remixes, and compilations, and no longer blocks or mutates clean queries with YouTube Suggest.
- [x] **Spelling & Lyric-to-Song Search:** Verified phonetic/edit-distance scoring, typo fallback when `< 5` results, and `resolveSongFromLyrics` via `lrclib.net` for lyric phrases (`wordCount >= 4` excluding category/genre keywords) in [server/index.js](server/index.js) and [src/services/musicApi.js](src/services/musicApi.js).
- [x] **Strict Artist & Duration Lyrics:** Verified `/api/lyrics` in [server/index.js](server/index.js) enforces strict artist verification and duration matching (`±7s` in backend / LRCLIB match) with YouTube Captions fallback.
- [ ] **"Masakali" Wake-Word Voice Assistant:** *Not active* — removed per user request in commit `ff5f754` to keep the player lightweight and uninterrupted.

## 3. Infinite Vibe-Matched "Up Next" & Personalization
- [x] **No Duplicate Same-Song Variants:** Verified `normalizeSongCoreTitle` + `isSameSongDuplicate` + `seenIds` deduplication in `/api/related` ([server/index.js](server/index.js)).
- [x] **Strict Language & Genre Match:** Verified `client.music.getUpNext(resolvedYtId)` (including resolving YouTube `videoId` for `saavn_` tracks) with position-preserving co-listening priority (`130 - idx * 5`) and `isCompatibleVibe` filtering in [server/index.js](server/index.js).
- [x] **Infinite Auto-Refill (`∞`):** Verified `ensureAutoMixQueue` refills when `queue.length <= 2` and early-skip (`< 15s`) signal handling in [src/hooks/useAudioEngine.js](src/hooks/useAudioEngine.js) and [src/utils/recommendationEngine.js](src/utils/recommendationEngine.js).
- [x] **Fresh Home on Refresh & 1-Hour Resume:** Verified shuffled trending/personalized feed on mount in [src/pages/PlayerApp.jsx](src/pages/PlayerApp.jsx) and `masakali_session` restore in [src/hooks/useAudioEngine.js](src/hooks/useAudioEngine.js).

## 4. Audio Studio & Mobile UX
- [x] **Audio Studio Scroll & Controls:** Verified EQ presets, 10-Band EQ, Slowed+Reverb, 8D Spatial, Live Karaoke, Auto-Leveler, Rain/Vinyl ambience, Bass Haptics, and [RingtoneClipperModal.jsx](src/components/player/RingtoneClipperModal.jsx) in [src/hooks/useAudioEngine.js](src/hooks/useAudioEngine.js) and [src/pages/PlayerApp.jsx](src/pages/PlayerApp.jsx).
- [x] **Hardware Back Button:** Verified [useBackNavigation.js](src/hooks/useBackNavigation.js) wired in [src/pages/PlayerApp.jsx](src/pages/PlayerApp.jsx) to close open modals/drawers and minimize Full-Screen Player before exiting.
- [x] **Settings & Direct Support:** Verified Developer Vlogs & Updates panel in [SettingsDrawer.jsx](src/components/player/SettingsDrawer.jsx) (no Raabta App) and UPI ID `shivanshmakwana913@okaxis` + QR code in [SupportDevModal.jsx](src/components/player/SupportDevModal.jsx).

## 5. Branding, Build & Deployment Readiness
- [x] **Logo & Favicon (`public/logo.png`):** Verified `<link rel="icon" type="image/png" href="/logo.png" />` and `apple-touch-icon` in [index.html](index.html), `/logo.png` icons (`192x192`, `512x512`, `any maskable`, `background_color: "#050507"`, `name: "Masakali"`) in [public/manifest.json](public/manifest.json), [MasakaliLogo.jsx](src/components/common/MasakaliLogo.jsx) with inline SVG dove+note fallback, [SupportDevModal.jsx](src/components/player/SupportDevModal.jsx), [LyricStatusCardModal.jsx](src/components/player/LyricStatusCardModal.jsx), and [README.md](README.md).
- [x] **Bundle Size (`< 1MB`):** `npm run build` passed (`0` errors, `1545` modules transformed, total `dist/` size `622,924` bytes / `608.32 KB` / `0.594 MB`). `node --check server/index.js` passed (exit code `0`).
- [x] **Live Backend Connection:** `getApiRoot()` in [src/services/musicApi.js](src/services/musicApi.js) resolves `VITE_API_URL` (stripping trailing slashes) or defaults to `https://masakali-music-app.onrender.com` in production.
