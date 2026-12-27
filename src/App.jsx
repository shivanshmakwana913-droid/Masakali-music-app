import React from 'react';
import { ThemeProvider, useTheme } from './context/ThemeContext';
import { Analytics } from '@vercel/analytics/react';
import PlayerApp from './pages/PlayerApp';

function AppContent() {
  useTheme();

  return (
    <div className="min-h-screen overflow-x-hidden bg-[var(--bg-main)] text-[var(--text-primary)] transition-colors duration-700 relative select-none" style={{ backgroundImage: 'var(--theme-glow)', backgroundAttachment: 'fixed' }}>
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
