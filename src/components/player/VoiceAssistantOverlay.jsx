import React from 'react';
import { Mic, X, Sparkles, Volume2, VolumeX } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext';

const QUICK_HINTS = [
  'Play Kesariya',
  'Next song',
  'Arijit Singh bajao',
  'Like this song',
  'Sleep timer 15 minutes'
];

export default function VoiceAssistantOverlay({
  isOpen,
  status,
  transcript,
  feedbackText,
  ttsEnabled,
  onToggleTts,
  onClose
}) {
  const { isDark } = useTheme();

  if (!isOpen) return null;

  const isListening = status === 'listening';
  const isProcessing = status === 'processing';
  const isFeedback = status === 'feedback';

  return (
    <div
      className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-md p-4 animate-in fade-in duration-200"
      role="dialog"
      aria-modal="true"
      aria-label="Masakali Voice Assistant"
    >
      {/* Backdrop tap to dismiss */}
      <div className="absolute inset-0" onClick={onClose} />

      <div
        className={`relative z-10 w-full max-w-md rounded-3xl border p-6 shadow-2xl overflow-hidden transition-all ${
          isDark
            ? 'bg-zinc-950/95 border-white/10 text-white'
            : 'bg-white/95 border-zinc-200 text-zinc-950'
        }`}
      >
        {/* Top Alexa-style glowing cyan-to-emerald light bar */}
        <div
          className={`absolute top-0 left-0 right-0 h-1.5 bg-gradient-to-r from-cyan-400 via-[#1DB954] to-emerald-400 ${
            isListening || isProcessing ? 'animate-pulse' : ''
          }`}
        />

        {/* Header Row */}
        <div className="flex items-center justify-between mb-5">
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center justify-center w-7 h-7 rounded-full bg-[#1DB954]/15 text-[#1DB954]">
              <Sparkles className="w-4 h-4" />
            </span>
            <span className="text-sm font-bold tracking-tight">Masakali Voice</span>
          </div>

          <div className="flex items-center gap-1.5">
            {onToggleTts && (
              <button
                type="button"
                onClick={onToggleTts}
                className={`p-2 rounded-full transition-colors ${
                  isDark
                    ? 'hover:bg-white/10 text-zinc-400 hover:text-white'
                    : 'hover:bg-zinc-100 text-zinc-500 hover:text-zinc-900'
                }`}
                title={ttsEnabled ? 'Mute voice replies' : 'Enable voice replies'}
                aria-label={ttsEnabled ? 'Mute voice replies' : 'Enable voice replies'}
              >
                {ttsEnabled ? <Volume2 className="w-4 h-4 text-[#1DB954]" /> : <VolumeX className="w-4 h-4" />}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className={`p-2 rounded-full transition-colors ${
                isDark
                  ? 'hover:bg-white/10 text-zinc-400 hover:text-white'
                  : 'hover:bg-zinc-100 text-zinc-500 hover:text-zinc-900'
              }`}
              aria-label="Close voice assistant"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Center Pulsing Mic + Soundwave */}
        <div className="flex flex-col items-center text-center py-3 space-y-4">
          <div className="relative flex items-center justify-center">
            {isListening && (
              <>
                <span className="absolute w-24 h-24 rounded-full bg-[#1DB954]/20 animate-ping" />
                <span className="absolute w-20 h-20 rounded-full bg-cyan-400/20 animate-pulse" />
              </>
            )}
            <div
              className={`relative w-16 h-16 rounded-full flex items-center justify-center shadow-lg transition-transform ${
                isListening
                  ? 'bg-gradient-to-br from-cyan-400 to-[#1DB954] text-black scale-105'
                  : isProcessing
                  ? 'bg-[#1DB954]/25 text-[#1DB954] border border-[#1DB954]/50'
                  : 'bg-zinc-800 text-white'
              }`}
            >
              <Mic className={`w-7 h-7 ${isListening ? 'animate-pulse' : ''}`} />
            </div>
          </div>

          {/* Animated CSS equalizer wave bars while listening */}
          {isListening && (
            <div className="flex items-center justify-center gap-1 h-6" aria-hidden="true">
              {[0, 1, 2, 3, 4, 5, 6].map((bar) => (
                <span
                  key={bar}
                  className="w-1 rounded-full bg-gradient-to-t from-[#1DB954] to-cyan-400 animate-pulse"
                  style={{
                    height: `${10 + ((bar * 7) % 14)}px`,
                    animationDelay: `${bar * 90}ms`,
                    animationDuration: '650ms'
                  }}
                />
              ))}
            </div>
          )}

          {/* Status & Transcript */}
          <div className="space-y-1.5 min-h-[56px] flex flex-col justify-center">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#1DB954]">
              {isListening
                ? 'Listening…'
                : isProcessing
                ? 'Running command…'
                : isFeedback
                ? 'Done'
                : 'Ready'}
            </p>
            <p
              className={`text-base sm:text-lg font-bold leading-snug ${
                isDark ? 'text-white' : 'text-zinc-900'
              }`}
            >
              {feedbackText
                ? feedbackText
                : transcript
                ? `"${transcript}"`
                : 'Say a song, artist, or command'}
            </p>
          </div>
        </div>

        {/* Quick Hint Chips */}
        <div className="mt-4 pt-4 border-t border-white/10">
          <p className={`text-[11px] font-medium mb-2 ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>
            Try saying:
          </p>
          <div className="flex flex-wrap gap-1.5">
            {QUICK_HINTS.map((hint) => (
              <span
                key={hint}
                className={`text-[11px] px-2.5 py-1 rounded-full border ${
                  isDark
                    ? 'bg-zinc-900/90 border-white/10 text-zinc-300'
                    : 'bg-zinc-100 border-zinc-200 text-zinc-700'
                }`}
              >
                “{hint}”
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
