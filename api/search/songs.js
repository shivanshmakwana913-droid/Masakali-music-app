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

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();

  const { q = '', limit = '20' } = req.query || {};
  const query = String(q).trim();
  if (!query) return res.status(200).json({ tracks: [] });

  try {
    const resp = await fetch(
      `https://www.jiosaavn.com/api.php?__call=search.getResults&q=${encodeURIComponent(query)}&n=${Math.min(30, Number(limit) || 20)}&api_version=4&_format=json&_marker=0&ctx=web6dot0`,
      { headers: SAAVN_HEADERS, signal: AbortSignal.timeout(4000) }
    );
    if (!resp.ok) return res.status(200).json({ tracks: [] });
    const data = await resp.json();
    const list = Array.isArray(data?.results) ? data.results : [];

    const tracks = list
      .filter((item) => item?.id && (item.title || item.song))
      .map((item) => {
        const duration = Number(item?.more_info?.duration || item?.duration || 210) || 210;
        const primaryArtists = item?.more_info?.artistMap?.primary_artists;
        const artistName = Array.isArray(primaryArtists) && primaryArtists.length > 0
          ? primaryArtists.map((a) => a.name).filter(Boolean).join(', ')
          : (item?.subtitle || 'Artist');
        const title = decodeHtml(item.title || item.song || '');
        const artist = decodeHtml(artistName);
        const cover = String(item.image || '')
          .replace(/150x150|50x50/g, '500x500')
          .replace(/^http:\/\//i, 'https://');
        const streamUrl = `/api/audio/stream?id=saavn_${encodeURIComponent(item.id)}&title=${encodeURIComponent(title)}&artist=${encodeURIComponent(artist)}`;

        return {
          id: `saavn_${item.id}`,
          title,
          artist,
          album: decodeHtml(item?.more_info?.album || item?.album || 'Single'),
          duration,
          durationFormatted: formatDuration(duration),
          cover: cover || '/logo.png',
          thumbnail: cover || '/logo.png',
          audioUrl: streamUrl,
          directAudioUrl: streamUrl,
          source: 'jiosaavn',
          isOfficialChannel: true,
          genre: item.language || item?.more_info?.language || 'Music',
          tags: ['JioSaavn', item.language || item?.more_info?.language || 'Music']
        };
      });

    res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=600');
    return res.status(200).json({ tracks });
  } catch {
    return res.status(200).json({ tracks: [] });
  }
}
