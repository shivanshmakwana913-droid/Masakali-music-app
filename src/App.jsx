import React, { useState } from 'react';
import { ThemeProvider, useTheme } from './context/ThemeContext';
import { Analytics } from '@vercel/analytics/react';
import PlayerApp from './pages/PlayerApp';
import SplashLoader from './components/common/SplashLoader';

function AppContent() {
  const [showSplash, setShowSplash] = useState(true);
  const { isDark } = useTheme();

  return (
    <div className="min-h-screen overflow-x-hidden bg-[var(--bg-main)] text-[var(--text-primary)] transition-colors duration-700 relative select-none" style={{ backgroundImage: 'var(--theme-glow)', backgroundAttachment: 'fixed' }}>
      {/* 1.3-Second Non-Blocking Animated Splash Screen */}
      {showSplash && (
        <SplashLoader
          duration={1300}
          onFinish={() => setShowSplash(false)}
        />
      )}

      {/* Main Music Studio & Player */}
      <PlayerApp />
    </div>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <AppContent />
      <Analytics />
    </ThemeProvider>
  );
}
