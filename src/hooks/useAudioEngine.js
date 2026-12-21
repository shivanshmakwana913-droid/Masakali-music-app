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
  
  // Audio Studio DSP Controls
  const [eqGains, setEqGains] = useState(EQ_PRESETS.Flat);
  const [activePreset, setActivePreset] = useState('Flat');
  const [playbackSpeed, setPlaybackSpeed] = useState(1.0); // 0.5x to 2.0x
  const [is8DActive, setIs8DActive] = useState(false);
  const [isKaraokeMode, setIsKaraokeMode] = useState(false);
  const [isVolumeLeveler, setIsVolumeLeveler] = useState(false);
  const [isCommuteMode, setIsCommuteMode] = useState(false);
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
      audioRef.current.volume = isWebAudioInitializedRef.current ? 1.0 : targetVol;
    }
    if (masterGainRef.current && audioCtxRef.current) {
      try {
        masterGainRef.current.gain.cancelScheduledValues(audioCtxRef.current.currentTime);
        masterGainRef.current.gain.setTargetAtTime(targetVol, audioCtxRef.current.currentTime, 0.02);
      } catch (_) {}
    }
  }, []);
  const [panPosition, setPanPosition] = useState(0); // -1 (L) to +1 (R) for 8D UI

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
  const lastCtxResumeAtRef = useRef(0);
  const bgResumeTimerRef = useRef(null);
  const titleFallbackAttemptedRef = useRef(new Set());

  // Refs for Web Audio API nodes & persistent global HTMLAudioElement
  const audioRef = useRef(getGlobalAudioElement());
  const audioCtxRef = useRef(null);
  const mediaSourceRef = useRef(null);
  const sourceNodeRef = useRef(null);
  const preEqGainRef = useRef(null);
  const bypassGainRef = useRef(null);
  const dspChainGainRef = useRef(null);
  const biquadFiltersRef = useRef([]);
  const masterGainRef = useRef(null);
  const pannerNodeRef = useRef(null);
  const analyserRef = useRef(null);
  const normalGainRef = useRef(null);
  const karaokeGainRef = useRef(null);
  const karaokeVocalCutRef = useRef(null);
  const karaokeBassCompRef = useRef(null);
  const compressorRef = useRef(null);
  const limiterRef = useRef(null);
  const animationFrame8DRef = useRef(null);
  const isWebAudioInitializedRef = useRef(false);
  const panAngleRef = useRef(0);
  const isPlayingRef = useRef(false);
  const shouldAutoPlayRef = useRef(false);
  const stallWatchdogRef = useRef(null);
  const pendingSeekRef = useRef(null);
  const consecutiveErrorsRef = useRef(0);
  const handleNextTrackRef = useRef(null);
  const playTrackRef = useRef(null);
  const mediaSessionSeqRef = useRef(0);
  const syncMediaSessionMetadataRef = useRef(null);
  const verifiedCoverCacheRef = useRef(new Map());
  const isPrimingSilentRef = useRef(false);
  const currentTimeRef = useRef(0);
  currentTimeRef.current = currentTime;

  // 44-byte silent WAV used to synchronously unlock <audio> during a mobile user tap
  // before async stream resolution finishes, preventing NotAllowedError & YouTube IFrame fallback.
  const SILENT_WAV_DATA_URI = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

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
                  // SimpMusic-style Fade Up on YouTube IFrame start when crossfadeDuration > 0
                  const cfDur = crossfadeDurationRef.current;
                  const targetVolPct = Math.round((isMutedRef.current ? 0 : volumeRef.current) * 100);
                  if (ytFadeIntervalRef.current) {
                    clearInterval(ytFadeIntervalRef.current);
                    ytFadeIntervalRef.current = null;
                  }
                  if (cfDur > 0 && targetVolPct > 0) {
                    const fadeMs = Math.min(3500, Math.max(600, cfDur * 550));
                    const steps = 14;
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
                if (track && !titleFallbackAttemptedRef.current.has(track.id)) {
                  titleFallbackAttemptedRef.current.add(track.id);
                  const alt = await resolvePlayableAudio(track, { forceFallback: true });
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
                setIsBuffering(false);
                setIsPlaying(false);
                shouldAutoPlayRef.current = false;
                console.warn('[audioEngine] YouTube fallback failed:', event?.data);
                if (consecutiveErrorsRef.current < 5) {
                  consecutiveErrorsRef.current += 1;
                  setTimeout(() => handleNextTrackRef.current?.(), 450);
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

    const player =
      ytPlayerRef.current && typeof ytPlayerRef.current.loadVideoById === 'function'
        ? ytPlayerRef.current
        : await ensureYouTubePlayer();
    if (!player || activeEngineModeRef.current !== 'youtube') {
      setIsBuffering(false);
      setIsPlaying(false);
      console.warn('[audioEngine] YouTube player unavailable, auto-skipping');
      if (consecutiveErrorsRef.current < 5) {
        consecutiveErrorsRef.current += 1;
        setTimeout(() => handleNextTrackRef.current?.(), 450);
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

  // Initialize Web Audio Context safely on first user gesture
  const initWebAudio = useCallback(() => {
    if (isWebAudioInitializedRef.current && audioCtxRef.current) {
      if (audioCtxRef.current.state === 'suspended') {
        audioCtxRef.current.resume();
      }
      return;
    }

    try {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) return;

      let ctx;
      try {
        ctx = new AudioContextClass({ latencyHint: 'playback' });
      } catch {
        ctx = new AudioContextClass();
      }
      audioCtxRef.current = ctx;

      // 1. Create Source from existing <audio> element
      if (!audioRef.current) {
        audioRef.current = new Audio();
        audioRef.current.playsInline = true;
        audioRef.current.setAttribute('playsinline', 'true');
        audioRef.current.setAttribute('webkit-playsinline', 'true');
        audioRef.current.crossOrigin = 'anonymous';
        audioRef.current.preload = 'auto';
      } else {
        audioRef.current.playsInline = true;
        audioRef.current.setAttribute('playsinline', 'true');
        audioRef.current.setAttribute('webkit-playsinline', 'true');
        audioRef.current.preload = 'auto';

        // CRITICAL CORS FIX: If <audio> was loaded without crossOrigin="anonymous",
        // attaching createMediaElementSource() will silence output unless reloaded with CORS enabled.
        if (
          audioRef.current.src &&
          !audioRef.current.src.startsWith('blob:') &&
          !audioRef.current.hasAttribute('crossorigin')
        ) {
          const resumeAt = audioRef.current.currentTime || 0;
          const wasPlaying = !audioRef.current.paused || isPlayingRef.current;
          let corsSrc = audioRef.current.src;
          if (corsSrc.includes('/api/stream/') && !corsSrc.includes('proxy=1')) {
            corsSrc += (corsSrc.includes('?') ? '&' : '?') + 'proxy=1';
          }
          audioRef.current.crossOrigin = 'anonymous';
          audioRef.current.src = corsSrc;
          audioRef.current.load();
          if (resumeAt > 0.5) {
            try { audioRef.current.currentTime = resumeAt; } catch (_) {}
          }
          if (wasPlaying) {
            audioRef.current.play().catch(() => {});
          }
        }
      }

      // AudioContext state keeper: only resume if <audio> is actively playing (never fight OS call/app interruptions)
      ctx.onstatechange = () => {
        const now = Date.now();
        if (ctx.state === 'interrupted') {
          cancelCrossfade();
          shouldAutoPlayRef.current = false;
          if (audioRef.current && !audioRef.current.paused) {
            try { audioRef.current.pause(); } catch (_) {}
          }
          setIsPlaying(false);
          return;
        }
        if (
          ctx.state === 'suspended' &&
          isPlayingRef.current &&
          !userPausedRef.current &&
          audioRef.current &&
          !audioRef.current.paused &&
          now - lastCtxResumeAtRef.current > 500
        ) {
          lastCtxResumeAtRef.current = now;
          ctx.resume().catch(() => {});
        }
      };

      let source = mediaSourceRef.current || audioRef.current.__masakaliMediaSource || null;
      if (!source) {
        try {
          source = ctx.createMediaElementSource(audioRef.current);
          audioRef.current.__masakaliMediaSource = source;
        } catch (err) {
          console.warn('MediaElementSource already connected or cross-origin restricted:', err);
          return;
        }
      }
      mediaSourceRef.current = source;
      sourceNodeRef.current = source;

      // Pre-EQ headroom (0.85 when EQ/Bass Boost is active, 1.0 when flat) + clean bypass path
      const eqActive = eqGains.some((g) => Math.abs(g) > 0.1);
      const anyDspActive = eqActive || is8DActive || isKaraokeMode || isVolumeLeveler;

      const preEqGain = ctx.createGain();
      preEqGain.gain.value = eqActive ? 0.85 : 1.0;
      preEqGainRef.current = preEqGain;

      const bypassGain = ctx.createGain();
      bypassGain.gain.value = anyDspActive ? 0.0 : 1.0;
      bypassGainRef.current = bypassGain;

      const dspChainGain = ctx.createGain();
      dspChainGain.gain.value = anyDspActive ? 1.0 : 0.0;
      dspChainGainRef.current = dspChainGain;

      // 2. Build 10-Band BiquadFilter Equalizer Chain (clamped -12dB to +10dB)
      const filters = EQ_FREQUENCIES.map((freq, i) => {
        const filter = ctx.createBiquadFilter();
        if (i === 0) {
          filter.type = 'lowshelf';
        } else if (i === EQ_FREQUENCIES.length - 1) {
          filter.type = 'highshelf';
        } else {
          filter.type = 'peaking';
          filter.Q.value = 1.4;
        }
        filter.frequency.value = freq;
        filter.gain.value = Math.max(-12, Math.min(10, Number(eqGains[i]) || 0));
        return filter;
      });
      biquadFiltersRef.current = filters;

      for (let i = 0; i < filters.length - 1; i++) {
        filters[i].connect(filters[i + 1]);
      }

      // 3. Create 8D Stereo Panner Node
      let panner;
      if (ctx.createStereoPanner) {
        panner = ctx.createStereoPanner();
      } else {
        panner = ctx.createPanner();
        panner.panningModel = 'equalpower';
      }
      pannerNodeRef.current = panner;

      // 4. Analyser Node for Visualizer
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 64;
      analyser.smoothingTimeConstant = 0.8;
      analyserRef.current = analyser;

      // 6. Master Gain Node
      const masterGain = ctx.createGain();
      masterGain.gain.value = volume;
      masterGainRef.current = masterGain;

      // 7. Live Karaoke (Center-Channel Vocal Remover Subgraph + Multi-Singer Duet Suppression)
      const normalGain = ctx.createGain();
      normalGain.gain.value = isKaraokeMode ? 0.0 : 1.0;
      normalGainRef.current = normalGain;

      const karaokeGain = ctx.createGain();
      karaokeGain.gain.value = isKaraokeMode ? 1.0 : 0.0;
      karaokeGainRef.current = karaokeGain;

      // Stereo Channel Splitter and Inverter for Phase Cancellation (Left - Right)
      const splitter = ctx.createChannelSplitter(2);
      const inverter = ctx.createGain();
      inverter.gain.value = -1.0; // Invert Right channel to cancel center vocal

      const diffGain = ctx.createGain();
      diffGain.gain.value = 1.0;

      // Bass preservation filter (keeps kick & sub-bass solid under 130Hz)
      const bassFilter = ctx.createBiquadFilter();
      bassFilter.type = 'lowpass';
      bassFilter.frequency.value = 130;

      const diffMerger = ctx.createChannelMerger(2);

      // Targeted Mid-Range Vocal Band-Stop (Peaking cut around 900Hz–2400Hz, -18dB)
      // Suppresses off-center, panned duet vocals, and vocal reverb spill
      const vocalCutFilter = ctx.createBiquadFilter();
      vocalCutFilter.type = 'peaking';
      vocalCutFilter.frequency.value = 1500;
      vocalCutFilter.Q.value = 0.95;
      vocalCutFilter.gain.value = isKaraokeMode ? -18.0 : 0.0;
      karaokeVocalCutRef.current = vocalCutFilter;

      // Subtle Low-End Bass Compensation (+4dB at 100Hz)
      // Keeps the beat and bass punchy and energetic while vocals are removed
      const bassCompFilter = ctx.createBiquadFilter();
      bassCompFilter.type = 'peaking';
      bassCompFilter.frequency.value = 100;
      bassCompFilter.Q.value = 1.0;
      bassCompFilter.gain.value = isKaraokeMode ? 4.0 : 0.0;
      karaokeBassCompRef.current = bassCompFilter;

      // Connect Web Audio Graph:
      // Path A (Clean Bypass when all DSP effects are flat/off): source -> bypassGain -> masterGain
      source.connect(bypassGain);
      bypassGain.connect(masterGain);

      // Path B (DSP Chain): source -> preEqGain -> filters[0..9] -> normal/karaoke -> panner -> compressor -> dspChainGain -> masterGain
      source.connect(preEqGain);
      preEqGain.connect(filters[0]);
      const lastFilter = filters[filters.length - 1];

      // Route 1: Normal unprocessed stereo path
      lastFilter.connect(normalGain);

      // Route 2: Karaoke Differential vocal cancellation path + Duet Suppression Chain
      lastFilter.connect(splitter);
      lastFilter.connect(bassFilter);

      splitter.connect(diffGain, 0); // L -> diff
      splitter.connect(inverter, 1); // R -> inverter
      inverter.connect(diffGain);    // -R -> diff
      bassFilter.connect(diffGain);  // Add preserved bass

      diffGain.connect(diffMerger, 0, 0); // L
      diffGain.connect(diffMerger, 0, 1); // R

      // Pass differential stereo signal through mid-range vocal band-stop and bass punch compensation
      diffMerger.connect(vocalCutFilter);
      vocalCutFilter.connect(bassCompFilter);
      bassCompFilter.connect(karaokeGain);

      // Connect both paths into spatial panner and delay effects -> Compressor (transparent bypass unless Volume Leveler is ON) -> MasterGain -> Analyser
      const compressor = ctx.createDynamicsCompressor();
      if (isVolumeLeveler) {
        compressor.threshold.value = -24;
        compressor.knee.value = 24;
        compressor.ratio.value = 6;
        compressor.attack.value = 0.005;
        compressor.release.value = 0.25;
      } else {
        // Transparent bypass prevents intermodulation/grr distortion on loud mastered tracks
        compressor.threshold.value = 0;
        compressor.knee.value = 0;
        compressor.ratio.value = 1;
        compressor.attack.value = 0.01;
        compressor.release.value = 0.25;
      }
      compressorRef.current = compressor;

      normalGain.connect(panner);
      karaokeGain.connect(panner);

      panner.connect(compressor);
      compressor.connect(dspChainGain);
      dspChainGain.connect(masterGain);

      // Safety Anti-Clipping Limiter right before ctx.destination (prevents >0dBFS speaker buzz/crackling)
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -6;
      limiter.knee.value = 6;
      limiter.ratio.value = 12;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.15;
      limiterRef.current = limiter;

      masterGain.connect(analyser);
      analyser.connect(limiter);
      limiter.connect(ctx.destination);

      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
      isWebAudioInitializedRef.current = true;
    } catch (error) {
      console.warn('Web Audio initialization fallback:', error);
    }
  }, [eqGains, volume, isKaraokeMode, isVolumeLeveler]);

  // Synchronize Studio Auto-Volume Leveler (DynamicsCompressorNode)
  useEffect(() => {
    const comp = compressorRef.current;
    const ctx = audioCtxRef.current;
    if (!comp || !ctx) return;
    const t = ctx.currentTime;
    if (isVolumeLeveler) {
      comp.threshold.setTargetAtTime(-24, t, 0.05);
      comp.knee.setTargetAtTime(24, t, 0.05);
      comp.ratio.setTargetAtTime(6, t, 0.05);
      comp.attack.setTargetAtTime(0.003, t, 0.05);
      comp.release.setTargetAtTime(0.25, t, 0.05);
    } else {
      comp.threshold.setTargetAtTime(0, t, 0.05);
      comp.ratio.setTargetAtTime(1, t, 0.05);
    }
  }, [isVolumeLeveler]);

  // Synchronize Live Karaoke Toggle (Smooth crossfade & adaptive filter modulation)
  useEffect(() => {
    if (!audioCtxRef.current) return;
    const t = audioCtxRef.current.currentTime;
    if (isKaraokeMode) {
      if (normalGainRef.current) normalGainRef.current.gain.setTargetAtTime(0, t, 0.03);
      if (karaokeGainRef.current) karaokeGainRef.current.gain.setTargetAtTime(1, t, 0.03);
      if (karaokeVocalCutRef.current) karaokeVocalCutRef.current.gain.setTargetAtTime(-18, t, 0.03);
      if (karaokeBassCompRef.current) karaokeBassCompRef.current.gain.setTargetAtTime(4, t, 0.03);
      showToast('Karaoke Mode ON (Vocal Remover & Duet Suppression Active)');
    } else {
      if (normalGainRef.current) normalGainRef.current.gain.setTargetAtTime(1, t, 0.03);
      if (karaokeGainRef.current) karaokeGainRef.current.gain.setTargetAtTime(0, t, 0.03);
      if (karaokeVocalCutRef.current) karaokeVocalCutRef.current.gain.setTargetAtTime(0, t, 0.03);
      if (karaokeBassCompRef.current) karaokeBassCompRef.current.gain.setTargetAtTime(0, t, 0.03);
    }
  }, [isKaraokeMode, showToast]);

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

  // Sleep Timer Countdown Logic
  const setSleepTimer = useCallback((minutes) => {
    if (minutes === 'end_of_track') {
      setSleepTimerSetting('end_of_track');
      setSleepTimerRemaining(Math.round(duration - currentTime));
      showToast('Sleep timer set to End of Track');
      return;
    }

    if (!minutes || minutes <= 0) {
      setSleepTimerSetting(null);
      setSleepTimerRemaining(null);
      if (sleepTimerIntervalRef.current) clearInterval(sleepTimerIntervalRef.current);
      showToast('Sleep timer turned off');
      return;
    }

    setSleepTimerSetting(minutes);
    setSleepTimerRemaining(minutes * 60);
    showToast(`Sleep timer set for ${minutes} minutes`);
  }, [duration, currentTime, showToast]);

  const clearSleepTimer = useCallback(() => {
    setSleepTimerSetting(null);
    setSleepTimerRemaining(null);
    if (sleepTimerIntervalRef.current) clearInterval(sleepTimerIntervalRef.current);
  }, []);

  useEffect(() => {
    if (!sleepTimerRemaining || sleepTimerRemaining <= 0) return;

    if (sleepTimerIntervalRef.current) clearInterval(sleepTimerIntervalRef.current);

    sleepTimerIntervalRef.current = setInterval(() => {
      setSleepTimerRemaining((prev) => {
        if (!prev || prev <= 1) {
          clearInterval(sleepTimerIntervalRef.current);
          if (audioRef.current) audioRef.current.pause();
          setIsPlaying(false);
          setSleepTimerSetting(null);
          showToast('Music paused by Sleep Timer');
          return null;
        }

        if (prev <= 8 && masterGainRef.current && audioCtxRef.current) {
          masterGainRef.current.gain.setTargetAtTime(0, audioCtxRef.current.currentTime, 1.5);
        }

        return prev - 1;
      });
    }, 1000);

    return () => {
      if (sleepTimerIntervalRef.current) clearInterval(sleepTimerIntervalRef.current);
    };
  }, [sleepTimerRemaining, showToast]);

  // Play Specific Track (handles numeric index, track list array, or null)
  const playTrack = useCallback((track, indexOrList = null, options = {}) => {
    if (!track) return;
    if (!options?.isCrossfade) {
      cancelCrossfade();
    }
    currentTrackRef.current = track;
    setActiveTrackState(track);
    syncMediaSessionMetadataRef.current?.(track);
    let targetIndex = null;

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
      const foundIdx = tracks.findIndex((t) => t.id === track.id);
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

    // Regenerate Up Next recommendations based on the CURRENTLY PLAYING SONG,
    // while strictly preserving manual queue items in their exact user-chosen order.
    if (autoPlayRadioRef.current && track?.id && !String(track.id).startsWith('local-')) {
      const shouldRefreshForSeed = !options?.isAutoAdvance || autoQueueSeedIdRef.current !== track.id;
      if (shouldRefreshForSeed) {
        autoQueueSeedIdRef.current = track.id;
        if (!options?.isAutoAdvance) {
          setQueue((prev) => prev.filter((q) => q?.isManualQueue && q.id !== track.id));
        }
        const seq = ++radioFetchSeqRef.current;

        fetchAutoRadioTracks(track, [], 10)
          .then((rlList) => {
            if (radioFetchSeqRef.current !== seq) return;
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
                warmAudioStream(nextFirst);
              }
              return finalQueue;
            });
          })
          .catch(() => {});
      }
    }

    // Immediately seed duration from track object if finite & positive
    if (track.duration && Number.isFinite(track.duration) && track.duration > 0) {
      setDuration(track.duration);
    }

    // Record into Listening History and update User Analytics (SimpMusic Style)
    try {
      const activeVibe = isKaraokeMode ? 'Karaoke Mode'
        : is8DActive ? '8D Spatial Audio'
        : activePreset && activePreset !== 'Flat' ? `${activePreset} EQ`
        : 'Studio Clean';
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
        if (nextCount >= 2 && !cachedTrackIds.includes(track.id)) {
          setTimeout(() => handleSaveOffline(track), 2500);
        }
      } catch (_) {}

      // Fetch SponsorBlock non-music intro/outro segments silently
      sponsorSegmentsRef.current = [];
      skippedSponsorKeysRef.current.clear();
      fetchSponsorSegments(track.id)
        .then((segs) => {
          if (Array.isArray(segs) && segs.length > 0) {
            sponsorSegmentsRef.current = segs;
          }
        })
        .catch(() => {});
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

      // Synchronously unlock <audio> inside the tap gesture so async .play() succeeds on mobile Chrome/iOS
      if (audioRef.current) {
        try {
          isPrimingSilentRef.current = true;
          audioRef.current.removeAttribute('crossorigin');
          audioRef.current.src = SILENT_WAV_DATA_URI;
          audioRef.current.play().catch(() => {});
        } catch (_) {}
      }

      Promise.race([
        resolvePlayableAudio(track).then((res) => res?.url || null),
        new Promise((resolve) => setTimeout(() => resolve(null), 3200))
      ])
        .then((directUrl) => {
          isPrimingSilentRef.current = false;
          if (currentTrackRef.current?.id !== track.id) return;
          if (directUrl && audioRef.current) {
            const updatedTrack = { ...track, directAudioUrl: directUrl };
            currentTrackRef.current = updatedTrack;
            setActiveTrackState((prev) => (prev?.id === track.id ? updatedTrack : prev));
            activeEngineModeRef.current = 'html5';
            if (ytPlayerRef.current && typeof ytPlayerRef.current.stopVideo === 'function') {
              try { ytPlayerRef.current.stopVideo(); } catch (_) {}
            }
            if (isWebAudioInitializedRef.current) {
              audioRef.current.crossOrigin = 'anonymous';
            } else {
              audioRef.current.removeAttribute('crossorigin');
            }
            audioRef.current.preload = 'auto';
            audioRef.current.src = directUrl;
            audioRef.current.currentTime = resumeSec;
            audioRef.current.load();
            audioRef.current.play()
              .then(() => {
                setIsPlaying(true);
                setIsBuffering(false);
              })
              .catch(() => {
                playWithYouTubeIframe(track.id, resumeSec);
              });
          } else {
            playWithYouTubeIframe(track.id, resumeSec);
          }
        })
        .catch(() => {
          isPrimingSilentRef.current = false;
          if (currentTrackRef.current?.id === track.id) {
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
      try {
        audioRef.current.pause();
      } catch (_) {}

      setCurrentTime(0);
      userPausedRef.current = false;
      shouldAutoPlayRef.current = true;
      setIsPlaying(true);    // Instant optimistic visual feedback
      setIsBuffering(true);  // Smart micro-spinner until audio starts flowing

      if (stallWatchdogRef.current) {
        clearTimeout(stallWatchdogRef.current);
        stallWatchdogRef.current = null;
      }

      // Only attach crossOrigin="anonymous" when Web Audio DSP graph is active; direct hardware path avoids CDN CORS blocks
      if (isWebAudioInitializedRef.current && track.audioUrl && !track.audioUrl.startsWith('blob:')) {
        audioRef.current.crossOrigin = 'anonymous';
      } else {
        audioRef.current.removeAttribute('crossorigin');
      }
      audioRef.current.preload = 'auto';

      const targetAudioUrl = instantDirectUrl || track.audioUrl || track.directAudioUrl || '';

      audioRef.current.src = targetAudioUrl;
      audioRef.current.currentTime = resumeSec;
      audioRef.current.load();

      // Smooth Dual-Stream Crossfade incoming volume ramp (preserves masterGain linearRamp scheduled by handleTimeUpdate)
      if (options?.isCrossfade && crossfadeActiveRef.current) {
        if (isWebAudioInitializedRef.current) {
          audioRef.current.volume = 1.0;
        } else {
          audioRef.current.volume = 0;
        }
      } else {
        const targetVol = isMutedRef.current ? 0 : volumeRef.current;
        audioRef.current.volume = isWebAudioInitializedRef.current ? 1.0 : targetVol;
        if (masterGainRef.current && audioCtxRef.current) {
          masterGainRef.current.gain.setTargetAtTime(targetVol, audioCtxRef.current.currentTime, 0.02);
        }
      }

      if (resumeSec > 0) {
        const applyResumeSeek = () => {
          try { audioRef.current.currentTime = resumeSec; } catch (_) {}
        };
        audioRef.current.addEventListener('loadedmetadata', applyResumeSeek, { once: true });
      }
      audioRef.current.play()
        .then(() => {
          setIsPlaying(true);
          setIsBuffering(false);
        })
        .catch((err) => {
          console.warn('Play error for track:', track.title, err.message);
          // If browser Autoplay restriction blocked play, allow user gesture to resume smoothly
          if (err.name === 'NotAllowedError') {
            setIsPlaying(false);
            setIsBuffering(false);
            showToast('Tap play to start audio');
            return;
          }
          if (audioCtxRef.current && audioCtxRef.current.state === 'suspended') {
            audioCtxRef.current.resume().then(() => {
              audioRef.current.play()
                .then(() => {
                  setIsPlaying(true);
                  setIsBuffering(false);
                })
                .catch(() => {
                  setIsBuffering(false);
                });
            });
          } else {
            setIsBuffering(false);
          }
        });
    }
  }, [tracks, initWebAudio]);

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

  // Next Track with Smart Auto-Mix Support & Real-Time Early/Mid-Skip Reinforcement (< 15s / 15-40s)
  const handleNextTrack = useCallback(async () => {
    cancelCrossfade();
    let skipRes = { earlySkip: false, midSkip: false, primaryArtist: '', moods: [], shouldPivot: false, droppedArtist: '' };
    if (currentTrack && currentTime > 0.5) {
      skipRes = recordQueueSkippedSignal(currentTrack, currentTime);
      if (currentTime < 15) {
        recordEarlySkip(currentTrack, currentTime);
        recordSessionSkip(currentTrack, currentTime);
      }
    }

    // Real-Time Skip Pivot: if user skipped 2 tracks consecutively, flush auto-queue & rebuild from likedTracks + trending
    if (skipRes?.shouldPivot && autoPlayRadio) {
      const manualItems = queue.filter((q) => q?.isManualQueue);
      const pivoted = await rebuildQueueOnSkipPivot(skipRes.droppedArtist, manualItems, 10).catch(() => []);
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
    if (queue.length > 0) {
      const positiveAnchor = getTopTasteProfile().lastPositiveTrack;
      const filteredQueue = skipRes.earlySkip
        ? reRankQueue(queue, positiveAnchor || queue[0], skipRes)
        : queue;

      if (filteredQueue.length > 0) {
        const nextQueueTrack = filteredQueue[0];
        const remaining = filteredQueue.slice(1);
        songsSinceDiscoveryRef.current = nextQueueTrack.isDiscoveryPick ? 0 : (songsSinceDiscoveryRef.current + 1) % 4;
        setQueue(remaining);
        playTrack(nextQueueTrack, null, { isAutoAdvance: true });

        // Silently replenish Up-Next queue if early skip purged several tracks
        if (skipRes.earlySkip && remaining.length < 5 && autoPlayRadio && (positiveAnchor || nextQueueTrack)) {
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
    if (autoPlayRadio && currentTrack) {
      const positiveSeed = skipRes.earlySkip ? (getTopTasteProfile().lastPositiveTrack || currentTrack) : currentTrack;
      showToast('∞ Auto-Mix: Finding next vibe-matched track...');
      try {
        const ranked = await buildSmartMix(positiveSeed);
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
    if (tracks.length === 0) return;
    let nextIndex;
    if (isShuffle) {
      nextIndex = Math.floor(Math.random() * tracks.length);
    } else {
      nextIndex = (currentTrackIndex + 1) % tracks.length;
    }
    playTrack(tracks[nextIndex], nextIndex);
  }, [queue, autoPlayRadio, currentTrack, currentTime, isShuffle, tracks, currentTrackIndex, playTrack, showToast, buildSmartMix, getShuffledOfflineFallback]);

  // Handle Track Completion with Smart Related Auto-Play & Full-Listen Affinity (+5)
  const handleTrackEnded = useCallback(async () => {
    cancelCrossfade();
    // Keep AudioContext awake across track transitions when mobile screen is locked
    if (audioCtxRef.current && audioCtxRef.current.state === 'suspended') {
      audioCtxRef.current.resume().catch(() => {});
    }

    // Record +5 artist affinity for a full listen + RL completion reward
    if (currentTrack) {
      recordFullListen(currentTrack);
      if (currentTrack.id && !rewarded75RecordedRef.current.has(currentTrack.id)) {
        rewarded75RecordedRef.current.add(currentTrack.id);
        recordSessionReward(currentTrack);
        recordQueueCompletedSignal(currentTrack);
      }
      uninterruptedSongsRef.current += 1;
      if (uninterruptedSongsRef.current >= 5) {
        maybeTriggerSupportToast(showToast);
      }
    }

    if (sleepTimerSetting === 'end_of_track') {
      if (audioRef.current) audioRef.current.pause();
      setIsPlaying(false);
      clearSleepTimer();
      showToast('Music paused by Sleep Timer');
      return;
    }

    if (repeatMode === 'one' && audioRef.current) {
      audioRef.current.currentTime = 0;
      audioRef.current.play().catch(() => {});
      return;
    }

    // Next item in Queue
    if (queue.length > 0) {
      const nextQueueTrack = queue[0];
      songsSinceDiscoveryRef.current = nextQueueTrack.isDiscoveryPick ? 0 : (songsSinceDiscoveryRef.current + 1) % 4;
      setQueue((prev) => prev.slice(1));
      playTrack(nextQueueTrack, null, { isAutoAdvance: true });
      return;
    }

    // Smart Related Auto-Play (fetches vibe-matched ranked tracks)
    if (autoPlayRadio && currentTrack) {
      try {
        const ranked = await buildSmartMix(currentTrack);
        const pool = ranked.length > 0 ? ranked : getShuffledOfflineFallback(currentTrack?.id);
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

      // Fallback: local unplayed track
      const remainingTracks = tracks.filter((t) => t.id !== currentTrack.id && !playedHistoryIdsRef.current.includes(t.id));
      const fallbackTrack = remainingTracks.length > 0 ? remainingTracks[0] : tracks[0];
      if (fallbackTrack) {
        playTrack(fallbackTrack);
        return;
      }
    }

    handleNextTrack();
  }, [sleepTimerSetting, repeatMode, queue, autoPlayRadio, currentTrack, tracks, clearSleepTimer, showToast, playTrack, handleNextTrack, buildSmartMix]);

  useEffect(() => {
    handleTrackEndedRef.current = handleTrackEnded;
    handleNextTrackRef.current = handleNextTrack;
    playTrackRef.current = playTrack;
  }, [handleTrackEnded, handleNextTrack, playTrack]);

  // Audio Event Listeners with Preload & Smart Buffering Tracker
  useEffect(() => {
    if (!audioRef.current) {
      const audio = new Audio();
      audio.playsInline = true;
      audio.setAttribute('playsinline', 'true');
      audio.setAttribute('webkit-playsinline', 'true');
      audio.preload = 'auto';
      audioRef.current = audio;
    } else {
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

      if (effDur > 0 && (audio.currentTime / effDur >= 0.75 || effDur - audio.currentTime <= 18)) {
        const nextCandidate = activeQueue.length > 0
          ? activeQueue[0]
          : (activeTracks.length > 0 ? activeTracks[(activeIdx + 1) % activeTracks.length] : null);
        if (nextCandidate?.id && !prewarmedIdsRef.current.has(nextCandidate.id)) {
          prewarmedIdsRef.current.add(nextCandidate.id);
          warmAudioStream(nextCandidate);
        }
      }

      // Automatic 4-Second Dual-Stream Crossfade (SimpMusic Style) with safe fallback
      const cfDur = CROSSFADE_DURATION_SEC;
      if (
        effDur > cfDur + 6 &&
        repeatModeRef.current !== 'one' &&
        sleepTimerSettingRef.current !== 'end_of_track' &&
        activeEngineModeRef.current === 'html5' &&
        shouldAutoPlayRef.current &&
        !userPausedRef.current &&
        activeTrack?.id &&
        crossfadedTrackIdRef.current !== activeTrack.id
      ) {
        const remaining = effDur - audio.currentTime;
        if (remaining <= cfDur && remaining > 0.25) {
          const fromQueue = activeQueue.length > 0;
          const nextIdx = fromQueue || activeTracks.length === 0 ? null : ((activeIdx + 1) % activeTracks.length);
          const nextCand = fromQueue
            ? activeQueue[0]
            : (!autoPlayRadioRef.current && activeTracks.length > 1 ? activeTracks[nextIdx] : null);

          if (nextCand?.id && nextCand.id !== activeTrack.id) {
            const cachedNext = getCachedResolvedAudio(nextCand.id)?.url;
            const directNext = nextCand.streamUrl || nextCand.directAudioUrl || cachedNext || (!isYouTubeId(nextCand.id) && nextCand.audioUrl ? nextCand.audioUrl : null);

            // Only start dual-stream crossfade in foreground when next track has a ready HTML5 audio URL;
            // in background (document.hidden), skip dual decoder to prevent mobile audio underruns/crackling.
            if (directNext && !document.hidden) {
              crossfadedTrackIdRef.current = activeTrack.id;

              const outgoingSrc = audio.currentSrc || audio.src;
              if (!outgoingSrc || outgoingSrc.startsWith('data:audio/wav')) return;

              const fadeMs = Math.min(4000, Math.max(1200, Math.round(remaining * 1000)));
              const outAudio = new Audio();
              outAudio.preload = 'auto';
              outAudio.src = outgoingSrc;
              outAudio.playbackRate = audio.playbackRate || 1;
              outAudio.volume = isMutedRef.current ? 0 : volumeRef.current;

              // Wait until outAudio has buffered enough future frames at livePos (canplay / readyState >= 3)
              // so it never starts with an empty decoder buffer (prevents gltrrr/grr underrun crackling).
              const readyForHandoff = await new Promise((resolve) => {
                let done = false;
                let seekCompleted = false;
                const finish = (ok) => {
                  if (done) return;
                  done = true;
                  clearTimeout(timer);
                  resolve(ok);
                };
                const timer = setTimeout(() => finish(false), 750);
                outAudio.addEventListener('loadedmetadata', () => {
                  try {
                    const livePos = audio.currentTime || 0;
                    if (Number.isFinite(outAudio.duration) && livePos < outAudio.duration - 0.3) {
                      outAudio.currentTime = livePos;
                    } else {
                      finish(false);
                    }
                  } catch (_) {
                    finish(false);
                  }
                }, { once: true });
                outAudio.addEventListener('seeked', () => {
                  seekCompleted = true;
                  if (outAudio.readyState >= 3) finish(true);
                }, { once: true });
                outAudio.addEventListener('canplay', () => {
                  if (seekCompleted) finish(true);
                }, { once: true });
                outAudio.addEventListener('error', () => finish(false), { once: true });
                outAudio.load();
              });

              // Abort safely if track changed, paused, or secondary stream couldn't buffer in time
              if (
                !readyForHandoff ||
                currentTrackRef.current?.id !== activeTrack.id ||
                userPausedRef.current ||
                !shouldAutoPlayRef.current
              ) {
                try {
                  outAudio.pause();
                  outAudio.removeAttribute('src');
                  outAudio.load();
                } catch (_) {}
                return;
              }

              // Record full-listen stats for outgoing track
              recordFullListen(activeTrack);
              if (!rewarded75RecordedRef.current.has(activeTrack.id)) {
                rewarded75RecordedRef.current.add(activeTrack.id);
                recordSessionReward(activeTrack);
                recordQueueCompletedSignal(activeTrack, 1);
              }
              uninterruptedSongsRef.current += 1;

              // Pause primary element BEFORE starting outgoing element so two copies of Track A never overlap
              try {
                audio.volume = isWebAudioInitializedRef.current ? 1.0 : 0;
                audio.pause();
              } catch (_) {}

              outgoingAudioRef.current = outAudio;
              outAudio.play().catch(() => {});

              crossfadeActiveRef.current = true;
              const startedAt = performance.now();
              if (crossfadeTimerRef.current) {
                cancelAnimationFrame(crossfadeTimerRef.current);
                clearInterval(crossfadeTimerRef.current);
              }
              if (crossfadeKillTimeoutRef.current) clearTimeout(crossfadeKillTimeoutRef.current);

              // Hard-stop safety timer ensures outgoing audio NEVER lingers
              crossfadeKillTimeoutRef.current = setTimeout(() => {
                cancelCrossfade();
              }, fadeMs + 80);

              // If Web Audio DSP is active, schedule a single sample-accurate linearRampToValueAtTime
              if (masterGainRef.current && audioCtxRef.current && audioCtxRef.current.state === 'running') {
                try {
                  const now = audioCtxRef.current.currentTime;
                  const master = isMutedRef.current ? 0 : volumeRef.current;
                  masterGainRef.current.gain.cancelScheduledValues(now);
                  masterGainRef.current.gain.setValueAtTime(0, now);
                  masterGainRef.current.gain.linearRampToValueAtTime(master, now + fadeMs / 1000);
                } catch (_) {}
              }

              // Smooth 60fps requestAnimationFrame ramp eliminates 80ms zipper crackling
              const stepCrossfade = (nowTs) => {
                if (!crossfadeActiveRef.current) return;
                const elapsed = nowTs - startedAt;
                const p = Math.min(1, elapsed / fadeMs);
                const master = isMutedRef.current ? 0 : volumeRef.current;
                const outFactor = 1 - p;
                const inFactor = p;

                if (outgoingAudioRef.current) {
                  outgoingAudioRef.current.volume = Math.max(0, Math.min(1, master * outFactor));
                }
                if (!(masterGainRef.current && audioCtxRef.current && audioCtxRef.current.state === 'running') && audioRef.current) {
                  audioRef.current.volume = Math.max(0, Math.min(1, master * inFactor));
                }

                if (p >= 1) {
                  cancelCrossfade();
                } else {
                  crossfadeTimerRef.current = requestAnimationFrame(stepCrossfade);
                }
              };
              crossfadeTimerRef.current = requestAnimationFrame(stepCrossfade);

              if (fromQueue) {
                setQueue((prev) => prev.slice(1));
              }
              playTrackRef.current?.(nextCand, nextIdx, { isAutoAdvance: true, isCrossfade: true });
              return;
            }
          }
        }
      }
    };

    const startStallRecovery = () => {
      setIsBuffering(true);
      if (stallWatchdogRef.current) return;
      stallWatchdogRef.current = setTimeout(async () => {
        stallWatchdogRef.current = null;
        const activeTrack = currentTrackRef.current;
        if (activeEngineModeRef.current !== 'html5' || !shouldAutoPlayRef.current || !audioRef.current) return;
        const backupUrl = activeTrack?.directAudioUrl || activeTrack?.fallbackUrl;
        if (backupUrl && audioRef.current.src !== backupUrl) {
          const resumeAt = audioRef.current.currentTime || 0;
          console.warn('[audioEngine] Stream stalled >3s, switching silently to backup URL');
          audioRef.current.removeAttribute('crossorigin');
          audioRef.current.preload = 'auto';
          audioRef.current.src = backupUrl;
          audioRef.current.load();
          if (resumeAt > 0.5) audioRef.current.currentTime = resumeAt;
          audioRef.current.play().catch(() => {});
          return;
        }
        if (activeTrack?.id && !titleFallbackAttemptedRef.current.has(activeTrack.id) && activeTrack.title) {
          titleFallbackAttemptedRef.current.add(activeTrack.id);
          const alt = await resolvePlayableAudio(activeTrack, { forceFallback: true });
          if (alt?.url && audioRef.current) {
            const resumeAt = audioRef.current.currentTime || 0;
            audioRef.current.removeAttribute('crossorigin');
            audioRef.current.src = alt.url;
            audioRef.current.load();
            if (resumeAt > 0.5) audioRef.current.currentTime = resumeAt;
            audioRef.current.play().catch(() => {});
            return;
          }
        }
        if (isYouTubeId(activeTrack?.id)) {
          playWithYouTubeIframe(activeTrack.id, audioRef.current.currentTime || 0);
          return;
        }
        shouldAutoPlayRef.current = false;
        setIsPlaying(false);
        setIsBuffering(false);
        if (audioRef.current) audioRef.current.pause();
        console.warn('[audioEngine] Track stalled and fallback failed; auto-skipping in 450ms:', activeTrack?.title);
        if (consecutiveErrorsRef.current < 5) {
          consecutiveErrorsRef.current += 1;
          setTimeout(() => handleNextTrackRef.current?.(), 450);
        }
      }, 3000);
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
      setIsBuffering(false);
      setIsPlaying(true);
      consecutiveErrorsRef.current = 0;
      clearStallRecovery();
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
      if (isPrimingSilentRef.current || audio.src.startsWith('data:audio/wav')) return;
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
      setIsBuffering(false);
      const mediaErr = audioRef.current?.error;
      const activeTrack = currentTrackRef.current;
      console.warn('Audio playback error encountered:', mediaErr?.code, mediaErr?.message);

      // If crossOrigin restriction blocked playback (MEDIA_ERR_SRC_NOT_SUPPORTED code 4),
      // retry immediately without crossOrigin attribute for direct native audio playback
      if (audio.hasAttribute('crossorigin')) {
        console.warn('CORS / crossOrigin restriction detected. Retrying without crossOrigin attribute...');
        audio.removeAttribute('crossorigin');
        audio.load();
        if (shouldAutoPlayRef.current) {
          audio.play().catch((playErr) => console.warn('Retry without crossOrigin failed:', playErr.message));
        }
        return;
      }

      const backupUrl = activeTrack?.directAudioUrl || activeTrack?.fallbackUrl;
      if (backupUrl && audio.src !== backupUrl) {
        console.warn('[audioEngine] Stream error, retrying silently with backup URL');
        audio.removeAttribute('crossorigin');
        audio.src = backupUrl;
        audio.load();
        if (shouldAutoPlayRef.current) audio.play().catch(() => {});
        return;
      }

      if (activeEngineModeRef.current !== 'html5') return;

      // Silent secondary fallback via audioResolver
      if (activeTrack?.id && !titleFallbackAttemptedRef.current.has(activeTrack.id) && activeTrack.title) {
        titleFallbackAttemptedRef.current.add(activeTrack.id);
        const alt = await resolvePlayableAudio(activeTrack, { forceFallback: true });
        if (alt?.url && audioRef.current) {
          audioRef.current.removeAttribute('crossorigin');
          audioRef.current.src = alt.url;
          audioRef.current.load();
          if (shouldAutoPlayRef.current) audioRef.current.play().catch(() => {});
          return;
        }
      }

      // Fall back to YouTube IFrame if track has a YouTube videoId
      if (isYouTubeId(activeTrack?.id)) {
        playWithYouTubeIframe(activeTrack.id, 0);
        return;
      }

      shouldAutoPlayRef.current = false;
      setIsPlaying(false);
      setIsBuffering(false);
      audio.pause();
      console.warn('[audioEngine] Stream completely failed; auto-skipping in 450ms:', activeTrack?.title);
      if (consecutiveErrorsRef.current < 5) {
        consecutiveErrorsRef.current += 1;
        setTimeout(() => handleNextTrackRef.current?.(), 450);
      }
    };

    const handleEndedSafe = () => {
      if (isPrimingSilentRef.current || audio.src.startsWith('data:audio/wav')) return;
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

  // Lazy Web Audio Graph Attachment: connect AudioContext ONLY when user enables a DSP effect
  const hasActiveDsp =
    eqGains.some((g) => Math.abs(g) > 0.1) ||
    is8DActive ||
    isKaraokeMode ||
    isVolumeLeveler;

  useEffect(() => {
    if (hasActiveDsp && !isWebAudioInitializedRef.current) {
      initWebAudio();
    }
    const ctx = audioCtxRef.current;
    if (!ctx) return;
    const eqActive = eqGains.some((g) => Math.abs(g) > 0.1);
    const t = ctx.currentTime;
    if (preEqGainRef.current) {
      preEqGainRef.current.gain.setTargetAtTime(eqActive ? 0.85 : 1.0, t, 0.02);
    }
    if (bypassGainRef.current && dspChainGainRef.current) {
      bypassGainRef.current.gain.setTargetAtTime(hasActiveDsp ? 0.0 : 1.0, t, 0.02);
      dspChainGainRef.current.gain.setTargetAtTime(hasActiveDsp ? 1.0 : 0.0, t, 0.02);
    }
  }, [hasActiveDsp, eqGains, initWebAudio]);

  useEffect(() => {
    if (!isPlaying && currentTrack?.id) {
      saveSessionSnapshot();
    }
  }, [isPlaying, currentTrack?.id, saveSessionSnapshot]);

  // 8D Audio Continuous Panning LFO Animation
  useEffect(() => {
    if (!is8DActive) {
      if (animationFrame8DRef.current) {
        cancelAnimationFrame(animationFrame8DRef.current);
      }
      if (pannerNodeRef.current && pannerNodeRef.current.pan) {
        pannerNodeRef.current.pan.value = 0;
      }
      setPanPosition(0);
      return;
    }

    let lastTime = performance.now();
    let lastPanUiAt = 0;
    const orbitSpeed = 0.8;

    const animate8D = (now) => {
      if (document.hidden) {
        animationFrame8DRef.current = null;
        return;
      }
      const dt = (now - lastTime) / 1000;
      lastTime = now;
      panAngleRef.current += orbitSpeed * dt;

      const panValue = Math.sin(panAngleRef.current);
      if (now - lastPanUiAt >= 120) {
        lastPanUiAt = now;
        setPanPosition(panValue);
      }

      if (pannerNodeRef.current && pannerNodeRef.current.pan) {
        if (audioCtxRef.current) {
          pannerNodeRef.current.pan.setTargetAtTime(panValue, audioCtxRef.current.currentTime, 0.025);
        } else {
          pannerNodeRef.current.pan.value = panValue;
        }
      }

      animationFrame8DRef.current = requestAnimationFrame(animate8D);
    };

    const handle8DVisibility = () => {
      if (document.hidden) {
        if (animationFrame8DRef.current) {
          cancelAnimationFrame(animationFrame8DRef.current);
          animationFrame8DRef.current = null;
        }
      } else if (!animationFrame8DRef.current) {
        lastTime = performance.now();
        animationFrame8DRef.current = requestAnimationFrame(animate8D);
      }
    };

    if (!document.hidden) {
      animationFrame8DRef.current = requestAnimationFrame(animate8D);
    }
    document.addEventListener('visibilitychange', handle8DVisibility);

    return () => {
      document.removeEventListener('visibilitychange', handle8DVisibility);
      if (animationFrame8DRef.current) {
        cancelAnimationFrame(animationFrame8DRef.current);
      }
    };
  }, [is8DActive]);

  // Synchronize Master Volume and Mute (respects active crossfade ramp)
  useEffect(() => {
    const targetVol = isMuted ? 0 : volume;
    if (ytPlayerRef.current && typeof ytPlayerRef.current.setVolume === 'function') {
      try { ytPlayerRef.current.setVolume(Math.round(targetVol * 100)); } catch (_) {}
    }
    if (crossfadeActiveRef.current) return;
    if (audioRef.current) {
      audioRef.current.volume = isWebAudioInitializedRef.current ? 1.0 : targetVol;
    }
    if (masterGainRef.current && audioCtxRef.current) {
      masterGainRef.current.gain.setTargetAtTime(targetVol, audioCtxRef.current.currentTime, 0.02);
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
      if (audioCtxRef.current && audioCtxRef.current.state === 'suspended') {
        const now = Date.now();
        if (now - lastCtxResumeAtRef.current > 300) {
          lastCtxResumeAtRef.current = now;
          audioCtxRef.current.resume().catch(() => {});
        }
      }
      audioRef.current.play()
        .then(() => setIsPlaying(true))
        .catch((err) => {
          console.warn('Playback error:', err.message);
          if (audioCtxRef.current && audioCtxRef.current.state === 'suspended') {
            audioCtxRef.current.resume().then(() => {
              audioRef.current.play().then(() => setIsPlaying(true)).catch(() => {});
            });
          }
        });
    }
  }, [isPlaying, initWebAudio, currentTrack, currentTrackIndex, currentTime, playTrack]);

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

    const handleDeviceChange = async () => {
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
    };

    navigator.mediaDevices.addEventListener?.('devicechange', handleDeviceChange);
    return () => {
      navigator.mediaDevices.removeEventListener?.('devicechange', handleDeviceChange);
    };
  }, [showToast]);

  // Previous Track
  const handlePrevTrack = useCallback(() => {
    cancelCrossfade();
    if (currentTime > 3) {
      if (activeEngineModeRef.current === 'youtube' && ytPlayerRef.current) {
        try { ytPlayerRef.current.seekTo(0, true); } catch (_) {}
      } else if (audioRef.current) {
        audioRef.current.currentTime = 0;
      }
      setCurrentTime(0);
      return;
    }
    if (tracks.length === 0) return;
    const prevIndex = (currentTrackIndex - 1 + tracks.length) % tracks.length;
    playTrack(tracks[prevIndex], prevIndex);
  }, [currentTime, currentTrackIndex, tracks, playTrack]);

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

  // Pre-warm only the immediate next track in queue so background auto-advance stays smooth without over-fetching
  useEffect(() => {
    if (!Array.isArray(queue) || queue.length === 0) return;
    const nextUp = queue[0];
    if (nextUp?.id && !nextUp.directAudioUrl && !nextUp.streamUrl && !prewarmedIdsRef.current.has(nextUp.id)) {
      prewarmedIdsRef.current.add(nextUp.id);
      warmAudioStream(nextUp);
    }
  }, [queue, currentTrack?.id]);

  // Background Audio Stabilization: sync UI time on foreground return; never force-resume over OS interruptions
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (!document.hidden) {
        if (activeEngineModeRef.current === 'youtube' && ytPlayerRef.current) {
          try { setCurrentTime(ytPlayerRef.current.getCurrentTime?.() || 0); } catch (_) {}
        } else if (audioRef.current) {
          setCurrentTime(audioRef.current.currentTime || 0);
        }
      }
      if (
        isPlayingRef.current &&
        !userPausedRef.current &&
        activeEngineModeRef.current === 'html5' &&
        audioRef.current &&
        !audioRef.current.paused
      ) {
        if (isWebAudioInitializedRef.current && audioCtxRef.current && audioCtxRef.current.state === 'suspended') {
          audioCtxRef.current.resume().catch(() => {});
        }
        if (document.hidden && 'mediaSession' in navigator) {
          try { navigator.mediaSession.playbackState = 'playing'; } catch (_) {}
        }
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  // Clean up AudioContext & any active crossfade on unmount to prevent memory leaks
  useEffect(() => {
    return () => {
      cancelCrossfade();
      try {
        if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
          audioCtxRef.current.close().catch(() => {});
        }
      } catch (_) {}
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
          if (audioCtxRef.current?.state === 'suspended') {
            audioCtxRef.current.resume().catch(() => {});
          }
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

  // Equalizer Band Gain Change (clamped -12dB to +10dB to prevent clipping)
  const setEqBand = useCallback((bandIndex, gainDb) => {
    const clampedGain = Math.max(-12, Math.min(10, Number(gainDb) || 0));
    setEqGains((prev) => {
      const next = [...prev];
      next[bandIndex] = clampedGain;
      return next;
    });
    setActivePreset('Custom');

    if (biquadFiltersRef.current[bandIndex] && audioCtxRef.current) {
      if (audioCtxRef.current.state === 'suspended') {
        audioCtxRef.current.resume().catch(() => {});
      }
      biquadFiltersRef.current[bandIndex].gain.setTargetAtTime(
        clampedGain,
        audioCtxRef.current.currentTime,
        0.01
      );
    }
  }, []);

  // Apply Preset (clamped -12dB to +10dB)
  const applyPreset = useCallback((presetName) => {
    const preset = EQ_PRESETS[presetName];
    if (!preset) return;
    const clampedPreset = preset.map((g) => Math.max(-12, Math.min(10, Number(g) || 0)));
    setEqGains(clampedPreset);
    setActivePreset(presetName);

    if (audioCtxRef.current && audioCtxRef.current.state === 'suspended') {
      audioCtxRef.current.resume().catch(() => {});
    }
    clampedPreset.forEach((clamped, i) => {
      if (biquadFiltersRef.current[i] && audioCtxRef.current) {
        biquadFiltersRef.current[i].gain.setTargetAtTime(
          clamped,
          audioCtxRef.current.currentTime,
          0.02
        );
      }
    });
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
    currentTime,
    duration,
    volume,
    isMuted,
    isShuffle,
    repeatMode,
    // Studio State
    eqGains,
    activePreset,
    playbackSpeed,
    is8DActive,
    isKaraokeMode,
    isVolumeLeveler,
    isCommuteMode,
    dataSaver,
    isSlowNetwork,
    oledBatterySaver,
    crossfadeDuration,
    panPosition,
    analyserNode: analyserRef.current,
    // Smart Queue & Auto-Radio
    queue,
    setQueue,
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
    setEqBand,
    applyPreset,
    setPlaybackSpeed,
    toggle8D: () => setIs8DActive((prev) => !prev),
    toggleKaraoke: () => setIsKaraokeMode((prev) => !prev),
    toggleVolumeLeveler: () => setIsVolumeLeveler((prev) => !prev),
    toggleCommuteMode: () => {
      setIsCommuteMode((prev) => {
        const next = !prev;
        if (next) {
          setIsVolumeLeveler(true);
          // Traffic Vocal Clarity EQ: +2.5dB warm bass, +4dB at 1kHz-4kHz
          setEqGains([2.5, 2.5, 1.5, 0, 1, 3.5, 4, 3.5, 2, 1]);
          setActivePreset('Commute');
          showToast('🚆 Commute Mode ON (Vocal Clarity + Auto-Leveler)');
        } else {
          setIsVolumeLeveler(false);
          setEqGains([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
          setActivePreset('Flat');
          showToast('Commute Mode OFF');
        }
        return next;
      });
    },
    notifyTrackLiked: (likedTrack) => {
      if (!likedTrack) return;
      recordSessionReward(likedTrack);
      recordQueueLikedSignal(likedTrack, true);
      setQueue((prev) => reRankQueue(prev, currentTrack || likedTrack));
      if (likedTrack.id && !String(likedTrack.id).startsWith('local-') && !cachedTrackIds.includes(likedTrack.id)) {
        handleSaveOffline(likedTrack);
      }
    },
    formatTime,
    initWebAudio
  };
}
