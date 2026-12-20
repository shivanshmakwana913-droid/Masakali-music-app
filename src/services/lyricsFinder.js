// Masakali Part A: Exact "Lyrics-to-Song" Search Engine
// 3-Step Pipeline:
// 1. Query Intent & Hinglish Normalization
// 2. Parallel Full-Text Lyric Index Lookup (Genius Full-Text + YouTube Music Songs + LRCLIB)
// 3. Original Track Verification & Audio Bridge + Anti-Garbage Filter

import { searchYouTubeDirect, normalizeSongCoreTitle } from './ytEngine.js';

const NOISE_WORDS_REGEX = /\b(song|songs|full\s*song|lyrics?|lyrical|mp3|audio|video|official|hd|4k|download|whatsapp\s*status|status|ringtone)\b/gi;
const GARBAGE_VERSION_REGEX = /\b(slowed|reverb|8d|ringtone|karaoke|cover|mashup|status|instrumental|nightcore|sped\s*up|lofi|lo-fi)\b/i;

export function normalizeHinglishText(str = '') {
  return String(str || '')
    .toLowerCase()
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\bsapnon\b/g, 'sapno')
    .replace(/\baayege\b/g, 'aayegi')
    .replace(/\bpyaar\b/g, 'pyar')
    .replace(/\bjindagi\b/g, 'zindagi')
    .replace(/\bishk\b/g, 'ishq')
    .replace(/\bdiwana\b/g, 'deewana')
    .replace(/\bintezar\b/g, 'intezaar')
    .replace(/\btujhko\b/g, 'tujko')
    .replace(/\bmujhe\b/g, 'muje')
    .replace(/[^a-z0-9\u0900-\u097f\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function cleanLyricQuery(query = '') {
  const cleaned = String(query || '')
    .replace(NOISE_WORDS_REGEX, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || String(query || '').trim();
}

export function isLyricPhraseQuery(query = '') {
  const cleaned = cleanLyricQuery(query);
  const words = cleaned.split(/\s+/).filter(Boolean);
  const looksLikeCategory = /\b(hits|bollywood|punjabi|hindi|chill|romantic|acoustic|unplugged|chartbusters|playlist|remix|mix|latest|trending|devotional|bhajan|retro|evergreen|202\d)\b/i.test(cleaned);
  return words.length >= 3 && !looksLikeCategory;
}

/**
 * Source 1: Genius Full-Text Lyric Search (searches inside full song lyrics)
 * Uses direct Genius search API with silent CORS-proxy fallback, capped at 2.8s.
 */
async function searchGeniusFullTextLyrics(cleanQuery) {
  if (!cleanQuery) return [];
  const geniusUrl = `https://genius.com/api/search/multi?q=${encodeURIComponent(cleanQuery)}`;
  const endpoints = [
    geniusUrl,
    `https://corsproxy.io/?${encodeURIComponent(geniusUrl)}`
  ];

  const parseGenius = (json) => {
    const sections = Array.isArray(json?.response?.sections) ? json.response.sections : [];
    const hits = [];
    for (const sec of sections) {
      if (sec?.type !== 'lyric' && sec?.type !== 'song' && sec?.type !== 'top_hit') continue;
      for (const h of sec?.hits || []) {
        const res = h?.result;
        if (!res?.title || !res?.primary_artist?.name) continue;
        const snippet = (h?.highlights || []).map((hl) => hl?.value).find(Boolean) || '';
        const cleanSnippet = String(snippet)
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 120);
        hits.push({
          title: String(res.title).replace(/\([^)]*\)/g, '').trim() || res.title,
          artist: String(res.primary_artist.name).split(',')[0].trim(),
          matchedLyricLine: cleanSnippet || cleanQuery,
          lyricMatchTier: sec.type === 'lyric' ? 3 : 2,
          source: 'genius'
        });
      }
    }
    if (hits.length === 0) throw new Error('No Genius lyric hits');
    return hits.slice(0, 4);
  };

  try {
    return await Promise.any(
      endpoints.map((ep) =>
        fetch(ep, { signal: AbortSignal.timeout(2600) })
          .then((r) => {
            if (!r.ok) throw new Error(`Genius ${r.status}`);
            return r.json();
          })
          .then(parseGenius)
      )
    );
  } catch {
    return [];
  }
}

/**
 * Source 2: YouTube Music / Piped "songs" search (indexes full lyrics natively)
 */
async function searchYouTubeSongsByLyric(cleanQuery) {
  if (!cleanQuery) return [];
  try {
    const tracks = await Promise.race([
      searchYouTubeDirect(`"${cleanQuery}"`, 10),
      new Promise((resolve) => setTimeout(() => resolve([]), 2600))
    ]);
    return Array.isArray(tracks) ? tracks : [];
  } catch {
    return [];
  }
}

/**
 * Source 3: LRCLIB full-text synced/plain fallback
 */
async function searchLrclibFallback(cleanQuery) {
  if (!cleanQuery) return [];
  try {
    const res = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(cleanQuery)}`, {
      signal: AbortSignal.timeout(2200)
    });
    if (!res.ok) return [];
    const list = await res.json();
    if (!Array.isArray(list)) return [];

    const normPhrase = normalizeHinglishText(cleanQuery);
    const tokens = normPhrase.split(/\s+/).filter((w) => w.length >= 2);
    const matches = [];

    for (const c of list.slice(0, 12)) {
      if (!c?.trackName || !c?.artistName) continue;
      const body = `${c.syncedLyrics || ''} ${c.plainLyrics || ''}`;
      const normBody = normalizeHinglishText(body);
      if (!normBody) continue;

      const exact = Boolean(normPhrase.length >= 4 && normBody.includes(normPhrase));
      const tokenHits = tokens.filter((t) => normBody.includes(t)).length;
      if (!exact && tokenHits < Math.min(2, tokens.length)) continue;

      let bestLine = '';
      for (const rawLine of body.split(/\r?\n/)) {
        const text = rawLine.replace(/^\[\d{1,2}:\d{2}(?:\.\d{1,3})?\]\s*/, '').trim();
        if (!text) continue;
        const nl = normalizeHinglishText(text);
        if ((exact && nl.includes(normPhrase)) || tokens.some((t) => nl.includes(t))) {
          bestLine = text;
          break;
        }
      }

      matches.push({
        title: String(c.trackName).replace(/\([^)]*\)/g, '').trim() || c.trackName,
        artist: String(c.artistName).split(',')[0].trim(),
        matchedLyricLine: bestLine || cleanQuery,
        lyricMatchTier: exact ? 3 : 2,
        source: 'lrclib'
      });
    }
    return matches.slice(0, 4);
  } catch {
    return [];
  }
}

/**
 * Anti-Garbage Filter: penalizes/excludes non-original versions unless user explicitly requested them.
 */
export function filterOriginalTrackVersions(tracks = [], rawQuery = '') {
  const wantsGarbage = GARBAGE_VERSION_REGEX.test(String(rawQuery || ''));
  if (wantsGarbage) return tracks;

  const clean = [];
  const fallback = [];
  for (const t of tracks) {
    if (!t?.id) continue;
    const text = `${t.title || ''} ${t.album || ''}`;
    if (GARBAGE_VERSION_REGEX.test(text)) {
      fallback.push(t);
    } else {
      clean.push(t);
    }
  }
  return clean.length > 0 ? clean : fallback;
}

/**
 * 3-Step Exact Lyrics-to-Song Resolver
 * Returns { verifiedTracks, lyricMatchInfo, correctedQuery }
 */
export async function findSongByLyrics(rawQuery) {
  const cleanQ = cleanLyricQuery(rawQuery);
  if (!cleanQ || !isLyricPhraseQuery(rawQuery)) {
    return { verifiedTracks: [], lyricMatchInfo: null, correctedQuery: null };
  }

  // Step 2: Parallel full-text lookup across Genius + YouTube Music Songs + LRCLIB
  const [geniusHits, ytmTracks, lrclibHits] = await Promise.all([
    searchGeniusFullTextLyrics(cleanQ),
    searchYouTubeSongsByLyric(cleanQ),
    searchLrclibFallback(cleanQ)
  ]);

  const lyricCandidates = [...geniusHits, ...lrclibHits];
  const topCandidate = lyricCandidates[0] || null;

  // Step 3: Audio Bridge — resolve playable original track from canonicalTitle + primaryArtist
  let bridgedTracks = [];
  if (topCandidate) {
    const bridgeQuery = `${topCandidate.title} ${topCandidate.artist}`.trim();
    const fetched = await Promise.race([
      searchYouTubeDirect(bridgeQuery, 8).catch(() => []),
      new Promise((resolve) => setTimeout(() => resolve([]), 2400))
    ]);
    const filtered = filterOriginalTrackVersions(fetched, rawQuery);
    const normCandTitle = normalizeSongCoreTitle(topCandidate.title);

    bridgedTracks = filtered.map((t, idx) => {
      const matchesTitle = normCandTitle && normalizeSongCoreTitle(t.title).includes(normCandTitle);
      return {
        ...t,
        matchedFromLyrics: idx === 0 || matchesTitle,
        matchedLyricLine: topCandidate.matchedLyricLine,
        lyricMatchTier: idx === 0 || matchesTitle ? topCandidate.lyricMatchTier : (t.lyricMatchTier || 1),
        lyricMatchScore: (idx === 0 || matchesTitle ? 320 : 120)
      };
    });
  }

  // Merge with YTM lyric-indexed song results (filtered for originals)
  const cleanYtm = filterOriginalTrackVersions(ytmTracks, rawQuery).map((t, idx) => ({
    ...t,
    matchedFromLyrics: t.matchedFromLyrics || (idx === 0 && !topCandidate),
    matchedLyricLine: t.matchedLyricLine || topCandidate?.matchedLyricLine || cleanQ,
    lyricMatchTier: t.lyricMatchTier || (idx === 0 ? 2 : 1),
    lyricMatchScore: t.lyricMatchScore || (idx === 0 ? 220 : 100)
  }));

  const seenIds = new Set();
  const merged = [];
  for (const t of [...bridgedTracks, ...cleanYtm]) {
    if (!t?.id || seenIds.has(t.id)) continue;
    seenIds.add(t.id);
    merged.push(t);
  }

  const best = merged[0] || null;
  const lyricMatchInfo = topCandidate
    ? {
        title: topCandidate.title,
        artist: topCandidate.artist,
        matchedLyricLine: topCandidate.matchedLyricLine
      }
    : best
      ? {
          title: best.title,
          artist: best.artist,
          matchedLyricLine: cleanQ
        }
      : null;

  return {
    verifiedTracks: merged,
    lyricMatchInfo,
    correctedQuery: topCandidate ? `${topCandidate.title} ${topCandidate.artist}`.trim() : null
  };
}
