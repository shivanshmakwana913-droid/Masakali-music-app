# Masakali (AS-Music) — Deep Codebase Bug Audit Report

> **Audit Scope:** Full line-by-line inspection of `src/` (hooks, services, utils, pages, components) and `server/index.js`.
> **Policy:** Read-only audit — no source files were modified. Every file path, line number, symbol, and code snippet below was directly verified in the current workspace.

---

## Summary

| Severity | Count | Key Areas |
| :--- | :---: | :--- |
| **Critical** | 2 | Ringtone clipper fails on YouTube tracks; empty `tracks` array produces `NaN` index crashes |
| **High** | 5 | Listen Together broken SSE/relay stub; Spotlight `Play Now` overwrites auto-radio queue; `URL.createObjectURL` memory leaks; unguarded `localStorage.setItem` crashes; `audioClipper` `RangeError` & `AudioContext` leak |
| **Medium** | 5 | `personalizedFeed.meta?.timeMoodLabel` always `undefined`; React state prop mutation; `handleShareApp` stale feature copy; `<audio>` listener teardown on every state change; `server/index.js` unbounded `while` loop on room codes |
| **Low** | 3 | Duplicate `server/server/` directory; `App.jsx` unused `isDark` destructure; `ErrorBoundary` wipes all user playlists/history on single render error |
| **Total** | **15** | |

---

## Detailed Bug List

### BUG-001: Ringtone Clipper Fails for All YouTube / Resolved-Stream Tracks
* **Severity:** Critical
* **File & Line:** `src/components/player/RingtoneClipperModal.jsx` (lines 82–88)
* **What is Wrong:** `handleExportRingtone` passes `audioUrl: track.audioUrl` to `renderClippedAudio`. For YouTube-sourced tracks (`source: 'youtube'`), `track.audioUrl` is `undefined`; the playable URL lives on `track.directAudioUrl`, `track.streamUrl`, or `getCachedResolvedAudio(track.id)?.url`. Calling `fetch(undefined, { mode: 'cors' })` fetches `/undefined` (HTML `index.html` via SPA rewrite), causing `decodeAudioData` to throw `EncodingError` every time.
* **How to Reproduce / Trigger:** Play any YouTube search result, open **Ringtone Clipper**, and click **Export / Save Ringtone**.
* **Exact Fix:**
```javascript
import { getCachedResolvedAudio } from '../../services/audioResolver';
// ...
const resolvedUrl =
  track.audioUrl ||
  track.directAudioUrl ||
  track.streamUrl ||
  getCachedResolvedAudio(track.id)?.url;

if (!resolvedUrl) {
  showToast('Direct audio stream not available for clipping on this track.');
  setIsExporting(false);
  return;
}

const wavBlob = await renderClippedAudio({
  audioUrl: resolvedUrl,
  startTime,
  duration: clipDuration,
  eqGains,
  playbackSpeed
});
```

---

### BUG-002: Division-by-Zero (`NaN` Index) When `tracks` Array Is Empty
* **Severity:** Critical
* **File & Line:** `src/hooks/useAudioEngine.js` (lines 1625, 1809, 2438)
* **What is Wrong:** `handleNextTrack` (`(currentTrackIndex + 1) % tracks.length`), `handleTimeUpdate` (`tracks[(currentTrackIndex + 1) % tracks.length]`), and `handlePrevTrack` (`(currentTrackIndex - 1 + tracks.length) % tracks.length`) perform modulo arithmetic against `tracks.length` without checking `tracks.length === 0`. When `tracks` is empty, `x % 0` evaluates to `NaN`, passing `undefined` into `playTrack` or `warmAudioStream`.
* **How to Reproduce / Trigger:** Boot with empty initial tracks (or clear `tracks`), play a track from Search (`fromSearch: true` no longer pushes into `tracks`), and press **Previous**, **Next** (with `autoPlayRadio` OFF), or reach 80% progress.
* **Exact Fix:**
```javascript
// In handlePrevTrack (line 2438):
if (tracks.length === 0) return;
const prevIndex = (currentTrackIndex - 1 + tracks.length) % tracks.length;
playTrack(tracks[prevIndex], prevIndex);

// In handleTimeUpdate (line 1809):
const nextCandidate = queue.length > 0
  ? queue[0]
  : (tracks.length > 0 ? tracks[(currentTrackIndex + 1) % tracks.length] : null);

// In handleNextTrack (line 1625):
if (tracks.length === 0) return;
const nextIndex = isShuffle
  ? Math.floor(Math.random() * tracks.length)
  : (currentTrackIndex + 1) % tracks.length;
playTrack(tracks[nextIndex], nextIndex);
```

---

### BUG-003: Listen Together UI Calls Broken Serverless Stubs & Wrong SSE Route
* **Severity:** High
* **File & Line:** `src/pages/PlayerApp.jsx` (lines 320–399) and `src/services/musicApi.js` (lines 588–596)
* **What is Wrong:** In serverless client-only mode, `API_BASE` is `''` and `createSyncRoom` / `getSyncRoom` throw `Error('Listen Together rooms require a relay server')`. However, `PlayerApp.jsx` still renders Listen Together buttons that fail on click, and line 378 opens `new EventSource('${API_BASE}/rooms/${roomCode}/events')` — missing `/api` (the Express route in `server/index.js` line 1874 is `/api/rooms/:code/events`), which hits the Vercel SPA rewrite and receives `index.html`.
* **How to Reproduce / Trigger:** Open **Listen Together**, click **Create 4-Digit Sync Room**, or visit `/?room=1234`.
* **Exact Fix:** Guard SSE subscription when `!API_BASE`, and align the endpoint path when a backend `API_BASE` is configured:
```javascript
useEffect(() => {
  if (!roomCode || !API_BASE) return;
  let es;
  try {
    es = new EventSource(`${API_BASE}/rooms/${encodeURIComponent(roomCode)}/events`);
    // ...
  } catch (_) {}
  return () => { if (es) es.close(); };
}, [roomCode, currentTrack?.id, isPlaying]);
```

---

### BUG-004: Spotlight "Play Now" Overwrites Auto-Radio Queue & Manual Queue
* **Severity:** High
* **File & Line:** `src/pages/PlayerApp.jsx` (lines 1344–1349)
* **What is Wrong:** Clicking **Play Now** on the Spotlight Hero card calls `playTrack(spotTrack)` (which kicks off async `fetchAutoRadioTracks`), then immediately calls `engine.setQueue(spotlightPicks.filter((t) => t.id !== spotTrack.id))` synchronously. This wipes any `isManualQueue` items and creates a race condition with the async `fetchAutoRadioTracks` response.
* **How to Reproduce / Trigger:** Add a song manually to the queue, then click **Play Now** on the Home Spotlight Hero card.
* **Exact Fix:**
```javascript
onClick={() => {
  playTrack(spotTrack);
}}
```
*(Let `playTrack` preserve `isManualQueue` items and populate `isAutoRadio` recommendations cleanly.)*

---

### BUG-005: `URL.createObjectURL` Memory Leaks in Offline Cache & Local Audio Loader
* **Severity:** High
* **File & Line:** `src/utils/offlineStorage.js` (lines 111–113, 144–146) and `src/pages/PlayerApp.jsx` (line 752)
* **What is Wrong:** `getOfflineTrack` and `getAllOfflineTracks` create a new `blob:` URL via `URL.createObjectURL(record.audioBlob)` on every call without ever revoking previous `blob:` URLs (`URL.revokeObjectURL`). Similarly, `handleLocalFilesSelect` in `PlayerApp.jsx` creates `blob:` URLs that are never revoked on unmount.
* **How to Reproduce / Trigger:** Repeatedly open Library -> Offline/Local or call `getAllOfflineTracks()` during a long session with cached audio blobs.
* **Exact Fix:** Cache and reuse a single `objectUrl` per `record.id` in `offlineStorage.js`, and revoke `blob:` URLs on unmount/removal:
```javascript
const activeBlobUrls = new Map();

function getOrCreateBlobUrl(id, blob) {
  if (!blob) return null;
  if (activeBlobUrls.has(id)) return activeBlobUrls.get(id);
  const url = URL.createObjectURL(blob);
  activeBlobUrls.set(id, url);
  return url;
}
```

---

### BUG-006: Unguarded `localStorage.setItem` Calls Throw Uncaught `QuotaExceededError`
* **Severity:** High
* **File & Line:** `src/components/player/SyncedLyricsDrawer.jsx` (lines 51, 96, 143)
* **What is Wrong:** `SyncedLyricsDrawer.jsx` calls `localStorage.setItem(storageKey, ...)` outside any `try/catch` block in `useEffect`, `handleManualSearch`, and `handleSaveLyrics`. When `localStorage` is full or blocked (e.g., private browsing / mobile storage quota), these calls throw an uncaught exception.
* **How to Reproduce / Trigger:** Fill `localStorage` near quota (5MB) and open or save custom lyrics in `SyncedLyricsDrawer`.
* **Exact Fix:**
```javascript
try {
  localStorage.setItem(storageKey, JSON.stringify(res));
} catch (_) {}
```

---

### BUG-007: `renderClippedAudio` Throws `RangeError` When `startTime >= duration` & Leaks `tempCtx`
* **Severity:** High
* **File & Line:** `src/utils/audioClipper.js` (lines 94–138)
* **What is Wrong:**
  1. If `startTime >= decodedBuffer.duration`, `targetDuration` is `<= 0`. `Math.max(1, Math.floor(sampleRate * targetDuration))` creates a 1-frame buffer, and `source.start(0, startTime, targetDuration)` throws `RangeError` because `duration` is `<= 0`.
  2. `tempCtx.close()` is not wrapped in `try/finally`, so if `decodeAudioData` rejects, `tempCtx` leaks.
* **How to Reproduce / Trigger:** Pass a `startTime` near or beyond the end of a track to `renderClippedAudio`, or pass a corrupted audio stream.
* **Exact Fix:**
```javascript
const tempCtx = new (window.AudioContext || window.webkitAudioContext)();
let decodedBuffer;
try {
  decodedBuffer = await tempCtx.decodeAudioData(arrayBuffer);
} finally {
  tempCtx.close().catch(() => {});
}

const safeStart = Math.max(0, Math.min(startTime, Math.max(0, decodedBuffer.duration - 1)));
const targetDuration = Math.max(1, Math.min(duration, decodedBuffer.duration - safeStart));
```

---

### BUG-008: `personalizedFeed.meta?.timeMoodLabel` Is Always `undefined`
* **Severity:** Medium
* **File & Line:** `src/pages/PlayerApp.jsx` (line 1320) vs `src/hooks/useRecommendationFeed.js` (lines 142–150)
* **What is Wrong:** `PlayerApp.jsx` reads `personalizedFeed.meta?.timeMoodLabel || 'For You'`, but `useRecommendationFeed` returns `{ vibingRow, moreLikeRow, freshPicksRow, anchorTrack, topArtist, topMood, hasProfile, isLoading, refreshFeed }` — there is no `.meta` property, so the Spotlight Hero badge always falls back to `'For You'`.
* **How to Reproduce / Trigger:** Inspect the Spotlight Hero card's top-left pill on the Home screen.
* **Exact Fix:**
```jsx
<span className="text-[10px] font-bold tracking-wider uppercase text-white/95">
  {personalizedFeed.topMood || 'For You'}
</span>
```

---

### BUG-009: Direct Mutation of React Prop/State Objects (`currentTrack.lyrics`, `track.directAudioUrl`, `lyricsList[idx]`)
* **Severity:** Medium
* **File & Line:** `src/hooks/useAudioEngine.js` (line 1331), `src/components/player/FullScreenPlayer.jsx` (lines 121, 138), `src/components/player/SyncedLyricsDrawer.jsx` (lines 36, 50, 93, 108–125, 141)
* **What is Wrong:** Multiple components mutate `currentTrack` and `lyricsList` items in-place (`currentTrack.lyrics = list`, `track.directAudioUrl = directUrl`, `updated[idx].text = text`) instead of cloning objects, violating React immutability and causing subtle stale-UI bugs.
* **How to Reproduce / Trigger:** Edit a lyric line in `SyncedLyricsDrawer` or load lyrics in `FullScreenPlayer`.
* **Exact Fix:** Clone arrays/objects immutably (e.g., `updated[idx] = { ...updated[idx], text };`).

---

### BUG-010: `handleShareApp` Advertises Removed Feature (`Slowed + Reverb`)
* **Severity:** Medium
* **File & Line:** `src/pages/PlayerApp.jsx` (line 784)
* **What is Wrong:** The share message still says `10-Band EQ, Slowed + Reverb, 8D Spatial Audio, Live Karaoke`, even though `Slowed + Reverb` was removed from the app.
* **How to Reproduce / Trigger:** Click **Share App** in Sidebar / Settings / MiniPlayer.
* **Exact Fix:**
```javascript
text: '🕊️ Free Your Music. Fly Without Ads. Listen to music & edit audio live with Masakali — 10-Band EQ, 8D Spatial Audio, Live Karaoke & Synced Lyrics! Zero ads, <1MB app:',
```

---

### BUG-011: `<audio>` Event Listeners Tear Down and Re-Bind on Every `currentTrack`, `isPlaying`, or `queue` Change
* **Severity:** Medium
* **File & Line:** `src/hooks/useAudioEngine.js` (lines 1735–2135)
* **What is Wrong:** The `useEffect` that attaches all 11 `<audio>` listeners (`timeupdate`, `loadedmetadata`, `ended`, `error`, `pause`, etc.) has `[handleTrackEnded, currentTrack, currentTrackIndex, isPlaying, queue, tracks, showToast]` in its dependency array. Every time a song plays, pauses, or the queue updates, all 11 listeners are removed and re-added.
* **How to Reproduce / Trigger:** Toggle play/pause or update `queue` during playback.
* **Exact Fix:** Read `currentTrackRef.current`, `queueRef.current`, and `tracksRef.current` inside the handlers and keep the `useEffect` dependency array to `[]` (or `[showToast]`).

---

### BUG-012: Unbounded `while (syncRooms.has(code))` Loop in `server/index.js`
* **Severity:** Medium
* **File & Line:** `server/index.js` (lines 1829–1831)
* **What is Wrong:** `while (syncRooms.has(code))` has no iteration cap. If all 9,000 4-digit codes (`1000`–`9999`) are occupied before cleanup, the Express event loop hangs indefinitely.
* **How to Reproduce / Trigger:** Create 9,000 rooms within the TTL window via `POST /api/rooms`.
* **Exact Fix:**
```javascript
let attempts = 0;
while (syncRooms.has(code) && attempts < 50) {
  code = String(Math.floor(1000 + Math.random() * 9000));
  attempts += 1;
}
if (syncRooms.has(code)) return res.status(503).json({ error: 'Rooms full, try again shortly' });
```

---

### BUG-013: Duplicate Nested `server/server/` Directory in Repository
* **Severity:** Low
* **File & Line:** `server/server/index.js`, `server/server/package.json`
* **What is Wrong:** A nested `server/server/` copy exists alongside `server/index.js`, creating maintenance drift if someone edits the wrong copy.
* **How to Reproduce / Trigger:** Inspect `server/` directory structure.
* **Exact Fix:** Remove the duplicate `server/server/` directory after confirming no deployment script references it.

---

### BUG-014: Unused `isDark` Destructure in `App.jsx`
* **Severity:** Low
* **File & Line:** `src/App.jsx` (line 9)
* **What is Wrong:** `const { isDark } = useTheme();` is destructured in `AppContent` but no longer referenced after migrating `App.jsx` to CSS variables (`bg-[var(--bg-main)]`).
* **How to Reproduce / Trigger:** Lint `src/App.jsx` with `no-unused-vars`.
* **Exact Fix:**
```javascript
useTheme();
```
*(Or remove the destructured `isDark` variable while keeping `ThemeProvider`.)*

---

### BUG-015: `ErrorBoundary` Deletes All User Liked Tracks & Custom Playlists on Any Render Error
* **Severity:** Low
* **File & Line:** `src/components/ErrorBoundary.jsx` (lines 7–16, 73)
* **What is Wrong:** `componentDidCatch` calls `clearCorruptedStorage(true)`, which unconditionally deletes `'as_music_liked_tracks'` and `'as_music_custom_playlists'` even if the crash was a transient UI/render error unrelated to `localStorage`.
* **How to Reproduce / Trigger:** Any uncaught React render error inside a child component triggers `componentDidCatch` -> `clearCorruptedStorage(true)`.
* **Exact Fix:** Call `clearCorruptedStorage(false)` in `componentDidCatch` so only unparseable/corrupted JSON keys are removed while valid user playlists and liked tracks are preserved.
