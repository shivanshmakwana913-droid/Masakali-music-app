import React, { createContext, useContext, useState, useEffect, useMemo } from 'react';

export const TIME_THEMES = {
  morning: {
    key: 'morning',
    label: 'Morning',
    metaColor: '#14100A',
    accent: '#FBBF24',
    accentSecondary: '#F97316'
  },
  afternoon: {
    key: 'afternoon',
    label: 'Afternoon',
    metaColor: '#0B1216',
    accent: '#22D3EE',
    accentSecondary: '#1DB954'
  },
  evening: {
    key: 'evening',
    label: 'Evening',
    metaColor: '#120B16',
    accent: '#FB923C',
    accentSecondary: '#C084FC'
  },
  night: {
    key: 'night',
    label: 'Night',
    metaColor: '#000000',
    accent: '#1DB954',
    accentSecondary: '#22D3EE'
  }
};

export function getTimeThemeKey(date = new Date()) {
  const hour = date.getHours();
  if (hour >= 5 && hour < 11) return 'morning';
  if (hour >= 11 && hour < 16) return 'afternoon';
  if (hour >= 16 && hour < 20) return 'evening';
  return 'night';
}

export function getMsUntilNextThemeBoundary(date = new Date()) {
  const hour = date.getHours();
  const next = new Date(date.getTime());
  next.setMinutes(0, 0, 0);

  if (hour < 5) {
    next.setHours(5);
  } else if (hour < 11) {
    next.setHours(11);
  } else if (hour < 16) {
    next.setHours(16);
  } else if (hour < 20) {
    next.setHours(20);
  } else {
    // 20:00 - 23:59 -> next boundary is 05:00 next day
    next.setDate(next.getDate() + 1);
    next.setHours(5);
  }

  return Math.max(1000, next.getTime() - date.getTime() + 250);
}

const ThemeContext = createContext();

export function ThemeProvider({ children }) {
  const [timeTheme, setTimeTheme] = useState(() => getTimeThemeKey());
  const noop = () => {};

  useEffect(() => {
    const syncTheme = () => {
      const next = getTimeThemeKey();
      setTimeTheme((prev) => (prev === next ? prev : next));
    };

    let boundaryTimer = null;
    const scheduleNextBoundary = () => {
      if (boundaryTimer) clearTimeout(boundaryTimer);
      const waitMs = getMsUntilNextThemeBoundary();
      boundaryTimer = setTimeout(() => {
        syncTheme();
        scheduleNextBoundary();
      }, waitMs);
    };

    syncTheme();
    scheduleNextBoundary();

    const handleVisibilityOrFocus = () => {
      if (!document.hidden) {
        syncTheme();
        scheduleNextBoundary();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('focus', handleVisibilityOrFocus);

    return () => {
      if (boundaryTimer) clearTimeout(boundaryTimer);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('focus', handleVisibilityOrFocus);
    };
  }, []);

  useEffect(() => {
    const cfg = TIME_THEMES[timeTheme] || TIME_THEMES.night;
    const root = document.documentElement;
    root.classList.add('dark');
    root.classList.remove('light');
    root.style.colorScheme = 'dark';
    root.setAttribute('data-masakali-theme', cfg.key);

    const metaThemeColor = document.querySelector('meta[name="theme-color"]');
    if (metaThemeColor) metaThemeColor.setAttribute('content', cfg.metaColor);
  }, [timeTheme]);

  const value = useMemo(() => ({
    theme: 'dark',
    timeTheme,
    themeConfig: TIME_THEMES[timeTheme] || TIME_THEMES.night,
    setTheme: noop,
    toggleTheme: noop,
    isDark: true
  }), [timeTheme]);

  return (
    <ThemeContext.Provider value={value}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    const key = getTimeThemeKey();
    return {
      theme: 'dark',
      timeTheme: key,
      themeConfig: TIME_THEMES[key] || TIME_THEMES.night,
      setTheme: () => {},
      toggleTheme: () => {},
      isDark: true
    };
  }
  return ctx;
}
