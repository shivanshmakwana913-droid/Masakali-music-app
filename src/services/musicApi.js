import { fetchSimpMusicLyrics } from './lyricsEngine.js';
import {
  searchYouTubeDirect,
  fetchYouTubeAutocomplete,
  getYouTubeUpNext,
  fetchClientTrending,
  getHighResYtThumb,
  rankOfficialTracks,
  normalizeSongCoreTitle,
  fetchYouTubeAudioStream,
  getTrackMeta,
  isValidYouTubeId
} from './ytEngine.js';

// Masakali - 100% Client-Side SimpMusic-Style Music, Radio & Lyrics Service
// Zero Render backend dependency: YouTube IFrame + Piped/Invidious + JioSaavn Mirror + LRCLIB

export const API_ROOT = '';
export const API_BASE = '';

export const FALLBACK_COVER_SVG =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400" width="400" height="400">
  <defs>
    <radialGradient id="cardBg" cx="50%" cy="45%" r="65%">
      <stop offset="0%" stop-color="#141420" />
      <stop offset="55%" stop-color="#09090D" />
      <stop offset="100%" stop-color="#050507" />
    </radialGradient>
  </defs>
  <rect width="400" height="400" fill="url(#cardBg)" />
  <g transform="translate(135, 130) scale(1.3)" opacity="0.95">
    <path d="M 27 32 C 25 32, 24 33, 27 34 C 29 35, 30 38, 30 42 C 30 49, 34 57, 40 62 C 38 61, 35 61, 32 63 C 27 66, 24 72, 26 77 C 29 82, 36 84, 42 81 C 46 78, 48 73, 46 67 L 46 45 C 46 41, 50 37, 56 34 C 62 31, 70 26, 76 21 C 74 27, 68 36, 60 43 C 65 42, 70 41, 73 39 C 67 47, 58 53, 50 54 C 51 57, 54 62, 59 66 C 61 68, 63 70, 63 70 C 60 67, 55 62, 51 61 C 48 61, 46 62, 45 64 L 44 47 C 41 39, 36 33, 31 29 C 29 27, 28 26, 27 28 C 26 29, 26 31, 27 32 Z" fill="#FFFFFF" />
    <circle cx="32" cy="28" r="2.2" fill="#050507" />
  </g>
  <text x="200" y="325" text-anchor="middle" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif" font-weight="700" font-size="14" fill="rgba(255,255,255,0.45)" letter-spacing="4">MASAKALI</text>
</svg>`);

export function getHighResThumbnail(url, videoId) {
  return getHighResYtThumb(url, videoId);
}

export function getReliableThumbnail(url, videoId) {
  return getHighResYtThumb(url, videoId);
}

export function handleCoverImageError(e, videoId) {
  const img = e?.currentTarget;
  if (!img) return;
  const vid = videoId && /^[a-zA-Z0-9_-]{11}$/.test(videoId) ? videoId : null;
  const step = Number(img.dataset.coverStep || 0);

  if (vid && step === 0) {
    img.dataset.coverStep = '1';
    img.src = `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`;
    return;
  }
  if (vid && step === 1) {
    img.dataset.coverStep = '2';
    img.src = `https://i.ytimg.com/vi/${vid}/mqdefault.jpg`;
    return;
  }
  if (step < 3) {
    img.dataset.coverStep = '3';
    img.src = '/logo.png';
  }
}

// Client-side architecture is always immediately online (zero Render cold start)
export async function checkBackendStatus() {
  return { online: true, engine: 'client-direct-yt' };
}

export async function wakeUpBackend(onWakingChange) {
  if (typeof onWakingChange === 'function') onWakingChange(false);
  return { online: true, engine: 'client-direct-yt' };
}

const searchLruCache = new Map();
const inflightSearchPromises = new Map();
const lrclibSearchCache = new Map();
const SEARCH_CACHE_TTL_MS = 10 * 60 * 1000;
const radioUpNextCache = new Map();
const RADIO_CACHE_TTL_MS = 5 * 60 * 1000;

function normalizeLyricCompareText(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractBestLyricLineClient(entry, queryTokens, normPhrase) {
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
  if (lines.length === 0) {
    return { matchedLyricLine: null, lyricTimestampSeconds: null, bestLineHits: 0, hasExactLine: false };
  }

  let best = lines[0];
  let bestScore = -1;
  let bestHits = 0;
  let hasExactLine = false;

  for (const line of lines) {
    const low = normalizeLyricCompareText(line.text);
    const exactInLine = Boolean(normPhrase && normPhrase.length >= 4 && low.includes(normPhrase));
    let hits = 0;
    for (const tok of queryTokens) {
      if (low.includes(tok)) hits += 1;
    }
    const lineScore = (exactInLine ? 100 : 0) + hits * 10;
    if (lineScore > bestScore) {
      bestScore = lineScore;
      bestHits = hits;
      hasExactLine = exactInLine;
      best = line;
    }
  }
  return bestHits > 0 || hasExactLine
    ? { matchedLyricLine: best.text, lyricTimestampSeconds: best.ts, bestLineHits: bestHits, hasExactLine }
    : { matchedLyricLine: null, lyricTimestampSeconds: null, bestLineHits: 0, hasExactLine: false };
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

async function fetchLiveLyricMatches(cleanQ) {
  const words = cleanQ.split(/\s+/).filter(Boolean);
  const looksLikeCategory = /\b(hits|songs?|bollywood|punjabi|hindi|chill|romantic|acoustic|unplugged|chartbusters|playlist|remix|mix|latest|trending|devotional|bhajan|retro|evergreen|ghazal|202\d)\b/i.test(cleanQ);
  if (words.length < 2 || looksLikeCategory) return [];

  const normPhrase = normalizeLyricCompareText(cleanQ);
  const tokens = normPhrase.split(/\s+/).filter((w) => w.length >= 2);
  if (tokens.length === 0) return [];
  if (lrclibSearchCache.has(normPhrase)) return lrclibSearchCache.get(normPhrase);

  try {
    const lrcRes = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(cleanQ)}`, {
      signal: AbortSignal.timeout(2200)
    });
    if (!lrcRes.ok) return [];
    const list = await lrcRes.json();
    if (!Array.isArray(list) || list.length === 0) return [];

    const bySong = new Map();
    for (const c of list) {
      if (!c?.trackName || !c?.artistName) continue;
      const rawBody = `${c.plainLyrics || ''} ${c.syncedLyrics || ''}`;
      const normBody = normalizeLyricCompareText(rawBody);
      if (!normBody) continue;

      const snippet = extractBestLyricLineClient(c, tokens, normPhrase);
      if (!snippet.matchedLyricLine) continue;

      let totalBodyHits = 0;
      for (const tok of tokens) {
        if (normBody.includes(tok)) totalBodyHits += 1;
      }

      const exactPhraseInBody = Boolean(normPhrase.length >= 4 && normBody.includes(normPhrase));
      const lineCoverage = snippet.bestLineHits / tokens.length;
      const bodyCoverage = totalBodyHits / tokens.length;

      // Tier 3: Exact Lyrics Match, Tier 2: Strong Lyrics Match, Tier 1: Partial Lyrics Match
      let lyricMatchTier = 0;
      if (snippet.hasExactLine || exactPhraseInBody) {
        lyricMatchTier = 3;
      } else if (
        (tokens.length >= 2 && snippet.bestLineHits === tokens.length) ||
        (bodyCoverage >= 0.85 && lineCoverage >= 0.65)
      ) {
        lyricMatchTier = 2;
      } else if (totalBodyHits >= Math.min(2, tokens.length) && (lineCoverage >= 0.5 || bodyCoverage >= 0.6)) {
        lyricMatchTier = 1;
      }
      if (lyricMatchTier === 0) continue;

      const lyricMatchScore =
        lyricMatchTier * 100 +
        snippet.bestLineHits * 12 +
        totalBodyHits * 6 +
        getTasteArtistBoost(c.artistName) * 0.2;

      const cleanTrack = c.trackName.replace(/\([^)]*\)/g, '').trim() || c.trackName;
      const cleanArtist = c.artistName.split(',')[0].trim();
      const dedupeKey = `${cleanTrack.toLowerCase().replace(/[^a-z0-9]/g, '')}::${cleanArtist.toLowerCase().replace(/[^a-z0-9]/g, '')}`;

      const candidate = {
        title: cleanTrack,
        artist: cleanArtist,
        resolvedQuery: `${cleanTrack} ${cleanArtist}`.trim(),
        matchedLyricLine: snippet.matchedLyricLine,
        lyricTimestampSeconds: snippet.lyricTimestampSeconds,
        lyricMatchTier,
        lyricMatchScore
      };

      const prev = bySong.get(dedupeKey);
      if (!prev || candidate.lyricMatchScore > prev.lyricMatchScore) {
        bySong.set(dedupeKey, candidate);
      }
    }

    const finalMatches = Array.from(bySong.values())
      .sort((a, b) => (b.lyricMatchTier - a.lyricMatchTier) || (b.lyricMatchScore - a.lyricMatchScore))
      .slice(0, 6);
    if (lrclibSearchCache.size >= 50) lrclibSearchCache.delete(lrclibSearchCache.keys().next().value);
    lrclibSearchCache.set(normPhrase, finalMatches);
    return finalMatches;
  } catch (_) {}
  return [];
}

function buildSearchSummaries(tracks) {
  const artistMap = new Map();
  const albumMap = new Map();
  const remixRegex = /\b(lofi|lo-fi|slowed|reverb|remix|mashup|unplugged|cover|reprise|8d|sped up|nightcore)\b/i;
  const liveRegex = /\b(live|concert|mtv|coke studio|acoustic session)\b/i;

  const tagged = tracks.map((t) => {
    const str = `${t.title || ''} ${t.album || ''}`;
    const versionType = remixRegex.test(str) ? 'remix' : liveRegex.test(str) ? 'live' : 'original';
    const primaryArtist = String(t.artist || '').split(/,|&|\bfeat\.?\b|\bft\.?\b/i)[0].trim();
    if (primaryArtist && !/^(various artists|unknown|youtube music)$/i.test(primaryArtist) && !artistMap.has(primaryArtist.toLowerCase())) {
      artistMap.set(primaryArtist.toLowerCase(), { name: primaryArtist, image: t.cover, sampleTrackId: t.id });
    }
    const alb = String(t.album || '').trim();
    if (alb && !/^(single|youtube music|audius|song)$/i.test(alb) && !albumMap.has(alb.toLowerCase())) {
      albumMap.set(alb.toLowerCase(), { name: alb, artist: primaryArtist || t.artist, cover: t.cover, sampleTrackId: t.id });
    }
    return { ...t, versionType };
  });

  return {
    tracks: tagged,
    artists: Array.from(artistMap.values()).slice(0, 12),
    albums: Array.from(albumMap.values()).slice(0, 12)
  };
}

/**
 * 100% Client-Side Parallel Catalog + LRCLIB Search (<500ms)
 */
export async function searchMusic(query, bustCache = false, page = 1, limit = 30) {
  if (!query || !query.trim()) {
    return { tracks: [], artists: [], albums: [], hasMore: false, correctedQuery: null, matchedFromLyrics: false, lyricMatchInfo: null, isRealBackend: true };
  }

  const cleanQ = query.trim();
  const safePage = Math.max(1, Number(page) || 1);
  const cacheKey = `${cleanQ.toLowerCase()}::p${safePage}`;

  if (!bustCache && searchLruCache.has(cacheKey)) {
    const entry = searchLruCache.get(cacheKey);
    if (entry && (!entry.expiresAt || entry.expiresAt > Date.now())) {
      searchLruCache.delete(cacheKey);
      searchLruCache.set(cacheKey, entry);
      return entry.payload;
    }
    searchLruCache.delete(cacheKey);
  }

  if (!bustCache && inflightSearchPromises.has(cacheKey)) {
    return inflightSearchPromises.get(cacheKey);
  }

  const runSearch = (async () => {
    const effectiveQ = safePage === 1 ? cleanQ : `${cleanQ} ${safePage === 2 ? 'lofi unplugged remix' : 'hits'}`;
  const [catalogTracks, liveLyricMatches] = await Promise.all([
    searchYouTubeDirect(effectiveQ, limit),
    safePage === 1 ? fetchLiveLyricMatches(cleanQ) : Promise.resolve([])
  ]);

  let tracks = Array.isArray(catalogTracks) ? [...catalogTracks] : [];
  let matchedFromLyrics = false;
  let lyricMatchInfo = null;
  let correctedQuery = null;

  if (safePage === 1 && Array.isArray(liveLyricMatches) && liveLyricMatches.length > 0) {
    const findBestCatalogMatch = (list, lyrMatch) => {
      const normLyrTitle = lyrMatch.title.toLowerCase().replace(/[^a-z0-9]/g, '');
      const normLyrArtist = (lyrMatch.artist || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      let bestIdx = -1;
      let bestScore = -1;
      list.forEach((t, idx) => {
        const nt = (t.title || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        const na = (t.artist || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        if (normLyrTitle && nt.includes(normLyrTitle)) {
          let s = 50 + getTasteArtistBoost(t.artist) + (t.isYouTube ? 20 : 0);
          if (normLyrArtist && na.includes(normLyrArtist)) s += 30;
          if (!/\b(lofi|lo-fi|slowed|reverb|cover|remix|karaoke)\b/i.test(t.title || '')) s += 20;
          if (s > bestScore) {
            bestScore = s;
            bestIdx = idx;
          }
        }
      });
      return bestIdx;
    };

    // Fetch missing top lyric-matched tracks (up to 2) if not already in catalog results
    const missingTargets = liveLyricMatches
      .slice(0, 2)
      .filter((m) => findBestCatalogMatch(tracks, m) === -1 && m.resolvedQuery);

    if (missingTargets.length > 0) {
      const fetchedLists = await Promise.race([
        Promise.all(
          missingTargets.map((m) => searchYouTubeDirect(m.resolvedQuery, 8).catch(() => []))
        ),
        new Promise((resolve) => setTimeout(() => resolve([]), 1800))
      ]);
      const existingIds = new Set(tracks.map((t) => t.id));
      const freshTracks = [];
      for (const list of fetchedLists) {
        for (const t of list) {
          if (t?.id && !existingIds.has(t.id)) {
            existingIds.add(t.id);
            freshTracks.push(t);
          }
        }
      }
      if (freshTracks.length > 0) {
        tracks = [...freshTracks, ...tracks];
      }
    }

    // Tag all matching catalog tracks with their highest lyrics match tier
    let topPinnedMatch = null;
    for (const m of liveLyricMatches) {
      const idx = findBestCatalogMatch(tracks, m);
      if (idx >= 0 && tracks[idx]) {
        const existingTier = Number(tracks[idx].lyricMatchTier) || 0;
        if (m.lyricMatchTier > existingTier) {
          tracks[idx] = {
            ...tracks[idx],
            lyricMatchTier: m.lyricMatchTier,
            lyricMatchScore: m.lyricMatchScore,
            matchedLyricLine: m.matchedLyricLine,
            lyricTimestampSeconds: m.lyricTimestampSeconds
          };
        }
        if (!topPinnedMatch) topPinnedMatch = m;
      }
    }

    if (topPinnedMatch) {
      matchedFromLyrics = true;
      lyricMatchInfo = {
        title: topPinnedMatch.title,
        artist: topPinnedMatch.artist,
        matchedLyricLine: topPinnedMatch.matchedLyricLine,
        lyricTimestampSeconds: topPinnedMatch.lyricTimestampSeconds
      };
      correctedQuery = topPinnedMatch.resolvedQuery;
    }
  }

  // Rank strictly by priority tier (Exact Lyrics > Strong Lyrics > Partial Lyrics > Exact Title > Title/Artist > Other)
  const rankedTracks = rankOfficialTracks(tracks, cleanQ);

  // Deduplicate songs by ID and by normalized (coreTitle + primaryArtist) while keeping the highest-ranked entry
  const dedupedTracks = [];
  const seenIds = new Set();
  const seenSongKeys = new Set();
  for (const t of rankedTracks) {
    if (!t?.id || seenIds.has(t.id)) continue;
    const primaryArtist = String(t.artist || '').split(/,|&|\bfeat\.?\b|\bft\.?\b/i)[0].trim().toLowerCase().replace(/[^a-z0-9]/g, '');
    const coreTitle = normalizeSongCoreTitle(t.title || '');
    const songKey = coreTitle && primaryArtist ? `${coreTitle}::${primaryArtist}` : '';
    if (songKey && seenSongKeys.has(songKey)) continue;
    seenIds.add(t.id);
    if (songKey) seenSongKeys.add(songKey);
    dedupedTracks.push(t);
  }

  const summaries = buildSearchSummaries(dedupedTracks);
  const payload = {
    tracks: summaries.tracks,
    artists: summaries.artists,
    albums: summaries.albums,
    hasMore: summaries.tracks.length >= 12 && safePage < 5,
    correctedQuery,
    matchedFromLyrics,
    lyricMatchInfo,
    isRealBackend: true
  };

  if (payload.tracks.length > 0) {
    if (searchLruCache.size >= 50) {
      searchLruCache.delete(searchLruCache.keys().next().value);
    }
    searchLruCache.set(cacheKey, { payload, expiresAt: Date.now() + SEARCH_CACHE_TTL_MS });
  }

  return payload;
  })();

  inflightSearchPromises.set(cacheKey, runSearch);
  try {
    return await runSearch;
  } finally {
    inflightSearchPromises.delete(cacheKey);
  }
}

export async function resolveClientBackupStream(track) {
  if (!track?.id && !track?.title) return null;
  const cached = track?.id ? getCachedStreamUrl(track.id) : null;
  if (cached?.url) return cached.url;

  const meta = (!track?.title && track?.id) ? getTrackMeta(track.id) : null;
  const title = track?.title || meta?.title || '';
  const artist = track?.artist || meta?.artist || '';
  const q = `${title} ${artist}`.trim();
  const candidates = [];

  if (q) {
    const parseSaavn = (j) => {
      const item = j?.data?.results?.[0] || j?.results?.[0];
      const dl = Array.isArray(item?.downloadUrl) ? item.downloadUrl : [];
      const pick = dl.find((d) => d.quality === '160kbps') || dl.find((d) => d.quality === '320kbps') || dl[dl.length - 1];
      const url = pick?.link || pick?.url;
      if (!url) throw new Error('No saavn mirror url');
      return String(url).replace('http://', 'https://');
    };

    candidates.push(
      fetch(`https://saavn.dev/api/search/songs?query=${encodeURIComponent(q)}&limit=3`, {
        signal: AbortSignal.timeout(2600)
      }).then((r) => (r.ok ? r.json() : null)).then(parseSaavn),
      fetch(`https://jiosaavn-api-privatecvc2.vercel.app/search/songs?query=${encodeURIComponent(q)}&limit=3`, {
        signal: AbortSignal.timeout(2600)
      }).then((r) => (r.ok ? r.json() : null)).then(parseSaavn),
      fetch(`https://discoveryprovider.audius.co/v1/tracks/search?query=${encodeURIComponent(q)}&app_name=Masakali`, {
        signal: AbortSignal.timeout(2800)
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          const first = (j?.data || []).find((t) => t?.id && (!t.duration || t.duration >= 75));
          if (!first?.id) throw new Error('No full-length audius track');
          return `https://discoveryprovider.audius.co/v1/tracks/${first.id}/stream?app_name=Masakali`;
        })
    );
  }

  if (isValidYouTubeId(track?.id)) {
    candidates.push(
      fetchYouTubeAudioStream(track.id).then((url) => {
        if (!url) throw new Error('No YT direct stream');
        return url;
      })
    );
  }

  if (candidates.length === 0) return null;

  try {
    const resolvedUrl = await Promise.any(candidates);
    if (resolvedUrl && track?.id) {
      if (resolvedDirectCache.size >= 150) {
        resolvedDirectCache.delete(resolvedDirectCache.keys().next().value);
      }
      resolvedDirectCache.set(track.id, { url: resolvedUrl, expiresAt: Date.now() + 5 * 60 * 60 * 1000 });
    }
    return resolvedUrl;
  } catch (_) {}
  return null;
}

export async function fetchSearchSuggestions(query) {
  return fetchYouTubeAutocomplete(query);
}

const TRENDING_CACHE_KEY = 'masakali_trending_cache_v2';
const TRENDING_CACHE_TTL_MS = 90 * 60 * 1000;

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

  try {
    const tracks = await fetchClientTrending();
    if (Array.isArray(tracks) && tracks.length > 0) {
      try {
        localStorage.setItem(TRENDING_CACHE_KEY, JSON.stringify({ savedAt: Date.now(), tracks }));
      } catch (_) {}
      return tracks;
    }
  } catch (_) {}

  try {
    const raw = localStorage.getItem(TRENDING_CACHE_KEY);
    if (raw) {
      const cached = JSON.parse(raw);
      if (Array.isArray(cached?.tracks) && cached.tracks.length > 0) return cached.tracks;
    }
  } catch (_) {}
  return [];
}

export async function fetchRelatedTracks(videoId, title, artist, excludeIds = []) {
  return getYouTubeUpNext(videoId, title, artist, excludeIds);
}

export async function fetchRadioTracks(videoId, title, artist, excludeIds = []) {
  const key = videoId || `${title}::${artist}`;
  const cached = key ? radioUpNextCache.get(key) : null;
  if (cached && cached.expiresAt > Date.now()) {
    const excl = new Set(Array.isArray(excludeIds) ? excludeIds : []);
    return cached.tracks.filter((t) => t?.id && !excl.has(t.id));
  }
  const tracks = await getYouTubeUpNext(videoId, title, artist, excludeIds);
  if (key && Array.isArray(tracks) && tracks.length > 0) {
    if (radioUpNextCache.size >= 40) {
      radioUpNextCache.delete(radioUpNextCache.keys().next().value);
    }
    radioUpNextCache.set(key, { tracks, expiresAt: Date.now() + RADIO_CACHE_TTL_MS });
  }
  return tracks;
}

export async function fetchNextMix(videoId, title, artist) {
  return getYouTubeUpNext(videoId, title, artist, []);
}

export async function generateMoodMix(prompt) {
  if (!prompt || !prompt.trim()) return { tracks: [], suggestedPreset: 'Flat' };
  const tracks = await searchYouTubeDirect(prompt.trim(), 20);
  const p = prompt.toLowerCase();
  const suggestedPreset = /8d|spatial/.test(p)
    ? '8D'
    : /bass|party|gym/.test(p)
    ? 'Bass Boost'
    : /vocal|acoustic|unplugged/.test(p)
    ? 'Vocal'
    : 'Flat';
  return { tracks, suggestedPreset };
}

// Listen Together local fallback stubs (serverless mode)
export async function createSyncRoom() {
  throw new Error('Listen Together rooms require a relay server');
}
export async function getSyncRoom() {
  throw new Error('Listen Together rooms require a relay server');
}
export async function syncRoomState() {
  return null;
}

export async function fetchLyrics(trackTitle, artist, duration = 0, trackId = null, forceRefresh = false, videoId = null) {
  return fetchSimpMusicLyrics({
    trackTitle,
    artist,
    duration,
    trackId,
    videoId,
    forceRefresh,
    apiBase: ''
  });
}

const resolvedDirectCache = new Map();
const inflightStreamPromises = new Map();

export function getCachedStreamUrl(videoId) {
  if (!videoId) return null;
  const hit = resolvedDirectCache.get(videoId);
  if (hit && hit.expiresAt > Date.now()) return hit;
  return null;
}

export async function resolveDirectStreamUrl(videoId, title = '', artist = '') {
  if (!videoId || String(videoId).startsWith('local-')) return null;
  const cached = getCachedStreamUrl(videoId);
  if (cached) return cached;

  const meta = !title ? getTrackMeta(videoId) : null;
  const resolvedTitle = title || meta?.title || '';
  const resolvedArtist = artist || meta?.artist || '';
  if (!resolvedTitle && !isValidYouTubeId(videoId)) return null;

  if (inflightStreamPromises.has(videoId)) {
    return inflightStreamPromises.get(videoId);
  }
  const p = resolveClientBackupStream({ id: videoId, title: resolvedTitle, artist: resolvedArtist })
    .then((url) => {
      if (url) {
        return getCachedStreamUrl(videoId) || { url, expiresAt: Date.now() + 5 * 60 * 60 * 1000 };
      }
      return null;
    })
    .finally(() => {
      inflightStreamPromises.delete(videoId);
    });
  inflightStreamPromises.set(videoId, p);
  return p;
}

export async function warmTrack(videoId, title = '', artist = '') {
  if (!videoId || String(videoId).startsWith('saavn_') || String(videoId).startsWith('local-')) return;
  if (getCachedStreamUrl(videoId)) return;
  resolveDirectStreamUrl(videoId, title, artist).catch(() => {});
}

export function predictiveWarmTrack(trackOrId, title = '', artist = '') {
  const id = typeof trackOrId === 'string' ? trackOrId : trackOrId?.id;
  if (!id || String(id).startsWith('saavn_') || String(id).startsWith('local-')) return;
  if (typeof trackOrId === 'object' && (trackOrId?.directAudioUrl || trackOrId?.streamUrl)) return;
  const t = title || (typeof trackOrId === 'object' ? trackOrId?.title : '') || '';
  const a = artist || (typeof trackOrId === 'object' ? trackOrId?.artist : '') || '';
  warmTrack(id, t, a);
}
