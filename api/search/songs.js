// Vercel Serverless Function: GET /api/search/songs?q=...
// Queries official JioSaavn Search API (api_version=4) so search returns clean 320kbps-backed tracks instead of Audius lo-fi/bootlegs.

const SAAVN_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Referer': 'https://www.jiosaavn.com/',
  'Accept-Language': 'en-IN,en;q=0.9,hi;q=0.8'
};

function decodeHtml(str = '') {
  return String(str)
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}

function formatDuration(sec = 210) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r < 10 ? '0' : ''}${r}`;
}

function normalizeSearchQuery(raw = '') {
  return String(raw || '')
    .replace(/\b(official|video|audio|lyric|lyrics|lyrical|full\s*song|mp3|download|hd|4k|8k)\b/gi, ' ')
    .replace(/[^\p{L}\p{N}\s']/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildAltSpellings(query = '') {
  const alts = [];
  const cleaned = normalizeSearchQuery(query);
  if (cleaned && cleaned.toLowerCase() !== query.toLowerCase()) alts.push(cleaned);

  const phonetic = (cleaned || query)
    .replace(/\bpyaar\b/gi, 'pyar')
    .replace(/\bdeewana\b/gi, 'diwana')
    .replace(/\bzindagi\b/gi, 'jindagi')
    .replace(/\bintezaar\b/gi, 'intezar')
    .replace(/\bibaadat\b/gi, 'ibadat')
    .replace(/\btujhko\b/gi, 'tujko')
    .replace(/\bmujhe\b/gi, 'muje')
    .replace(/\baa\b/gi, 'a')
    .replace(/\s+/g, ' ')
    .trim();
  if (phonetic && phonetic.toLowerCase() !== (cleaned || query).toLowerCase()) alts.push(phonetic);

  return [...new Set(alts)];
}

async function fetchSaavnResults(query, limit, page) {
  const resp = await fetch(
    `https://www.jiosaavn.com/api.php?__call=search.getResults&q=${encodeURIComponent(query)}&n=${limit}&p=${page}&api_version=4&_format=json&_marker=0&ctx=web6dot0`,
    { headers: SAAVN_HEADERS, signal: AbortSignal.timeout(4500) }
  );
  if (!resp.ok) return [];
  const data = await resp.json();
  return Array.isArray(data?.results) ? data.results : [];
}

function mapSaavnTrack(item) {
  const duration = Number(item?.more_info?.duration || item?.duration || 210) || 210;
  const primaryArtists = item?.more_info?.artistMap?.primary_artists;
  const artistName = Array.isArray(primaryArtists) && primaryArtists.length > 0
    ? primaryArtists.map((a) => a.name).filter(Boolean).join(', ')
    : (item?.subtitle || 'Artist');
  const title = decodeHtml(item.title || item.song || '');
  const artist = decodeHtml(artistName);
  const rawImg = String(item.image || '').replace(/^http:\/\//i, 'https://');
  const cover = rawImg ? rawImg.replace(/150x150|50x50/g, '500x500') : '/logo.png';
  const thumbnail = rawImg ? rawImg.replace(/500x500|50x50/g, '150x150') : '/logo.png';
  const encUrl = item?.more_info?.encrypted_media_url || item?.encrypted_media_url || '';
  const streamParams = new URLSearchParams({
    id: `saavn_${item.id}`,
    title,
    artist
  });
  if (encUrl) streamParams.set('enc', encUrl);
  const streamUrl = `/api/audio/stream?${streamParams.toString()}`;

  return {
    id: `saavn_${item.id}`,
    title,
    artist,
    album: decodeHtml(item?.more_info?.album || item?.album || 'Single'),
    duration,
    durationFormatted: formatDuration(duration),
    cover,
    thumbnail,
    audioUrl: streamUrl,
    directAudioUrl: streamUrl,
    source: 'jiosaavn',
    isOfficialChannel: true,
    language: item.language || item?.more_info?.language || '',
    genre: item.language || item?.more_info?.language || 'Music',
    year: item.year || '',
    tags: ['JioSaavn', item.language || item?.more_info?.language || 'Music']
  };
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();

  const { q = '', limit = '20', page = '1' } = req.query || {};
  const query = String(q).trim();
  if (!query) return res.status(200).json({ tracks: [] });

  const safeLimit = Math.min(30, Math.max(5, Number(limit) || 20));
  const safePage = Math.max(1, Number(page) || 1);

  try {
    let list = await fetchSaavnResults(query, safeLimit, safePage);

    // Fallback expansion for page 1 if query had noise words, punctuation, or alternate Roman-Hindi spelling
    if (safePage === 1 && list.length < 3) {
      const seen = new Set(list.map((i) => i?.id).filter(Boolean));
      const alts = buildAltSpellings(query);
      for (const altQ of alts) {
        if (list.length >= safeLimit) break;
        const extra = await fetchSaavnResults(altQ, safeLimit, 1).catch(() => []);
        for (const item of extra) {
          if (item?.id && !seen.has(item.id)) {
            seen.add(item.id);
            list.push(item);
          }
        }
      }
    }

    const tracks = list
      .filter((item) => item?.id && (item.title || item.song))
      .map(mapSaavnTrack);

    res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=600');
    return res.status(200).json({ tracks, page: safePage, hasMore: tracks.length >= safeLimit });
  } catch {
    return res.status(200).json({ tracks: [], page: safePage, hasMore: false });
  }
}
