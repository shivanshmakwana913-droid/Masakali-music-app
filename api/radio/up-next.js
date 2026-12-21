// Vercel Serverless Function: GET /api/radio/up-next?videoId=...&title=...&artist=...
// Layer 1 Hybrid Candidate Sourcing: YouTube Music InnerTube `next` (RDAMVM) + JioSaavn `reco.getreco`

const YT_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;
const FETCH_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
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

function parseDurationSeconds(text = '') {
  const parts = String(text).trim().split(':').map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return 210;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 210;
}

function formatDuration(sec = 210) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r < 10 ? '0' : ''}${r}`;
}

function normalizeTitleKey(title = '') {
  return decodeHtml(title)
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/[^a-z0-9\u0900-\u097f]+/g, ' ')
    .trim();
}

function collectPanelRenderers(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const item of node) collectPanelRenderers(item, out);
    return out;
  }
  if (node.playlistPanelVideoRenderer) {
    out.push(node.playlistPanelVideoRenderer);
  }
  for (const val of Object.values(node)) {
    if (val && typeof val === 'object') collectPanelRenderers(val, out);
  }
  return out;
}

async function resolveYtVideoIdFromSearch(title, artist, signal) {
  const query = `${title || ''} ${artist || ''}`.trim();
  if (!query) return null;
  const resp = await fetch('https://music.youtube.com/youtubei/v1/search?prettyPrint=false', {
    method: 'POST',
    signal,
    headers: {
      ...FETCH_HEADERS,
      'Content-Type': 'application/json',
      Origin: 'https://music.youtube.com',
      Referer: 'https://music.youtube.com/'
    },
    body: JSON.stringify({
      context: {
        client: {
          clientName: 'WEB_REMIX',
          clientVersion: '1.20240417.01.00',
          hl: 'en',
          gl: 'IN'
        }
      },
      query,
      params: 'EgWKAQIIAWoKEAMQBBAJEAoQBQ%3D%3D'
    })
  });
  if (!resp.ok) return null;
  const json = await resp.json();
  const str = JSON.stringify(json);
  const match = str.match(/"videoId":"([a-zA-Z0-9_-]{11})"/);
  return match ? match[1] : null;
}

async function fetchYouTubeMusicAutomix(videoId, title, artist) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    let seedId = YT_ID_REGEX.test(videoId || '') ? videoId : null;
    if (!seedId && title) {
      seedId = await resolveYtVideoIdFromSearch(title, artist, controller.signal);
    }
    if (!seedId) return [];

    const resp = await fetch('https://music.youtube.com/youtubei/v1/next?prettyPrint=false', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        ...FETCH_HEADERS,
        'Content-Type': 'application/json',
        Origin: 'https://music.youtube.com',
        Referer: 'https://music.youtube.com/'
      },
      body: JSON.stringify({
        context: {
          client: {
            clientName: 'WEB_REMIX',
            clientVersion: '1.20240417.01.00',
            hl: 'en',
            gl: 'IN'
          }
        },
        videoId: seedId,
        playlistId: `RDAMVM${seedId}`
      })
    });
    if (!resp.ok) return [];
    const data = await resp.json();
    const renderers = collectPanelRenderers(data);
    const tracks = [];

    for (const r of renderers) {
      const id = r?.videoId;
      if (!id || id === seedId) continue;
      const rawTitle = r?.title?.runs?.map((x) => x.text).join('') || r?.title?.simpleText || '';
      if (!rawTitle) continue;

      const bylineRuns = r?.shortBylineText?.runs || r?.longBylineText?.runs || [];
      const artistParts = bylineRuns
        .filter((x) => x?.text && !/^(\s*•\s*|\s*,\s*|\s*&\s*|\d+\s*(views|plays)|[\d:]+)$/i.test(x.text.trim()))
        .filter((x, i, arr) => i === 0 || x.navigationEndpoint?.browseEndpoint || arr.length <= 2)
        .map((x) => x.text.trim());
      const artistName = artistParts.join(', ') || bylineRuns[0]?.text || 'Various Artists';

      const thumbs = r?.thumbnail?.thumbnails || [];
      const rawThumb = thumbs[thumbs.length - 1]?.url || thumbs[0]?.url || `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
      const thumbnail = rawThumb.startsWith('//') ? `https:${rawThumb}` : rawThumb;
      const durationSec = parseDurationSeconds(r?.lengthText?.simpleText || '');

      tracks.push({
        id,
        title: decodeHtml(rawTitle),
        artist: decodeHtml(artistName),
        thumbnail,
        cover: thumbnail,
        duration: durationSec,
        durationFormatted: formatDuration(durationSec),
        source: 'youtube',
        isNativeRelated: true
      });
    }
    return tracks;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJioSaavnRadio(title, artist) {
  const query = `${title || ''} ${artist || ''}`.trim();
  if (!query) return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const searchUrl = `https://www.jiosaavn.com/api.php?__call=search.getResults&q=${encodeURIComponent(query)}&_format=json&_marker=0&ctx=web6dot0`;
    const searchResp = await fetch(searchUrl, { signal: controller.signal, headers: FETCH_HEADERS });
    if (!searchResp.ok) return [];
    const searchJson = await searchResp.json();
    const firstResult = searchJson?.results?.[0];
    const pid = firstResult?.id;
    if (!pid) return [];

    const recoUrl = `https://www.jiosaavn.com/api.php?__call=reco.getreco&pid=${encodeURIComponent(pid)}&_format=json&_marker=0&ctx=web6dot0`;
    const recoResp = await fetch(recoUrl, { signal: controller.signal, headers: FETCH_HEADERS });
    if (!recoResp.ok) return [];
    const recoJson = await recoResp.json();
    const list = Array.isArray(recoJson) ? recoJson : (Array.isArray(recoJson?.results) ? recoJson.results : []);

    return list
      .filter((item) => item?.id && item.id !== pid && (item.title || item.song))
      .map((item) => {
        const rawTitle = item.title || item.song || '';
        const primaryArtists = item?.more_info?.artistMap?.primary_artists;
        const artistName = Array.isArray(primaryArtists) && primaryArtists.length > 0
          ? primaryArtists.map((a) => a.name).filter(Boolean).join(', ')
          : (item.more_info?.music || item.subtitle || 'Various Artists');
        const rawThumb = item.image || '';
        const thumbnail = rawThumb
          .replace(/150x150|50x50/g, '500x500')
          .replace(/^http:\/\//i, 'https://');
        const durationSec = Number(item?.more_info?.duration || item?.duration || 210) || 210;

        return {
          id: String(item.id),
          title: decodeHtml(rawTitle),
          artist: decodeHtml(artistName),
          album: decodeHtml(item?.more_info?.album || item?.album || 'JioSaavn Radio'),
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
}

export function mergeHybridCandidates(ytTracks = [], saavnTracks = [], seedId = '', limit = 30) {
  const seenIds = new Set(seedId ? [String(seedId)] : []);
  const seenTitles = new Set();
  const merged = [];

  const maxLen = Math.max(ytTracks.length, saavnTracks.length);
  for (let i = 0; i < maxLen && merged.length < limit; i++) {
    for (const candidate of [ytTracks[i], saavnTracks[i]]) {
      if (!candidate?.id || merged.length >= limit) continue;
      if (seenIds.has(candidate.id)) continue;
      const titleKey = normalizeTitleKey(candidate.title);
      if (titleKey && seenTitles.has(titleKey)) continue;
      seenIds.add(candidate.id);
      if (titleKey) seenTitles.add(titleKey);
      merged.push(candidate);
    }
  }
  return merged;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(204).end();

  const { videoId = '', title = '', artist = '' } = req.query || {};
  if (!videoId && !title) {
    return res.status(400).json({ error: 'videoId or title is required', tracks: [] });
  }

  const [ytRes, saavnRes] = await Promise.allSettled([
    fetchYouTubeMusicAutomix(String(videoId), String(title), String(artist)),
    fetchJioSaavnRadio(String(title), String(artist))
  ]);

  const ytTracks = ytRes.status === 'fulfilled' && Array.isArray(ytRes.value) ? ytRes.value : [];
  const saavnTracks = saavnRes.status === 'fulfilled' && Array.isArray(saavnRes.value) ? saavnRes.value : [];
  const tracks = mergeHybridCandidates(ytTracks, saavnTracks, String(videoId), 30);

  res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=600');
  return res.status(200).json({
    tracks,
    sources: {
      youtube: ytTracks.length,
      jiosaavn: saavnTracks.length
    }
  });
}
