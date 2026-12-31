import React, { useEffect, useState } from 'react';

const SESSION_KEY = 'masakali_ny27_seen';

// Precomputed lightweight champagne-gold & pearl particle burst (pure CSS, zero canvas/libs)
const PARTICLES = [
  { tx: '-140px', ty: '-110px', size: 6, delay: '0s', color: '#f6e7c1', shape: 'rounded-full' },
  { tx: '130px', ty: '-125px', size: 5, delay: '0.05s', color: '#e5c17b', shape: 'rounded-sm rotate-45' },
  { tx: '-95px', ty: '-160px', size: 4, delay: '0.08s', color: '#fff4d9', shape: 'rounded-full' },
  { tx: '90px', ty: '-155px', size: 6, delay: '0.03s', color: '#d6b26f', shape: 'rounded-sm rotate-12' },
  { tx: '-175px', ty: '-25px', size: 5, delay: '0.1s', color: '#e5c17b', shape: 'rounded-full' },
  { tx: '175px', ty: '-35px', size: 4, delay: '0.06s', color: '#f6e7c1', shape: 'rounded-sm rotate-45' },
  { tx: '-135px', ty: '75px', size: 5, delay: '0.12s', color: '#fff4d9', shape: 'rounded-full' },
  { tx: '140px', ty: '80px', size: 6, delay: '0.09s', color: '#c79d52', shape: 'rounded-sm rotate-45' },
  { tx: '-60px', ty: '125px', size: 4, delay: '0.14s', color: '#f6e7c1', shape: 'rounded-full' },
  { tx: '65px', ty: '120px', size: 5, delay: '0.11s', color: '#e5c17b', shape: 'rounded-full' },
  { tx: '-25px', ty: '-185px', size: 3.5, delay: '0.07s', color: '#fff4d9', shape: 'rounded-full' },
  { tx: '30px', ty: '-175px', size: 4, delay: '0.04s', color: '#d6b26f', shape: 'rounded-sm rotate-45' },
  { tx: '-160px', ty: '25px', size: 3.5, delay: '0.15s', color: '#f6e7c1', shape: 'rounded-sm rotate-12' },
  { tx: '165px', ty: '20px', size: 4, delay: '0.13s', color: '#fff4d9', shape: 'rounded-full' },
  { tx: '-110px', ty: '115px', size: 4.5, delay: '0.16s', color: '#e5c17b', shape: 'rounded-full' },
  { tx: '112px', ty: '108px', size: 3.5, delay: '0.12s', color: '#f6e7c1', shape: 'rounded-sm rotate-45' },
  { tx: '-5px', ty: '150px', size: 4, delay: '0.18s', color: '#d6b26f', shape: 'rounded-full' },
  { tx: '15px', ty: '-130px', size: 3, delay: '0.09s', color: '#fff4d9', shape: 'rounded-full' }
];

export default function NewYear2027Overlay() {
  const [visible, setVisible] = useState(() => {
    try {
      return sessionStorage.getItem(SESSION_KEY) !== '1';
    } catch {
      return true;
    }
  });
  const [closing, setClosing] = useState(false);

  const dismiss = () => {
    if (closing) return;
    setClosing(true);
    try { sessionStorage.setItem(SESSION_KEY, '1'); } catch {}
    setTimeout(() => setVisible(false), 450);
  };

  useEffect(() => {
    if (!visible) return;
    const autoTimer = setTimeout(dismiss, 2600);
    return () => clearTimeout(autoTimer);
  }, [visible]);

  if (!visible) return null;

  return (
    <div
      role="dialog"
      aria-label="Happy New Year 2027 from Masakali"
      onClick={dismiss}
      className={`fixed inset-0 z-[200] flex flex-col items-center justify-center px-6 cursor-pointer select-none transition-opacity duration-500 ${
        closing ? 'opacity-0 pointer-events-none' : 'opacity-100'
      }`}
      style={{
        background: 'radial-gradient(circle at 50% 45%, rgba(28,22,12,0.92) 0%, rgba(5,5,7,0.96) 65%, rgba(0,0,0,0.98) 100%)',
        backdropFilter: 'blur(12px)'
      }}
    >
      {/* Golden Ambient Halo */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute w-72 h-72 sm:w-96 sm:h-96 rounded-full blur-3xl opacity-35"
        style={{ background: 'radial-gradient(circle, rgba(229,193,123,0.55) 0%, rgba(229,193,123,0) 70%)' }}
      />

      {/* Celebratory Champagne-Gold Burst Particles */}
      <div aria-hidden="true" className="pointer-events-none relative flex items-center justify-center">
        {PARTICLES.map((p, i) => (
          <span
            key={i}
            className={`ny27-burst-dot absolute ${p.shape}`}
            style={{
              width: `${p.size}px`,
              height: `${p.size}px`,
              backgroundColor: p.color,
              boxShadow: `0 0 8px ${p.color}`,
              animationDelay: p.delay,
              '--tx': p.tx,
              '--ty': p.ty
            }}
          />
        ))}
      </div>

      {/* Central Celebration Typography */}
      <div className="relative z-10 flex flex-col items-center text-center gap-2.5 animate-in fade-in zoom-in-95 duration-500">
        <span
          className="ny27-badge-glow inline-flex items-center gap-2 px-3.5 py-1 rounded-full border border-[#e5c17b]/40 bg-[#e5c17b]/[0.08] text-[10px] sm:text-xs font-semibold tracking-[0.28em] uppercase text-[#f6e7c1]"
          style={{ fontFamily: "'Outfit', sans-serif" }}
        >
          <span className="w-1.5 h-1.5 rounded-full bg-[#f6e7c1] ny27-sparkle" />
          <span>Happy New Year</span>
          <span className="w-1.5 h-1.5 rounded-full bg-[#f6e7c1] ny27-sparkle" />
        </span>

        <h1
          className="ny27-gold-text text-6xl sm:text-8xl font-extrabold tracking-tight leading-none"
          style={{
            fontFamily: "'Syne', 'Outfit', sans-serif",
            filter: 'drop-shadow(0 0 28px rgba(229, 193, 123, 0.35))'
          }}
        >
          2027
        </h1>

        <p
          className="text-xs sm:text-sm tracking-[0.14em] uppercase text-zinc-300/90 font-medium mt-1"
          style={{ fontFamily: "'Outfit', sans-serif" }}
        >
          Masakali · New Frequencies, New Beginnings
        </p>

        <span
          className="mt-4 text-[10px] tracking-[0.2em] uppercase text-zinc-500"
          style={{ fontFamily: "'Outfit', sans-serif" }}
        >
          Tap anywhere to enter
        </span>
      </div>
    </div>
  );
}
