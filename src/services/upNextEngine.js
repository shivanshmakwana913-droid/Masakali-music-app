// Masakali Part B: Two-Stage Hybrid "Up Next" Recommendation & Queue Engine
// Stage 1: Multi-Bucket Candidate Generation (40% Track Radio, 30% Taste Affinity, 20% Vibe/Era Bridge, 10% Fresh Discovery)
// Stage 2: Re-Ranking & Continuity Guardrails (Version Hygiene, Max 2 per 5-track Artist Window, 80/20 Mix, Real-Time Skip Pivot)

import { fetchRadioTracks, fetchTrendingMusic, searchMusic } from './musicApi.js';
import {
  extractMusicFeatures,
  normalizeSongCoreTitle,
  scoreAndRankCandidates
} from '../utils/recommendationEngine.js';
import { extractArtists } from '../utils/nextSongAlgo.js';
import {
  applySessionBlendOrder,
  fetchCoPlayTransitions,
  getAdaptiveDiscoveryRatio
} from '../utils/flowEngine.js';

const USER_TASTE_STORE_KEY = 'masakali_user_taste_store_v1';
const MAX_RECENT_HISTORY = 40;
const VERSION_HYGIENE_KEYWORDS = ['slowed', 'reverb', '8d', 'karaoke', 'instrumental', 'ringtone', 'nightcore', 'sped up', 'mashup'];

function defaultTasteStore() {
  return {
    likedTracks: [],        // [{ id, title, artist, album, genre, tags, duration }]
    completedTracks: [],    // >= 65% played
    skippedTracks: [],      // < 30s skipped (permanently blocked IDs)
    recentHistory: [],      // last 35 played track IDs
    artistPenalties: {},    // { [primaryArtist]: { remainingTracks: 10, factor: 0.5 } }
    consecutiveSkips: 0
  };
}

export function loadUserTasteStore() {
  try {
    const raw = localStorage.getItem(USER_TASTE_STORE_KEY);
    if (!raw) return defaultTasteStore();
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return defaultTasteStore();
    return {
      likedTracks: Array.isArray(parsed.likedTracks) ? parsed.likedTracks.slice(-60) : [],
      completedTracks: Array.isArray(parsed.completedTracks) ? parsed.completedTracks.slice(-60) : [],
      skippedTracks: Array.isArray(parsed.skippedTracks) ? parsed.skippedTracks.slice(-200) : [],
      recentHistory: Array.isArray(parsed.recentHistory) ? parsed.recentHistory.slice(-MAX_RECENT_HISTORY) : [],
      artistPenalties: parsed.artistPenalties && typeof parsed.artistPenalties === 'object' ? parsed.artistPenalties : {},
      consecutiveSkips: Number(parsed.consecutiveSkips) || 0
    };
  } catch {
    return defaultTasteStore();
  }
}

function saveUserTasteStore(store) {
  try {
    localStorage.setItem(USER_TASTE_STORE_KEY, JSON.stringify({
      likedTracks: (store.likedTracks || []).slice(-60),
      completedTracks: (store.completedTracks || []).slice(-60),
      skippedTracks: (store.skippedTracks || []).slice(-200),
      recentHistory: (store.recentHistory || []).slice(-MAX_RECENT_HISTORY),
      artistPenalties: store.artistPenalties || {},
      consecutiveSkips: Number(store.consecutiveSkips) || 0
    }));
  } catch {}
}

function compactTrack(track) {
  return {
    id: track.id,
    title: track.title || '',
    artist: track.artist || '',
    album: track.album || '',
    genre: track.genre || '',
    duration: Number(track.duration || 210),
    tags: Array.isArray(track.tags) ? track.tags.slice(0, 6) : []
  };
}

export function recordTastePlayStart(track) {
  if (!track?.id) return;
  const store = loadUserTasteStore();
  store.recentHistory = [
    ...store.recentHistory.filter((id) => id !== track.id),
    track.id
  ].slice(-MAX_RECENT_HISTORY);

  // Decrement active artist skip penalties on each new track played
  for (const [artist, pen] of Object.entries(store.artistPenalties)) {
    if (!pen || pen.remainingTracks <= 1) {
      delete store.artistPenalties[artist];
    } else {
      store.artistPenalties[artist] = { ...pen, remainingTracks: pen.remainingTracks - 1 };
    }
  }
  saveUserTasteStore(store);
}

export function recordTasteLike(track, isLiked = true) {
  if (!track?.id) return;
  const store = loadUserTasteStore();
  if (isLiked) {
    store.likedTracks = [
      ...store.likedTracks.filter((t) => t.id !== track.id),
      compactTrack(track)
    ].slice(-60);
  } else {
    store.likedTracks = store.likedTracks.filter((t) => t.id !== track.id);
  }
  saveUserTasteStore(store);
}

export function recordTasteCompleted(track, playedRatio = 1) {
  if (!track?.id || playedRatio < 0.65) return;
  const store = loadUserTasteStore();
  store.completedTracks = [
    ...store.completedTracks.filter((t) => t.id !== track.id),
    compactTrack(track)
  ].slice(-60);
  store.consecutiveSkips = 0; // Reset skip streak on genuine listen
  saveUserTasteStore(store);
}

export function recordTasteSkip(track, elapsedSeconds) {
  if (!track?.id || typeof elapsedSeconds !== 'number') {
    return { shouldPivot: false, blockedId: null };
  }
  const store = loadUserTasteStore();
  if (elapsedSeconds < 30) {
    if (!store.skippedTracks.includes(track.id)) {
      store.skippedTracks.push(track.id);
    }
    const primaryArtist = extractArtists(track.artist)[0] || '';
    if (primaryArtist) {
      const isQuickSkip = elapsedSeconds < 15;
      store.artistPenalties[primaryArtist] = {
        remainingTracks: 10,
        factor: isQuickSkip ? 0.4 : 0.5,
        penaltyScore: isQuickSkip ? -5 : -2
      };
    }
    store.consecutiveSkips = (store.consecutiveSkips || 0) + 1;
    const shouldPivot = store.consecutiveSkips >= 2;
    if (shouldPivot) {
      store.consecutiveSkips = 0;
    }
    saveUserTasteStore(store);
    return { shouldPivot, blockedId: track.id, droppedArtist: primaryArtist };
  }

  store.consecutiveSkips = 0;
  saveUserTasteStore(store);
  return { shouldPivot: false, blockedId: null };
}

/**
 * Version Hygiene: filter out slowed, reverb, 8D, karaoke, instrumental, ringtone, and mashup tracks
 * unless the seed track itself contains that keyword.
 */
export function passesVersionHygiene(track, seedTrack = null) {
  if (!track?.id) return false;
  const text = `${track.title || ''} ${track.album || ''}`.toLowerCase();
  const seedText = `${seedTrack?.title || ''} ${seedTrack?.album || ''}`.toLowerCase();
  for (const kw of VERSION_HYGIENE_KEYWORDS) {
    const rx = new RegExp(`\\b${kw.replace(/\s+/g, '\\s*')}\\b`, 'i');
    if (rx.test(text) && !rx.test(seedText)) {
      return false;
    }
  }
  return true;
}

/**
 * Artist Diversity Guardrail:
 * Prevent consecutive tracks by the same primary artist (prevArtist !== nextArtist)
 * and cap any single artist to max 2 tracks per 10-song batch.
 */
export function enforceArtistWindowDiversity(tracks = [], maxPerWindow = 2, windowSize = 10) {
  const result = [];
  const deferred = [];

  for (const t of tracks) {
    const primary = extractArtists(t.artist)[0] || '';
    if (primary) {
      const prevPrimary = result.length > 0 ? (extractArtists(result[result.length - 1].artist)[0] || '') : '';
      if (prevPrimary && prevPrimary === primary) {
        deferred.push(t);
        continue;
      }
      const recentWindow = result.slice(-(windowSize - 1));
      const count = recentWindow.filter((r) => (extractArtists(r.artist)[0] || '') === primary).length;
      if (count >= maxPerWindow) {
        deferred.push(t);
        continue;
      }
    }
    result.push(t);
  }

  for (const dt of deferred) {
    result.push(dt);
  }
  return result;
}

/**
 * Adaptive Mix Ordering (Bandit-adjusted familiar vs discovery ratio):
 * Defaults to 80/20 (discovery at positions #4 and #8), expanding to 70/30 or 60/40
 * when listener skips consecutively, or prioritizing discovery in 'gems' mode.
 */
export function compose8020Mix(familiarTracks = [], discoveryTracks = [], limit = 10, discoveryRatio = 0.2) {
  const fam = [...familiarTracks];
  const disc = [...discoveryTracks];
  const mixed = [];
  const interval = discoveryRatio >= 0.38 ? 3 : discoveryRatio >= 0.28 ? 4 : 5;

  for (let i = 0; i < limit; i++) {
    const wantsDiscovery = i > 0 && ((i + 1) % interval === 0);
    if (wantsDiscovery && disc.length > 0) {
      mixed.push({ ...disc.shift(), isDiscoveryPick: true });
    } else if (fam.length > 0) {
      mixed.push({ ...fam.shift(), isDiscoveryPick: false });
    } else if (disc.length > 0) {
      mixed.push({ ...disc.shift(), isDiscoveryPick: true });
    }
  }
  return mixed;
}

/**
 * Stage 1: Multi-Bucket Candidate Generation (Track Radio + Co-Play Graph + Taste + Vibe/Mode + Discovery)
 */
async function generateMultiBucketCandidates(seedTrack, store, extraExcludes = [], vibeMode = 'same') {
  const features = extractMusicFeatures(seedTrack);
  const seedLangLabel = features.scene === 'retro_90s'
    ? '90s hindi'
    : (features.scene && features.scene !== 'unknown' ? features.scene : 'hindi');

  // Only pick a taste-affinity track that matches the currently playing song's language scene
  const sameSceneTaste = [...store.likedTracks, ...store.completedTracks]
    .reverse()
    .find((t) => {
      const f = extractMusicFeatures(t);
      return f.scene === features.scene || (features.scene === 'hindi' && f.scene === 'retro_90s');
    });
  const tasteArtist = sameSceneTaste ? extractArtists(sameSceneTaste.artist)[0] : '';

  const modeKeyword = vibeMode === 'chill'
    ? 'chill acoustic soft'
    : vibeMode === 'upbeat'
    ? 'party upbeat dance'
    : vibeMode === 'gems'
    ? 'indie unplugged sufi'
    : (features.tags[0] || '');

  const vibeQuery = `${seedLangLabel} ${modeKeyword} ${features.era !== 'modern' && features.scene !== 'retro_90s' ? features.era : ''} songs`.replace(/\s+/g, ' ').trim();
  const tasteQuery = tasteArtist ? `${tasteArtist} ${seedLangLabel} songs`.trim() : '';

  const [radioRes, coPlayRes, tasteRes, vibeRes, trendingRes] = await Promise.all([
    // Bucket 1: Track Radio
    seedTrack?.id
      ? fetchRadioTracks(seedTrack.id, seedTrack.title, seedTrack.artist, extraExcludes).catch(() => [])
      : Promise.resolve([]),
    // Bucket 2: Anonymous MongoDB Collaborative Co-Play Graph
    seedTrack?.id
      ? fetchCoPlayTransitions(seedTrack.id, 8).catch(() => [])
      : Promise.resolve([]),
    // Bucket 3: User Taste Affinity
    tasteQuery
      ? searchMusic(tasteQuery, false, 1, 12).then((r) => r?.tracks || []).catch(() => [])
      : Promise.resolve([]),
    // Bucket 4: Vibe / Mode & Era Bridge
    vibeQuery
      ? searchMusic(vibeQuery, false, 1, 12).then((r) => r?.tracks || []).catch(() => [])
      : Promise.resolve([]),
    // Bucket 5: Fresh Discovery
    fetchTrendingMusic(false).catch(() => [])
  ]);

  return {
    radioBucket: (Array.isArray(radioRes) ? radioRes : []).slice(0, 14),
    coPlayBucket: (Array.isArray(coPlayRes) ? coPlayRes : []).slice(0, 8),
    tasteBucket: (Array.isArray(tasteRes) ? tasteRes : []).slice(0, 10),
    vibeBucket: (Array.isArray(vibeRes) ? vibeRes : []).slice(0, 10),
    discoveryBucket: (Array.isArray(trendingRes) ? trendingRes : []).slice(0, 8)
  };
}

/**
 * Stage 2: Re-Rank & Apply Continuity Guardrails + Energy/Mood Flow Curve
 */
export function rankAndGuardUpNext(buckets, seedTrack, storeInput = null, extraExcludes = [], limit = 10, vibeMode = 'same') {
  const store = storeInput || loadUserTasteStore();
  const excludeIds = new Set([
    ...store.recentHistory,
    ...store.skippedTracks,
    ...(Array.isArray(extraExcludes) ? extraExcludes : []),
    ...(seedTrack?.id ? [seedTrack.id] : [])
  ]);

  const seenCores = new Set(
    seedTrack?.title ? [normalizeSongCoreTitle(seedTrack.title)].filter(Boolean) : []
  );

  const filterClean = (list) => {
    const out = [];
    for (const t of list || []) {
      if (!t?.id || excludeIds.has(t.id)) continue;
      if (!passesVersionHygiene(t, seedTrack)) continue;
      const core = normalizeSongCoreTitle(t.title || '');
      if (core && seenCores.has(core)) continue;
      out.push(t);
    }
    return out;
  };

  const familiarRaw = filterClean([
    ...(buckets.coPlayBucket || []),
    ...(buckets.radioBucket || []),
    ...(buckets.tasteBucket || []),
    ...(buckets.vibeBucket || [])
  ]);
  const discoveryRaw = filterClean(buckets.discoveryBucket || []);

  // Score familiar & discovery pools using deterministic similarity + co-play boost + negative score penalty (-5) for <15s skipped artists
  const applySkipAndCoPlayScore = (ranked) =>
    ranked
      .map((t, idx) => {
        const primary = extractArtists(t.artist)[0] || '';
        const penalty = primary ? store.artistPenalties[primary] : null;
        const penaltyScore = penalty && penalty.remainingTracks > 0
          ? (typeof penalty.penaltyScore === 'number' ? penalty.penaltyScore : -2)
          : 0;
        const coPlayBoost = t.isCoPlayPick ? 3.5 : 0;
        const baseScore = (ranked.length - idx) / Math.max(1, ranked.length);
        return { t, adjustedScore: baseScore * 10 + coPlayBoost + penaltyScore };
      })
      .sort((a, b) => b.adjustedScore - a.adjustedScore)
      .map((x) => x.t);

  const rankedFamiliar = applySkipAndCoPlayScore(
    scoreAndRankCandidates(familiarRaw, seedTrack, [...excludeIds], Math.max(limit + 6, 16))
  );
  const familiarIds = new Set(rankedFamiliar.map((t) => t.id));
  const rankedDiscovery = applySkipAndCoPlayScore(
    scoreAndRankCandidates(
      discoveryRaw.filter((t) => !familiarIds.has(t.id)),
      seedTrack,
      [...excludeIds, ...familiarIds],
      Math.max(4, Math.ceil(limit * 0.4))
    )
  );

  // Adaptive bandit exploration rate (higher discovery on consecutive skips or 'gems' mode)
  const discoveryRatio = vibeMode === 'gems'
    ? 0.4
    : getAdaptiveDiscoveryRatio(store.consecutiveSkips);

  const mixed = compose8020Mix(rankedFamiliar, rankedDiscovery, Math.max(limit + 4, 14), discoveryRatio);
  // Apply smooth Energy/Valence/Time-of-Day flow chaining (70% session / 30% seed blend)
  const flowed = applySessionBlendOrder(mixed, seedTrack, vibeMode, store.completedTracks.slice(-5));
  const diverse = enforceArtistWindowDiversity(flowed, 2, 10);
  return diverse.slice(0, limit).map((t) => ({ ...t, isAutoRadio: true, isManualQueue: false }));
}

/**
 * Full Two-Stage Hybrid Up Next Generator (supports live Vibe Tuner modes)
 */
export async function generateUpNextTracks(seedTrack, existingQueue = [], limit = 10, vibeMode = 'same') {
  if (!seedTrack?.id || String(seedTrack.id).startsWith('local-')) return [];
  const store = loadUserTasteStore();
  const extraExcludes = [
    ...existingQueue.map((q) => q?.id).filter(Boolean)
  ];
  const buckets = await generateMultiBucketCandidates(seedTrack, store, extraExcludes, vibeMode);
  return rankAndGuardUpNext(buckets, seedTrack, store, extraExcludes, limit, vibeMode);
}

/**
 * Real-Time Skip Pivot: rebuilds Up Next from likedTracks + trending mood tracks,
 * dropping the skipped seed artist.
 */
export async function rebuildUpNextOnSkipPivot(droppedArtist = '', existingQueue = [], limit = 10) {
  const store = loadUserTasteStore();
  const pivotSeed = store.likedTracks[store.likedTracks.length - 1]
    || store.completedTracks[store.completedTracks.length - 1]
    || null;
  const excludeIds = existingQueue.map((q) => q?.id).filter(Boolean);

  const trending = await fetchTrendingMusic(false).catch(() => []);
  const radio = pivotSeed?.id
    ? await fetchRadioTracks(pivotSeed.id, pivotSeed.title, pivotSeed.artist, excludeIds).catch(() => [])
    : [];

  const filterDropped = (list) =>
    (list || []).filter((t) => {
      if (!t?.id) return false;
      if (!droppedArtist) return true;
      const primary = extractArtists(t.artist)[0] || '';
      return primary !== droppedArtist.toLowerCase();
    });

  return rankAndGuardUpNext(
    {
      radioBucket: filterDropped(radio),
      tasteBucket: filterDropped(store.likedTracks),
      vibeBucket: [],
      discoveryBucket: filterDropped(trending)
    },
    pivotSeed || trending[0],
    store,
    excludeIds,
    limit
  );
}
