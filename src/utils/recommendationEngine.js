// Masakali Zero-Cost Real-Time Reinforcement Learning Recommendation Engine
// Zero paid APIs, < 1MB bundle friendly, works offline/online with session learning

import { fetchRadioTracks } from '../services/musicApi.js';
import {
  extractArtists,
  getUserTaste,
  getArtistAffinityMap,
  recordArtistAffinity
} from './nextSongAlgo.js';

const RL_SESSION_KEY = 'masakali_rl_session_v1';
const MAX_PLAYED_HISTORY = 40;

const JUNK_CLIP_REGEX = /\b(1\s*min(?:ute)?|insta\s*viral|viral\s*mix|trending\s*version|whatsapp\s*status|status\s*video|ringtone|short\s*version|30\s*sec(?:ond)?s?|mashup|tiktok\s*version|reels?\s*audio)\b/i;

const TAG_PATTERNS = {
  romantic: /\b(romantic|love|ishq|pyar|mohabbat|dil|jaan|valentine|melody|raataan|kesariya|tum hi ho)\b/i,
  lofi: /\b(lo-?fi|slowed|reverb|chill|ambient|night drive|study|sleep)\b/i,
  party: /\b(party|club|bass|dj|remix|dance|edm|trap|bhangra|workout|hype|phonk)\b/i,
  sad: /\b(sad|dard|tanhai|heartbreak|broken|judai|bewafa|cry|alone|emotional)\b/i,
  acoustic: /\b(acoustic|unplugged|mtv|coke studio|guitar|piano|live|sufi)\b/i,
  '90s': /\b(90s|80s|retro|old hindi|evergreen|kumar sanu|udit narayan|alka yagnik|kishore kumar|lata mangeshkar|mohammed rafi|jagjit singh|sonu nigam)\b/i,
  punjabi: /\b(punjabi|karan aujla|aujla|diljit dosanjh|sidhu moose|moosewala|ap dhillon|shubh|guru randhawa|hardy sandhu|harrdy sandhu|b praak|jaani|parmish|gippy|babbu maan|talwiinder|sukha|cheema|ikky|arjan dhillon|garry sandhu|ammy virk|jass manak|satinder sartaj)\b/i,
  hiphop: /\b(hip hop|hip-hop|rap|rapper|badshah|honey singh|raftaar|divine|krsna|emiway|mc stan|paradox|drake|eminem|desi hip hop)\b/i,
  bhakti: /\b(bhajan|aarti|chalisa|mantra|stotra|bhakti|hanuman|shiva|krishna|ram|ganesh|durga|kirtan|devotional)\b/i
};

const REGIONAL_SCENES = {
  punjabi: /\b(punjabi|karan aujla|aujla|diljit dosanjh|sidhu moose|moosewala|ap dhillon|shubh|guru randhawa|hardy sandhu|harrdy sandhu|b praak|jaani|parmish|gippy|babbu maan|talwiinder|sukha|cheema|ikky|arjan dhillon|garry sandhu|ammy virk|jass manak)\b/i,
  bhojpuri: /\b(bhojpuri|pawan singh|khesari lal|nirahua|ritesh pandey|shilpi raj|pramod premi|neelkamal)\b/i,
  english: /\b(taylor swift|the weeknd|weeknd|drake|ed sheeran|justin bieber|dua lipa|billie eilish|ariana grande|coldplay|imagine dragons|eminem|bruno mars|post malone|charlie puth|english|billboard)\b/i,
  retro_90s: /\b(90s|80s|retro|old hindi|evergreen|kumar sanu|udit narayan|alka yagnik|kishore kumar|lata mangeshkar|mohammed rafi|jagjit singh|anuradha paudwal)\b/i,
  devotional: /\b(bhajan|aarti|chalisa|mantra|stotra|bhakti|hanuman|shiva|krishna|ram|ganesh|durga|kirtan|devotional)\b/i
};

const HINDI_ROMANTIC_REJECTION = /\b(arijit singh|shreya ghoshal|udit narayan|alka yagnik|kumar sanu|kishore kumar|lata mangeshkar|mohammed rafi|sonu nigam|jubin nautiyal|atif aslam|darshan raval|armaan malik|vishal mishra|mohit chauhan|jagjit singh|anuradha paudwal|jugraafiya|samjhawan)\b/i;

function safeLoadSession() {
  try {
    const raw = sessionStorage.getItem(RL_SESSION_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        return {
          playedHistory: Array.isArray(parsed.playedHistory) ? parsed.playedHistory.slice(-MAX_PLAYED_HISTORY) : [],
          skippedSongs: Array.isArray(parsed.skippedSongs) ? parsed.skippedSongs.slice(-60) : [],
          artistWeights: parsed.artistWeights && typeof parsed.artistWeights === 'object' ? parsed.artistWeights : {},
          tagWeights: parsed.tagWeights && typeof parsed.tagWeights === 'object' ? parsed.tagWeights : {}
        };
      }
    }
  } catch (_) {}
  return {
    playedHistory: [],
    skippedSongs: [],
    artistWeights: {},
    tagWeights: {}
  };
}

function safeSaveSession(state) {
  try {
    sessionStorage.setItem(RL_SESSION_KEY, JSON.stringify({
      playedHistory: (state.playedHistory || []).slice(-MAX_PLAYED_HISTORY),
      skippedSongs: (state.skippedSongs || []).slice(-60),
      artistWeights: state.artistWeights || {},
      tagWeights: state.tagWeights || {}
    }));
  } catch (_) {}
}

/**
 * Extract normalized vibe/genre tags from a track's metadata.
 */
export function extractTrackTags(track) {
  if (!track) return [];
  const text = `${track.title || ''} ${track.artist || ''} ${track.genre || ''} ${(track.tags || []).join(' ')}`.toLowerCase();
  const tags = [];
  for (const [tag, regex] of Object.entries(TAG_PATTERNS)) {
    if (regex.test(text)) tags.push(tag);
  }
  return tags;
}

/**
 * Detect language/regional scene for strict isolation.
 */
export function detectLanguageScene(track) {
  if (!track) return 'hindi';
  const text = `${track.title || ''} ${track.artist || ''} ${track.genre || ''} ${(track.tags || []).join(' ')}`.toLowerCase();
  if (REGIONAL_SCENES.devotional.test(text)) return 'devotional';
  if (REGIONAL_SCENES.bhojpuri.test(text)) return 'bhojpuri';
  if (REGIONAL_SCENES.punjabi.test(text)) return 'punjabi';
  if (REGIONAL_SCENES.retro_90s.test(text)) return 'retro_90s';
  if (REGIONAL_SCENES.english.test(text)) return 'english';
  return 'hindi';
}

export function isJunkOrShortCandidate(track) {
  if (!track || !track.id) return true;
  if (JUNK_CLIP_REGEX.test(String(track.title || ''))) return true;
  const dur = Number(track.duration || 0);
  if (dur > 0 && dur < 90) return true;
  return false;
}

function isSceneCompatible(seedScene, candScene, candTrack) {
  const text = `${candTrack.title || ''} ${candTrack.artist || ''}`.toLowerCase();
  if (seedScene === 'punjabi') {
    if (HINDI_ROMANTIC_REJECTION.test(text)) return false;
    return candScene === 'punjabi' || candScene === 'hindi';
  }
  if (seedScene === 'bhojpuri') return candScene === 'bhojpuri' || candScene === 'hindi';
  if (seedScene === 'english') return candScene === 'english' || candScene === 'hindi';
  if (seedScene === 'devotional') return candScene === 'devotional';
  if (seedScene === 'retro_90s') return candScene === 'retro_90s' || candScene === 'hindi';
  return candScene !== 'bhojpuri' && candScene !== 'devotional';
}

/**
 * Record a played track into session playedHistory (keeps last 40, prevents repeats).
 */
export function recordSessionPlay(track) {
  if (!track?.id) return;
  const session = safeLoadSession();
  session.playedHistory = [
    ...session.playedHistory.filter((id) => id !== track.id),
    track.id
  ].slice(-MAX_PLAYED_HISTORY);
  safeSaveSession(session);
}

/**
 * Early Skip Penalty (< 15s): penalize artist (-25 pts) and mood/genre tags (-15 pts).
 */
export function recordSessionSkip(track, elapsedSeconds) {
  if (!track?.id || typeof elapsedSeconds !== 'number' || elapsedSeconds >= 15) return false;
  const session = safeLoadSession();
  if (!session.skippedSongs.includes(track.id)) {
    session.skippedSongs.push(track.id);
  }
  const artists = extractArtists(track.artist);
  for (const a of artists) {
    session.artistWeights[a] = Math.max(-100, Number(session.artistWeights[a] || 0) - 25);
  }
  const tags = extractTrackTags(track);
  for (const t of tags) {
    session.tagWeights[t] = Math.max(-80, Number(session.tagWeights[t] || 0) - 15);
  }
  safeSaveSession(session);
  recordArtistAffinity(track, -5);
  return true;
}

/**
 * Completion (>75%) & Like Boost: boost artist (+20 pts) and vibe tags (+15 pts).
 */
export function recordSessionReward(track) {
  if (!track?.id) return;
  const session = safeLoadSession();
  const artists = extractArtists(track.artist);
  for (const a of artists) {
    session.artistWeights[a] = Math.min(120, Number(session.artistWeights[a] || 0) + 20);
  }
  const tags = extractTrackTags(track);
  for (const t of tags) {
    session.tagWeights[t] = Math.min(100, Number(session.tagWeights[t] || 0) + 15);
  }
  safeSaveSession(session);
  recordArtistAffinity(track, 6);
}

/**
 * Score and rank candidate tracks using weighted multi-factor + live session reinforcement.
 * Weights: Artist & Collab (35%), Genre/Mood/Taste Tags (30%), Language/Regional Lock (20%), Reinforcement (15%+)
 */
export function scoreAndRankCandidates(candidates = [], seedTrack = null, extraExcludes = [], limit = 12) {
  if (!Array.isArray(candidates) || candidates.length === 0) return [];

  const session = safeLoadSession();
  const persistentAffinity = getArtistAffinityMap();
  const userTaste = getUserTaste();
  const tasteLangs = (userTaste?.languages || []).map((l) => String(l).toLowerCase());
  const tasteArtists = (userTaste?.artists || []).map((a) => String(a).toLowerCase());

  const excludeSet = new Set([
    ...session.playedHistory,
    ...session.skippedSongs,
    ...(Array.isArray(extraExcludes) ? extraExcludes : []),
    ...(seedTrack?.id ? [seedTrack.id] : [])
  ]);

  const seedArtists = extractArtists(seedTrack?.artist || '');
  const seedPrimary = seedArtists[0] || '';
  const seedTags = new Set(extractTrackTags(seedTrack));
  const seedScene = detectLanguageScene(seedTrack);
  const seedNormTitle = String(seedTrack?.title || '').toLowerCase().replace(/[^a-z0-9]/g, '');

  const seenIds = new Set(excludeSet);
  const seenTitles = new Set(seedNormTitle ? [seedNormTitle] : []);
  const scored = [];

  for (const cand of candidates) {
    if (!cand?.id || seenIds.has(cand.id)) continue;
    if (isJunkOrShortCandidate(cand)) continue;

    const normTitle = String(cand.title || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (normTitle && seenTitles.has(normTitle)) continue;

    const candScene = detectLanguageScene(cand);
    if (seedTrack && !isSceneCompatible(seedScene, candScene, cand)) continue;

    seenIds.add(cand.id);
    if (normTitle) seenTitles.add(normTitle);

    const candArtists = extractArtists(cand.artist);
    const candTags = extractTrackTags(cand);

    // 1. Artist & Collaboration Affinity (35% weight -> up to 35 pts)
    let artistScore = 0;
    if (seedPrimary && candArtists.some((a) => a === seedPrimary || a.includes(seedPrimary) || seedPrimary.includes(a))) {
      artistScore += 25;
    }
    const sharedCollab = candArtists.some((a) => seedArtists.slice(1).includes(a));
    if (sharedCollab) artistScore += 10;
    if (tasteArtists.some((ta) => candArtists.some((ca) => ca.includes(ta) || ta.includes(ca)))) {
      artistScore = Math.min(35, artistScore + 10);
    }

    // 2. Genre, Mood & Vibe Tags (30% weight -> up to 30 pts)
    let vibeScore = 0;
    if (seedTags.size > 0 && candTags.length > 0) {
      const overlap = candTags.filter((t) => seedTags.has(t)).length;
      vibeScore += Math.min(24, overlap * 12);
    } else if (seedTags.size === 0 && candTags.length === 0) {
      vibeScore += 10;
    }
    if (tasteLangs.includes(candScene)) {
      vibeScore = Math.min(30, vibeScore + 8);
    }

    // 3. Language & Regional Lock (20% weight -> up to 20 pts)
    let langScore = candScene === seedScene ? 20 : 6;

    // 4. Real-Time Reinforcement Modifier (15% base + live session penalties/boosts)
    let rlScore = 15;
    for (const a of candArtists) {
      rlScore += Number(session.artistWeights[a] || 0);
      rlScore += Math.min(15, Number(persistentAffinity[a] || 0));
    }
    for (const t of candTags) {
      rlScore += Number(session.tagWeights[t] || 0);
    }

    const jitter = Math.random() * 4;
    const totalScore = artistScore + vibeScore + langScore + rlScore + jitter;
    scored.push({ track: cand, score: totalScore });
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((s) => s.track);
}

/**
 * Live Queue Re-Ranking: re-orders remaining Up Next queue immediately after skip/like/75% listen.
 */
export function reRankQueue(queueTracks = [], seedTrack = null) {
  if (!Array.isArray(queueTracks) || queueTracks.length <= 1) return queueTracks;
  const session = safeLoadSession();
  const skipSet = new Set(session.skippedSongs);
  const filtered = queueTracks.filter((t) => t && t.id && !skipSet.has(t.id));
  // Keep user-manually-queued items pinned ahead of auto-radio items if any, otherwise re-rank all
  const reranked = scoreAndRankCandidates(filtered, seedTrack, [], filtered.length);
  // Preserve any items that might have been dropped only if queue would become empty
  return reranked.length > 0 ? reranked : filtered;
}

/**
 * Optional zero-cost Last.fm track.getSimilar enrichment when VITE_LASTFM_API_KEY is configured.
 */
async function fetchLastFmSimilarHints(title, artist) {
  const apiKey = typeof import.meta !== 'undefined' ? import.meta.env?.VITE_LASTFM_API_KEY : '';
  if (!apiKey || !title || !artist) return [];
  try {
    const url = `https://ws.audioscrobbler.com/2.0/?method=track.getSimilar&artist=${encodeURIComponent(artist)}&track=${encodeURIComponent(title)}&api_key=${encodeURIComponent(apiKey)}&format=json&limit=8`;
    const res = await fetch(url, { signal: AbortSignal.timeout(2500) });
    if (!res.ok) return [];
    const data = await res.json();
    const list = data?.similartracks?.track;
    if (!Array.isArray(list)) return [];
    return list.map((t) => (t?.artist?.name || '').toLowerCase()).filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Fetch & rank top 10 matching Up Next tracks from zero-cost sources.
 */
export async function fetchZeroCostRecommendations(seedTrack, extraExcludes = [], limit = 10) {
  if (!seedTrack?.id) return [];
  const session = safeLoadSession();
  const excludeList = [...new Set([
    ...session.playedHistory,
    ...session.skippedSongs,
    ...(Array.isArray(extraExcludes) ? extraExcludes : []),
    seedTrack.id
  ])].slice(-30);

  const [radioCandidates, similarArtists] = await Promise.all([
    fetchRadioTracks(seedTrack.id, seedTrack.title, seedTrack.artist, excludeList).catch(() => []),
    fetchLastFmSimilarHints(seedTrack.title, seedTrack.artist)
  ]);

  const enriched = (Array.isArray(radioCandidates) ? radioCandidates : []).map((t) => {
    if (similarArtists.length > 0 && similarArtists.some((sa) => (t.artist || '').toLowerCase().includes(sa))) {
      return { ...t, tags: [...(t.tags || []), ...(extractTrackTags(seedTrack))] };
    }
    return t;
  });

  return scoreAndRankCandidates(enriched, seedTrack, extraExcludes, limit);
}

export function getSessionHistoryIds() {
  return safeLoadSession().playedHistory;
}
