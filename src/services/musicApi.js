import { fetchSimpMusicLyrics } from './lyricsEngine.js';

// Masakali - Music, Stream Caching & Lyrics API Service
// Connects to Express backend (/api/search, /api/trending, /api/related, /api/lyrics)

// Dynamic API_BASE resolution:
// Resolves VITE_API_URL (or VITE_API_BASE), localhost in dev, or Render backend in production, with no trailing slash.
const getApiRoot = () => {
  const envUrl = import.meta.env.VITE_API_URL || import.meta.env.VITE_API_BASE;
  if (envUrl) {
    return envUrl.replace(/\/+$/, '').replace(/\/api$/, '');
  }
  if (typeof window !== 'undefined') {
    const host = window.location.hostname;
    if (host === 'localhost' || host === '127.0.0.1') {
      return 'http://localhost:5000';
    }
    if (host.includes('onrender.com')) {
      return '';
    }
    // Remote client deployment (e.g. Vercel) -> Render backend
    return 'https://masakali-music-app.onrender.com';
  }
  return 'http://localhost:5000';
};

export const API_ROOT = getApiRoot();
export const API_BASE = API_ROOT ? `${API_ROOT}/api` : '/api';

const inFlightRequests = new Map();

/**
 * Mobile-safe fetch with timeout, GET request deduplication, and exponential backoff retries.
 */
async function fetchWithTimeout(url, options = {}, timeoutMs = 8000, maxRetries = 2) {
  const method = String(options.method || 'GET').toUpperCase();
  const dedupeKey = method === 'GET' ? `${method}:${url}` : null;

  if (dedupeKey && inFlightRequests.has(dedupeKey)) {
    return inFlightRequests.get(dedupeKey).then((r) => r.clone());
  }

  const execute = async () => {
    let lastErr;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(url, { ...options, signal: controller.signal });
        clearTimeout(timer);
        if (res.ok || (res.status < 500 && res.status !== 429)) {
          return res;
        }
        lastErr = new Error(`HTTP ${res.status}`);
      } catch (err) {
        clearTimeout(timer);
        lastErr = err;
      }
      if (attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, 300 * Math.pow(2, attempt)));
      }
    }
    throw lastErr;
  };

  if (dedupeKey) {
    const promise = execute().finally(() => {
      inFlightRequests.delete(dedupeKey);
    });
    inFlightRequests.set(dedupeKey, promise);
    return promise.then((r) => r.clone());
  }

  return execute();
}

// Soft-blurred, dreamy monochrome/frosted Masakali Dove + Musical Note cover art fallback (zero network overhead, 0ms load, zero grey ... boxes)
export const FALLBACK_COVER_SVG = 'data:image/svg+xml;utf8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400" width="400" height="400">
  <defs>
    <filter id="softGlow" x="-30%" y="-30%" width="160%" height="160%">
      <feGaussianBlur stdDeviation="9" result="blur" />
      <feMerge>
        <feMergeNode in="blur" />
        <feMergeNode in="SourceGraphic" />
      </feMerge>
    </filter>
    <radialGradient id="cardBg" cx="50%" cy="45%" r="65%">
      <stop offset="0%" stop-color="#141420" />
      <stop offset="55%" stop-color="#09090D" />
      <stop offset="100%" stop-color="#050507" />
    </radialGradient>
    <radialGradient id="ambientCyan" cx="30%" cy="30%" r="50%">
      <stop offset="0%" stop-color="#06B6D4" stop-opacity="0.22" />
      <stop offset="100%" stop-color="#050507" stop-opacity="0" />
    </radialGradient>
    <radialGradient id="ambientViolet" cx="70%" cy="70%" r="50%">
      <stop offset="0%" stop-color="#8B5CF6" stop-opacity="0.18" />
      <stop offset="100%" stop-color="#050507" stop-opacity="0" />
    </radialGradient>
  </defs>
  <rect width="400" height="400" fill="url(#cardBg)" />
  <rect width="400" height="400" fill="url(#ambientCyan)" />
  <rect width="400" height="400" fill="url(#ambientViolet)" />
  <rect width="398" height="398" x="1" y="1" rx="20" fill="none" stroke="rgba(255,255,255,0.08)" stroke-width="2" />
  <g transform="translate(60, 60) scale(2.8)" opacity="0.45" filter="url(#softGlow)">
    <path d="M 27 32 C 25 32, 24 33, 27 34 C 29 35, 30 38, 30 42 C 30 49, 34 57, 40 62 C 38 61, 35 61, 32 63 C 27 66, 24 72, 26 77 C 29 82, 36 84, 42 81 C 46 78, 48 73, 46 67 L 46 45 C 46 41, 50 37, 56 34 C 62 31, 70 26, 76 21 C 74 27, 68 36, 60 43 C 65 42, 70 41, 73 39 C 67 47, 58 53, 50 54 C 51 57, 54 62, 59 66 C 61 68, 63 70, 63 70 C 60 67, 55 62, 51 61 C 48 61, 46 62, 45 64 L 44 47 C 41 39, 36 33, 31 29 C 29 27, 28 26, 27 28 C 26 29, 26 31, 27 32 Z" fill="#FFFFFF" />
    <circle cx="32" cy="28" r="2.2" fill="#050507" />
  </g>
  <g transform="translate(135, 130) scale(1.3)" opacity="0.95">
    <path d="M 27 32 C 25 32, 24 33, 27 34 C 29 35, 30 38, 30 42 C 30 49, 34 57, 40 62 C 38 61, 35 61, 32 63 C 27 66, 24 72, 26 77 C 29 82, 36 84, 42 81 C 46 78, 48 73, 46 67 L 46 45 C 46 41, 50 37, 56 34 C 62 31, 70 26, 76 21 C 74 27, 68 36, 60 43 C 65 42, 70 41, 73 39 C 67 47, 58 53, 50 54 C 51 57, 54 62, 59 66 C 61 68, 63 70, 63 70 C 60 67, 55 62, 51 61 C 48 61, 46 62, 45 64 L 44 47 C 41 39, 36 33, 31 29 C 29 27, 28 26, 27 28 C 26 29, 26 31, 27 32 Z" fill="#FFFFFF" />
    <circle cx="32" cy="28" r="2.2" fill="#050507" />
  </g>
  <text x="200" y="325" text-anchor="middle" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif" font-weight="700" font-size="14" fill="rgba(255,255,255,0.45)" letter-spacing="4">MASAKALI</text>
</svg>`);

/**
 * Upgrade low-resolution YouTube / YouTube Music / Google CDN thumbnails to crisp 544x544 HD
 * Avoids maxresdefault.jpg which causes 404 console errors on YouTube Music tracks
 */
export function getHighResThumbnail(url, videoId) {
  if (!url && !videoId) {
    return '/logo.png';
  }

  // Only valid 11-char YouTube video IDs should ever query ytimg.com
  const isValidYouTubeId = typeof videoId === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(videoId);

  if (!url && isValidYouTubeId) {
    return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  }
  if (!url) {
    return '/logo.png';
  }

  let u = String(url).trim();

  // If URL points to ytimg with non-youtube ID (e.g. track-1), return /logo.png
  if (u.includes('ytimg.com/vi/track-')) {
    return '/logo.png';
  }

  // 1. Google user content & ggpht thumbnails (YouTube Music HD square covers)
  // Rewrite size parameter to =w544-h544-l90-rj which always exists on Google CDN and is crisp HD
  if (u.includes('googleusercontent.com') || u.includes('ggpht.com')) {
    if (/=w\d+-h\d+/i.test(u)) {
      return u.replace(/=w\d+-h\d+[^?#]*/i, '=w544-h544-l90-rj');
    }
    if (/=s\d+/i.test(u)) {
      return u.replace(/=s\d+[^?#]*/i, '=w544-h544-l90-rj');
    }
    return u.includes('?') ? `${u}&size=w544-h544-l90-rj` : `${u}=w544-h544-l90-rj`;
  }

  // 2. ytimg.com thumbnails: use hqdefault.jpg directly (never maxresdefault.jpg to avoid 404s)
  if (u.includes('ytimg.com')) {
    return u.replace(/\/(default|mqdefault|maxresdefault|sddefault)\.jpg/i, '/hqdefault.jpg');
  }

  // 3. Fallback: only if valid 11-char YouTube ID and URL is too short/generic
  if (isValidYouTubeId && u.length < 15) {
    return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  }

  // 4. JioSaavn HD thumbnail upgrade: upgrade 150x150 or 50x50 to 500x500 HD
  if (u.includes('saavncdn.com')) {
    return u.replace(/(150x150|50x50)\.jpg/i, '500x500.jpg');
  }

  // 5. Unsplash HD upgrade: ensure minimum 800px width
  if (u.includes('unsplash.com')) {
    return u.replace(/w=\d+/, 'w=800');
  }

  return u;
}

/**
 * Robust image error handler to prevent broken images and 404s:
 * Falls back immediately to the zero-overhead SVG music note placeholder
 */
export function handleCoverImageError(e) {
  const img = e.currentTarget || e.target;
  if (!img) return;
  img.onerror = null;
  img.src = '/logo.png';
  img.className = 'w-full h-full object-contain p-2 bg-gradient-to-tr from-[#050507] via-[#0B0B14] to-[#050507] drop-shadow-[0_0_8px_rgba(6,182,212,0.6)]';
}

/**
 * Check if the real streaming backend server is running
 */
export async function checkBackendStatus(timeoutMs = 25000) {
  try {
    const res = await fetchWithTimeout(`${API_BASE}/health`, {}, timeoutMs);
    if (res.ok) {
      const data = await res.json();
      return { online: true, engine: data.engine };
    }
    return { online: false };
  } catch {
    return { online: false };
  }
}

/**
 * Silent boot wake-up ping for Render free-tier cold starts (15-20s on mobile data).
 * Calls onWakingChange(true) if the server takes >1.5s to respond, and clears it once settled.
 */
export async function wakeUpBackend(onWakingChange) {
  let wakingShown = false;
  const wakingTimer = setTimeout(() => {
    wakingShown = true;
    if (typeof onWakingChange === 'function') onWakingChange(true);
  }, 1500);

  const status = await checkBackendStatus(25000);
  clearTimeout(wakingTimer);
  if (wakingShown && typeof onWakingChange === 'function') {
    onWakingChange(false);
  }
  return status;
}

const searchLruCache = new Map();
const MAX_SEARCH_CACHE_ENTRIES = 50;

function extractBestLyricLineClient(entry, queryTokens) {
  const synced = String(entry?.syncedLyrics || '');
  const plain = String(entry?.plainLyrics || '');
  const lines = [];

  if (synced) {
    for (const rawLine of synced.split(/\r?\n/)) {
      const m = rawLine.match(/^\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]\s*(.+)$/);
      if (m) {
        const text = m[4].trim();
        if (text && !/^[\[\(].*[\]\)]$/.test(text)) {
          lines.push({ text, ts: (parseInt(m[1], 10) || 0) * 60 + (parseInt(m[2], 10) || 0) });
        }
      }
    }
  }
  if (lines.length === 0 && plain) {
    for (const rawLine of plain.split(/\r?\n/)) {
      const text = rawLine.trim();
      if (text) lines.push({ text, ts: null });
    }
  }
  if (lines.length === 0) return { matchedLyricLine: null, lyricTimestampSeconds: null };

  let best = lines[0];
  let bestHits = -1;
  for (const line of lines) {
    const low = line.text.toLowerCase();
    let hits = 0;
    for (const tok of queryTokens) {
      if (low.includes(tok)) hits += 1;
    }
    if (hits > bestHits) {
      bestHits = hits;
      best = line;
    }
  }
  return bestHits > 0
    ? { matchedLyricLine: best.text, lyricTimestampSeconds: best.ts }
    : { matchedLyricLine: null, lyricTimestampSeconds: null };
}

function getTasteArtistBoost(artistName) {
  if (!artistName || typeof localStorage === 'undefined') return 0;
  let boost = 0;
  const lowArtist = String(artistName).toLowerCase();
  try {
    const affRaw = localStorage.getItem('masakali_affinity');
    if (affRaw) {
      const aff = JSON.parse(affRaw);
      const artists = aff?.artists || {};
      for (const [k, score] of Object.entries(artists)) {
        if (lowArtist.includes(String(k).toLowerCase())) boost += Math.min(20, Number(score) || 0);
      }
    }
    const tasteRaw = localStorage.getItem('masakali_user_taste');
    if (tasteRaw) {
      const taste = JSON.parse(tasteRaw);
      const favArtists = taste?.artists || taste?.favoriteArtists || [];
      if (Array.isArray(favArtists) && favArtists.some((a) => lowArtist.includes(String(a).toLowerCase()))) {
        boost += 15;
      }
    }
  } catch (_) {}
  return boost;
}

async function fetchLiveLyricLineMatch(cleanQ) {
  const words = cleanQ.split(/\s+/).filter(Boolean);
  const looksLikeCategory = /\b(hits|songs?|bollywood|punjabi|hindi|lofi|lo-fi|chill|romantic|acoustic|unplugged|chartbusters|playlist|remix|mix|latest|202\d)\b/i.test(cleanQ);
  if (words.length < 2 || looksLikeCategory) return null;

  const tokens = cleanQ.toLowerCase().split(/\s+/).filter((w) => w.length >= 2);

  try {
    const lrcRes = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(cleanQ)}`, {
      signal: AbortSignal.timeout(2200)
    });
    if (lrcRes.ok) {
      const list = await lrcRes.json();
      if (Array.isArray(list) && list.length > 0) {
        let best = null;
        let bestScore = 0;
        for (const c of list) {
          if (!c?.trackName || !c?.artistName) continue;
          const body = `${c.plainLyrics || ''} ${c.syncedLyrics || ''}`.toLowerCase();
          if (!body) continue;
          let hits = 0;
          for (const tok of tokens) {
            if (body.includes(tok)) hits += 2;
          }
          // Prefer exact phrase match in lyrics
          if (body.includes(cleanQ.toLowerCase())) hits += 6;
          hits += getTasteArtistBoost(c.artistName) * 0.2;
          if (hits > bestScore) {
            bestScore = hits;
            best = c;
          }
        }
        if (best && bestScore >= 4) {
          const cleanTrack = best.trackName.replace(/\([^)]*\)/g, '').trim() || best.trackName;
          const cleanArtist = best.artistName.split(',')[0].trim();
          const snippet = extractBestLyricLineClient(best, tokens);
          if (snippet.matchedLyricLine) {
            return {
              title: cleanTrack,
              artist: cleanArtist,
              resolvedQuery: `${cleanTrack} ${cleanArtist}`.trim(),
              matchedLyricLine: snippet.matchedLyricLine,
              lyricTimestampSeconds: snippet.lyricTimestampSeconds
            };
          }
        }
      }
    }
  } catch (_) {}

  // Backend fallback if client LRCLIB timed out
  try {
    const fbRes = await fetchWithTimeout(`${API_BASE}/lyric-search?q=${encodeURIComponent(cleanQ)}`, {}, 2200);
    if (fbRes.ok) {
      const data = await fbRes.json();
      if (data?.match?.resolvedQuery) {
        return {
          title: data.match.trackName,
          artist: data.match.artistName,
          resolvedQuery: data.match.resolvedQuery,
          matchedLyricLine: data.match.matchedLyricLine || null,
          lyricTimestampSeconds: typeof data.match.lyricTimestampSeconds === 'number' ? data.match.lyricTimestampSeconds : null
        };
      }
    }
  } catch (_) {}

  return null;
}

/**
 * Search real tracks with session LRU cache, parallel Instagram-style LRCLIB lyric search, and pagination
 */
export async function searchMusic(query, bustCache = false, page = 1, limit = 30) {
  if (!query || !query.trim()) {
    return { tracks: [], artists: [], albums: [], hasMore: false, correctedQuery: null, matchedFromLyrics: false, lyricMatchInfo: null, isRealBackend: false };
  }

  const cleanQ = query.trim();
  const safePage = Math.max(1, Number(page) || 1);
  const cacheKey = `${cleanQ.toLowerCase()}::p${safePage}`;

  if (!bustCache && searchLruCache.has(cacheKey)) {
    const hit = searchLruCache.get(cacheKey);
    // Refresh LRU order
    searchLruCache.delete(cacheKey);
    searchLruCache.set(cacheKey, hit);
    return hit;
  }

  const saveSearchCache = (payload) => {
    if (!payload || !Array.isArray(payload.tracks) || payload.tracks.length === 0) return payload;
    if (searchLruCache.size >= MAX_SEARCH_CACHE_ENTRIES) {
      const oldest = searchLruCache.keys().next().value;
      searchLruCache.delete(oldest);
    }
    searchLruCache.set(cacheKey, payload);
    if (safePage === 1 && payload.tracks[0]?.id) {
      warmTrack(payload.tracks[0].id, payload.tracks[0].title);
    }
    return payload;
  };

  // Run Track A (Direct Catalog Search) & Track B (Live LRCLIB Lyric-Line Search) simultaneously in parallel on page 1
  const lyricPromise = safePage === 1 ? fetchLiveLyricLineMatch(cleanQ) : Promise.resolve(null);

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const cacheSuffix = bustCache ? `&_t=${Date.now()}` : '';
      const [res, liveLyricMatch] = await Promise.all([
        fetchWithTimeout(`${API_BASE}/search?q=${encodeURIComponent(cleanQ)}&page=${safePage}&limit=${limit}${cacheSuffix}`, {}, 15000),
        attempt === 0 ? lyricPromise : Promise.resolve(null)
      ]);

      if (res.ok) {
        const data = await res.json();
        let tracks = Array.isArray(data.tracks)
          ? data.tracks.map((t) => ({ ...t, cover: getHighResThumbnail(t.cover, t.id) }))
          : [];
        let matchedFromLyrics = Boolean(data.matchedFromLyrics);
        let lyricMatchInfo = data.lyricMatchInfo || null;
        let correctedQuery = data.correctedQuery || null;

        // Smart Mind-Match Merging: if LRCLIB found a lyric-line match, pin its official playable track at #1
        const activeLyric = liveLyricMatch || (matchedFromLyrics && lyricMatchInfo ? lyricMatchInfo : null);
        if (safePage === 1 && activeLyric?.title) {
          const normLyrTitle = activeLyric.title.toLowerCase().replace(/[^a-z0-9]/g, '');
          const normLyrArtist = (activeLyric.artist || '').toLowerCase().replace(/[^a-z0-9]/g, '');

          // Check if catalog already has a matching track (score by title + user taste/affinity)
          let bestIdx = -1;
          let bestMatchScore = -1;
          tracks.forEach((t, idx) => {
            const nt = (t.title || '').toLowerCase().replace(/[^a-z0-9]/g, '');
            const na = (t.artist || '').toLowerCase().replace(/[^a-z0-9]/g, '');
            if (normLyrTitle && nt.includes(normLyrTitle)) {
              let s = 50 + getTasteArtistBoost(t.artist);
              if (normLyrArtist && na.includes(normLyrArtist)) s += 30;
              if (!/\b(lofi|lo-fi|slowed|reverb|cover|remix|karaoke)\b/i.test(t.title || '')) s += 20;
              if (s > bestMatchScore) {
                bestMatchScore = s;
                bestIdx = idx;
              }
            }
          });

          // If catalog didn't have the lyric-matched song yet, fetch its official playable track immediately
          if (bestIdx === -1 && activeLyric.resolvedQuery) {
            try {
              const targetedRes = await fetchWithTimeout(
                `${API_BASE}/search?q=${encodeURIComponent(activeLyric.resolvedQuery)}&page=1&limit=15`,
                {},
                5000
              );
              if (targetedRes.ok) {
                const tData = await targetedRes.json();
                if (Array.isArray(tData.tracks) && tData.tracks.length > 0) {
                  const mappedTargeted = tData.tracks.map((t) => ({ ...t, cover: getHighResThumbnail(t.cover, t.id) }));
                  const existingIds = new Set(tracks.map((t) => t.id));
                  const fresh = mappedTargeted.filter((t) => t?.id && !existingIds.has(t.id));
                  tracks = [...fresh, ...tracks];
                  bestIdx = 0;
                }
              }
            } catch (_) {}
          }

          if (bestIdx >= 0 && tracks[bestIdx]) {
            const pinned = {
              ...tracks[bestIdx],
              matchedLyricLine: activeLyric.matchedLyricLine || lyricMatchInfo?.matchedLyricLine || null,
              lyricTimestampSeconds:
                typeof activeLyric.lyricTimestampSeconds === 'number'
                  ? activeLyric.lyricTimestampSeconds
                  : typeof lyricMatchInfo?.lyricTimestampSeconds === 'number'
                  ? lyricMatchInfo.lyricTimestampSeconds
                  : null
            };
            tracks = [pinned, ...tracks.filter((_, idx) => idx !== bestIdx)];
            matchedFromLyrics = true;
            lyricMatchInfo = {
              title: activeLyric.title,
              artist: activeLyric.artist,
              matchedLyricLine: pinned.matchedLyricLine,
              lyricTimestampSeconds: pinned.lyricTimestampSeconds
            };
            if (!correctedQuery) correctedQuery = activeLyric.resolvedQuery || activeLyric.title;
          }
        }

        if (tracks.length > 0) {
          return saveSearchCache({
            tracks,
            artists: Array.isArray(data.artists) ? data.artists : [],
            albums: Array.isArray(data.albums) ? data.albums : [],
            hasMore: Boolean(data.hasMore),
            correctedQuery,
            matchedFromLyrics,
            lyricMatchInfo,
            isRealBackend: true
          });
        }
      }
    } catch (err) {
      console.info('Backend search unavailable:', err.message);
    }
    if (attempt === 0) await new Promise((r) => setTimeout(r, 1500));
  }

  // Client-Side Multi-Source Fallback (if Render is waking up or returned 0 tracks)
  try {
    let effectiveQ = query.trim();
    let matchedFromLyrics = false;
    let lyricMatchInfo = null;

    if (effectiveQ.split(/\s+/).filter(Boolean).length >= 3) {
      const lrcRes = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(effectiveQ)}`, {
        signal: AbortSignal.timeout(2500)
      }).then((r) => (r.ok ? r.json() : [])).catch(() => []);
      const hit = Array.isArray(lrcRes) ? lrcRes.find((c) => c?.trackName && c?.artistName) : null;
      if (hit) {
        const tName = hit.trackName.replace(/\([^)]*\)/g, '').trim() || hit.trackName;
        const aName = hit.artistName.split(',')[0].trim();
        effectiveQ = `${tName} ${aName}`.trim();
        matchedFromLyrics = true;
        lyricMatchInfo = { title: tName, artist: aName };
      }
    }

    const [audiusRes, itunesRes] = await Promise.allSettled([
      fetch(`https://discoveryprovider.audius.co/v1/tracks/search?query=${encodeURIComponent(effectiveQ)}&app_name=Masakali`, {
        signal: AbortSignal.timeout(4000)
      }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(effectiveQ)}&media=music&limit=25`, {
        signal: AbortSignal.timeout(4000)
      }).then((r) => (r.ok ? r.json() : null)).catch(() => null)
    ]);

    const fallbackTracks = [];
    if (audiusRes.status === 'fulfilled' && Array.isArray(audiusRes.value?.data)) {
      for (const a of audiusRes.value.data.slice(0, 20)) {
        if (!a?.id || !a?.title) continue;
        fallbackTracks.push({
          id: `audius_${a.id}`,
          title: a.title,
          artist: a.user?.name || 'Audius Artist',
          album: 'Audius',
          duration: Number(a.duration || 180),
          cover: a.artwork?.['480x480'] || a.artwork?.['150x150'] || '/logo.png',
          audioUrl: `https://discoveryprovider.audius.co/v1/tracks/${a.id}/stream?app_name=Masakali`,
          source: 'audius',
          versionType: 'original',
          tags: ['Audius']
        });
      }
    }
    if (itunesRes.status === 'fulfilled' && Array.isArray(itunesRes.value?.results)) {
      for (const it of itunesRes.value.results.slice(0, 20)) {
        if (!it?.trackId || !it?.trackName || !it?.previewUrl) continue;
        fallbackTracks.push({
          id: `itunes_${it.trackId}`,
          title: it.trackName,
          artist: it.artistName || 'Artist',
          album: it.collectionName || 'Single',
          duration: Math.round((it.trackTimeMillis || 180000) / 1000),
          cover: (it.artworkUrl100 || '').replace('100x100bb', '600x600bb') || '/logo.png',
          audioUrl: it.previewUrl,
          source: 'itunes',
          versionType: 'original',
          tags: ['Preview']
        });
      }
    }

    if (fallbackTracks.length > 0) {
      return saveSearchCache({
        tracks: fallbackTracks,
        artists: [],
        albums: [],
        hasMore: false,
        correctedQuery: matchedFromLyrics ? effectiveQ : null,
        matchedFromLyrics,
        lyricMatchInfo,
        isRealBackend: false
      });
    }
  } catch (_) {}

  return { tracks: [], artists: [], albums: [], hasMore: false, correctedQuery: null, matchedFromLyrics: false, lyricMatchInfo: null, isRealBackend: false };
}

/**
 * Client-side direct backup stream resolver (Audius -> iTunes)
 * Used when /api/stream/:id fails so the exact same track retries before ever skipping.
 */
export async function resolveClientBackupStream(track) {
  if (!track?.title) return null;
  const q = `${track.title} ${track.artist || ''}`.trim();

  try {
    return await Promise.any([
      fetch(`https://discoveryprovider.audius.co/v1/tracks/search?query=${encodeURIComponent(q)}&app_name=Masakali`, {
        signal: AbortSignal.timeout(3500)
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          const id = j?.data?.[0]?.id;
          if (!id) throw new Error('No audius id');
          return `https://discoveryprovider.audius.co/v1/tracks/${id}/stream?app_name=Masakali`;
        }),
      fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(q)}&media=music&entity=song&limit=1`, {
        signal: AbortSignal.timeout(3500)
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          const url = j?.results?.[0]?.previewUrl;
          if (!url) throw new Error('No itunes previewUrl');
          return url;
        })
    ]);
  } catch {
    return null;
  }
}

/**
 * Fetch smart typo & Hinglish search suggestions
 */
export async function fetchSearchSuggestions(query) {
  if (!query || !query.trim() || query.trim().length < 2) {
    return [];
  }

  try {
    const res = await fetch(`${API_BASE}/suggest?q=${encodeURIComponent(query)}`, {
      signal: AbortSignal.timeout(3500)
    });

    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.suggestions)) {
        return data.suggestions;
      }
    }
  } catch (_) {}

  return [];
}

const TRENDING_CACHE_KEY = 'masakali_trending_cache_v1';
const TRENDING_CACHE_TTL_MS = 90 * 60 * 1000; // 1.5 hours

/**
 * Fetch top trending songs from backend with 1.5h local cache for instant loading
 */
export async function fetchTrendingMusic(bustCache = false) {
  if (!bustCache) {
    try {
      const raw = localStorage.getItem(TRENDING_CACHE_KEY);
      if (raw) {
        const cached = JSON.parse(raw);
        if (cached?.savedAt && Date.now() - cached.savedAt < TRENDING_CACHE_TTL_MS && Array.isArray(cached.tracks) && cached.tracks.length > 0) {
          return cached.tracks;
        }
      }
    } catch (_) {}
  }

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const cacheSuffix = bustCache ? `?_t=${Date.now()}` : '';
      const res = await fetchWithTimeout(`${API_BASE}/trending${cacheSuffix}`, {}, 20000);
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.tracks) && data.tracks.length > 0) {
          const mapped = data.tracks.map(t => ({ ...t, cover: getHighResThumbnail(t.cover, t.id) }));
          try {
            localStorage.setItem(TRENDING_CACHE_KEY, JSON.stringify({ savedAt: Date.now(), tracks: mapped }));
          } catch (_) {}
          return mapped;
        }
      }
    } catch (err) {
      console.info(`Backend trending attempt ${attempt + 1} unavailable:`, err.message);
    }
    if (attempt < 2) await new Promise((r) => setTimeout(r, 1500));
  }

  try {
    const raw = localStorage.getItem(TRENDING_CACHE_KEY);
    if (raw) {
      const cached = JSON.parse(raw);
      if (Array.isArray(cached?.tracks) && cached.tracks.length > 0) {
        return cached.tracks;
      }
    }
  } catch (_) {}
  return [];
}

/**
 * Fetch smart related tracks for continuous auto-play
 */
export async function fetchRelatedTracks(videoId, title, artist) {
  try {
    const params = new URLSearchParams();
    if (videoId) params.append('videoId', videoId);
    if (title) params.append('title', title);
    if (artist) params.append('artist', artist);

    const res = await fetchWithTimeout(`${API_BASE}/related?${params.toString()}`, {}, 10000);
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.tracks) && data.tracks.length > 0) {
        return data.tracks.map(t => ({ ...t, cover: getHighResThumbnail(t.cover, t.id) }));
      }
    }
  } catch (err) {
    console.info('Backend related tracks unavailable:', err.message);
  }

  return [];
}

/**
 * 1-Line "Mood-to-Playlist" Smart Generator (/api/mood-mix)
 */
export async function generateMoodMix(prompt) {
  if (!prompt || !prompt.trim()) return { tracks: [], suggestedPreset: 'Flat' };
  try {
    const res = await fetchWithTimeout(`${API_BASE}/mood-mix?prompt=${encodeURIComponent(prompt.trim())}`, {}, 12000);
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.tracks)) {
        return {
          tracks: data.tracks.map(t => ({ ...t, cover: getHighResThumbnail(t.cover, t.id) })),
          suggestedPreset: data.suggestedPreset || 'Flat'
        };
      }
    }
  } catch (err) {
    console.info('Mood mix generation unavailable:', err.message);
  }
  return { tracks: [], suggestedPreset: 'Flat' };
}

/**
 * Listen Together Live Sync Room APIs
 */
export async function createSyncRoom(initialState = {}) {
  const res = await fetchWithTimeout(`${API_BASE}/rooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(initialState)
  }, 8000);
  if (!res.ok) throw new Error('Failed to create room');
  return res.json();
}

export async function getSyncRoom(code) {
  const res = await fetchWithTimeout(`${API_BASE}/rooms/${encodeURIComponent(code)}`, {}, 8000);
  if (!res.ok) throw new Error('Room not found');
  return res.json();
}

export async function syncRoomState(code, state) {
  const res = await fetchWithTimeout(`${API_BASE}/rooms/${encodeURIComponent(code)}/sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(state)
  }, 6000);
  return res.ok ? res.json() : null;
}

/**
 * Fetch vibe-matched Up Next Radio tracks from /api/radio/:videoId
 */
export async function fetchRadioTracks(videoId, title, artist, excludeIds = []) {
  try {
    const params = new URLSearchParams();
    if (title) params.append('title', title);
    if (artist) params.append('artist', artist);
    if (Array.isArray(excludeIds) && excludeIds.length > 0) {
      params.append('exclude', excludeIds.slice(-30).join(','));
    }

    const vid = videoId ? encodeURIComponent(videoId) : 'auto';
    const res = await fetchWithTimeout(`${API_BASE}/radio/${vid}?${params.toString()}`, {}, 10000);
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.tracks) && data.tracks.length > 0) {
        return data.tracks.map(t => ({ ...t, cover: getHighResThumbnail(t.cover, t.id) }));
      }
    }
  } catch (err) {
    console.info('Backend radio unavailable, falling back to next-mix:', err.message);
  }

  return fetchNextMix(videoId, title, artist);
}

/**
 * Fetch vibe-matched Next-Mix candidates from /api/next-mix (with /api/related fallback)
 */
export async function fetchNextMix(videoId, title, artist, mood = '') {
  try {
    const params = new URLSearchParams();
    if (videoId) params.append('videoId', videoId);
    if (title) params.append('title', title);
    if (artist) params.append('artist', artist);
    if (mood) params.append('mood', mood);

    const res = await fetch(`${API_BASE}/next-mix?${params.toString()}`, { signal: AbortSignal.timeout(7000) });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.tracks) && data.tracks.length > 0) {
        return data.tracks.map(t => ({ ...t, cover: getHighResThumbnail(t.cover, t.id) }));
      }
    }
  } catch (err) {
    console.info('Backend next-mix unavailable, falling back to related:', err.message);
  }

  return fetchRelatedTracks(videoId, title, artist);
}

// Client-side in-memory cache for instant 0ms lyric lookups
const clientLyricsCache = new Map();

/**
 * Fetch real time-synced LRC lyrics via backend LRCLIB bridge with YouTube Captions fallback
 * Cached in-memory and localStorage for instant 0ms reopening
 */
export async function fetchLyrics(trackTitle, artist, duration = 0, trackId = null, forceRefresh = false, videoId = null) {
  return fetchSimpMusicLyrics({
    trackTitle,
    artist,
    duration,
    trackId,
    videoId,
    forceRefresh,
    apiBase: API_BASE
  });
}

const STREAM_URL_CACHE_KEY = 'masakali_stream_url_cache_v1';
const STREAM_URL_TTL_MS = 5 * 60 * 60 * 1000; // 5 hours
const clientStreamUrlCache = new Map();

function loadStreamUrlStore() {
  try {
    const raw = localStorage.getItem(STREAM_URL_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function getCachedStreamUrl(videoId) {
  if (!videoId) return null;
  const mem = clientStreamUrlCache.get(videoId);
  if (mem && mem.expiresAt > Date.now()) return mem;
  const store = loadStreamUrlStore();
  const entry = store[videoId];
  if (entry && entry.url && entry.expiresAt > Date.now()) {
    clientStreamUrlCache.set(videoId, entry);
    return entry;
  }
  return null;
}

export async function resolveDirectStreamUrl(videoId, title = '') {
  if (!videoId || String(videoId).startsWith('track-') || String(videoId).startsWith('local-')) return null;
  const existing = getCachedStreamUrl(videoId);
  if (existing) return existing;

  try {
    const q = title ? `?title=${encodeURIComponent(title)}` : '';
    const res = await fetch(`${API_BASE}/stream-url/${encodeURIComponent(videoId)}${q}`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(4500)
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (data?.url) {
      const entry = {
        url: data.url,
        isSaavn: Boolean(data.isSaavn),
        expiresAt: Math.min(Number(data.expiresAt || 0) || (Date.now() + STREAM_URL_TTL_MS), Date.now() + STREAM_URL_TTL_MS)
      };
      clientStreamUrlCache.set(videoId, entry);
      try {
        const store = loadStreamUrlStore();
        store[videoId] = entry;
        const keys = Object.keys(store);
        if (keys.length > 80) {
          for (const k of keys.slice(0, keys.length - 80)) delete store[k];
        }
        localStorage.setItem(STREAM_URL_CACHE_KEY, JSON.stringify(store));
      } catch (_) {}
      return entry;
    }
  } catch (_) {}
  return null;
}

/**
 * Pre-warm the next track's direct stream URL in server RAM & 5h client cache
 */
export async function warmTrack(videoId, title = '') {
  if (!videoId || videoId.startsWith('track-') || videoId.startsWith('local-')) return;
  try {
    fetch(`${API_BASE}/warm/${encodeURIComponent(videoId)}`, {
      headers: { 'Accept': 'application/json' },
      signal: AbortSignal.timeout(3500)
    }).catch(() => {});
    resolveDirectStreamUrl(videoId, title).catch(() => {});
  } catch (_) {}
}

const predictivelyWarmedIds = new Set();
let predictiveWarmTimer = null;

/**
 * Zero-Wait Predictive Pre-Loading: 150ms debounced hover/touch stream warming.
 * Never warms the same track ID twice in a session.
 */
export function predictiveWarmTrack(videoId) {
  if (!videoId || typeof videoId !== 'string') return;
  if (videoId.startsWith('track-') || videoId.startsWith('local-') || predictivelyWarmedIds.has(videoId)) {
    return;
  }
  if (predictiveWarmTimer) clearTimeout(predictiveWarmTimer);
  predictiveWarmTimer = setTimeout(() => {
    if (predictivelyWarmedIds.has(videoId)) return;
    predictivelyWarmedIds.add(videoId);
    warmTrack(videoId);
  }, 150);
}
