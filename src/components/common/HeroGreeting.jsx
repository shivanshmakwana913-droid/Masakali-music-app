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

  return (
    <div className="relative flex flex-col gap-1.5 pt-1 pb-1 animate-in fade-in slide-in-from-bottom-2 duration-500">
      <div className="flex items-center justify-between gap-2 min-w-0">
        <div className="inline-flex items-center gap-2 min-w-0">
          <span className={`w-1.5 h-1.5 rounded-full shrink-0 animate-pulse ${moment.dotClass}`} />
          <span
            className="text-[10px] sm:text-[11px] font-semibold tracking-[0.22em] uppercase text-zinc-400 truncate"
            style={{ fontFamily: "'Outfit', sans-serif" }}
          >
            {moment.eyebrow}
          </span>
        </div>
        <span className="text-[10px] sm:text-[11px] font-mono text-zinc-500 tabular-nums shrink-0">
          {moment.timeLabel}
        </span>
      </div>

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
        className="text-xs sm:text-sm text-zinc-400 font-normal leading-relaxed max-w-xl"
        style={{ fontFamily: "'Outfit', sans-serif" }}
      >
        {moment.sub}
      </p>
    </div>
  );
}
