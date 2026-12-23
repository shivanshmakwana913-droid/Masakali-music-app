// SimpMusic-Inspired 3-Tier Synced Lyrics Engine (LRCLIB Exact -> LRCLIB Fuzzy -> YouTube Captions)
// Runs Tiers 1 & 2 directly from the client for 0ms server lag, with strict duration + artist matching.

const lyricsMemoryCache = new Map();
const inflightLyricsPromises = new Map();
const IGNORED_ARTISTS = new Set(['various artists', 'unknown', 'unknown artist', 'masakali']);

function cleanTrackTitle(title = '') {
  const base = String(title || '')
    .split(/\s*(?:\||•|\s-\s)\s*/)[0]
    .replace(/\(\s*from\s+["']?[^)"']+["']?\s*\)/gi, '')
    .replace(/\[\s*(?:official|4k|hd|hq|lyrical|audio|video|jukebox|full\s*song)[^\]]*\]/gi, '')
    .replace(/\(\s*(?:official|4k|hd|hq|lyrical|audio|video|jukebox|full\s*song)[^)]*\)/gi, '')
    .replace(/\b(feat\.?|ft\.?)\s+[^([\n]+/gi, '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\b(official\s*video|full\s*song|lyrical|audio|jukebox|4k)\b/gi, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return base || String(title || '').trim();
}

function normalizeTitleForCompare(str = '') {
  return cleanTrackTitle(str)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function titleMatchesCandidate(cleanTitle = '', candTrackName = '') {
  const qNorm = normalizeTitleForCompare(cleanTitle);
  const cNorm = normalizeTitleForCompare(candTrackName);
  if (!qNorm || !cNorm) return false;
  if (qNorm === cNorm || cNorm.includes(qNorm) || qNorm.includes(cNorm)) return true;

  const qTokens = qNorm.split(/\s+/).filter((w) => w.length >= 2);
  const cSet = new Set(cNorm.split(/\s+/).filter((w) => w.length >= 2));
  if (qTokens.length === 0 || cSet.size === 0) return false;
  const hits = qTokens.filter((w) => cSet.has(w)).length;
  return hits / qTokens.length >= 0.6;
}

function extractPrimaryArtists(artistStr = '') {
  return String(artistStr || '')
    .split(/,|&|\bfeat\.?\b|\bft\.?\b|\||\//i)
    .map((a) => a.toLowerCase().replace(/[^a-z0-9\s]/g, '').trim())
    .filter((a) => a.length >= 2 && !IGNORED_ARTISTS.has(a));
}

function artistMatchesCandidate(primaryArtists, candArtistName = '') {
  if (primaryArtists.length === 0) return true;
  const cNorm = String(candArtistName || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cNorm) return false;
  return primaryArtists.some((pa) => {
    if (cNorm.includes(pa) || pa.includes(cNorm)) return true;
    const tokens = pa.split(/\s+/).filter((w) => w.length >= 4 && w !== 'singh' && w !== 'kumar' && w !== 'sharma' && w !== 'music');
    return tokens.length > 0 && tokens.every((w) => cNorm.includes(w));
  });
}

function parseLrcOrPlain(candidate, fallbackDuration = 180) {
  if (!candidate) return null;
  if (candidate.syncedLyrics && candidate.syncedLyrics.trim()) {
    const parsed = [];
    for (const line of candidate.syncedLyrics.split('\n')) {
      const m = line.match(/\[(\d{2}):(\d{2}(?:\.\d{2,3})?)\](.*)/);
      if (m) {
        const totalSeconds = parseFloat((parseInt(m[1], 10) * 60 + parseFloat(m[2])).toFixed(2));
        const text = m[3].trim();
        if (text) parsed.push({ time: totalSeconds, text });
      }
    }
    if (parsed.length > 0) return { lyrics: parsed, isSynced: true, source: 'LRCLIB' };
  }
  if (candidate.plainLyrics && candidate.plainLyrics.trim()) {
    const lines = candidate.plainLyrics.split('\n').filter((l) => l.trim().length > 0);
    const estDur = fallbackDuration > 0 ? fallbackDuration : (candidate.duration || 180);
    const step = estDur / (lines.length || 1);
    const parsed = lines.map((text, i) => ({
      time: parseFloat((i * step).toFixed(1)),
      text: text.trim()
    }));
    if (parsed.length > 0) return { lyrics: parsed, isSynced: false, source: 'LRCLIB' };
  }
  return null;
}

async function fetchJsonSafe(url, timeoutMs = 3500) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (res.ok) return await res.json();
  } catch (_) {}
  return null;
}

/**
 * 3-Tier Synced Lyrics Pipeline:
 * 1. LRCLIB Exact Match (±3s duration + artist match)
 * 2. LRCLIB Fuzzy Search (<5s duration diff + artist match)
 * 3. Backend YouTube Captions / Transcript Fallback
 */
export async function fetchSimpMusicLyrics({
  trackTitle,
  artist = '',
  duration = 0,
  trackId = null,
  videoId = null,
  forceRefresh = false,
  apiBase = '/api'
}) {
  if (!trackTitle) return null;

  const cleanTitle = cleanTrackTitle(trackTitle) || trackTitle.trim();
  const primaryArtists = extractPrimaryArtists(artist);
  const primaryArtist = primaryArtists[0] || String(artist || '').trim();
  const numDuration = Number(duration) || 0;
  const vid = videoId || (trackId && !String(trackId).startsWith('track-') ? trackId : null);
  const cacheKey = (trackId || `${cleanTitle}___${primaryArtist}`).toLowerCase().trim();

  if (!forceRefresh && lyricsMemoryCache.has(cacheKey)) {
    return lyricsMemoryCache.get(cacheKey);
  }

  if (!forceRefresh) {
    try {
      const saved = localStorage.getItem(`as_music_lyrics_${cacheKey}`);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && Array.isArray(parsed.lyrics) && parsed.lyrics.length > 0) {
          lyricsMemoryCache.set(cacheKey, parsed);
          return parsed;
        }
      }
    } catch (_) {}
  }

  const saveAndReturn = (result) => {
    if (!result || !Array.isArray(result.lyrics) || result.lyrics.length === 0) return null;
    if (lyricsMemoryCache.size >= 80) lyricsMemoryCache.delete(lyricsMemoryCache.keys().next().value);
    lyricsMemoryCache.set(cacheKey, result);
    try {
      localStorage.setItem(`as_music_lyrics_${cacheKey}`, JSON.stringify(result));
      if (trackId && trackId !== cacheKey) {
        localStorage.setItem(`as_music_lyrics_${trackId}`, JSON.stringify(result));
      }
    } catch (_) {}
    return result;
  };

  if (!forceRefresh && inflightLyricsPromises.has(cacheKey)) {
    return inflightLyricsPromises.get(cacheKey);
  }

  const runFetch = (async () => {

  // Tier 1: LRCLIB Exact Match (±6s duration tolerance + strict title & artist validation)
  if (primaryArtist) {
    let exactUrl = `https://lrclib.net/api/get?track_name=${encodeURIComponent(cleanTitle)}&artist_name=${encodeURIComponent(primaryArtist)}`;
    if (numDuration > 0) exactUrl += `&duration=${Math.round(numDuration)}`;
    const exact = await fetchJsonSafe(exactUrl, 3200);
    if (exact && !exact.error) {
      const durOk = numDuration <= 0 || !exact.duration || Math.abs(exact.duration - numDuration) <= 6;
      if (
        durOk &&
        titleMatchesCandidate(cleanTitle, exact.trackName || exact.name || '') &&
        artistMatchesCandidate(primaryArtists, exact.artistName)
      ) {
        const parsed = parseLrcOrPlain(exact, numDuration);
        if (parsed) return saveAndReturn(parsed);
      }
    }
  }

  // Tier 2: LRCLIB Fuzzy Search with Strict Title + Artist + Duration (±6s) Scoring
  const searchQuery = `${cleanTitle} ${primaryArtist}`.trim();
  const fuzzyList = await fetchJsonSafe(`https://lrclib.net/api/search?q=${encodeURIComponent(searchQuery)}`, 3500);
  if (Array.isArray(fuzzyList) && fuzzyList.length > 0) {
    const scored = fuzzyList
      .filter((c) => {
        if (!c || (!c.syncedLyrics && !c.plainLyrics)) return false;
        if (!titleMatchesCandidate(cleanTitle, c.trackName || c.name || '')) return false;
        if (!artistMatchesCandidate(primaryArtists, c.artistName)) return false;
        if (numDuration > 0 && c.duration && Math.abs(c.duration - numDuration) > 6) return false;
        return true;
      })
      .sort((a, b) => {
        const aSynced = a.syncedLyrics ? 10 : 0;
        const bSynced = b.syncedLyrics ? 10 : 0;
        const aExact = normalizeTitleForCompare(a.trackName || '') === normalizeTitleForCompare(cleanTitle) ? 8 : 0;
        const bExact = normalizeTitleForCompare(b.trackName || '') === normalizeTitleForCompare(cleanTitle) ? 8 : 0;
        const aDiff = numDuration > 0 && a.duration ? Math.abs(a.duration - numDuration) : 0;
        const bDiff = numDuration > 0 && b.duration ? Math.abs(b.duration - numDuration) : 0;
        return (bSynced + bExact - bDiff) - (aSynced + aExact - aDiff);
      });

    if (scored.length > 0) {
      const parsed = parseLrcOrPlain(scored[0], numDuration);
      if (parsed) return saveAndReturn(parsed);
    }
  }

  // Tier 3: Optional Backend Captions Fallback (skipped when running 100% client-side)
  if (apiBase) {
    try {
      let url = `${apiBase}/lyrics?track=${encodeURIComponent(cleanTitle)}&artist=${encodeURIComponent(artist || '')}&duration=${numDuration}`;
      if (vid) url += `&videoId=${encodeURIComponent(vid)}`;
      const data = await fetchJsonSafe(url, 4000);
      if (data && Array.isArray(data.lyrics) && data.lyrics.length > 0) {
        return saveAndReturn({
          lyrics: data.lyrics,
          isSynced: Boolean(data.synced),
          source: data.source || 'YouTube Captions'
        });
      }
    } catch (_) {}
  }

  return null;
  })();

  inflightLyricsPromises.set(cacheKey, runFetch);
  try {
    return await runFetch;
  } finally {
    inflightLyricsPromises.delete(cacheKey);
  }
}
