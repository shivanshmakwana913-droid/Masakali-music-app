import React from 'react';
import { Home, Search, Library } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext';

export default function MobileTabBar({
  currentTab,
  setCurrentTab,
  likedCount,
  isHidden = false
}) {
  const { isDark } = useTheme();

  if (isHidden) return null;

  return (
    <nav className="md:hidden fixed bottom-0 left-0 right-0 z-40 h-16 backdrop-blur-2xl border-t px-4 pb-1 flex items-center justify-around transition-colors duration-700 bg-[var(--bg-surface)]/92 border-[var(--border-subtle)] text-[var(--text-primary)]">
      <button
        onClick={() => setCurrentTab('home')}
        className={`flex flex-col items-center gap-0.5 text-[11px] font-semibold tap-scale transition-colors px-3 py-1 ${currentTab === 'home'
          ? isDark ? 'text-white font-bold' : 'text-zinc-950 font-bold'
          : isDark ? 'text-zinc-500 hover:text-zinc-300' : 'text-zinc-400 hover:text-zinc-700'
          }`}
      >
        <span className={`px-4 py-1 rounded-full transition-colors ${currentTab === 'home' ? (isDark ? 'bg-white/15' : 'bg-black/10') : ''}`}>
          <Home className={`w-5 h-5 ${currentTab === 'home' ? 'stroke-[2.5]' : 'stroke-[1.75]'}`} />
        </span>
        <span>Home</span>
      </button>

      <button
        onClick={() => setCurrentTab('search')}
        className={`flex flex-col items-center gap-0.5 text-[11px] font-semibold tap-scale transition-colors px-3 py-1 ${currentTab === 'search'
          ? isDark ? 'text-white font-bold' : 'text-zinc-950 font-bold'
          : isDark ? 'text-zinc-500 hover:text-zinc-300' : 'text-zinc-400 hover:text-zinc-700'
          }`}
      >
        <span className={`px-4 py-1 rounded-full transition-colors ${currentTab === 'search' ? (isDark ? 'bg-white/15' : 'bg-black/10') : ''}`}>
          <Search className={`w-5 h-5 ${currentTab === 'search' ? 'stroke-[2.5]' : 'stroke-[1.75]'}`} />
        </span>
        <span>Search</span>
      </button>

      <button
        onClick={() => setCurrentTab('library')}
        className={`flex flex-col items-center gap-0.5 text-[11px] font-semibold tap-scale transition-colors relative px-3 py-1 ${currentTab === 'library'
          ? isDark ? 'text-white font-bold' : 'text-zinc-950 font-bold'
          : isDark ? 'text-zinc-500 hover:text-zinc-300' : 'text-zinc-400 hover:text-zinc-700'
          }`}
      >
        <span className={`px-4 py-1 rounded-full transition-colors ${currentTab === 'library' ? (isDark ? 'bg-white/15' : 'bg-black/10') : ''}`}>
          <Library className={`w-5 h-5 ${currentTab === 'library' ? 'stroke-[2.5]' : 'stroke-[1.75]'}`} />
        </span>
        <span>Library</span>
        {likedCount > 0 && (
          <span className={`absolute top-0.5 right-3 w-4 h-4 text-[9px] font-bold rounded-full flex items-center justify-center border ${isDark ? 'bg-white text-black border-black' : 'bg-black text-white border-white'
            }`}>
            {likedCount}
          </span>
        )}
      </button>
    </nav>
  );
}
