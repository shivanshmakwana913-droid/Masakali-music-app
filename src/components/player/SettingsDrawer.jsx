import React, { useState, useEffect } from 'react';
import {
  X, Moon, Sun, Check, User, Video, Smartphone,
  Heart, RotateCcw, ExternalLink, ShieldCheck, Sparkles,
  LogOut, Edit3, Save, ChevronRight, Github, AlertTriangle,
  Share2, BarChart2, Download, Users, Copy, QrCode,
  Feather, Headphones, Music, Zap, Disc3, Coffee, Crown, Cloud, RefreshCw
} from 'lucide-react';
import { UPI_ID } from './SupportDevModal';
import { useTheme } from '../../context/ThemeContext';
import { clearOfflineDatabase } from '../../utils/offlineStorage';
import { syncLibraryToCloud, fetchLibraryFromCloud } from '../../services/musicApi';
import MasakaliLogo from '../common/MasakaliLogo';

const AVATAR_OPTIONS = [
  { id: 'feather', label: 'Feather', Icon: Feather },
  { id: 'headphones', label: 'Headphones', Icon: Headphones },
  { id: 'music', label: 'Music', Icon: Music },
  { id: 'zap', label: 'Energy', Icon: Zap },
  { id: 'sparkles', label: 'Sparkles', Icon: Sparkles },
  { id: 'user', label: 'Listener', Icon: User },
  { id: 'disc', label: 'Vinyl', Icon: Disc3 },
  { id: 'heart', label: 'Heart', Icon: Heart }
];

function renderAvatarIcon(avatarId, className = 'w-5 h-5') {
  const found = AVATAR_OPTIONS.find((a) => a.id === avatarId);
  const IconComp = found ? found.Icon : Feather;
  return <IconComp className={className} />;
}

export default function SettingsDrawer({
  isOpen,
  onClose,
  onOpenSupport,
  onShareApp,
  onOpenStats,
  onOpenDownload,
  onOpenListenTogether,
  onOpenTastePicker,
  roomCode = null,
  isInstalled = false,
  showToast
}) {
  const { isDark } = useTheme();
  const [syncKeyInput, setSyncKeyInput] = useState(() => {
    try {
      return localStorage.getItem('masakali_cloud_sync_key') || '';
    } catch {
      return '';
    }
  });
  const [isSyncBusy, setIsSyncBusy] = useState(false);

  const handleCloudBackup = async () => {
    const key = (syncKeyInput.trim() || `MSK${Math.floor(10000 + Math.random() * 90000)}`).toUpperCase();
    setSyncKeyInput(key);
    try { localStorage.setItem('masakali_cloud_sync_key', key); } catch {}
    setIsSyncBusy(true);
    try {
      const likedTracks = JSON.parse(localStorage.getItem('as_music_liked_tracks') || '[]');
      const customPlaylists = JSON.parse(localStorage.getItem('as_music_custom_playlists') || '[]');
      const listeningHistory = JSON.parse(localStorage.getItem('masakali_history') || localStorage.getItem('as_music_history') || '[]');
      const userTaste = JSON.parse(localStorage.getItem('masakali_user_taste') || 'null');
      const stats = JSON.parse(localStorage.getItem('as_music_stats') || 'null');
      await syncLibraryToCloud(key, { likedTracks, customPlaylists, listeningHistory, userTaste, stats });
      if (showToast) showToast(`Backed up to Cloud (${key})`);
    } catch {
      if (showToast) showToast('Cloud backup requires Express backend');
    } finally {
      setIsSyncBusy(false);
    }
  };

  const handleCloudRestore = async () => {
    const key = syncKeyInput.trim().toUpperCase();
    if (key.length < 4) {
      if (showToast) showToast('Enter a valid Sync Key (min 4 chars)');
      return;
    }
    setIsSyncBusy(true);
    try {
      const res = await fetchLibraryFromCloud(key);
      const doc = res?.data;
      if (!doc) throw new Error('Empty');
      localStorage.setItem('masakali_cloud_sync_key', key);
      if (Array.isArray(doc.likedTracks)) localStorage.setItem('as_music_liked_tracks', JSON.stringify(doc.likedTracks));
      if (Array.isArray(doc.customPlaylists)) localStorage.setItem('as_music_custom_playlists', JSON.stringify(doc.customPlaylists));
      if (Array.isArray(doc.listeningHistory)) {
        localStorage.setItem('masakali_history', JSON.stringify(doc.listeningHistory));
        localStorage.setItem('as_music_history', JSON.stringify(doc.listeningHistory));
      }
      if (doc.userTaste) localStorage.setItem('masakali_user_taste', JSON.stringify(doc.userTaste));
      if (doc.stats) localStorage.setItem('as_music_stats', JSON.stringify(doc.stats));
      window.dispatchEvent(new Event('as_music_stats_updated'));
      if (showToast) showToast('Library restored! Reloading...');
      setTimeout(() => window.location.reload(), 900);
    } catch {
      if (showToast) showToast('Sync Key not found or backend offline');
    } finally {
      setIsSyncBusy(false);
    }
  };

  // Local Profile state persisted in localStorage
  const [profile, setProfile] = useState(() => {
    try {
      const saved = localStorage.getItem('masakali_user_profile');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && typeof parsed === 'object') {
          if (parsed.name === 'Shivansh') {
            return { ...parsed, name: 'Local Listener' };
          }
          return parsed;
        }
      }
    } catch {}
    return {
      name: 'Local Listener',
      avatar: 'feather',
      isLoggedIn: true
    };
  });

  const [isEditingProfile, setIsEditingProfile] = useState(false);
  const [nameInput, setNameInput] = useState(profile.name);
  const [selectedAvatar, setSelectedAvatar] = useState(profile.avatar);

  // 2-Step Reset Confirmation state
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [isResetting, setIsResetting] = useState(false);

  // In-app Developer Journey & Vlogs drawer toggle + inline Support card state
  const [showVlogsPanel, setShowVlogsPanel] = useState(false);
  const [quickSupportAmount, setQuickSupportAmount] = useState('50');
  const [copiedUpi, setCopiedUpi] = useState(false);
  const [isSupporter, setIsSupporter] = useState(() => {
    try {
      return localStorage.getItem('masakali_supporter_badge') === 'true';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    const syncSupporter = () => {
      try {
        setIsSupporter(localStorage.getItem('masakali_supporter_badge') === 'true');
      } catch (_) {}
    };
    window.addEventListener('masakali-supporter-updated', syncSupporter);
    return () => window.removeEventListener('masakali-supporter-updated', syncSupporter);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem('masakali_user_profile', JSON.stringify(profile));
    } catch {}
  }, [profile]);

  if (!isOpen) return null;

  const handleSaveProfile = () => {
    const trimmed = nameInput.trim() || 'Music Lover';
    setProfile(prev => ({
      ...prev,
      name: trimmed,
      avatar: selectedAvatar,
      isLoggedIn: true
    }));
    setIsEditingProfile(false);
    if (showToast) showToast('Profile updated successfully!');
  };

  const handleToggleLogin = () => {
    if (profile.isLoggedIn) {
      setProfile({
        name: 'Guest Listener',
        avatar: 'user',
        isLoggedIn: false
      });
      if (showToast) showToast('Signed out of local profile');
    } else {
      setProfile({
        name: 'Local Listener',
        avatar: 'feather',
        isLoggedIn: true
      });
      setNameInput('Local Listener');
      setSelectedAvatar('feather');
      if (showToast) showToast('Signed in to local profile');
    }
  };

  const handleResetAllData = async () => {
    setIsResetting(true);
    try {
      // Clear all local app keys
      const keysToRemove = [
        'as_music_liked_tracks',
        'as_music_listening_history',
        'as_music_custom_playlists',
        'as_music_volume',
        'as_music_eq_gains',
        'as_music_eq_preset',
        'masakali_theme',
        'masakali_user_profile'
      ];
      keysToRemove.forEach(k => {
        try { localStorage.removeItem(k); } catch {}
      });

      // Clear any lyrics cache keys
      try {
        const allKeys = Object.keys(localStorage);
        allKeys.forEach(k => {
          if (k.startsWith('as_music_')) {
            localStorage.removeItem(k);
          }
        });
      } catch {}

      // Clear IndexedDB offline storage
      await clearOfflineDatabase();

      if (showToast) showToast('Reset complete! Restoring clean defaults...');
      setTimeout(() => {
        window.location.reload();
      }, 700);
    } catch (err) {
      setIsResetting(false);
      setShowResetConfirm(false);
      if (showToast) showToast('Reset failed: ' + err.message);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-sm animate-backdrop-fade">
      {/* Tap backdrop to close */}
      <div className="absolute inset-0" onClick={onClose} />

      {/* Drawer Body */}
      <div className={`relative w-full max-w-md h-full flex flex-col z-10 shadow-2xl transition-colors duration-200 animate-drawer-right ${
        isDark ? 'bg-[#0A0A0A] text-white border-l border-zinc-800' : 'bg-white text-zinc-950 border-l border-zinc-200'
      }`}>
        
        {/* Header */}
        <div className={`flex items-center justify-between px-6 py-4.5 border-b shrink-0 ${
          isDark ? 'border-zinc-800/80 bg-[#0A0A0A]' : 'border-zinc-200 bg-white'
        }`}>
          <div className="flex items-center gap-2.5">
            <MasakaliLogo className="w-7 h-7 rounded-lg object-contain bg-black" />
            <div>
              <h2 className="text-base font-bold tracking-tight">Settings</h2>
              <p className={`text-[11px] ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>
                Preferences & Developer Information
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className={`p-2 rounded-xl transition-colors ${
              isDark ? 'hover:bg-zinc-800 text-zinc-400 hover:text-white' : 'hover:bg-zinc-100 text-zinc-500 hover:text-zinc-950'
            }`}
            title="Close Settings"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">

          {/* 1. ACCOUNT / QUICK PROFILE */}
          <section className={`p-4 rounded-2xl border ${
            isDark ? 'bg-zinc-900/60 border-zinc-800' : 'bg-zinc-50 border-zinc-200'
          } space-y-3.5`}>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className={`w-11 h-11 rounded-2xl flex items-center justify-center shrink-0 border ${
                  isDark ? 'bg-black border-zinc-700 text-white' : 'bg-white border-zinc-200 text-zinc-900'
                }`}>
                  {renderAvatarIcon(profile.avatar, 'w-5 h-5')}
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-bold tracking-tight">{profile.name}</span>
                    {profile.isLoggedIn && (
                      <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" title="Active Local Profile" />
                    )}
                    {isSupporter && (
                      <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border inline-flex items-center gap-1 ${
                        isDark ? 'bg-white text-black border-white' : 'bg-black text-white border-black'
                      }`}>
                        <span>Supporter</span>
                        <Heart className="w-2.5 h-2.5 fill-current" />
                      </span>
                    )}
                  </div>
                  <span className={`text-[11px] ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>
                    {profile.isLoggedIn ? 'Local Profile • Active' : 'Guest Mode'}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => setIsEditingProfile(!isEditingProfile)}
                  className={`p-2 rounded-xl text-xs font-semibold border transition-colors ${
                    isDark ? 'border-zinc-700 hover:bg-zinc-800 text-zinc-300' : 'border-zinc-300 hover:bg-zinc-200 text-zinc-700'
                  }`}
                  title="Edit Profile"
                >
                  <Edit3 className="w-4 h-4" />
                </button>
                <button
                  onClick={handleToggleLogin}
                  className={`p-2 rounded-xl text-xs font-semibold border transition-colors ${
                    profile.isLoggedIn
                      ? isDark ? 'border-zinc-800 hover:bg-red-500/10 text-zinc-400 hover:text-red-400' : 'border-zinc-200 hover:bg-red-500/10 text-zinc-600 hover:text-red-500'
                      : isDark ? 'border-zinc-700 hover:bg-zinc-800 text-white' : 'border-zinc-300 hover:bg-zinc-200 text-black'
                  }`}
                  title={profile.isLoggedIn ? 'Sign Out' : 'Sign In'}
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Profile Editing Form */}
            {isEditingProfile && (
              <div className={`pt-3 border-t ${isDark ? 'border-zinc-800' : 'border-zinc-200'} space-y-3`}>
                <div className="space-y-1.5">
                  <label className={`text-[11px] font-semibold ${isDark ? 'text-zinc-400' : 'text-zinc-600'}`}>
                    Listener Name
                  </label>
                  <input
                    type="text"
                    value={nameInput}
                    onChange={(e) => setNameInput(e.target.value)}
                    placeholder="Enter your name"
                    maxLength={30}
                    className={`w-full px-3 py-2 rounded-xl text-xs font-medium border outline-none transition-colors ${
                      isDark 
                        ? 'bg-black border-zinc-700 text-white focus:border-white' 
                        : 'bg-white border-zinc-300 text-zinc-950 focus:border-black'
                    }`}
                  />
                </div>

                <div className="space-y-1.5">
                  <label className={`text-[11px] font-semibold ${isDark ? 'text-zinc-400' : 'text-zinc-600'}`}>
                    Choose Avatar Emblem
                  </label>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {AVATAR_OPTIONS.map((av) => {
                      const AvIcon = av.Icon;
                      return (
                        <button
                          key={av.id}
                          onClick={() => setSelectedAvatar(av.id)}
                          title={av.label}
                          aria-label={av.label}
                          className={`w-8 h-8 rounded-lg flex items-center justify-center border tap-scale transition-all ${
                            selectedAvatar === av.id
                              ? isDark ? 'bg-white text-black border-white' : 'bg-black text-white border-black'
                              : isDark ? 'bg-black border-zinc-800 text-zinc-300 hover:border-zinc-700' : 'bg-white border-zinc-200 text-zinc-700 hover:border-zinc-300'
                          }`}
                        >
                          <AvIcon className="w-4 h-4" />
                        </button>
                      );
                    })}
                  </div>
                </div>

                <button
                  onClick={handleSaveProfile}
                  className={`w-full py-2 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${
                    isDark ? 'bg-white text-black hover:bg-zinc-200' : 'bg-black text-white hover:bg-zinc-800'
                  }`}
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>Save Profile</span>
                </button>
              </div>
            )}
          </section>

          {/* 3. DEVELOPER VLOG */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold tracking-tight">Developer Journey</h3>
                <p className={`text-xs ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>
                  Behind-the-scenes vlogs & build logs
                </p>
              </div>
            </div>

            <button
              onClick={() => setShowVlogsPanel((prev) => !prev)}
              className={`w-full p-3.5 rounded-2xl border flex items-center justify-between transition-all group ${
                isDark 
                  ? 'bg-zinc-900/60 border-zinc-800 hover:border-zinc-700 hover:bg-zinc-900' 
                  : 'bg-zinc-50 border-zinc-200 hover:border-zinc-300 hover:bg-zinc-100'
              }`}
            >
              <div className="flex items-center gap-3 text-left">
                <div className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border ${
                  isDark ? 'bg-black border-zinc-700 text-white' : 'bg-white border-zinc-200 text-black'
                }`}>
                  <Video className="w-4 h-4" />
                </div>
                <div>
                  <div className="text-xs font-bold tracking-tight flex items-center gap-1.5">
                    <span>Developer Vlogs &amp; Updates</span>
                  </div>
                  <p className={`text-[10px] ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>
                    Behind-the-scenes build notes by Shivansh Makwana
                  </p>
                </div>
              </div>
              <ChevronRight className={`w-4 h-4 text-zinc-400 transition-transform ${showVlogsPanel ? 'rotate-90' : 'group-hover:translate-x-0.5'}`} />
            </button>

            {showVlogsPanel && (
              <div className={`p-4 rounded-2xl border space-y-3.5 text-xs max-h-[46vh] overflow-y-auto overscroll-contain ${
                isDark ? 'bg-zinc-900/80 border-zinc-800 text-zinc-300' : 'bg-zinc-50 border-zinc-200 text-zinc-700'
              }`}>
                {/* Developer Details Card */}
                <div className={`p-3 rounded-xl border space-y-1.5 ${
                  isDark ? 'bg-black/50 border-zinc-800' : 'bg-white border-zinc-200'
                }`}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-xs sm:text-sm tracking-tight">Shivansh Makwana</span>
                    <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                      isDark ? 'border-zinc-700 text-zinc-300' : 'border-zinc-300 text-zinc-600'
                    }`}>
                      Solo Builder • India
                    </span>
                  </div>
                  <p className="text-[11px] leading-relaxed opacity-85">
                    Full-stack developer building <strong>Masakali</strong> solo with ₹0 ad revenue—delivering ad-free streaming, Audio Studio, Live Karaoke, and 30s Ringtone Cutting in an ultra-light &lt;1MB app.
                  </p>
                </div>

                {/* Featured Technical Blog Post */}
                <article className={`p-3.5 rounded-xl border space-y-2.5 text-[11px] leading-relaxed ${
                  isDark ? 'bg-black/40 border-zinc-800' : 'bg-white border-zinc-200'
                }`}>
                  <div className="flex items-center justify-between gap-2">
                    <span className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full ${
                      isDark ? 'bg-white text-black' : 'bg-black text-white'
                    }`}>
                      Tech Blog
                    </span>
                    <span className="text-[10px] opacity-60">~3 min read</span>
                  </div>

                  <h4 className={`text-xs sm:text-sm font-black tracking-tight leading-snug ${
                    isDark ? 'text-white' : 'text-zinc-950'
                  }`}>
                    How I Built Masakali: A ₹0 Ad-Free Music Streaming &amp; Audio Studio Under 1MB
                  </h4>

                  <p className="opacity-85">
                    Most modern music apps lock basic controls behind subscriptions, flood listeners with ads, or ship bloated 50MB+ bundles. I built <strong>Masakali 🕊️</strong> solo with one goal: deliver a complete, pro-grade music streaming &amp; audio engineering experience for <strong>₹0</strong> in under <strong>1MB</strong>.
                  </p>

                  <div className="space-y-1">
                    <p className="font-bold">1. Zero-Wait Streaming &amp; Phonetic Hinglish Search</p>
                    <p className="opacity-85">
                      Even misspelled or partial searches (like &ldquo;kesriya&rdquo; or &ldquo;arjith sing&rdquo;) auto-correct via live 200ms autocomplete pills and phonetic fuzzy ranking so the true original track ranks #1. Hovering or touching any song card pre-warms the audio stream in 150ms for instant playback, backed by an 8-second stall watchdog.
                    </p>
                  </div>

                  <div className="space-y-1">
                    <p className="font-bold">2. Zero-Cost Real-Time &ldquo;Up Next&rdquo; Engine</p>
                    <p className="opacity-85">
                      Instead of paid ML APIs, Masakali runs a hybrid scoring engine in the browser with strict regional/language locking and core-title deduplication. Skipping a song under <strong>15 seconds</strong> penalizes its artist (-25) and mood tags (-15) and re-ranks Up Next live; liking or finishing boosts similar vibes.
                    </p>
                  </div>

                  <pre className={`p-2.5 rounded-lg border font-mono text-[10px] overflow-x-auto ${
                    isDark ? 'bg-zinc-950 border-zinc-800 text-zinc-300' : 'bg-zinc-50 border-zinc-200 text-zinc-800'
                  }`}>{`score = sameArtist(50) + sameGenre(30)
      + sameLanguage(25) + sharedTags * 15
      + sessionRLWeights + random(0..10);`}</pre>

                  <div className="space-y-1">
                    <p className="font-bold">3. Built-In Audio Studio</p>
                    <p className="opacity-85">
                      Inside the player, Audio Studio powers <strong>Live Karaoke Vocal Remover</strong>, <strong>Playback Speed Control</strong>, and a real-time <strong>Audio Visualizer</strong> with clean, distortion-free playback.
                    </p>
                  </div>

                  <div className="space-y-1">
                    <p className="font-bold">4. 30s Ringtone Clipper, Synced Lyrics &amp; Listen Together</p>
                    <p className="opacity-85">
                      Cut and export a <strong>30-second WAV ringtone</strong> with your active studio effects baked in, follow artist-verified <strong>Synced Karaoke Lyrics</strong>, generate 9:16 Lyric Story Cards, sync playback with friends via 4-digit <strong>Listen Together</strong> rooms, save tracks to your offline vault, and resume anytime with 1-hour session memory.
                    </p>
                  </div>

                  <div className="space-y-1">
                    <p className="font-bold">Key Takeaway</p>
                    <p className="opacity-85">
                      You don&rsquo;t need expensive cloud APIs or heavy frameworks to build a world-class music app—clean browser APIs, smart scoring, and fast feedback loops can fly completely free.
                    </p>
                  </div>
                </article>
              </div>
            )}
          </section>

          {/* 4. MORE APPS BY DEVELOPER */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold tracking-tight">More by Shivansh Makwana</h3>
                <p className={`text-xs ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>
                  Clean, fast & ad-free independent applications
                </p>
              </div>
            </div>

            <div className="space-y-2">
              {/* Masakali Web & Mobile */}
              <div
                className={`p-3 rounded-2xl border flex items-center justify-between ${
                  isDark ? 'bg-zinc-900/60 border-zinc-800' : 'bg-zinc-50 border-zinc-200'
                }`}
              >
                <div className="flex items-center gap-3">
                  <div className={`w-8 h-8 rounded-lg flex items-center justify-center border ${
                    isDark ? 'bg-black border-zinc-700 text-white' : 'bg-white border-zinc-200 text-zinc-900'
                  }`}>
                    <Feather className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="text-xs font-bold tracking-tight flex items-center gap-1.5">
                      <span>Masakali Music</span>
                      <span className={`text-[9px] font-bold px-1.5 py-0.2 rounded border ${
                        isDark ? 'bg-white text-black border-white' : 'bg-black text-white border-black'
                      }`}>
                        Current
                      </span>
                    </div>
                    <p className={`text-[10px] ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>
                      Ultra-light &lt;1MB ad-free music player &amp; Audio Studio
                    </p>
                  </div>
                </div>
              </div>

              {/* GitHub Portfolio */}
              <a
                href="https://github.com/shivanshmakwana913-droid"
                target="_blank"
                rel="noopener noreferrer"
                className={`p-3 rounded-2xl border flex items-center justify-between transition-all group ${
                  isDark 
                    ? 'bg-zinc-900/60 border-zinc-800 hover:border-zinc-700' 
                    : 'bg-zinc-50 border-zinc-200 hover:border-zinc-300'
                }`}
              >
                <div className="flex items-center gap-3">
                  <div className={`w-8 h-8 rounded-lg flex items-center justify-center border ${
                    isDark ? 'bg-black border-zinc-700 text-white' : 'bg-white border-zinc-200 text-black'
                  }`}>
                    <Github className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="text-xs font-bold tracking-tight flex items-center gap-1.5">
                      <span>GitHub Portfolio</span>
                      <ExternalLink className="w-3 h-3 opacity-60 group-hover:opacity-100" />
                    </div>
                    <p className={`text-[10px] ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>
                      github.com/shivanshmakwana913-droid
                    </p>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-zinc-400 group-hover:translate-x-0.5 transition-transform" />
              </a>
            </div>
          </section>

          {/* 5. QUICK ACTIONS (Edit Taste, Listen Together, Install, Share, Stats, Support) */}
          <section className="space-y-2">
            {onOpenTastePicker && (
              <button
                onClick={() => {
                  onClose();
                  onOpenTastePicker();
                }}
                className={`w-full p-3.5 rounded-2xl border flex items-center justify-between transition-all group ${
                  isDark
                    ? 'bg-zinc-900 border-zinc-800 hover:border-zinc-700 text-white'
                    : 'bg-zinc-50 border-zinc-200 hover:border-zinc-300 text-zinc-950'
                }`}
              >
                <div className="flex items-center gap-3">
                  <div className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 ${
                    isDark ? 'bg-black border-zinc-700 text-white' : 'bg-white border-zinc-200 text-black'
                  }`}>
                    <Sparkles className="w-4 h-4" />
                  </div>
                  <div className="text-left">
                    <div className="text-xs font-bold tracking-tight">Edit Music Taste</div>
                    <p className={`text-[10px] ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>
                      Update preferred languages, vibes & favorite artists
                    </p>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-zinc-400 group-hover:translate-x-0.5 transition-transform" />
              </button>
            )}

            {onOpenListenTogether && (
              <button
                onClick={() => {
                  onClose();
                  onOpenListenTogether();
                }}
                className={`w-full p-3.5 rounded-2xl border flex items-center justify-between transition-all group ${
                  isDark
                    ? 'bg-zinc-900 border-zinc-800 hover:border-zinc-700 text-white'
                    : 'bg-zinc-50 border-zinc-200 hover:border-zinc-300 text-zinc-950'
                }`}
              >
                <div className="flex items-center gap-3">
                  <div className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 ${
                    isDark ? 'bg-black border-zinc-700 text-white' : 'bg-white border-zinc-200 text-black'
                  }`}>
                    <Users className="w-4 h-4" />
                  </div>
                  <div className="text-left">
                    <div className="text-xs font-bold tracking-tight">
                      {roomCode ? `Listen Together (Room ${roomCode})` : 'Listen Together'}
                    </div>
                    <p className={`text-[10px] ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>
                      Sync live playback with a friend via 4-digit code
                    </p>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-zinc-400 group-hover:translate-x-0.5 transition-transform" />
              </button>
            )}
            {!isInstalled && onOpenDownload && (
              <button
                onClick={() => {
                  onClose();
                  onOpenDownload();
                }}
                className={`w-full p-3.5 rounded-2xl border flex items-center justify-between transition-all group ${
                  isDark
                    ? 'bg-zinc-900 border-zinc-800 hover:border-zinc-700 text-white'
                    : 'bg-zinc-50 border-zinc-200 hover:border-zinc-300 text-zinc-950'
                }`}
              >
                <div className="flex items-center gap-3">
                  <div className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 ${
                    isDark ? 'bg-black border-zinc-700 text-white' : 'bg-white border-zinc-200 text-black'
                  }`}>
                    <Download className="w-4 h-4" />
                  </div>
                  <div className="text-left">
                    <div className="text-xs font-bold tracking-tight">Install Masakali App</div>
                    <p className={`text-[10px] ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>
                      Add to home screen for offline & native feel
                    </p>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-zinc-400 group-hover:translate-x-0.5 transition-transform" />
              </button>
            )}

            {onOpenStats && (
              <button
                onClick={() => {
                  onClose();
                  onOpenStats();
                }}
                className={`w-full p-3.5 rounded-2xl border flex items-center justify-between transition-all group ${
                  isDark
                    ? 'bg-zinc-900 border-zinc-800 hover:border-zinc-700 text-white'
                    : 'bg-zinc-50 border-zinc-200 hover:border-zinc-300 text-zinc-950'
                }`}
              >
                <div className="flex items-center gap-3">
                  <div className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 ${
                    isDark ? 'bg-black border-zinc-700 text-white' : 'bg-white border-zinc-200 text-black'
                  }`}>
                    <BarChart2 className="w-4 h-4" />
                  </div>
                  <div className="text-left">
                    <div className="text-xs font-bold tracking-tight">Listening Stats & Wrapped</div>
                    <p className={`text-[10px] ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>
                      Top artists, tracks & listening time
                    </p>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-zinc-400 group-hover:translate-x-0.5 transition-transform" />
              </button>
            )}

            {/* Cloud Library Sync (MongoDB) */}
            <div className={`p-3.5 rounded-2xl border space-y-2.5 ${
              isDark ? 'bg-zinc-900 border-zinc-800 text-white' : 'bg-zinc-50 border-zinc-200 text-zinc-950'
            }`}>
              <div className="flex items-center gap-2.5">
                <div className={`w-8 h-8 rounded-xl border flex items-center justify-center shrink-0 ${
                  isDark ? 'bg-black border-zinc-700 text-white' : 'bg-white border-zinc-200 text-black'
                }`}>
                  <Cloud className="w-4 h-4" />
                </div>
                <div>
                  <div className="text-xs font-bold tracking-tight">Cloud Library Sync</div>
                  <p className={`text-[10px] ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>
                    Backup & restore likes, playlists & history across devices
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={syncKeyInput}
                  onChange={(e) => setSyncKeyInput(e.target.value.toUpperCase())}
                  placeholder="Sync Key (e.g. MSK12345)"
                  maxLength={24}
                  className={`flex-1 min-w-0 px-3 py-1.5 rounded-xl text-xs font-mono border focus:outline-none ${
                    isDark ? 'bg-black border-zinc-800 text-white placeholder-zinc-600' : 'bg-white border-zinc-300 text-black placeholder-zinc-400'
                  }`}
                />
                <button
                  onClick={handleCloudBackup}
                  disabled={isSyncBusy}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold shrink-0 ${
                    isDark ? 'bg-white text-black hover:bg-zinc-200' : 'bg-black text-white hover:bg-zinc-800'
                  }`}
                >
                  {isSyncBusy ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : 'Backup'}
                </button>
                <button
                  onClick={handleCloudRestore}
                  disabled={isSyncBusy}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold border shrink-0 ${
                    isDark ? 'border-zinc-700 text-zinc-200 hover:bg-zinc-800' : 'border-zinc-300 text-zinc-800 hover:bg-zinc-200'
                  }`}
                >
                  Restore
                </button>
              </div>
            </div>

            {onShareApp && (
              <button
                onClick={() => {
                  onClose();
                  onShareApp();
                }}
                className={`w-full p-3.5 rounded-2xl border flex items-center justify-between transition-all group ${
                  isDark
                    ? 'bg-zinc-900 border-zinc-800 hover:border-zinc-700 text-white'
                    : 'bg-zinc-50 border-zinc-200 hover:border-zinc-300 text-zinc-950'
                }`}
              >
                <div className="flex items-center gap-3">
                  <div className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 ${
                    isDark ? 'bg-black border-zinc-700 text-white' : 'bg-white border-zinc-200 text-black'
                  }`}>
                    <Share2 className="w-4 h-4" />
                  </div>
                  <div className="text-left">
                    <div className="text-xs font-bold tracking-tight">Share Masakali</div>
                    <p className={`text-[10px] ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>
                      Invite friends to listen ad-free
                    </p>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-zinc-400 group-hover:translate-x-0.5 transition-transform" />
              </button>
            )}

            {/* Keep Masakali Flying Free Support Card */}
            <div className={`p-4 rounded-2xl border space-y-3 ${
              isDark ? 'bg-zinc-900/70 border-zinc-800 text-white' : 'bg-zinc-50 border-zinc-200 text-zinc-950'
            }`}>
              <div className="flex items-center justify-between">
                <div>
                  <h4 className="text-xs sm:text-sm font-bold tracking-tight">Keep Masakali Flying Free</h4>
                  <p className={`text-[10px] ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>
                    Built solo in India with ₹0 ad revenue
                  </p>
                </div>
                <button
                  onClick={() => { if (onOpenSupport) onOpenSupport(); }}
                  className={`px-2.5 py-1.5 rounded-xl text-[11px] font-bold border flex items-center gap-1 transition-all ${
                    isDark ? 'border-zinc-700 hover:bg-zinc-800 text-zinc-200' : 'border-zinc-300 hover:bg-zinc-200 text-zinc-800'
                  }`}
                >
                  <QrCode className="w-3.5 h-3.5" />
                  <span>QR Code</span>
                </button>
              </div>

              <div className="grid grid-cols-3 gap-1.5">
                {[
                  { v: '20', l: '₹20', Icon: Coffee },
                  { v: '50', l: '₹50', Icon: Zap },
                  { v: '100', l: '₹100', Icon: Crown }
                ].map((amt) => {
                  const AmtIcon = amt.Icon;
                  return (
                    <button
                      key={amt.v}
                      onClick={() => setQuickSupportAmount(amt.v)}
                      className={`py-1.5 rounded-xl text-xs font-bold border tap-scale transition-all inline-flex items-center justify-center gap-1.5 ${
                        quickSupportAmount === amt.v
                          ? isDark ? 'bg-white text-black border-white' : 'bg-black text-white border-black'
                          : isDark ? 'bg-black/40 border-zinc-800 text-zinc-300' : 'bg-white border-zinc-200 text-zinc-700'
                      }`}
                    >
                      <AmtIcon className="w-3.5 h-3.5 shrink-0" />
                      <span>{amt.l}</span>
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-2">
                <a
                  href={`upi://pay?pa=${UPI_ID}&pn=Shivansh%20Makwana&am=${quickSupportAmount}&cu=INR`}
                  className={`flex-1 py-2.5 px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all active:scale-95 ${
                    isDark ? 'bg-white text-black hover:bg-zinc-200' : 'bg-black text-white hover:bg-zinc-800'
                  }`}
                >
                  <Smartphone className="w-3.5 h-3.5" />
                  <span>Pay ₹{quickSupportAmount} Now</span>
                </a>
                <button
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(UPI_ID);
                      setCopiedUpi(true);
                      if (showToast) showToast('UPI ID copied!');
                      setTimeout(() => setCopiedUpi(false), 2000);
                    } catch (_) {}
                  }}
                  className={`px-3 py-2.5 rounded-xl text-xs font-bold border flex items-center gap-1 transition-all ${
                    copiedUpi
                      ? 'bg-emerald-500 text-white border-emerald-500'
                      : isDark ? 'bg-zinc-800 border-zinc-700 text-zinc-200' : 'bg-white border-zinc-300 text-zinc-800'
                  }`}
                  title="Copy UPI ID"
                >
                  {copiedUpi ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedUpi ? 'Copied' : 'UPI'}</span>
                </button>
              </div>
            </div>
          </section>

          {/* 6. RESET APP DATA */}
          <section className={`p-4 rounded-2xl border ${
            isDark ? 'bg-zinc-900/40 border-zinc-800' : 'bg-zinc-50 border-zinc-200'
          } space-y-3`}>
            <div>
              <h3 className="text-sm font-bold tracking-tight">Data & Cache Storage</h3>
              <p className={`text-xs ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>
                Clear cached songs, listening history, playlists & preferences
              </p>
            </div>

            {!showResetConfirm ? (
              <button
                onClick={() => setShowResetConfirm(true)}
                className={`w-full py-2.5 px-3 rounded-xl border text-xs font-semibold flex items-center justify-center gap-2 transition-colors ${
                  isDark 
                    ? 'border-zinc-800 hover:border-red-500/40 hover:bg-red-500/10 text-zinc-400 hover:text-red-400' 
                    : 'border-zinc-300 hover:border-red-500/40 hover:bg-red-500/10 text-zinc-600 hover:text-red-600'
                }`}
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset App Data</span>
              </button>
            ) : (
              <div className={`p-3 rounded-xl border ${
                isDark ? 'bg-red-500/10 border-red-500/30' : 'bg-red-50 border-red-200'
              } space-y-2.5 animate-in fade-in`}>
                <div className="flex items-start gap-2 text-xs text-red-500">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span className="leading-tight font-medium">
                    Are you sure? This will clear all offline tracks, liked songs, history, and custom settings.
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setShowResetConfirm(false)}
                    disabled={isResetting}
                    className={`flex-1 py-1.5 rounded-lg text-xs font-semibold border ${
                      isDark ? 'border-zinc-700 bg-zinc-800 text-zinc-300' : 'border-zinc-300 bg-zinc-100 text-zinc-700'
                    }`}
                  >
                    Cancel
                  </button>
                  <button
                    onClick={handleResetAllData}
                    disabled={isResetting}
                    className="flex-1 py-1.5 rounded-lg text-xs font-bold bg-red-600 text-white hover:bg-red-700 transition-colors"
                  >
                    {isResetting ? 'Resetting...' : 'Yes, Reset'}
                  </button>
                </div>
              </div>
            )}
          </section>

          {/* Version Info & Disclaimer */}
          <div className={`text-center pt-2 pb-4 ${isDark ? 'text-zinc-600' : 'text-zinc-400'} text-[11px] space-y-1.5`}>
            <div>Masakali v1.0 • Engineered by Shivansh Makwana</div>
            <p className="text-[10px] leading-relaxed max-w-xs mx-auto text-zinc-500">
              Masakali is an educational open-source audio player interface. All media belongs to respective owners.
            </p>
          </div>

        </div>
      </div>
    </div>
  );
}
