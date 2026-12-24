// 100% Client-Side SimpMusic-Style YouTube Music Engine
// Zero Render backend required: YouTube Autocomplete + Piped/Invidious Race + JioSaavn Mirror + LRCLIB

const PIPED_MIRRORS = [
  'https://api.piped.private.coffee',
  'https://pipedapi.kavin.rocks',
  'https://pipedapi.us.projectsegfau.lt'
];

const INVIDIOUS_MIRRORS = [
  'https://invidious.nerdvpn.de',
  'https://inv.nadeko.net',
  'https://yewtu.be'
];

const JIOSAAVN_MIRRORS = [
  'https://saavn.dev/api',
  'https://jiosaavn-api-privatecvc2.vercel.app'
];

const MIRROR_COOLDOWN_MS = 120_000;
const mirrorCooldowns = new Map();
const trackMetaCache = new Map();

function getActiveMirrors(mirrors) {
  const now = Date.now();
  const healthy = mirrors.filter((m) => (mirrorCooldowns.get(m) || 0) <= now);
  return healthy.length > 0 ? healthy : mirrors;
}

function markMirrorFailed(mirror) {
  mirrorCooldowns.set(mirror, Date.now() + MIRROR_COOLDOWN_MS);
}

export function registerTrackMeta(track) {
  if (!track?.id || !track?.title) return;
  if (trackMetaCache.size >= 300) {
    trackMetaCache.delete(trackMetaCache.keys().next().value);
  }
  trackMetaCache.set(track.id, {
    id: track.id,
    title: track.title,
    artist: track.artist || ''
  });
}

export function getTrackMeta(id) {
  return id ? trackMetaCache.get(id) || null : null;
}

export function isValidYouTubeId(id) {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(id);
}

export function formatDuration(seconds = 0) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

export function normalizeSongCoreTitle(title = '') {
  return String(title || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\b(official|video|audio|lyric|lyrics|lyrical|full\s*song|hd|4k|8k|lofi|lo-fi|slowed|reverb|remix|unplugged|cover|reprise|mashup|version|karaoke|instrumental|8d|sped\s*up|nightcore)\b/gi, ' ')
    .replace(/[^a-z0-9]/g, '')
    .trim();
}

export function getHighResYtThumb(url, videoId) {
  if (isValidYouTubeId(videoId)) {
    return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  }
  if (url && typeof url === 'string' && url.startsWith('http')) {
    return url.replace('http://', 'https://');
  }
  return '/logo.png';
}

function extractYtIdFromUrl(urlOrId = '') {
  const s = String(urlOrId || '').trim();
  if (isValidYouTubeId(s)) return s;
  const m = s.match(/(?:v=|\/vi\/|youtu\.be\/|\/watch\?v=)([a-zA-Z0-9_-]{11})/);
  return m ? m[1] : null;
}

function normalizePipedItem(item) {
  const id = extractYtIdFromUrl(item?.url || item?.id);
  const duration = Number(item?.duration || 0);
  if (!id || !item?.title) return null;
  // Filter out shorts, reels, and clips under 90 seconds
  if (duration > 0 && duration < 90) return null;
  if (duration > 900) return null; // Skip 1-hour jukeboxes/compilations

  const artist = String(item.uploaderName || item.author || 'YouTube Music')
    .replace(/\s*-\s*Topic$/i, '')
    .trim();

  return {
    id,
    title: String(item.title).trim(),
    artist: artist || 'YouTube Music',
    album: 'YouTube Music',
    duration: duration || 210,
    durationFormatted: formatDuration(duration || 210),
    cover: getHighResYtThumb(item.thumbnail, id),
    thumbnail: getHighResYtThumb(item.thumbnail, id),
    source: 'youtube',
    isYouTube: true,
    isOfficialChannel: Boolean(item.uploaderVerified || /-\s*Topic|VEVO|T-Series|Sony Music|Zee Music|Saregama|YRF|Tips|Speed Records/i.test(item.uploaderName || '')),
    genre: 'Song',
    tags: ['YouTube Music']
  };
}

function normalizeInvidiousItem(item) {
  const id = extractYtIdFromUrl(item?.videoId || item?.id);
  const duration = Number(item?.lengthSeconds || 0);
  if (!id || !item?.title) return null;
  if (duration > 0 && duration < 90) return null;
  if (duration > 900) return null;

  const artist = String(item.author || 'YouTube Music')
    .replace(/\s*-\s*Topic$/i, '')
    .trim();

  return {
    id,
    title: String(item.title).trim(),
    artist: artist || 'YouTube Music',
    album: 'YouTube Music',
    duration: duration || 210,
    durationFormatted: formatDuration(duration || 210),
    cover: getHighResYtThumb(item.videoThumbnails?.[0]?.url, id),
    thumbnail: getHighResYtThumb(item.videoThumbnails?.[0]?.url, id),
    source: 'youtube',
    isYouTube: true,
    isOfficialChannel: Boolean(/-\s*Topic|VEVO|T-Series|Sony Music|Zee Music|Saregama|YRF|Tips|Speed Records/i.test(item.author || '')),
    genre: 'Song',
    tags: ['YouTube Music']
  };
}

function normalizeSaavnItem(item) {
  if (!item?.id || !(item.name || item.title)) return null;
  const duration = Number(item.duration || 0);
  if (duration > 0 && duration < 75) return null;

  const dl = Array.isArray(item.downloadUrl) ? [...item.downloadUrl] : [];
  dl.sort((a, b) => (parseInt(b?.quality, 10) || 0) - (parseInt(a?.quality, 10) || 0));
  const bestDl = dl[0];
  const dlLink = bestDl?.link || bestDl?.url;
  const imgList = Array.isArray(item.image) ? item.image : [];
  const bestImg = imgList[imgList.length - 1]?.link || imgList[imgList.length - 1]?.url || imgList[0]?.link || imgList[0]?.url || '/logo.png';
  const artists = item.artists?.primary?.map((a) => a.name).join(', ') || item.primaryArtists || 'Artist';

  return {
    id: `saavn_${item.id}`,
    title: String(item.name || item.title).replace(/&quot;/g, '"').replace(/&amp;/g, '&').trim(),
    artist: String(artists).replace(/&amp;/g, '&').trim(),
    album: item.album?.name || 'Single',
    duration: duration || 210,
    durationFormatted: formatDuration(duration || 210),
    cover: String(bestImg).replace('http://', 'https://'),
    thumbnail: String(bestImg).replace('http://', 'https://'),
    directAudioUrl: dlLink ? String(dlLink).replace('http://', 'https://') : null,
    audioUrl: dlLink ? String(dlLink).replace('http://', 'https://') : null,
    source: 'jiosaavn',
    isOfficialChannel: true,
    language: item.language || '',
    genre: item.language || 'Music',
    tags: ['JioSaavn', item.language || 'Music']
  };
}

/**
 * 1. Zero-CORS YouTube Autocomplete via JSONP (suggestqueries.google.com)
 */
export function fetchYouTubeAutocomplete(query) {
  const cleanQ = String(query || '').trim();
  if (cleanQ.length < 2 || typeof document === 'undefined') return Promise.resolve([]);

  return new Promise((resolve) => {
    const cbName = `masakaliYtSug_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    const script = document.createElement('script');
    let settled = false;

    const cleanup = () => {
      try { delete window[cbName]; } catch (_) { window[cbName] = undefined; }
      if (script.parentNode) script.parentNode.removeChild(script);
    };

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        cleanup();
        resolve([]);
      }
    }, 1500);

    window[cbName] = (data) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      const raw = Array.isArray(data?.[1]) ? data[1] : [];
      const list = raw
        .map((entry) => (Array.isArray(entry) ? entry[0] : entry))
        .filter((s) => typeof s === 'string' && s.trim())
        .slice(0, 7);
      resolve(list);
    };

    script.src = `https://suggestqueries.google.com/complete/search?client=youtube&ds=yt&q=${encodeURIComponent(cleanQ)}&callback=${cbName}`;
    script.onerror = () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        cleanup();
        resolve([]);
      }
    };
    document.head.appendChild(script);
  });
}

async function racePipedSearch(query) {
  return Promise.any(
    getActiveMirrors(PIPED_MIRRORS).map(async (mirror) => {
      try {
        const res = await fetch(`${mirror}/search?q=${encodeURIComponent(query)}&filter=music_songs`, {
          signal: AbortSignal.timeout(2000)
        });
        if (!res.ok) throw new Error(`Piped ${res.status}`);
        const data = await res.json();
        const items = (data?.items || []).map(normalizePipedItem).filter(Boolean);
        if (items.length === 0) throw new Error('Empty Piped');
        return items;
      } catch (err) {
        markMirrorFailed(mirror);
        throw err;
      }
    })
  );
}

async function raceInvidiousSearch(query) {
  return Promise.any(
    getActiveMirrors(INVIDIOUS_MIRRORS).map(async (mirror) => {
      try {
        const res = await fetch(`${mirror}/api/v1/search?q=${encodeURIComponent(query)}&type=video`, {
          signal: AbortSignal.timeout(2000)
        });
        if (!res.ok) throw new Error(`Invidious ${res.status}`);
        const data = await res.json();
        const items = (Array.isArray(data) ? data : []).map(normalizeInvidiousItem).filter(Boolean);
        if (items.length === 0) throw new Error('Empty Invidious');
        return items;
      } catch (err) {
        markMirrorFailed(mirror);
        throw err;
      }
    })
  );
}

async function raceSaavnSearch(query, limit = 25) {
  if (typeof window !== 'undefined' && window.location?.origin?.startsWith('http')) {
    try {
      const resp = await fetch(`/api/search/songs?q=${encodeURIComponent(query)}&limit=${limit}`, {
        signal: AbortSignal.timeout(2200)
      });
      if (resp.ok) {
        const data = await resp.json();
        if (Array.isArray(data?.tracks) && data.tracks.length > 0) {
          return data.tracks;
        }
      }
    } catch {}
  }

  return Promise.any(
    getActiveMirrors(JIOSAAVN_MIRRORS).map(async (mirror) => {
      try {
        const res = await fetch(`${mirror}/search/songs?query=${encodeURIComponent(query)}&limit=${limit}`, {
          signal: AbortSignal.timeout(2500)
        });
        if (!res.ok) throw new Error(`Saavn ${res.status}`);
        const data = await res.json();
        const raw = data?.data?.results || data?.results || [];
        const items = raw.map(normalizeSaavnItem).filter(Boolean);
        if (items.length === 0) throw new Error('Empty Saavn');
        return items;
      } catch (err) {
        markMirrorFailed(mirror);
        throw err;
      }
    })
  );
}

/**
 * Direct HTML5 audio stream extraction for a YouTube videoId via Piped / Invidious
 * Enables background & screen-off playback even for YouTube-only tracks.
 */
export async function fetchYouTubeAudioStream(videoId) {
  if (!isValidYouTubeId(videoId)) return null;
  try {
    return await Promise.any([
      ...getActiveMirrors(PIPED_MIRRORS).map(async (mirror) => {
        try {
          const res = await fetch(`${mirror}/streams/${videoId}`, { signal: AbortSignal.timeout(2200) });
          if (!res.ok) throw new Error(`Piped stream ${res.status}`);
          const data = await res.json();
          const streams = Array.isArray(data?.audioStreams) ? data.audioStreams : [];
          const sorted = [...streams]
            .filter((s) => s?.url && !s.videoOnly && (Number(s.bitrate) || 128000) >= 64000)
            .sort((a, b) => {
              const aMp4 = /mp4|m4a/i.test(a.mimeType || a.format || '') ? 1 : 0;
              const bMp4 = /mp4|m4a/i.test(b.mimeType || b.format || '') ? 1 : 0;
              if (aMp4 !== bMp4) return bMp4 - aMp4;
              return (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0);
            });
          if (!sorted[0]?.url) throw new Error('No Piped audio stream');
          return sorted[0].url;
        } catch (err) {
          markMirrorFailed(mirror);
          throw err;
        }
      }),
      ...getActiveMirrors(INVIDIOUS_MIRRORS).map(async (mirror) => {
        try {
          const res = await fetch(`${mirror}/api/v1/videos/${videoId}`, { signal: AbortSignal.timeout(2200) });
          if (!res.ok) throw new Error(`Invidious video ${res.status}`);
          const data = await res.json();
          const formats = Array.isArray(data?.adaptiveFormats) ? data.adaptiveFormats : [];
          const audioOnly = formats
            .filter((f) => f?.url && /^audio\//i.test(f.type || '') && (Number(f.bitrate) || 128000) >= 64000)
            .sort((a, b) => {
              const aMp4 = /mp4|m4a/i.test(a.type || '') ? 1 : 0;
              const bMp4 = /mp4|m4a/i.test(b.type || '') ? 1 : 0;
              if (aMp4 !== bMp4) return bMp4 - aMp4;
              return (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0);
            });
          if (!audioOnly[0]?.url) throw new Error('No Invidious audio stream');
          return audioOnly[0].url;
        } catch (err) {
          markMirrorFailed(mirror);
          throw err;
        }
      })
    ]);
  } catch (_) {
    return null;
  }
}

/**
 * Score and rank official original tracks #1 above covers, lo-fi, slowed, and remixes
 */
export function rankOfficialTracks(tracks, query) {
  const cleanQ = String(query || '').trim().toLowerCase();
  const normQ = cleanQ.replace(/[^a-z0-9]/g, '');
  const wantsVariant = /\b(lofi|lo-fi|slowed|reverb|remix|cover|reprise|mashup|8d|instrumental|karaoke|unplugged|sped up|nightcore|live)\b/i.test(cleanQ);
  const variantRegex = /\b(lofi|lo-fi|slowed|reverb|remix|cover|reprise|mashup|8d|instrumental|karaoke|unplugged|sped up|nightcore|1 min|shorts|ringtone|status)\b/i;
  const officialRegex = /\b(official|topic|t-series|sony music|zee music|saregama|yrf|tips|venus|speed records|coke studio)\b/i;
  const tokens = cleanQ.split(/\s+/).filter((w) => w.length >= 2);

  return [...tracks]
    .map((t, idx) => {
      const titleLow = String(t.title || '').toLowerCase();
      const artistLow = String(t.artist || '').toLowerCase();
      const normTitle = titleLow.replace(/[^a-z0-9]/g, '');
      const coreTitle = normalizeSongCoreTitle(t.title);

      const isExactTitle = Boolean(normQ && (normTitle === normQ || coreTitle === normQ));
      const isPrefixOrSubTitle = Boolean(normQ && (normTitle.startsWith(normQ) || coreTitle.startsWith(normQ) || normTitle.includes(normQ) || coreTitle.includes(normQ)));
      const tokenHits = tokens.filter((tok) => titleLow.includes(tok) || artistLow.includes(tok)).length;
      const isArtistOrTitleTokenMatch = Boolean(
        isPrefixOrSubTitle ||
        (cleanQ && artistLow.includes(cleanQ)) ||
        (tokens.length > 0 && tokenHits >= Math.ceil(tokens.length * 0.5))
      );

      // Priority Tiers:
      // 6: Exact Lyrics Match, 5: Strong Lyrics Match, 4: Partial Lyrics Match,
      // 3: Exact Song Title Match, 2: Song Title / Artist Match, 1: Other Relevant Results
      const lyricTier = Number(t.lyricMatchTier) || 0;
      let priorityTier = 1;
      if (lyricTier === 3) priorityTier = 6;
      else if (lyricTier === 2) priorityTier = 5;
      else if (lyricTier === 1) priorityTier = 4;
      else if (isExactTitle) priorityTier = 3;
      else if (isArtistOrTitleTokenMatch) priorityTier = 2;

      let score = Math.max(0, 30 - idx) + (Number(t.lyricMatchScore) || 0);
      if (t.directAudioUrl || t.source === 'jiosaavn') score += 35; // Direct HTML5 audio plays in background & with screen OFF
      else if (t.isYouTube) score += 12;
      if (t.isOfficialChannel || officialRegex.test(titleLow) || officialRegex.test(artistLow)) score += 45;

      if (isExactTitle) score += 110;
      else if (normQ && (normTitle.startsWith(normQ) || coreTitle.startsWith(normQ))) score += 50;
      else if (normQ && (normTitle.includes(normQ) || coreTitle.includes(normQ))) score += 25;

      score += tokenHits * 15;

      if (!wantsVariant && (variantRegex.test(titleLow) || variantRegex.test(artistLow))) {
        score -= 65;
      }

      return { t, priorityTier, score };
    })
    .sort((a, b) => (b.priorityTier - a.priorityTier) || (b.score - a.score))
    .map((x) => x.t);
}

/**
 * 2. Instant <500ms Client-Side YouTube + JioSaavn Parallel Search
 */
export async function searchYouTubeDirect(query, limit = 30) {
  const cleanQ = String(query || '').trim();
  if (!cleanQ) return [];

  const merged = [];
  const seenIds = new Set();
  const pushAll = (list) => {
    for (const item of list || []) {
      if (!item?.id || seenIds.has(item.id)) continue;
      seenIds.add(item.id);
      registerTrackMeta(item);
      merged.push(item);
    }
  };

  // Ultra-fast soft-race: finish immediately (80-180ms grace) once primary results arrive
  // instead of blocking 750ms+ on slow or dead mirrors.
  const tasks = [
    raceSaavnSearch(cleanQ, Math.min(25, limit)).then((list) => { pushAll(list); return list; }),
    racePipedSearch(cleanQ).then((list) => { pushAll(list); return list; }),
    raceInvidiousSearch(cleanQ).then((list) => { pushAll(list); return list; })
  ];

  await new Promise((resolve) => {
    let settledCount = 0;
    let resolvedEarly = false;
    let graceTimer = null;

    const finish = () => {
      if (resolvedEarly) return;
      resolvedEarly = true;
      if (graceTimer) clearTimeout(graceTimer);
      resolve();
    };

    tasks.forEach((p, idx) => {
      p.then((list) => {
        if (Array.isArray(list) && list.length > 0 && !graceTimer) {
          const graceMs = idx === 0 && list.length >= 8 ? 80 : 180;
          graceTimer = setTimeout(finish, graceMs);
        }
      })
        .catch(() => {})
        .finally(() => {
          settledCount += 1;
          if (settledCount >= tasks.length) finish();
        });
    });
  });

  // Audius fallback if all public mirrors were temporarily blocked
  if (merged.length === 0) {
    try {
      const aRes = await fetch(
        `https://discoveryprovider.audius.co/v1/tracks/search?query=${encodeURIComponent(cleanQ)}&app_name=Masakali&limit=20`,
        { signal: AbortSignal.timeout(3500) }
      );
      if (aRes.ok) {
        const aJson = await aRes.json();
        const wantsVariant = /\b(slowed|reverb|8d|lofi|lo-fi|karaoke|ringtone|cover|remix|mashup)\b/i.test(cleanQ);
        const garbageRegex = /\b(slowed|reverb|8d|lofi|lo-fi|karaoke|ringtone|cover|remix|mashup)\b/i;
        const aTracks = (aJson?.data || [])
          .filter((a) => {
            if (!a?.id || !a?.title || (a.duration && a.duration < 75)) return false;
            if (!wantsVariant && garbageRegex.test(a.title)) return false;
            return true;
          })
          .map((a) => ({
            id: `audius_${a.id}`,
            title: a.title,
            artist: a.user?.name || 'Artist',
            album: 'Audius',
            duration: Number(a.duration || 180),
            durationFormatted: formatDuration(a.duration || 180),
            cover: a.artwork?.['480x480'] || a.artwork?.['150x150'] || '/logo.png',
            audioUrl: `https://discoveryprovider.audius.co/v1/tracks/${a.id}/stream?app_name=Masakali`,
            directAudioUrl: `https://discoveryprovider.audius.co/v1/tracks/${a.id}/stream?app_name=Masakali`,
            source: 'audius',
            genre: a.genre || 'Music',
            tags: ['Audius']
          }));
        pushAll(aTracks);
      }
    } catch (_) {}
  }

  return rankOfficialTracks(merged, cleanQ).slice(0, limit);
}

async function fetchSaavnSuggestions(saavnId) {
  if (!saavnId) return [];
  const cleanId = String(saavnId).replace(/^saavn_/, '');
  if (!cleanId) return [];
  return Promise.any(
    getActiveMirrors(JIOSAAVN_MIRRORS).map(async (mirror) => {
      try {
        const res = await fetch(`${mirror}/songs/${encodeURIComponent(cleanId)}/suggestions?limit=15`, {
          signal: AbortSignal.timeout(2200)
        });
        if (!res.ok) throw new Error(`Saavn suggestions ${res.status}`);
        const data = await res.json();
        const raw = data?.data || data?.results || [];
        const items = (Array.isArray(raw) ? raw : []).map(normalizeSaavnItem).filter(Boolean);
        if (items.length === 0) throw new Error('Empty Saavn suggestions');
        return items.map((t) => ({ ...t, isNativeRelated: true }));
      } catch (err) {
        markMirrorFailed(mirror);
        throw err;
      }
    })
  );
}

/**
 * 3. True YouTube-Style + JioSaavn "Up Next" Infinite Radio Flow
 */
export async function getYouTubeUpNext(videoId, title = '', artist = '', excludeIds = []) {
  const excludedSet = new Set(Array.isArray(excludeIds) ? excludeIds : []);
  if (videoId) excludedSet.add(videoId);

  const isSaavn = typeof videoId === 'string' && videoId.startsWith('saavn_');
  let ytId = isValidYouTubeId(videoId) ? videoId : null;
  let related = [];

  if (isSaavn) {
    try {
      const saavnRelated = await fetchSaavnSuggestions(videoId);
      if (Array.isArray(saavnRelated) && saavnRelated.length > 0) {
        related = [...saavnRelated];
      }
    } catch (_) {}
  }

  // Only resolve ytId via search if we don't already have strong native suggestions
  if (!ytId && related.length < 8 && title) {
    try {
      const ytMatches = await Promise.any([
        racePipedSearch(`${title} ${artist}`.trim()),
        raceInvidiousSearch(`${title} ${artist}`.trim())
      ]);
      const firstYt = (ytMatches || []).find((m) => isValidYouTubeId(m.id));
      if (firstYt) ytId = firstYt.id;
    } catch (_) {}
  }

  if (ytId) {
    try {
      const ytRelated = await Promise.any([
        ...getActiveMirrors(PIPED_MIRRORS).map(async (mirror) => {
          try {
            const res = await fetch(`${mirror}/streams/${ytId}`, { signal: AbortSignal.timeout(2000) });
            if (!res.ok) throw new Error('Piped streams err');
            const data = await res.json();
            const items = (data?.relatedStreams || []).map(normalizePipedItem).filter(Boolean);
            if (items.length === 0) throw new Error('No relatedStreams');
            return items.map((t) => ({ ...t, isNativeRelated: true }));
          } catch (err) {
            markMirrorFailed(mirror);
            throw err;
          }
        }),
        ...getActiveMirrors(INVIDIOUS_MIRRORS).map(async (mirror) => {
          try {
            const res = await fetch(`${mirror}/api/v1/videos/${ytId}`, { signal: AbortSignal.timeout(2000) });
            if (!res.ok) throw new Error('Invidious videos err');
            const data = await res.json();
            const items = (data?.recommendedVideos || []).map(normalizeInvidiousItem).filter(Boolean);
            if (items.length === 0) throw new Error('No recommendedVideos');
            return items.map((t) => ({ ...t, isNativeRelated: true }));
          } catch (err) {
            markMirrorFailed(mirror);
            throw err;
          }
        })
      ]);
      if (Array.isArray(ytRelated) && ytRelated.length > 0) {
        related = [...related, ...ytRelated];
      }
    } catch (_) {}
  }

  // Vibe-aware fallback/enrichment search so Up Next always has same-genre, same-language tracks
  if (related.length < 10) {
    const primaryArtist = String(artist || '').split(/,|&|\bfeat\.?\b|\bft\.?\b/i)[0].trim();
    const seedText = `${title} ${artist}`.toLowerCase();
    let vibeSuffix = 'songs';
    if (/\b(rap|hip.?hop|badshah|honey singh|raftaar|divine|krsna|emiway|mc stan|paradox|drake|eminem)\b/i.test(seedText)) {
      vibeSuffix = 'rap hip hop songs';
    } else if (/\b(punjabi|karan aujla|diljit|moosewala|ap dhillon|shubh|b praak|guru randhawa|harrdy sandhu)\b/i.test(seedText)) {
      vibeSuffix = 'punjabi hit songs';
    } else if (/\b(sad|dard|tanhai|heartbreak|judai|bewafa|channa mereya|agar tum saath)\b/i.test(seedText)) {
      vibeSuffix = 'sad romantic hindi songs';
    } else if (/\b(taylor swift|weeknd|ed sheeran|justin bieber|dua lipa|billie eilish|ariana grande|coldplay|bruno mars|charlie puth|post malone)\b/i.test(seedText)) {
      vibeSuffix = 'english pop songs';
    } else if (/\b(samjhawan|arijit|shreya|atif|pritam|mithoon|rahat|armaan|jubin|darshan|mohit chauhan|sonu nigam|tum hi ho|kesariya|romantic|ishq|pyar)\b/i.test(seedText)) {
      vibeSuffix = 'romantic bollywood hindi songs';
    }
    const fallbackQuery = primaryArtist ? `${primaryArtist} ${vibeSuffix}` : `${title} ${vibeSuffix}`;
    const extra = await searchYouTubeDirect(fallbackQuery, 20).catch(() => []);
    related = [...related, ...extra];
  }

  // Deduplicate by ID, exclude session-played tracks, and deduplicate same-song variants
  const seenIds = new Set(excludedSet);
  const seenCores = new Set();
  const seedCore = normalizeSongCoreTitle(title);
  if (seedCore) seenCores.add(seedCore);

  const cleanUpNext = [];
  for (const t of related) {
    if (!t?.id || seenIds.has(t.id)) continue;
    const core = normalizeSongCoreTitle(t.title);
    if (core && seenCores.has(core)) continue;
    seenIds.add(t.id);
    if (core) seenCores.add(core);
    registerTrackMeta(t);
    cleanUpNext.push(t);
    if (cleanUpNext.length >= 18) break;
  }

  return cleanUpNext;
}

/**
 * 4. Client-Side Trending Feed (Hindi / Bollywood / Punjabi / Global Hits)
 */
export async function fetchClientTrending() {
  const queries = [
    'latest bollywood hit songs 2025',
    'trending punjabi hit songs'
  ];
  const results = await Promise.allSettled(queries.map((q) => searchYouTubeDirect(q, 12)));
  const merged = [];
  const seen = new Set();
  for (const r of results) {
    if (r.status === 'fulfilled') {
      for (const t of r.value) {
        if (t?.id && !seen.has(t.id)) {
          seen.add(t.id);
          merged.push(t);
        }
      }
    }
  }
  return merged;
}
