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

function normalizeMatchText(str = '') {
  return decodeHtml(str)
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\b(official|video|audio|lyric|lyrics|lyrical|full\s*song|hd|4k|8k|from\s+[^,]+)\b/gi, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function getCandidateArtistText(item) {
  const primaryArtists = item?.more_info?.artistMap?.primary_artists;
  if (Array.isArray(primaryArtists) && primaryArtists.length > 0) {
    return primaryArtists.map((a) => a.name).filter(Boolean).join(', ');
  }
  return String(item?.subtitle || '').split(' - ')[0] || '';
}

function pickBestSaavnCandidate(results, { title = '', artist = '', duration = 0 }) {
  if (!Array.isArray(results) || results.length === 0) return null;
  const targetTitle = normalizeMatchText(title);
  const targetTitleCompact = targetTitle.replace(/\s+/g, '');
  const targetTitleTokens = targetTitle.split(' ').filter((w) => w.length >= 2);
  const targetArtist = normalizeMatchText(artist);
  const targetArtistTokens = targetArtist.split(' ').filter((w) => w.length >= 2);
  const targetDuration = Number(duration) || 0;
  const wantsVariant = GARBAGE_REGEX.test(`${title} ${artist}`);

  let best = null;
  let bestScore = -Infinity;

  for (const r of results) {
    const rawTitle = decodeHtml(r?.title || r?.song || '');
    const rawArtist = decodeHtml(getCandidateArtistText(r));
    const candTitle = normalizeMatchText(rawTitle);
    const candTitleCompact = candTitle.replace(/\s+/g, '');
    const candArtist = normalizeMatchText(rawArtist);
    const candDuration = Number(r?.more_info?.duration || r?.duration || 0) || 0;

    let score = 0;
    const isExactTitle = Boolean(
      targetTitleCompact &&
      (candTitleCompact === targetTitleCompact || (targetTitle && candTitle === targetTitle))
    );
    const isPrefixTitle = Boolean(
      targetTitleCompact &&
      (candTitleCompact.startsWith(targetTitleCompact) || targetTitleCompact.startsWith(candTitleCompact))
    );

    if (isExactTitle) score += 120;
    else if (isPrefixTitle) score += 65;

    let titleHits = 0;
    for (const tok of targetTitleTokens) {
      if (candTitle.includes(tok)) titleHits += 1;
    }
    if (targetTitleTokens.length > 0) {
      score += (titleHits / targetTitleTokens.length) * 60;
    }

    let artistHits = 0;
    for (const tok of targetArtistTokens) {
      if (candArtist.includes(tok)) artistHits += 1;
    }
    if (targetArtistTokens.length > 0 && artistHits > 0) {
      score += (artistHits / targetArtistTokens.length) * 40;
    }

    // Duration proximity check (prevents matching unrelated tracks or shorts)
    if (targetDuration > 0 && candDuration > 0) {
      const diff = Math.abs(targetDuration - candDuration);
      if (diff <= 4) score += 35;
      else if (diff <= 12) score += 20;
      else if (diff <= 25) score += 5;
      else if (diff > 45) score -= 50;
    }

    const isVariant = GARBAGE_REGEX.test(`${rawTitle} ${rawArtist}`);
    if (!wantsVariant && isVariant) score -= 80;

    // Require genuine title similarity when title was provided
    const hasTitleMatch =
      !targetTitleTokens.length ||
      isExactTitle ||
      isPrefixTitle ||
      titleHits / targetTitleTokens.length >= 0.6;

    if (!hasTitleMatch) continue;

    if (score > bestScore) {
      bestScore = score;
      best = r;
    }
  }

  return best && bestScore >= 40 ? best : null;
}

async function resolveSaavnTrack({ id = '', title = '', artist = '', duration = 0, enc = '' }) {
  const cleanId = String(id || '').replace(/^saavn_/, '').trim();
  const providedEnc = String(enc || '').trim();
  const query = `${title} ${artist}`.trim();
  const cacheKey = cleanId || (providedEnc ? `enc_${providedEnc.slice(0, 24)}` : `${query.toLowerCase()}::${Math.round(Number(duration) || 0)}`);
  if (!cacheKey) return null;

  const cached = resolvedCdnCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached;
  }

  let candidate = null;
  let encUrl = providedEnc || '';

  // Fast path: if search already supplied encrypted_media_url, skip the slow song.getDetails round-trip (~700-1100ms saved!)
  if (!encUrl && cleanId && /^[a-zA-Z0-9_-]{6,16}$/.test(cleanId) && !/^[a-zA-Z0-9_-]{11}$/.test(cleanId)) {
    try {
      const dRes = await fetch(
        `https://www.jiosaavn.com/api.php?__call=song.getDetails&pids=${encodeURIComponent(cleanId)}&api_version=4&_format=json&_marker=0&ctx=web6dot0`,
        { headers: SAAVN_HEADERS, signal: AbortSignal.timeout(4500) }
      );
      if (dRes.ok) {
        const dJson = await dRes.json();
        candidate = dJson?.songs?.[0] || dJson?.[cleanId] || null;
      }
    } catch {}
  }

  if (!encUrl && !candidate && query) {
    const sRes = await fetch(
      `https://www.jiosaavn.com/api.php?__call=search.getResults&q=${encodeURIComponent(query)}&n=10&api_version=4&_format=json&_marker=0&ctx=web6dot0`,
      { headers: SAAVN_HEADERS, signal: AbortSignal.timeout(4500) }
    );
    if (sRes.ok) {
      const sJson = await sRes.json();
      const results = Array.isArray(sJson?.results) ? sJson.results : [];
      candidate = pickBestSaavnCandidate(results, { title, artist, duration });
    }
  }

  if (!encUrl) {
    encUrl = candidate?.more_info?.encrypted_media_url || candidate?.encrypted_media_url || '';
  }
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
    saavnId: candidate?.id || cleanId,
    cdnUrl: authUrl,
    metadata: {
      title: decodeHtml(candidate?.title || candidate?.song || title),
      artist: decodeHtml(artistName),
      album: decodeHtml(candidate?.more_info?.album || candidate?.album || ''),
      duration: Number(candidate?.more_info?.duration || candidate?.duration || duration || 0) || undefined,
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

  const { id = '', title = '', artist = '', duration = '', enc = '', probe = '' } = req.query || {};
  if (!id && !title && !enc) {
    return res.status(400).json({ error: 'id, title, or enc is required' });
  }

  try {
    const resolved = await resolveSaavnTrack({ id, title, artist, duration: Number(duration) || 0, enc });
    if (!resolved?.cdnUrl) {
      return res.status(404).json({ error: 'No clean JioSaavn stream found' });
    }

    const params = new URLSearchParams();
    if (resolved.saavnId) params.set('id', `saavn_${resolved.saavnId}`);
    if (title) params.set('title', String(title));
    if (artist) params.set('artist', String(artist));
    if (enc) params.set('enc', String(enc));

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
