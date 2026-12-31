import React from 'react';
import { ThemeProvider, useTheme } from './context/ThemeContext';
import { Analytics } from '@vercel/analytics/react';
import PlayerApp from './pages/PlayerApp';
import NewYear2027Overlay from './components/common/NewYear2027Overlay';

function AppContent() {
  useTheme();

  return (
    <div className="min-h-screen overflow-x-hidden bg-[var(--bg-main)] text-[var(--text-primary)] transition-colors duration-700 relative select-none" style={{ backgroundImage: 'var(--theme-glow)', backgroundAttachment: 'fixed' }}>
      {/* Subtle Non-Blocking New Year 2027 Launch Celebration (once per session, tap to skip) */}
      <NewYear2027Overlay />

      {/* Instant Non-Blocking Music Studio & Player Shell */}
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
