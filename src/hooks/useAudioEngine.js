import { useState, useEffect, useRef, useCallback } from 'react';
import { 
  saveTrackOffline, 
  removeOfflineTrack, 
  getAllOfflineTracks, 
  isTrackOffline 
} from '../utils/offlineStorage';
import {
  fetchRadioTracks,
  fetchNextMix,
  fetchTrendingMusic,
  searchMusic,
  resolveDirectStreamUrl,
  API_BASE
} from '../services/musicApi';
import {
  resolvePlayableAudio,
  getCachedResolvedAudio,
  invalidateCachedAudio,
  warmAudioStream
} from '../services/audioResolver';
import {
  loadPersistedQueue,
  savePersistedQueue,
  recordQueuePlayedSignal,
  recordQueueCompletedSignal,
  recordQueueLikedSignal,
  recordQueueSkippedSignal,
  shouldRefillQueue,
  fetchAutoRadioTracks,
  rebuildQueueOnSkipPivot
} from '../services/queueManager';
import { fetchSponsorSegments } from '../utils/sponsorBlock';
import { recordTrackPlay, recordListeningSeconds } from '../utils/musicStats';
import { recordFullListen, recordEarlySkip, recordArtistAffinity } from '../utils/nextSongAlgo';
import {
  fetchZeroCostRecommendations,
  recordSessionPlay,
  recordSessionSkip,
  recordSessionReward,
  reRankQueue,
  scoreAndRankCandidates,
  normalizeSongCoreTitle
} from '../utils/recommendationEngine';
import {
  recordTrackStarted,
  recordHighListen,
  recordLikeSignal,
  recordReplayOrSearchPlay,
  recordSkipSignal,
  getTopTasteProfile
} from '../utils/tasteEngine';
import { maybeTriggerSupportToast } from '../components/player/SupportDevModal';

// Single persistent global <audio> element across route/tab changes
let globalAudioSingleton = null;
function getGlobalAudioElement() {
  if (typeof window === 'undefined' || typeof Audio === 'undefined') return null;
  if (!globalAudioSingleton) {
    globalAudioSingleton = new Audio();
    globalAudioSingleton.playsInline = true;
    globalAudioSingleton.setAttribute('playsinline', 'true');
    globalAudioSingleton.setAttribute('webkit-playsinline', 'true');
    globalAudioSingleton.preload = 'auto';
  }
  return globalAudioSingleton;
}

// Compute safe linear headroom before the 10-band EQ so boosted bands never clip or crackle
function computeSafePreEqGain(gains = [], commuteOn = false) {
  let maxBoostDb = 0;
  for (let i = 0; i < gains.length; i++) {
    let g = Math.max(-12, Math.min(10, Number(gains[i]) || 0));
    if (commuteOn && (i === 5 || i === 6 || i === 7)) {
      g = Math.min(10, g + 4);
    }
    if (g > maxBoostDb) maxBoostDb = g;
  }
  if (maxBoostDb <= 0.1) return 1.0;
  // Attenuate proportionally to peak positive boost with 4% safety margin (handles full +10 dB boost)
  return Math.max(0.28, Math.min(1.0, Math.pow(10, -maxBoostDb / 20) * 0.96));
}

// 10-Band EQ Frequencies in Hertz
export const EQ_FREQUENCIES = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];

// Standard EQ Presets (in dB, safe headroom to prevent mobile clipping/crackling)
export const EQ_PRESETS = {
  Flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  'Bass Boost': [5, 4, 3, 1, 0, 0, 0, 0, 0, 0],
  Vocal: [-2, -1, 0, 2, 4, 4, 3, 1, 0, -1],
  Pop: [-1, 2, 4, 5, 3, -1, 1, 2, 3, 2],
  Rock: [5, 4, 2, -1, -2, 0, 2, 4, 5, 5]
};

const SESSION_STORAGE_KEY = 'masakali_session';
const SESSION_MAX_AGE_MS = 3600000; // 1 hour

function loadValidSession() {
  try {
    const raw = localStorage.getItem(SESSION_STORAGE_KEY) || localStorage.getItem('as_music_last_session');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.track?.id) return null;
    if (typeof parsed.savedAt === 'number' && Date.now() - parsed.savedAt >= SESSION_MAX_AGE_MS) {
      localStorage.removeItem(SESSION_STORAGE_KEY);
      localStorage.removeItem('as_music_last_session');
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function saveImmediateHistory(track) {
  if (!track?.id || !track?.title || String(track.id).startsWith('local-')) return;
  try {
    const now = Date.now();
    const raw = localStorage.getItem('masakali_history') || localStorage.getItem('as_music_history');
    const list = raw ? JSON.parse(raw) : [];
    const entry = {
      id: track.id,
      title: track.title,
      artist: track.artist || 'Various Artists',
      album: track.album || 'Single',
      cover: track.cover,
      audioUrl: track.audioUrl,
      source: track.source || 'youtube',
      duration: track.duration || 180,
      durationFormatted: track.durationFormatted || '3:00',
      playedAt: now
    };
    const updated = [entry, ...list.filter((t) => t && t.id !== track.id)].slice(0, 100);
    localStorage.setItem('masakali_history', JSON.stringify(updated));
    localStorage.setItem('as_music_history', JSON.stringify(updated));
    localStorage.setItem('as_music_recently_played', JSON.stringify(updated.slice(0, 25)));
    window.dispatchEvent(new Event('as_music_stats_updated'));
  } catch (_) {}
}

const notificationBannerCache = new Map();

function loadImageSafe(src, timeoutMs = 3000) {
  return new Promise((resolve) => {
    if (!src || typeof Image === 'undefined') {
      resolve(null);
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const timer = setTimeout(() => resolve(null), timeoutMs);
    img.onload = () => {
      clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      clearTimeout(timer);
      resolve(null);
    };
    img.src = src;
  });
}

function drawRoundedRectPath(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawDoveIcon(ctx, x, y, size, color = '#FFFFFF') {
  ctx.save();
  ctx.translate(x, y);
  const scale = size / 24;
  ctx.scale(scale, scale);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(21.5, 4.5);
  ctx.bezierCurveTo(18.5, 5.2, 16.0, 7.0, 14.2, 9.4);
  ctx.bezierCurveTo(12.2, 7.2, 9.0, 6.2, 5.2, 6.8);
  ctx.bezierCurveTo(6.8, 9.0, 8.2, 10.6, 10.2, 11.8);
  ctx.bezierCurveTo(7.4, 12.6, 4.6, 13.8, 2.5, 15.8);
  ctx.bezierCurveTo(5.8, 16.2, 9.2, 15.8, 12.0, 14.5);
  ctx.bezierCurveTo(11.4, 16.8, 10.4, 18.6, 9.0, 20.0);
  ctx.bezierCurveTo(12.5, 19.2, 15.4, 16.8, 16.8, 13.4);
  ctx.bezierCurveTo(18.8, 11.4, 20.6, 8.2, 21.5, 4.5);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

/**
 * Generates a 512x512 Glassmorphic Lock-Screen & Notification Artwork PNG data URL.
 */
async function generateGlassNotificationBanner(track) {
  if (typeof document === 'undefined' || !track) return null;
  const cacheKey = `${track.id || ''}___${track.cover || ''}`;
  if (notificationBannerCache.has(cacheKey)) {
    return notificationBannerCache.get(cacheKey);
  }

  try {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const hasCustomCover = track.cover && !track.cover.startsWith('data:') && track.cover !== '/logo.png';
    const coverImg = hasCustomCover ? await loadImageSafe(track.cover, 3000) : null;

    if (coverImg) {
      // Lightweight dark atmospheric gradient + sharp cover (no CPU-heavy Gaussian blur filter)
      ctx.fillStyle = '#09090B';
      ctx.fillRect(0, 0, 256, 256);
      ctx.save();
      ctx.globalAlpha = 0.35;
      ctx.drawImage(coverImg, 0, 0, 256, 256);
      ctx.restore();

      const vignette = ctx.createLinearGradient(0, 0, 0, 256);
      vignette.addColorStop(0, 'rgba(9, 9, 11, 0.45)');
      vignette.addColorStop(1, 'rgba(9, 9, 11, 0.85)');
      ctx.fillStyle = vignette;
      ctx.fillRect(0, 0, 256, 256);

      drawRoundedRectPath(ctx, 28, 28, 200, 200, 18);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.save();
      drawRoundedRectPath(ctx, 32, 32, 192, 192, 16);
      ctx.clip();
      ctx.drawImage(coverImg, 32, 32, 192, 192);
      ctx.restore();
      const iw = coverImg.naturalWidth || coverImg.width || 512;
      const ih = coverImg.naturalHeight || coverImg.height || 512;
      const scale = Math.max(340 / iw, 340 / ih);
      const dw = iw * scale;
      const dh = ih * scale;
      ctx.drawImage(coverImg, 86 + (340 - dw) / 2, 78 + (340 - dh) / 2, dw, dh);
      ctx.restore();

      // Bottom-right semi-transparent glass pill watermark
      drawRoundedRectPath(ctx, 346, 452, 142, 36, 18);
      ctx.fillStyle = 'rgba(9, 9, 11, 0.62)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.2)';
      ctx.lineWidth = 1;
      ctx.stroke();

      drawDoveIcon(ctx, 360, 460, 20, '#FFFFFF');
      ctx.fillStyle = '#FFFFFF';
      ctx.font = 'bold 15px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
      ctx.textBaseline = 'middle';
      ctx.fillText('Masakali', 386, 471);
    } else {
      // Case B: No Cover Art / Local Audio / CORS fallback -> Minimalist Smoked-Glass Card
      ctx.fillStyle = '#09090B';
      ctx.fillRect(0, 0, 512, 512);

      const bloom = ctx.createRadialGradient(256, 200, 16, 256, 256, 270);
      bloom.addColorStop(0, 'rgba(255, 255, 255, 0.14)');
      bloom.addColorStop(0.55, 'rgba(255, 255, 255, 0.04)');
      bloom.addColorStop(1, 'rgba(9, 9, 11, 0)');
      ctx.fillStyle = bloom;
      ctx.fillRect(0, 0, 512, 512);

      drawRoundedRectPath(ctx, 20, 20, 472, 472, 36);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      const logoImg = await loadImageSafe('/logo.png', 1500);
      if (logoImg) {
        ctx.save();
        drawRoundedRectPath(ctx, 186, 128, 140, 140, 32);
        ctx.clip();
        ctx.drawImage(logoImg, 186, 128, 140, 140);
        ctx.restore();
      } else {
        ctx.beginPath();
        ctx.arc(256, 198, 66, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        drawDoveIcon(ctx, 214, 156, 84, '#FFFFFF');
      }

      ctx.fillStyle = '#FFFFFF';
      ctx.font = '800 32px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('Masakali', 256, 322);

      ctx.fillStyle = 'rgba(255, 255, 255, 0.65)';
      ctx.font = '600 16px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
      ctx.fillText('Free Your Music', 256, 360);
    }

    const dataUrl = canvas.toDataURL('image/png');
    if (notificationBannerCache.size >= 30) {
      const oldest = notificationBannerCache.keys().next().value;
      notificationBannerCache.delete(oldest);
    }
    notificationBannerCache.set(cacheKey, dataUrl);
    return dataUrl;
  } catch {
    return null;
  }
}

export function useAudioEngine(initialTracks = []) {
  const [tracks, setTracks] = useState(() => {
    const session = loadValidSession();
    if (session?.track?.id) {
      return [session.track, ...initialTracks.filter((t) => t.id !== session.track.id)];
    }
    return initialTracks;
  });
  const [currentTrackIndex, setCurrentTrackIndex] = useState(0);
  const tracksRef = useRef(tracks);
  tracksRef.current = tracks;
  const currentTrackIndexRef = useRef(currentTrackIndex);
  currentTrackIndexRef.current = currentTrackIndex;
  const [activeTrackState, setActiveTrackState] = useState(() => {
    const session = loadValidSession();
    return session?.track || null;
  });
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [currentTime, setCurrentTime] = useState(() => {
    const session = loadValidSession();
    return typeof session?.currentTime === 'number' && session.currentTime > 0 ? session.currentTime : 0;
  });
  const [duration, setDuration] = useState(() => {
    const session = loadValidSession();
    return typeof session?.track?.duration === 'number' && session.track.duration > 0 ? session.track.duration : 180;
  });
  const [volume, setVolume] = useState(0.85);
  const [isMuted, setIsMuted] = useState(false);
  const [isShuffle, setIsShuffle] = useState(false);
  const [repeatMode, setRepeatMode] = useState('off'); // 'off' | 'all' | 'one'
  const repeatModeRef = useRef(repeatMode);
  repeatModeRef.current = repeatMode;
  
  // Audio Studio DSP Controls (10-Band EQ, 8D Spatial, Live Karaoke, Auto-Leveler, Commute Mode, Speed)
  const [eqGains, setEqGains] = useState(EQ_PRESETS.Flat);
  const [activePreset, setActivePreset] = useState('Flat');
  const [playbackSpeed, setPlaybackSpeed] = useState(1.0); // 0.5x to 2.0x
  const [is8DActive, setIs8DActive] = useState(false);
  const [isKaraokeMode, setIsKaraokeMode] = useState(false);
  const [isVolumeLeveler, setIsVolumeLeveler] = useState(false);
  const [isCommuteMode, setIsCommuteMode] = useState(false);
  const [panPosition, setPanPosition] = useState(0);
  const [analyserNodeState, setAnalyserNodeState] = useState(null);
  const dataSaver = true;
  const oledBatterySaver = true;
  const isSlowNetwork = (() => {
    try {
      const conn = typeof navigator !== 'undefined' ? navigator.connection : null;
      return Boolean(conn?.saveData || /^(slow-2g|2g|3g)$/i.test(conn?.effectiveType || ''));
    } catch {
      return false;
    }
  })();
  const CROSSFADE_DURATION_SEC = 4;
  const crossfadeDuration = CROSSFADE_DURATION_SEC;
  const crossfadeDurationRef = useRef(CROSSFADE_DURATION_SEC);
  const crossfadedTrackIdRef = useRef(null);
  const outgoingAudioRef = useRef(null);
  const crossfadeTimerRef = useRef(null);
  const crossfadeKillTimeoutRef = useRef(null);
  const crossfadeActiveRef = useRef(false);
  const ytFadeIntervalRef = useRef(null);
  const handleTrackEndedRef = useRef(null);

  const cancelCrossfade = useCallback(() => {
    if (crossfadeTimerRef.current) {
      cancelAnimationFrame(crossfadeTimerRef.current);
      clearInterval(crossfadeTimerRef.current);
      crossfadeTimerRef.current = null;
    }
    if (crossfadeKillTimeoutRef.current) {
      clearTimeout(crossfadeKillTimeoutRef.current);
      crossfadeKillTimeoutRef.current = null;
    }
    if (ytFadeIntervalRef.current) {
      clearInterval(ytFadeIntervalRef.current);
      ytFadeIntervalRef.current = null;
    }
    crossfadeActiveRef.current = false;
    if (outgoingAudioRef.current) {
      try {
        outgoingAudioRef.current.pause();
        outgoingAudioRef.current.removeAttribute('src');
        outgoingAudioRef.current.load();
      } catch (_) {}
      outgoingAudioRef.current = null;
    }
    const targetVol = isMutedRef.current ? 0 : volumeRef.current;
    if (audioRef.current) {
      audioRef.current.volume = targetVol;
    }
  }, []);

  // Smart Queue & Auto-Radio (persisted in localStorage via queueManager)
  const [queue, setQueue] = useState(() => {
    const persisted = loadPersistedQueue();
    if (Array.isArray(persisted) && persisted.length > 0) return persisted;
    const session = loadValidSession();
    return Array.isArray(session?.queue) ? session.queue : [];
  });
  const queueRef = useRef(queue);
  queueRef.current = queue;
  useEffect(() => {
    savePersistedQueue(queue);
  }, [queue]);
  const pendingResumeTimeRef = useRef((() => {
    const session = loadValidSession();
    return typeof session?.currentTime === 'number' && session.currentTime > 1 ? session.currentTime : 0;
  })());
  const lastSessionSaveRef = useRef(0);
  const [autoPlayRadio, setAutoPlayRadio] = useState(true);
  const autoPlayRadioRef = useRef(true);
  const radioFetchSeqRef = useRef(0);

  useEffect(() => {
    autoPlayRadioRef.current = autoPlayRadio;
  }, [autoPlayRadio]);

  // Sleep Timer (in minutes or 'end_of_track')
  const [sleepTimerSetting, setSleepTimerSetting] = useState(null);
  const sleepTimerSettingRef = useRef(sleepTimerSetting);
  sleepTimerSettingRef.current = sleepTimerSetting;
  const [sleepTimerRemaining, setSleepTimerRemaining] = useState(null); // seconds
  const sleepTimerIntervalRef = useRef(null);
  const sleepTimerEndAtRef = useRef(null);
  const sleepTimerWarned1mRef = useRef(false);
  // Dedicated hidden <audio> preloader for instant zero-buffer next-track transitions
  const nextAudioPreloaderRef = useRef(null);
  const preloadedTrackIdRef = useRef(null);
  const preloadedUrlRef = useRef('');

  // Offline Caching (IndexedDB)
  const [cachedTrackIds, setCachedTrackIds] = useState([]);

  // Toast / Status Notifications
  const [toastMessage, setToastMessage] = useState(null);
  const toastTimeoutRef = useRef(null);

  const showToast = useCallback((msg) => {
    setToastMessage(msg);
    if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
    toastTimeoutRef.current = setTimeout(() => setToastMessage(null), 3500);
  }, []);

  // Track recent history to avoid repeating songs in Auto-Play
  const playedHistoryIdsRef = useRef([]);
  // Track pre-warmed song IDs to prevent duplicate warm requests
  const prewarmedIdsRef = useRef(new Set());
  // Track >40% listen affinity and >75% RL completion reward per track ID
  const affinity40RecordedRef = useRef(new Set());
  const rewarded75RecordedRef = useRef(new Set());
  const uninterruptedSongsRef = useRef(0);
  const sponsorSegmentsRef = useRef([]);
  const skippedSponsorKeysRef = useRef(new Set());
  const lastBgTimeUpdateRef = useRef(0);
  const lastPositionStateAtRef = useRef(0);
  const userPausedRef = useRef(false);
  const bgResumeTimerRef = useRef(null);
  const titleFallbackAttemptedRef = useRef(new Set());

  // Persistent single global HTMLAudioElement + Lazy Web Audio API DSP Pipeline
  const audioRef = useRef(getGlobalAudioElement());
  const audioCtxRef = useRef(null);
  const mediaSourceRef = useRef(null);
  const preEqGainRef = useRef(null);
  const bypassGainRef = useRef(null);
  const dspChainGainRef = useRef(null);
  const biquadFiltersRef = useRef([]);
  const pannerNodeRef = useRef(null);
  const analyserRef = useRef(null);
  const normalGainRef = useRef(null);
  const karaokeGainRef = useRef(null);
  const karaokeVocalCutRef = useRef(null);
  const karaokeBassCompRef = useRef(null);
  const compressorRef = useRef(null);
  const limiterRef = useRef(null);
  const masterGainRef = useRef(null);
  const isWebAudioInitializedRef = useRef(false);
  const panAngleRef = useRef(0);
  const isPlayingRef = useRef(false);
  const shouldAutoPlayRef = useRef(false);
  const stallWatchdogRef = useRef(null);
  const autoSkipTimerRef = useRef(null);
  const deferredSideFetchTimerRef = useRef(null);
  const playbackSeqRef = useRef(0);
  const nextTrackSeqRef = useRef(0);
  const endedForSeqRef = useRef(-1);
  const stallRecoveryCountRef = useRef(0);
  const playbackStateRef = useRef('idle'); // 'idle' | 'loading' | 'canplay' | 'playing' | 'waiting' | 'stalled' | 'paused' | 'ended' | 'error'
  const [playbackState, setPlaybackState] = useState('idle');
  const setEngineState = useCallback((nextState) => {
    if (playbackStateRef.current === nextState) return;
    playbackStateRef.current = nextState;
    setPlaybackState(nextState);
  }, []);
  const nonCorsUrlsRef = useRef(new Set());
  const dspStateRef = useRef({ eqGains, is8DActive, isKaraokeMode, isVolumeLeveler, isCommuteMode });
  dspStateRef.current = { eqGains, is8DActive, isKaraokeMode, isVolumeLeveler, isCommuteMode };
  const isUserSelectedRef = useRef(false);
  const pendingSeekRef = useRef(null);
  const consecutiveErrorsRef = useRef(0);
  const handleNextTrackRef = useRef(null);
  const playTrackRef = useRef(null);
  const mediaSessionSeqRef = useRef(0);
  const syncMediaSessionMetadataRef = useRef(null);
  const verifiedCoverCacheRef = useRef(new Map());
  const isPrimingSilentRef = useRef(false);
  const audioUnlockedRef = useRef(false);
  const primeSeqRef = useRef(0);
  const isSwitchingTrackRef = useRef(false);
  const attemptedStreamUrlsRef = useRef(new Set());
  const ytFadedTrackIdRef = useRef(null);
  const currentTimeRef = useRef(0);
  currentTimeRef.current = currentTime;

  const normalizeAbsUrl = useCallback((url) => {
    if (!url || typeof window === 'undefined') return String(url || '');
    try {
      return new URL(url, window.location.origin).href;
    } catch {
      return String(url);
    }
  }, []);

  const isCorsSafeStreamUrl = useCallback((url) => {
    if (!url || typeof window === 'undefined') return false;
    const s = String(url);
    if (nonCorsUrlsRef.current.has(normalizeAbsUrl(s))) return false;
    if (s.startsWith('blob:') || s.startsWith('data:') || s.startsWith('/')) return true;
    try {
      const parsed = new URL(s, window.location.origin);
      if (parsed.origin === window.location.origin) return true;
      if (/audius\.co$/i.test(parsed.hostname)) return true;
      return false;
    } catch {
      return false;
    }
  }, [normalizeAbsUrl]);

  const configureCorsForAudio = useCallback((url) => {
    const audio = audioRef.current;
    if (!audio) return;
    // Set crossOrigin='anonymous' upfront for CORS-safe URLs so toggling Bass Boost/EQ/Audio Studio
    // mid-playback attaches MediaElementAudioSourceNode with ZERO reload, ZERO silence, and ZERO pop.
    if (url && isCorsSafeStreamUrl(url)) {
      audio.crossOrigin = 'anonymous';
    } else {
      audio.removeAttribute('crossorigin');
    }
  }, [isCorsSafeStreamUrl]);

  const initWebAudio = useCallback(() => {
    if (typeof window === 'undefined' || !audioRef.current) return false;
    if (isWebAudioInitializedRef.current && audioCtxRef.current) {
      if (audioCtxRef.current.state === 'suspended') {
        audioCtxRef.current.resume().catch(() => {});
      }
      return true;
    }

    const currentSrc = audioRef.current.currentSrc || audioRef.current.src || '';
    if (currentSrc && !isCorsSafeStreamUrl(currentSrc)) {
      return false;
    }

    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return false;
      // Strict global singleton AudioContext to prevent duplicate instances & mobile crackling
      const ctx = audioCtxRef.current || window.__masakaliAudioCtx || new AudioCtx({ latencyHint: 'playback' });
      window.__masakaliAudioCtx = ctx;
      audioCtxRef.current = ctx;
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }

      let source = mediaSourceRef.current || audioRef.current.__masakaliMediaSource || null;
      if (!source) {
        if (currentSrc) {
          audioRef.current.crossOrigin = 'anonymous';
        }
        source = ctx.createMediaElementSource(audioRef.current);
        audioRef.current.__masakaliMediaSource = source;
      }
      mediaSourceRef.current = source;

      const {
        eqGains: liveEqGains,
        is8DActive: live8D,
        isKaraokeMode: liveKaraoke,
        isVolumeLeveler: liveLeveler,
        isCommuteMode: liveCommute
      } = dspStateRef.current;
      const eqActive = liveEqGains.some((g) => Math.abs(g) > 0.1);
      const anyDspActive = eqActive || live8D || liveKaraoke || liveLeveler || liveCommute;

      const preEqGain = ctx.createGain();
      preEqGain.gain.value = (eqActive || liveCommute) ? computeSafePreEqGain(liveEqGains, liveCommute) : 1.0;
      preEqGainRef.current = preEqGain;

      const bypassGain = ctx.createGain();
      bypassGain.gain.value = anyDspActive ? 0.0 : 1.0;
      bypassGainRef.current = bypassGain;

      const dspChainGain = ctx.createGain();
      dspChainGain.gain.value = anyDspActive ? 1.0 : 0.0;
      dspChainGainRef.current = dspChainGain;

      const filters = EQ_FREQUENCIES.map((freq, i) => {
        const filter = ctx.createBiquadFilter();
        filter.type = i === 0 ? 'lowshelf' : i === EQ_FREQUENCIES.length - 1 ? 'highshelf' : 'peaking';
        if (filter.type === 'peaking') filter.Q.value = 1.4;
        filter.frequency.value = freq;
        filter.gain.value = Math.max(-12, Math.min(10, Number(liveEqGains[i]) || 0));
        return filter;
      });
      biquadFiltersRef.current = filters;
      for (let i = 0; i < filters.length - 1; i++) {
        filters[i].connect(filters[i + 1]);
      }

      const panner = ctx.createStereoPanner
        ? ctx.createStereoPanner()
        : (() => {
            const p = ctx.createPanner();
            p.panningModel = 'equalpower';
            return p;
          })();
      pannerNodeRef.current = panner;

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 64;
      analyser.smoothingTimeConstant = 0.8;
      analyserRef.current = analyser;
      setAnalyserNodeState(analyser);

      // Auto-Leveler compressor + transparent soft-knee peak limiter (prevents pumping/buzzing)
      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = liveLeveler || liveCommute ? -20 : 0;
      compressor.knee.value = 18;
      compressor.ratio.value = liveLeveler || liveCommute ? 4 : 1;
      compressor.attack.value = 0.008;
      compressor.release.value = 0.22;
      compressorRef.current = compressor;

      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -1.5;
      limiter.knee.value = 12;
      limiter.ratio.value = 6;
      limiter.attack.value = 0.005;
      limiter.release.value = 0.18;
      limiterRef.current = limiter;

      const masterGain = ctx.createGain();
      masterGain.gain.value = 1.0; // Master volume controlled natively via audio.volume
      masterGainRef.current = masterGain;

      const normalGain = ctx.createGain();
      normalGain.gain.value = liveKaraoke ? 0.0 : 1.0;
      normalGainRef.current = normalGain;

      const karaokeGain = ctx.createGain();
      karaokeGain.gain.value = liveKaraoke ? 1.0 : 0.0;
      karaokeGainRef.current = karaokeGain;

      const splitter = ctx.createChannelSplitter(2);
      const inverter = ctx.createGain();
      inverter.gain.value = -1.0;
      // Scale (L - R) by 0.5 so mid/side cancellation never exceeds unity amplitude (no +9.5 dB clipping)
      const diffGain = ctx.createGain();
      diffGain.gain.value = 0.5;

      const bassFilter = ctx.createBiquadFilter();
      bassFilter.type = 'lowpass';
      bassFilter.frequency.value = 130;
      const bassRestoreGain = ctx.createGain();
      bassRestoreGain.gain.value = 0.35;

      const diffMerger = ctx.createChannelMerger(2);

      const vocalCutFilter = ctx.createBiquadFilter();
      vocalCutFilter.type = 'peaking';
      vocalCutFilter.frequency.value = 1500;
      vocalCutFilter.Q.value = 0.95;
      vocalCutFilter.gain.value = liveKaraoke ? -18.0 : 0.0;
      karaokeVocalCutRef.current = vocalCutFilter;

      const bassCompFilter = ctx.createBiquadFilter();
      bassCompFilter.type = 'peaking';
      bassCompFilter.frequency.value = 100;
      bassCompFilter.Q.value = 1.0;
      bassCompFilter.gain.value = liveKaraoke ? 3.0 : 0.0;
      karaokeBassCompRef.current = bassCompFilter;

      // Path A: Clean Bypass
      source.connect(bypassGain);
      bypassGain.connect(analyser);

      // Path B: Full DSP Chain
      source.connect(preEqGain);
      preEqGain.connect(filters[0]);
      const lastFilter = filters[filters.length - 1];

      lastFilter.connect(normalGain);
      lastFilter.connect(splitter);
      lastFilter.connect(bassFilter);
      splitter.connect(diffGain, 0);
      splitter.connect(inverter, 1);
      inverter.connect(diffGain);
      bassFilter.connect(bassRestoreGain);
      bassRestoreGain.connect(diffGain);
      diffGain.connect(diffMerger, 0, 0);
      diffGain.connect(diffMerger, 0, 1);
      diffMerger.connect(vocalCutFilter);
      vocalCutFilter.connect(bassCompFilter);
      bassCompFilter.connect(karaokeGain);

      normalGain.connect(panner);
      karaokeGain.connect(panner);
      panner.connect(compressor);
      compressor.connect(limiter);
      limiter.connect(dspChainGain);
      dspChainGain.connect(analyser);

      analyser.connect(masterGain);
      masterGain.connect(ctx.destination);

      isWebAudioInitializedRef.current = true;
      return true;
    } catch (err) {
      console.warn('[audioEngine] Web Audio init skipped:', err?.message);
      return false;
    }
  }, [isCorsSafeStreamUrl]);

  // Valid 60-byte 44.1kHz 16-bit stereo silent WAV used to synchronously unlock <audio> during a mobile user tap
  // (matches standard 44.1kHz stereo music streams so Android AudioTrack never enters 8kHz or mono mode).
  const SILENT_WAV_DATA_URI = 'data:audio/wav;base64,UklGRjQAAABXQVZFZm10IBAAAAABAAIARKwAABCxAgAEABAAZGF0YRAAAAAAAAAAAAAAAAAAAAAAAAAA';

  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  // Smooth 250ms timeline progress polling when playing via YouTube IFrame fallback
  // (pauses UI re-renders when document.hidden is true, syncing MediaSession at 5s in background)
  useEffect(() => {
    if (!isPlaying) return;
    let tick = 0;
    let lastBgSyncAt = 0;
    const id = setInterval(() => {
      if (activeEngineModeRef.current !== 'youtube' || !ytPlayerRef.current) return;
      const nowMs = Date.now();
      if (document.hidden) {
        if (nowMs - lastBgSyncAt < 5000) return;
        lastBgSyncAt = nowMs;
        try {
          const cur = ytPlayerRef.current.getCurrentTime?.();
          const dur = ytPlayerRef.current.getDuration?.();
          if ('mediaSession' in navigator && navigator.mediaSession.setPositionState && Number.isFinite(dur) && dur > 0 && Number.isFinite(cur)) {
            navigator.mediaSession.setPositionState({
              duration: dur,
              playbackRate: ytPlayerRef.current.getPlaybackRate?.() || 1,
              position: Math.min(Math.max(0, cur), dur)
            });
          }
        } catch (_) {}
        return;
      }
      try {
        const cur = ytPlayerRef.current.getCurrentTime?.();
        const dur = ytPlayerRef.current.getDuration?.();
        if (Number.isFinite(cur) && cur >= 0) setCurrentTime(cur);
        if (Number.isFinite(dur) && dur > 0) setDuration(dur);

        tick = (tick + 1) % 8;
        if (tick === 0 && 'mediaSession' in navigator && navigator.mediaSession.setPositionState && Number.isFinite(dur) && dur > 0 && Number.isFinite(cur)) {
          try {
            navigator.mediaSession.setPositionState({
              duration: dur,
              playbackRate: ytPlayerRef.current.getPlaybackRate?.() || 1,
              position: Math.min(Math.max(0, cur), dur)
            });
          } catch (_) {}
        }

        // SimpMusic-style Fade Out before track ends when crossfadeDuration > 0
        const cfDur = crossfadeDurationRef.current;
        if (cfDur > 0 && dur > cfDur + 2 && !isMutedRef.current) {
          const rem = dur - cur;
          if (rem <= cfDur && rem > 0.25) {
            const targetMax = Math.round(volumeRef.current * 100);
            const faded = Math.max(2, Math.round(targetMax * (rem / cfDur)));
            try { ytPlayerRef.current.setVolume(faded); } catch (_) {}
          }
        }
      } catch (_) {}
    }, 250);
    return () => clearInterval(id);
  }, [isPlaying]);

  const currentTrack = activeTrackState || tracks[currentTrackIndex] || tracks[0];
  const currentTrackRef = useRef(currentTrack);
  currentTrackRef.current = currentTrack;

  // Unblockable Hidden YouTube IFrame Audio Engine (bypasses Render/datacenter 403/429 blocks)
  const activeEngineModeRef = useRef('html5'); // 'html5' | 'youtube'
  const ytPlayerRef = useRef(null);
  const ytReadyPromiseRef = useRef(null);
  const volumeRef = useRef(volume);
  const isMutedRef = useRef(isMuted);
  volumeRef.current = volume;
  isMutedRef.current = isMuted;

  const isYouTubeId = useCallback((id) => typeof id === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(id), []);

  const ensureYouTubePlayer = useCallback(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return Promise.resolve(null);
    }
    if (ytPlayerRef.current && typeof ytPlayerRef.current.loadVideoById === 'function') {
      return Promise.resolve(ytPlayerRef.current);
    }
    if (ytReadyPromiseRef.current) return ytReadyPromiseRef.current;

    ytReadyPromiseRef.current = new Promise((resolve) => {
      let host = document.getElementById('yt-hidden-player') || document.getElementById('masakali-yt-iframe-host');
      if (!host) {
        host = document.createElement('div');
        host.id = 'yt-hidden-player';
        host.style.cssText = 'position:fixed;left:-9999px;bottom:0;width:200px;height:200px;opacity:0.01;pointer-events:none;overflow:hidden;';
        document.body.appendChild(host);
      }

      const initPlayerInstance = () => {
        if (!window.YT || !window.YT.Player) {
          resolve(null);
          return;
        }
        try {
          const player = new window.YT.Player(host, {
            height: '200',
            width: '200',
            playerVars: {
              autoplay: 1,
              controls: 0,
              disablekb: 1,
              fs: 0,
              modestbranding: 1,
              rel: 0,
              playsinline: 1,
              origin: window.location.origin
            },
            events: {
              onReady: () => {
                ytPlayerRef.current = player;
                try {
                  player.setVolume(Math.round((isMutedRef.current ? 0 : volumeRef.current) * 100));
                } catch (_) {}
                resolve(player);
              },
              onStateChange: (event) => {
                if (activeEngineModeRef.current !== 'youtube') return;
                const state = event?.data;
                if (state === 1) {
                  // YT.PlayerState.PLAYING
                  setIsPlaying(true);
                  setIsBuffering(false);
                  consecutiveErrorsRef.current = 0;
                  try {
                    const ytDur = player.getDuration();
                    const ytCur = player.getCurrentTime?.() || 0;
                    if (ytDur && Number.isFinite(ytDur) && ytDur > 0) {
                      setDuration(ytDur);
                      if ('mediaSession' in navigator && navigator.mediaSession.setPositionState) {
                        try {
                          navigator.mediaSession.setPositionState({
                            duration: ytDur,
                            playbackRate: 1,
                            position: Math.min(Math.max(0, ytCur), ytDur)
                          });
                        } catch (_) {}
                      }
                    }
                  } catch (_) {}
                  if ('mediaSession' in navigator) {
                    if (currentTrackRef.current) {
                      syncMediaSessionMetadataRef.current?.(currentTrackRef.current);
                    }
                    try { navigator.mediaSession.playbackState = 'playing'; } catch (_) {}
                  }
                  if (currentTrackRef.current?.id) {
                    saveImmediateHistory(currentTrackRef.current);
                  }
                  // SimpMusic-style Fade Up on YouTube IFrame start (only once per track, not on pause/resume)
                  const cfDur = crossfadeDurationRef.current;
                  const targetVolPct = Math.round((isMutedRef.current ? 0 : volumeRef.current) * 100);
                  const activeYtId = currentTrackRef.current?.id || null;
                  const shouldFadeIn = cfDur > 0 && targetVolPct > 0 && ytFadedTrackIdRef.current !== activeYtId;
                  if (ytFadeIntervalRef.current) {
                    clearInterval(ytFadeIntervalRef.current);
                    ytFadeIntervalRef.current = null;
                  }
                  if (shouldFadeIn) {
                    ytFadedTrackIdRef.current = activeYtId;
                    const fadeMs = Math.min(2500, Math.max(600, cfDur * 450));
                    const steps = 12;
                    const stepMs = Math.round(fadeMs / steps);
                    let stepIdx = 0;
                    try { player.setVolume(0); } catch (_) {}
                    ytFadeIntervalRef.current = setInterval(() => {
                      stepIdx += 1;
                      const ratio = Math.min(1, stepIdx / steps);
                      try { player.setVolume(Math.round(targetVolPct * ratio)); } catch (_) {}
                      if (stepIdx >= steps) {
                        clearInterval(ytFadeIntervalRef.current);
                        ytFadeIntervalRef.current = null;
                      }
                    }, stepMs);
                  } else {
                    try { player.setVolume(targetVolPct); } catch (_) {}
                  }
                } else if (state === 2) {
                  // YT.PlayerState.PAUSED — yield cleanly to user or OS audio-focus interruptions
                  shouldAutoPlayRef.current = false;
                  setIsPlaying(false);
                  setIsBuffering(false);
                  if ('mediaSession' in navigator) {
                    try { navigator.mediaSession.playbackState = 'paused'; } catch (_) {}
                  }
                } else if (state === 3) {
                  // YT.PlayerState.BUFFERING
                  setIsBuffering(true);
                } else if (state === 0) {
                  // YT.PlayerState.ENDED — only advance if track genuinely played (> 5s)
                  let playedSecs = 0;
                  try { playedSecs = Number(player.getCurrentTime?.() || 0); } catch (_) {}
                  if (playedSecs > 5 && typeof handleTrackEndedRef.current === 'function') {
                    handleTrackEndedRef.current();
                  }
                }
              },
              onError: async (event) => {
                if (activeEngineModeRef.current !== 'youtube') return;
                const track = currentTrackRef.current;
                const mySeq = playbackSeqRef.current;
                if (track && !titleFallbackAttemptedRef.current.has(track.id)) {
                  titleFallbackAttemptedRef.current.add(track.id);
                  const alt = await resolvePlayableAudio(track, { forceFallback: true });
                  if (playbackSeqRef.current !== mySeq || currentTrackRef.current?.id !== track.id) return;
                  if (alt?.url && audioRef.current) {
                    activeEngineModeRef.current = 'html5';
                    audioRef.current.removeAttribute('crossorigin');
                    audioRef.current.preload = 'auto';
                    audioRef.current.src = alt.url;
                    audioRef.current.load();
                    if (shouldAutoPlayRef.current) {
                      audioRef.current.play().catch(() => {});
                    }
                    return;
                  }
                }
                if (playbackSeqRef.current !== mySeq) return;
                setIsBuffering(false);
                setIsPlaying(false);
                shouldAutoPlayRef.current = false;
                console.warn('[audioEngine] YouTube fallback failed:', event?.data);
                // NEVER silently skip a song the user explicitly selected
                if (isUserSelectedRef.current) {
                  showToast('Could not load this song. Tap play to retry.');
                  return;
                }
                if (consecutiveErrorsRef.current < 5) {
                  consecutiveErrorsRef.current += 1;
                  if (autoSkipTimerRef.current) clearTimeout(autoSkipTimerRef.current);
                  autoSkipTimerRef.current = setTimeout(() => {
                    if (playbackSeqRef.current === mySeq && !isUserSelectedRef.current) {
                      handleNextTrackRef.current?.();
                    }
                  }, 450);
                }
              }
            }
          });
        } catch {
          resolve(null);
        }
      };

      if (window.YT && window.YT.Player) {
        initPlayerInstance();
      } else {
        const prevReady = window.onYouTubeIframeAPIReady;
        window.onYouTubeIframeAPIReady = () => {
          if (typeof prevReady === 'function') {
            try { prevReady(); } catch (_) {}
          }
          initPlayerInstance();
        };
        if (!document.querySelector('script[src*="youtube.com/iframe_api"]')) {
          const tag = document.createElement('script');
          tag.src = 'https://www.youtube.com/iframe_api';
          tag.async = true;
          tag.onerror = () => resolve(null);
          document.head.appendChild(tag);
        }
      }
    });

    return ytReadyPromiseRef.current;
  }, [showToast]);

  // Pre-mount YouTube IFrame API on load so mobile tap gestures trigger playVideo() synchronously
  useEffect(() => {
    ensureYouTubePlayer();
  }, [ensureYouTubePlayer]);

  const playWithYouTubeIframe = useCallback(async (videoId, startSeconds = 0) => {
    activeEngineModeRef.current = 'youtube';
    if (stallWatchdogRef.current) {
      clearTimeout(stallWatchdogRef.current);
      stallWatchdogRef.current = null;
    }
    if (audioRef.current) {
      try {
        audioRef.current.pause();
        audioRef.current.removeAttribute('src');
        audioRef.current.load();
      } catch (_) {}
    }

    shouldAutoPlayRef.current = true;
    setIsPlaying(true);
    setIsBuffering(true);
    setCurrentTime(startSeconds > 1 ? startSeconds : 0);

    const mySeq = playbackSeqRef.current;
    const player =
      ytPlayerRef.current && typeof ytPlayerRef.current.loadVideoById === 'function'
        ? ytPlayerRef.current
        : await ensureYouTubePlayer();
    if (playbackSeqRef.current !== mySeq || activeEngineModeRef.current !== 'youtube') return false;
    if (!player) {
      setIsBuffering(false);
      setIsPlaying(false);
      console.warn('[audioEngine] YouTube player unavailable');
      if (isUserSelectedRef.current) {
        showToast('Could not load this song. Tap play to retry.');
        return false;
      }
      if (consecutiveErrorsRef.current < 5) {
        consecutiveErrorsRef.current += 1;
        if (autoSkipTimerRef.current) clearTimeout(autoSkipTimerRef.current);
        autoSkipTimerRef.current = setTimeout(() => {
          if (playbackSeqRef.current === mySeq && !isUserSelectedRef.current) {
            handleNextTrackRef.current?.();
          }
        }, 450);
      }
      return false;
    }

    try {
      player.setVolume(Math.round((isMutedRef.current ? 0 : volumeRef.current) * 100));
      player.loadVideoById({ videoId, startSeconds: Math.max(0, startSeconds || 0) });
      player.playVideo();
      return true;
    } catch {
      setIsBuffering(false);
      setIsPlaying(false);
      return false;
    }
  }, [ensureYouTubePlayer, showToast]);

  // Load offline track cache IDs on mount
  useEffect(() => {
    getAllOfflineTracks().then((items) => {
      setCachedTrackIds(items.map((i) => i.id));
    }).catch(() => {});
  }, []);

  // Pure native HTML5 <audio> playback (Web Audio API completely stripped from live playback)

  // Queue Operations (manually queued songs retain exact order & priority, no duplicates)
  const addToQueue = useCallback((track) => {
    if (!track?.id) return;
    const trackCore = normalizeSongCoreTitle(track.title || '');
    setQueue((prev) => {
      if (currentTrackRef.current?.id === track.id) {
        showToast(`"${track.title}" is already playing`);
        return prev;
      }
      const exists = prev.some(
        (q) => q?.id === track.id || (trackCore && normalizeSongCoreTitle(q?.title || '') === trackCore)
      );
      if (exists) {
        showToast(`"${track.title}" is already in Queue`);
        return prev;
      }
      showToast(`Added "${track.title}" to Queue`);
      return [...prev, { ...track, isManualQueue: true, isAutoRadio: false }];
    });
  }, [showToast]);

  const playNextInQueue = useCallback((track) => {
    if (!track?.id) return;
    const trackCore = normalizeSongCoreTitle(track.title || '');
    setQueue((prev) => {
      const filtered = prev.filter(
        (q) => q?.id !== track.id && (!trackCore || normalizeSongCoreTitle(q?.title || '') !== trackCore)
      );
      return [{ ...track, isManualQueue: true, isAutoRadio: false }, ...filtered];
    });
    showToast(`"${track.title}" will play next`);
  }, [showToast]);

  const removeFromQueue = useCallback((index) => {
    setQueue((prev) => prev.filter((_, i) => i !== index));
  }, []);

  const moveQueueItem = useCallback((fromIndex, toIndex) => {
    setQueue((prev) => {
      const copy = [...prev];
      const [moved] = copy.splice(fromIndex, 1);
      copy.splice(toIndex, 0, moved);
      return copy;
    });
  }, []);

  const clearQueue = useCallback(() => {
    setQueue([]);
    showToast('Queue cleared');
  }, [showToast]);

  // Helper: fire a subtle browser Notification if already granted (never prompts intrusively)
  const notifySleepTimerAlert = useCallback((message) => {
    showToast(message);
    try {
      if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
        new Notification('Masakali Sleep Timer', { body: message, icon: '/logo.png', silent: true });
      }
    } catch (_) {}
  }, [showToast]);

  // Helper: preload next track into a hidden <audio> element (metadata + initial frames decoded)
  const preloadNextTrackAudio = useCallback(async (nextTrack) => {
    if (typeof window === 'undefined' || typeof Audio === 'undefined') return;
    if (!nextTrack?.id || String(nextTrack.id).startsWith('local-')) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (preloadedTrackIdRef.current === nextTrack.id && preloadedUrlRef.current) return;

    try {
      let streamUrl = nextTrack.directAudioUrl || nextTrack.streamUrl || getCachedResolvedAudio(nextTrack.id)?.url || '';
      if (!streamUrl) {
        const resolved = await warmAudioStream(nextTrack, '', '', { primeBytes: true });
        streamUrl = resolved?.url || '';
      }
      if (!streamUrl) return;
      if (!nextAudioPreloaderRef.current) {
        const pre = new Audio();
        pre.preload = 'auto';
        pre.muted = true;
        pre.setAttribute('playsinline', 'true');
        nextAudioPreloaderRef.current = pre;
      }
      const pre = nextAudioPreloaderRef.current;
      if (preloadedTrackIdRef.current === nextTrack.id && preloadedUrlRef.current === streamUrl) return;
      preloadedTrackIdRef.current = nextTrack.id;
      preloadedUrlRef.current = streamUrl;
      if (isCorsSafeStreamUrl(streamUrl)) {
        pre.crossOrigin = 'anonymous';
      } else {
        pre.removeAttribute('crossorigin');
      }
      pre.src = streamUrl;
      pre.load();
    } catch (_) {}
  }, [isCorsSafeStreamUrl]);

  const [queueVibeMode, setQueueVibeMode] = useState('same'); // 'same' | 'chill' | 'upbeat' | 'gems'
  const queueVibeModeRef = useRef('same');
  queueVibeModeRef.current = queueVibeMode;
  const [isTuningVibe, setIsTuningVibe] = useState(false);

  const tuneQueueVibe = useCallback(async (mode = 'same') => {
    const validModes = ['same', 'chill', 'upbeat', 'gems'];
    const nextMode = validModes.includes(mode) ? mode : 'same';
    setQueueVibeMode(nextMode);
    queueVibeModeRef.current = nextMode;

    const seed = currentTrackRef.current;
    if (!seed?.id || String(seed.id).startsWith('local-')) return;

    const labelMap = {
      same: 'Same Vibe',
      chill: 'More Chill',
      upbeat: 'More Upbeat',
      gems: 'Hidden Gems'
    };

    setIsTuningVibe(true);
    try {
      const manualItems = (queueRef.current || []).filter((q) => q?.isManualQueue && q.id !== seed.id);
      const fresh = await fetchAutoRadioTracks(seed, manualItems, 12, nextMode);
      if (Array.isArray(fresh) && fresh.length > 0) {
        const merged = [...manualItems, ...fresh.map((t) => ({ ...t, isAutoRadio: true, isManualQueue: false }))];
        setQueue(merged);
        if (merged[0]?.id) {
          preloadNextTrackAudio(merged[0]);
        }
        showToast(`Up Next tuned: ${labelMap[nextMode]}`);
      }
    } catch {
      showToast('Could not re-tune queue right now');
    } finally {
      setIsTuningVibe(false);
    }
  }, [preloadNextTrackAudio, showToast]);

  const restoreMasterVolume = useCallback(() => {
    const targetVol = isMutedRef.current ? 0 : volumeRef.current;
    if (audioRef.current) audioRef.current.volume = targetVol;
    if (ytPlayerRef.current && typeof ytPlayerRef.current.setVolume === 'function') {
      try { ytPlayerRef.current.setVolume(Math.round(targetVol * 100)); } catch (_) {}
    }
  }, []);

  const triggerSleepTimerComplete = useCallback((reasonMsg = 'Sleep timer finished — music paused') => {
    if (sleepTimerIntervalRef.current) {
      clearInterval(sleepTimerIntervalRef.current);
      sleepTimerIntervalRef.current = null;
    }
    sleepTimerEndAtRef.current = null;
    sleepTimerWarned1mRef.current = false;
    userPausedRef.current = true;
    shouldAutoPlayRef.current = false;
    cancelCrossfade();
    if (activeEngineModeRef.current === 'youtube' && ytPlayerRef.current) {
      try { ytPlayerRef.current.pauseVideo(); } catch (_) {}
    }
    if (audioRef.current) {
      try { audioRef.current.pause(); } catch (_) {}
    }
    restoreMasterVolume();
    setIsPlaying(false);
    setSleepTimerSetting(null);
    setSleepTimerRemaining(null);
    notifySleepTimerAlert(reasonMsg);
  }, [cancelCrossfade, restoreMasterVolume, notifySleepTimerAlert]);

  // Sleep Timer Countdown Logic (wall-clock accurate even across screen lock/background)
  const setSleepTimer = useCallback((minutes) => {
    if (sleepTimerIntervalRef.current) {
      clearInterval(sleepTimerIntervalRef.current);
      sleepTimerIntervalRef.current = null;
    }
    sleepTimerWarned1mRef.current = false;
    restoreMasterVolume();

    if (minutes === 'end_of_track') {
      sleepTimerEndAtRef.current = null;
      setSleepTimerSetting('end_of_track');
      setSleepTimerRemaining(null);
      notifySleepTimerAlert('Sleep timer set: End of current song');
      return;
    }

    const mins = Number(minutes);
    if (!mins || mins <= 0) {
      sleepTimerEndAtRef.current = null;
      setSleepTimerSetting(null);
      setSleepTimerRemaining(null);
      showToast('Sleep timer turned off');
      return;
    }

    const totalSec = Math.round(mins * 60);
    sleepTimerEndAtRef.current = Date.now() + totalSec * 1000;
    setSleepTimerSetting(mins);
    setSleepTimerRemaining(totalSec);
    notifySleepTimerAlert(`Sleep timer set for ${mins} min`);
  }, [restoreMasterVolume, notifySleepTimerAlert, showToast]);

  const clearSleepTimer = useCallback(() => {
    if (sleepTimerIntervalRef.current) {
      clearInterval(sleepTimerIntervalRef.current);
      sleepTimerIntervalRef.current = null;
    }
    sleepTimerEndAtRef.current = null;
    sleepTimerWarned1mRef.current = false;
    restoreMasterVolume();
    setSleepTimerSetting(null);
    setSleepTimerRemaining(null);
  }, [restoreMasterVolume]);

  // Single steady 1s wall-clock ticker (never recreated every second)
  useEffect(() => {
    if (!sleepTimerSetting || sleepTimerSetting === 'end_of_track') return;
    if (sleepTimerIntervalRef.current) clearInterval(sleepTimerIntervalRef.current);

    sleepTimerIntervalRef.current = setInterval(() => {
      const endAt = sleepTimerEndAtRef.current;
      if (!endAt) return;
      const secsLeft = Math.ceil((endAt - Date.now()) / 1000);

      if (secsLeft <= 0) {
        triggerSleepTimerComplete('Sleep timer finished — music paused');
        return;
      }

      if (secsLeft <= 60 && !sleepTimerWarned1mRef.current) {
        sleepTimerWarned1mRef.current = true;
        notifySleepTimerAlert('Sleep timer: 1 min remaining');
      }

      if (secsLeft <= 10 && !isMutedRef.current) {
        const fadeVol = Math.max(0.02, volumeRef.current * (secsLeft / 10));
        if (audioRef.current) audioRef.current.volume = fadeVol;
        if (ytPlayerRef.current && typeof ytPlayerRef.current.setVolume === 'function') {
          try { ytPlayerRef.current.setVolume(Math.round(fadeVol * 100)); } catch (_) {}
        }
      }

      setSleepTimerRemaining(secsLeft);
    }, 1000);

    return () => {
      if (sleepTimerIntervalRef.current) {
        clearInterval(sleepTimerIntervalRef.current);
        sleepTimerIntervalRef.current = null;
      }
    };
  }, [sleepTimerSetting, triggerSleepTimerComplete, notifySleepTimerAlert]);

  // Play Specific Track (handles numeric index, track list array, or null)
  const playTrack = useCallback((track, indexOrList = null, options = {}) => {
    if (!track) return;
    if (!options?.isCrossfade) {
      cancelCrossfade();
    }
    // Cancel any pending timers/auto-skips/stale requests from previous track selections
    const myPlaybackSeq = ++playbackSeqRef.current;
    ++nextTrackSeqRef.current;
    endedForSeqRef.current = -1;
    stallRecoveryCountRef.current = 0;
    pendingSeekRef.current = null;
    setEngineState('loading');
    isUserSelectedRef.current = !options?.isAutoAdvance;
    if (autoSkipTimerRef.current) {
      clearTimeout(autoSkipTimerRef.current);
      autoSkipTimerRef.current = null;
    }
    if (deferredSideFetchTimerRef.current) {
      clearTimeout(deferredSideFetchTimerRef.current);
      deferredSideFetchTimerRef.current = null;
    }
    if (stallWatchdogRef.current) {
      clearTimeout(stallWatchdogRef.current);
      stallWatchdogRef.current = null;
    }
    if (!options?.isAutoAdvance && track?.id) {
      // Allow fresh retry if user manually re-selects a track that failed before
      titleFallbackAttemptedRef.current.delete(track.id);
    }
    attemptedStreamUrlsRef.current = new Set();
    ytFadedTrackIdRef.current = null;
    currentTrackRef.current = track;
    setActiveTrackState(track);
    syncMediaSessionMetadataRef.current?.(track);
    let targetIndex = null;
    const activeTracksList = tracksRef.current || [];

    if (!options?.fromSearch && Array.isArray(indexOrList) && indexOrList.length > 0) {
      const idxInList = indexOrList.findIndex((t) => t && t.id === track.id);
      if (idxInList !== -1) {
        setTracks(indexOrList);
        targetIndex = idxInList;
      } else {
        setTracks([track, ...indexOrList]);
        targetIndex = 0;
      }
    } else if (typeof indexOrList === 'number' && Number.isFinite(indexOrList)) {
      targetIndex = indexOrList;
    } else {
      const foundIdx = activeTracksList.findIndex((t) => t.id === track.id);
      targetIndex = foundIdx !== -1 ? foundIdx : 0;
    }

    setCurrentTrackIndex(targetIndex);
    crossfadedTrackIdRef.current = null;
    if (!options?.isAutoAdvance) {
      consecutiveErrorsRef.current = 0;
    }
    recordSessionPlay(track);
    recordTrackStarted(track);
    recordQueuePlayedSignal(track);
    if (options?.fromSearch || (!options?.isAutoAdvance && playedHistoryIdsRef.current.includes(track.id))) {
      recordReplayOrSearchPlay(track);
    }

    // Defer unrelated recommendation fetches so the selected song's audio stream gets 100% bandwidth first.
    // On auto-advance, trigger refill when queue has <= 1 track remaining (since slice(1) is async).
    if (autoPlayRadioRef.current && track?.id && !String(track.id).startsWith('local-')) {
      const currentQueueNow = queueRef.current || [];
      const shouldRefreshForSeed = !options?.isAutoAdvance || currentQueueNow.length <= 1;
      if (shouldRefreshForSeed) {
        autoQueueSeedIdRef.current = track.id;
        if (!options?.isAutoAdvance) {
          setQueue((prev) => prev.filter((q) => q?.isManualQueue && q.id !== track.id));
        }
        const seq = ++radioFetchSeqRef.current;

        deferredSideFetchTimerRef.current = setTimeout(() => {
          if (playbackSeqRef.current !== myPlaybackSeq || radioFetchSeqRef.current !== seq) return;
          fetchAutoRadioTracks(track, [], 10, queueVibeModeRef.current)
            .then((rlList) => {
              if (playbackSeqRef.current !== myPlaybackSeq || radioFetchSeqRef.current !== seq) return;
              const baseList = (Array.isArray(rlList) && rlList.length > 0)
                ? rlList
                : scoreAndRankCandidates(getShuffledOfflineFallback(track.id), track, playedHistoryIdsRef.current, 15);
              if (!baseList || baseList.length === 0) return;

              setQueue((prev) => {
                const manualItems = prev.filter((q) => q?.isManualQueue && q.id !== track.id);
                const usedIds = new Set([track.id, ...manualItems.map((m) => m.id)]);
                const usedCores = new Set([
                  normalizeSongCoreTitle(track.title || ''),
                  ...manualItems.map((m) => normalizeSongCoreTitle(m.title || ''))
                ].filter(Boolean));

                const freshAuto = [];
                for (const t of baseList) {
                  if (!t?.id || usedIds.has(t.id)) continue;
                  const core = normalizeSongCoreTitle(t.title || '');
                  if (core && usedCores.has(core)) continue;
                  usedIds.add(t.id);
                  if (core) usedCores.add(core);
                  freshAuto.push({ ...t, isAutoRadio: true, isManualQueue: false });
                  if (freshAuto.length >= 15) break;
                }
                const finalQueue = [...manualItems, ...freshAuto];
                const nextFirst = finalQueue[0];
                if (nextFirst?.id && !prewarmedIdsRef.current.has(nextFirst.id)) {
                  prewarmedIdsRef.current.add(nextFirst.id);
                  warmAudioStream(nextFirst, '', '', { primeBytes: true });
                }
                return finalQueue;
              });
            })
            .catch(() => {});
        }, 1200);
      }
    }

    // Immediately seed duration from track object if finite & positive
    if (track.duration && Number.isFinite(track.duration) && track.duration > 0) {
      setDuration(track.duration);
    }

    // Record into Listening History and update User Analytics (SimpMusic Style)
    try {
      const activeVibe = isKaraokeMode ? 'Karaoke Mode' : 'Studio Clean';
      recordTrackPlay(track, activeVibe);
    } catch (e) {}

    // Save to recently played in localStorage for backwards compatibility
    try {
      const stored = localStorage.getItem('as_music_recently_played');
      const list = stored ? JSON.parse(stored) : [];
      const updated = [track, ...list.filter(t => t.id !== track.id)].slice(0, 25);
      localStorage.setItem('as_music_recently_played', JSON.stringify(updated));
    } catch (e) {}

    // Add to played history & auto-cache frequent tracks (playCount >= 2) in IndexedDB
    playedHistoryIdsRef.current = [...new Set([...playedHistoryIdsRef.current, track.id])].slice(-40);
    if (track?.id && !String(track.id).startsWith('local-')) {
      try {
        const rawCounts = localStorage.getItem('masakali_play_counts_v1');
        const counts = rawCounts ? JSON.parse(rawCounts) : {};
        const nextCount = Number(counts[track.id] || 0) + 1;
        counts[track.id] = nextCount;
        localStorage.setItem('masakali_play_counts_v1', JSON.stringify(counts));
        if (nextCount >= 2 && !cachedTrackIds.includes(track.id) && (track.directAudioUrl || track.streamUrl || track.audioUrl)) {
          setTimeout(() => handleSaveOffline(track), 2500);
        }
      } catch (_) {}

      // Defer SponsorBlock fetch so it never competes with audio startup bandwidth
      sponsorSegmentsRef.current = [];
      skippedSponsorKeysRef.current.clear();
      setTimeout(() => {
        if (playbackSeqRef.current !== myPlaybackSeq || currentTrackRef.current?.id !== track.id) return;
        fetchSponsorSegments(track.id)
          .then((segs) => {
            if (playbackSeqRef.current === myPlaybackSeq && Array.isArray(segs) && segs.length > 0) {
              sponsorSegmentsRef.current = segs;
            }
          })
          .catch(() => {});
      }, 1500);
    }

    const resumeSec = typeof options?.resumeAt === 'number' && options.resumeAt > 1 ? options.resumeAt : 0;
    const isLocalBlob = Boolean(track.audioUrl && track.audioUrl.startsWith('blob:'));
    const cachedDirect = getCachedResolvedAudio(track.id)?.url;
    const rawDirect = track.streamUrl || track.previewUrl || track.directAudioUrl || cachedDirect || (!isYouTubeId(track.id) ? track.audioUrl : null);
    const instantDirectUrl = isLocalBlob ? track.audioUrl : rawDirect;

    // If this is a YouTube track without a direct HTML5 audio URL yet, resolve JioSaavn/Piped/Invidious/Audius direct audio FIRST
    // because HTML5 <audio> keeps playing in background & with screen OFF (YouTube IFrame pauses when screen turns off).
    if (!instantDirectUrl && isYouTubeId(track.id) && !isLocalBlob) {
      userPausedRef.current = false;
      shouldAutoPlayRef.current = true;
      setIsPlaying(true);
      setIsBuffering(true);
      setCurrentTime(0);

      // Unlock <audio> ONLY ONCE per session during a mobile user tap to avoid pop/click glitches between songs
      const myPrimeSeq = ++primeSeqRef.current;
      if (audioRef.current && !audioUnlockedRef.current) {
        try {
          isSwitchingTrackRef.current = true;
          isPrimingSilentRef.current = true;
          audioRef.current.removeAttribute('crossorigin');
          audioRef.current.src = SILENT_WAV_DATA_URI;
          audioRef.current.play().then(() => { audioUnlockedRef.current = true; }).catch(() => {});
          setTimeout(() => { isSwitchingTrackRef.current = false; }, 120);
        } catch (_) {}
      }

      Promise.race([
        resolvePlayableAudio(track).then((res) => res?.url || null),
        new Promise((resolve) => setTimeout(() => resolve(null), 6500))
      ])
        .then((directUrl) => {
          if (primeSeqRef.current === myPrimeSeq) {
            isPrimingSilentRef.current = false;
          }
          if (playbackSeqRef.current !== myPlaybackSeq || currentTrackRef.current?.id !== track.id) return;
          if (directUrl && audioRef.current) {
            const updatedTrack = { ...track, directAudioUrl: directUrl };
            currentTrackRef.current = updatedTrack;
            setActiveTrackState((prev) => (prev?.id === track.id ? updatedTrack : prev));
            activeEngineModeRef.current = 'html5';
            if (ytPlayerRef.current && typeof ytPlayerRef.current.stopVideo === 'function') {
              try { ytPlayerRef.current.stopVideo(); } catch (_) {}
            }
            isSwitchingTrackRef.current = true;
            try { audioRef.current.pause(); } catch (_) {}
            setTimeout(() => { isSwitchingTrackRef.current = false; }, 120);
            configureCorsForAudio(directUrl);
            audioRef.current.preload = 'auto';
            audioRef.current.volume = isMutedRef.current ? 0 : volumeRef.current;
            audioRef.current.preservesPitch = true;
            attemptedStreamUrlsRef.current.add(normalizeAbsUrl(directUrl));
            audioRef.current.src = directUrl;
            audioRef.current.load();
            if (resumeSec > 0) {
              pendingSeekRef.current = resumeSec;
            }
            audioRef.current.play()
              .then(() => {
                if (playbackSeqRef.current !== myPlaybackSeq) return;
                setIsPlaying(true);
                setIsBuffering(false);
              })
              .catch(() => {
                if (playbackSeqRef.current !== myPlaybackSeq) return;
                playWithYouTubeIframe(track.id, resumeSec);
              });
          } else {
            playWithYouTubeIframe(track.id, resumeSec);
          }
        })
        .catch(() => {
          if (primeSeqRef.current === myPrimeSeq) {
            isPrimingSilentRef.current = false;
          }
          if (playbackSeqRef.current === myPlaybackSeq && currentTrackRef.current?.id === track.id) {
            playWithYouTubeIframe(track.id, resumeSec);
          }
        });
      return;
    }

    isPrimingSilentRef.current = false;

    // Secondary/Direct Engine: HTML5 <audio> for direct CDN streams (JioSaavn / Audius / local MP3)
    activeEngineModeRef.current = 'html5';
    if (ytPlayerRef.current && typeof ytPlayerRef.current.stopVideo === 'function') {
      try { ytPlayerRef.current.stopVideo(); } catch (_) {}
    }

    if (audioRef.current) {
      // Zero-Latency Switch: immediately pause previous stream and reset head
      isSwitchingTrackRef.current = true;
      try {
        audioRef.current.pause();
      } catch (_) {}
      setTimeout(() => { isSwitchingTrackRef.current = false; }, 120);

      setCurrentTime(0);
      userPausedRef.current = false;
      shouldAutoPlayRef.current = true;
      setIsPlaying(true);    // Instant optimistic visual feedback
      setIsBuffering(true);  // Smart micro-spinner until audio starts flowing

      if (stallWatchdogRef.current) {
        clearTimeout(stallWatchdogRef.current);
        stallWatchdogRef.current = null;
      }

      // Use CORS anonymous when Web Audio DSP is active on CORS-safe streams, otherwise native
      const targetAudioUrl = instantDirectUrl || track.audioUrl || track.directAudioUrl || '';
      configureCorsForAudio(targetAudioUrl);
      audioRef.current.preload = 'auto';
      audioRef.current.preservesPitch = true;

      if (targetAudioUrl) {
        attemptedStreamUrlsRef.current.add(normalizeAbsUrl(targetAudioUrl));
      }

      audioRef.current.src = targetAudioUrl;
      audioRef.current.load();

      const targetVol = isMutedRef.current ? 0 : volumeRef.current;
      audioRef.current.volume = targetVol;

      if (resumeSec > 0) {
        pendingSeekRef.current = resumeSec;
      }
      audioRef.current.play()
        .then(() => {
          setIsPlaying(true);
          setIsBuffering(false);
        })
        .catch((err) => {
          console.warn('Play error for track:', track.title, err.message);
          if (err.name === 'NotAllowedError') {
            shouldAutoPlayRef.current = false;
            setIsPlaying(false);
            setIsBuffering(false);
            showToast('Tap play to start audio');
            return;
          }
          setIsBuffering(false);
          if (err.name !== 'AbortError') {
            shouldAutoPlayRef.current = false;
            setIsPlaying(false);
          }
        });
    }
  }, [cancelCrossfade, normalizeAbsUrl, playWithYouTubeIframe, isYouTubeId, showToast]);

  // Proactive Auto-Mix Queue Filler: keeps Up-Next populated ahead of time
  const isFetchingAutoMixRef = useRef(false);
  const autoQueueSeedIdRef = useRef(null);
  const songsSinceDiscoveryRef = useRef(0);
  const trendingCacheRef = useRef([]);

  const getShuffledOfflineFallback = useCallback((excludeId) => {
    const pool = [];
    const seen = new Set([...(excludeId ? [excludeId] : []), ...playedHistoryIdsRef.current]);
    const seenCores = new Set();
    const addCandidate = (t) => {
      if (!t || !t.id || seen.has(t.id) || String(t.id).startsWith('local-')) return;
      const core = normalizeSongCoreTitle(t.title || '');
      if (core && seenCores.has(core)) return;
      seen.add(t.id);
      if (core) seenCores.add(core);
      pool.push({ ...t, isAutoRadio: true });
    };

    try {
      const recentRaw = localStorage.getItem('as_music_recently_played');
      if (recentRaw) JSON.parse(recentRaw).forEach(addCandidate);
    } catch (_) {}
    try {
      const histRaw = localStorage.getItem('as_music_history');
      if (histRaw) JSON.parse(histRaw).forEach(addCandidate);
    } catch (_) {}
    tracks.forEach(addCandidate);
    trendingCacheRef.current.forEach(addCandidate);

    // Fisher-Yates shuffle
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    return pool.slice(0, 15);
  }, [tracks]);

  const buildSmartMix = useCallback(async (baseTrack) => {
    try {
      const queueIds = queue.map((q) => q.id);
      const ranked = await fetchZeroCostRecommendations(baseTrack, [...playedHistoryIdsRef.current, ...queueIds], 15);
      if (Array.isArray(ranked) && ranked.length > 0) {
        return ranked;
      }
    } catch (_) {}

    const fallbackPool = getShuffledOfflineFallback(baseTrack?.id);
    return scoreAndRankCandidates(fallbackPool, baseTrack, playedHistoryIdsRef.current, 12);
  }, [queue, getShuffledOfflineFallback]);

  const ensureAutoMixQueue = useCallback(async (seedTrack = null) => {
    const baseTrack = seedTrack || (queue.length > 0 ? queue[queue.length - 1] : currentTrack);
    if (!autoPlayRadio || !baseTrack || isFetchingAutoMixRef.current) return;
    if (queue.length > 4) return;

    isFetchingAutoMixRef.current = true;
    try {
      const ranked = await buildSmartMix(baseTrack);
      const candidates = ranked.length > 0 ? ranked : getShuffledOfflineFallback(currentTrack?.id);

      if (candidates.length > 0) {
        setQueue((prev) => {
          const existingIds = new Set(prev.map((q) => q.id));
          if (currentTrack?.id) existingIds.add(currentTrack.id);
          const fresh = candidates
            .filter((t) => t && t.id && !existingIds.has(t.id))
            .map((t) => ({ ...t, isAutoRadio: true }));
          return [...prev, ...fresh.slice(0, 15)];
        });
      }
    } catch (e) {
      console.warn('Auto-Mix queue fill error:', e.message);
      const fallback = getShuffledOfflineFallback(currentTrack?.id);
      if (fallback.length > 0) {
        setQueue((prev) => {
          const existingIds = new Set(prev.map((q) => q.id));
          return [...prev, ...fallback.filter((t) => !existingIds.has(t.id))];
        });
      }
    } finally {
      isFetchingAutoMixRef.current = false;
    }
  }, [autoPlayRadio, currentTrack, queue, buildSmartMix, getShuffledOfflineFallback]);

  // Next Track with Smart Auto-Mix Support & Rapid-Click Race Guard
  const handleNextTrack = useCallback(async () => {
    cancelCrossfade();
    const myNextSeq = ++nextTrackSeqRef.current;
    const activeTrack = currentTrackRef.current;
    const activeQueue = queueRef.current || [];
    const activeTracks = tracksRef.current || [];
    const activeIdx = currentTrackIndexRef.current || 0;
    const elapsed = currentTimeRef.current || 0;

    let skipRes = { earlySkip: false, midSkip: false, primaryArtist: '', moods: [], shouldPivot: false, droppedArtist: '' };
    if (activeTrack && elapsed > 0.5) {
      skipRes = recordQueueSkippedSignal(activeTrack, elapsed);
      if (elapsed < 15) {
        recordEarlySkip(activeTrack, elapsed);
        recordSessionSkip(activeTrack, elapsed);
      }
    }

    // Real-Time Skip Pivot: if user skipped 2 tracks consecutively, flush auto-queue & rebuild from likedTracks + trending
    if (skipRes?.shouldPivot && autoPlayRadioRef.current) {
      const manualItems = activeQueue.filter((q) => q?.isManualQueue);
      const pivoted = await rebuildQueueOnSkipPivot(skipRes.droppedArtist, manualItems, 10).catch(() => []);
      if (nextTrackSeqRef.current !== myNextSeq) return;
      if (pivoted.length > 0) {
        const nextPick = manualItems[0] || pivoted[0];
        const nextRemaining = manualItems.length > 0
          ? [...manualItems.slice(1), ...pivoted]
          : pivoted.slice(1);
        setQueue(nextRemaining);
        playTrack(nextPick, null, { isAutoAdvance: true });
        return;
      }
    }

    // 1. Pop from user Queue (and on <15s early skip, immediately purge skipped artist/mood & refill from positive taste)
    if (activeQueue.length > 0) {
      const positiveAnchor = getTopTasteProfile().lastPositiveTrack;
      const filteredQueue = skipRes.earlySkip
        ? reRankQueue(activeQueue, positiveAnchor || activeQueue[0], skipRes)
        : activeQueue;

      if (filteredQueue.length > 0) {
        const nextQueueTrack = filteredQueue[0];
        const remaining = filteredQueue.slice(1);
        songsSinceDiscoveryRef.current = nextQueueTrack.isDiscoveryPick ? 0 : (songsSinceDiscoveryRef.current + 1) % 4;
        setQueue(remaining);
        playTrack(nextQueueTrack, null, { isAutoAdvance: true });

        // Silently replenish Up-Next queue if early skip purged several tracks
        if (skipRes.earlySkip && remaining.length < 5 && autoPlayRadioRef.current && (positiveAnchor || nextQueueTrack)) {
          const seed = positiveAnchor || nextQueueTrack;
          const excludeIds = [...playedHistoryIdsRef.current, nextQueueTrack.id, ...remaining.map((t) => t.id)];
          fetchZeroCostRecommendations(seed, excludeIds, 12)
            .then((fresh) => {
              if (!Array.isArray(fresh) || fresh.length === 0) return;
              const existingIds = new Set([nextQueueTrack.id, ...remaining.map((t) => t.id)]);
              const additions = fresh.filter((t) => t?.id && !existingIds.has(t.id)).map((t) => ({ ...t, isAutoRadio: true }));
              if (additions.length > 0) {
                setQueue((prev) => reRankQueue([...prev, ...additions], seed));
              }
            })
            .catch(() => {});
        }
        return;
      }
    }

    // 2. If queue is empty and autoPlayRadio is ON: fetch next vibe-matched song dynamically!
    if (autoPlayRadioRef.current && activeTrack) {
      const positiveSeed = skipRes.earlySkip ? (getTopTasteProfile().lastPositiveTrack || activeTrack) : activeTrack;
      showToast('∞ Auto-Mix: Finding next vibe-matched track...');
      try {
        const ranked = await buildSmartMix(positiveSeed);
        if (nextTrackSeqRef.current !== myNextSeq) return;
        const pool = ranked.length > 0 ? ranked : getShuffledOfflineFallback(positiveSeed?.id);
        const candidate = pool[0];

        if (candidate) {
          songsSinceDiscoveryRef.current = candidate.isDiscoveryPick ? 0 : (songsSinceDiscoveryRef.current + 1) % 4;
          const nextInLine = pool.slice(1, 15).map((t) => ({ ...t, isAutoRadio: true }));
          if (nextInLine.length > 0) {
            setQueue((prev) => [...prev, ...nextInLine]);
          }
          playTrack(candidate, null, { isAutoAdvance: true });
          showToast(`∞ Auto-Mix: Playing "${candidate.title}"`);
          return;
        }
      } catch (err) {
        console.warn('Auto-Mix next track error:', err.message);
      }
    }

    // 3. Fallback: cycle tracks or shuffle
    if (activeTracks.length === 0) return;
    let nextIndex;
    if (isShuffle) {
      nextIndex = Math.floor(Math.random() * activeTracks.length);
    } else {
      nextIndex = (activeIdx + 1) % activeTracks.length;
    }
    playTrack(activeTracks[nextIndex], nextIndex, { isAutoAdvance: true });
  }, [cancelCrossfade, isShuffle, playTrack, showToast, buildSmartMix, getShuffledOfflineFallback]);

  // Handle Track Completion with Smart Related Auto-Play & Full-Listen Affinity (+5)
  const handleTrackEnded = useCallback(async () => {
    const myEndSeq = playbackSeqRef.current;
    if (endedForSeqRef.current === myEndSeq) return;
    endedForSeqRef.current = myEndSeq;
    setEngineState('ended');
    cancelCrossfade();
    const activeTrack = currentTrackRef.current;
    const activeQueue = queueRef.current || [];
    const activeTracks = tracksRef.current || [];

    // Record +5 artist affinity for a full listen + RL completion reward
    if (activeTrack) {
      recordFullListen(activeTrack);
      if (activeTrack.id && !rewarded75RecordedRef.current.has(activeTrack.id)) {
        rewarded75RecordedRef.current.add(activeTrack.id);
        recordSessionReward(activeTrack);
        recordQueueCompletedSignal(activeTrack);
      }
      uninterruptedSongsRef.current += 1;
      if (uninterruptedSongsRef.current >= 5) {
        maybeTriggerSupportToast(showToast);
      }
    }

    if (sleepTimerSettingRef.current === 'end_of_track') {
      triggerSleepTimerComplete('Sleep timer: Song finished — music paused');
      return;
    }

    if (repeatModeRef.current === 'one') {
      if (activeEngineModeRef.current === 'youtube' && ytPlayerRef.current) {
        try {
          ytPlayerRef.current.seekTo(0, true);
          ytPlayerRef.current.playVideo();
        } catch (_) {}
        return;
      }
      if (audioRef.current) {
        audioRef.current.currentTime = 0;
        audioRef.current.play().catch(() => {});
        return;
      }
    }

    // Next item in Queue (attach cached/preloaded direct URL for instant 0-buffer switch!)
    if (activeQueue.length > 0) {
      const nextQueueTrack = activeQueue[0];
      const cachedUrl =
        nextQueueTrack.directAudioUrl ||
        nextQueueTrack.streamUrl ||
        (preloadedTrackIdRef.current === nextQueueTrack.id ? preloadedUrlRef.current : '') ||
        getCachedResolvedAudio(nextQueueTrack.id)?.url ||
        '';
      const readyTrack = cachedUrl ? { ...nextQueueTrack, directAudioUrl: cachedUrl } : nextQueueTrack;
      songsSinceDiscoveryRef.current = nextQueueTrack.isDiscoveryPick ? 0 : (songsSinceDiscoveryRef.current + 1) % 4;
      setQueue((prev) => prev.slice(1));
      playTrack(readyTrack, null, { isAutoAdvance: true });
      return;
    }

    // Smart Related Auto-Play (fetches vibe-matched ranked tracks)
    if (autoPlayRadioRef.current && activeTrack) {
      showToast('Finding next song...');
      try {
        const ranked = await buildSmartMix(activeTrack);
        // Never overwrite a newer track selection if the user clicked something while fetching
        if (playbackSeqRef.current !== myEndSeq) return;
        const pool = ranked.length > 0 ? ranked : getShuffledOfflineFallback(activeTrack?.id);
        const candidate = pool[0];

        if (candidate) {
          songsSinceDiscoveryRef.current = candidate.isDiscoveryPick ? 0 : (songsSinceDiscoveryRef.current + 1) % 4;
          const nextInLine = pool.slice(1, 15).map((t) => ({ ...t, isAutoRadio: true }));
          if (nextInLine.length > 0) {
            setQueue((prev) => [...prev, ...nextInLine]);
          }
          playTrack(candidate, null, { isAutoAdvance: true });
          showToast(`∞ Auto-Mix: "${candidate.title}"`);
          return;
        }
      } catch (err) {
        console.warn('Auto-Play fetch error:', err.message);
      }

      if (playbackSeqRef.current !== myEndSeq) return;
      // Fallback: local unplayed track
      const remainingTracks = activeTracks.filter((t) => t.id !== activeTrack.id && !playedHistoryIdsRef.current.includes(t.id));
      const fallbackTrack = remainingTracks.length > 0 ? remainingTracks[0] : activeTracks[0];
      if (fallbackTrack) {
        playTrack(fallbackTrack, null, { isAutoAdvance: true });
        return;
      }
    }

    if (repeatModeRef.current === 'off' && !autoPlayRadioRef.current && activeTracks.length <= 1) {
      setIsPlaying(false);
      shouldAutoPlayRef.current = false;
      return;
    }

    handleNextTrack();
  }, [cancelCrossfade, clearSleepTimer, showToast, playTrack, handleNextTrack, buildSmartMix, getShuffledOfflineFallback]);

  useEffect(() => {
    handleTrackEndedRef.current = handleTrackEnded;
    handleNextTrackRef.current = handleNextTrack;
    playTrackRef.current = playTrack;
  }, [handleTrackEnded, handleNextTrack, playTrack]);

  // Audio Event Listeners with Preload & Smart Buffering Tracker
  useEffect(() => {
    if (!audioRef.current) {
      audioRef.current = getGlobalAudioElement();
    }
    if (audioRef.current) {
      audioRef.current.playsInline = true;
      audioRef.current.setAttribute('playsinline', 'true');
      audioRef.current.setAttribute('webkit-playsinline', 'true');
      audioRef.current.preload = 'auto';
    }

    const audio = audioRef.current;
    audio.preload = 'auto';

    const handleTimeUpdate = async () => {
      if (isPrimingSilentRef.current || audio.src.startsWith('data:audio/wav')) return;
      const nowMs = Date.now();
      if (!document.hidden && nowMs - lastBgTimeUpdateRef.current >= 250) {
        lastBgTimeUpdateRef.current = nowMs;
        setCurrentTime(audio.currentTime);
        if (audio.duration && Number.isFinite(audio.duration) && audio.duration > 0) {
          setDuration((prev) => (prev > 0 && Math.abs(prev - audio.duration) < 1 ? prev : audio.duration));
        }
      }

      // SponsorBlock non-music intro/outro auto-skipper
      if (sponsorSegmentsRef.current.length > 0 && audio.currentTime >= 0) {
        const t = audio.currentTime;
        const hit = sponsorSegmentsRef.current.find(
          (seg) => t >= seg.start && t < seg.end - 0.5 && !skippedSponsorKeysRef.current.has(`${seg.start}-${seg.end}`)
        );
        if (hit) {
          skippedSponsorKeysRef.current.add(`${hit.start}-${hit.end}`);
          audio.currentTime = hit.end;
          showToast(`Skipped ${hit.category.replace('_', ' ')}`);
          return;
        }
      }

      if (audio.currentTime > 0.3) {
        consecutiveErrorsRef.current = 0;
        if (stallWatchdogRef.current) {
          clearTimeout(stallWatchdogRef.current);
          stallWatchdogRef.current = null;
        }
      }

      // Throttle Lock-Screen Position State updates (2s foreground, 5s background) to save battery
      const posThrottleMs = document.hidden ? 5000 : 2000;
      if (
        'mediaSession' in navigator &&
        navigator.mediaSession.setPositionState &&
        Number.isFinite(audio.duration) &&
        audio.duration > 0 &&
        nowMs - lastPositionStateAtRef.current >= posThrottleMs
      ) {
        lastPositionStateAtRef.current = nowMs;
        try {
          navigator.mediaSession.setPositionState({
            duration: audio.duration,
            playbackRate: audio.playbackRate || 1,
            position: Math.min(Math.max(0, audio.currentTime || 0), audio.duration)
          });
        } catch (_) {}
      }

      // Background Stream Pre-Warming at 80% Playback for seamless 0ms transition
      const activeTrack = currentTrackRef.current;
      const activeQueue = queueRef.current || [];
      const activeTracks = tracksRef.current || [];
      const activeIdx = currentTrackIndexRef.current || 0;
      const effDur = (audio.duration && Number.isFinite(audio.duration) && audio.duration > 0)
        ? audio.duration
        : (activeTrack?.duration || 180);

      if (effDur > 0 && audio.currentTime / effDur >= 0.4 && activeTrack?.id && !affinity40RecordedRef.current.has(activeTrack.id)) {
        affinity40RecordedRef.current.add(activeTrack.id);
        recordArtistAffinity(activeTrack, 5);
      }

      if (effDur > 0 && audio.currentTime / effDur >= 0.65 && activeTrack?.id && !rewarded75RecordedRef.current.has(activeTrack.id)) {
        rewarded75RecordedRef.current.add(activeTrack.id);
        recordSessionReward(activeTrack);
        recordQueueCompletedSignal(activeTrack, audio.currentTime / effDur);
        setQueue((prev) => reRankQueue(prev, activeTrack));
      }

      if (effDur > 0 && (audio.currentTime / effDur >= 0.55 || effDur - audio.currentTime <= 45)) {
        const nextCandidate = activeQueue.length > 0
          ? activeQueue[0]
          : (activeTracks.length > 0 ? activeTracks[(activeIdx + 1) % activeTracks.length] : null);
        if (nextCandidate?.id) {
          if (!prewarmedIdsRef.current.has(nextCandidate.id)) {
            prewarmedIdsRef.current.add(nextCandidate.id);
            warmAudioStream(nextCandidate, '', '', { primeBytes: true });
          }
          // Preload decoded initial audio frames into hidden <audio> element for zero-buffer switch
          if (preloadedTrackIdRef.current !== nextCandidate.id) {
            preloadNextTrackAudio(nextCandidate);
          }
        }
      }

      // Keep volume steady on native hardware <audio> (no timeupdate volume stepping)
    };

    const startStallRecovery = (evt) => {
      setIsBuffering(true);
      setEngineState(evt?.type === 'stalled' ? 'stalled' : 'waiting');
      if (stallWatchdogRef.current) return;
      const mySeq = playbackSeqRef.current;
      stallWatchdogRef.current = setTimeout(async () => {
        stallWatchdogRef.current = null;
        if (playbackSeqRef.current !== mySeq) return;
        const activeTrack = currentTrackRef.current;
        if (activeEngineModeRef.current !== 'html5' || !shouldAutoPlayRef.current || !audioRef.current) return;
        // Never interrupt a stream that already resumed playing or buffered enough data
        if (!audioRef.current.paused && audioRef.current.readyState >= 3) {
          setIsBuffering(false);
          setEngineState('playing');
          return;
        }
        // Controlled retry limit (max 2 recovery attempts per track, never infinite loops)
        if (stallRecoveryCountRef.current >= 2) {
          shouldAutoPlayRef.current = false;
          setIsPlaying(false);
          setIsBuffering(false);
          setEngineState('error');
          if (isUserSelectedRef.current) {
            showToast('Network too slow. Tap play to retry.');
          }
          return;
        }
        stallRecoveryCountRef.current += 1;

        const backupUrl = activeTrack?.directAudioUrl || activeTrack?.fallbackUrl;
        const absBackup = backupUrl ? normalizeAbsUrl(backupUrl) : '';
        if (backupUrl && absBackup && audioRef.current.src !== absBackup && !attemptedStreamUrlsRef.current.has(absBackup)) {
          attemptedStreamUrlsRef.current.add(absBackup);
          const resumeAt = audioRef.current.currentTime || 0;
          console.warn('[audioEngine] Stream stalled >7.5s, switching silently to backup URL');
          if (resumeAt > 0.5) pendingSeekRef.current = resumeAt;
          configureCorsForAudio(backupUrl);
          audioRef.current.preload = 'auto';
          audioRef.current.src = backupUrl;
          audioRef.current.load();
          audioRef.current.play().catch(() => {});
          return;
        }
        if (activeTrack?.id) {
        invalidateCachedAudio(activeTrack.id);
        if (preloadedTrackIdRef.current === activeTrack.id) {
          preloadedTrackIdRef.current = null;
          preloadedUrlRef.current = '';
        }
      }
        if (activeTrack?.id && !titleFallbackAttemptedRef.current.has(activeTrack.id) && activeTrack.title) {
          titleFallbackAttemptedRef.current.add(activeTrack.id);
          const alt = await resolvePlayableAudio(activeTrack, { forceFallback: true });
          if (playbackSeqRef.current !== mySeq || currentTrackRef.current?.id !== activeTrack.id) return;
          // Re-check after async resolve: if playback resumed meanwhile, do NOT replace the stream
          if (audioRef.current && !audioRef.current.paused && audioRef.current.readyState >= 3) {
            setIsBuffering(false);
            setEngineState('playing');
            return;
          }
          if (alt?.url && audioRef.current) {
            const absAlt = normalizeAbsUrl(alt.url);
            if (!attemptedStreamUrlsRef.current.has(absAlt)) {
              attemptedStreamUrlsRef.current.add(absAlt);
              const resumeAt = audioRef.current.currentTime || 0;
              if (resumeAt > 0.5) pendingSeekRef.current = resumeAt;
              configureCorsForAudio(alt.url);
              audioRef.current.src = alt.url;
              audioRef.current.load();
              audioRef.current.play().catch(() => {});
              return;
            }
          }
        }
        if (playbackSeqRef.current !== mySeq) return;
        if (isYouTubeId(activeTrack?.id)) {
          playWithYouTubeIframe(activeTrack.id, audioRef.current.currentTime || 0);
          return;
        }
        // NEVER silently skip a song the user explicitly selected
        shouldAutoPlayRef.current = false;
        setIsPlaying(false);
        setIsBuffering(false);
        setEngineState('error');
        if (audioRef.current) audioRef.current.pause();
        if (isUserSelectedRef.current) {
          showToast('Stream timed out. Tap play to retry.');
          return;
        }
        console.warn('[audioEngine] Auto-advance track stalled and fallback failed; skipping:', activeTrack?.title);
        if (consecutiveErrorsRef.current < 5) {
          consecutiveErrorsRef.current += 1;
          if (autoSkipTimerRef.current) clearTimeout(autoSkipTimerRef.current);
          autoSkipTimerRef.current = setTimeout(() => {
            if (playbackSeqRef.current === mySeq && !isUserSelectedRef.current) {
              handleNextTrackRef.current?.();
            }
          }, 450);
        }
      }, 7500);
    };
    const clearStallRecovery = () => {
      if (stallWatchdogRef.current) {
        clearTimeout(stallWatchdogRef.current);
        stallWatchdogRef.current = null;
      }
    };

    const handleWaiting = startStallRecovery;
    const handleStalled = startStallRecovery;
    const handlePlaying = () => {
      audioUnlockedRef.current = true;
      isSwitchingTrackRef.current = false;
      setIsBuffering(false);
      setIsPlaying(true);
      setEngineState('playing');
      consecutiveErrorsRef.current = 0;
      stallRecoveryCountRef.current = 0;
      clearStallRecovery();
      if (isWebAudioInitializedRef.current && audioCtxRef.current?.state === 'suspended') {
        audioCtxRef.current.resume().catch(() => {});
      }
      const activeTrack = currentTrackRef.current;
      if (activeTrack?.id) {
        saveImmediateHistory(activeTrack);
      }
      if ('mediaSession' in navigator && activeTrack) {
        syncMediaSessionMetadataRef.current?.(activeTrack);
        try { navigator.mediaSession.playbackState = 'playing'; } catch (_) {}
      }
    };
    const forceAutoPlayOnReady = () => {
      setIsBuffering(false);
      clearStallRecovery();
      if (playbackStateRef.current === 'loading' || playbackStateRef.current === 'waiting' || playbackStateRef.current === 'stalled') {
        setEngineState('canplay');
      }
      if (pendingSeekRef.current !== null && audio.readyState >= 1) {
        const targetSeek = pendingSeekRef.current;
        pendingSeekRef.current = null;
        try {
          audio.currentTime = targetSeek;
          setCurrentTime(targetSeek);
        } catch (_) {}
      }
      if (shouldAutoPlayRef.current && audio.paused) {
        audio.play().catch(() => {});
      }
    };
    const handleCanPlay = forceAutoPlayOnReady;
    const handleLoadedData = forceAutoPlayOnReady;
    const handlePause = () => {
      if (isPrimingSilentRef.current || isSwitchingTrackRef.current || audio.src.startsWith('data:audio/wav')) return;
      setIsBuffering(false);
      clearStallRecovery();
      if (activeEngineModeRef.current !== 'html5') return;
      // Ignore pause fired right at natural track end (handleTrackEnded handles transition)
      if (audio.ended) return;

      // Yield immediately to OS audio-focus interruptions (phone calls, Reels, YouTube, other media apps)
      // and cancel any active crossfade while preserving current track & playback position.
      cancelCrossfade();
      shouldAutoPlayRef.current = false;
      setIsPlaying(false);
      setEngineState('paused');
      if ('mediaSession' in navigator) {
        try { navigator.mediaSession.playbackState = 'paused'; } catch (_) {}
      }
    };

    const handleLoadedMetadata = () => {
      const activeTrack = currentTrackRef.current;
      if (audio.duration && Number.isFinite(audio.duration) && audio.duration > 0) {
        setDuration(audio.duration);
      } else if (activeTrack?.duration && Number.isFinite(activeTrack.duration) && activeTrack.duration > 0) {
        setDuration(activeTrack.duration);
      }
      if ('mediaSession' in navigator && navigator.mediaSession.setPositionState && Number.isFinite(audio.duration) && audio.duration > 0) {
        try {
          navigator.mediaSession.setPositionState({
            duration: audio.duration,
            playbackRate: audio.playbackRate || 1,
            position: Math.min(Math.max(0, audio.currentTime || 0), audio.duration)
          });
        } catch (_) {}
      }
    };

    const handleDurationChange = () => {
      if (audio.duration && Number.isFinite(audio.duration) && audio.duration > 0) {
        setDuration(audio.duration);
      }
    };

    const handleError = async () => {
      if (isPrimingSilentRef.current || audio.src.startsWith('data:audio/wav')) return;
      const mySeq = playbackSeqRef.current;
      setIsBuffering(false);
      const mediaErr = audioRef.current?.error;
      const activeTrack = currentTrackRef.current;
      console.warn('Audio playback error encountered:', mediaErr?.code, mediaErr?.message);

      // If crossOrigin restriction blocked playback (MEDIA_ERR_SRC_NOT_SUPPORTED code 4),
      // remember URL as non-CORS and retry immediately without crossOrigin attribute
      if (audio.hasAttribute('crossorigin')) {
        if (audio.src) nonCorsUrlsRef.current.add(normalizeAbsUrl(audio.src));
        console.warn('CORS / crossOrigin restriction detected. Retrying without crossOrigin attribute...');
        audio.removeAttribute('crossorigin');
        audio.load();
        if (shouldAutoPlayRef.current && playbackSeqRef.current === mySeq) {
          audio.play().catch((playErr) => console.warn('Retry without crossOrigin failed:', playErr.message));
        }
        return;
      }

      const backupUrl = activeTrack?.directAudioUrl || activeTrack?.fallbackUrl;
      const absBackup = backupUrl ? normalizeAbsUrl(backupUrl) : '';
      if (backupUrl && absBackup && audio.src !== absBackup && !attemptedStreamUrlsRef.current.has(absBackup)) {
        attemptedStreamUrlsRef.current.add(absBackup);
        console.warn('[audioEngine] Stream error, retrying silently with backup URL');
        audio.removeAttribute('crossorigin');
        audio.src = backupUrl;
        audio.load();
        if (shouldAutoPlayRef.current && playbackSeqRef.current === mySeq) audio.play().catch(() => {});
        return;
      }

      if (activeEngineModeRef.current !== 'html5') return;
      if (activeTrack?.id) {
        invalidateCachedAudio(activeTrack.id);
        if (preloadedTrackIdRef.current === activeTrack.id) {
          preloadedTrackIdRef.current = null;
          preloadedUrlRef.current = '';
        }
      }

      // Silent secondary fallback via audioResolver (exact song match only)
      if (activeTrack?.id && !titleFallbackAttemptedRef.current.has(activeTrack.id) && activeTrack.title) {
        titleFallbackAttemptedRef.current.add(activeTrack.id);
        const alt = await resolvePlayableAudio(activeTrack, { forceFallback: true });
        if (playbackSeqRef.current !== mySeq || currentTrackRef.current?.id !== activeTrack.id) return;
        if (alt?.url && audioRef.current) {
          const absAlt = normalizeAbsUrl(alt.url);
          if (!attemptedStreamUrlsRef.current.has(absAlt)) {
            attemptedStreamUrlsRef.current.add(absAlt);
            audioRef.current.removeAttribute('crossorigin');
            audioRef.current.src = alt.url;
            audioRef.current.load();
            if (shouldAutoPlayRef.current) audioRef.current.play().catch(() => {});
            return;
          }
        }
      }

      if (playbackSeqRef.current !== mySeq) return;
      // Fall back to YouTube IFrame if track has a YouTube videoId
      if (isYouTubeId(activeTrack?.id)) {
        playWithYouTubeIframe(activeTrack.id, 0);
        return;
      }

      shouldAutoPlayRef.current = false;
      setIsPlaying(false);
      setIsBuffering(false);
      setEngineState('error');
      audio.pause();
      // NEVER silently skip a song the user explicitly selected
      if (isUserSelectedRef.current) {
        showToast('Could not load this song. Tap play to retry.');
        return;
      }
      console.warn('[audioEngine] Auto-advance stream failed; skipping in 450ms:', activeTrack?.title);
      if (consecutiveErrorsRef.current < 5) {
        consecutiveErrorsRef.current += 1;
        if (autoSkipTimerRef.current) clearTimeout(autoSkipTimerRef.current);
        autoSkipTimerRef.current = setTimeout(() => {
          if (playbackSeqRef.current === mySeq && !isUserSelectedRef.current) {
            handleNextTrackRef.current?.();
          }
        }, 450);
      }
    };

    const handleEndedSafe = () => {
      if (isPrimingSilentRef.current || isSwitchingTrackRef.current || audio.src.startsWith('data:audio/wav')) return;
      if (!audio.ended) return;
      const mySeq = playbackSeqRef.current;
      // Ignore duplicate ended events for the same track playback
      if (endedForSeqRef.current === mySeq) return;
      // Guard against premature/truncated stream 'ended' fired on network drop
      const cur = Number(audio.currentTime) || 0;
      const dur = Number(audio.duration) || 0;
      if (dur > 15 && cur < 3 && cur < dur - 3) {
        console.warn('[audioEngine] Ignoring premature ended event at', cur, 'of', dur);
        setEngineState('error');
        if (isUserSelectedRef.current) {
          showToast('Playback interrupted. Tap play to retry.');
        }
        return;
      }
      handleTrackEndedRef.current?.();
    };

    audio.addEventListener('timeupdate', handleTimeUpdate);
    audio.addEventListener('loadedmetadata', handleLoadedMetadata);
    audio.addEventListener('loadeddata', handleLoadedData);
    audio.addEventListener('durationchange', handleDurationChange);
    audio.addEventListener('ended', handleEndedSafe);
    audio.addEventListener('error', handleError);
    audio.addEventListener('waiting', handleWaiting);
    audio.addEventListener('stalled', handleStalled);
    audio.addEventListener('playing', handlePlaying);
    audio.addEventListener('canplay', handleCanPlay);
    audio.addEventListener('pause', handlePause);

    return () => {
      audio.removeEventListener('timeupdate', handleTimeUpdate);
      audio.removeEventListener('loadedmetadata', handleLoadedMetadata);
      audio.removeEventListener('loadeddata', handleLoadedData);
      audio.removeEventListener('durationchange', handleDurationChange);
      audio.removeEventListener('ended', handleEndedSafe);
      audio.removeEventListener('error', handleError);
      audio.removeEventListener('waiting', handleWaiting);
      audio.removeEventListener('stalled', handleStalled);
      audio.removeEventListener('playing', handlePlaying);
      audio.removeEventListener('canplay', handleCanPlay);
      audio.removeEventListener('pause', handlePause);
    };
  }, [showToast]);

  // Lazy-initialize Web Audio DSP when any Audio Studio effect is enabled, and sync parameters smoothly
  const hasActiveDsp =
    eqGains.some((g) => Math.abs(g) > 0.1) ||
    is8DActive ||
    isKaraokeMode ||
    isVolumeLeveler ||
    isCommuteMode;

  useEffect(() => {
    if (hasActiveDsp && !isWebAudioInitializedRef.current) {
      const ok = initWebAudio();
      if (!ok && audioRef.current?.src && !isCorsSafeStreamUrl(audioRef.current.src)) {
        showToast('Audio Studio effects require a direct or proxied stream');
        return;
      }
    }
    const ctx = audioCtxRef.current;
    if (!ctx || !isWebAudioInitializedRef.current) return;
    if (ctx.state === 'suspended' && isPlayingRef.current) {
      ctx.resume().catch(() => {});
    }

    const t = ctx.currentTime;
    const eqActive = eqGains.some((g) => Math.abs(g) > 0.1);

    if (preEqGainRef.current) {
      const safePreGain = (eqActive || isCommuteMode) ? computeSafePreEqGain(eqGains, isCommuteMode) : 1.0;
      preEqGainRef.current.gain.setTargetAtTime(safePreGain, t, 0.04);
    }
    if (bypassGainRef.current && dspChainGainRef.current) {
      bypassGainRef.current.gain.setTargetAtTime(hasActiveDsp ? 0.0 : 1.0, t, 0.04);
      dspChainGainRef.current.gain.setTargetAtTime(hasActiveDsp ? 1.0 : 0.0, t, 0.04);
    }

    biquadFiltersRef.current.forEach((filter, idx) => {
      if (!filter) return;
      let targetGain = Math.max(-12, Math.min(10, Number(eqGains[idx]) || 0));
      if (isCommuteMode && (idx === 5 || idx === 6 || idx === 7)) {
        targetGain = Math.min(10, targetGain + 4);
      }
      filter.gain.setTargetAtTime(targetGain, t, 0.04);
    });

    if (normalGainRef.current && karaokeGainRef.current) {
      normalGainRef.current.gain.setTargetAtTime(isKaraokeMode ? 0.0 : 1.0, t, 0.04);
      karaokeGainRef.current.gain.setTargetAtTime(isKaraokeMode ? 1.0 : 0.0, t, 0.04);
    }
    if (karaokeVocalCutRef.current) {
      karaokeVocalCutRef.current.gain.setTargetAtTime(isKaraokeMode ? -18.0 : 0.0, t, 0.04);
    }
    if (karaokeBassCompRef.current) {
      karaokeBassCompRef.current.gain.setTargetAtTime(isKaraokeMode ? 3.0 : 0.0, t, 0.04);
    }
    if (compressorRef.current) {
      const levelerOn = isVolumeLeveler || isCommuteMode;
      compressorRef.current.threshold.setTargetAtTime(levelerOn ? -20 : 0, t, 0.03);
      compressorRef.current.ratio.setTargetAtTime(levelerOn ? 4 : 1, t, 0.03);
    }
  }, [hasActiveDsp, eqGains, isKaraokeMode, isVolumeLeveler, isCommuteMode, initWebAudio, isCorsSafeStreamUrl, showToast]);

  // 8D Spatial Audio Smooth Orbit (throttled to ~22Hz audio pan, ~8Hz React UI state, pauses in background)
  useEffect(() => {
    const panner = pannerNodeRef.current;
    const ctx = audioCtxRef.current;
    if (!is8DActive) {
      setPanPosition(0);
      if (panner && ctx) {
        try {
          if (panner.pan) panner.pan.setTargetAtTime(0, ctx.currentTime, 0.05);
          else if (panner.setPosition) panner.setPosition(0, 0, 1);
        } catch (_) {}
      }
      return;
    }

    let lastUiSync = 0;
    const intervalId = setInterval(() => {
      if (document.hidden || !isPlayingRef.current || !pannerNodeRef.current || !audioCtxRef.current) return;
      panAngleRef.current = (panAngleRef.current + 0.06) % (Math.PI * 2);
      const panVal = Math.sin(panAngleRef.current);
      const t = audioCtxRef.current.currentTime;
      try {
        if (pannerNodeRef.current.pan) {
          // Continuous linear ramp eliminates stepped zipper/crackling noise on Bluetooth earphones
          pannerNodeRef.current.pan.cancelScheduledValues(t);
          pannerNodeRef.current.pan.setValueAtTime(pannerNodeRef.current.pan.value, t);
          pannerNodeRef.current.pan.linearRampToValueAtTime(panVal, t + 0.06);
        } else if (pannerNodeRef.current.setPosition) {
          pannerNodeRef.current.setPosition(panVal, 0, 1 - Math.abs(panVal) * 0.5);
        }
      } catch (_) {}
      const now = Date.now();
      if (now - lastUiSync >= 125) {
        lastUiSync = now;
        setPanPosition(panVal);
      }
    }, 60);

    return () => clearInterval(intervalId);
  }, [is8DActive]);

  // Synchronize playbackRate across HTML5 <audio> and YouTube IFrame
  useEffect(() => {
    const finalRate = playbackSpeed;
    if (audioRef.current) {
      audioRef.current.playbackRate = finalRate;
    }
    if (activeEngineModeRef.current === 'youtube' && ytPlayerRef.current && typeof ytPlayerRef.current.setPlaybackRate === 'function') {
      try { ytPlayerRef.current.setPlaybackRate(finalRate); } catch (_) {}
    }
  }, [playbackSpeed]);

  // Save Session State (last active track, queue, exact currentTime) for Pick-Up-Where-You-Left-Off
  const saveSessionSnapshot = useCallback((timeOverride = null) => {
    if (!currentTrack?.id || String(currentTrack.id).startsWith('local-')) return;
    try {
      const pos = typeof timeOverride === 'number' ? timeOverride : (audioRef.current?.currentTime ?? currentTimeRef.current ?? 0);
      localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify({
        track: currentTrack,
        queue: queue.slice(0, 12),
        currentTime: Math.floor(pos),
        savedAt: Date.now()
      }));
    } catch (_) {}
  }, [currentTrack, queue]);

  useEffect(() => {
    if (!isPlaying || !currentTrack?.id) return;
    let lastBgSaveAt = 0;
    const interval = setInterval(() => {
      recordListeningSeconds(5);
      const nowMs = Date.now();
      if (!document.hidden || nowMs - lastBgSaveAt >= 10000) {
        lastBgSaveAt = nowMs;
        saveSessionSnapshot();
      }
    }, 5000);
    return () => clearInterval(interval);
  }, [isPlaying, currentTrack?.id, saveSessionSnapshot]);

  useEffect(() => {
    if (!isPlaying && currentTrack?.id) {
      saveSessionSnapshot();
    }
  }, [isPlaying, currentTrack?.id, saveSessionSnapshot]);

  // Synchronize Master Volume and Mute directly on HTML5 <audio>
  useEffect(() => {
    const targetVol = isMuted ? 0 : volume;
    if (ytPlayerRef.current && typeof ytPlayerRef.current.setVolume === 'function') {
      try { ytPlayerRef.current.setVolume(Math.round(targetVol * 100)); } catch (_) {}
    }
    if (audioRef.current) {
      audioRef.current.volume = targetVol;
    }
  }, [volume, isMuted]);

  // Play / Pause Toggle
  const togglePlay = useCallback(() => {
    if (activeEngineModeRef.current === 'youtube' && ytPlayerRef.current) {
      if (isPlaying) {
        userPausedRef.current = true;
        shouldAutoPlayRef.current = false;
        try { ytPlayerRef.current.pauseVideo(); } catch (_) {}
        setIsPlaying(false);
      } else {
        userPausedRef.current = false;
        shouldAutoPlayRef.current = true;
        try { ytPlayerRef.current.playVideo(); } catch (_) {}
        setIsPlaying(true);
      }
      return;
    }

    if (!audioRef.current) return;

    // If resuming from a restored session where <audio>.src is not loaded yet
    if (!audioRef.current.src && currentTrack && (currentTrack.audioUrl || isYouTubeId(currentTrack.id))) {
      userPausedRef.current = false;
      const resumeAt = pendingResumeTimeRef.current || currentTime || 0;
      pendingResumeTimeRef.current = 0;
      playTrack(currentTrack, currentTrackIndex, { isAutoAdvance: true, resumeAt });
      return;
    }

    if (isPlaying) {
      cancelCrossfade();
      userPausedRef.current = true;
      shouldAutoPlayRef.current = false;
      if (stallWatchdogRef.current) {
        clearTimeout(stallWatchdogRef.current);
        stallWatchdogRef.current = null;
      }
      audioRef.current.pause();
      setIsPlaying(false);
    } else {
      userPausedRef.current = false;
      shouldAutoPlayRef.current = true;
      if (isWebAudioInitializedRef.current && audioCtxRef.current?.state === 'suspended') {
        audioCtxRef.current.resume().catch(() => {});
      }
      audioRef.current.play()
        .then(() => setIsPlaying(true))
        .catch((err) => {
          console.warn('Playback error:', err.message);
        });
    }
  }, [isPlaying, currentTrack, currentTrackIndex, currentTime, playTrack, cancelCrossfade, isYouTubeId]);

  // Proactively refill Up-Next queue via queueManager when autoPlayRadio is ON and < 3 tracks remain
  useEffect(() => {
    if (autoPlayRadio && (isPlaying || queue.length > 0) && shouldRefillQueue(queue) && currentTrack) {
      const chainSeed = queue.length > 0 ? queue[queue.length - 1] : currentTrack;
      ensureAutoMixQueue(chainSeed);
    }
  }, [autoPlayRadio, isPlaying, queue, currentTrack, ensureAutoMixQueue]);

  // Handle Headphone / Bluetooth Audio Output Disconnect cleanly
  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return;
    let prevOutputCount = null;
    const countOutputs = async () => {
      try {
        const devs = await navigator.mediaDevices.enumerateDevices();
        return devs.filter((d) => d.kind === 'audiooutput').length;
      } catch {
        return null;
      }
    };
    countOutputs().then((c) => { prevOutputCount = c; });

    let deviceChangeTimer = null;
    const handleDeviceChange = () => {
      if (deviceChangeTimer) clearTimeout(deviceChangeTimer);
      deviceChangeTimer = setTimeout(async () => {
        const nextCount = await countOutputs();
        if (prevOutputCount !== null && nextCount !== null && nextCount < prevOutputCount && isPlayingRef.current) {
          shouldAutoPlayRef.current = false;
          if (activeEngineModeRef.current === 'youtube' && ytPlayerRef.current) {
            try { ytPlayerRef.current.pauseVideo(); } catch (_) {}
          } else if (audioRef.current) {
            audioRef.current.pause();
          }
          setIsPlaying(false);
          showToast('Audio device disconnected — playback paused');
        }
        if (nextCount !== null) prevOutputCount = nextCount;
      }, 600);
    };

    navigator.mediaDevices.addEventListener?.('devicechange', handleDeviceChange);
    return () => {
      if (deviceChangeTimer) clearTimeout(deviceChangeTimer);
      navigator.mediaDevices.removeEventListener?.('devicechange', handleDeviceChange);
    };
  }, [showToast]);

  // Previous Track (reads live refs to stay safe during rapid clicks)
  const handlePrevTrack = useCallback(() => {
    cancelCrossfade();
    const curPos = Number(audioRef.current?.currentTime ?? currentTimeRef.current ?? 0);
    if (curPos > 3) {
      if (activeEngineModeRef.current === 'youtube' && ytPlayerRef.current) {
        try { ytPlayerRef.current.seekTo(0, true); } catch (_) {}
      } else if (audioRef.current) {
        audioRef.current.currentTime = 0;
      }
      setCurrentTime(0);
      return;
    }
    const activeTracks = tracksRef.current || [];
    if (activeTracks.length === 0) return;
    const prevIndex = (currentTrackIndexRef.current - 1 + activeTracks.length) % activeTracks.length;
    playTrack(activeTracks[prevIndex], prevIndex);
  }, [cancelCrossfade, playTrack]);

  // Seek safely without resetting audio source, jumping to the end, or triggering reload
  const seek = useCallback((timeInSeconds) => {
    cancelCrossfade();
    const effectiveDur = (duration && Number.isFinite(duration) && duration > 0)
      ? duration
      : (currentTrack?.duration && Number.isFinite(currentTrack.duration) && currentTrack.duration > 0 ? currentTrack.duration : 180);
    const clamped = Math.max(0, Math.min(timeInSeconds, effectiveDur));

    if (activeEngineModeRef.current === 'youtube' && ytPlayerRef.current) {
      try { ytPlayerRef.current.seekTo(clamped, true); } catch (_) {}
    } else if (audioRef.current) {
      if (audioRef.current.readyState === 0) {
        pendingSeekRef.current = clamped;
      } else {
        pendingSeekRef.current = null;
        try { audioRef.current.currentTime = clamped; } catch (_) {}
      }
    }
    setCurrentTime(clamped);

    // Sync mediaSession position state immediately on seek
    if ('mediaSession' in navigator && navigator.mediaSession.setPositionState && Number.isFinite(effectiveDur) && effectiveDur > 0) {
      try {
        navigator.mediaSession.setPositionState({
          duration: effectiveDur,
          playbackRate: audioRef.current?.playbackRate || 1,
          position: clamped
        });
      } catch (_) {}
    }
  }, [duration, currentTrack?.duration]);

  // Priority-based Background Pre-Warming (independent of throttled screen-off timeupdate):
  // P2/P3: queue[0] resolves source + primes initial 64KB Range bytes
  // P4:    queue[1] resolves source URL/metadata only (no wasted mobile data)
  useEffect(() => {
    if (!Array.isArray(queue) || queue.length === 0) return;
    const timer = setTimeout(() => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const nextUp = queue[0];
      if (nextUp?.id) {
        if (!prewarmedIdsRef.current.has(nextUp.id)) {
          prewarmedIdsRef.current.add(nextUp.id);
          warmAudioStream(nextUp, '', '', { primeBytes: true });
        }
        preloadNextTrackAudio(nextUp);
      }
      const secondUp = queue[1];
      if (secondUp?.id && !secondUp.directAudioUrl && !secondUp.streamUrl && !prewarmedIdsRef.current.has(secondUp.id)) {
        prewarmedIdsRef.current.add(secondUp.id);
        warmAudioStream(secondUp, '', '', { primeBytes: false });
      }
    }, 1000);
    return () => clearTimeout(timer);
  }, [queue, currentTrack?.id]);

  // Complete Mobile/PWA Background Lifecycle: visibilitychange, pagehide, pageshow, online, offline
  useEffect(() => {
    const syncForegroundState = () => {
      if (sleepTimerEndAtRef.current && Date.now() >= sleepTimerEndAtRef.current) {
        triggerSleepTimerComplete('Sleep timer finished — music paused');
        return;
      }
      if (sleepTimerEndAtRef.current) {
        setSleepTimerRemaining(Math.max(1, Math.ceil((sleepTimerEndAtRef.current - Date.now()) / 1000)));
      }
      if (activeEngineModeRef.current === 'youtube' && ytPlayerRef.current) {
        try { setCurrentTime(ytPlayerRef.current.getCurrentTime?.() || 0); } catch (_) {}
      } else if (audioRef.current) {
        setCurrentTime(audioRef.current.currentTime || 0);
      }
      if (isPlayingRef.current && isWebAudioInitializedRef.current && audioCtxRef.current?.state === 'suspended') {
        audioCtxRef.current.resume().catch(() => {});
      }
    };

    const handleVisibilityChange = () => {
      if (!document.hidden) {
        syncForegroundState();
      } else {
        saveSessionSnapshot();
        if (
          isPlayingRef.current &&
          !userPausedRef.current &&
          activeEngineModeRef.current === 'html5' &&
          audioRef.current &&
          !audioRef.current.paused &&
          'mediaSession' in navigator
        ) {
          try { navigator.mediaSession.playbackState = 'playing'; } catch (_) {}
        }
      }
    };

    const handlePageHide = () => {
      saveSessionSnapshot();
    };

    const handlePageShow = () => {
      syncForegroundState();
    };

    const handleOnline = () => {
      // Recover gracefully after Wi-Fi <-> mobile data handoff without auto-skipping
      const activeTrack = currentTrackRef.current;
      if (
        activeTrack &&
        !userPausedRef.current &&
        shouldAutoPlayRef.current &&
        activeEngineModeRef.current === 'html5' &&
        audioRef.current &&
        audioRef.current.paused &&
        (playbackStateRef.current === 'waiting' || playbackStateRef.current === 'stalled' || playbackStateRef.current === 'error')
      ) {
        audioRef.current.play().catch(() => {});
      }
      const nextUp = queueRef.current?.[0];
      if (nextUp?.id && !prewarmedIdsRef.current.has(nextUp.id)) {
        prewarmedIdsRef.current.add(nextUp.id);
        warmAudioStream(nextUp, '', '', { primeBytes: true });
      }
    };

    const handleOffline = () => {
      if (isPlayingRef.current && audioRef.current && audioRef.current.readyState < 3) {
        setEngineState('waiting');
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('pageshow', handlePageShow);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('pageshow', handlePageShow);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [saveSessionSnapshot, setEngineState]);

  // Clean up any active crossfade, preloader, and timers on unmount
  useEffect(() => {
    return () => {
      cancelCrossfade();
      if (autoSkipTimerRef.current) clearTimeout(autoSkipTimerRef.current);
      if (deferredSideFetchTimerRef.current) clearTimeout(deferredSideFetchTimerRef.current);
      if (stallWatchdogRef.current) clearTimeout(stallWatchdogRef.current);
      if (sleepTimerIntervalRef.current) clearInterval(sleepTimerIntervalRef.current);
      if (nextAudioPreloaderRef.current) {
        try {
          nextAudioPreloaderRef.current.pause();
          nextAudioPreloaderRef.current.removeAttribute('src');
          nextAudioPreloaderRef.current.load();
        } catch (_) {}
        nextAudioPreloaderRef.current = null;
      }
    };
  }, [cancelCrossfade]);

  // Stable helper to register Lock-Screen & Notification MediaMetadata with absolute HTTPS URLs (Android WebAPK/PWA safe)
  const syncMediaSessionMetadata = useCallback((track) => {
    if (typeof window === 'undefined' || !('mediaSession' in navigator) || !track) return;
    if (currentTrackRef.current?.id && track.id && currentTrackRef.current.id !== track.id) return;

    const seq = ++mediaSessionSeqRef.current;
    const origin = window.location.origin;
    const absLogo = `${origin}/logo.png`;
    const title = track.title || 'Masakali';
    const artist = track.artist || 'Free Your Music';
    const album = track.album || 'Masakali';
    const artwork = [];
    let primaryCoverUrl = null;

    if (track.cover && !track.cover.startsWith('data:') && track.cover !== '/logo.png') {
      let absCover = (track.cover.startsWith('http')
        ? track.cover
        : `${origin}${track.cover.startsWith('/') ? '' : '/'}${track.cover}`
      ).replace(/^http:\/\//i, 'https://');
      // Upgrade low-resolution JioSaavn (_50x50/_150x150) & Google CDN thumbnails to crisp 500px+ square art
      absCover = absCover
        .replace(/_(50x50|150x150)\.(jpg|jpeg|png|webp)$/i, '_500x500.$2')
        .replace(/=w\d+-h\d+[^&]*/i, '=w544-h544-l90-rj');
      primaryCoverUrl = absCover;
      const mimeType = /\.png(\?|$)/i.test(absCover)
        ? 'image/png'
        : /\.webp(\?|$)/i.test(absCover)
        ? 'image/webp'
        : 'image/jpeg';
      artwork.push(
        { src: absCover, sizes: '96x96', type: mimeType },
        { src: absCover, sizes: '192x192', type: mimeType },
        { src: absCover, sizes: '256x256', type: mimeType },
        { src: absCover, sizes: '512x512', type: mimeType }
      );
    }
    const ytFallbackArtwork = [];
    if (track.id && /^[a-zA-Z0-9_-]{11}$/.test(track.id)) {
      const hq = `https://i.ytimg.com/vi/${track.id}/hqdefault.jpg`;
      const mq = `https://i.ytimg.com/vi/${track.id}/mqdefault.jpg`;
      ytFallbackArtwork.push(
        { src: hq, sizes: '480x360', type: 'image/jpeg' },
        { src: mq, sizes: '320x180', type: 'image/jpeg' }
      );
      if (!artwork.some((a) => a.src === hq)) {
        artwork.push({ src: hq, sizes: '480x360', type: 'image/jpeg' });
      }
      artwork.push({ src: mq, sizes: '320x180', type: 'image/jpeg' });
    }
    const logoFallbackArtwork = [
      { src: absLogo, sizes: '96x96', type: 'image/png' },
      { src: absLogo, sizes: '192x192', type: 'image/png' },
      { src: absLogo, sizes: '512x512', type: 'image/png' }
    ];
    if (artwork.length === 0) {
      artwork.push(...logoFallbackArtwork);
    }

    if (typeof document !== 'undefined' && isPlayingRef.current && track.title) {
      document.title = `${title} • ${artist} — Masakali`;
    }

    try {
      navigator.mediaSession.metadata = new window.MediaMetadata({
        title,
        artist,
        album,
        artwork
      });
      if (navigator.mediaSession.setPositionState) {
        const initDur = Number.isFinite(Number(track.duration)) && Number(track.duration) > 0 ? Number(track.duration) : 180;
        navigator.mediaSession.setPositionState({
          duration: initDur,
          playbackRate: 1,
          position: 0
        });
      }
    } catch (_) {}

    // Verify primary cover loads once per URL (cached in verifiedCoverCacheRef to avoid repeat image downloads)
    if (primaryCoverUrl && typeof window.Image === 'function') {
      const coverCache = verifiedCoverCacheRef.current;
      const cachedOk = coverCache.get(primaryCoverUrl);
      if (cachedOk === false) {
        const safeArtwork = ytFallbackArtwork.length > 0 ? ytFallbackArtwork : logoFallbackArtwork;
        try {
          navigator.mediaSession.metadata = new window.MediaMetadata({
            title,
            artist,
            album,
            artwork: safeArtwork
          });
        } catch (_) {}
      } else if (cachedOk === undefined) {
        const probe = new window.Image();
        probe.referrerPolicy = 'no-referrer';
        probe.onload = () => {
          if (coverCache.size >= 100) coverCache.delete(coverCache.keys().next().value);
          coverCache.set(primaryCoverUrl, true);
        };
        probe.onerror = () => {
          if (coverCache.size >= 100) coverCache.delete(coverCache.keys().next().value);
          coverCache.set(primaryCoverUrl, false);
          if (mediaSessionSeqRef.current !== seq || currentTrackRef.current?.id !== track.id) return;
          const safeArtwork = ytFallbackArtwork.length > 0 ? ytFallbackArtwork : logoFallbackArtwork;
          try {
            navigator.mediaSession.metadata = new window.MediaMetadata({
              title,
              artist,
              album,
              artwork: safeArtwork
            });
          } catch (_) {}
        };
        probe.src = primaryCoverUrl;
      }
    }
  }, []);
  syncMediaSessionMetadataRef.current = syncMediaSessionMetadata;

  // Full Lock-Screen & Notification Media Session Controls (navigator.mediaSession)
  useEffect(() => {
    if (!currentTrack) return;
    syncMediaSessionMetadata(currentTrack);
  }, [currentTrack, syncMediaSessionMetadata]);

  // Synchronize MediaSession playbackState and browser tab title
  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.title = isPlaying && currentTrack?.title
        ? `${currentTrack.title} • ${currentTrack.artist || 'Masakali'} — Masakali`
        : 'Masakali 🕊️ • Free Your Music. Fly Without Ads.';
    }
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
    } catch (_) {}
  }, [isPlaying, currentTrack?.title, currentTrack?.artist]);

  const mediaPrevTrackRef = useRef(handlePrevTrack);
  const mediaNextTrackRef = useRef(handleNextTrack);
  const mediaSeekRef = useRef(seek);
  const mediaPlayTrackRef = useRef(playTrack);
  const mediaCurrentTimeRef = useRef(currentTime);
  const mediaDurationRef = useRef(duration);
  useEffect(() => {
    mediaPrevTrackRef.current = handlePrevTrack;
    mediaNextTrackRef.current = handleNextTrack;
    mediaSeekRef.current = seek;
    mediaPlayTrackRef.current = playTrack;
    mediaCurrentTimeRef.current = currentTime;
    mediaDurationRef.current = duration;
  }, [handlePrevTrack, handleNextTrack, seek, playTrack, currentTime, duration]);

  // Wire Hardware & Lock-Screen Action Handlers ONCE (never tear down on timeupdate)
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;

    const actionHandlers = [
      ['play', () => {
        userPausedRef.current = false;
        shouldAutoPlayRef.current = true;
        if (activeEngineModeRef.current === 'youtube' && ytPlayerRef.current) {
          try { ytPlayerRef.current.playVideo(); setIsPlaying(true); } catch (_) {}
          return;
        }
        if (audioRef.current && !audioRef.current.src && currentTrackRef.current) {
          const resumeAt = pendingResumeTimeRef.current || mediaCurrentTimeRef.current || 0;
          pendingResumeTimeRef.current = 0;
          mediaPlayTrackRef.current?.(currentTrackRef.current, null, { isAutoAdvance: true, resumeAt });
          return;
        }
        if (audioRef.current && audioRef.current.paused) {
          audioRef.current.play().then(() => setIsPlaying(true)).catch(() => {});
        }
      }],
      ['pause', () => {
        cancelCrossfade();
        userPausedRef.current = true;
        shouldAutoPlayRef.current = false;
        if (activeEngineModeRef.current === 'youtube' && ytPlayerRef.current) {
          try { ytPlayerRef.current.pauseVideo(); setIsPlaying(false); } catch (_) {}
          return;
        }
        if (audioRef.current && !audioRef.current.paused) {
          audioRef.current.pause();
          setIsPlaying(false);
        }
      }],
      ['previoustrack', () => mediaPrevTrackRef.current?.()],
      ['nexttrack', () => mediaNextTrackRef.current?.()],
      ['seekto', (details) => {
        if (details.seekTime !== undefined && details.seekTime !== null) {
          mediaSeekRef.current?.(details.seekTime);
        }
      }],
      ['seekbackward', (details) => {
        const offset = details.seekOffset || 10;
        const cur = activeEngineModeRef.current === 'youtube'
          ? (ytPlayerRef.current?.getCurrentTime?.() || mediaCurrentTimeRef.current)
          : (audioRef.current?.currentTime || mediaCurrentTimeRef.current);
        mediaSeekRef.current?.(Math.max(0, cur - offset));
      }],
      ['seekforward', (details) => {
        const offset = details.seekOffset || 10;
        const cur = activeEngineModeRef.current === 'youtube'
          ? (ytPlayerRef.current?.getCurrentTime?.() || mediaCurrentTimeRef.current)
          : (audioRef.current?.currentTime || mediaCurrentTimeRef.current);
        const effDur = (mediaDurationRef.current && Number.isFinite(mediaDurationRef.current) && mediaDurationRef.current > 0)
          ? mediaDurationRef.current
          : 180;
        mediaSeekRef.current?.(Math.min(effDur, cur + offset));
      }],
      ['stop', () => {
        cancelCrossfade();
        userPausedRef.current = true;
        shouldAutoPlayRef.current = false;
        if (activeEngineModeRef.current === 'youtube' && ytPlayerRef.current) {
          try { ytPlayerRef.current.stopVideo(); } catch (_) {}
        } else if (audioRef.current) {
          audioRef.current.pause();
          audioRef.current.currentTime = 0;
        }
        setIsPlaying(false);
      }]
    ];

    for (const [action, handler] of actionHandlers) {
      try {
        navigator.mediaSession.setActionHandler(action, handler);
      } catch (_) {}
    }

    return () => {
      for (const [action] of actionHandlers) {
        try {
          navigator.mediaSession.setActionHandler(action, null);
        } catch (_) {}
      }
    };
  }, []);

  // Offline Caching Handlers
  const handleSaveOffline = async (track) => {
    const success = await saveTrackOffline(track);
    if (success) {
      setCachedTrackIds((prev) => [...new Set([...prev, track.id])]);
      showToast(`Saved "${track.title}" for offline playback`);
    } else {
      showToast(`Could not cache "${track.title}" offline`);
    }
    return success;
  };

  const handleRemoveOffline = async (trackId) => {
    const success = await removeOfflineTrack(trackId);
    if (success) {
      setCachedTrackIds((prev) => prev.filter((id) => id !== trackId));
      showToast('Removed track from offline storage');
    }
    return success;
  };

  const formatTime = (seconds) => {
    if (isNaN(seconds) || seconds < 0) return '0:00';
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  };

  return {
    tracks,
    setTracks,
    currentTrack,
    currentTrackIndex,
    isPlaying,
    isBuffering,
    playbackState,
    currentTime,
    duration,
    volume,
    isMuted,
    isShuffle,
    repeatMode,
    // Audio Controls State
    eqGains,
    setEqBand: (index, value) => {
      const clamped = Math.max(-12, Math.min(10, Number(value) || 0));
      setEqGains((prev) => prev.map((g, i) => (i === index ? clamped : g)));
      setActivePreset('Custom');
    },
    activePreset,
    applyPreset: (presetName) => {
      const preset = EQ_PRESETS[presetName];
      if (!preset) return;
      setEqGains([...preset]);
      setActivePreset(presetName);
      showToast(`EQ Preset: ${presetName}`);
    },
    playbackSpeed,
    is8DActive,
    toggle8D: () => setIs8DActive((prev) => {
      const next = !prev;
      showToast(next ? '8D Spatial Audio ON' : '8D Spatial Audio OFF');
      return next;
    }),
    panPosition,
    isKaraokeMode,
    isVolumeLeveler,
    toggleVolumeLeveler: () => setIsVolumeLeveler((prev) => {
      const next = !prev;
      showToast(next ? 'Auto-Leveler ON' : 'Auto-Leveler OFF');
      return next;
    }),
    isCommuteMode,
    toggleCommuteMode: () => setIsCommuteMode((prev) => {
      const next = !prev;
      showToast(next ? 'Commute Mode ON (+4dB vocal clarity)' : 'Commute Mode OFF');
      return next;
    }),
    dataSaver,
    isSlowNetwork,
    oledBatterySaver,
    crossfadeDuration,
    analyserNode: analyserNodeState,
    // Smart Queue & Auto-Radio
    queue,
    setQueue,
    queueVibeMode,
    isTuningVibe,
    tuneQueueVibe,
    autoPlayRadio,
    addToQueue,
    playNextInQueue,
    removeFromQueue,
    moveQueueItem,
    clearQueue,
    toggleAutoPlayRadio: () => setAutoPlayRadio((prev) => !prev),
    // Sleep Timer
    sleepTimerSetting,
    sleepTimerRemaining,
    setSleepTimer,
    clearSleepTimer,
    // Offline Cache
    cachedTrackIds,
    saveTrackOffline: handleSaveOffline,
    removeOfflineTrack: handleRemoveOffline,
    // Toast Notifications
    toastMessage,
    showToast,
    // Actions
    togglePlay,
    playTrack,
    nextTrack: handleNextTrack,
    prevTrack: handlePrevTrack,
    seek,
    setVolume,
    setIsMuted,
    toggleMute: () => setIsMuted((prev) => !prev),
    toggleShuffle: () => setIsShuffle((prev) => !prev),
    cycleRepeat: () => {
      setRepeatMode((prev) => (prev === 'off' ? 'all' : prev === 'all' ? 'one' : 'off'));
    },
    setPlaybackSpeed,
    toggleKaraoke: () => setIsKaraokeMode((prev) => {
      const next = !prev;
      showToast(next ? 'Live Karaoke ON (Vocals Muted)' : 'Live Karaoke OFF');
      return next;
    }),
    notifyTrackLiked: (likedTrack) => {
      if (!likedTrack) return;
      recordSessionReward(likedTrack);
      recordQueueLikedSignal(likedTrack, true);
      setQueue((prev) => reRankQueue(prev, currentTrack || likedTrack));
      if (likedTrack.id && !String(likedTrack.id).startsWith('local-') && !cachedTrackIds.includes(likedTrack.id)) {
        handleSaveOffline(likedTrack);
      }
    },
    formatTime
  };
}
