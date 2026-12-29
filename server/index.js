import express from 'express';
import cors from 'cors';
import dns from 'node:dns';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { Innertube, UniversalCache, Log } from 'youtubei.js';
try { Log.setLevel(Log.Level.NONE); } catch (_) { }
import { Ytdl } from '@distube/ytdl-core';
import { connectMongo, isMongoConnected, UserLibrary, SongTransition } from './db.js';

// Resolve static dist directory for unified standalone 24/7 serving
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Robust multi-path dist resolver (handles root execution, server cwd, and nested bridges)
let distPath = path.resolve(__dirname, '../dist');
if (!fs.existsSync(distPath)) {
  if (fs.existsSync(path.resolve(__dirname, '../../dist'))) {
    distPath = path.resolve(__dirname, '../../dist');
  } else if (fs.existsSync(path.resolve(process.cwd(), 'dist'))) {
    distPath = path.resolve(process.cwd(), 'dist');
  }
}

// Force IPv4 lookup first to prevent connect timeout errors on Windows
try {
  dns.setDefaultResultOrder('ipv4first');
} catch (_) { }

const app = express();
const PORT = process.env.PORT || 5000;

// Explicit CORS Middleware (allows Vercel, localhost, mobile webview, and cross-origin audio streaming)
app.use(cors({
  origin: '*',
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'HEAD'],
  allowedHeaders: ['Range', 'Accept-Ranges', 'Content-Type', 'Authorization', 'Origin', 'X-Requested-With'],
  exposedHeaders: ['Content-Range', 'Accept-Ranges', 'Content-Length', 'Content-Type']
}));
app.options('*', cors());
app.use(express.json());

// Public Base URL helper for generating reliable stream links on Render or local
function getPublicBaseUrl(req) {
  if (process.env.RENDER_EXTERNAL_URL) {
    return process.env.RENDER_EXTERNAL_URL.replace(/\/+$/, '');
  }
  if (process.env.PUBLIC_URL) {
    return process.env.PUBLIC_URL.replace(/\/+$/, '');
  }
  if (req) {
    const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
    const host = req.headers['x-forwarded-host'] || req.get('host');
    if (host) return `${proto}://${host}`;
  }
  return `http://localhost:${PORT}`;
}

// In-memory cache for JioSaavn encrypted/direct media URLs
const saavnMediaCache = new Map();

// Helper to decode HTML entities from API responses
function cleanHtmlEntities(str) {
  if (!str) return '';
  return String(str)
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .trim();
}

// Initialize Ytdl client for robust, zero-cipher audio streaming
const ytdl = new Ytdl();

// In-memory cache for direct audio stream URLs (5-hour TTL) for instant 0ms seeks and replays
const streamUrlCache = new Map();
const STREAM_CACHE_TTL = 5 * 60 * 60 * 1000; // 5 hours in ms

// In-memory cache for lyrics to enable instant 0ms responses
const lyricsMemoryCache = new Map();

// Blocked keywords regex to eliminate full movies, trailers, teasers, episodes, and jukeboxes
const BLOCKED_KEYWORDS_REGEX = /\b(full\s*movie|trailer|teaser|episode|jukebox|movie\s*scene)\b/i;

// Junk / short / viral clip regex to eliminate 1-min clips, insta viral mixes, status videos, and mashups
const JUNK_TRACK_REGEX = /\b(1\s*min(?:ute)?|insta\s*viral|viral\s*mix|trending\s*version|whatsapp\s*status|status\s*video|ringtone|short\s*version|30\s*sec(?:ond)?s?|mashup|tiktok\s*version|reels?\s*audio)\b/i;

function isJunkOrShortTrack(track, allowVariant = false) {
  if (!track) return true;
  const title = String(track.title || '');
  if (BLOCKED_KEYWORDS_REGEX.test(title)) return true;
  if (!allowVariant && JUNK_TRACK_REGEX.test(title)) return true;
  const dur = Number(track.duration || 0);
  if (dur > 0 && dur < 90) return true;
  return false;
}

function normalizeSongCoreTitle(title = '') {
  return String(title || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/[-–—|].*$/, ' ')
    .replace(/\b(kab aayeg[ei] tu|lofi|lo-fi|slowed|reverb|remix|hip\s*hop\s*mix|unplugged|cover|reprise|version|sanam|from\s+.*|full\s*song|audio|video|lyrics?|official|hd|4k|mix|mashup|karaoke|instrumental|8d|sped\s*up|nightcore)\b/gi, ' ')
    .replace(/\bsapnon\b/g, 'sapno')
    .replace(/\baayege\b/g, 'aayegi')
    .replace(/\bpyaar\b/g, 'pyar')
    .replace(/\bjindagi\b/g, 'zindagi')
    .replace(/\bishk\b/g, 'ishq')
    .replace(/\bdiwana\b/g, 'deewana')
    .replace(/\bintezar\b/g, 'intezaar')
    .replace(/[^a-z0-9]/g, '')
    .trim();
}

/**
 * Fetch YouTube built-in Captions / TimedText or YouTube Music lyrics as a high-fidelity fallback
 */
async function fetchYouTubeTranscript(videoId, client, estDuration) {
  if (!videoId || !client) return null;
  try {
    const info = await client.getInfo(videoId);
    const captionTracks = info.captions?.caption_tracks || [];

    if (captionTracks.length > 0) {
      // Preferred language order: Hindi / Hindi-Latin -> English -> first available
      const preferredTrack = captionTracks.find(t => t.language_code === 'hi' || t.language_code === 'hi-Latn') ||
        captionTracks.find(t => t.language_code?.startsWith('en')) ||
        captionTracks[0];

      if (preferredTrack?.base_url) {
        const jsonUrl = preferredTrack.base_url + '&fmt=json3';
        const capRes = await fetch(jsonUrl, {
          headers: { 'User-Agent': 'Mozilla/5.0' },
          signal: AbortSignal.timeout(3500)
        });

        if (capRes.ok) {
          const data = await capRes.json();
          if (Array.isArray(data.events)) {
            const parsed = data.events
              .filter(ev => ev.segs && ev.segs.some(s => s.utf8 && s.utf8.trim()))
              .map(ev => ({
                time: parseFloat((ev.tStartMs / 1000).toFixed(2)),
                text: ev.segs.map(s => s.utf8).join('').replace(/\n/g, ' ').trim()
              }))
              .filter(p => p.text.length > 0);

            if (parsed.length > 0) {
              return {
                synced: true,
                source: `YouTube Captions (${preferredTrack.name?.text || preferredTrack.language_code})`,
                lyrics: parsed
              };
            }
          }
        }
      }
    }

    // Check official YouTube Music lyrics via client.music.getLyrics(videoId)
    if (client.music && typeof client.music.getLyrics === 'function') {
      try {
        const mLyrics = await client.music.getLyrics(videoId);
        const rawText = mLyrics?.description?.text;
        if (rawText && rawText.trim().length > 0) {
          const lines = rawText.split('\n').map(l => l.trim()).filter(l => l.length > 0);
          const duration = estDuration > 0 ? estDuration : 180;
          const step = duration / (lines.length || 1);
          const parsed = lines.map((text, i) => ({
            time: parseFloat((i * step).toFixed(1)),
            text
          }));
          return {
            synced: false,
            source: 'YouTube Music (LyricFind)',
            lyrics: parsed
          };
        }
      } catch (_) { }
    }
  } catch (e) {
    console.warn(`YouTube transcript fallback error for ${videoId}:`, e.message);
  }
  return null;
}

/**
 * Robust track & artist sanitization helper
 * Strips YouTube clutter like (Official Video), [Full Song], | Pritam, - Topic, etc.
 */
function sanitizeTrackInfo(rawTitle, rawArtist) {
  let title = rawTitle ? String(rawTitle).trim() : '';
  let artist = rawArtist ? String(rawArtist).trim() : '';

  // 1. Clean artist string
  artist = artist.replace(/\s*-\s*Topic\b/gi, '')
    .replace(/\bTopic\b/gi, '')
    .replace(/\bOfficial\s*(Channel|Artist|Music)?\b/gi, '')
    .replace(/\bVEVO\b/gi, '')
    .trim();

  const isGenericArtist = !artist || /^(various artists|youtube stream|unknown|as music)$/i.test(artist);

  // 2. If artist is generic, check if title is formatted as "Artist - Title"
  if (isGenericArtist && title.includes(' - ')) {
    const parts = title.split(' - ');
    if (parts.length >= 2) {
      artist = parts[0].trim();
      title = parts.slice(1).join(' - ').trim();
    }
  }

  // 3. Remove pipes and extra credits after pipe: e.g. "Channa Mereya | Full Song | Ae Dil Hai Mushkil"
  if (title.includes('|')) {
    const segments = title.split('|').map(s => s.trim());
    title = segments[0];
    if (isGenericArtist && segments.length > 1) {
      const candidateArtist = segments.slice(1).find(s => !/(official|video|audio|full song|lyric|remix|hd|4k)/i.test(s));
      if (candidateArtist) artist = candidateArtist;
    }
  }

  // 4. Strip parentheses, square brackets, curly braces and their content
  title = title.replace(/\([^)]*\)/g, ' ');
  title = title.replace(/\[[^\]]*\]/g, ' ');
  title = title.replace(/\{[^}]*\)/g, ' ');

  // 5. Strip common clutter keywords
  title = title.replace(/\b(official\s*(music\s*)?video|official\s*audio|lyric\s*video|lyrical|full\s*song|audio|video|remix|slowed\s*reverb|slowed|hd|4k)\b/gi, ' ');

  // 6. Clean punctuation & collapse extra spaces
  title = title.replace(/[^\w\s\u0600-\u06FF\u0900-\u097F\u4e00-\u9fa5'-]/gi, ' ').replace(/\s+/g, ' ').trim();
  artist = artist.replace(/[^\w\s\u0600-\u06FF\u0900-\u097F\u4e00-\u9fa5'-]/gi, ' ').replace(/\s+/g, ' ').trim();

  return { title, artist };
}

let yt = null;
let ytInitInProgress = false;

// Initialize YouTube Innertube client singleton with strict timeout to prevent cloud IP hangs
async function getYouTubeClient() {
  if (yt) return yt;
  if (ytInitInProgress) return null;

  ytInitInProgress = true;
  try {
    const initPromise = Innertube.create({
      cache: new UniversalCache(false),
      generate_session_locally: true
    });
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('Innertube init timeout')), 2200)
    );
    yt = await Promise.race([initPromise, timeoutPromise]);
    console.log('Innertube search client ready');
    return yt;
  } catch (err) {
    console.warn('Innertube init bypassed/timeout on cloud IP:', err.message);
    return null;
  } finally {
    ytInitInProgress = false;
  }
}

// Helper to format duration in seconds to "m:ss"
function formatDuration(seconds) {
  if (!seconds || isNaN(seconds)) return '3:00';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

/**
 * Upgrade low-resolution YouTube / YouTube Music / Google CDN thumbnails to crisp 544x544 HD
 * Uses hqdefault.jpg to avoid 404 console errors caused by missing maxresdefault.jpg
 */
function getHighResThumbnail(url, videoId) {
  if (!url && !videoId) {
    return 'https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?w=800&auto=format&fit=crop&q=80';
  }
  if (!url && videoId) {
    return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  }

  let u = String(url).trim();

  // 1. Google user content & ggpht thumbnails (YouTube Music HD square covers)
  // Rewrite size parameter to =w544-h544-l90-rj which always exists on Google CDN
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

  // 3. Fallback: if videoId is given and URL is generic Unsplash placeholder
  if (videoId && (u.includes('unsplash.com') || u.length < 15)) {
    return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  }

  // 4. Unsplash HD upgrade: ensure minimum 800px width
  if (u.includes('unsplash.com')) {
    return u.replace(/w=\d+/, 'w=800');
  }

  return u;
}

// Piped Public API mirrors for resilient zero-block search fallback
const PIPED_SEARCH_MIRRORS = [
  'https://api.piped.private.coffee',
  'https://pipedapi.kavin.rocks',
  'https://pipedapi.tokhmi.xyz',
  'https://cf.pipedapi.tokhmi.xyz',
  'https://piped-api.lunar.icu'
];

async function searchPipedMirrors(query, req) {
  const baseUrl = getPublicBaseUrl(req);
  for (const mirror of PIPED_SEARCH_MIRRORS) {
    try {
      const pUrl = `${mirror}/search?q=${encodeURIComponent(query)}&filter=music_songs`;
      const res = await fetch(pUrl, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(3500)
      });
      if (res.ok) {
        const data = await res.json();
        const items = data.items || [];
        if (items.length > 0) {
          const tracks = items
            .filter(item => item.url && (item.type === 'stream' || item.duration > 0))
            .slice(0, 20)
            .map(item => {
              const videoId = (item.url.match(/[?&]v=([^&]+)/) || [])[1] || item.url.replace('/watch?v=', '');
              const duration = item.duration || 180;
              const cover = item.thumbnail || getHighResThumbnail(null, videoId);
              const trackTitle = cleanHtmlEntities(item.title || 'Untitled Track');
              return {
                id: videoId,
                title: trackTitle,
                artist: cleanHtmlEntities(item.uploaderName || 'Various Artists'),
                album: 'YouTube Music',
                duration,
                durationFormatted: formatDuration(duration),
                cover,
                thumbnail: cover,
                audioUrl: `${baseUrl}/api/stream/${videoId}?title=${encodeURIComponent(trackTitle)}`,
                directAudioUrl: null,
                source: 'piped',
                genre: 'Song',
                tags: ['Music', 'Piped HQ'],
                lyrics: []
              };
            });
          if (tracks.length > 0) {
            console.log(`[Piped] Found ${tracks.length} tracks via ${mirror}`);
            return tracks;
          }
        }
      }
    } catch (_) { }
  }
  return [];
}

async function searchJioSaavn(query, req, page = 1, limit = 30) {
  const baseUrl = getPublicBaseUrl(req);
  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(50, Math.max(10, Number(limit) || 30));

  // 1. Primary: Official JioSaavn v4 API (saavn.dev / jiosaavn-api-lemon are dead/404)
  try {
    const jioUrl = `https://www.jiosaavn.com/api.php?__call=search.getResults&_format=json&_marker=0&api_version=4&ctx=web6dot0&n=${safeLimit}&p=${safePage}&q=${encodeURIComponent(query)}`;
    const res = await fetch(jioUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'application/json, text/plain, */*'
      },
      signal: AbortSignal.timeout(4000)
    });
    if (res.ok) {
      const data = await res.json();
      const rawResults = data.results || [];
      if (rawResults.length > 0) {
        const tracks = rawResults.map(s => {
          const trackId = `saavn_${s.id}`;
          const title = cleanHtmlEntities(s.title || s.song || 'Untitled');
          const artist = cleanHtmlEntities(s.more_info?.singers || s.subtitle || 'Various Artists');
          const album = cleanHtmlEntities(s.more_info?.album || 'Single');
          const duration = parseInt(s.more_info?.duration || s.duration, 10) || 180;
          const cover = (s.image || '').replace(/(150x150|50x50)\.jpg/, '500x500.jpg') || 'https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?w=800';
          const encUrl = s.more_info?.encrypted_media_url || s.encrypted_media_url;

          saavnMediaCache.set(trackId, {
            encUrl,
            title,
            artist,
            duration
          });

          return {
            id: trackId,
            title,
            artist,
            album,
            duration,
            durationFormatted: formatDuration(duration),
            cover,
            thumbnail: cover,
            audioUrl: `${baseUrl}/api/stream/${trackId}?title=${encodeURIComponent(title)}&artist=${encodeURIComponent(artist)}`,
            directAudioUrl: null,
            source: 'jiosaavn',
            genre: 'Song',
            tags: ['Music', 'JioSaavn HQ'],
            lyrics: []
          };
        });

        console.log(`[JioSaavn] Found ${tracks.length} tracks via official API`);
        return tracks;
      }
    }
  } catch (err) {
    console.warn('[JioSaavn] Official search error:', err.message);
  }

  return [];
}

// 1. Health & Status Check
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    engine: 'Masakali 🕊️ Real Music & Synced Lyrics Engine',
    mongodb: isMongoConnected() ? 'connected' : 'in-memory-fallback',
    port: PORT,
    timestamp: new Date().toISOString()
  });
});

// 1b. Cloud Library Sync (MongoDB-backed with in-memory fallback)
const memoryLibraryStore = new Map();

app.get('/api/library/sync/:syncKey', async (req, res) => {
  const syncKey = String(req.params.syncKey || '').trim().toUpperCase();
  if (!syncKey || syncKey.length < 4 || syncKey.length > 32) {
    return res.status(400).json({ error: 'Invalid syncKey' });
  }
  try {
    if (isMongoConnected()) {
      const doc = await UserLibrary.findOne({ syncKey }).lean();
      if (!doc) return res.status(404).json({ error: 'Sync profile not found' });
      return res.json({ ok: true, data: doc });
    }
    const mem = memoryLibraryStore.get(syncKey);
    if (!mem) return res.status(404).json({ error: 'Sync profile not found' });
    return res.json({ ok: true, data: mem });
  } catch (err) {
    return res.status(500).json({ error: 'Sync fetch failed', details: err.message });
  }
});

app.post('/api/library/sync/:syncKey', async (req, res) => {
  const syncKey = String(req.params.syncKey || '').trim().toUpperCase();
  if (!syncKey || syncKey.length < 4 || syncKey.length > 32) {
    return res.status(400).json({ error: 'Invalid syncKey' });
  }
  const {
    likedTracks = [],
    customPlaylists = [],
    listeningHistory = [],
    userTaste = null,
    stats = null
  } = req.body || {};

  const payload = {
    syncKey,
    likedTracks: Array.isArray(likedTracks) ? likedTracks.slice(0, 500) : [],
    customPlaylists: Array.isArray(customPlaylists) ? customPlaylists.slice(0, 100) : [],
    listeningHistory: Array.isArray(listeningHistory) ? listeningHistory.slice(0, 200) : [],
    userTaste,
    stats,
    updatedAt: new Date()
  };

  try {
    if (isMongoConnected()) {
      const updated = await UserLibrary.findOneAndUpdate(
        { syncKey },
        { $set: payload },
        { upsert: true, new: true }
      ).lean();
      return res.json({ ok: true, storage: 'mongodb', updatedAt: updated.updatedAt });
    }
    memoryLibraryStore.set(syncKey, payload);
    return res.json({ ok: true, storage: 'memory', updatedAt: payload.updatedAt });
  } catch (err) {
    return res.status(500).json({ error: 'Sync save failed', details: err.message });
  }
});

// In-memory LRU search cache for instant 0ms repeat/popular searches
const searchMemoryCache = new Map();
const SEARCH_CACHE_TTL = 10 * 60 * 1000; // 10 minutes
const MAX_SEARCH_CACHE = 200;

function phoneticNormalize(str = '') {
  return String(str || '')
    .toLowerCase()
    .replace(/chh/g, 'ch')
    .replace(/ph/g, 'f')
    .replace(/sh/g, 's')
    .replace(/kh/g, 'k')
    .replace(/gh/g, 'g')
    .replace(/bh/g, 'b')
    .replace(/th/g, 't')
    .replace(/dh/g, 'd')
    .replace(/jh/g, 'j')
    .replace(/aa/g, 'a')
    .replace(/ee|ei|ey/g, 'i')
    .replace(/oo|uu/g, 'u')
    .replace(/ae|ai/g, 'e')
    .replace(/au|ao|ou/g, 'o')
    .replace(/w/g, 'v')
    .replace(/z/g, 'j')
    .replace(/q/g, 'k')
    .replace(/x/g, 'ks')
    .replace(/[^a-z0-9]/g, '')
    .replace(/(.)\1+/g, '$1');
}

function boundedEditDistance(a = '', b = '') {
  if (!a || !b) return Math.max(a.length, b.length);
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > 4) return Math.abs(m - n);
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const curr = [i];
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = curr;
  }
  return prev[n];
}

function cleanSuggestQuery(sug = '', wantsVariant = false) {
  let s = String(sug || '').trim();
  if (!s) return '';
  if (!wantsVariant) {
    s = s.replace(/\b(full\s*song|official\s*(video|audio)|lyrics?\s*video|lyrics?|song|hd|4k)\b/gi, ' ');
  }
  return s.replace(/\s{2,}/g, ' ').trim();
}

async function fetchYouTubeSuggestList(query, timeoutMs = 1500) {
  try {
    const gUrl = `https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&q=${encodeURIComponent(query)}`;
    const gRes = await fetch(gUrl, { signal: AbortSignal.timeout(timeoutMs) });
    if (gRes.ok) {
      const gData = await gRes.json();
      if (Array.isArray(gData?.[1])) {
        return gData[1].map((s) => String(s || '').trim()).filter(Boolean);
      }
    }
  } catch (_) { }
  return [];
}

// 2. Smart Search Suggestions & Typo / Hinglish Correction (/api/suggest)
// Ultra-fast Google/YouTube Suggestion API (50ms response, zero cloud IP restrictions)
app.get('/api/suggest', async (req, res) => {
  const query = req.query.q;
  if (!query || !query.trim()) {
    return res.json({ query: '', suggestions: [] });
  }

  const list = await fetchYouTubeSuggestList(query.trim(), 1500);
  res.json({
    query: query.trim(),
    suggestions: list.slice(0, 5)
  });
});

// Helper to normalize raw YouTube Music / Innertube search items into standard Masakali tracks
function normalizeYouTubeRawItems(rawItems, req) {
  const baseUrl = getPublicBaseUrl(req);
  const results = [];
  for (const item of rawItems) {
    const videoId = item.id || item.video_id;
    if (!videoId) continue;

    const title = item.title?.text || (typeof item.title === 'string' ? item.title : 'Untitled Track');
    if (BLOCKED_KEYWORDS_REGEX.test(title)) continue;

    let durationSeconds = 180;
    let durationFormatted = '3:00';
    if (item.duration?.seconds) {
      durationSeconds = item.duration.seconds;
      durationFormatted = item.duration.text || formatDuration(durationSeconds);
    } else if (item.length_text?.text) {
      durationFormatted = item.length_text.text;
      const parts = durationFormatted.split(':').map(Number);
      if (parts.length === 2) durationSeconds = parts[0] * 60 + parts[1];
      if (parts.length === 3) durationSeconds = parts[0] * 3600 + parts[1] * 60 + parts[2];
    } else if (typeof item.duration === 'string') {
      durationFormatted = item.duration;
      const parts = durationFormatted.split(':').map(Number);
      if (parts.length === 2) durationSeconds = parts[0] * 60 + parts[1];
    }

    if (durationSeconds < 30 || durationSeconds > 720) continue;

    let artist = 'Various Artists';
    if (Array.isArray(item.artists)) {
      artist = item.artists.map(a => a.name).filter(Boolean).join(', ');
    } else if (item.author?.name) {
      artist = item.author.name;
    } else if (typeof item.author === 'string') {
      artist = item.author;
    }

    let cover = 'https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?w=800';
    if (Array.isArray(item.thumbnail)) {
      cover = item.thumbnail[item.thumbnail.length - 1]?.url || item.thumbnail[0]?.url || cover;
    } else if (item.thumbnails && item.thumbnails.length > 0) {
      cover = item.thumbnails[item.thumbnails.length - 1]?.url || item.thumbnails[0]?.url || cover;
    }
    cover = getHighResThumbnail(cover, videoId);

    const cleanTrackTitle = cleanHtmlEntities(title);
    results.push({
      id: videoId,
      title: cleanTrackTitle,
      artist: cleanHtmlEntities(artist),
      album: item.album?.name || 'YouTube Music',
      duration: durationSeconds,
      durationFormatted,
      cover,
      thumbnail: cover,
      audioUrl: `${baseUrl}/api/stream/${videoId}?title=${encodeURIComponent(cleanTrackTitle)}`,
      directAudioUrl: null,
      source: 'youtube',
      genre: 'Song',
      tags: ['Music', 'HQ Audio'],
      lyrics: []
    });
  }
  return results;
}

function extractSongTitleFromVideoTitle(rawTitle = '') {
  const firstSeg = String(rawTitle || '').split('|')[0] || '';
  const cleaned = firstSeg
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\b(full\s*(video|audio|song)|official\s*(music\s*)?(video|audio)|lyrical\s*video|lyric\s*video|lyrics?|title\s*track|video\s*song|audio\s*song|hd|4k)\b/gi, ' ')
    .replace(/[-–—:"'""]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return cleaned;
}

async function resolveViaYouTubeVideoSearch(query, timeoutMs = 1800) {
  try {
    const client = await getYouTubeClient();
    if (!client || typeof client.search !== 'function') return null;

    const res = await Promise.race([
      client.search(`${query} song`, { type: 'video' }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('YT video lyric timeout')), timeoutMs))
    ]);

    const videos = (res?.results || []).filter((v) => {
      const id = v?.id || v?.content_id;
      const title = v?.title?.text || v?.metadata?.title?.text || (typeof v?.title === 'string' ? v.title : '');
      if (!id || !title) return false;
      if (BLOCKED_KEYWORDS_REGEX.test(title)) return false;
      if (/\b(status|whatsapp|ringtone|1\s*min|shorts|reels)\b/i.test(title)) return false;
      return true;
    });

    if (videos.length === 0) return null;

    // Prefer a result whose title contains Latin/English characters so JioSaavn can match the exact title
    const asciiVideo = videos.find((v) => {
      const t = v?.title?.text || v?.metadata?.title?.text || String(v?.title || '');
      const clean = extractSongTitleFromVideoTitle(t);
      return /[a-zA-Z]{3,}/.test(clean);
    }) || videos[0];

    const rawTitle = asciiVideo?.title?.text || asciiVideo?.metadata?.title?.text || String(asciiVideo?.title || '');
    const cleanTitle = extractSongTitleFromVideoTitle(rawTitle) || rawTitle.split('|')[0].trim();
    const videoId = asciiVideo.id || asciiVideo.content_id;
    const author = asciiVideo?.author?.name || 'YouTube Music';
    const durSec = Number(asciiVideo?.duration?.seconds || 210);
    const thumb = Array.isArray(asciiVideo?.thumbnails)
      ? (asciiVideo.thumbnails[asciiVideo.thumbnails.length - 1]?.url || '')
      : '';

    return {
      trackName: cleanTitle,
      artistName: author && !/lyrical|bam|mix|t-series|sony|zee/i.test(author) ? author : '',
      resolvedQuery: cleanTitle,
      videoId,
      rawVideoTitle: rawTitle,
      videoAuthor: author,
      videoDuration: durSec >= 45 && durSec <= 600 ? durSec : 210,
      videoThumb: thumb,
      source: 'youtube_video_lyrics'
    };
  } catch (_) {
    return null;
  }
}

function extractMatchedLyricSnippet(lrcEntry, rawTokens, phonTokens) {
  const synced = String(lrcEntry?.syncedLyrics || '');
  const plain = String(lrcEntry?.plainLyrics || '');

  const lines = [];
  if (synced) {
    for (const rawLine of synced.split(/\r?\n/)) {
      const m = rawLine.match(/^\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]\s*(.+)$/);
      if (m) {
        const mins = parseInt(m[1], 10) || 0;
        const secs = parseInt(m[2], 10) || 0;
        const text = m[4].trim();
        if (text && !/^[\[\(].*[\]\)]$/.test(text)) {
          lines.push({ text, ts: mins * 60 + secs });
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

  let bestLine = lines[0];
  let bestScore = -1;
  for (const line of lines) {
    const low = line.text.toLowerCase();
    const phon = phoneticNormalize(low);
    let score = 0;
    for (const tok of rawTokens) {
      if (low.includes(tok)) score += 3;
    }
    for (const pTok of phonTokens) {
      if (phon.includes(pTok)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestLine = line;
    }
  }

  return bestScore > 0
    ? { matchedLyricLine: bestLine.text, lyricTimestampSeconds: bestLine.ts }
    : { matchedLyricLine: null, lyricTimestampSeconds: null };
}

async function resolveSongFromLyrics(query, timeoutMs = 1800) {
  const cleanQ = String(query || '').trim();
  if (!cleanQ) return null;

  const [lrcRes, ytVideoRes, ytSugRes] = await Promise.allSettled([
    fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(cleanQ)}`, {
      headers: { 'User-Agent': 'Masakali-Player/1.0' },
      signal: AbortSignal.timeout(timeoutMs)
    }).then((r) => (r.ok ? r.json() : [])).catch(() => []),
    resolveViaYouTubeVideoSearch(cleanQ, timeoutMs),
    fetchYouTubeSuggestList(`${cleanQ} song`, Math.min(timeoutMs, 1000))
  ]);

  const rawTokens = cleanQ.toLowerCase().split(/\s+/).filter((w) => w.length >= 2);
  const phonTokens = rawTokens.map((w) => phoneticNormalize(w)).filter((w) => w.length >= 2);

  if (lrcRes.status === 'fulfilled' && Array.isArray(lrcRes.value) && lrcRes.value.length > 0) {
    let best = null;
    let bestScore = -1;
    for (const c of lrcRes.value) {
      if (!c?.trackName || !c?.artistName) continue;
      const bodyRaw = `${c.plainLyrics || ''} ${c.syncedLyrics || ''}`.toLowerCase();
      if (!bodyRaw) continue;
      const bodyPhon = phoneticNormalize(bodyRaw);
      let hits = 0;
      for (const tok of rawTokens) {
        if (bodyRaw.includes(tok)) hits += 2;
      }
      for (const pTok of phonTokens) {
        if (bodyPhon.includes(pTok)) hits += 1;
      }
      if (hits > bestScore) {
        bestScore = hits;
        best = c;
      }
    }

    if (best?.trackName && best?.artistName && bestScore >= 2) {
      const cleanTrack = best.trackName.replace(/\([^)]*\)/g, '').trim() || best.trackName;
      const cleanArtist = best.artistName.split(',')[0].trim();
      const snippet = extractMatchedLyricSnippet(best, rawTokens, phonTokens);
      return {
        trackName: cleanTrack,
        artistName: cleanArtist,
        resolvedQuery: `${cleanTrack} ${cleanArtist}`.trim(),
        matchedLyricLine: snippet.matchedLyricLine,
        lyricTimestampSeconds: snippet.lyricTimestampSeconds,
        source: 'lrclib'
      };
    }
  }

  // Primary mid-song lyric resolver: YouTube full-video search (indexes full lyrics & descriptions)
  if (ytVideoRes.status === 'fulfilled' && ytVideoRes.value?.resolvedQuery) {
    return ytVideoRes.value;
  }

  if (ytSugRes.status === 'fulfilled' && Array.isArray(ytSugRes.value) && ytSugRes.value.length > 0) {
    const cleanSug = ytSugRes.value.find((s) => {
      const sl = s.toLowerCase();
      return sl !== cleanQ.toLowerCase() && !/\b(status|ringtone|whatsapp|1 min|shorts|reels|indian idol|karaoke)\b/i.test(sl);
    });
    if (cleanSug) {
      const stripped = cleanSuggestQuery(cleanSug, false);
      if (stripped && stripped.toLowerCase() !== cleanQ.toLowerCase()) {
        return {
          trackName: stripped,
          artistName: '',
          resolvedQuery: stripped,
          source: 'youtube_suggest'
        };
      }
    }
  }

  return null;
}

// 2b. Dedicated Lyric-to-Song endpoint (/api/lyric-search?q=...) for parallel Instagram-style search
app.get('/api/lyric-search', async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (!q) return res.json({ match: null });
  try {
    const match = await resolveSongFromLyrics(q, 2200);
    return res.json({ match: match || null });
  } catch (_) {
    return res.json({ match: null });
  }
});

// 3. Multi-Source Music Search (YouTube Music -> JioSaavn -> Piped + Lyric-to-Song Finder)
// Non-blocking & ultra-fast: guarantees results on Render cloud IPs without 503 or timeout hangs!
app.get('/api/search', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  const query = req.query.q;
  if (!query || !query.trim()) {
    return res.status(400).json({ error: 'Search query parameter "q" is required' });
  }

  const cleanQuery = query.trim();
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(50, Math.max(15, parseInt(req.query.limit, 10) || 30));
  const searchCacheKey = `${cleanQuery.toLowerCase()}::p${page}::l${limit}`;

  // Instant 0ms return for cached searches
  const cachedSearch = searchMemoryCache.get(searchCacheKey);
  if (cachedSearch && Date.now() - cachedSearch.ts < SEARCH_CACHE_TTL) {
    return res.json(cachedSearch.payload);
  }

  const wordCount = cleanQuery.split(/\s+/).filter(Boolean).length;
  let tracks = [];
  let correctedQuery = null;
  let effectiveQuery = cleanQuery;
  let matchedFromLyrics = false;
  let lyricMatchInfo = null;
  const wantsVariant = /\b(lofi|lo-fi|slowed|reverb|remix|cover|reprise|mashup|8d|instrumental|karaoke|unplugged|sped up|nightcore|sanam)\b/i.test(cleanQuery);

  // Run typo/suggestion lookup ONLY in parallel as a secondary fallback (never block or mutate exact song queries)
  const looksLikeCategoryOrGenre = /\b(hits|songs?|bollywood|punjabi|hindi|lofi|lo-fi|chill|romantic|acoustic|unplugged|chartbusters|playlist|remix|mix|latest|202\d)\b/i.test(cleanQuery);

  // Parallel Multi-Source Fetch + Parallel Lyric-to-Song Resolver (zero waterfall)
  const mergedMap = new Map();
  const pushUniqueTracks = (list) => {
    for (const t of list || []) {
      if (!t?.id || mergedMap.has(t.id)) continue;
      if (isJunkOrShortTrack(t, wantsVariant)) continue;
      mergedMap.set(t.id, t);
    }
  };

  if (page === 1) {
    const [ytRes, jioRes, lyricRes] = await Promise.allSettled([
      (async () => {
        const client = await getYouTubeClient();
        if (client?.music && typeof client.music.search === 'function') {
          const musicPromise = client.music.search(effectiveQuery, { type: 'song' });
          const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error('YT search timeout')), 2000));
          const musicRes = await Promise.race([musicPromise, timeoutPromise]);
          const rawItems = musicRes.songs?.contents || musicRes.contents?.[0]?.contents || [];
          return rawItems.length > 0 ? normalizeYouTubeRawItems(rawItems, req) : [];
        }
        return [];
      })(),
      searchJioSaavn(effectiveQuery, req, 1, limit),
      wordCount >= 4 && !looksLikeCategoryOrGenre ? resolveSongFromLyrics(cleanQuery, 1800) : Promise.resolve(null)
    ]);

    if (ytRes.status === 'fulfilled') pushUniqueTracks(ytRes.value);
    if (jioRes.status === 'fulfilled') pushUniqueTracks(jioRes.value);

    // If Lyric-to-Song resolved a specific song, fetch & pin it if not already present
    if (lyricRes.status === 'fulfilled' && lyricRes.value?.resolvedQuery) {
      const lm = lyricRes.value;
      matchedFromLyrics = true;
      lyricMatchInfo = {
        title: lm.trackName,
        artist: lm.artistName,
        matchedLyricLine: lm.matchedLyricLine || null,
        lyricTimestampSeconds: typeof lm.lyricTimestampSeconds === 'number' ? lm.lyricTimestampSeconds : null
      };
      correctedQuery = lm.resolvedQuery;
      effectiveQuery = lm.resolvedQuery;

      if (lm.videoId) {
        const baseUrl = getPublicBaseUrl(req);
        const thumb = getHighResThumbnail(lm.videoThumb || '', lm.videoId);
        pushUniqueTracks([{
          id: lm.videoId,
          title: lm.trackName || lm.rawVideoTitle,
          artist: lm.artistName || lm.videoAuthor || 'YouTube Music',
          album: 'YouTube Music',
          duration: lm.videoDuration || 210,
          durationFormatted: formatDuration(lm.videoDuration || 210),
          cover: thumb,
          thumbnail: thumb,
          audioUrl: `${baseUrl}/api/stream/${lm.videoId}?title=${encodeURIComponent(lm.trackName || '')}`,
          directAudioUrl: null,
          source: 'youtube',
          genre: 'Song',
          tags: ['Music', 'Lyric Match'],
          lyrics: []
        }]);
      }

      const lmTitlePhon = phoneticNormalize(lm.trackName);
      const alreadyHasJioMatch = Array.from(mergedMap.values()).some((t) =>
        t.source === 'jiosaavn' && lmTitlePhon && phoneticNormalize(t.title).includes(lmTitlePhon)
      );
      if (!alreadyHasJioMatch) {
        try {
          pushUniqueTracks(await searchJioSaavn(lm.resolvedQuery, req, 1, 15));
        } catch (_) { }
      }
    }

    // Typo recovery only if primary search yielded < 5 results
    if (mergedMap.size < 5) {
      try {
        const sugList = await fetchYouTubeSuggestList(cleanQuery, 900);
        const candidateSug = Array.isArray(sugList) ? sugList.find((s) => {
          const sl = s.toLowerCase();
          if (!wantsVariant && /\b(lofi|lo-fi|slowed|reverb|remix|cover|reprise|mashup|8d|karaoke|status|ringtone)\b/i.test(sl)) return false;
          const cleaned = cleanSuggestQuery(s, wantsVariant);
          return cleaned && cleaned.toLowerCase() !== cleanQuery.toLowerCase();
        }) : null;
        if (candidateSug) {
          const cleaned = cleanSuggestQuery(candidateSug, wantsVariant);
          if (cleaned) {
            correctedQuery = cleaned;
            effectiveQuery = cleaned;
            pushUniqueTracks(await searchJioSaavn(cleaned, req, 1, limit));
          }
        }
      } catch (_) { }
    }

    if (effectiveQuery !== cleanQuery) {
      try {
        pushUniqueTracks(await searchJioSaavn(cleanQuery, req, 1, limit));
      } catch (_) { }
    }
  } else {
    // Paginated Infinite Scroll (page >= 2): fetch next JioSaavn page + diverse version/artist expansion
    const variantSeed = page === 2 ? `${effectiveQuery} lofi unplugged remix` : `${effectiveQuery} hits`;
    const [jioPageRes, varPageRes] = await Promise.allSettled([
      searchJioSaavn(effectiveQuery, req, page, limit),
      searchJioSaavn(variantSeed, req, 1, 15)
    ]);
    if (jioPageRes.status === 'fulfilled') pushUniqueTracks(jioPageRes.value);
    if (varPageRes.status === 'fulfilled') pushUniqueTracks(varPageRes.value);
  }

  tracks = Array.from(mergedMap.values());

  // Tier 3: Piped Public API Mirrors if still empty
  if (tracks.length === 0 && page === 1) {
    console.log(`[Search] Falling back to Piped mirrors for "${effectiveQuery}"...`);
    try {
      const piped = await searchPipedMirrors(effectiveQuery, req);
      pushUniqueTracks(piped);
      tracks = Array.from(mergedMap.values());
    } catch (pErr) {
      console.warn('Piped search error:', pErr.message);
    }
  }

  // Tier 4: Empty-result recovery via Lyric Resolver or unfiltered JioSaavn
  if (tracks.length === 0 && page === 1) {
    try {
      if (!matchedFromLyrics) {
        const lm = await resolveSongFromLyrics(cleanQuery);
        if (lm?.resolvedQuery) {
          matchedFromLyrics = true;
          lyricMatchInfo = { title: lm.trackName, artist: lm.artistName };
          effectiveQuery = lm.resolvedQuery;
          correctedQuery = lm.resolvedQuery;
          tracks = await searchJioSaavn(lm.resolvedQuery, req, 1, limit);
        }
      }
      if (tracks.length === 0) {
        tracks = await searchJioSaavn(cleanQuery, req, 1, limit);
      }
    } catch (_) { }
  }

  // Smart Original-Track + Phonetic Fuzzy Ranking Scorer
  if (!wantsVariant && tracks.length > 1) {
    const normQuery = effectiveQuery.toLowerCase().replace(/[^a-z0-9]/g, '');
    const phonQuery = phoneticNormalize(cleanQuery);
    const phonEffQuery = phoneticNormalize(effectiveQuery);
    const variantRegex = /\b(cover|reprise|unplugged|lofi|lo-fi|slowed|reverb|remix|hip\s*hop\s*mix|mashup|version|karaoke|instrumental|8d|sped up|nightcore)\b/i;
    const coverBandRegex = /\b(sanam)\b/i;
    const compilationRegex = /\b(best of bollywood|world music day|trending love songs|1 min insta|viral mix|jukebox|top hits|evergreen hits|nonstop|non-stop|compilation|playlist|collection|hits of)\b/i;
    const soundtrackRegex = /\(\s*from\s+["']?[^)"']+["']?\s*\)|original motion picture soundtrack/i;
    const officialLabelRegex = /\b(official|topic|t-series|sony music|zee music|saregama|yrf|tips|venus|universal)\b/i;
    const originalSingerRegex = /\b(kishore kumar|lata mangeshkar|mohammed rafi|mohammad rafi|mukesh|asha bhosle|kumar sanu|udit narayan|alka yagnik|arijit singh|sonu nigam|shreya ghoshal)\b/i;

    tracks = tracks
      .map((t, idx) => {
        const titleLower = String(t.title || '').toLowerCase();
        const artistLower = String(t.artist || '').toLowerCase();
        const albumLower = String(t.album || '').toLowerCase();
        const normTitle = titleLower.replace(/[^a-z0-9]/g, '');
        const phonTitle = phoneticNormalize(t.title);
        const phonCombined = `${phonTitle}${phoneticNormalize(t.artist)}`;
        let score = Math.max(0, 25 - idx); // Preserve base relevance

        if (
          variantRegex.test(titleLower) ||
          variantRegex.test(artistLower) ||
          variantRegex.test(albumLower) ||
          coverBandRegex.test(artistLower) ||
          coverBandRegex.test(titleLower)
        ) {
          score -= 60;
        } else if (compilationRegex.test(albumLower) || compilationRegex.test(titleLower)) {
          score -= 55;
        } else {
          // Pin exact Lyric-to-Song resolved track at #1 (+140)
          if (matchedFromLyrics && lyricMatchInfo?.title) {
            const lmTitleNorm = phoneticNormalize(lyricMatchInfo.title);
            const lmArtistNorm = phoneticNormalize(lyricMatchInfo.artist || '');
            const phonTitleCore = phoneticNormalize(String(t.title || '').replace(/\([^)]*\)/g, ''));
            if (
              lmTitleNorm &&
              (phonTitle.includes(lmTitleNorm) ||
                (phonTitleCore.length >= 4 && lmTitleNorm.includes(phonTitleCore)))
            ) {
              score += 120;
              if (lmArtistNorm && phoneticNormalize(t.artist).includes(lmArtistNorm)) {
                score += 40;
              } else if (phonTitleCore.length >= 4 && lmTitleNorm.includes(phonTitleCore) && lmTitleNorm.includes(phoneticNormalize(t.artist.split(',')[0]))) {
                score += 30;
              }
            }
          }
          // Phonetic / Hinglish + Levenshtein fuzzy match boost (+55 / +40)
          if (
            (phonQuery && (phonTitle === phonQuery || phonTitle.includes(phonQuery) || phonCombined.includes(phonQuery))) ||
            (phonEffQuery && (phonTitle === phonEffQuery || phonTitle.includes(phonEffQuery)))
          ) {
            score += 55;
          } else if (phonQuery && phonQuery.length >= 4 && phonTitle.length >= 4) {
            const dist = boundedEditDistance(phonQuery, phonTitle.slice(0, phonQuery.length + 2));
            if (dist <= 2) score += 45 - dist * 10;
          }
          // Strong boost (+60) for original soundtrack, official labels, or original playback singers
          if (
            soundtrackRegex.test(titleLower) ||
            soundtrackRegex.test(albumLower) ||
            officialLabelRegex.test(titleLower) ||
            officialLabelRegex.test(artistLower) ||
            originalSingerRegex.test(artistLower)
          ) {
            score += 60;
          }
          // Official single or dedicated album release boost (+50)
          if (!albumLower || albumLower === 'single' || normTitle === normQuery || (normQuery && albumLower.replace(/[^a-z0-9]/g, '').includes(normQuery))) {
            score += 50;
          }
          if (normQuery && (normTitle === normQuery || normTitle.startsWith(normQuery))) {
            score += 50;
          } else if (normQuery && normTitle.includes(normQuery)) {
            score += 30;
          }
        }
        return { t, score };
      })
      .sort((a, b) => b.score - a.score)
      .map((x) => x.t);
  }

  // Tag versionType & build multi-category Artists and Albums summaries
  const remixRegex = /\b(lofi|lo-fi|slowed|reverb|remix|mashup|unplugged|cover|reprise|8d|sped up|nightcore)\b/i;
  const liveRegex = /\b(live|concert|mtv|coke studio|acoustic session)\b/i;
  tracks = tracks.map((t) => {
    const titleStr = `${t.title || ''} ${t.album || ''}`;
    const versionType = remixRegex.test(titleStr) ? 'remix' : liveRegex.test(titleStr) ? 'live' : 'original';
    return { ...t, versionType };
  });

  const artistMap = new Map();
  const albumMap = new Map();
  for (const t of tracks) {
    const primaryArtist = String(t.artist || '').split(/,|&|\bfeat\.?\b|\bft\.?\b/i)[0].trim();
    if (primaryArtist && !/^(various artists|unknown)$/i.test(primaryArtist) && !artistMap.has(primaryArtist.toLowerCase())) {
      artistMap.set(primaryArtist.toLowerCase(), { name: primaryArtist, image: t.cover, sampleTrackId: t.id });
    }
    const alb = String(t.album || '').trim();
    if (alb && !/^(single|youtube music|you ?tube|song)$/i.test(alb) && !albumMap.has(alb.toLowerCase())) {
      albumMap.set(alb.toLowerCase(), { name: alb, artist: primaryArtist || t.artist, cover: t.cover, sampleTrackId: t.id });
    }
  }

  // Asynchronously pre-warm top 2 non-cached tracks so tapping search results starts instantly
  for (const t of tracks.slice(0, 2)) {
    if (t?.id && !t.directAudioUrl) {
      getStreamFormat(t.id, `${t.title || ''} ${t.artist || ''}`.trim()).catch(() => { });
    }
  }

  const payload = {
    query: cleanQuery,
    correctedQuery,
    matchedFromLyrics,
    lyricMatchInfo,
    page,
    hasMore: tracks.length >= 12 && page < 8,
    count: tracks.length,
    tracks,
    artists: Array.from(artistMap.values()).slice(0, 12),
    albums: Array.from(albumMap.values()).slice(0, 12)
  };

  if (tracks.length > 0) {
    if (searchMemoryCache.size >= MAX_SEARCH_CACHE) {
      const oldestKey = searchMemoryCache.keys().next().value;
      searchMemoryCache.delete(oldestKey);
    }
    searchMemoryCache.set(searchCacheKey, { ts: Date.now(), payload });
  }

  // Return comprehensive paginated results (no artificial 25-track cap)
  res.json(payload);
});

// 3. Trending Now endpoint (/api/trending)
app.get('/api/trending', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  const baseUrl = getPublicBaseUrl(req);
  const TRENDING_SEEDS = [
    'trending hindi songs top hits',
    'latest bollywood hits 2026',
    'new punjabi chartbusters',
    'hindi romantic hits',
    'indie hindi chill songs'
  ];
  const trendingSeed = TRENDING_SEEDS[Math.floor(Math.random() * TRENDING_SEEDS.length)];

  // Tier 1: JioSaavn trending hits (120ms instant response, 100% reliable on Render/Cloud IPs)
  try {
    const jioTrending = await searchJioSaavn(trendingSeed, req);
    if (jioTrending.length > 0) {
      return res.json({ count: jioTrending.length, tracks: jioTrending.slice(0, 16) });
    }
  } catch (_) { }

  // Tier 2: ytdl search with timeout
  try {
    const searchPromise = ytdl.search('top trending songs global hits');
    const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error('ytdl timeout')), 2200));
    const searchRes = await Promise.race([searchPromise, timeoutPromise]);
    const items = searchRes?.items || searchRes || [];

    const tracks = items.slice(0, 16).map((item) => {
      const durationSeconds = item.lengthSeconds || 180;
      const durationFormatted = formatDuration(durationSeconds);
      const rawCover = item.thumbnails?.[item.thumbnails.length - 1]?.url ||
        item.thumbnails?.[0]?.url ||
        'https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?w=800';
      const cover = getHighResThumbnail(rawCover, item.id);

      return {
        id: item.id,
        title: item.title,
        artist: item.author?.name || 'Various Artists',
        album: 'Trending Now',
        duration: durationSeconds,
        durationFormatted,
        cover,
        thumbnail: cover,
        audioUrl: `${baseUrl}/api/stream/${item.id}?title=${encodeURIComponent(item.title || 'Song')}`,
        directAudioUrl: null,
        source: 'youtube',
        genre: 'Trending',
        tags: ['Trending', 'Top Hit'],
        lyrics: []
      };
    }).filter(t => t.id);

    if (tracks.length > 0) {
      return res.json({ count: tracks.length, tracks });
    }
  } catch (error) {
    console.warn('Trending search error:', error.message);
  }

  // Tier 3: General Innertube search
  try {
    const client = await getYouTubeClient();
    if (client) {
      const searchRes = await client.search('trending music hits');
      const videoItems = searchRes.videos || searchRes.results || [];
      const tracks = videoItems.slice(0, 16).map((item) => {
        const videoId = item.id || item.video_id;
        const durationSeconds = item.duration?.seconds || 180;
        const rawCover = item.thumbnails?.[0]?.url || 'https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?w=800';
        const cover = getHighResThumbnail(rawCover, videoId);
        const itemTitle = item.title?.text || item.title || 'Trending Song';
        return {
          id: videoId,
          title: itemTitle,
          artist: item.author?.name || 'Various Artists',
          album: 'Trending',
          duration: durationSeconds,
          durationFormatted: formatDuration(durationSeconds),
          cover,
          thumbnail: cover,
          audioUrl: `${baseUrl}/api/stream/${videoId}?title=${encodeURIComponent(itemTitle)}`,
          directAudioUrl: null,
          source: 'youtube',
          genre: 'Trending',
          tags: ['Trending'],
          lyrics: []
        };
      }).filter(t => t.id);

      if (tracks.length > 0) {
        return res.json({ count: tracks.length, tracks });
      }
    }
  } catch (_) { }

  res.json({ count: 0, tracks: [] });
});

// 4. Smart Related Auto-Play endpoint (/api/related)
app.get('/api/related', async (req, res) => {
  const { videoId, title, artist } = req.query;
  const baseUrl = getPublicBaseUrl(req);

  if (!videoId && !title) {
    return res.status(400).json({ error: 'videoId or title query parameter is required' });
  }

  try {
    const client = await getYouTubeClient();
    let relatedItems = [];

    // 1. Primary: YouTube Music search for related / similar tracks
    if (client) {
      const q = artist ? `${artist} songs` : `${title} song`;
      if (client.music) {
        try {
          const mRes = await client.music.search(q, { type: 'song' });
          const mItems = mRes.songs?.contents || mRes.contents?.[0]?.contents || [];
          if (mItems.length > 0) {
            relatedItems = mItems.map(item => ({
              id: item.id || item.video_id,
              title: item.title?.text || item.title || 'Song',
              author: { name: (Array.isArray(item.artists) ? item.artists.map(a => a.name).join(', ') : item.author?.name) || artist || 'Various Artists' },
              lengthSeconds: item.duration?.seconds || 180,
              thumbnails: item.thumbnail || item.thumbnails || []
            }));
          }
        } catch (_) { }
      }

      // Secondary fallback: general search via Innertube
      if (!relatedItems || relatedItems.length === 0) {
        try {
          const sRes = await client.search(q);
          const sItems = sRes.videos || sRes.results || [];
          relatedItems = sItems.map(item => ({
            id: item.id || item.video_id,
            title: item.title?.text || item.title || 'Song',
            author: { name: item.author?.name || artist || 'Various Artists' },
            lengthSeconds: item.duration?.seconds || 180,
            thumbnails: item.thumbnails || []
          }));
        } catch (_) { }
      }
    }

    let tracks = relatedItems
      .filter((item) => item.id && item.id !== videoId)
      .slice(0, 15)
      .map((item) => {
        const durationSeconds = item.lengthSeconds || 180;
        const rawCover = item.thumbnails?.[item.thumbnails.length - 1]?.url ||
          item.thumbnails?.[0]?.url ||
          'https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?w=800&auto=format&fit=crop&q=80';
        const cover = getHighResThumbnail(rawCover, item.id);

        return {
          id: item.id,
          title: item.title,
          artist: item.author?.name || artist || 'Various Artists',
          album: 'Smart Auto-Play',
          duration: durationSeconds,
          durationFormatted: formatDuration(durationSeconds),
          cover,
          thumbnail: cover,
          audioUrl: `${baseUrl}/api/stream/${item.id}?title=${encodeURIComponent(item.title || 'Song')}`,
          directAudioUrl: null,
          source: 'youtube',
          genre: 'Related Mix',
          tags: ['Smart Auto-Play', 'Related'],
          lyrics: []
        };
      });

    // Cloud IP Fallback: If YouTube returned 0 related tracks, search JioSaavn
    if (tracks.length === 0) {
      try {
        const fallbackQuery = artist ? `${artist} songs` : `${title}`;
        const jioRelated = await searchJioSaavn(fallbackQuery, req);
        tracks = jioRelated.filter(t => t.id !== videoId).slice(0, 15);
      } catch (_) { }
    }

    res.json({
      targetVideoId: videoId,
      count: tracks.length,
      tracks
    });
  } catch (error) {
    console.error('Related tracks error:', error.message);
    res.status(500).json({ error: 'Failed to fetch related tracks', details: error.message });
  }
});

// 4c. Smart Track Vibe & Context Analyzer + Hybrid Up Next Radio Generator (/api/radio/:videoId)
function analyzeTrackVibe(title = '', artist = '') {
  const rawTitle = String(title || '').trim();
  const rawArtist = String(artist || '').trim();
  const combined = `${rawTitle} ${rawArtist}`.toLowerCase();
  const primaryArtist = rawArtist.split(/,|&|feat\.|ft\.|\|/i)[0].trim();

  // 1. Devotional / Bhakti
  if (/bhajan|aarti|chalisa|mantra|stotra|bhakti|hanuman|shiva|krishna|ram|ganesh|durga|mata|kirtan|devotional|anup jalota|lakhbir|gulshan kumar/i.test(combined)) {
    return {
      mood: 'devotional',
      language: 'hindi',
      era: 'classic',
      primaryArtist,
      query: primaryArtist ? `hindi bhajan devotional ${primaryArtist}` : 'hindi bhajan devotional songs',
      rejectRegex: /\b(edm|club|dj|remix|rap|hip hop|bhojpuri|party|trap|taylor swift|drake|eminem|weekend)\b/i
    };
  }

  // 2. 90s Retro / Old Hindi / Ghazals
  if (/kumar sanu|udit narayan|alka yagnik|kishore kumar|lata mangeshkar|asha bhosle|mohammed rafi|mohammad rafi|mukesh|jagjit singh|anuradha paudwal|kavita krishnamurthy|abhijeet|sonu nigam|90s|80s|retro|old hindi|evergreen|ghazal/i.test(combined)) {
    const isGhazal = /ghazal|jagjit singh/i.test(combined);
    return {
      mood: isGhazal ? 'ghazal' : 'retro_90s',
      language: 'hindi',
      era: '90s',
      primaryArtist,
      query: isGhazal
        ? `best hindi ghazals ${primaryArtist || 'jagjit singh'}`
        : `90s romantic hindi songs ${primaryArtist || 'Kumar Sanu Alka Yagnik'}`.trim(),
      rejectRegex: /\b(edm|club|dj|remix|rap|hip hop|bhojpuri|party|trap|phonk|dubstep|taylor swift|drake|eminem)\b/i
    };
  }

  // 3. Bhojpuri
  if (/bhojpuri|pawan singh|khesari lal|nirahua|ritesh pandey|shilpi raj|pramod premi|arvind akela|neelkamal/i.test(combined)) {
    return {
      mood: 'bhojpuri',
      language: 'bhojpuri',
      era: 'modern',
      primaryArtist,
      query: primaryArtist ? `bhojpuri hit songs ${primaryArtist}` : 'latest bhojpuri hit songs',
      rejectRegex: /\b(ghazal|bhajan|aarti|english|taylor swift|coldplay|lofi|classical)\b/i
    };
  }

  // 4. Punjabi & Desi Hip-Hop
  if (/punjabi|sidhu moose|moosewala|moose wala|diljit dosanjh|ap dhillon|karan aujla|aujla|shubh|gurdas maan|ammy virk|jass manak|guru randhawa|hardy sandhu|harrdy sandhu|b praak|jaani|parmish|gippy|babbu maan|talwiinder|sukha|cheema|ikky|navaan sandhu|arjan dhillon|prem dhillon|garry sandhu|jordan sandhu|mankirt aulakh|amrit maan|sharry mann|satinder sartaj|jazzy b|ranjit bawa|jassi gill|prabh gill|nimrat khaira|sunanda sharma/i.test(combined)) {
    return {
      mood: 'punjabi',
      language: 'punjabi',
      era: 'modern',
      primaryArtist,
      query: primaryArtist ? `${primaryArtist} punjabi songs` : 'latest punjabi hit songs',
      rejectRegex: /\b(bhajan|aarti|bhojpuri|ghazal|90s retro|arijit singh|shreya ghoshal|udit narayan|alka yagnik|kumar sanu|kishore kumar|lata mangeshkar|mohammed rafi|sonu nigam|jubin nautiyal|atif aslam|darshan raval|armaan malik|vishal mishra|mohit chauhan|jagjit singh|anuradha paudwal|sachet|jugraafiya|samjhawan)\b/i
    };
  }

  // 5. Lo-Fi / Slowed + Reverb
  if (/lo-?fi|slowed|reverb|chill|mashup|night drive/i.test(combined)) {
    return {
      mood: 'lofi',
      language: 'hindi',
      era: 'modern',
      primaryArtist,
      query: primaryArtist ? `hindi lofi chill songs ${primaryArtist}` : 'hindi lofi chill songs',
      rejectRegex: /\b(dj|remix|club|party|bass boosted|bhojpuri|bhajan|aarti)\b/i
    };
  }

  // 6. Acoustic / Unplugged / Sufi
  if (/acoustic|unplugged|guitar|piano|coke studio|sufi/i.test(combined)) {
    return {
      mood: 'acoustic',
      language: 'hindi',
      era: 'modern',
      primaryArtist,
      query: primaryArtist ? `hindi acoustic unplugged songs ${primaryArtist}` : 'hindi acoustic unplugged songs',
      rejectRegex: /\b(dj|remix|club|party|bass boosted|bhojpuri|rap|hip hop)\b/i
    };
  }

  // 7. Party / Club / Bass / Rap
  if (/party|club|bass|dj|remix|dance|edm|trap|hip hop|rap|badshah|honey singh|raftaar|divine|krsna|emiway|mc stan/i.test(combined)) {
    return {
      mood: 'party',
      language: 'hindi',
      era: 'modern',
      primaryArtist,
      query: primaryArtist ? `hindi party dance songs ${primaryArtist}` : 'bollywood party dance hits',
      rejectRegex: /\b(bhajan|aarti|ghazal|lofi|slowed|sad)\b/i
    };
  }

  // 8. Romantic / Sad Hindi
  if (/romantic|love|ishq|pyar|mohabbat|dil|sad|dard|heartbreak|judai|tanhai|arijit singh|jubin nautiyal|atif aslam|darshan raval|armaan malik|shreya ghoshal|vishal mishra|sachet|pritam|mithoon|kk|mohit chauhan/i.test(combined)) {
    return {
      mood: 'romantic',
      language: 'hindi',
      era: 'modern',
      primaryArtist,
      query: primaryArtist ? `hindi romantic songs ${primaryArtist}` : 'best hindi romantic songs',
      rejectRegex: /\b(bhojpuri|bhajan|aarti|edm|dubstep|trap)\b/i
    };
  }

  // 9. English / Western Pop
  if (/taylor swift|the weeknd|weeknd|drake|ed sheeran|justin bieber|dua lipa|billie eilish|ariana grande|coldplay|imagine dragons|eminem|bruno mars|shawn mendes|post malone|charlie puth|maroon 5|english|billboard/i.test(combined)) {
    return {
      mood: 'english_pop',
      language: 'english',
      era: 'modern',
      primaryArtist,
      query: primaryArtist ? `english pop hits ${primaryArtist}` : 'top english pop hits',
      rejectRegex: /\b(bhajan|aarti|bhojpuri|90s hindi|kumar sanu|udit narayan|punjabi)\b/i
    };
  }

  // 10. General Fallback (never search by rawTitle to avoid same-song cover/remix loops)
  return {
    mood: 'general',
    language: 'hindi',
    era: 'modern',
    primaryArtist,
    query: primaryArtist ? `${primaryArtist} best hits songs` : 'trending bollywood hits',
    rejectRegex: null
  };
}

// Anonymous Collaborative Filtering Co-Play Graph (MongoDB-backed with in-memory fallback)
const memoryTransitionGraph = new Map();
const MAX_MEM_TRANSITIONS = 500;

app.post('/api/radio/transition', async (req, res) => {
  const { fromTrackId = '', toTrackId = '', outcome = 'played', toTrack = null } = req.body || {};
  const fromId = String(fromTrackId).trim();
  const toId = String(toTrackId).trim();
  if (!fromId || !toId || fromId === toId) {
    return res.status(400).json({ ok: false });
  }
  const incPlay = 1;
  const incComplete = outcome === 'completed' ? 1 : 0;
  const incSkip = outcome === 'skipped' ? 1 : 0;

  try {
    if (isMongoConnected()) {
      const update = {
        $inc: { playCount: incPlay, completeCount: incComplete, skipCount: incSkip },
        $set: { updatedAt: new Date() }
      };
      if (toTrack && toTrack.id && toTrack.title) {
        update.$set.toTrackMeta = {
          id: toTrack.id,
          title: String(toTrack.title).slice(0, 140),
          artist: String(toTrack.artist || '').slice(0, 140),
          album: String(toTrack.album || '').slice(0, 140),
          cover: String(toTrack.cover || '').slice(0, 300),
          duration: Number(toTrack.duration || 210),
          source: toTrack.source || 'jiosaavn',
          genre: String(toTrack.genre || '').slice(0, 60)
        };
      }
      await SongTransition.updateOne({ fromTrackId: fromId, toTrackId: toId }, update, { upsert: true });
    } else {
      let bucket = memoryTransitionGraph.get(fromId);
      if (!bucket) {
        if (memoryTransitionGraph.size >= MAX_MEM_TRANSITIONS) {
          memoryTransitionGraph.delete(memoryTransitionGraph.keys().next().value);
        }
        bucket = new Map();
        memoryTransitionGraph.set(fromId, bucket);
      }
      const prev = bucket.get(toId) || { toTrackId: toId, toTrackMeta: toTrack, playCount: 0, completeCount: 0, skipCount: 0 };
      prev.playCount += incPlay;
      prev.completeCount += incComplete;
      prev.skipCount += incSkip;
      if (toTrack && toTrack.id && toTrack.title) prev.toTrackMeta = toTrack;
      bucket.set(toId, prev);
    }
    return res.status(200).json({ ok: true });
  } catch {
    return res.status(200).json({ ok: false });
  }
});

app.get('/api/radio/transitions', async (req, res) => {
  const fromId = String(req.query.fromId || '').trim();
  const limit = Math.min(20, Math.max(1, Number(req.query.limit) || 8));
  if (!fromId) return res.status(200).json({ tracks: [] });

  try {
    let rows = [];
    if (isMongoConnected()) {
      rows = await SongTransition.find({ fromTrackId: fromId }).sort({ completeCount: -1, playCount: -1 }).limit(30).lean();
    } else {
      const bucket = memoryTransitionGraph.get(fromId);
      if (bucket) rows = Array.from(bucket.values());
    }

    const ranked = rows
      .filter((r) => r?.toTrackMeta?.id && r.toTrackMeta.title)
      .map((r) => {
        const score = (Number(r.completeCount || 0) * 2 - Number(r.skipCount || 0) * 1.5) / Math.sqrt(Number(r.playCount || 0) + 5);
        return { track: { ...r.toTrackMeta, isCoPlayPick: true }, score };
      })
      .filter((x) => x.score > -0.2)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((x) => x.track);

    return res.status(200).json({ tracks: ranked });
  } catch {
    return res.status(200).json({ tracks: [] });
  }
});

// Layer 1 Hybrid Candidate Sourcing: YouTube Music InnerTube `next` (RDAMVM) + JioSaavn `reco.getreco`
app.get('/api/radio/up-next', async (req, res) => {
  const { videoId = '', title = '', artist = '' } = req.query;
  if (!videoId && !title) {
    return res.status(400).json({ error: 'videoId or title is required', tracks: [] });
  }
  const baseUrl = getPublicBaseUrl(req);
  const ytIdRegex = /^[a-zA-Z0-9_-]{11}$/;
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    'Accept-Language': 'en-IN,en;q=0.9,hi;q=0.8'
  };

  const collectPanelRenderers = (node, out = []) => {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) {
      for (const item of node) collectPanelRenderers(item, out);
      return out;
    }
    if (node.playlistPanelVideoRenderer) out.push(node.playlistPanelVideoRenderer);
    for (const val of Object.values(node)) {
      if (val && typeof val === 'object') collectPanelRenderers(val, out);
    }
    return out;
  };

  const parseDurSec = (text = '') => {
    const parts = String(text).trim().split(':').map(Number);
    if (parts.some((n) => !Number.isFinite(n))) return 210;
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return 210;
  };

  const fetchYtAutomix = async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    try {
      let seedId = ytIdRegex.test(String(videoId)) ? String(videoId) : null;
      if (!seedId && title) {
        const sResp = await fetch('https://music.youtube.com/youtubei/v1/search?prettyPrint=false', {
          method: 'POST',
          signal: controller.signal,
          headers: { ...headers, 'Content-Type': 'application/json', Origin: 'https://music.youtube.com', Referer: 'https://music.youtube.com/' },
          body: JSON.stringify({
            context: { client: { clientName: 'WEB_REMIX', clientVersion: '1.20240417.01.00', hl: 'en', gl: 'IN' } },
            query: `${title} ${artist}`.trim(),
            params: 'EgWKAQIIAWoKEAMQBBAJEAoQBQ%3D%3D'
          })
        });
        if (sResp.ok) {
          const m = JSON.stringify(await sResp.json()).match(/"videoId":"([a-zA-Z0-9_-]{11})"/);
          if (m) seedId = m[1];
        }
      }
      if (!seedId) return [];

      const resp = await fetch('https://music.youtube.com/youtubei/v1/next?prettyPrint=false', {
        method: 'POST',
        signal: controller.signal,
        headers: { ...headers, 'Content-Type': 'application/json', Origin: 'https://music.youtube.com', Referer: 'https://music.youtube.com/' },
        body: JSON.stringify({
          context: { client: { clientName: 'WEB_REMIX', clientVersion: '1.20240417.01.00', hl: 'en', gl: 'IN' } },
          videoId: seedId,
          playlistId: `RDAMVM${seedId}`
        })
      });
      if (!resp.ok) return [];
      const data = await resp.json();
      const renderers = collectPanelRenderers(data);
      const out = [];
      for (const r of renderers) {
        const id = r?.videoId;
        if (!id || id === seedId) continue;
        const rawTitle = r?.title?.runs?.map((x) => x.text).join('') || r?.title?.simpleText || '';
        if (!rawTitle) continue;
        const bylineRuns = r?.shortBylineText?.runs || r?.longBylineText?.runs || [];
        const artistName = bylineRuns
          .filter((x) => x?.text && !/^(\s*•\s*|\s*,\s*|\s*&\s*|\d+\s*(views|plays)|[\d:]+)$/i.test(x.text.trim()))
          .map((x) => x.text.trim())
          .join(', ') || 'Various Artists';
        const thumbs = r?.thumbnail?.thumbnails || [];
        const rawThumb = thumbs[thumbs.length - 1]?.url || thumbs[0]?.url || '';
        const thumbnail = getHighResThumbnail(rawThumb.startsWith('//') ? `https:${rawThumb}` : rawThumb, id);
        const durationSec = parseDurSec(r?.lengthText?.simpleText || '');
        const finalTitle = cleanHtmlEntities(rawTitle);
        out.push({
          id,
          title: finalTitle,
          artist: cleanHtmlEntities(artistName),
          thumbnail,
          cover: thumbnail,
          duration: durationSec,
          durationFormatted: formatDuration(durationSec),
          audioUrl: `${baseUrl}/api/stream/${id}?title=${encodeURIComponent(finalTitle)}`,
          source: 'youtube',
          isNativeRelated: true
        });
      }
      return out;
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  };

  const fetchSaavnReco = async () => {
    const query = `${title} ${artist}`.trim();
    if (!query) return [];
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    try {
      const sResp = await fetch(
        `https://www.jiosaavn.com/api.php?__call=search.getResults&q=${encodeURIComponent(query)}&_format=json&_marker=0&ctx=web6dot0`,
        { signal: controller.signal, headers }
      );
      if (!sResp.ok) return [];
      const pid = (await sResp.json())?.results?.[0]?.id;
      if (!pid) return [];
      const rResp = await fetch(
        `https://www.jiosaavn.com/api.php?__call=reco.getreco&pid=${encodeURIComponent(pid)}&_format=json&_marker=0&ctx=web6dot0`,
        { signal: controller.signal, headers }
      );
      if (!rResp.ok) return [];
      const raw = await rResp.json();
      const list = Array.isArray(raw) ? raw : (Array.isArray(raw?.results) ? raw.results : []);
      return list
        .filter((item) => item?.id && item.id !== pid && (item.title || item.song))
        .map((item) => {
          const primaryArtists = item?.more_info?.artistMap?.primary_artists;
          const artistName = Array.isArray(primaryArtists) && primaryArtists.length > 0
            ? primaryArtists.map((a) => a.name).filter(Boolean).join(', ')
            : (item.more_info?.music || item.subtitle || 'Various Artists');
          const thumbnail = String(item.image || '').replace(/150x150|50x50/g, '500x500').replace(/^http:\/\//i, 'https://');
          const durationSec = Number(item?.more_info?.duration || item?.duration || 210) || 210;
          return {
            id: String(item.id),
            title: cleanHtmlEntities(item.title || item.song || ''),
            artist: cleanHtmlEntities(artistName),
            album: cleanHtmlEntities(item?.more_info?.album || item?.album || 'JioSaavn Radio'),
            thumbnail,
            cover: thumbnail,
            duration: durationSec,
            durationFormatted: formatDuration(durationSec),
            language: item.language || item?.more_info?.language || '',
            source: 'jiosaavn',
            isNativeRelated: true
          };
        });
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  };

  const [ytRes, saavnRes] = await Promise.allSettled([fetchYtAutomix(), fetchSaavnReco()]);
  const ytTracks = ytRes.status === 'fulfilled' ? ytRes.value : [];
  const saavnTracks = saavnRes.status === 'fulfilled' ? saavnRes.value : [];

  const seenIds = new Set(videoId ? [String(videoId)] : []);
  const seenTitles = new Set();
  const tracks = [];
  const maxLen = Math.max(ytTracks.length, saavnTracks.length);
  for (let i = 0; i < maxLen && tracks.length < 30; i++) {
    for (const c of [ytTracks[i], saavnTracks[i]]) {
      if (!c?.id || tracks.length >= 30 || seenIds.has(c.id)) continue;
      const key = String(c.title || '').toLowerCase().replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').replace(/[^a-z0-9\u0900-\u097f]+/g, ' ').trim();
      if (key && seenTitles.has(key)) continue;
      seenIds.add(c.id);
      if (key) seenTitles.add(key);
      tracks.push(c);
    }
  }

  return res.json({ tracks, sources: { youtube: ytTracks.length, jiosaavn: saavnTracks.length } });
});

app.get('/api/radio/:videoId', async (req, res) => {
  const { videoId } = req.params;
  const { title = '', artist = '', exclude = '', excludeIds = '' } = req.query;
  const baseUrl = getPublicBaseUrl(req);

  const vibe = analyzeTrackVibe(title, artist);
  const excludedSet = new Set(
    String(exclude || excludeIds || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );
  if (videoId && videoId !== 'auto') {
    excludedSet.add(videoId);
  }

  const normalizeRadioTrack = (item, tagLabel = 'Up Next') => {
    const id = item.id || item.video_id;
    if (!id) return null;
    const rawTitle = item.title?.text || item.title || 'Song';
    if (BLOCKED_KEYWORDS_REGEX.test(rawTitle)) return null;

    const rawArtist = (Array.isArray(item.artists) ? item.artists.map((a) => a.name).join(', ') : item.author?.name) || artist || 'Various Artists';
    const cleaned = sanitizeTrackInfo(rawTitle, rawArtist);
    const finalTitle = cleaned.title || cleanHtmlEntities(rawTitle);
    const finalArtist = cleaned.artist || cleanHtmlEntities(rawArtist);
    const durationSeconds = item.duration?.seconds || item.lengthSeconds || 180;
    const thumbs = item.thumbnail || item.thumbnails || [];
    const rawCover = (Array.isArray(thumbs) ? (thumbs[thumbs.length - 1]?.url || thumbs[0]?.url) : thumbs?.url) || '';
    const cover = getHighResThumbnail(rawCover, id);

    return {
      id,
      title: finalTitle,
      artist: finalArtist,
      album: 'Up Next Radio',
      duration: durationSeconds,
      durationFormatted: formatDuration(durationSeconds),
      cover,
      thumbnail: cover,
      audioUrl: `${baseUrl}/api/stream/${id}?title=${encodeURIComponent(finalTitle)}`,
      directAudioUrl: null,
      source: 'youtube',
      genre: vibe.mood,
      tags: ['Smart Radio', vibe.mood, vibe.language, tagLabel],
      lyrics: []
    };
  };

  try {
    const client = await getYouTubeClient();
    const candidates = [];

    let resolvedYtId = typeof videoId === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(videoId) ? videoId : null;

    if (client) {
      // If playing a JioSaavn track, resolve its YouTube Music videoId first so getUpNext() works for EVERY song
      if (!resolvedYtId && title && client.music && typeof client.music.search === 'function') {
        try {
          const seedQuery = `${title} ${vibe.primaryArtist || ''}`.trim();
          const matchRes = await Promise.race([
            client.music.search(seedQuery, { type: 'song' }),
            new Promise((_, reject) => setTimeout(() => reject(new Error('yt seed resolve timeout')), 1800))
          ]);
          const firstItem = (matchRes?.songs?.contents || matchRes?.contents?.[0]?.contents || []).find((it) => it?.id);
          if (firstItem?.id && /^[a-zA-Z0-9_-]{11}$/.test(firstItem.id)) {
            resolvedYtId = firstItem.id;
          }
        } catch (_) { }
      }

      const tasks = [];

      // 1. Official YouTube Music getUpNext(videoId) (Co-listening / Watch-Next — preserve exact YT order)
      if (resolvedYtId && client.music && typeof client.music.getUpNext === 'function') {
        tasks.push(
          Promise.race([
            client.music.getUpNext(resolvedYtId),
            new Promise((_, reject) => setTimeout(() => reject(new Error('getUpNext timeout')), 3500))
          ])
            .then((upNextRes) => {
              const items = upNextRes?.contents || upNextRes?.playlist?.contents || [];
              items.forEach((item, idx) => {
                const normalized = normalizeRadioTrack(item, 'YT UpNext');
                if (normalized) {
                  normalized.isNativeRelated = true;
                  // Preserve YouTube's co-listening rank order (#1 = 130, #2 = 125, ...)
                  candidates.push({ track: normalized, sourceBoost: Math.max(60, 130 - idx * 5) });
                }
              });
            })
            .catch(() => { })
        );
      }

      // 2. Mood/Era/Language Trending Vibe Pool (NOT single-artist locked, avoids repeating one singer)
      const pureVibeQuery = vibe.language === 'punjabi'
        ? 'latest punjabi hit songs'
        : vibe.language === 'bhojpuri'
          ? 'latest bhojpuri hit songs'
          : vibe.language === 'english'
            ? 'top english pop hits'
            : vibe.mood === 'retro_90s'
              ? '90s evergreen hindi romantic hits'
              : vibe.mood === 'lofi'
                ? 'hindi lofi chill songs'
                : vibe.mood === 'party'
                  ? 'bollywood party dance hits'
                  : vibe.mood === 'devotional'
                    ? 'hindi bhajan devotional songs'
                    : 'trending hindi romantic hits';

      if (client.music && typeof client.music.search === 'function') {
        tasks.push(
          Promise.race([
            client.music.search(pureVibeQuery, { type: 'song' }),
            new Promise((_, reject) => setTimeout(() => reject(new Error('vibe search timeout')), 3500))
          ])
            .then((mRes) => {
              const mItems = mRes?.songs?.contents || mRes?.contents?.[0]?.contents || [];
              for (const item of mItems) {
                const normalized = normalizeRadioTrack(item, 'Vibe Match');
                if (normalized) candidates.push({ track: normalized, sourceBoost: 20 });
              }
            })
            .catch(() => { })
        );
      }

      await Promise.allSettled(tasks);
    }

    // 4. JioSaavn vibe pool fallback if fewer than 10 candidates
    if (candidates.length < 10) {
      try {
        const jioTracks = await searchJioSaavn(vibe.query || title || artist, req, 1, 20);
        for (const jt of jioTracks) {
          candidates.push({ track: jt, sourceBoost: 18 });
        }
      } catch (_) { }
    }

    // 4. Strict Vibe Scoring, Language/Scene Lock, Same-Song Core-Title Deduplication & Last-25 Exclusion
    const seenIds = new Set(excludedSet);
    const seenCoreTitles = [];
    const currentCoreTitle = normalizeSongCoreTitle(title);
    if (currentCoreTitle) seenCoreTitles.push(currentCoreTitle);

    const isSameSongDuplicate = (candTitle) => {
      const core = normalizeSongCoreTitle(candTitle);
      if (!core) return false;
      for (const existing of seenCoreTitles) {
        if (core === existing) return true;
        if (core.length >= 6 && existing.length >= 6 && (core.includes(existing) || existing.includes(core))) {
          return true;
        }
      }
      return false;
    };

    const primaryArtistLower = vibe.primaryArtist.toLowerCase();
    const ranked = [];

    const isCompatibleVibe = (candVibe) => {
      if (vibe.language === 'punjabi') {
        return candVibe.mood === 'punjabi' || candVibe.mood === 'party' || candVibe.mood === 'general';
      }
      if (vibe.language === 'bhojpuri') {
        return candVibe.mood === 'bhojpuri' || candVibe.mood === 'general';
      }
      if (vibe.language === 'english') {
        return candVibe.mood === 'english_pop' || candVibe.mood === 'general';
      }
      if (vibe.mood === 'devotional') {
        return candVibe.mood === 'devotional' || candVibe.mood === 'general';
      }
      if (vibe.mood === 'retro_90s' || vibe.mood === 'ghazal') {
        return candVibe.mood === 'retro_90s' || candVibe.mood === 'ghazal' || candVibe.mood === 'general';
      }
      return true;
    };

    const scoreAndPushCandidates = (items) => {
      for (const { track, sourceBoost } of items) {
        if (!track?.id || seenIds.has(track.id)) continue;
        if (isJunkOrShortTrack(track, false)) continue;

        if (isSameSongDuplicate(track.title)) continue;

        const textToCheck = `${track.title || ''} ${track.artist || ''} ${track.genre || ''}`;
        if (vibe.rejectRegex && vibe.rejectRegex.test(textToCheck)) {
          continue;
        }

        const candVibe = analyzeTrackVibe(track.title, track.artist);
        if (!isCompatibleVibe(candVibe)) {
          continue;
        }

        seenIds.add(track.id);
        const core = normalizeSongCoreTitle(track.title);
        if (core) seenCoreTitles.push(core);

        // 40% Co-occurrence (sourceBoost) + 30% Mood/Era + 20% Language/Trending + 10% Same Artist
        let score = sourceBoost;
        if (primaryArtistLower && (track.artist || '').toLowerCase().includes(primaryArtistLower)) {
          score += 10;
        }
        if (candVibe.mood === vibe.mood) score += 20;
        if (candVibe.era === vibe.era) score += 10;
        if (candVibe.language === vibe.language) score += 20;
        score += Math.random() * 8;

        ranked.push({ track, score });
      }
    };

    scoreAndPushCandidates(candidates);

    // If strict language/vibe filtering left fewer than 10 tracks, fetch targeted JioSaavn tracks
    if (ranked.length < 10) {
      try {
        const jioTracks = await searchJioSaavn(vibe.query || `${vibe.primaryArtist} songs` || title, req, 1, 20);
        scoreAndPushCandidates(jioTracks.map((jt) => ({ track: jt, sourceBoost: 18 })));
      } catch (_) { }
    }

    ranked.sort((a, b) => b.score - a.score);

    // Enforce anti-back-to-back primary singer & max 1 same-artist song per 4 tracks
    const diverse = [];
    const deferred = [];
    let lastPrimary = primaryArtistLower;
    let sinceSameArtist = 0;

    for (const item of ranked) {
      const candPrimary = String(item.track.artist || '').split(/,|&|\bfeat\.?\b|\bft\.?\b/i)[0].trim().toLowerCase();
      const isSeedArtist = Boolean(primaryArtistLower && candPrimary && (candPrimary.includes(primaryArtistLower) || primaryArtistLower.includes(candPrimary)));
      const isBackToBack = Boolean(lastPrimary && candPrimary && candPrimary === lastPrimary);

      if (isBackToBack || (isSeedArtist && sinceSameArtist < 4)) {
        deferred.push(item.track);
        continue;
      }
      diverse.push(item.track);
      lastPrimary = candPrimary;
      sinceSameArtist = isSeedArtist ? 0 : sinceSameArtist + 1;
      if (diverse.length >= 15) break;
    }

    for (const dt of deferred) {
      if (diverse.length >= 15) break;
      const candPrimary = String(dt.artist || '').split(/,|&|\bfeat\.?\b|\bft\.?\b/i)[0].trim().toLowerCase();
      if (candPrimary && candPrimary === lastPrimary) continue;
      diverse.push(dt);
      lastPrimary = candPrimary;
    }

    res.json({
      targetVideoId: videoId || null,
      vibe: {
        mood: vibe.mood,
        language: vibe.language,
        era: vibe.era,
        primaryArtist: vibe.primaryArtist,
        query: vibe.query
      },
      tracks: diverse
    });
  } catch (err) {
    console.error('Radio Up Next Error:', err.message);
    res.json({ targetVideoId: videoId || null, vibe, tracks: [] });
  }
});

// 4d. 1-Line "Mood-to-Playlist" Smart Generator (/api/mood-mix?prompt=...)
app.get('/api/mood-mix', async (req, res) => {
  const prompt = String(req.query.prompt || '').trim();
  const baseUrl = getPublicBaseUrl(req);
  if (!prompt) {
    return res.status(400).json({ error: 'prompt query parameter is required' });
  }

  const lower = prompt.toLowerCase();
  let suggestedPreset = 'Flat';
  if (/lofi|lo-fi|slowed|rain|night|chill|sleep|study/.test(lower)) suggestedPreset = 'Slowed';
  else if (/8d|spatial|headphone|immersive/.test(lower)) suggestedPreset = '8D';
  else if (/bass|gym|workout|party|club|phonk|trap|pump/.test(lower)) suggestedPreset = 'Bass Boost';
  else if (/acoustic|unplugged|romantic|vocal|sad|ghazal/.test(lower)) suggestedPreset = 'Vocal';

  const cleanQuery = prompt
    .replace(/\b(create|make|give me|play|a|the|playlist|mix|for|songs?|music|vibe|mood)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim() || prompt;

  try {
    const client = await getYouTubeClient();
    const candidates = [];

    if (client && client.music && typeof client.music.search === 'function') {
      const mRes = await Promise.race([
        client.music.search(`${cleanQuery} songs`, { type: 'song' }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('mood-mix timeout')), 4500))
      ]).catch(() => null);

      const items = mRes?.songs?.contents || mRes?.contents?.[0]?.contents || [];
      for (const item of items) {
        const id = item.id || item.video_id;
        if (!id) continue;
        const rawTitle = item.title?.text || item.title || 'Song';
        if (BLOCKED_KEYWORDS_REGEX.test(rawTitle)) continue;
        const rawArtist = (Array.isArray(item.artists) ? item.artists.map((a) => a.name).join(', ') : item.author?.name) || 'Various Artists';
        const cleaned = sanitizeTrackInfo(rawTitle, rawArtist);
        const finalTitle = cleaned.title || cleanHtmlEntities(rawTitle);
        const finalArtist = cleaned.artist || cleanHtmlEntities(rawArtist);
        const durationSeconds = item.duration?.seconds || item.lengthSeconds || 180;
        const thumbs = item.thumbnail || item.thumbnails || [];
        const rawCover = (Array.isArray(thumbs) ? (thumbs[thumbs.length - 1]?.url || thumbs[0]?.url) : thumbs?.url) || '';
        const cover = getHighResThumbnail(rawCover, id);
        candidates.push({
          id,
          title: finalTitle,
          artist: finalArtist,
          album: prompt,
          duration: durationSeconds,
          durationFormatted: formatDuration(durationSeconds),
          cover,
          thumbnail: cover,
          audioUrl: `${baseUrl}/api/stream/${id}?title=${encodeURIComponent(finalTitle)}`,
          directAudioUrl: null,
          source: 'youtube',
          genre: suggestedPreset,
          tags: ['Mood Mix', suggestedPreset],
          lyrics: []
        });
      }
    }

    if (candidates.length < 10) {
      try {
        const jioTracks = await searchJioSaavn(cleanQuery, req);
        for (const jt of jioTracks) candidates.push(jt);
      } catch (_) { }
    }

    const seen = new Set();
    const unique15 = [];
    for (const t of candidates) {
      if (!t?.id || seen.has(t.id)) continue;
      seen.add(t.id);
      unique15.push(t);
      if (unique15.length >= 15) break;
    }

    res.json({ prompt, query: cleanQuery, suggestedPreset, tracks: unique15 });
  } catch (err) {
    res.status(500).json({ error: err.message, tracks: [] });
  }
});

// 4e. Listen Together Live Sync Rooms (Zero-Cost SSE + Polling Sync)
const syncRooms = new Map();

function cleanupExpiredRooms() {
  const cutoff = Date.now() - 2 * 60 * 60 * 1000;
  for (const [code, room] of syncRooms.entries()) {
    if (room.updatedAt < cutoff && room.clients.size === 0) {
      syncRooms.delete(code);
    }
  }
}

app.post('/api/rooms', (req, res) => {
  cleanupExpiredRooms();
  let code = String(Math.floor(1000 + Math.random() * 9000));
  let attempts = 0;
  while (syncRooms.has(code) && attempts < 50) {
    code = String(Math.floor(1000 + Math.random() * 9000));
    attempts += 1;
  }
  if (syncRooms.has(code)) {
    return res.status(503).json({ error: 'Rooms full, try again shortly' });
  }
  const { track = null, isPlaying = false, currentTime = 0 } = req.body || {};
  const state = { track, isPlaying: Boolean(isPlaying), currentTime: Number(currentTime) || 0, updatedAt: Date.now() };
  syncRooms.set(code, { ...state, clients: new Set() });
  res.json({ code, state });
});

app.get('/api/rooms/:code', (req, res) => {
  const room = syncRooms.get(String(req.params.code || '').trim());
  if (!room) return res.status(404).json({ error: 'Room not found' });
  const { track, isPlaying, currentTime, updatedAt } = room;
  res.json({ code: req.params.code, state: { track, isPlaying, currentTime, updatedAt } });
});

app.post('/api/rooms/:code/sync', (req, res) => {
  const code = String(req.params.code || '').trim();
  let room = syncRooms.get(code);
  if (!room) {
    room = { track: null, isPlaying: false, currentTime: 0, updatedAt: Date.now(), clients: new Set() };
    syncRooms.set(code, room);
  }
  const { track, isPlaying, currentTime, senderId } = req.body || {};
  if (track !== undefined) room.track = track;
  if (isPlaying !== undefined) room.isPlaying = Boolean(isPlaying);
  if (currentTime !== undefined) room.currentTime = Number(currentTime) || 0;
  room.updatedAt = Date.now();

  const payload = JSON.stringify({
    code,
    senderId: senderId || null,
    state: { track: room.track, isPlaying: room.isPlaying, currentTime: room.currentTime, updatedAt: room.updatedAt }
  });

  for (const clientRes of room.clients) {
    try {
      clientRes.write(`data: ${payload}\n\n`);
    } catch (_) { }
  }

  res.json({ ok: true, state: { track: room.track, isPlaying: room.isPlaying, currentTime: room.currentTime, updatedAt: room.updatedAt } });
});

app.get('/api/rooms/:code/events', (req, res) => {
  const code = String(req.params.code || '').trim();
  const room = syncRooms.get(code);
  if (!room) return res.status(404).json({ error: 'Room not found' });

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  room.clients.add(res);
  res.write(`data: ${JSON.stringify({ code, state: { track: room.track, isPlaying: room.isPlaying, currentTime: room.currentTime, updatedAt: room.updatedAt } })}\n\n`);

  const keepAlive = setInterval(() => {
    try { res.write(': ping\n\n'); } catch (_) { }
  }, 20000);

  req.on('close', () => {
    clearInterval(keepAlive);
    room.clients.delete(res);
  });
});

// 4b. Smart Vibe-Matched Next-Mix endpoint (/api/next-mix)
// Combines yt.music.getUpNext(videoId) with artist+mood candidates, deduplicates, and returns top 10 ranked tracks
app.get('/api/next-mix', async (req, res) => {
  const { videoId, title, artist, mood } = req.query;
  const baseUrl = getPublicBaseUrl(req);

  if (!videoId && !title && !artist) {
    return res.status(400).json({ error: 'videoId, title, or artist query parameter is required' });
  }

  // Infer mood keyword from query or title if not explicitly passed
  const inferredMood = mood || (() => {
    const t = `${title || ''}`.toLowerCase();
    if (/lo-?fi|slowed|reverb|chill/.test(t)) return 'lofi chill';
    if (/sad|dard|heartbreak|unplugged/.test(t)) return 'sad acoustic';
    if (/party|bass|dj|remix|dance|club/.test(t)) return 'party bass';
    if (/romantic|love|ishq|pyar/.test(t)) return 'romantic hits';
    if (/acoustic|guitar|piano/.test(t)) return 'acoustic unplugged';
    if (/8d|spatial/.test(t)) return '8d audio';
    return '';
  })();

  const normalizeTrack = (item, tagLabel = 'Up Next') => {
    const id = item.id || item.video_id;
    if (!id) return null;
    const rawTitle = item.title?.text || item.title || 'Song';
    if (BLOCKED_KEYWORDS_REGEX.test(rawTitle)) return null;

    const rawArtist = (Array.isArray(item.artists) ? item.artists.map(a => a.name).join(', ') : item.author?.name) || artist || 'Various Artists';
    const cleaned = sanitizeTrackInfo(rawTitle, rawArtist);
    const finalTitle = cleaned.title || cleanHtmlEntities(rawTitle);
    const finalArtist = cleaned.artist || cleanHtmlEntities(rawArtist);
    const durationSeconds = item.duration?.seconds || item.lengthSeconds || 180;
    const thumbs = item.thumbnail || item.thumbnails || [];
    const rawCover = (Array.isArray(thumbs) ? (thumbs[thumbs.length - 1]?.url || thumbs[0]?.url) : thumbs?.url) || '';
    const cover = getHighResThumbnail(rawCover, id);

    return {
      id,
      title: finalTitle,
      artist: finalArtist,
      album: 'Smart Next-Mix',
      duration: durationSeconds,
      durationFormatted: formatDuration(durationSeconds),
      cover,
      thumbnail: cover,
      audioUrl: `${baseUrl}/api/stream/${id}?title=${encodeURIComponent(finalTitle)}`,
      directAudioUrl: null,
      source: 'youtube',
      genre: inferredMood ? inferredMood : 'Smart Radio',
      tags: ['Smart Radio', tagLabel, ...(inferredMood ? [inferredMood] : [])],
      lyrics: []
    };
  };

  try {
    const client = await getYouTubeClient();
    const candidates = [];

    if (client) {
      const tasks = [];

      // 1. Primary: yt.music.getUpNext(videoId) for authentic YouTube Music radio continuity
      const isValidYtId = typeof videoId === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(videoId);
      if (isValidYtId && client.music && typeof client.music.getUpNext === 'function') {
        tasks.push(
          Promise.race([
            client.music.getUpNext(videoId),
            new Promise((_, reject) => setTimeout(() => reject(new Error('getUpNext timeout')), 3000))
          ])
            .then((upNextRes) => {
              const items = upNextRes?.contents || upNextRes?.playlist?.contents || [];
              for (const item of items) {
                const normalized = normalizeTrack(item, 'YT UpNext');
                if (normalized) candidates.push({ track: normalized, sourceBoost: 20 });
              }
            })
            .catch(() => { })
        );
      }

      // 2. Artist + Mood search candidates
      const cleanArtist = artist ? String(artist).split(/,|&|feat\.|ft\./i)[0].trim() : '';
      const moodQuery = [cleanArtist, inferredMood || 'songs'].filter(Boolean).join(' ').trim();
      if (moodQuery && client.music && typeof client.music.search === 'function') {
        tasks.push(
          Promise.race([
            client.music.search(moodQuery, { type: 'song' }),
            new Promise((_, reject) => setTimeout(() => reject(new Error('music search timeout')), 3000))
          ])
            .then((mRes) => {
              const mItems = mRes?.songs?.contents || mRes?.contents?.[0]?.contents || [];
              for (const item of mItems) {
                const normalized = normalizeTrack(item, 'Artist Mood');
                if (normalized) candidates.push({ track: normalized, sourceBoost: 10 });
              }
            })
            .catch(() => { })
        );
      }

      await Promise.allSettled(tasks);
    }

    // 3. Cloud IP / JioSaavn fallback if YouTube returned fewer than 6 candidates
    if (candidates.length < 6) {
      try {
        const cleanArtist = artist ? String(artist).split(/,|&|feat\.|ft\./i)[0].trim() : '';
        const fallbackQuery = [cleanArtist || title, inferredMood].filter(Boolean).join(' ').trim();
        const jioTracks = await searchJioSaavn(fallbackQuery, req);
        for (const jt of jioTracks) {
          candidates.push({ track: jt, sourceBoost: 8 });
        }
      } catch (_) { }
    }

    // 4. Deduplicate by id & normalized title, exclude current videoId, and rank top 10
    const seenIds = new Set();
    const seenTitles = new Set();
    if (videoId) seenIds.add(videoId);

    const primaryArtistLower = (artist || '').split(/,|&|feat\.|ft\./i)[0].trim().toLowerCase();
    const ranked = [];

    for (const { track, sourceBoost } of candidates) {
      if (!track?.id || seenIds.has(track.id)) continue;
      const normTitle = (track.title || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      if (normTitle && seenTitles.has(normTitle)) continue;

      seenIds.add(track.id);
      if (normTitle) seenTitles.add(normTitle);

      let score = sourceBoost;
      if (primaryArtistLower && (track.artist || '').toLowerCase().includes(primaryArtistLower)) {
        score += 15;
      }
      if (inferredMood && `${track.title} ${track.genre}`.toLowerCase().includes(inferredMood.split(' ')[0])) {
        score += 10;
      }
      ranked.push({ track, score });
    }

    ranked.sort((a, b) => b.score - a.score);
    const top10 = ranked.slice(0, 10).map((r) => r.track);

    res.json({
      targetVideoId: videoId || null,
      mood: inferredMood || null,
      count: top10.length,
      tracks: top10
    });
  } catch (error) {
    console.error('Next-mix error:', error.message);
    res.status(500).json({ error: 'Failed to build next-mix', details: error.message });
  }
});

// Clean audio format selector: strictly prioritizes m4a/mp4 AAC (128kbps-256kbps) over webm/opus
function pickFastAudioFormat(formats, quality = 'normal') {
  if (!formats || formats.length === 0) return null;

  // Filter to valid audio formats with direct playable URL
  const audioOnly = formats.filter(f => f.has_audio && !f.has_video && f.url);
  if (audioOnly.length === 0) return formats[0];

  // Scoring function: strictly prioritize clean m4a/mp4 AAC (itag 140/141) over webm/opus
  const scored = audioOnly.map(f => {
    let score = 0;
    const itag = Number(f.itag);
    const bitrate = Number(f.bitrate || f.average_bitrate || 0);
    const mime = String(f.mime_type || f.mimeType || '').toLowerCase();
    const isMp4 = /mp4|m4a|mp4a/i.test(mime) || itag === 140 || itag === 141 || itag === 139;

    if (isMp4) score += 200;

    if (quality === 'low') {
      if (itag === 140) score += 110;
      else if (itag === 139) score += 85;
      else if (bitrate >= 96000 && bitrate <= 165000) score += 95;
      else if (itag === 250 || itag === 251) score += 50;
      else score += 30;
    } else {
      if (itag === 140) score += 120;      // 128kbps AAC M4A (fastest & cleanest mobile decode)
      else if (itag === 141) score += 115; // 256kbps AAC M4A
      else if (bitrate >= 120000 && bitrate <= 260000) score += 100;
      else if (itag === 251) score += 70;  // 160kbps Opus fallback
      else if (itag === 250) score += 55;
      else score += 35;
    }

    return { format: f, score, bitrate };
  });

  scored.sort((a, b) => b.score - a.score || b.bitrate - a.bitrate);
  return scored[0].format;
}

// Resolve song title from YouTube oEmbed within 1.5s on cloud IPs where Innertube is blocked
async function fetchOEmbedTitle(videoId) {
  if (!videoId || videoId.startsWith('saavn_')) return '';
  try {
    const res = await fetch(`https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${videoId}&format=json`, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(1500)
    });
    if (res.ok) {
      const data = await res.json();
      return cleanHtmlEntities(data.title || '');
    }
  } catch (_) { }
  return '';
}

// Helper to resolve high-speed, direct audio stream format with multi-tier fallback & 2-hour in-memory caching
async function getStreamFormat(videoId, songTitle = '', skipInnertube = false, quality = 'normal') {
  // If songTitle was not provided in query, fetch it via oEmbed in ~150ms for reliable cloud fallback
  if (!songTitle && !videoId.startsWith('saavn_')) {
    songTitle = await fetchOEmbedTitle(videoId);
  }

  // 1. Check in-memory stream URL cache (2-hour TTL) (only if not skipping Innertube/retrying)
  if (!skipInnertube) {
    const cached = streamUrlCache.get(videoId);
    if (cached && cached.expiresAt > Date.now()) {
      return cached;
    }
  }

  // 2. Check if track is a JioSaavn track (prefixed with saavn_ or stored in saavnMediaCache)
  if (videoId.startsWith('saavn_') || saavnMediaCache.has(videoId)) {
    const rawId = videoId.replace(/^saavn_/, '');
    let saavnMeta = saavnMediaCache.get(videoId) || saavnMediaCache.get(rawId);

    // If not cached in RAM, fetch song details from JioSaavn
    if (!saavnMeta || (!saavnMeta.directUrl && !saavnMeta.encUrl)) {
      try {
        const detailsRes = await fetch(`https://www.jiosaavn.com/api.php?__call=song.getDetails&cc=in&_marker=0%3F_marker%3D0&_format=json&pids=${rawId}`, {
          headers: { 'User-Agent': 'Mozilla/5.0' },
          signal: AbortSignal.timeout(3500)
        });
        if (detailsRes.ok) {
          const dJson = await detailsRes.json();
          const obj = dJson[rawId] || dJson[Object.keys(dJson)[0]];
          if (obj) {
            saavnMeta = {
              encUrl: obj.encrypted_media_url,
              title: cleanHtmlEntities(obj.song),
              artist: cleanHtmlEntities(obj.primary_artists),
              duration: parseInt(obj.duration, 10) || 180
            };
            saavnMediaCache.set(videoId, saavnMeta);
          }
        }
      } catch (err) {
        console.warn('Failed to fetch JioSaavn song details:', err.message);
      }
    }

    if (saavnMeta?.directUrl) {
      const result = {
        url: saavnMeta.directUrl,
        contentLength: 4500000,
        mimeType: 'audio/mp4',
        itag: 140,
        bitrate: 320000,
        isSaavn: true,
        expiresAt: Date.now() + STREAM_CACHE_TTL
      };
      streamUrlCache.set(videoId, result);
      return result;
    }

    if (saavnMeta?.encUrl) {
      try {
        const tokenUrl = `https://www.jiosaavn.com/api.php?bitrate=160&api_version=4&_format=json&ctx=web6dot0&_marker=0&__call=song.generateAuthToken&url=${encodeURIComponent(saavnMeta.encUrl)}`;
        const tokenRes = await fetch(tokenUrl, {
          headers: { 'User-Agent': 'Mozilla/5.0' },
          signal: AbortSignal.timeout(4000)
        });
        if (tokenRes.ok) {
          const tokenJson = await tokenRes.json();
          if (tokenJson.auth_url) {
            const result = {
              url: tokenJson.auth_url,
              contentLength: 6000000,
              mimeType: 'audio/mp4',
              itag: 140,
              bitrate: 320000,
              isSaavn: true,
              expiresAt: Date.now() + STREAM_CACHE_TTL
            };
            streamUrlCache.set(videoId, result);
            return result;
          }
        }
      } catch (tokenErr) {
        console.warn('JioSaavn generateAuthToken error:', tokenErr.message);
      }
    }
  }

  // 3 & 4. SmartTube / SimpMusic Innertube + Piped with strict 4-second total timeout cap
  if (!skipInnertube) {
    const extractYouTubeOrPiped = async () => {
      const client = await getYouTubeClient();
      if (client) {
        const clientsToTry = ['IOS', 'ANDROID_VR', 'TV_EMBEDDED'];
        for (const c of clientsToTry) {
          try {
            const infoPromise = client.getInfo(videoId, { client: c });
            const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error('YT getInfo timeout')), 1400));
            const info = await Promise.race([infoPromise, timeoutPromise]);
            const formats = info.streaming_data?.adaptive_formats || [];
            const best = pickFastAudioFormat(formats, quality);

            if (best && best.url) {
              const contentLength = parseInt(best.content_length, 10) || 3500000;
              const mimeType = best.mime_type || 'audio/mp4; codecs="mp4a.40.2"';
              const result = {
                url: best.url,
                contentLength,
                mimeType,
                itag: best.itag,
                bitrate: best.bitrate,
                isSaavn: false,
                expiresAt: Date.now() + STREAM_CACHE_TTL
              };
              if (streamUrlCache.size >= 500) {
                const oldestKey = streamUrlCache.keys().next().value;
                streamUrlCache.delete(oldestKey);
              }
              streamUrlCache.set(videoId, result);
              return result;
            }
          } catch (err) {
            console.warn(`${c} client getInfo failed for ${videoId}:`, err.message);
          }
        }
      }

      // Parallel Piped race (no sequential 9s wait)
      const pipedInstances = [
        'https://api.piped.private.coffee',
        'https://pipedapi.kavin.rocks',
        'https://piped-api.lunar.icu'
      ];
      try {
        const bestPiped = await Promise.any(
          pipedInstances.map(async (instance) => {
            const pRes = await fetch(`${instance}/streams/${videoId}`, {
              headers: { 'User-Agent': 'Mozilla/5.0' },
              signal: AbortSignal.timeout(2500)
            });
            if (!pRes.ok) throw new Error('Piped non-ok');
            const pData = await pRes.json();
            const audioStreams = (pData.audioStreams || []).filter((s) => s.url && !s.videoOnly);
            if (audioStreams.length === 0) throw new Error('No piped streams');
            audioStreams.sort((a, b) => {
              const aMp4 = /mp4|m4a/i.test(a.mimeType || a.format || '') ? 1 : 0;
              const bMp4 = /mp4|m4a/i.test(b.mimeType || b.format || '') ? 1 : 0;
              if (aMp4 !== bMp4) return bMp4 - aMp4;
              return (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0);
            });
            return audioStreams[0];
          })
        );
        if (bestPiped?.url) {
          const result = {
            url: bestPiped.url,
            contentLength: bestPiped.contentLength || 3500000,
            mimeType: bestPiped.mimeType || 'audio/mp4',
            itag: 140,
            bitrate: bestPiped.bitrate || 128000,
            isSaavn: false,
            expiresAt: Date.now() + STREAM_CACHE_TTL
          };
          if (streamUrlCache.size >= 500) {
            const oldestKey = streamUrlCache.keys().next().value;
            streamUrlCache.delete(oldestKey);
          }
          streamUrlCache.set(videoId, result);
          return result;
        }
      } catch (_) { }
      return null;
    };

    try {
      const ytOrPiped = await Promise.race([
        extractYouTubeOrPiped(),
        new Promise((resolve) => setTimeout(() => resolve(null), 4000))
      ]);
      if (ytOrPiped) return ytOrPiped;
    } catch (_) { }
  }

  // 5. Ultimate Cloud IP Fallback: JioSaavn Search by Title
  // When hosted on Render cloud IP, YouTube blocks Innertube with 403 or bot detection.
  // We seamlessly fall back to JioSaavn by song title so the track ALWAYS plays!
  if (songTitle && songTitle.trim()) {
    try {
      console.log(`[Stream Fallback] Searching JioSaavn for "${songTitle}" on cloud IP...`);
      const jioSearchUrl = `https://www.jiosaavn.com/api.php?__call=search.getResults&_format=json&_marker=0&api_version=4&ctx=web6dot0&n=3&p=1&q=${encodeURIComponent(songTitle)}`;
      const sRes = await fetch(jioSearchUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Accept': 'application/json, text/plain, */*'
        },
        signal: AbortSignal.timeout(3500)
      });
      if (sRes.ok) {
        const sJson = await sRes.json();
        const candidate = sJson.results?.[0];
        const encUrl = candidate?.more_info?.encrypted_media_url;
        if (encUrl) {
          const tokenUrl = `https://www.jiosaavn.com/api.php?bitrate=320&api_version=4&_format=json&ctx=web6dot0&_marker=0&__call=song.generateAuthToken&url=${encodeURIComponent(encUrl)}`;
          const tokenRes = await fetch(tokenUrl, {
            headers: { 'User-Agent': 'Mozilla/5.0' },
            signal: AbortSignal.timeout(3500)
          });
          if (tokenRes.ok) {
            const tokenJson = await tokenRes.json();
            if (tokenJson.auth_url) {
              const result = {
                url: tokenJson.auth_url,
                contentLength: 6000000,
                mimeType: 'audio/mp4',
                itag: 140,
                bitrate: 320000,
                isSaavn: true,
                expiresAt: Date.now() + STREAM_CACHE_TTL
              };
              streamUrlCache.set(videoId, result);
              return result;
            }
          }
        }
      }
    } catch (jioErr) {
      console.warn('JioSaavn title stream fallback failed:', jioErr.message);
    }

    // 5b. Audius direct stream fallback (dead saavn.dev/jiosaavn-api-lemon mirrors removed)

    try {
      const aRes = await fetch(`https://discoveryprovider.audius.co/v1/tracks/search?query=${encodeURIComponent(songTitle)}&app_name=Masakali`, {
        signal: AbortSignal.timeout(3000)
      });
      if (aRes.ok) {
        const aJson = await aRes.json();
        const first = Array.isArray(aJson?.data) ? aJson.data.find((t) => t?.id) : null;
        if (first?.id) {
          const result = {
            url: `https://discoveryprovider.audius.co/v1/tracks/${first.id}/stream?app_name=Masakali`,
            contentLength: 4500000,
            mimeType: 'audio/mpeg',
            itag: 140,
            bitrate: 160000,
            isSaavn: true,
            expiresAt: Date.now() + STREAM_CACHE_TTL
          };
          streamUrlCache.set(videoId, result);
          return result;
        }
      }
    } catch (_) { }
  }

  throw new Error('No playable audio stream format found');
}

// 5. Pre-Warming Endpoint (/api/warm/:videoId) for instant 0ms next-song startup
app.get('/api/warm/:videoId', async (req, res) => {
  const { videoId } = req.params;
  const songTitle = req.query.title || '';
  if (!videoId) return res.status(400).json({ error: 'Missing videoId' });

  // If already in RAM, return 0ms confirmation
  const cached = streamUrlCache.get(videoId);
  if (cached && cached.expiresAt > Date.now()) {
    return res.json({
      status: 'cached',
      videoId,
      cached: true,
      mimeType: cached.mimeType,
      contentLength: cached.contentLength
    });
  }

  try {
    const format = await getStreamFormat(videoId, songTitle);
    res.json({
      status: 'warmed',
      videoId,
      cached: false,
      mimeType: format.mimeType,
      contentLength: format.contentLength
    });
  } catch (err) {
    res.status(500).json({ error: 'Pre-warm failed', details: err.message });
  }
});

// 6. High-Throughput Direct Audio Stream Proxy with FULL HTTP 206 Partial Content Range Support
// 5b. Direct Stream URL Resolver (/api/stream-url/:videoId) for client-side 5h CDN caching
app.get('/api/stream-url/:videoId', async (req, res) => {
  const { videoId } = req.params;
  const songTitle = [req.query.title, req.query.artist].filter(Boolean).join(' ').trim();
  if (!videoId) return res.status(400).json({ error: 'Missing videoId' });
  try {
    const streamFormat = await getStreamFormat(videoId, songTitle);
    res.setHeader('Cache-Control', 'public, max-age=18000');
    return res.json({
      url: streamFormat.url,
      mimeType: streamFormat.mimeType,
      bitrate: streamFormat.bitrate || 128000,
      isSaavn: Boolean(streamFormat.isSaavn),
      expiresAt: streamFormat.expiresAt || (Date.now() + STREAM_CACHE_TTL)
    });
  } catch (err) {
    return res.status(404).json({ error: 'Stream URL unavailable', details: err.message });
  }
});

// Vercel-compatible JioSaavn 320kbps AAC/MP4 Search & 206-Range Stream Proxy
app.all('/api/audio/stream', async (req, res) => {
  const { default: handler } = await import('../api/audio/stream.js');
  return handler(req, res);
});
app.get('/api/search/songs', async (req, res) => {
  const { default: handler } = await import('../api/search/songs.js');
  return handler(req, res);
});

// 6. High-Speed Streaming Endpoint (/api/stream/:videoId) with 302 CDN Redirect + 206 Partial Range Support
app.all('/api/stream/:videoId', async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return res.status(405).end();
  }

  const { videoId } = req.params;
  const songTitle = [req.query.title, req.query.artist].filter(Boolean).join(' ').trim();
  const quality = (req.query.quality === 'low' || req.headers['save-data'] === 'on') ? 'low' : 'normal';
  if (!videoId) {
    return res.status(400).json({ error: 'Missing videoId' });
  }

  try {
    let streamFormat = await getStreamFormat(videoId, songTitle, false, quality);

    // Support HEAD probes for fast metadata checks
    if (req.method === 'HEAD') {
      res.status(200);
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('Cache-Control', 'public, max-age=7200, immutable, no-transform');
      res.setHeader('Content-Type', streamFormat.mimeType);
      res.setHeader('Content-Length', streamFormat.contentLength);
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Headers', 'Range, Accept-Ranges, Content-Type');
      res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, Content-Length');
      return res.end();
    }

    // Direct Client-Side CDN Redirect ONLY for Referer-free CDNs (Audius); proxy saavncdn.com with Referer: jiosaavn.com
    const needsSaavnReferer = streamFormat.url && /saavncdn\.com/i.test(streamFormat.url);
    if (req.method === 'GET' && streamFormat.isSaavn && !needsSaavnReferer && streamFormat.url && req.query.proxy !== '1') {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'public, max-age=7200');
      return res.redirect(302, streamFormat.url);
    }

    const rangeHeader = req.headers.range;
    const abortController = new AbortController();

    res.on('close', () => {
      if (!res.writableEnded) abortController.abort();
    });

    const upstreamHeaders = streamFormat.isSaavn
      ? {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Referer': 'https://www.jiosaavn.com/',
        'Accept': '*/*'
      }
      : {
        'User-Agent': 'com.google.ios.youtube/19.29.1 (iPhone16,2; U; CPU iOS 17_5_1 like Mac OS X; en_US)',
        'Accept': '*/*'
      };
    if (rangeHeader) {
      upstreamHeaders['Range'] = rangeHeader;
    }

    let upstreamRes = await fetch(streamFormat.url, {
      headers: upstreamHeaders,
      signal: abortController.signal
    });

    // If upstream returns 403/429/410 (e.g. YouTube blocked/rate-limited cloud IP), switch to JioSaavn/Audius fallback
    if ((upstreamRes.status === 403 || upstreamRes.status === 429 || upstreamRes.status === 410) && !streamFormat.isSaavn) {
      console.warn(`Upstream ${upstreamRes.status} on stream for ${videoId}. Cloud IP restriction encountered. Falling back to JioSaavn/Audius stream...`);
      streamUrlCache.delete(videoId);
      const fallbackTitle = songTitle || req.query.title || (await fetchOEmbedTitle(videoId));
      streamFormat = await getStreamFormat(videoId, fallbackTitle, true);
      if (streamFormat.isSaavn && !/saavncdn\.com/i.test(streamFormat.url || '') && streamFormat.url && req.query.proxy !== '1') {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Cache-Control', 'public, max-age=7200');
        return res.redirect(302, streamFormat.url);
      }
      const retryHeaders = streamFormat.isSaavn
        ? {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Referer': 'https://www.jiosaavn.com/',
          'Accept': '*/*'
        }
        : upstreamHeaders;
      if (rangeHeader) retryHeaders['Range'] = rangeHeader;
      upstreamRes = await fetch(streamFormat.url, {
        headers: retryHeaders,
        signal: abortController.signal
      });
    }

    if (!upstreamRes.ok && upstreamRes.status !== 206) {
      console.warn(`Upstream returned status ${upstreamRes.status} for ${videoId}`);
      return res.status(upstreamRes.status).json({ error: 'Upstream stream error', status: upstreamRes.status });
    }

    res.status(upstreamRes.status);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('Cache-Control', 'public, max-age=7200, immutable, no-transform');
    const upstreamContentType = upstreamRes.headers.get('content-type');
    const resolvedContentType = upstreamContentType && !/octet-stream/i.test(upstreamContentType)
      ? upstreamContentType
      : (streamFormat.mimeType || 'audio/mp4');
    res.setHeader('Content-Type', resolvedContentType);
    if (upstreamRes.headers.get('content-range')) {
      res.setHeader('Content-Range', upstreamRes.headers.get('content-range'));
    }
    if (upstreamRes.headers.get('content-length')) {
      res.setHeader('Content-Length', upstreamRes.headers.get('content-length'));
    }
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Range, Accept-Ranges, Content-Type');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, Content-Length');

    if (!upstreamRes.body) {
      return res.end();
    }

    // High-throughput 64KB chunks to ensure smooth buffering without audio stalls
    const nodeStream = Readable.fromWeb(upstreamRes.body, { highWaterMark: 64 * 1024 });
    nodeStream.on('error', (err) => {
      console.warn(`Stream pipe error for ${videoId}:`, err.message);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Stream failed', details: err.message });
      }
    });

    nodeStream.pipe(res);
  } catch (error) {
    console.error(`Stream extraction error for ${videoId}:`, error.message);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Stream extraction failed', details: error.message });
    }
  }
});

// 6. Real Synced Lyrics from LRCLIB with Strict Duration Match (±7s) & YouTube Captions Fallback
app.get('/api/lyrics', async (req, res) => {
  const { track, artist, duration, videoId } = req.query;

  if (!track) {
    return res.status(400).json({ error: 'track query parameter is required' });
  }

  // 1. Sanitize track and artist (strip (From "..."), [Official...], feat./ft., etc.)
  const sanitized = sanitizeTrackInfo(track, artist);
  const cleanTitle = (sanitized.title || track || '')
    .replace(/\(\s*from\s+["']?[^)"']+["']?\s*\)/gi, '')
    .replace(/\[\s*official[^\]]*\]/gi, '')
    .replace(/\(\s*official[^)]*\)/gi, '')
    .replace(/\b(feat\.?|ft\.?)\s+[^([\n]+/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  const cleanArtist = (sanitized.artist || artist || '').trim();
  const numDuration = duration ? parseFloat(duration) : 0;

  // Cache key based on videoId or sanitized title & artist
  const cacheKey = (videoId ? `vid_${videoId}___` : '') + `${cleanTitle.toLowerCase()}___${cleanArtist.toLowerCase()}`;
  if (lyricsMemoryCache.has(cacheKey)) {
    return res.json(lyricsMemoryCache.get(cacheKey));
  }

  try {
    // 2. Build fast parallel LRCLIB queries with a strict 4000ms timeout
    const fetchWithTimeout = async (url) => {
      try {
        const response = await fetch(url, {
          headers: { 'User-Agent': 'AS-Music-Player/1.0 (https://github.com/as-music)' },
          signal: AbortSignal.timeout(4000)
        });
        if (response.ok) {
          return await response.json();
        }
      } catch (e) {
        // Timeout or fetch error swallowed for graceful fallback
      }
      return null;
    };

    let exactUrl = `https://lrclib.net/api/get?track_name=${encodeURIComponent(cleanTitle)}&artist_name=${encodeURIComponent(cleanArtist)}`;
    if (numDuration > 0) exactUrl += `&duration=${Math.round(numDuration)}`;

    const searchComboUrl = `https://lrclib.net/api/search?q=${encodeURIComponent(`${cleanTitle} ${cleanArtist}`.trim())}`;
    const searchTitleOnlyUrl = `https://lrclib.net/api/search?q=${encodeURIComponent(cleanTitle)}`;

    // Query LRCLIB endpoints in parallel
    const [exactResult, searchComboResult, searchTitleResult] = await Promise.allSettled([
      fetchWithTimeout(exactUrl),
      fetchWithTimeout(searchComboUrl),
      cleanTitle !== `${cleanTitle} ${cleanArtist}`.trim() ? fetchWithTimeout(searchTitleOnlyUrl) : Promise.resolve(null)
    ]);

    const candidates = [];
    if (exactResult.status === 'fulfilled' && exactResult.value && !exactResult.value.error) {
      candidates.push(exactResult.value);
    }
    if (searchComboResult.status === 'fulfilled' && Array.isArray(searchComboResult.value)) {
      candidates.push(...searchComboResult.value);
    }
    if (searchTitleResult.status === 'fulfilled' && Array.isArray(searchTitleResult.value)) {
      candidates.push(...searchTitleResult.value);
    }

    // 3. Strict Scoring & Verification:
    // Reject any candidate whose duration differs by > 7s, title doesn't match, or artist doesn't match!
    const ignoredArtists = new Set(['various artists', 'unknown', 'unknown artist', 'masakali']);
    const primaryArtists = cleanArtist
      .split(/,|&|\bfeat\.?\b|\bft\.?\b|\||\//i)
      .map((a) => a.toLowerCase().replace(/[^a-z0-9\s]/g, '').trim())
      .filter((a) => a.length >= 2 && !ignoredArtists.has(a));

    const validCandidates = candidates.filter(c => {
      if (!c || (!c.syncedLyrics && !c.plainLyrics)) return false;

      // Duration tolerance: strictly within ±7 seconds of playing track
      if (numDuration > 0 && c.duration && Number.isFinite(c.duration)) {
        if (Math.abs(c.duration - numDuration) > 7) {
          return false;
        }
      }

      // Title similarity check: ensure at least one significant token matches or substrings overlap
      const cTitle = (c.trackName || '').toLowerCase().trim();
      const tTitle = cleanTitle.toLowerCase().trim();
      const tTokens = tTitle.split(/\s+/).filter(t => t.length > 2);
      const cTokens = cTitle.split(/\s+/).filter(t => t.length > 2);
      const hasOverlap = tTokens.some(tok => cTokens.includes(tok)) || cTitle.includes(tTitle) || tTitle.includes(cTitle);

      if (tTokens.length > 0 && !hasOverlap) {
        return false;
      }

      // Strict Artist Verification: LRCLIB artistName must match at least one primary artist of the playing song
      if (primaryArtists.length > 0) {
        const cArtistNorm = (c.artistName || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
        if (!cArtistNorm) return false;
        const artistMatches = primaryArtists.some((pa) => {
          if (cArtistNorm.includes(pa) || pa.includes(cArtistNorm)) return true;
          const paTokens = pa.split(/\s+/).filter((w) => w.length >= 4 && w !== 'singh' && w !== 'kumar' && w !== 'sharma' && w !== 'music');
          return paTokens.length > 0 && paTokens.every((w) => cArtistNorm.includes(w));
        });
        if (!artistMatches) {
          return false;
        }
      }

      return true;
    });

    let best = validCandidates.find(c => c.syncedLyrics && c.syncedLyrics.trim().length > 0);
    if (!best) {
      best = validCandidates.find(c => c.plainLyrics && c.plainLyrics.trim().length > 0);
    }

    if (best) {
      let parsedLyrics = [];
      let isSynced = false;

      if (best.syncedLyrics) {
        isSynced = true;
        const lines = best.syncedLyrics.split('\n');
        for (const line of lines) {
          const match = line.match(/\[(\d{2}):(\d{2}(?:\.\d{2,3})?)\](.*)/);
          if (match) {
            const minutes = parseInt(match[1], 10);
            const seconds = parseFloat(match[2]);
            const text = match[3].trim();
            const totalSeconds = parseFloat((minutes * 60 + seconds).toFixed(2));
            if (text) {
              parsedLyrics.push({ time: totalSeconds, text });
            }
          }
        }
      } else if (best.plainLyrics) {
        const lines = best.plainLyrics.split('\n').filter(l => l.trim().length > 0);
        const estDuration = numDuration > 0 ? numDuration : (best.duration || 180);
        const step = estDuration / (lines.length || 1);
        parsedLyrics = lines.map((text, i) => ({
          time: parseFloat((i * step).toFixed(1)),
          text: text.trim()
        }));
      }

      if (parsedLyrics.length > 0) {
        const payload = {
          track: best.trackName || cleanTitle,
          artist: best.artistName || cleanArtist,
          synced: isSynced,
          source: 'LRCLIB',
          lyrics: parsedLyrics
        };

        lyricsMemoryCache.set(cacheKey, payload);
        if (lyricsMemoryCache.size > 500) {
          const firstKey = lyricsMemoryCache.keys().next().value;
          lyricsMemoryCache.delete(firstKey);
        }

        return res.json(payload);
      }
    }

    // 4. YouTube Transcript & Captions Fallback (SimpMusic Style)
    // If LRCLIB had no matching duration or lyrics, pull timed captions or LyricFind from YouTube
    if (videoId) {
      const client = await getYouTubeClient();
      if (client) {
        const ytTranscript = await fetchYouTubeTranscript(videoId, client, numDuration);
        if (ytTranscript && ytTranscript.lyrics && ytTranscript.lyrics.length > 0) {
          const payload = {
            track: cleanTitle,
            artist: cleanArtist,
            synced: ytTranscript.synced,
            source: ytTranscript.source,
            lyrics: ytTranscript.lyrics
          };

          lyricsMemoryCache.set(cacheKey, payload);
          return res.json(payload);
        }
      }
    }

    return res.status(404).json({ error: 'Lyrics not found' });
  } catch (error) {
    console.error('Lyrics error:', error);
    res.status(500).json({ error: 'Lyrics fetch failed', details: error.message });
  }
});

// Serve production frontend assets from dist (allows running 24/7 as a standalone unified service)
app.use(express.static(distPath));

// SPA catch-all fallback for client-side routing
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) {
    return next();
  }
  const indexPath = path.join(distPath, 'index.html');
  if (fs.existsSync(indexPath)) {
    return res.sendFile(indexPath);
  }
  // If dist/index.html does not exist on Render, redirect to live Vercel frontend
  res.redirect('https://masakalimusicapp.vercel.app');
});

connectMongo().finally(() => {
  app.listen(PORT, () => {
  console.log(`\n======================================================`);
  console.log(`🕊️ Masakali Backend running on http://localhost:${PORT}`);
  console.log(`📁 Static Assets Serving: ${distPath}`);
  console.log(`📡 Real Music Search:   GET http://localhost:${PORT}/api/search?q=...`);
  console.log(`🔥 Trending Songs:      GET http://localhost:${PORT}/api/trending`);
  console.log(`✨ Smart Auto-Play:     GET http://localhost:${PORT}/api/related?videoId=...`);
  console.log(`🎧 206 Partial Stream:  GET http://localhost:${PORT}/api/stream/:videoId`);
  console.log(`🎤 Real Synced Lyrics:  GET http://localhost:${PORT}/api/lyrics?track=...&artist=...`);
  console.log(`======================================================\n`);

  // 24/7 Keep-Alive self-ping for free tier clouds (Render, Railway, Koyeb)
  const externalUrl = process.env.RENDER_EXTERNAL_URL || process.env.PUBLIC_URL;
  if (externalUrl) {
    const pingUrl = `${externalUrl.replace(/\/+$/, '')}/api/health`;
    console.log(`⏱️ Initializing 24/7 Keep-Alive self-ping: ${pingUrl} (every 10 minutes)`);
    setInterval(async () => {
      try {
        const pingRes = await fetch(pingUrl);
        if (pingRes.ok) {
          console.log(`💚 [24/7 Keep-Alive] Ping OK at ${new Date().toLocaleTimeString()}`);
        }
      } catch (err) {
        console.warn(`⚠️ [24/7 Keep-Alive] Ping warning: ${err.message}`);
      }
    }, 10 * 60 * 1000); // 10 minutes interval to prevent Render free-tier sleep
  }
});
});
