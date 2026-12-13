import { useState, useEffect, useRef, useCallback } from 'react';

const WAKE_STORAGE_KEY = 'masakali_voice_wake_enabled';
const TTS_STORAGE_KEY = 'masakali_voice_tts_enabled';

const WAKE_WORDS = [
  'masakali',
  'maskali',
  'musically',
  'masakli',
  'masakalli',
  'masakalee',
  'masakari',
  'masakle',
  'mskali'
];

function editDistance(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = 0; i <= a.length; i++) dp[i][0] = i;
  for (let j = 0; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[a.length][b.length];
}

function isWakeToken(token) {
  const clean = token.toLowerCase().replace(/[^a-z]/g, '');
  if (!clean || clean.length < 5) return false;
  if (WAKE_WORDS.includes(clean)) return true;
  return editDistance(clean, 'masakali') <= 2;
}

export function extractWakeWordCommand(rawTranscript) {
  const trimmed = String(rawTranscript || '').trim();
  if (!trimmed) return { woke: false, command: '' };

  const words = trimmed.split(/\s+/);
  for (let i = 0; i < words.length; i++) {
    const cleanWord = words[i].toLowerCase().replace(/[^a-z]/g, '');
    if (isWakeToken(cleanWord)) {
      const trailing = words.slice(i + 1).join(' ').replace(/^[,.\-!?\s]+/, '').trim();
      return { woke: true, command: trailing };
    }
  }

  return { woke: false, command: '' };
}

function playWakeChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(523.25, now); // C5
    osc.frequency.exponentialRampToValueAtTime(783.99, now + 0.12); // G5

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.12, now + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.26);

    setTimeout(() => {
      ctx.close().catch(() => {});
    }, 350);
  } catch (_) {}
}

export function useVoiceAssistant({ engine, onVoicePlayQuery, onLikeCurrentTrack }) {
  const SpeechRecognition =
    typeof window !== 'undefined'
      ? window.SpeechRecognition || window.webkitSpeechRecognition
      : null;
  const isSupported = Boolean(SpeechRecognition);

  const [wakeEnabled, setWakeEnabled] = useState(() => {
    try {
      return localStorage.getItem(WAKE_STORAGE_KEY) === 'true';
    } catch {
      return false;
    }
  });

  const [ttsEnabled, setTtsEnabled] = useState(() => {
    try {
      const raw = localStorage.getItem(TTS_STORAGE_KEY);
      return raw === null ? true : raw === 'true';
    } catch {
      return true;
    }
  });

  const [isOverlayOpen, setIsOverlayOpen] = useState(false);
  const [assistantStatus, setAssistantStatus] = useState('idle'); // 'idle' | 'listening' | 'processing' | 'feedback' | 'error'
  const [transcript, setTranscript] = useState('');
  const [feedbackText, setFeedbackText] = useState('');
  const [permissionDenied, setPermissionDenied] = useState(false);

  const recognitionRef = useRef(null);
  const modeRef = useRef('idle'); // 'idle' | 'wake' | 'command'
  const wakeEnabledRef = useRef(wakeEnabled);
  const ttsEnabledRef = useRef(ttsEnabled);
  const isOverlayOpenRef = useRef(false);
  const preDuckVolumeRef = useRef(null);
  const commandTimeoutRef = useRef(null);
  const restartTimerRef = useRef(null);
  const settleTimerRef = useRef(null);
  const lastExecutedRef = useRef({ text: '', ts: 0 });
  const engineRef = useRef(engine);
  const onVoicePlayQueryRef = useRef(onVoicePlayQuery);
  const onLikeCurrentTrackRef = useRef(onLikeCurrentTrack);

  useEffect(() => {
    engineRef.current = engine;
  }, [engine]);

  useEffect(() => {
    onVoicePlayQueryRef.current = onVoicePlayQuery;
  }, [onVoicePlayQuery]);

  useEffect(() => {
    onLikeCurrentTrackRef.current = onLikeCurrentTrack;
  }, [onLikeCurrentTrack]);

  useEffect(() => {
    wakeEnabledRef.current = wakeEnabled;
    try {
      localStorage.setItem(WAKE_STORAGE_KEY, String(wakeEnabled));
    } catch (_) {}
  }, [wakeEnabled]);

  useEffect(() => {
    ttsEnabledRef.current = ttsEnabled;
    try {
      localStorage.setItem(TTS_STORAGE_KEY, String(ttsEnabled));
    } catch (_) {}
  }, [ttsEnabled]);

  const duckAudio = useCallback(() => {
    const eng = engineRef.current;
    if (!eng) return;
    if (preDuckVolumeRef.current === null) {
      preDuckVolumeRef.current = typeof eng.volume === 'number' ? eng.volume : 0.85;
    }
    if (typeof eng.setVolume === 'function' && preDuckVolumeRef.current > 0.15) {
      eng.setVolume(0.15);
    }
  }, []);

  const restoreAudio = useCallback(() => {
    const eng = engineRef.current;
    if (preDuckVolumeRef.current !== null && eng && typeof eng.setVolume === 'function') {
      eng.setVolume(preDuckVolumeRef.current);
    }
    preDuckVolumeRef.current = null;
  }, []);

  const speakFeedback = useCallback((text) => {
    if (!ttsEnabledRef.current || !text) return;
    try {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(text);
        utter.lang = 'en-IN';
        utter.rate = 1.05;
        utter.pitch = 1.0;
        utter.volume = 0.85;
        window.speechSynthesis.speak(utter);
      }
    } catch (_) {}
  }, []);

  const clearTimers = useCallback(() => {
    if (commandTimeoutRef.current) {
      clearTimeout(commandTimeoutRef.current);
      commandTimeoutRef.current = null;
    }
    if (settleTimerRef.current) {
      clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
  }, []);

  const closeOverlay = useCallback(() => {
    clearTimers();
    restoreAudio();
    isOverlayOpenRef.current = false;
    setIsOverlayOpen(false);
    setAssistantStatus('idle');
    setTranscript('');
    setFeedbackText('');

    if (wakeEnabledRef.current) {
      modeRef.current = 'wake';
    } else {
      modeRef.current = 'idle';
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch (_) {}
      }
    }
  }, [clearTimers, restoreAudio]);

  const finishWithFeedback = useCallback(
    (msg, speak = true, delayMs = 1500) => {
      clearTimers();
      setAssistantStatus('feedback');
      setFeedbackText(msg);
      if (engineRef.current?.showToast) {
        engineRef.current.showToast(msg);
      }
      restoreAudio();
      if (speak) speakFeedback(msg);
      setTimeout(() => {
        if (isOverlayOpenRef.current) {
          closeOverlay();
        }
      }, delayMs);
    },
    [clearTimers, closeOverlay, restoreAudio, speakFeedback]
  );

  const executeCommand = useCallback(
    async (rawCommand) => {
      const cleaned = String(rawCommand || '')
        .trim()
        .replace(/^(please|zara|can you|hey|suno|ok)\s+/i, '')
        .trim();

      if (!cleaned) return;

      // Deduplicate rapid double-triggers of the same spoken phrase
      const now = Date.now();
      if (lastExecutedRef.current.text === cleaned.toLowerCase() && now - lastExecutedRef.current.ts < 2200) {
        return;
      }
      lastExecutedRef.current = { text: cleaned.toLowerCase(), ts: now };

      clearTimers();
      setAssistantStatus('processing');
      setTranscript(cleaned);

      const eng = engineRef.current;
      const lower = cleaned.toLowerCase();

      // 1. Sleep timer
      const cancelSleep = /^(cancel|stop|clear|off)\s+sleep\s*timer/i.test(lower);
      if (cancelSleep) {
        eng?.clearSleepTimer?.();
        finishWithFeedback('Sleep timer cancelled');
        return;
      }
      const sleepMatch =
        lower.match(/sleep\s*timer\s*(?:for\s*)?(\d+)\s*(?:min|minute|minutes)?/i) ||
        lower.match(/(\d+)\s*(?:min|minute|minutes)\s*sleep\s*timer/i);
      if (sleepMatch) {
        const mins = Math.max(1, Math.min(180, parseInt(sleepMatch[1] || sleepMatch[2], 10)));
        eng?.setSleepTimer?.(mins);
        finishWithFeedback(`Sleep timer set for ${mins} minutes`);
        return;
      }

      // 2. Playback Controls
      if (/^(next|skip|agla|next song|next track|aage|change song|gaana badlo)$/i.test(lower)) {
        eng?.nextTrack?.();
        finishWithFeedback('Playing next song');
        return;
      }

      if (/^(previous|prev|back|pichla|previous song|last song|peeche)$/i.test(lower)) {
        eng?.prevTrack?.();
        finishWithFeedback('Playing previous song');
        return;
      }

      if (/^(pause|stop|roko|band karo|ruk jao|pause music|stop music|gaana roko)$/i.test(lower)) {
        if (eng?.isPlaying) eng.togglePlay?.();
        finishWithFeedback('Music paused');
        return;
      }

      if (/^(resume|chalao|continue|start|play music|gaana chalao|resume music)$/i.test(lower)) {
        if (eng && !eng.isPlaying) eng.togglePlay?.();
        finishWithFeedback('Resuming music');
        return;
      }

      // 3. Volume & Mute
      if (/^(mute|silent|awaz band|chup|mute volume)$/i.test(lower)) {
        eng?.setIsMuted?.(true);
        finishWithFeedback('Volume muted');
        return;
      }

      if (/^(unmute|awaz kholo|sound on|unmute volume)$/i.test(lower)) {
        eng?.setIsMuted?.(false);
        finishWithFeedback('Volume unmuted');
        return;
      }

      if (/volume\s*(full|max|100|tej)|full volume/i.test(lower)) {
        eng?.setIsMuted?.(false);
        preDuckVolumeRef.current = 1;
        eng?.setVolume?.(1);
        finishWithFeedback('Volume set to full');
        return;
      }

      if (/volume\s*(up|high|badhao|increase|louder)|louder|awaz badhao/i.test(lower)) {
        const base = preDuckVolumeRef.current ?? eng?.volume ?? 0.7;
        const nextVol = Math.min(1, Number((base + 0.2).toFixed(2)));
        eng?.setIsMuted?.(false);
        preDuckVolumeRef.current = nextVol;
        eng?.setVolume?.(nextVol);
        finishWithFeedback(`Volume ${Math.round(nextVol * 100)}%`);
        return;
      }

      if (/volume\s*(down|low|kam|decrease|quieter)|quieter|awaz kam/i.test(lower)) {
        const base = preDuckVolumeRef.current ?? eng?.volume ?? 0.7;
        const nextVol = Math.max(0.05, Number((base - 0.2).toFixed(2)));
        preDuckVolumeRef.current = nextVol;
        eng?.setVolume?.(nextVol);
        finishWithFeedback(`Volume ${Math.round(nextVol * 100)}%`);
        return;
      }

      // 4. Like / Shuffle / Repeat
      if (/^(like|like this|like this song|favorite|favourite|pasand|dil|save this song)$/i.test(lower)) {
        if (eng?.currentTrack) {
          onLikeCurrentTrackRef.current?.();
          finishWithFeedback(`Liked ${eng.currentTrack.title}`);
        } else {
          finishWithFeedback('No song playing right now');
        }
        return;
      }

      if (/^(shuffle|toggle shuffle|shuffle on|shuffle off)$/i.test(lower)) {
        eng?.toggleShuffle?.();
        finishWithFeedback('Shuffle toggled');
        return;
      }

      if (/^(repeat|loop|toggle repeat|repeat song)$/i.test(lower)) {
        eng?.cycleRepeat?.();
        finishWithFeedback('Repeat mode updated');
        return;
      }

      // 5. Play Song / Artist / Mood (English + Hindi/Hinglish)
      let songQuery = cleaned
        .replace(/^(play|search|find|baja|bajao|lagao|sunao|chalao)\s+/i, '')
        .replace(/\s+(bajao|lagao|sunao|chalao|play karo|song|gaana)$/i, '')
        .trim();

      if (!songQuery) songQuery = cleaned;

      if (typeof onVoicePlayQueryRef.current === 'function') {
        try {
          const playedTrack = await onVoicePlayQueryRef.current(songQuery);
          if (playedTrack?.title) {
            finishWithFeedback(`Playing ${playedTrack.title}`);
          } else {
            finishWithFeedback(`No match found for "${songQuery}"`, false, 1800);
          }
        } catch (_) {
          finishWithFeedback(`Couldn't find "${songQuery}"`, false, 1800);
        }
      } else {
        closeOverlay();
      }
    },
    [clearTimers, closeOverlay, finishWithFeedback]
  );

  const scheduleCommandTimeout = useCallback(() => {
    if (commandTimeoutRef.current) clearTimeout(commandTimeoutRef.current);
    commandTimeoutRef.current = setTimeout(() => {
      if (isOverlayOpenRef.current && modeRef.current === 'command') {
        finishWithFeedback("Didn't catch that. Tap mic to try again.", false, 1500);
      }
    }, 6000);
  }, [finishWithFeedback]);

  const startRecognitionLoop = useCallback(
    (initialMode = 'wake') => {
      if (!SpeechRecognition) return false;
      if (recognitionRef.current) {
        modeRef.current = initialMode;
        return true;
      }

      try {
        const rec = new SpeechRecognition();
        rec.continuous = true;
        rec.interimResults = true;
        rec.lang = 'en-IN';
        rec.maxAlternatives = 1;

        rec.onresult = (event) => {
          let latestTranscript = '';
          let isFinal = false;

          for (let i = event.resultIndex; i < event.results.length; i++) {
            const res = event.results[i];
            if (res?.[0]?.transcript) {
              latestTranscript += res[0].transcript;
              if (res.isFinal) isFinal = true;
            }
          }

          const cleanText = latestTranscript.trim();
          if (!cleanText) return;

          if (modeRef.current === 'command') {
            setTranscript(cleanText);
            scheduleCommandTimeout();

            if (isFinal) {
              const stripped = extractWakeWordCommand(cleanText);
              const cmd = stripped.woke ? stripped.command || cleanText : cleanText;
              if (cmd) executeCommand(cmd);
            }
            return;
          }

          if (modeRef.current === 'wake') {
            const { woke, command } = extractWakeWordCommand(cleanText);
            if (!woke) return;

            if (command) {
              // One-sentence command: wait for final or brief 450ms settle
              if (isFinal) {
                duckAudio();
                isOverlayOpenRef.current = true;
                setIsOverlayOpen(true);
                setAssistantStatus('processing');
                setTranscript(command);
                modeRef.current = 'command';
                executeCommand(command);
              } else {
                if (settleTimerRef.current) clearTimeout(settleTimerRef.current);
                settleTimerRef.current = setTimeout(() => {
                  if (modeRef.current === 'wake') {
                    duckAudio();
                    isOverlayOpenRef.current = true;
                    setIsOverlayOpen(true);
                    setAssistantStatus('processing');
                    setTranscript(command);
                    modeRef.current = 'command';
                    executeCommand(command);
                  }
                }, 550);
              }
            } else {
              // Two-step wake prompt: "Masakali" -> open overlay + listen 6s
              duckAudio();
              playWakeChime();
              modeRef.current = 'command';
              isOverlayOpenRef.current = true;
              setIsOverlayOpen(true);
              setAssistantStatus('listening');
              setTranscript('');
              setFeedbackText('');
              scheduleCommandTimeout();
            }
          }
        };

        rec.onerror = (event) => {
          const errCode = event?.error;
          if (errCode === 'not-allowed' || errCode === 'service-not-allowed') {
            setPermissionDenied(true);
            wakeEnabledRef.current = false;
            setWakeEnabled(false);
            recognitionRef.current = null;
            modeRef.current = 'idle';
            if (isOverlayOpenRef.current) {
              finishWithFeedback('Allow microphone permission to use Masakali Voice', false, 2200);
            } else {
              engineRef.current?.showToast?.('Allow microphone permission for "Masakali" voice');
            }
            return;
          }
          // Silently ignore 'no-speech' and 'aborted'
        };

        rec.onend = () => {
          recognitionRef.current = null;
          if (restartTimerRef.current) clearTimeout(restartTimerRef.current);

          if (wakeEnabledRef.current || modeRef.current === 'command') {
            restartTimerRef.current = setTimeout(() => {
              if (wakeEnabledRef.current || modeRef.current === 'command') {
                startRecognitionLoop(modeRef.current === 'command' ? 'command' : 'wake');
              }
            }, 350);
          }
        };

        recognitionRef.current = rec;
        modeRef.current = initialMode;
        rec.start();
        return true;
      } catch (_) {
        recognitionRef.current = null;
        return false;
      }
    },
    [SpeechRecognition, duckAudio, executeCommand, finishWithFeedback, scheduleCommandTimeout]
  );

  // Sync background wake-word listener with wakeEnabled state
  useEffect(() => {
    if (!isSupported) return;

    if (wakeEnabled) {
      startRecognitionLoop(isOverlayOpenRef.current ? 'command' : 'wake');
    } else if (!isOverlayOpenRef.current) {
      modeRef.current = 'idle';
      if (restartTimerRef.current) clearTimeout(restartTimerRef.current);
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch (_) {}
        recognitionRef.current = null;
      }
    }
  }, [isSupported, wakeEnabled, startRecognitionLoop]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      clearTimers();
      if (restartTimerRef.current) clearTimeout(restartTimerRef.current);
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch (_) {}
        recognitionRef.current = null;
      }
      restoreAudio();
    };
  }, [clearTimers, restoreAudio]);

  const startManualListening = useCallback(() => {
    if (!isSupported) {
      engineRef.current?.showToast?.('Voice assistant requires Chrome, Edge, or Android browser');
      return;
    }

    setPermissionDenied(false);
    duckAudio();
    playWakeChime();
    modeRef.current = 'command';
    isOverlayOpenRef.current = true;
    setIsOverlayOpen(true);
    setAssistantStatus('listening');
    setTranscript('');
    setFeedbackText('');
    scheduleCommandTimeout();

    const started = startRecognitionLoop('command');
    if (!started) {
      finishWithFeedback('Could not start microphone', false, 1600);
    }
  }, [isSupported, duckAudio, scheduleCommandTimeout, startRecognitionLoop, finishWithFeedback]);

  const toggleWakeMode = useCallback(() => {
    if (!isSupported) {
      engineRef.current?.showToast?.('Voice wake-word requires Chrome, Edge, or Android browser');
      return;
    }
    setPermissionDenied(false);
    setWakeEnabled((prev) => {
      const next = !prev;
      engineRef.current?.showToast?.(
        next ? 'Hands-free "Masakali" wake word ON' : 'Hands-free "Masakali" wake word OFF'
      );
      return next;
    });
  }, [isSupported]);

  const toggleTtsFeedback = useCallback(() => {
    setTtsEnabled((prev) => !prev);
  }, []);

  return {
    isSupported,
    wakeEnabled,
    ttsEnabled,
    permissionDenied,
    isOverlayOpen,
    assistantStatus,
    transcript,
    feedbackText,
    startManualListening,
    closeOverlay,
    toggleWakeMode,
    toggleTtsFeedback
  };
}
