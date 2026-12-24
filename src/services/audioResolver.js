// Masakali Dual-Source Audio Resolver & Silent Fallback Engine
// Primary: JioSaavn high-bitrate AAC/MP4 direct streams + clean metadata/artwork
// Secondary Fallback: YouTube (Piped / Invidious) audio-only stream + Audius
// Zero user-facing technical errors; silent console logging & TTL caching.

import {
  fetchYouTubeAudioStream,
  searchYouTubeDirect,
  getTrackMeta,
  isValidYouTubeId,
  registerTrackMeta
} from './ytEngine.js';

const JIOSAAVN_MIRRORS = [
  'https://saavn.dev/api',
  'https://jiosaavn-api-privatecvc2.vercel.app'
];

const STREAM_CACHE_TTL_MS = 45 * 60 * 1000; // 45 minutes (keeps tokenized URLs fresh)
const MAX_STREAM_CACHE = 150;
const resolvedStreamCache = new Map();
const inflightResolves = new Map();

function decodeHtmlEntities(str = '') {
  return String(str || '')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&#039;/g, "'")
    .trim();
}

function setCachedStream(trackId, entry) {
  if (!trackId || !entry?.url) return;
  if (resolvedStreamCache.size >= MAX_STREAM_CACHE) {
    resolvedStreamCache.delete(resolvedStreamCache.keys().next().value);
  }
  resolvedStreamCache.set(trackId, {
    ...entry,
    expiresAt: Date.now() + STREAM_CACHE_TTL_MS
  });
}

export function getCachedResolvedAudio(trackId) {
  if (!trackId) return null;
  const hit = resolvedStreamCache.get(trackId);
  if (hit && hit.expiresAt > Date.now()) return hit;
  if (hit) resolvedStreamCache.delete(trackId);
  return null;
}

export function invalidateCachedAudio(trackId) {
  if (trackId) resolvedStreamCache.delete(trackId);
}

/**
 * Primary Source: JioSaavn API
 * Fetches high-bitrate (320kbps/160kbps) direct AAC/MP4 audio stream URL,
 * clean metadata, and high-res (500x500) artwork.
 */
async function resolveFromJioSaavn(query, timeoutMs = 3000, track = null) {
  if (!query && !track?.id) return null;

  // 1. Primary: Official JioSaavn 320kbps AAC/MP4 via serverless/backend proxy (/api/audio/stream?probe=1)
  if (typeof window !== 'undefined' && window.location?.origin?.startsWith('http')) {
    try {
      const params = new URLSearchParams({ probe: '1' });
      if (track?.id && String(track.id).startsWith('saavn_')) params.set('id', String(track.id));
      if (track?.title) params.set('title', String(track.title));
      else if (query) params.set('title', String(query));
      if (track?.artist) params.set('artist', String(track.artist));

      const res = await fetch(`/api/audio/stream?${params.toString()}`, {
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (res.ok) {
        const json = await res.json();
        if (json?.ok && json?.streamUrl) {
          return {
            url: json.streamUrl,
            source: 'jiosaavn',
            metadata: json.metadata || {}
          };
        }
      }
    } catch {}
  }

  if (!query) return null;

  const wantsVariant = /\b(slowed|reverb|8d|lofi|lo-fi|karaoke|ringtone|cover|remix|mashup)\b/i.test(query);
  const garbageRegex = /\b(slowed|reverb|8d|lofi|lo-fi|karaoke|ringtone|cover|remix|mashup)\b/i;

  const parseSaavnResponse = (json) => {
    const list = json?.data?.results || json?.results || [];
    const item = (wantsVariant
      ? list[0]
      : list.find((r) => !garbageRegex.test(String(r?.name || r?.title || '')))) || list[0];
    if (!item) throw new Error('No JioSaavn match');

    const dl = Array.isArray(item.downloadUrl) ? [...item.downloadUrl] : [];
    dl.sort((a, b) => (parseInt(b?.quality, 10) || 0) - (parseInt(a?.quality, 10) || 0));
    const pick = dl[0];
    const rawUrl = pick?.link || pick?.url;
    if (!rawUrl) throw new Error('No JioSaavn stream URL');

    const imgs = Array.isArray(item.image) ? item.image : [];
    const highResImg =
      imgs[imgs.length - 1]?.link ||
      imgs[imgs.length - 1]?.url ||
      imgs[0]?.link ||
      imgs[0]?.url ||
      null;

    const artists =
      item.artists?.primary?.map((a) => a.name).join(', ') ||
      item.primaryArtists ||
      '';

    return {
      url: String(rawUrl).replace('http://', 'https://'),
      source: 'jiosaavn',
      metadata: {
        title: decodeHtmlEntities(item.name || item.title || ''),
        artist: decodeHtmlEntities(artists),
        album: decodeHtmlEntities(item.album?.name || ''),
        duration: Number(item.duration || 0) || undefined,
        cover: highResImg ? String(highResImg).replace('http://', 'https://') : undefined
      }
    };
  };

  try {
    return await Promise.any(
      JIOSAAVN_MIRRORS.map((mirror) =>
        fetch(`${mirror}/search/songs?query=${encodeURIComponent(query)}&limit=3`, {
          signal: AbortSignal.timeout(timeoutMs)
        })
          .then((res) => {
            if (!res.ok) throw new Error(`JioSaavn ${res.status}`);
            return res.json();
          })
          .then(parseSaavnResponse)
      )
    );
  } catch {
    return null;
  }
}

/**
 * Secondary Fallback: YouTube (Piped / Invidious audio-only) + Audius
 * Uses videoId directly when available, or searches by "song title + artist name".
 */
async function resolveFromSecondaryFallback(track, query, timeoutMs = 2800) {
  const candidates = [];

  if (isValidYouTubeId(track?.id)) {
    candidates.push(
      fetchYouTubeAudioStream(track.id).then((url) => {
        if (!url) throw new Error('No direct YT audio stream');
        return { url, source: 'youtube-audio' };
      })
    );
  } else if (query) {
    candidates.push(
      searchYouTubeDirect(query, 4)
        .then(async (items) => {
          const ytMatch = (items || []).find((m) => isValidYouTubeId(m.id));
          if (!ytMatch) throw new Error('No YT fallback match');
          const url = await fetchYouTubeAudioStream(ytMatch.id);
          if (!url) throw new Error('No YT fallback audio stream');
          return { url, source: 'youtube-audio', youtubeId: ytMatch.id };
        })
    );
  }

  if (query) {
    candidates.push(
      fetch(
        `https://discoveryprovider.audius.co/v1/tracks/search?query=${encodeURIComponent(query)}&app_name=Masakali`,
        { signal: AbortSignal.timeout(timeoutMs) }
      )
        .then((res) => {
          if (!res.ok) throw new Error(`Audius ${res.status}`);
          return res.json();
        })
        .then((json) => {
          const wantsVariant = /\b(slowed|reverb|8d|lofi|lo-fi|karaoke|ringtone|cover|remix|mashup)\b/i.test(query);
          const garbageRegex = /\b(slowed|reverb|8d|lofi|lo-fi|karaoke|ringtone|cover|remix|mashup)\b/i;
          const titleTokens = String(track?.title || query)
            .toLowerCase()
            .replace(/[^a-z0-9\s]/g, ' ')
            .split(/\s+/)
            .filter((w) => w.length >= 3);

          const first = (json?.data || []).find((t) => {
            if (!t?.id || (t.duration && t.duration < 75)) return false;
            const tTitle = String(t.title || '');
            if (!wantsVariant && garbageRegex.test(tTitle)) return false;
            if (titleTokens.length > 0) {
              const lower = tTitle.toLowerCase();
              return titleTokens.some((tok) => lower.includes(tok));
            }
            return true;
          });
          if (!first?.id) throw new Error('No clean Audius match');
          return {
            url: `https://discoveryprovider.audius.co/v1/tracks/${first.id}/stream?app_name=Masakali`,
            source: 'audius'
          };
        })
    );
  }

  if (candidates.length === 0) return null;
  try {
    return await Promise.any(candidates);
  } catch {
    return null;
  }
}

/**
 * Resolve a playable audio stream for any track using Primary -> Secondary silent fallback.
 * Never throws or surfaces technical errors to UI.
 */
export async function resolvePlayableAudio(track, options = {}) {
  if (!track?.id && !track?.title) return null;
  const trackId = track?.id || `${track?.title}::${track?.artist || ''}`;
  const forceFallback = Boolean(options?.forceFallback);

  if (!forceFallback) {
    const cached = getCachedResolvedAudio(trackId);
    if (cached?.url) return cached;
  } else {
    invalidateCachedAudio(trackId);
  }

  const inflightKey = `${trackId}::${forceFallback ? 'fb' : 'pri'}`;
  if (inflightResolves.has(inflightKey)) {
    return inflightResolves.get(inflightKey);
  }

  const meta = !track?.title && track?.id ? getTrackMeta(track.id) : null;
  const title = track?.title || meta?.title || '';
  const artist = track?.artist || meta?.artist || '';
  const query = `${title} ${artist}`.trim();
  if (title) registerTrackMeta({ id: trackId, title, artist });

  const task = (async () => {
    try {
      // 1. Primary Source: JioSaavn high-bitrate direct AAC/MP4 (unless explicitly forcing secondary fallback)
      if (!forceFallback && (query || track?.id)) {
        const primary = await resolveFromJioSaavn(query, options?.timeoutMs || 3200, track);
        if (primary?.url) {
          setCachedStream(trackId, primary);
          return primary;
        }
      }

      // 2. Secondary Fallback: YouTube/Piped/Invidious audio-only + Audius
      const secondary = await resolveFromSecondaryFallback(track, query, options?.timeoutMs || 2800);
      if (secondary?.url) {
        setCachedStream(trackId, secondary);
        return secondary;
      }
    } catch (err) {
      console.warn('[audioResolver] Silent fallback exhausted:', track?.title || trackId, err?.message);
    }
    return null;
  })().finally(() => {
    inflightResolves.delete(inflightKey);
  });

  inflightResolves.set(inflightKey, task);
  return task;
}

/**
 * Silently pre-warm an upcoming track's stream URL into cache.
 */
export async function warmAudioStream(trackOrId, title = '', artist = '') {
  const id = typeof trackOrId === 'string' ? trackOrId : trackOrId?.id;
  if (!id || String(id).startsWith('local-')) return null;
  if (typeof trackOrId === 'object' && (trackOrId?.directAudioUrl || trackOrId?.streamUrl)) {
    return { url: trackOrId.directAudioUrl || trackOrId.streamUrl, source: trackOrId.source || 'direct' };
  }
  const cached = getCachedResolvedAudio(id);
  if (cached?.url) return cached;

  const trackObj = typeof trackOrId === 'object'
    ? trackOrId
    : { id, title, artist };
  return resolvePlayableAudio(trackObj).catch(() => null);
}
