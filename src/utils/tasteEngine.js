// Masakali Persistent Behavioral Taste Engine (localStorage-backed, zero backend cost)
// Tracks >70% listens, likes, replays/search-plays, <15s early skips (7-day cooldown), and 15-40s mid skips.

import { extractArtists, recordArtistAffinity } from './nextSongAlgo.js';

const TASTE_PROFILE_KEY = 'masakali_taste_profile_v2';
const SKIP_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const MAX_POSITIVE_HISTORY = 25;
const MAX_RECENT_PLAYED = 40;

const MOOD_PATTERNS = {
  romantic: /\b(romantic|love|ishq|pyar|mohabbat|dil|jaan|valentine|melody|raataan|kesariya|tum hi ho)\b/i,
  lofi: /\b(lo-?fi|slowed|reverb|chill|ambient|night drive|study|sleep)\b/i,
  party: /\b(party|club|bass|dj|remix|dance|edm|trap|bhangra|workout|hype|phonk)\b/i,
  sad: /\b(sad|dard|tanhai|heartbreak|broken|judai|bewafa|cry|alone|emotional)\b/i,
  acoustic: /\b(acoustic|unplugged|mtv|coke studio|guitar|piano|live|sufi)\b/i,
  hiphop: /\b(hip hop|hip-hop|rap|rapper|badshah|honey singh|raftaar|divine|krsna|emiway|mc stan|drake|eminem)\b/i,
  bhakti: /\b(bhajan|aarti|chalisa|mantra|stotra|bhakti|hanuman|shiva|krishna|ram|kirtan|devotional)\b/i
};

const LANGUAGE_PATTERNS = {
  punjabi: /\b(punjabi|karan aujla|aujla|diljit dosanjh|sidhu moose|moosewala|ap dhillon|shubh|guru randhawa|hardy sandhu|b praak|jaani|parmish|talwiinder|ammy virk|jass manak)\b/i,
  bhojpuri: /\b(bhojpuri|pawan singh|khesari lal|nirahua|ritesh pandey|shilpi raj|pramod premi)\b/i,
  english: /\b(taylor swift|the weeknd|weeknd|drake|ed sheeran|justin bieber|dua lipa|billie eilish|ariana grande|coldplay|imagine dragons|eminem|bruno mars|post malone|charlie puth|english)\b/i,
  devotional: /\b(bhajan|aarti|chalisa|mantra|stotra|bhakti|hanuman|shiva|krishna|ram|kirtan|devotional)\b/i
};

const ERA_PATTERNS = {
  '90s': /\b(90s|80s|retro|old hindi|evergreen|kumar sanu|udit narayan|alka yagnik|kishore kumar|lata mangeshkar|mohammed rafi|jagjit singh)\b/i,
  '2000s': /\b(2000s|emraan hashmi|kk|atif aslam|himesh|pritam|shaan|mohit chauhan)\b/i,
  latest: /\b(2024|2025|2026|latest|new|trending|viral)\b/i
};

function defaultProfile() {
  return {
    artistScores: {},
    moodScores: {},
    languageScores: {},
    eraScores: {},
    songScores: {},
    skippedSongs: {}, // { [songId]: expiresAtMs }
    lastPositiveTrack: null, // { id, title, artist, cover, album, genre, tags }
    positiveHistory: [], // recent completed/liked tracks
    recentPlayedIds: [],
    updatedAt: Date.now()
  };
}

function clampScore(val, min = -60, max = 150) {
  return Math.max(min, Math.min(max, Number(val) || 0));
}

export function extractMoods(track) {
  if (!track) return [];
  const text = `${track.title || ''} ${track.artist || ''} ${track.genre || ''} ${(track.tags || []).join(' ')}`.toLowerCase();
  const moods = [];
  for (const [mood, regex] of Object.entries(MOOD_PATTERNS)) {
    if (regex.test(text)) moods.push(mood);
  }
  if (moods.length === 0 && track.genre && !/^(song|music|youtube)$/i.test(String(track.genre).trim())) {
    moods.push(String(track.genre).trim().toLowerCase());
  }
  return moods;
}

export function detectLanguage(track) {
  if (!track) return 'hindi';
  const text = `${track.title || ''} ${track.artist || ''} ${track.genre || ''} ${(track.tags || []).join(' ')}`.toLowerCase();
  for (const [lang, regex] of Object.entries(LANGUAGE_PATTERNS)) {
    if (regex.test(text)) return lang;
  }
  return 'hindi';
}

export function detectEra(track) {
  if (!track) return 'modern';
  const text = `${track.title || ''} ${track.artist || ''} ${track.album || ''} ${(track.tags || []).join(' ')}`.toLowerCase();
  for (const [era, regex] of Object.entries(ERA_PATTERNS)) {
    if (regex.test(text)) return era;
  }
  return 'modern';
}

export function loadTasteProfile() {
  try {
    const raw = localStorage.getItem(TASTE_PROFILE_KEY);
    if (!raw) return defaultProfile();
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return defaultProfile();

    const now = Date.now();
    const cleanSkipped = {};
    if (parsed.skippedSongs && typeof parsed.skippedSongs === 'object') {
      for (const [id, exp] of Object.entries(parsed.skippedSongs)) {
        if (Number(exp) > now) cleanSkipped[id] = Number(exp);
      }
    }

    return {
      artistScores: parsed.artistScores && typeof parsed.artistScores === 'object' ? parsed.artistScores : {},
      moodScores: parsed.moodScores && typeof parsed.moodScores === 'object' ? parsed.moodScores : {},
      languageScores: parsed.languageScores && typeof parsed.languageScores === 'object' ? parsed.languageScores : {},
      eraScores: parsed.eraScores && typeof parsed.eraScores === 'object' ? parsed.eraScores : {},
      songScores: parsed.songScores && typeof parsed.songScores === 'object' ? parsed.songScores : {},
      skippedSongs: cleanSkipped,
      lastPositiveTrack: parsed.lastPositiveTrack?.id ? parsed.lastPositiveTrack : null,
      positiveHistory: Array.isArray(parsed.positiveHistory) ? parsed.positiveHistory.slice(-MAX_POSITIVE_HISTORY) : [],
      recentPlayedIds: Array.isArray(parsed.recentPlayedIds) ? parsed.recentPlayedIds.slice(-MAX_RECENT_PLAYED) : [],
      updatedAt: Number(parsed.updatedAt) || now
    };
  } catch {
    return defaultProfile();
  }
}

function saveTasteProfile(profile) {
  try {
    profile.updatedAt = Date.now();
    localStorage.setItem(TASTE_PROFILE_KEY, JSON.stringify(profile));
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('masakali:taste-updated'));
    }
  } catch (_) {}
}

function applySignal(profile, track, delta, options = {}) {
  if (!track?.id || !delta) return profile;
  const artists = extractArtists(track.artist);
  const primaryArtist = artists[0] || '';
  const moods = extractMoods(track);
  const lang = detectLanguage(track);
  const era = detectEra(track);

  profile.songScores[track.id] = clampScore((profile.songScores[track.id] || 0) + delta);

  if (options.primaryArtistOnly && primaryArtist) {
    profile.artistScores[primaryArtist] = clampScore((profile.artistScores[primaryArtist] || 0) + delta);
  } else {
    for (const a of artists) {
      profile.artistScores[a] = clampScore((profile.artistScores[a] || 0) + delta);
    }
  }

  for (const m of moods) {
    profile.moodScores[m] = clampScore((profile.moodScores[m] || 0) + delta);
  }
  profile.languageScores[lang] = clampScore((profile.languageScores[lang] || 0) + delta);
  profile.eraScores[era] = clampScore((profile.eraScores[era] || 0) + Math.round(delta * 0.5));

  if (options.markPositive) {
    const compact = {
      id: track.id,
      title: track.title || 'Unknown',
      artist: track.artist || 'Various Artists',
      cover: track.cover || track.thumbnail || '',
      album: track.album || '',
      genre: track.genre || '',
      tags: Array.isArray(track.tags) ? track.tags.slice(0, 5) : []
    };
    profile.lastPositiveTrack = compact;
    profile.positiveHistory = [
      ...profile.positiveHistory.filter((t) => t.id !== compact.id),
      compact
    ].slice(-MAX_POSITIVE_HISTORY);
  }

  return profile;
}

/** Record track start into recentPlayedIds */
export function recordTrackStarted(track) {
  if (!track?.id) return;
  const profile = loadTasteProfile();
  profile.recentPlayedIds = [
    ...profile.recentPlayedIds.filter((id) => id !== track.id),
    track.id
  ].slice(-MAX_RECENT_PLAYED);
  saveTasteProfile(profile);
}

/** Completed / High Listen (>70% played): +5 points to artist, mood/tags, language, song */
export function recordHighListen(track) {
  if (!track?.id) return;
  const profile = loadTasteProfile();
  applySignal(profile, track, 5, { markPositive: true });
  saveTasteProfile(profile);
  recordArtistAffinity(track, 5);
}

/** Liked / Favorited: +8 points (or -4 if unliked) */
export function recordLikeSignal(track, isLiked = true) {
  if (!track?.id) return;
  const profile = loadTasteProfile();
  applySignal(profile, track, isLiked ? 8 : -4, { markPositive: isLiked });
  saveTasteProfile(profile);
  recordArtistAffinity(track, isLiked ? 8 : -4);
}

/** Replayed or Searched & Played: +6 points */
export function recordReplayOrSearchPlay(track) {
  if (!track?.id) return;
  const profile = loadTasteProfile();
  applySignal(profile, track, 6, { markPositive: true });
  saveTasteProfile(profile);
  recordArtistAffinity(track, 6);
}

/**
 * Skip signal:
 * - Early Skip (<15s): -6 points to songId, primary artist, mood/sub-genre + 7-day cooldown on songId
 * - Mid Skip (15s-40s): -2 points mild penalty
 * Returns { earlySkip: boolean, midSkip: boolean, primaryArtist: string, moods: string[] }
 */
export function recordSkipSignal(track, elapsedSeconds) {
  const result = { earlySkip: false, midSkip: false, primaryArtist: '', moods: [] };
  if (!track?.id || typeof elapsedSeconds !== 'number') return result;

  const primaryArtist = extractArtists(track.artist)[0] || '';
  const moods = extractMoods(track);
  result.primaryArtist = primaryArtist;
  result.moods = moods;

  if (elapsedSeconds > 0.5 && elapsedSeconds < 15) {
    const profile = loadTasteProfile();
    applySignal(profile, track, -6, { primaryArtistOnly: true });
    profile.skippedSongs[track.id] = Date.now() + SKIP_COOLDOWN_MS;
    saveTasteProfile(profile);
    recordArtistAffinity(track, -6);
    result.earlySkip = true;
    return result;
  }

  if (elapsedSeconds >= 15 && elapsedSeconds <= 40) {
    const profile = loadTasteProfile();
    applySignal(profile, track, -2, { primaryArtistOnly: true });
    saveTasteProfile(profile);
    recordArtistAffinity(track, -2);
    result.midSkip = true;
    return result;
  }

  return result;
}

export function isTrackInSkipCooldown(songId) {
  if (!songId) return false;
  const profile = loadTasteProfile();
  return Number(profile.skippedSongs[songId] || 0) > Date.now();
}

export function getSkippedCooldownIds() {
  const profile = loadTasteProfile();
  return Object.keys(profile.skippedSongs);
}

export function scoreTrackByTaste(track, profileInput = null) {
  if (!track?.id) return -999;
  const profile = profileInput || loadTasteProfile();
  if (Number(profile.skippedSongs[track.id] || 0) > Date.now()) return -999;

  let score = Number(profile.songScores[track.id] || 0);
  const artists = extractArtists(track.artist);
  for (const a of artists) {
    score += Number(profile.artistScores[a] || 0);
  }
  const moods = extractMoods(track);
  for (const m of moods) {
    score += Number(profile.moodScores[m] || 0) * 0.8;
  }
  const lang = detectLanguage(track);
  score += Number(profile.languageScores[lang] || 0) * 0.6;
  return score;
}

export function getTopTasteProfile() {
  const profile = loadTasteProfile();
  const topArtists = Object.entries(profile.artistScores)
    .filter(([, v]) => v > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([k]) => k.replace(/\b\w/g, (c) => c.toUpperCase()));

  const topMoods = Object.entries(profile.moodScores)
    .filter(([, v]) => v > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([k]) => k);

  const topLanguages = Object.entries(profile.languageScores)
    .filter(([, v]) => v > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([k]) => k);

  const hasProfile =
    topArtists.length > 0 ||
    topMoods.length > 0 ||
    Boolean(profile.lastPositiveTrack) ||
    profile.positiveHistory.length > 0;

  return {
    hasProfile,
    topArtists,
    topMoods,
    topLanguages,
    lastPositiveTrack: profile.lastPositiveTrack,
    positiveHistory: profile.positiveHistory,
    recentPlayedIds: profile.recentPlayedIds,
    skippedIds: Object.keys(profile.skippedSongs)
  };
}
