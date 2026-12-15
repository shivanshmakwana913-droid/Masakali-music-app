// SimpMusic-Inspired SponsorBlock Non-Music Intro/Outro Auto-Skipper
// Silently queries SponsorBlock for YouTube tracks to skip talking intros/outros seamlessly.

const sponsorCache = new Map();
const YT_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;

/**
 * Fetch SponsorBlock non-music / intro / outro segments for a YouTube video ID.
 * Returns normalized array of { start, end, category }.
 */
export async function fetchSponsorSegments(videoId) {
  if (!videoId || !YT_ID_REGEX.test(String(videoId))) return [];
  if (sponsorCache.has(videoId)) return sponsorCache.get(videoId);

  try {
    const categories = encodeURIComponent(JSON.stringify(['music_offtopic', 'intro', 'outro']));
    const url = `https://sponsor.ajay.app/api/skipSegments?videoID=${encodeURIComponent(videoId)}&categories=${categories}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(2500) });
    if (!res.ok) {
      sponsorCache.set(videoId, []);
      return [];
    }
    const data = await res.json();
    const segments = Array.isArray(data)
      ? data
          .map((item) => ({
            start: Number(item?.segment?.[0] ?? 0),
            end: Number(item?.segment?.[1] ?? 0),
            category: item?.category || 'music_offtopic'
          }))
          .filter((s) => Number.isFinite(s.start) && Number.isFinite(s.end) && s.end - s.start >= 1.5)
      : [];

    if (sponsorCache.size >= 200) {
      const oldest = sponsorCache.keys().next().value;
      sponsorCache.delete(oldest);
    }
    sponsorCache.set(videoId, segments);
    return segments;
  } catch {
    return [];
  }
}
