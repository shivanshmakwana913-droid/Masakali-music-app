// Masakali Infinite "Up Next" Smart Queue Manager (localStorage-backed)
// Handles Auto-Radio (8-10 related songs), <3 continuous refill, deduplication,
// max-2-consecutive-artist diversity, and behavioral signals (played/liked/skipped).

import {
  normalizeSongCoreTitle
} from '../utils/recommendationEngine.js';
import { extractArtists } from '../utils/nextSongAlgo.js';
import {
  recordTrackStarted,
  recordLikeSignal,
  recordSkipSignal,
  recordHighListen,
  loadTasteProfile
} from '../utils/tasteEngine.js';
import {
  generateUpNextTracks,
  rebuildUpNextOnSkipPivot,
  recordTastePlayStart,
  recordTasteLike,
  recordTasteCompleted,
  recordTasteSkip
} from './upNextEngine.js';
import { reportSongTransition } from '../utils/flowEngine.js';

let lastPlayedTrackForGraph = null;

const QUEUE_STORE_KEY = 'masakali_queue_store_v1';
const MAX_RECENT_EXCLUSIONS = 40;
const REFILL_THRESHOLD = 4;

function safeReadStore() {
  try {
    const raw = localStorage.getItem(QUEUE_STORE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        return {
          queue: Array.isArray(parsed.queue) ? parsed.queue.slice(0, 30) : [],
          recentPlayedIds: Array.isArray(parsed.recentPlayedIds) ? parsed.recentPlayedIds.slice(-MAX_RECENT_EXCLUSIONS) : [],
          recentArtists: Array.isArray(parsed.recentArtists) ? parsed.recentArtists.slice(-10) : [],
          likedIds: Array.isArray(parsed.likedIds) ? parsed.likedIds.slice(-100) : [],
          skippedIds: Array.isArray(parsed.skippedIds) ? parsed.skippedIds.slice(-100) : []
        };
      }
    }
  } catch {}
  return {
    queue: [],
    recentPlayedIds: [],
    recentArtists: [],
    likedIds: [],
    skippedIds: []
  };
}

function safeWriteStore(state) {
  try {
    localStorage.setItem(QUEUE_STORE_KEY, JSON.stringify({
      queue: (state.queue || []).slice(0, 30),
      recentPlayedIds: (state.recentPlayedIds || []).slice(-MAX_RECENT_EXCLUSIONS),
      recentArtists: (state.recentArtists || []).slice(-10),
      likedIds: (state.likedIds || []).slice(-100),
      skippedIds: (state.skippedIds || []).slice(-100)
    }));
  } catch {}
}

export function loadPersistedQueue() {
  return safeReadStore().queue;
}

export function savePersistedQueue(queue = []) {
  const store = safeReadStore();
  store.queue = Array.isArray(queue) ? queue.slice(0, 30) : [];
  safeWriteStore(store);
}

export function recordQueuePlayedSignal(track) {
  if (!track?.id) return;
  if (lastPlayedTrackForGraph?.id && lastPlayedTrackForGraph.id !== track.id) {
    reportSongTransition(lastPlayedTrackForGraph, track, 'played');
  }
  lastPlayedTrackForGraph = track;
  const store = safeReadStore();
  store.recentPlayedIds = [
    ...store.recentPlayedIds.filter((id) => id !== track.id),
    track.id
  ].slice(-MAX_RECENT_EXCLUSIONS);

  const primary = extractArtists(track.artist)[0] || '';
  if (primary) {
    store.recentArtists = [...store.recentArtists, primary].slice(-10);
  }
  safeWriteStore(store);
  recordTrackStarted(track);
  recordTastePlayStart(track);
}

export function recordQueueCompletedSignal(track, playedRatio = 1) {
  if (!track?.id) return;
  if (lastPlayedTrackForGraph?.id && lastPlayedTrackForGraph.id !== track.id) {
    reportSongTransition(lastPlayedTrackForGraph, track, 'completed');
  }
  recordHighListen(track);
  recordTasteCompleted(track, playedRatio);
}

export function recordQueueLikedSignal(track, isLiked = true) {
  if (!track?.id) return;
  const store = safeReadStore();
  if (isLiked) {
    if (!store.likedIds.includes(track.id)) store.likedIds.push(track.id);
  } else {
    store.likedIds = store.likedIds.filter((id) => id !== track.id);
  }
  safeWriteStore(store);
  recordLikeSignal(track, isLiked);
  recordTasteLike(track, isLiked);
}

export function recordQueueSkippedSignal(track, elapsedSeconds) {
  if (!track?.id) return { earlySkip: false, shouldPivot: false };
  if (elapsedSeconds < 25 && lastPlayedTrackForGraph?.id && lastPlayedTrackForGraph.id !== track.id) {
    reportSongTransition(lastPlayedTrackForGraph, track, 'skipped');
  }
  const store = safeReadStore();
  if (elapsedSeconds < 30 && !store.skippedIds.includes(track.id)) {
    store.skippedIds.push(track.id);
  }
  safeWriteStore(store);
  const tasteRes = recordSkipSignal(track, elapsedSeconds);
  const pivotRes = recordTasteSkip(track, elapsedSeconds);
  return { ...tasteRes, ...pivotRes };
}

export function shouldRefillQueue(queue = []) {
  return Array.isArray(queue) && queue.length < REFILL_THRESHOLD;
}

/**
 * Enforce max 2 consecutive tracks by the exact same primary singer.
 */
export function enforceMaxConsecutiveArtist(candidates = [], initialRecentArtists = [], maxConsecutive = 2) {
  const result = [];
  const deferred = [];
  const window = [...initialRecentArtists.slice(-maxConsecutive)];

  for (const track of candidates) {
    if (!track?.id) continue;
    const primary = extractArtists(track.artist)[0] || '';
    const streak = primary
      ? window.slice(-maxConsecutive).filter((a) => a === primary).length
      : 0;
    if (primary && streak >= maxConsecutive) {
      deferred.push(track);
      continue;
    }
    result.push(track);
    if (primary) window.push(primary);
  }

  for (const dt of deferred) {
    result.push(dt);
  }
  return result;
}

/**
 * Deduplicate candidates against currentTrack, existingQueue, last 20 recently played IDs, and skipped IDs.
 */
export function filterAndDeduplicateQueue(candidates = [], currentTrack = null, existingQueue = []) {
  const store = safeReadStore();
  const taste = loadTasteProfile();

  const excludedIds = new Set([
    ...(currentTrack?.id ? [currentTrack.id] : []),
    ...existingQueue.map((q) => q?.id).filter(Boolean),
    ...store.recentPlayedIds.slice(-MAX_RECENT_EXCLUSIONS),
    ...store.skippedIds,
    ...Object.keys(taste.skippedSongs || {})
  ]);

  const excludedCores = new Set([
    ...(currentTrack?.title ? [normalizeSongCoreTitle(currentTrack.title)] : []),
    ...existingQueue.map((q) => normalizeSongCoreTitle(q?.title || '')).filter(Boolean)
  ]);

  const clean = [];
  for (const cand of candidates) {
    if (!cand?.id || excludedIds.has(cand.id)) continue;
    const core = normalizeSongCoreTitle(cand.title || '');
    if (core && excludedCores.has(core)) continue;
    excludedIds.add(cand.id);
    if (core) excludedCores.add(core);
    clean.push(cand);
  }

  return enforceMaxConsecutiveArtist(clean, store.recentArtists, 1);
}

/**
 * Fetch 8-10 related songs for Auto-Radio / Continuous Refill using Two-Stage Hybrid Engine + Flow Mode.
 */
export async function fetchAutoRadioTracks(seedTrack, existingQueue = [], limit = 10, vibeMode = 'same') {
  if (!seedTrack?.id || String(seedTrack.id).startsWith('local-')) return [];
  const raw = await generateUpNextTracks(seedTrack, existingQueue, Math.max(10, limit), vibeMode);
  const filtered = filterAndDeduplicateQueue(raw, seedTrack, existingQueue);
  return filtered.slice(0, limit).map((t) => ({ ...t, isAutoRadio: true, isManualQueue: false }));
}

export async function rebuildQueueOnSkipPivot(droppedArtist = '', manualQueue = [], limit = 10) {
  const raw = await rebuildUpNextOnSkipPivot(droppedArtist, manualQueue, limit);
  const filtered = filterAndDeduplicateQueue(raw, null, manualQueue);
  return filtered.slice(0, limit).map((t) => ({ ...t, isAutoRadio: true, isManualQueue: false }));
}
