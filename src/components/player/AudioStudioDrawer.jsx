import React, { useEffect, useRef } from 'react';
import {
  X, Sliders, Waves, Radio, RotateCcw, Activity, Gauge,
  FastForward, Mic2, Scissors
} from 'lucide-react';
import { EQ_FREQUENCIES, EQ_PRESETS } from '../../hooks/useAudioEngine';
import { useTheme } from '../../context/ThemeContext';

export default function AudioStudioDrawer({ isOpen, onClose, engine, onOpenClipper }) {
  const { isDark } = useTheme();

  const {
    eqGains,
    setEqBand,
    activePreset,
    applyPreset,
    isSlowedReverb,
    toggleSlowedReverb,
    playbackSpeed,
    setPlaybackSpeed,
    is8DActive,
    toggle8D,
    isKaraokeMode,
    toggleKaraoke,
    isVolumeLeveler,
    toggleVolumeLeveler,
    rainLevel = 0,
    setRainLevel,
    vinylLevel = 0,
    setVinylLevel,
    isBassHaptics,
    toggleBassHaptics,
    isCommuteMode,
    toggleCommuteMode,
    panPosition,
    crossfadeDuration,
    setCrossfadeDuration,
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
              <span className="text-xs font-bold uppercase tracking-wider opacity-75">Quick Audio Modes</span>
              {is8DActive && (
                <span className="text-[10px] font-mono opacity-75">
                  L {panPosition < 0 ? '◀' : '•'} {panPosition > 0 ? '▶' : '•'} R
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={toggleSlowedReverb}
                className={`p-3 rounded-xl border text-left transition-all ${
                  isSlowedReverb
                    ? isDark ? 'bg-white text-black border-white font-bold' : 'bg-black text-white border-black font-bold'
                    : isDark ? 'bg-zinc-950/60 border-zinc-800 text-zinc-300' : 'bg-white border-zinc-200 text-zinc-700'
                }`}
              >
                <div className="flex items-center gap-1.5 text-xs font-bold">
                  <Waves className="w-3.5 h-3.5 shrink-0" />
                  <span>Slowed + Reverb</span>
                </div>
                <div className="text-[10px] opacity-65 mt-0.5">{isSlowedReverb ? 'Active (0.85x)' : 'Off'}</div>
              </button>

              <button
                onClick={toggle8D}
                className={`p-3 rounded-xl border text-left transition-all ${
                  is8DActive
                    ? isDark ? 'bg-white text-black border-white font-bold' : 'bg-black text-white border-black font-bold'
                    : isDark ? 'bg-zinc-950/60 border-zinc-800 text-zinc-300' : 'bg-white border-zinc-200 text-zinc-700'
                }`}
              >
                <div className="flex items-center gap-1.5 text-xs font-bold">
                  <Radio className="w-3.5 h-3.5 shrink-0" />
                  <span>8D Spatial Audio</span>
                </div>
                <div className="text-[10px] opacity-65 mt-0.5">{is8DActive ? '360° Orbit ON' : 'Off'}</div>
              </button>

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

              {toggleVolumeLeveler && (
                <button
                  onClick={toggleVolumeLeveler}
                  className={`p-3 rounded-xl border text-left transition-all ${
                    isVolumeLeveler
                      ? isDark ? 'bg-white text-black border-white font-bold' : 'bg-black text-white border-black font-bold'
                      : isDark ? 'bg-zinc-950/60 border-zinc-800 text-zinc-300' : 'bg-white border-zinc-200 text-zinc-700'
                  }`}
                >
                  <div className="text-xs font-bold">🎚️ Auto-Leveler</div>
                  <div className="text-[10px] opacity-65 mt-0.5">{isVolumeLeveler ? 'Balanced Output' : 'Off'}</div>
                </button>
              )}

              {toggleCommuteMode && (
                <button
                  onClick={toggleCommuteMode}
                  className={`col-span-2 p-3 rounded-xl border text-left transition-all flex items-center justify-between ${
                    isCommuteMode
                      ? 'bg-[#1DB954] text-black border-[#1DB954] font-bold'
                      : isDark ? 'bg-zinc-950/60 border-zinc-800 text-zinc-300' : 'bg-white border-zinc-200 text-zinc-700'
                  }`}
                >
                  <div>
                    <div className="text-xs font-bold">🚆 Commute Mode</div>
                    <div className="text-[10px] opacity-75 mt-0.5">
                      {isCommuteMode ? 'Traffic Vocal Clarity + Auto-Leveler ON' : 'Boost vocals (+4dB) over bus/train noise'}
                    </div>
                  </div>
                  <span className="font-mono text-[10px] font-bold">{isCommuteMode ? 'ON' : 'OFF'}</span>
                </button>
              )}
            </div>

            {/* Compact Speed & Crossfade Sliders */}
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

              <div className="flex items-center justify-between gap-2.5 text-xs">
                <button
                  type="button"
                  onClick={() => setCrossfadeDuration(crossfadeDuration > 0 ? 0 : 3)}
                  className="font-semibold flex items-center gap-1.5 shrink-0"
                  title="Toggle SimpMusic Fade Up / Crossfade"
                >
                  <Gauge className="w-3.5 h-3.5" />
                  <span>Fade Up</span>
                  <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full ${
                    crossfadeDuration > 0
                      ? 'bg-[#1DB954] text-black'
                      : isDark ? 'bg-zinc-800 text-zinc-400' : 'bg-zinc-200 text-zinc-600'
                  }`}>
                    {crossfadeDuration > 0 ? 'ON' : 'OFF'}
                  </span>
                </button>
                <input
                  type="range"
                  min="0"
                  max="12"
                  step="1"
                  value={crossfadeDuration}
                  onChange={(e) => setCrossfadeDuration(parseInt(e.target.value, 10))}
                  className={`flex-1 cursor-pointer ${isDark ? 'accent-white' : 'accent-black'}`}
                />
                <span className="font-mono font-bold w-11 text-right">
                  {crossfadeDuration === 0 ? 'OFF' : `${crossfadeDuration}s`}
                </span>
              </div>
            </div>
          </section>

          {/* 2. 10-Band Equalizer & Presets */}
          <section className={`p-4 rounded-2xl border space-y-3 ${
            isDark ? 'bg-zinc-900/60 border-zinc-800' : 'bg-zinc-100 border-zinc-200'
          }`}>
            <div className="flex items-center justify-between text-xs">
              <span className="font-bold flex items-center gap-1.5 uppercase tracking-wider opacity-75">
                <Activity className="w-3.5 h-3.5" /> 10-Band EQ & Presets
              </span>
              <button
                onClick={() => applyPreset('Flat')}
                className={`text-[11px] flex items-center gap-1 ${
                  isDark ? 'text-zinc-400 hover:text-white' : 'text-zinc-500 hover:text-black'
                }`}
              >
                <RotateCcw className="w-3 h-3" />
                <span>Reset</span>
              </button>
            </div>

            {/* Compact Horizontal Preset Pills */}
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none">
              {Object.keys(EQ_PRESETS).map((presetName) => (
                <button
                  key={presetName}
                  onClick={() => applyPreset(presetName)}
                  className={`shrink-0 px-3 py-1.5 rounded-full text-xs font-medium border transition-all ${
                    activePreset === presetName
                      ? isDark ? 'bg-white text-black border-white font-bold' : 'bg-black text-white border-black font-bold'
                      : isDark ? 'bg-zinc-950/60 text-zinc-400 border-zinc-800 hover:text-white' : 'bg-white text-zinc-600 border-zinc-200 hover:text-black'
                  }`}
                >
                  {presetName}
                </button>
              ))}
            </div>

            <canvas
              ref={canvasRef}
              width={400}
              height={52}
              className={`w-full h-[52px] rounded-xl ${isDark ? 'bg-black' : 'bg-white'}`}
            />

            <div className="grid grid-cols-10 gap-1 sm:gap-2 items-center pt-1">
              {EQ_FREQUENCIES.map((freq, idx) => {
                const gain = eqGains[idx] || 0;
                const label = freq >= 1000 ? `${freq / 1000}k` : `${freq}`;
                return (
                  <div key={freq} className="flex flex-col items-center gap-1.5">
                    <span className={`text-[9px] font-mono ${isDark ? 'text-zinc-400' : 'text-zinc-600'}`}>
                      {gain > 0 ? `+${gain}` : gain}
                    </span>
                    <div className="h-24 flex items-center justify-center">
                      <input
                        type="range"
                        min="-12"
                        max="12"
                        step="1"
                        value={gain}
                        onChange={(e) => setEqBand(idx, parseFloat(e.target.value))}
                        className={`w-20 -rotate-90 cursor-pointer ${isDark ? 'accent-white' : 'accent-black'}`}
                      />
                    </div>
                    <span className={`text-[9px] font-mono font-medium ${isDark ? 'text-zinc-400' : 'text-zinc-600'}`}>
                      {label}
                    </span>
                  </div>
                );
              })}
            </div>
          </section>

          {/* 3. Ambience & Haptics (OFF / 0% by default) */}
          <section className={`p-4 rounded-2xl border space-y-3 ${
            isDark ? 'bg-zinc-900/60 border-zinc-800' : 'bg-zinc-100 border-zinc-200'
          }`}>
            <div className="flex items-center justify-between text-xs">
              <span className="font-bold uppercase tracking-wider opacity-75">Ambience & Haptics</span>
              <span className={`text-[10px] font-mono ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>0-KB AUDIO</span>
            </div>

            {setRainLevel && (
              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="font-semibold">🌧️ Rain Ambience</span>
                  <span className="font-mono font-bold">{Math.round(rainLevel * 100)}%</span>
                </div>
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.05"
                  value={rainLevel}
                  onChange={(e) => setRainLevel(parseFloat(e.target.value))}
                  className={`w-full cursor-pointer ${isDark ? 'accent-white' : 'accent-black'}`}
                />
              </div>
            )}

            {setVinylLevel && (
              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="font-semibold">📻 Vinyl Crackle</span>
                  <span className="font-mono font-bold">{Math.round(vinylLevel * 100)}%</span>
                </div>
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.05"
                  value={vinylLevel}
                  onChange={(e) => setVinylLevel(parseFloat(e.target.value))}
                  className={`w-full cursor-pointer ${isDark ? 'accent-white' : 'accent-black'}`}
                />
              </div>
            )}

            {typeof navigator !== 'undefined' && 'vibrate' in navigator && toggleBassHaptics && (
              <button
                onClick={toggleBassHaptics}
                className={`w-full p-3 rounded-xl border flex items-center justify-between text-xs font-bold transition-all ${
                  isBassHaptics
                    ? isDark ? 'bg-white text-black border-white' : 'bg-black text-white border-black'
                    : isDark ? 'bg-zinc-950/60 border-zinc-800 text-zinc-300' : 'bg-white border-zinc-200 text-zinc-700'
                }`}
              >
                <span>💓 Bass Vibration Haptics</span>
                <span className="font-mono text-[10px]">{isBassHaptics ? 'ON' : 'OFF'}</span>
              </button>
            )}
          </section>

          {/* 4. 1-Tap 30s Ringtone Cutter */}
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
                    Export 30s with active EQ, Reverb & Ambience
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
