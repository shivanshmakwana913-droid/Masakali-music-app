import React, { useEffect, useRef } from 'react';
import {
  X, Sliders, FastForward, Mic2, Scissors
} from 'lucide-react';
import { useTheme } from '../../context/ThemeContext';

export default function AudioStudioDrawer({ isOpen, onClose, engine, onOpenClipper }) {
  const { isDark } = useTheme();

  const {
    playbackSpeed,
    setPlaybackSpeed,
    isKaraokeMode,
    toggleKaraoke,
    analyserNode,
    isPlaying
  } = engine;

  const canvasRef = useRef(null);
  const animationRef = useRef(null);

  // Real-time Visualizer Canvas using AnalyserNode
  useEffect(() => {
    if (!isOpen || !canvasRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    const bufferLength = analyserNode ? analyserNode.frequencyBinCount : 32;
    const dataArray = new Uint8Array(bufferLength);

    let lastDrawAt = 0;
    const render = (now = 0) => {
      if (document.hidden) {
        animationRef.current = null;
        return;
      }
      animationRef.current = requestAnimationFrame(render);
      if (now - lastDrawAt < 42) return; // ~24fps cap saves mobile battery
      lastDrawAt = now;

      const width = canvas.width;
      const height = canvas.height;
      ctx.clearRect(0, 0, width, height);

      if (analyserNode && isPlaying) {
        analyserNode.getByteFrequencyData(dataArray);
      } else {
        for (let i = 0; i < bufferLength; i++) {
          dataArray[i] = Math.max(8, Math.sin((i / bufferLength) * Math.PI) * 20);
        }
      }

      const barWidth = (width / bufferLength) * 2.2;
      const gradient = ctx.createLinearGradient(0, height, 0, 0);
      if (isDark) {
        gradient.addColorStop(0, '#FFFFFF');
        gradient.addColorStop(1, '#52525B');
      } else {
        gradient.addColorStop(0, '#09090B');
        gradient.addColorStop(1, '#A1A1AA');
      }
      ctx.fillStyle = gradient;

      let x = 0;
      for (let i = 0; i < bufferLength; i++) {
        const barHeight = (dataArray[i] / 255) * height * 0.9;
        ctx.fillRect(x, height - barHeight, barWidth - 2, barHeight);
        x += barWidth;
      }
    };

    const handleVisibility = () => {
      if (document.hidden) {
        if (animationRef.current) {
          cancelAnimationFrame(animationRef.current);
          animationRef.current = null;
        }
      } else if (!animationRef.current) {
        render();
      }
    };

    if (!document.hidden) render();
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      if (animationRef.current) cancelAnimationFrame(animationRef.current);
    };
  }, [isOpen, analyserNode, isPlaying, isDark]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-stretch justify-end bg-black/65 backdrop-blur-sm transition-opacity">
      {/* Tap backdrop to close */}
      <div className="absolute inset-0" onClick={onClose} />

      {/* Mobile Bottom Sheet / Desktop Side Drawer with strict scroll containment */}
      <div
        className={`relative z-10 w-full sm:w-[460px] max-h-[82vh] sm:max-h-full sm:h-full flex flex-col overflow-hidden rounded-t-3xl sm:rounded-none border-t sm:border-t-0 sm:border-l shadow-2xl transition-colors ${
          isDark ? 'bg-zinc-950 border-zinc-800 text-white' : 'bg-white border-zinc-200 text-zinc-950'
        }`}
      >
        {/* Sticky Header */}
        <div className={`shrink-0 flex items-center justify-between px-5 py-4 border-b ${
          isDark ? 'border-zinc-800 bg-zinc-950' : 'border-zinc-200 bg-white'
        }`}>
          <div className="flex items-center gap-2.5">
            <div className={`p-2 rounded-xl border ${
              isDark ? 'bg-zinc-900 border-zinc-800 text-white' : 'bg-zinc-100 border-zinc-200 text-black'
            }`}>
              <Sliders className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold flex items-center gap-2">
                <span>Audio Studio</span>
                <span className={`text-[10px] font-mono px-2 py-0.5 rounded-full border ${
                  isDark ? 'bg-zinc-800 border-zinc-700 text-zinc-300' : 'bg-zinc-100 border-zinc-200 text-zinc-700'
                }`}>
                  DSP
                </span>
              </h3>
              <p className={`text-xs ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>
                10-Band EQ, Spatial, Ambience & Ringtone
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className={`w-11 h-11 rounded-full flex items-center justify-center transition-colors ${
              isDark ? 'text-zinc-400 hover:text-white hover:bg-zinc-900' : 'text-zinc-600 hover:text-black hover:bg-zinc-100'
            }`}
            aria-label="Close Audio Studio"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Inner Controls Area */}
        <div className="flex-1 overflow-y-auto overscroll-contain pb-24 px-5 py-4 space-y-4">

          {/* 1. Quick Audio Modes */}
          <section className={`p-4 rounded-2xl border space-y-3 ${
            isDark ? 'bg-zinc-900/60 border-zinc-800' : 'bg-zinc-100 border-zinc-200'
          }`}>
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider opacity-75">Audio Controls</span>
            </div>

            <div className="grid grid-cols-1 gap-2">
              <button
                onClick={toggleKaraoke}
                className={`p-3 rounded-xl border text-left transition-all ${
                  isKaraokeMode
                    ? isDark ? 'bg-white text-black border-white font-bold' : 'bg-black text-white border-black font-bold'
                    : isDark ? 'bg-zinc-950/60 border-zinc-800 text-zinc-300' : 'bg-white border-zinc-200 text-zinc-700'
                }`}
              >
                <div className="flex items-center gap-1.5 text-xs font-bold">
                  <Mic2 className="w-3.5 h-3.5 shrink-0" />
                  <span>Live Karaoke</span>
                </div>
                <div className="text-[10px] opacity-65 mt-0.5">{isKaraokeMode ? 'Vocals Muted' : 'Vocal Remover'}</div>
              </button>
            </div>

            {/* Compact Speed Slider */}
            <div className="pt-1 space-y-2.5">
              <div className="flex items-center justify-between gap-3 text-xs">
                <span className="font-semibold flex items-center gap-1.5 w-24 shrink-0">
                  <FastForward className="w-3.5 h-3.5" /> Speed
                </span>
                <input
                  type="range"
                  min="0.5"
                  max="2.0"
                  step="0.05"
                  value={playbackSpeed}
                  onChange={(e) => setPlaybackSpeed(parseFloat(e.target.value))}
                  className={`flex-1 cursor-pointer ${isDark ? 'accent-white' : 'accent-black'}`}
                />
                <span className="font-mono font-bold w-11 text-right">{playbackSpeed.toFixed(2)}x</span>
              </div>
            </div>
          </section>

          {/* 2. Live Audio Visualizer */}
          <section className={`p-4 rounded-2xl border space-y-3 ${
            isDark ? 'bg-zinc-900/60 border-zinc-800' : 'bg-zinc-100 border-zinc-200'
          }`}>
            <canvas
              ref={canvasRef}
              width={400}
              height={52}
              className={`w-full h-[52px] rounded-xl ${isDark ? 'bg-black' : 'bg-white'}`}
            />
          </section>

          {/* 3. 1-Tap 30s Ringtone Cutter */}
          {onOpenClipper && (
            <button
              onClick={() => {
                onClose();
                onOpenClipper(engine.currentTrack);
              }}
              className={`w-full p-4 rounded-2xl border font-bold text-xs flex items-center justify-between hover:scale-[1.01] active:scale-95 transition-all shadow-sm ${
                isDark ? 'bg-zinc-900 hover:bg-zinc-800 border-zinc-800 text-white' : 'bg-zinc-100 hover:bg-zinc-200 border-zinc-200 text-zinc-900'
              }`}
            >
              <div className="flex items-center gap-3">
                <div className={`p-2 rounded-xl border ${
                  isDark ? 'bg-zinc-800 border-zinc-700 text-white' : 'bg-zinc-200 border-zinc-300 text-black'
                }`}>
                  <Scissors className="w-4 h-4" />
                </div>
                <div className="text-left">
                  <span className="text-xs font-bold block">Cut Ringtone / 30s Status Clip</span>
                  <span className={`text-[11px] font-normal ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>
                    Export 30s clip at current playback speed
                  </span>
                </div>
              </div>
              <span className={`text-[10px] font-mono px-2.5 py-1 rounded-xl font-bold ${
                isDark ? 'bg-white text-black' : 'bg-black text-white'
              }`}>
                CLIP
              </span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
