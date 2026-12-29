// Masakali Next-Gen Music Flow Intelligence Engine
// Implements:
// 1. Track Energy / Valence / Tempo Vector estimation (zero paid APIs)
// 2. Smooth Energy & Mood Transition Scoring (prevents jarring jumps)
// 3. Time-of-Day Context Bias (morning / afternoon / evening / late night)
// 4. Adaptive Bandit Exploration vs Exploitation (reacts to skip streak)
// 5. Recency-Weighted Session Blend (70% current session / 30% long-term taste)
// 6. Optional MongoDB Collaborative Co-Play Graph bridge (fire-and-forget)

const HIGH_ENERGY_RX = /\b(party|club|dance|edm|trap|bhangra|workout|hype|phonk|dj|remix|bass|fast|peppy|item|rock|metal|banger|lit)\b/i;
const MID_ENERGY_RX = /\b(pop|indie|groove|feel\s*good|bollywood|punjabi|hip\s*hop|hip-hop|rap|upbeat|catchy|vibe)\b/i;
const LOW_ENERGY_RX = /\b(sad|dard|tanhai|heartbreak|broken|judai|bewafa|alone|emotional|lofi|lo-fi|slowed|reverb|ambient|calm|sleep|study|acoustic|unplugged|ghazal|sufi|bhajan|aarti|mantra|chalisa|ballad|soft|peaceful)\b/i;

const HAPPY_VALENCE_RX = /\b(happy|party|dance|celebrate|wedding|shaadi|bhangra|love|ishq|pyar|romantic|smile|joy|khushi|sunny|good\s*vibes|feel\s*good|fun|masti)\b/i;
const SAD_VALENCE_RX = /\b(sad|dard|tanhai|heartbreak|broken|judai|bewafa|cry|alone|emotional|miss\s*you|alvida|tadap|aansu|gham|pain|lonely)\b/i;

const CHILL_MOOD_RX = /\b(chill|calm|soft|acoustic|unplugged|lofi|lo-fi|ambient|sleep|study|peaceful|soft|ghazal|sufi|ballad|slow|night)\b/i;
const UPBEAT_MOOD_RX = /\b(party|club|dance|edm|trap|bhangra|workout|hype|phonk|dj|remix|bass|rap|hip\s*hop|hip-hop|rock|upbeat|fast|peppy)\b/i;

function clamp01(n) {
  return Math.max(0, Math.min(1, Number(n) || 0));
}

/**
 * Estimate a lightweight acoustic/mood flow vector for any track metadata object.
 */
export function estimateTrackFlowVector(track) {
  if (!track) return { energy: 0.5, valence: 0.5, tempo: 'mid', isChill: false, isUpbeat: false };
  const text = `${track.title || ''} ${track.artist || ''} ${track.album || ''} ${track.genre || ''} ${(track.tags || []).join(' ')}`.toLowerCase();
  const dur = Number(track.duration) || 210;

  let energy = 0.52;
  if (HIGH_ENERGY_RX.test(text)) energy += 0.34;
  else if (LOW_ENERGY_RX.test(text)) energy -= 0.28;
  else if (MID_ENERGY_RX.test(text)) energy += 0.1;

  // Slightly longer tracks (e.g. >5m) tend to be ballads/ghazals/acoustic; compact (<3m) tend to be punchier
  if (dur >= 310) energy -= 0.08;
  else if (dur > 0 && dur <= 170) energy += 0.06;
  energy = clamp01(energy);

  let valence = 0.54;
  if (HAPPY_VALENCE_RX.test(text)) valence += 0.24;
  if (SAD_VALENCE_RX.test(text)) valence -= 0.34;
  valence = clamp01(valence);

  const tempo = energy >= 0.7 ? 'fast' : energy <= 0.38 ? 'slow' : 'mid';
  return {
    energy,
    valence,
    tempo,
    isChill: CHILL_MOOD_RX.test(text) || energy <= 0.42,
    isUpbeat: UPBEAT_MOOD_RX.test(text) || energy >= 0.68
  };
}

/**
 * Time-of-day context profile (soft boost, never overrides user's current song mood).
 */
export function getTimeOfDayProfile(date = new Date()) {
  const hour = date.getHours();
  if (hour >= 5 && hour < 11) {
    return { period: 'morning', targetEnergy: 0.38, preferredKeywords: /\b(acoustic|calm|bhajan|aarti|mantra|morning|soft|peaceful|sufi|indie)\b/i };
  }
  if (hour >= 11 && hour < 17) {
    return { period: 'afternoon', targetEnergy: 0.56, preferredKeywords: /\b(indie|pop|chill|focus|groove|romantic|bollywood|english)\b/i };
  }
  if (hour >= 17 && hour < 22) {
    return { period: 'evening', targetEnergy: 0.66, preferredKeywords: /\b(bollywood|punjabi|pop|party|dance|hip\s*hop|trending|hits)\b/i };
  }
  return { period: 'late_night', targetEnergy: 0.32, preferredKeywords: /\b(lofi|lo-fi|slowed|sad|romantic|ghazal|night|chill|acoustic|unplugged|soft)\b/i };
}

/**
 * Adaptive Multi-Armed Bandit exploration ratio.
 * Low skip streak -> exploit trusted vibe (20% discovery).
 * High skip streak -> explore wider (40% discovery).
 */
export function getAdaptiveDiscoveryRatio(consecutiveSkips = 0) {
  const s = Number(consecutiveSkips) || 0;
  if (s >= 2) return 0.4;
  if (s === 1) return 0.3;
  return 0.2;
}

/**
 * Score how smoothly `candidate` flows after `prevTrack`, honoring the active Vibe Tuner mode.
 * Returns a signed adjustment score (typically -14 to +16).
 */
export function scoreFlowTransition(prevTrack, candidate, vibeMode = 'same', date = new Date()) {
  if (!candidate) return 0;
  const candVec = estimateTrackFlowVector(candidate);
  const seedVec = estimateTrackFlowVector(prevTrack);
  const tod = getTimeOfDayProfile(date);
  const candText = `${candidate.title || ''} ${candidate.artist || ''} ${candidate.genre || ''}`.toLowerCase();

  let score = 0;

  // Vibe Tuner Mode steering
  if (vibeMode === 'chill') {
    score += candVec.isChill ? 14 : 0;
    score += (1 - candVec.energy) * 10;
    if (candVec.energy >= 0.72) score -= 12;
  } else if (vibeMode === 'upbeat') {
    score += candVec.isUpbeat ? 14 : 0;
    score += candVec.energy * 10;
    if (candVec.energy <= 0.36) score -= 12;
  } else if (vibeMode === 'gems') {
    // Boost acoustic/indie/less-common versions & diverse discovery picks
    if (candVec.isChill || /\b(indie|unplugged|acoustic|sufi|coke studio|mtv|live|reprise)\b/i.test(candText)) {
      score += 10;
    }
    if (candidate.isDiscoveryPick) score += 8;
  } else {
    // 'same' mode: smooth Spotify-style energy & valence continuity curve
    const energyDiff = Math.abs(seedVec.energy - candVec.energy);
    const valenceDiff = Math.abs(seedVec.valence - candVec.valence);
    if (energyDiff <= 0.16) score += 10;
    else if (energyDiff <= 0.3) score += 5;
    else if (energyDiff >= 0.5) score -= 10; // avoid jarring slow->club jump

    if (valenceDiff <= 0.22) score += 5;
    else if (valenceDiff >= 0.55) score -= 6;
  }

  // Gentle time-of-day context nudge (+2.5 max, never dominates current song)
  if (tod.preferredKeywords.test(candText)) {
    score += 2.5;
  }

  return score;
}

/**
 * Recency-weighted blend factor: 70% current session momentum, 30% long-term taste.
 */
export function applySessionBlendOrder(tracks = [], seedTrack = null, vibeMode = 'same', sessionRecentTracks = []) {
  if (!Array.isArray(tracks) || tracks.length <= 1) return tracks;

  // Build smoothed anchor energy from last 5 session tracks (70%) + seed track (30%)
  const recent = Array.isArray(sessionRecentTracks) ? sessionRecentTracks.slice(-5) : [];
  let anchorVec = estimateTrackFlowVector(seedTrack);
  if (recent.length > 0) {
    let eSum = 0;
    let vSum = 0;
    let wSum = 0;
    recent.forEach((tr, i) => {
      const w = i + 1; // more recent = higher weight
      const vec = estimateTrackFlowVector(tr);
      eSum += vec.energy * w;
      vSum += vec.valence * w;
      wSum += w;
    });
    anchorVec = {
      ...anchorVec,
      energy: wSum > 0 ? (0.7 * (eSum / wSum) + 0.3 * anchorVec.energy) : anchorVec.energy,
      valence: wSum > 0 ? (0.7 * (vSum / wSum) + 0.3 * anchorVec.valence) : anchorVec.valence
    };
  }

  // Sequential greedy flow chaining: each track is scored against the previous chosen track
  const pool = [...tracks];
  const ordered = [];
  let currentAnchor = seedTrack || { ...tracks[0], _flowVec: anchorVec };

  while (pool.length > 0) {
    let bestIdx = 0;
    let bestScore = -Infinity;
    for (let i = 0; i < pool.length; i++) {
      const cand = pool[i];
      // Preserve initial rank preference gently while smoothing energy transitions
      const rankPrior = (pool.length - i) * 0.65;
      const transScore = scoreFlowTransition(currentAnchor, cand, vibeMode);
      const total = rankPrior + transScore;
      if (total > bestScore) {
        bestScore = total;
        bestIdx = i;
      }
    }
    const picked = pool.splice(bestIdx, 1)[0];
    ordered.push(picked);
    currentAnchor = picked;
  }

  return ordered;
}

/**
 * Collaborative Co-Play Graph Client (fire-and-forget; silent no-op if backend offline)
 */
export function reportSongTransition(fromTrack, toTrack, outcome = 'played') {
  if (!fromTrack?.id || !toTrack?.id || fromTrack.id === toTrack.id) return;
  if (String(fromTrack.id).startsWith('local-') || String(toTrack.id).startsWith('local-')) return;
  if (typeof window === 'undefined' || !window.location?.origin?.startsWith('http')) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

  try {
    fetch('/api/radio/transition', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      keepalive: true,
      body: JSON.stringify({
        fromTrackId: fromTrack.id,
        toTrackId: toTrack.id,
        outcome,
        toTrack: {
          id: toTrack.id,
          title: toTrack.title || '',
          artist: toTrack.artist || '',
          album: toTrack.album || '',
          cover: toTrack.cover || '',
          duration: Number(toTrack.duration || 210),
          source: toTrack.source || 'jiosaavn',
          genre: toTrack.genre || ''
        }
      })
    }).catch(() => {});
  } catch {}
}

export async function fetchCoPlayTransitions(fromTrackId, limit = 8) {
  if (!fromTrackId || String(fromTrackId).startsWith('local-')) return [];
  if (typeof window === 'undefined' || !window.location?.origin?.startsWith('http')) return [];
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return [];

  try {
    const res = await fetch(
      `/api/radio/transitions?fromId=${encodeURIComponent(fromTrackId)}&limit=${limit}`,
      { signal: AbortSignal.timeout(1800) }
    );
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data?.tracks) ? data.tracks : [];
  } catch {
    return [];
  }
}
