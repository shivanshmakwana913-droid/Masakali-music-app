import { Readable } from 'node:stream';

const SAAVN_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Referer': 'https://www.jiosaavn.com/',
  'Origin': 'https://www.jiosaavn.com',
  'Accept': '*/*'
};

const GARBAGE_REGEX = /\b(slowed|reverb|8d|lofi|lo-fi|karaoke|ringtone|cover|remix|mashup)\b/i;

// In-memory TTL cache for resolved JioSaavn CDN URLs (avoids repeated search calls on 206 Range seeks)
const resolvedCdnCache = new Map();
const CACHE_TTL_MS = 2 * 60 * 60 * 1000;

function decodeHtml(str = '') {
  return String(str)
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}

async function resolveSaavnTrack({ id = '', title = '', artist = '' }) {
  const cleanId = String(id || '').replace(/^saavn_/, '').trim();
  const query = `${title} ${artist}`.trim();
  const cacheKey = cleanId || query.toLowerCase();
  if (!cacheKey) return null;

  const cached = resolvedCdnCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached;
  }

  let candidate = null;

  if (cleanId && /^[a-zA-Z0-9_-]{6,16}$/.test(cleanId) && !/^[a-zA-Z0-9_-]{11}$/.test(cleanId)) {
    try {
      const dRes = await fetch(
        `https://www.jiosaavn.com/api.php?__call=song.getDetails&pids=${encodeURIComponent(cleanId)}&api_version=4&_format=json&_marker=0&ctx=web6dot0`,
        { headers: SAAVN_HEADERS, signal: AbortSignal.timeout(3500) }
      );
      if (dRes.ok) {
        const dJson = await dRes.json();
        candidate = dJson?.songs?.[0] || dJson?.[cleanId] || null;
      }
    } catch {}
  }

  if (!candidate && query) {
    const sRes = await fetch(
      `https://www.jiosaavn.com/api.php?__call=search.getResults&q=${encodeURIComponent(query)}&api_version=4&_format=json&_marker=0&ctx=web6dot0`,
      { headers: SAAVN_HEADERS, signal: AbortSignal.timeout(3500) }
    );
    if (sRes.ok) {
      const sJson = await sRes.json();
      const results = Array.isArray(sJson?.results) ? sJson.results : [];
      const wantsVariant = GARBAGE_REGEX.test(query);
      candidate = (wantsVariant
        ? results[0]
        : results.find((r) => !GARBAGE_REGEX.test(String(r?.title || r?.song || '')))) || results[0];
    }
  }

  const encUrl = candidate?.more_info?.encrypted_media_url || candidate?.encrypted_media_url;
  if (!encUrl) return null;

  // Request 320kbps AAC/MP4 first, fallback to 160kbps if unavailable
  let authUrl = null;
  for (const bitrate of ['320', '160']) {
    try {
      const tRes = await fetch(
        `https://www.jiosaavn.com/api.php?bitrate=${bitrate}&api_version=4&_format=json&ctx=web6dot0&_marker=0&__call=song.generateAuthToken&url=${encodeURIComponent(encUrl)}`,
        { headers: SAAVN_HEADERS, signal: AbortSignal.timeout(3500) }
      );
      if (tRes.ok) {
        const tJson = await tRes.json();
        if (tJson?.auth_url) {
          authUrl = tJson.auth_url;
          break;
        }
      }
    } catch {}
  }

  if (!authUrl) return null;

  const primaryArtists = candidate?.more_info?.artistMap?.primary_artists;
  const artistName = Array.isArray(primaryArtists) && primaryArtists.length > 0
    ? primaryArtists.map((a) => a.name).filter(Boolean).join(', ')
    : (candidate?.subtitle || artist || '');

  const entry = {
    saavnId: candidate.id,
    cdnUrl: authUrl,
    metadata: {
      title: decodeHtml(candidate.title || candidate.song || title),
      artist: decodeHtml(artistName),
      album: decodeHtml(candidate?.more_info?.album || candidate?.album || ''),
      duration: Number(candidate?.more_info?.duration || candidate?.duration || 0) || undefined,
      cover: String(candidate?.image || '').replace(/150x150|50x50/g, '500x500').replace(/^http:\/\//i, 'https://') || undefined
    },
    expiresAt: Date.now() + CACHE_TTL_MS
  };

  if (resolvedCdnCache.size >= 300) {
    resolvedCdnCache.delete(resolvedCdnCache.keys().next().value);
  }
  resolvedCdnCache.set(cacheKey, entry);
  return entry;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Range, Accept-Ranges, Content-Type');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, Content-Length, Content-Type');
  if (req.method === 'OPTIONS') return res.status(204).end();

  const { id = '', title = '', artist = '', probe = '' } = req.query || {};
  if (!id && !title) {
    return res.status(400).json({ error: 'id or title is required' });
  }

  try {
    const resolved = await resolveSaavnTrack({ id, title, artist });
    if (!resolved?.cdnUrl) {
      return res.status(404).json({ error: 'No clean JioSaavn stream found' });
    }

    const params = new URLSearchParams();
    if (resolved.saavnId) params.set('id', `saavn_${resolved.saavnId}`);
    if (title) params.set('title', String(title));
    if (artist) params.set('artist', String(artist));

    if (probe === '1') {
      return res.status(200).json({
        ok: true,
        streamUrl: `/api/audio/stream?${params.toString()}`,
        source: 'jiosaavn',
        metadata: resolved.metadata
      });
    }

    const upstreamHeaders = { ...SAAVN_HEADERS };
    // Cap open-ended or missing Range requests to 3.5MB chunks (safely under Vercel's 4.5MB limit)
    // to minimize serverless re-fetches and prevent mobile buffer underruns.
    const MAX_CHUNK_BYTES = 3584 * 1024;
    const rawRange = String(req.headers.range || '').trim();
    if (req.method === 'GET') {
      const m = rawRange.match(/^bytes=(\d+)-(\d*)$/i);
      if (m) {
        const start = Number(m[1]);
        const end = m[2] ? Number(m[2]) : (start + MAX_CHUNK_BYTES - 1);
        const cappedEnd = Math.min(end, start + MAX_CHUNK_BYTES - 1);
        upstreamHeaders.Range = `bytes=${start}-${cappedEnd}`;
      } else if (rawRange) {
        upstreamHeaders.Range = rawRange;
      } else {
        upstreamHeaders.Range = `bytes=0-${MAX_CHUNK_BYTES - 1}`;
      }
    } else if (rawRange) {
      upstreamHeaders.Range = rawRange;
    }

    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    const upstreamRes = await fetch(resolved.cdnUrl, {
      method: req.method === 'HEAD' ? 'HEAD' : 'GET',
      headers: upstreamHeaders,
      signal: controller.signal
    });

    if (!upstreamRes.ok && upstreamRes.status !== 206) {
      return res.status(upstreamRes.status).json({ error: 'Upstream CDN error' });
    }

    res.status(upstreamRes.status);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'public, max-age=3600, no-transform');
    const ct = upstreamRes.headers.get('content-type');
    res.setHeader('Content-Type', ct && !/octet-stream/i.test(ct) ? ct : 'audio/mp4');
    if (upstreamRes.headers.get('content-range')) {
      res.setHeader('Content-Range', upstreamRes.headers.get('content-range'));
    }
    if (upstreamRes.headers.get('content-length')) {
      res.setHeader('Content-Length', upstreamRes.headers.get('content-length'));
    }

    if (req.method === 'HEAD' || !upstreamRes.body) {
      return res.end();
    }

    const nodeStream = Readable.fromWeb(upstreamRes.body, { highWaterMark: 64 * 1024 });
    nodeStream.on('error', () => {
      if (!res.headersSent) res.status(500).end();
    });
    return nodeStream.pipe(res);
  } catch (err) {
    if (!res.headersSent) {
      return res.status(500).json({ error: err?.message || 'Audio proxy error' });
    }
  }
}
