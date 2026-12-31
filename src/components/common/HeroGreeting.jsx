import React, { useState, useEffect } from 'react';

function getMasakaliTimeMoment(date = new Date()) {
  const hour = date.getHours();
  const timeLabel = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  if (hour >= 5 && hour < 11) {
    return {
      id: 'first-light',
      eyebrow: 'FIRST LIGHT • DAWN FREQUENCY',
      lead: 'Wake the',
      accent: 'stillness.',
      sub: 'Soft acoustics & clean air for your first flight.',
      accentClass: 'from-cyan-300 via-teal-200 to-emerald-400',
      dotClass: 'bg-cyan-400',
      timeLabel
    };
  }
  if (hour >= 11 && hour < 16) {
    return {
      id: 'solar-drift',
      eyebrow: 'SOLAR DRIFT • MIDDAY PULSE',
      lead: 'Stay in your',
      accent: 'orbit.',
      sub: 'Steady rhythm, zero noise, uninterrupted flow.',
      accentClass: 'from-emerald-300 via-cyan-300 to-sky-400',
      dotClass: 'bg-[#1DB954]',
      timeLabel
    };
  }
  if (hour >= 16 && hour < 20) {
    return {
      id: 'golden-hour',
      eyebrow: 'GOLDEN HOUR • DUSK HORIZON',
      lead: 'Let the skyline',
      accent: 'fade.',
      sub: 'Warm melodies as the day slows its wings.',
      accentClass: 'from-amber-300 via-orange-300 to-rose-400',
      dotClass: 'bg-amber-400',
      timeLabel
    };
  }
  if (hour >= 20 && hour <= 23) {
    return {
      id: 'night-flight',
      eyebrow: 'NIGHT FLIGHT • AFTERGLOW',
      lead: 'The city quiets',
      accent: 'down.',
      sub: 'Deep clarity & late-evening sound, ad-free.',
      accentClass: 'from-violet-300 via-fuchsia-300 to-cyan-300',
      dotClass: 'bg-violet-400',
      timeLabel
    };
  }
  return {
    id: 'midnight',
    eyebrow: 'MIDNIGHT • ZERO GRAVITY',
    lead: 'Just you and the',
    accent: 'sound.',
    sub: 'Pure AMOLED silence—only the music stays awake.',
    accentClass: 'from-cyan-300 via-indigo-300 to-violet-400',
    dotClass: 'bg-indigo-400',
    timeLabel
  };
}

export default function HeroGreeting() {
  const [moment, setMoment] = useState(() => getMasakaliTimeMoment());

  useEffect(() => {
    const sync = () => setMoment(getMasakaliTimeMoment());
    const timer = setInterval(sync, 60000);
    return () => clearInterval(timer);
  }, []);

  const sparkles = [
    { top: '12%', right: '8%', size: 3, delay: '0s', duration: '4.4s', cls: 'ny27-sparkle' },
    { top: '42%', right: '19%', size: 2, delay: '1.1s', duration: '5.2s', cls: 'ny27-sparkle' },
    { top: '24%', right: '32%', size: 2.5, delay: '0.6s', duration: '6.8s', cls: 'ny27-particle' },
    { bottom: '18%', right: '12%', size: 2, delay: '2s', duration: '7.4s', cls: 'ny27-particle' },
    { top: '10%', left: '52%', size: 2, delay: '1.6s', duration: '5.8s', cls: 'ny27-sparkle' },
    { bottom: '28%', right: '26%', size: 1.5, delay: '2.7s', duration: '6.2s', cls: 'ny27-particle' }
  ];

  return (
    <div className="relative flex flex-col gap-2 pt-1 pb-2 animate-in fade-in slide-in-from-bottom-2 duration-500 overflow-hidden rounded-2xl">
      {/* Subtle champagne-gold ambient glow & tiny celebratory particles */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-10 right-0 w-44 h-28 rounded-full opacity-35 blur-3xl"
        style={{ background: 'radial-gradient(circle, rgba(229,193,123,0.45) 0%, rgba(229,193,123,0) 70%)' }}
      />
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
        {sparkles.map((sp, idx) => (
          <span
            key={idx}
            className={`absolute rounded-full bg-[#f3ddb0] ${sp.cls}`}
            style={{
              top: sp.top,
              right: sp.right,
              bottom: sp.bottom,
              left: sp.left,
              width: `${sp.size}px`,
              height: `${sp.size}px`,
              animationDelay: sp.delay,
              animationDuration: sp.duration,
              boxShadow: '0 0 6px rgba(246, 231, 193, 0.75)'
            }}
          />
        ))}
      </div>

      {/* Top row: Eyebrow + Premium 2027 Year Badge + Time */}
      <div className="relative z-10 flex items-center justify-between gap-2 min-w-0 flex-wrap">
        <div className="inline-flex items-center gap-2 min-w-0">
          <span className={`w-1.5 h-1.5 rounded-full shrink-0 animate-pulse ${moment.dotClass}`} />
          <span
            className="text-[10px] sm:text-[11px] font-semibold tracking-[0.22em] uppercase text-zinc-400 truncate"
            style={{ fontFamily: "'Outfit', sans-serif" }}
          >
            {moment.eyebrow}
          </span>
        </div>

        <div className="inline-flex items-center gap-2 shrink-0">
          <span
            className="ny27-badge-glow inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border border-[#e5c17b]/35 bg-[#e5c17b]/[0.06] text-[10px] sm:text-[11px] font-bold tracking-[0.18em] uppercase"
            style={{ fontFamily: "'Outfit', sans-serif" }}
            aria-label="New Year 2027 Edition"
          >
            <span className="w-1 h-1 rounded-full bg-[#f6e7c1] ny27-sparkle" />
            <span className="ny27-gold-text">2027</span>
          </span>
          <span className="text-[10px] sm:text-[11px] font-mono text-zinc-500 tabular-nums shrink-0">
            {moment.timeLabel}
          </span>
        </div>
      </div>

      {/* Headline with restrained glowing 2027 numeral accent on the right (desktop/tablet) */}
      <div className="relative z-10 flex items-end justify-between gap-4">
        <div className="min-w-0 flex-1">
          <h1
            className="text-2xl sm:text-3xl md:text-4xl font-extrabold tracking-tight text-white leading-[1.12]"
            style={{ fontFamily: "'Syne', 'Outfit', sans-serif" }}
          >
            {moment.lead}{' '}
            <span className={`bg-gradient-to-r ${moment.accentClass} bg-clip-text text-transparent`}>
              {moment.accent}
            </span>
          </h1>

          <p
            className="mt-1 text-xs sm:text-sm text-zinc-400 font-normal leading-relaxed max-w-xl"
            style={{ fontFamily: "'Outfit', sans-serif" }}
          >
            {moment.sub}
          </p>
        </div>

        <span
          aria-hidden="true"
          className="hidden sm:inline-block select-none text-3xl md:text-5xl font-extrabold tracking-tighter leading-none opacity-80 ny27-gold-text shrink-0 pb-0.5"
          style={{
            fontFamily: "'Syne', 'Outfit', sans-serif",
            filter: 'drop-shadow(0 0 14px rgba(229, 193, 123, 0.22))'
          }}
        >
          2027
        </span>
      </div>

      {/* Subtle tasteful New Year 2027 greeting */}
      <div
        className="relative z-10 inline-flex items-center gap-2 pt-0.5 text-[11px] text-zinc-400/90"
        style={{ fontFamily: "'Outfit', sans-serif" }}
      >
        <span className="h-px w-4 bg-gradient-to-r from-[#e5c17b]/70 to-transparent shrink-0" />
        <span className="tracking-wide">
          <span className="ny27-gold-text font-semibold">New Frequencies, New Beginnings</span>
          <span className="text-zinc-500"> · Happy New Year 2027</span>
        </span>
      </div>
    </div>
  );
}
