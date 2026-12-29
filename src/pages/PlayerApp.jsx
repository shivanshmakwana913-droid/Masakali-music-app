import React, { useState, useEffect, useMemo, useRef, useCallback, lazy, Suspense } from 'react';
import {
  Search, Play, Pause, Heart, Sparkles, Sliders, Mic2,
  Disc3, Radio, Waves, Music, X, ListPlus, Download, Check,
  RefreshCw, Info, Maximize2, MoreVertical, Plus, FolderPlus,
  Clock, Flame, Headphones, Compass, Library as LibraryIcon,
  FolderOpen, Share2, BarChart2, Trash2, Zap, Moon, Sunrise, Sunset, Quote
} from 'lucide-react';
import { useAudioEngine } from '../hooks/useAudioEngine';
import { useRecommendationFeed } from '../hooks/useRecommendationFeed';
import { useBackNavigation } from '../hooks/useBackNavigation';
import {
  searchMusic,
  getCachedSearchResults,
  fetchLyrics,
  fetchTrendingMusic,
  getCachedTrendingMusic,
  wakeUpBackend,
  fetchSearchSuggestions,
  generateMoodMix,
  createSyncRoom,
  getSyncRoom,
  syncRoomState,
  API_BASE,
  getHighResThumbnail,
  handleCoverImageError,
  predictiveWarmTrack
} from '../services/musicApi';
import { extractCoverGlowColor } from '../utils/colorExtractor';
import { getAllOfflineTracks } from '../utils/offlineStorage';
import {
  getGroupedListeningHistory,
  getListeningHistory,
  clearListeningHistory
} from '../utils/musicStats';
import {
  recordLikeOrRingtone,
  getUserTaste,
  saveUserTaste,
  buildPersonalizedHomeQueries,
  recordSearchArtistAffinity
} from '../utils/nextSongAlgo';
import { recordLikeSignal } from '../utils/tasteEngine';
import Sidebar from '../components/player/Sidebar';
import MobileTabBar from '../components/player/MobileTabBar';
import MiniPlayer from '../components/player/MiniPlayer';
const AudioStudioDrawer = lazy(() => import('../components/player/AudioStudioDrawer'));
const SyncedLyricsDrawer = lazy(() => import('../components/player/SyncedLyricsDrawer'));
const SmartQueueDrawer = lazy(() => import('../components/player/SmartQueueDrawer'));
const FullScreenPlayer = lazy(() => import('../components/player/FullScreenPlayer'));
const TrackActionSheet = lazy(() => import('../components/player/TrackActionSheet'));
const RingtoneClipperModal = lazy(() => import('../components/player/RingtoneClipperModal'));
const LyricStatusCardModal = lazy(() => import('../components/player/LyricStatusCardModal'));
const SupportDevModal = lazy(() => import('../components/player/SupportDevModal'));
const ListeningStatsModal = lazy(() => import('../components/player/ListeningStatsModal'));
const DownloadAppModal = lazy(() => import('../components/player/DownloadAppModal'));
const ListenTogetherModal = lazy(() => import('../components/player/ListenTogetherModal'));
const TasteOnboardingModal = lazy(() => import('../components/player/TasteOnboardingModal'));
const SettingsDrawer = lazy(() => import('../components/player/SettingsDrawer'));
import MasakaliLogo from '../components/common/MasakaliLogo';
import MasakaliHeader from '../components/common/MasakaliHeader';
import HeroGreeting from '../components/common/HeroGreeting';
import { MasakaliInlineLoader } from '../components/common/SplashLoader';
import { useInstallPrompt } from '../hooks/useInstallPrompt';
import { useTheme } from '../context/ThemeContext';

const VIBE_CATEGORIES = [
  { id: 'cat-trending', name: 'Trending Hits', query: 'top hits 2024 trending', color: 'from-amber-500/20 to-orange-500/10' },
  { id: 'cat-bollywood', name: 'Bollywood', query: 'bollywood latest hits songs', color: 'from-rose-500/20 to-pink-500/10' },
  { id: 'cat-chill', name: 'Chill Vibes', query: 'chill acoustic hindi songs', color: 'from-violet-500/20 to-purple-500/10' },
  { id: 'cat-party', name: 'Party & Dance', query: 'party dance club remix', color: 'from-cyan-500/20 to-blue-500/10' },
  { id: 'cat-acoustic', name: 'Acoustic Calm', query: 'acoustic guitar chill songs', color: 'from-yellow-500/20 to-amber-500/10' }
];

// Utility helper to safely deduplicate track arrays by unique ID
function deduplicateTracks(trackList) {
  if (!Array.isArray(trackList)) return [];
  const map = new Map();
  for (const track of trackList) {
    if (track && track.id && !map.has(track.id)) {
      map.set(track.id, track);
    }
  }
  return Array.from(map.values());
}

// Fisher-Yates shuffle helper for fresh varied Home rows on every refresh
function shuffleList(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

// Prioritize tracks NOT in prev_home_ids and Fisher-Yates shuffle so every refresh is fresh
function prioritizeUnseenAndShuffle(trackList, prevIdsSet) {
  const deduped = deduplicateTracks(trackList);
  if (!prevIdsSet || prevIdsSet.size === 0) return shuffleList(deduped);
  const unseen = shuffleList(deduped.filter((t) => !prevIdsSet.has(t.id)));
  const seen = shuffleList(deduped.filter((t) => prevIdsSet.has(t.id)));
  return [...unseen, ...seen];
}

export default function PlayerApp() {
  const engine = useAudioEngine([]);
  const {
    currentTrack,
    isPlaying,
    togglePlay,
    playTrack,
    tracks,
    queue,
    playNextInQueue,
    autoPlayRadio,
    toggleAutoPlayRadio,
    cachedTrackIds,
    saveTrackOffline,
    removeOfflineTrack,
    toastMessage,
    formatTime
  } = engine;

  // Navigation & Drawer States
  const { isDark } = useTheme();
  const [currentTab, setCurrentTab] = useState('home'); // 'home' | 'search' | 'library'
  const [isLyricsOpen, setIsLyricsOpen] = useState(false);
  const [isStudioOpen, setIsStudioOpen] = useState(false);
  const [isQueueOpen, setIsQueueOpen] = useState(false);
  const [isFullScreenOpen, setIsFullScreenOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);

  // Track 3-Dot Options Action Sheet Target
  const [actionTrack, setActionTrack] = useState(null);

  // Ringtone Clipper Modal State
  const [clipperTrack, setClipperTrack] = useState(null);

  // Lyric Status Card Modal State
  const [isLyricCardOpen, setIsLyricCardOpen] = useState(false);
  const [lyricCardInitialIndex, setLyricCardInitialIndex] = useState(0);

  // Home Screen Spotlight, Mood Pills & Data
  const [activeMood, setActiveMood] = useState('trending');
  const [moodTracks, setMoodTracks] = useState([]);
  const [isLoadingMood, setIsLoadingMood] = useState(false);
  const [spotlightIndex, setSpotlightIndex] = useState(0);
  const spotlightTouchStartX = useRef(null);
  const [trendingTracks, setTrendingTracks] = useState(() => getCachedTrendingMusic());
  const [recentlyPlayed, setRecentlyPlayed] = useState([]);

  // Search State
  const [searchQuery, setSearchQuery] = useState('');
  const [isSearching, setIsSearching] = useState(false);
  const [searchResults, setSearchResults] = useState([]);
  const [searchSuggestions, setSearchSuggestions] = useState([]);
  const [correctedSearchQuery, setCorrectedSearchQuery] = useState(null);
  const [lyricMatchInfo, setLyricMatchInfo] = useState(null);
  const [searchPage, setSearchPage] = useState(1);
  const [hasMoreSearch, setHasMoreSearch] = useState(false);
  const [isLoadingMoreSearch, setIsLoadingMoreSearch] = useState(false);
  const [searchCategory, setSearchCategory] = useState('all'); // 'all' | 'songs' | 'artists' | 'albums' | 'remixes'
  const [searchArtists, setSearchArtists] = useState([]);
  const [searchAlbums, setSearchAlbums] = useState([]);
  const searchLoadMoreRef = useRef(null);
  const searchDebounceRef = useRef(null);
  const searchAbortRef = useRef(null);
  const searchSeqRef = useRef(0);
  const suggestionDebounceRef = useRef(null);
  const globalSearchInputRef = useRef(null);

  // Library State
  const [librarySubTab, setLibrarySubTab] = useState('liked'); // 'liked' | 'offline' | 'local' | 'history' | 'playlists'
  const [localTracks, setLocalTracks] = useState([]);
  const [customPlaylists, setCustomPlaylists] = useState([]);
  const [activePlaylistId, setActivePlaylistId] = useState(null);
  const [offlineTracksList, setOfflineTracksList] = useState([]);
  const [listeningHistory, setListeningHistory] = useState(() => getListeningHistory());

  // Support Developer, Listening Stats, Listen Together & Mood Mix States
  const [isSupportModalOpen, setIsSupportModalOpen] = useState(false);
  const [isStatsOpen, setIsStatsOpen] = useState(false);
  const [isListenTogetherOpen, setIsListenTogetherOpen] = useState(false);
  const [userTaste, setUserTaste] = useState(() => getUserTaste());
  const [isTasteModalOpen, setIsTasteModalOpen] = useState(() => !getUserTaste());
  const [isTasteMandatory, setIsTasteMandatory] = useState(() => !getUserTaste());
  const [personalizedFeed, setPersonalizedFeed] = useState(() => {
    try {
      const raw = localStorage.getItem('masakali_home_feed_cache_v1');
      if (raw) {
        const cached = JSON.parse(raw);
        if (cached && (Array.isArray(cached.spotlight) || Array.isArray(cached.vibeRow))) {
          return {
            spotlight: Array.isArray(cached.spotlight) ? cached.spotlight : [],
            artistRow: Array.isArray(cached.artistRow) ? cached.artistRow : [],
            languageRow: Array.isArray(cached.languageRow) ? cached.languageRow : [],
            vibeRow: Array.isArray(cached.vibeRow) ? cached.vibeRow : [],
            meta: cached.meta || null,
            loading: false
          };
        }
      }
    } catch (_) {}
    return {
      spotlight: [],
      artistRow: [],
      languageRow: [],
      vibeRow: [],
      meta: null,
      loading: false
    };
  });
  const [roomCode, setRoomCode] = useState(null);
  const [isSyncingRoom, setIsSyncingRoom] = useState(false);
  const [moodPrompt, setMoodPrompt] = useState('');
  const [isGeneratingMoodMix, setIsGeneratingMoodMix] = useState(false);
  const [isKeyboardOpen, setIsKeyboardOpen] = useState(false);
  const [recentSearches, setRecentSearches] = useState(() => {
    try {
      const saved = localStorage.getItem('as_music_recent_searches');
      const parsed = saved ? JSON.parse(saved) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  });
  const [swipeRow, setSwipeRow] = useState({ key: null, dx: 0 });
  const swipeStartRef = useRef({ key: null, x: 0, y: 0 });
  const clientIdRef = useRef(`u-${Math.random().toString(36).slice(2, 9)}`);
  const isRemoteSyncRef = useRef(false);

  // PWA & Native App Installation
  const { canInstall, isInstalled, isIOS, isAndroid, promptInstall } = useInstallPrompt();
  const [isDownloadModalOpen, setIsDownloadModalOpen] = useState(false);

  // Mobile Hardware / Browser Back Button Navigation & Double-Back Exit Protection
  useBackNavigation({
    views: [
      { id: 'support', isOpen: isSupportModalOpen, close: () => setIsSupportModalOpen(false) },
      { id: 'taste-picker', isOpen: isTasteModalOpen && !isTasteMandatory, close: () => setIsTasteModalOpen(false) },
      { id: 'listen-together', isOpen: isListenTogetherOpen, close: () => setIsListenTogetherOpen(false) },
      { id: 'download', isOpen: isDownloadModalOpen, close: () => setIsDownloadModalOpen(false) },
      { id: 'stats', isOpen: isStatsOpen, close: () => setIsStatsOpen(false) },
      { id: 'lyric-card', isOpen: isLyricCardOpen, close: () => setIsLyricCardOpen(false) },
      { id: 'clipper', isOpen: !!clipperTrack, close: () => setClipperTrack(null) },
      { id: 'action-sheet', isOpen: !!actionTrack, close: () => setActionTrack(null) },
      { id: 'settings', isOpen: isSettingsOpen, close: () => setIsSettingsOpen(false) },
      { id: 'studio', isOpen: isStudioOpen, close: () => setIsStudioOpen(false) },
      { id: 'lyrics', isOpen: isLyricsOpen, close: () => setIsLyricsOpen(false) },
      { id: 'queue', isOpen: isQueueOpen, close: () => setIsQueueOpen(false) },
      { id: 'fullscreen-player', isOpen: isFullScreenOpen, close: () => setIsFullScreenOpen(false) },
      { id: 'tab-nav', isOpen: currentTab !== 'home', close: () => setCurrentTab('home') }
    ],
    onExitPrompt: (msg) => engine.showToast && engine.showToast(msg)
  });

  const handleOpenDownload = async () => {
    if (canInstall) {
      const res = await promptInstall();
      if (res && res.outcome === 'accepted') {
        engine.showToast('Masakali installed successfully!');
        return;
      }
    }
    setIsDownloadModalOpen(true);
  };

  // Backend Connectivity & Instant Cached Startup State
  const [isBackendOnline, setIsBackendOnline] = useState(true);
  const [isWakingServer, setIsWakingServer] = useState(false);
  const [isLoadingTrending, setIsLoadingTrending] = useState(() => getCachedTrendingMusic().length === 0);

  // Persisted Liked Songs state in localStorage
  const [likedTrackIds, setLikedTrackIds] = useState(() => {
    try {
      const saved = localStorage.getItem('as_music_liked_tracks');
      const parsed = saved ? JSON.parse(saved) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem('as_music_liked_tracks', JSON.stringify(likedTrackIds));
    } catch (e) { }
  }, [likedTrackIds]);

  const toggleLike = (trackId) => {
    const isAdding = !likedTrackIds.includes(trackId);
    const pool = [
      ...tracks,
      ...trendingTracks,
      ...recentlyPlayed,
      ...offlineTracksList,
      ...(engine.currentTrack ? [engine.currentTrack] : []),
      ...(engine.queue || [])
    ];
    const target = pool.find((t) => t && t.id === trackId);
    if (isAdding) {
      if (target) {
        recordLikeOrRingtone(target);
        if (typeof engine.notifyTrackLiked === 'function') {
          engine.notifyTrackLiked(target);
        }
      }
    } else if (target) {
      recordLikeSignal(target, false);
    }
    setLikedTrackIds((prev) =>
      prev.includes(trackId) ? prev.filter((id) => id !== trackId) : [...prev, trackId]
    );
  };

  // Greeting + Time-of-Day dynamic mood context
  const greeting = useMemo(() => {
    const hour = new Date().getHours();
    if (hour >= 5 && hour < 12) return 'Good morning • Morning Serenity';
    if (hour >= 12 && hour < 18) return 'Good afternoon • Afternoon Focus & Flow';
    if (hour >= 18 && hour < 22) return 'Good evening • Evening Unwind';
    return 'Late Night Drive';
  }, []);

  // Load recent session for the one-tap "Continue Listening" pill
  const [resumeSession, setResumeSession] = useState(() => {
    try {
      const raw = localStorage.getItem('masakali_session');
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed?.track?.id && (!parsed.savedAt || Date.now() - parsed.savedAt < 3600000)) {
        return parsed;
      }
    } catch (_) {}
    return null;
  });

  // Listen Together Room Handlers & Real-Time SSE Sync
  const handleCreateRoom = async () => {
    setIsSyncingRoom(true);
    try {
      const data = await createSyncRoom({
        track: currentTrack || null,
        isPlaying,
        currentTime: engine.currentTime || 0
      });
      if (data?.code) {
        setRoomCode(data.code);
        engine.showToast(`Room ${data.code} created!`);
      }
    } catch (_) {
      engine.showToast('Could not create room. Check connection.');
    } finally {
      setIsSyncingRoom(false);
    }
  };

  const handleJoinRoom = async (code) => {
    setIsSyncingRoom(true);
    try {
      const data = await getSyncRoom(code);
      setRoomCode(data.code);
      if (data.state?.track) {
        isRemoteSyncRef.current = true;
        playTrack(data.state.track, null, { isAutoAdvance: true });
        if (typeof data.state.currentTime === 'number' && data.state.currentTime > 1) {
          setTimeout(() => engine.seek(data.state.currentTime), 350);
        }
        setTimeout(() => { isRemoteSyncRef.current = false; }, 500);
      }
      engine.showToast(`Joined Room ${data.code}`);
      setIsListenTogetherOpen(false);
    } catch (_) {
      engine.showToast('Room not found or expired');
    } finally {
      setIsSyncingRoom(false);
    }
  };

  const handleLeaveRoom = () => {
    setRoomCode(null);
    engine.showToast('Left Listen Together room');
  };

  // Auto-join ?room=XXXX if opened via invite link
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const inviteCode = params.get('room');
    if (inviteCode && /^\d{4}$/.test(inviteCode)) {
      handleJoinRoom(inviteCode);
    }
  }, []);

  // Subscribe to SSE room events when inside a room
  useEffect(() => {
    if (!roomCode) return;
    let es;
    try {
      es = new EventSource(`${API_BASE}/api/rooms/${encodeURIComponent(roomCode)}/events`);
      es.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data);
          if (msg.senderId === clientIdRef.current || !msg.state) return;
          isRemoteSyncRef.current = true;
          const st = msg.state;
          if (st.track && st.track.id !== currentTrack?.id) {
            playTrack(st.track, null, { isAutoAdvance: true });
          }
          if (typeof st.currentTime === 'number' && Math.abs((engine.currentTime || 0) - st.currentTime) > 2.5) {
            engine.seek(st.currentTime);
          }
          if (st.isPlaying !== isPlaying) {
            togglePlay();
          }
          setTimeout(() => { isRemoteSyncRef.current = false; }, 450);
        } catch (_) {}
      };
    } catch (_) {}
    return () => { if (es) es.close(); };
  }, [roomCode, currentTrack?.id, isPlaying]);

  // Broadcast local track/play changes to active room
  useEffect(() => {
    if (!roomCode || isRemoteSyncRef.current) return;
    syncRoomState(roomCode, {
      track: currentTrack || null,
      isPlaying,
      currentTime: engine.currentTime || 0,
      senderId: clientIdRef.current
    }).catch(() => {});
  }, [roomCode, currentTrack?.id, isPlaying]);

  // 1-Line "Mood-to-Playlist" Smart Generator
  const handleCreateMoodMix = async (e) => {
    if (e) e.preventDefault();
    const prompt = moodPrompt.trim();
    if (!prompt || isGeneratingMoodMix) return;
    setIsGeneratingMoodMix(true);
    engine.showToast('Generating your 15-song Mood Mix...');
    try {
      const res = await generateMoodMix(prompt);
      if (res.tracks && res.tracks.length > 0) {
        playTrack(res.tracks[0], null, { isAutoAdvance: true });
        if (engine.setQueue && res.tracks.length > 1) {
          engine.setQueue(res.tracks.slice(1, 15));
        }
        setSearchResults(res.tracks);
        engine.showToast(`Playing "${prompt}" (${res.tracks.length} songs)`);
      } else {
        engine.showToast('No tracks found for that mood. Try another phrase.');
      }
    } catch (_) {
      engine.showToast('Could not generate mood mix right now.');
    } finally {
      setIsGeneratingMoodMix(false);
    }
  };

  // Mobile Virtual Keyboard Safety: hide bottom tab bar gracefully while typing
  useEffect(() => {
    const onFocusIn = (e) => {
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') {
        setIsKeyboardOpen(true);
      }
    };
    const onFocusOut = () => {
      setTimeout(() => {
        const activeTag = document.activeElement?.tagName;
        if (activeTag !== 'INPUT' && activeTag !== 'TEXTAREA') {
          setIsKeyboardOpen(false);
        }
      }, 120);
    };
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    return () => {
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
    };
  }, []);

  // Persist Recent Searches
  const saveRecentSearch = (term) => {
    const clean = String(term || '').trim();
    if (clean.length < 2) return;
    setRecentSearches((prev) => {
      const updated = [clean, ...prev.filter((s) => s.toLowerCase() !== clean.toLowerCase())].slice(0, 8);
      try { localStorage.setItem('as_music_recent_searches', JSON.stringify(updated)); } catch (_) {}
      return updated;
    });
  };

  const removeRecentSearch = (term) => {
    setRecentSearches((prev) => {
      const updated = prev.filter((s) => s !== term);
      try { localStorage.setItem('as_music_recent_searches', JSON.stringify(updated)); } catch (_) {}
      return updated;
    });
  };

  // Swipe Right to Play Next helper for Track Rows
  const getRowSwipeHandlers = (rowKey, track) => ({
    onTouchStart: (e) => {
      const t = e.touches?.[0];
      if (!t) return;
      swipeStartRef.current = { key: rowKey, x: t.clientX, y: t.clientY };
    },
    onTouchMove: (e) => {
      if (swipeStartRef.current.key !== rowKey) return;
      const t = e.touches?.[0];
      if (!t) return;
      const dx = t.clientX - swipeStartRef.current.x;
      const dy = t.clientY - swipeStartRef.current.y;
      if (dx > 12 && Math.abs(dx) > Math.abs(dy)) {
        setSwipeRow({ key: rowKey, dx: Math.min(96, dx) });
      }
    },
    onTouchEnd: () => {
      if (swipeStartRef.current.key === rowKey && swipeRow.key === rowKey && swipeRow.dx >= 64) {
        playNextInQueue(track);
      }
      swipeStartRef.current = { key: null, x: 0, y: 0 };
      setSwipeRow({ key: null, dx: 0 });
    }
  });

  // Load dynamic personalized Spotlight & Home rows from user taste + masakali_affinity
  const loadPersonalizedHomeFeed = useCallback(async () => {
    const taste = getUserTaste();
    if (!taste) return;

    const queries = buildPersonalizedHomeQueries();
    setPersonalizedFeed((prev) => ({ ...prev, meta: queries, loading: true }));

    let prevHomeIds = new Set();
    try {
      const rawPrev = sessionStorage.getItem('prev_home_ids');
      const parsedPrev = rawPrev ? JSON.parse(rawPrev) : [];
      if (Array.isArray(parsedPrev)) prevHomeIds = new Set(parsedPrev);
    } catch (_) {}

    try {
      const [spotRes, artistRes, langRes, vibeRes] = await Promise.all([
        searchMusic(queries.spotlightQuery, true).catch(() => ({ tracks: [] })),
        searchMusic(queries.artistRowQuery, true).catch(() => ({ tracks: [] })),
        searchMusic(queries.languageRowQuery, true).catch(() => ({ tracks: [] })),
        searchMusic(queries.vibeRowQuery, true).catch(() => ({ tracks: [] }))
      ]);

      const nextSpotlight = prioritizeUnseenAndShuffle(spotRes?.tracks || [], prevHomeIds).slice(0, 6);
      const nextArtistRow = prioritizeUnseenAndShuffle(artistRes?.tracks || [], prevHomeIds).slice(0, 8);
      const nextLangRow = prioritizeUnseenAndShuffle(langRes?.tracks || [], prevHomeIds).slice(0, 8);
      const nextVibeRow = prioritizeUnseenAndShuffle(vibeRes?.tracks || [], prevHomeIds).slice(0, 15);

      try {
        const shownIds = [...new Set([
          ...nextSpotlight.map((t) => t.id),
          ...nextArtistRow.map((t) => t.id),
          ...nextLangRow.map((t) => t.id),
          ...nextVibeRow.map((t) => t.id)
        ])].slice(0, 60);
        if (shownIds.length > 0) {
          sessionStorage.setItem('prev_home_ids', JSON.stringify(shownIds));
        }
      } catch (_) {}

      const nextFeed = {
        spotlight: nextSpotlight,
        artistRow: nextArtistRow,
        languageRow: nextLangRow,
        vibeRow: nextVibeRow,
        meta: queries,
        loading: false
      };
      setPersonalizedFeed(nextFeed);
      try {
        localStorage.setItem('masakali_home_feed_cache_v1', JSON.stringify(nextFeed));
      } catch (_) {}
    } catch (_) {
      setPersonalizedFeed((prev) => ({ ...prev, loading: false }));
    }
  }, []);

  useEffect(() => {
    if (userTaste) {
      loadPersonalizedHomeFeed();
    }
  }, [userTaste, loadPersonalizedHomeFeed]);

  const handleSaveTaste = (newTaste) => {
    const saved = saveUserTaste(newTaste);
    setUserTaste(saved);
    setIsTasteMandatory(false);
    setIsTasteModalOpen(false);
    engine.showToast('Personalized feed ready!');
  };

  // Non-Blocking Startup: cached trending tracks are already rendered at 0ms.
  // Refresh fresh trending tracks silently in the background.
  useEffect(() => {
    let active = true;

    fetchTrendingMusic(false).then((data) => {
      if (active && Array.isArray(data) && data.length > 0) {
        setTrendingTracks(shuffleList(data));
      }
      if (active) setIsLoadingTrending(false);
    }).catch(() => {
      if (active) setIsLoadingTrending(false);
    });

    // Load recently played and listening history
    try {
      const hist = getListeningHistory();
      setListeningHistory(hist);
      setRecentlyPlayed(hist.slice(0, 10));
    } catch (e) { }

    // Load custom playlists
    try {
      const storedPl = localStorage.getItem('as_music_custom_playlists');
      if (storedPl) {
        const parsedPl = JSON.parse(storedPl);
        setCustomPlaylists(Array.isArray(parsedPl) ? parsedPl : []);
      } else {
        const defaults = [
          { id: 'pl-favs', title: 'Favorites', trackIds: [] },
          { id: 'pl-vibes', title: 'Night Vibes', trackIds: [] }
        ];
        localStorage.setItem('as_music_custom_playlists', JSON.stringify(defaults));
        setCustomPlaylists(defaults);
      }
    } catch (e) { }

    return () => {
      active = false;
    };
  }, []);

  // Sync listening history & recently played when currentTrack changes or stats event fires
  useEffect(() => {
    const syncHistory = () => {
      const hist = getListeningHistory();
      setListeningHistory(hist);
      setRecentlyPlayed(hist.slice(0, 10));
    };

    syncHistory();
    window.addEventListener('as_music_stats_updated', syncHistory);
    return () => window.removeEventListener('as_music_stats_updated', syncHistory);
  }, [currentTrack?.id]);

  // Grouped Listening History: Today, Yesterday, Earlier
  const groupedHistory = useMemo(() => {
    return getGroupedListeningHistory();
  }, [listeningHistory]);

  // Clear listening history
  const handleClearHistory = () => {
    clearListeningHistory();
    setListeningHistory([]);
    setRecentlyPlayed([]);
    if (engine.showToast) engine.showToast('Listening history cleared');
  };

  // Refresh offline tracks list when cached IDs change
  useEffect(() => {
    getAllOfflineTracks().then((list) => {
      setOfflineTracksList(list);
    }).catch(() => { });
  }, [cachedTrackIds]);

  // Dynamic Cover Art Ambient Glow Colors
  const ambientGlow = useMemo(() => {
    return extractCoverGlowColor(currentTrack?.cover, currentTrack?.title);
  }, [currentTrack?.cover, currentTrack?.title]);

  // Background prefetch real synced lyrics as soon as track starts playing or changes
  useEffect(() => {
    if (!currentTrack) return;
    fetchLyrics(currentTrack.title, currentTrack.artist, currentTrack.duration, currentTrack.id, false, currentTrack.id).then((res) => {
      if (res && res.lyrics && res.lyrics.length > 0) {
        currentTrack.lyrics = res.lyrics;
      }
    }).catch(() => { });
  }, [currentTrack?.id, currentTrack?.title]);

  // Ultra-Fast Song Search: 0ms cache hit + 200ms debounce + AbortController cancellation
  useEffect(() => {
    // Immediately cancel any outdated in-flight search request
    if (searchAbortRef.current) {
      searchAbortRef.current.abort();
      searchAbortRef.current = null;
    }

    const trimmedQuery = searchQuery.trim();
    if (!trimmedQuery) {
      setIsSearching(false);
      setSearchResults([]);
      setSearchSuggestions([]);
      setCorrectedSearchQuery(null);
      setLyricMatchInfo(null);
      setSearchPage(1);
      setHasMoreSearch(false);
      setSearchArtists([]);
      setSearchAlbums([]);
      return;
    }

    // 0ms instant hit from in-memory Map / sessionStorage cache (repeats & backspaces)
    const cached = getCachedSearchResults(trimmedQuery, 1);
    if (cached && Array.isArray(cached.tracks) && cached.tracks.length > 0) {
      setSearchPage(1);
      setSearchCategory('all');
      setSearchResults(cached.tracks);
      setSearchArtists(cached.artists || []);
      setSearchAlbums(cached.albums || []);
      setHasMoreSearch(Boolean(cached.hasMore));
      setCorrectedSearchQuery(cached.correctedQuery || null);
      setLyricMatchInfo(cached.matchedFromLyrics && cached.lyricMatchInfo ? cached.lyricMatchInfo : null);
      setIsSearching(false);
      return;
    }

    // Fetch search suggestions quickly (150ms debounce)
    if (suggestionDebounceRef.current) clearTimeout(suggestionDebounceRef.current);
    suggestionDebounceRef.current = setTimeout(async () => {
      if (trimmedQuery.length >= 2) {
        const sugs = await fetchSearchSuggestions(trimmedQuery);
        if (searchQuery.trim() === trimmedQuery) {
          setSearchSuggestions(sugs);
        }
      }
    }, 150);

    // 200ms debounced search with AbortController so stale requests never overwrite the latest query
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    const seq = ++searchSeqRef.current;
    const controller = new AbortController();
    searchAbortRef.current = controller;

    searchDebounceRef.current = setTimeout(async () => {
      setIsSearching(true);
      setSearchPage(1);
      setSearchCategory('all');
      try {
        const res = await searchMusic(trimmedQuery, false, 1, 30, controller.signal);
        if (controller.signal.aborted || searchSeqRef.current !== seq || res?.aborted) return;
        setSearchResults(res.tracks || []);
        setSearchArtists(res.artists || []);
        setSearchAlbums(res.albums || []);
        setHasMoreSearch(Boolean(res.hasMore));
        if (res.tracks && res.tracks.length > 0) {
          recordSearchArtistAffinity(trimmedQuery);
        }
        setCorrectedSearchQuery(res.correctedQuery || null);
        setLyricMatchInfo(res.matchedFromLyrics && res.lyricMatchInfo ? res.lyricMatchInfo : null);
      } finally {
        if (!controller.signal.aborted && searchSeqRef.current === seq) {
          setIsSearching(false);
        }
      }
    }, 200);

    return () => {
      if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
      if (suggestionDebounceRef.current) clearTimeout(suggestionDebounceRef.current);
      controller.abort();
    };
  }, [searchQuery]);

  // Revoke local audio blob URLs on unmount to prevent memory leaks
  const localTracksRef = useRef(localTracks);
  localTracksRef.current = localTracks;
  useEffect(() => {
    return () => {
      for (const t of localTracksRef.current || []) {
        if (t?.audioUrl && t.audioUrl.startsWith('blob:')) {
          try { URL.revokeObjectURL(t.audioUrl); } catch (_) {}
        }
      }
    };
  }, []);

  // Play Local Device Audio Files (Offline Native Web Audio)
  const handleLocalFilesSelect = (e) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;

    const newItems = files.map((file, idx) => {
      const rawName = file.name.replace(/\.[^/.]+$/, '');
      let title = rawName;
      let artist = 'Local Audio';
      if (rawName.includes(' - ')) {
        const parts = rawName.split(' - ');
        artist = parts[0].trim();
        title = parts.slice(1).join(' - ').trim();
      }

      const blobUrl = URL.createObjectURL(file);
      const id = `local-${Date.now()}-${idx}-${Math.random().toString(36).substring(2, 7)}`;

      return {
        id,
        title,
        artist,
        album: 'Local Device Audio',
        duration: 180,
        durationFormatted: 'Local',
        cover: 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=600&auto=format&fit=crop&q=80',
        audioUrl: blobUrl,
        source: 'local',
        genre: 'Local Audio',
        tags: ['Local Audio', 'Offline'],
        file,
        lyrics: []
      };
    });

    setLocalTracks((prev) => [...newItems, ...prev]);
    engine.setTracks((prev) => [...newItems, ...prev]);
    engine.playTrack(newItems[0]);
    setLibrarySubTab('local');
    engine.showToast(`Loaded ${newItems.length} local audio track${newItems.length > 1 ? 's' : ''}`);
    e.target.value = '';
  };

  // Native Share App Handler
  const handleShareApp = async () => {
    const shareData = {
      title: 'Masakali',
      text: 'Free Your Music. Fly Without Ads. Listen to music & edit audio live with Masakali — Audio Studio, Live Karaoke & Synced Lyrics! Zero ads, <1MB app:',
      url: window.location.origin || window.location.href
    };

    if (navigator.share) {
      try {
        await navigator.share(shareData);
        engine.showToast('Thanks for sharing Masakali!');
        return;
      } catch (err) {
        if (err.name === 'AbortError') return;
      }
    }

    try {
      await navigator.clipboard.writeText(`${shareData.text} ${shareData.url}`);
      engine.showToast('Masakali invite link copied to clipboard!');
    } catch {
      engine.showToast('Unable to copy link');
    }
  };

  // Tactile Mood Chips configuration
  const MOOD_CHIPS = [
    { id: 'trending', label: 'Trending', icon: Flame, query: null },
    { id: 'acoustic', label: 'Acoustic Chill', icon: Moon, query: 'acoustic unplugged chill hindi' },
    { id: 'romantic', label: 'Romantic', icon: Heart, query: 'romantic bollywood hits' },
    { id: 'party', label: 'Party Hits', icon: Zap, query: 'bollywood party dance hits' }
  ];

  const handleMoodChipClick = async (chip) => {
    setActiveMood(chip.id);

    if (!chip.query) {
      setMoodTracks([]);
      setIsLoadingMood(false);
      return;
    }

    setIsLoadingMood(true);
    try {
      let res = await searchMusic(chip.query);
      if (!res || !Array.isArray(res.tracks) || res.tracks.length === 0) {
        res = await searchMusic(chip.query, true);
      }
      if (res && Array.isArray(res.tracks)) {
        setMoodTracks(res.tracks);
      }
    } catch (_) {}
    setIsLoadingMood(false);
  };

  // Handle Quick Playlist / Mood click - dynamically fetches real matching songs & queues them
  const handlePlaylistClick = async (playlist) => {
    if (engine.showToast) {
      engine.showToast(`Loading "${playlist.title}" mix...`);
    }

    // 2. Fetch real matching songs from /api/search
    try {
      const res = await searchMusic(playlist.searchQuery || playlist.title);
      if (res && res.tracks && res.tracks.length > 0) {
        // Play first track immediately
        playTrack(res.tracks[0]);
        // Queue the rest for endless continuous listening
        if (res.tracks.length > 1 && engine.setQueue) {
          engine.setQueue(res.tracks.slice(1, 15));
        }
        if (engine.showToast) {
          engine.showToast(`Playing "${playlist.title}" (${res.tracks.length} songs)`);
        }
        return;
      }
    } catch (err) {
      console.warn('Playlist search error:', err);
    }

    // Fallback: local mock track matching vibe
    const match = tracks.find(t => t.tags?.some(tag => tag.toLowerCase().includes(playlist.vibe.split(' ')[0].toLowerCase()))) || tracks[0];
    if (match) playTrack(match);
  };

  // All custom playlists tracks resolution for Library tab
  const activeCustomPlaylist = useMemo(() => {
    if (!activePlaylistId) return null;
    return customPlaylists.find(pl => pl.id === activePlaylistId) || null;
  }, [activePlaylistId, customPlaylists]);

  const activeCustomPlaylistTracks = useMemo(() => {
    if (!activeCustomPlaylist) return [];
    const idSet = new Set(activeCustomPlaylist.trackIds || []);
    const fromAll = [...tracks, ...trendingTracks, ...recentlyPlayed, ...offlineTracksList];
    const unique = [];
    const seen = new Set();
    for (const t of fromAll) {
      if (idSet.has(t.id) && !seen.has(t.id)) {
        seen.add(t.id);
        unique.push(t);
      }
    }
    return unique;
  }, [activeCustomPlaylist, tracks, trendingTracks, recentlyPlayed, offlineTracksList]);

  // Liked tracks full objects
  const likedTracksList = useMemo(() => {
    const idSet = new Set(likedTrackIds);
    const fromAll = [...tracks, ...trendingTracks, ...recentlyPlayed, ...offlineTracksList];
    const unique = [];
    const seen = new Set();
    for (const t of fromAll) {
      if (idSet.has(t.id) && !seen.has(t.id)) {
        seen.add(t.id);
        unique.push(t);
      }
    }
    return unique;
  }, [likedTrackIds, tracks, trendingTracks, recentlyPlayed, offlineTracksList]);

  // Infinite Scroll Pagination for Search Results
  const loadMoreSearchResults = useCallback(async () => {
    if (isLoadingMoreSearch || isSearching || !hasMoreSearch || !searchQuery.trim()) return;
    setIsLoadingMoreSearch(true);
    const nextPage = searchPage + 1;
    try {
      const res = await searchMusic(searchQuery, false, nextPage, 30);
      if (Array.isArray(res.tracks) && res.tracks.length > 0) {
        setSearchResults((prev) => deduplicateTracks([...prev, ...res.tracks]));
        setSearchPage(nextPage);
        setHasMoreSearch(Boolean(res.hasMore));
      } else {
        setHasMoreSearch(false);
      }
    } catch (_) {
      setHasMoreSearch(false);
    } finally {
      setIsLoadingMoreSearch(false);
    }
  }, [isLoadingMoreSearch, isSearching, hasMoreSearch, searchQuery, searchPage]);

  useEffect(() => {
    const el = searchLoadMoreRef.current;
    if (!el || !hasMoreSearch || currentTab !== 'search') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          loadMoreSearchResults();
        }
      },
      { rootMargin: '240px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasMoreSearch, currentTab, loadMoreSearchResults]);

  // Guaranteed Unique & Deduplicated Track Lists across Views to eliminate duplicate React keys
  const uniqueSearchResults = useMemo(() => deduplicateTracks(searchResults), [searchResults]);
  const filteredSearchResults = useMemo(() => {
    if (searchCategory === 'songs') {
      return uniqueSearchResults.filter((t) => t.versionType !== 'remix');
    }
    if (searchCategory === 'remixes') {
      return uniqueSearchResults.filter((t) => t.versionType === 'remix' || /\b(lofi|lo-fi|slowed|reverb|remix|unplugged|cover|mashup)\b/i.test(t.title || ''));
    }
    return uniqueSearchResults;
  }, [uniqueSearchResults, searchCategory]);
  const uniqueTrendingTracks = useMemo(() => deduplicateTracks(trendingTracks), [trendingTracks]);
  const recFeed = useRecommendationFeed(uniqueTrendingTracks);
  const uniqueRecentlyPlayed = useMemo(() => deduplicateTracks(recentlyPlayed), [recentlyPlayed]);
  const uniqueLikedTracks = useMemo(() => deduplicateTracks(likedTracksList), [likedTracksList]);
  const uniqueOfflineTracks = useMemo(() => deduplicateTracks(offlineTracksList), [offlineTracksList]);
  const uniqueLocalTracks = useMemo(() => deduplicateTracks(localTracks), [localTracks]);
  const uniqueActiveCustomPlaylistTracks = useMemo(() => deduplicateTracks(activeCustomPlaylistTracks), [activeCustomPlaylistTracks]);
  const uniqueGroupedHistory = useMemo(() => ({
    today: deduplicateTracks(groupedHistory.today),
    yesterday: deduplicateTracks(groupedHistory.yesterday),
    earlier: deduplicateTracks(groupedHistory.earlier)
  }), [groupedHistory]);

  // Helper render track item with clean minimalist styling + Swipe Right to Play Next
  const renderTrackItem = (track, idx, extraClass = '', prefix = 'trk') => {
    const isCurrent = currentTrack?.id === track.id;
    const isTrackLiked = likedTrackIds.includes(track.id);
    const isOffline = cachedTrackIds.includes(track.id);
    const rowKey = `${prefix}-${track.id}-${idx}`;
    const rowOffset = swipeRow.key === rowKey ? swipeRow.dx : 0;

    return (
      <div
        key={rowKey}
        {...getRowSwipeHandlers(rowKey, track)}
        onPointerEnter={() => predictiveWarmTrack(track)}
        onTouchStart={() => predictiveWarmTrack(track)}
        onClick={() => {
          if (searchQuery.trim()) saveRecentSearch(searchQuery.trim());
          playTrack(track, null, { fromSearch: currentTab === 'search' });
          setIsFullScreenOpen(true);
        }}
        className={`relative overflow-hidden flex items-center justify-between px-4 py-2 transition-colors cursor-pointer group ${
          isDark
            ? isCurrent
              ? 'bg-[#1E1E1E]'
              : 'bg-[#121212] hover:bg-[#1A1A1A] active:bg-[#1E1E1E]'
            : isCurrent
              ? 'bg-zinc-100'
              : 'bg-white hover:bg-zinc-50 active:bg-zinc-100'
        } ${extraClass}`}
        style={{
          transform: rowOffset ? `translateX(${rowOffset * 0.6}px)` : undefined,
          transition: rowOffset ? 'none' : 'transform 180ms ease-out'
        }}
      >
        {rowOffset > 20 && (
          <div className="absolute left-2 top-1/2 -translate-y-1/2 px-2.5 py-1 rounded-full bg-[#1DB954] text-black text-[10px] font-bold pointer-events-none z-10">
            Play Next
          </div>
        )}
        {/* Left: 52x52 Cover + Expanded Title & Artist */}
        <div className="flex items-center gap-3 flex-1 min-w-0 pr-2">
          <div className={`relative w-[52px] h-[52px] rounded-[6px] overflow-hidden shrink-0 ${
            isDark ? 'bg-zinc-900' : 'bg-zinc-100'
          }`}>
            <img
              src={prefix === 'search-res' && track.thumbnail ? track.thumbnail : getHighResThumbnail(track.cover, track.id)}
              alt={track.title}
              referrerPolicy="no-referrer"
              onError={handleCoverImageError}
              className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300 ease-out"
              loading="lazy"
              decoding="async"
            />
            {isCurrent && isPlaying && (
              <div className="absolute inset-0 bg-black/45 flex items-end justify-center gap-[2.5px] pb-2 pointer-events-none">
                <span className="w-[3px] h-2.5 bg-[#1DB954] rounded-full animate-eq-1" />
                <span className="w-[3px] h-4 bg-[#1DB954] rounded-full animate-eq-2" />
                <span className="w-[3px] h-3 bg-[#1DB954] rounded-full animate-eq-3" />
              </div>
            )}
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              {isCurrent && (
                <span className="w-2 h-2 rounded-full bg-[#1DB954] shrink-0 animate-pulse" />
              )}
              <h4 className={`text-[15px] sm:text-base font-semibold leading-snug truncate ${
                isCurrent
                  ? 'text-[#1DB954]'
                  : isDark ? 'text-white' : 'text-zinc-950'
              }`}>
                {track.title}
              </h4>
            </div>
            <div className="flex items-center gap-1.5 mt-0.5 min-w-0">
              {track.source === 'local' && (
                <span className={`shrink-0 text-[9px] font-bold px-1.5 py-0.2 rounded border ${
                  isDark ? 'bg-zinc-800 text-zinc-300 border-zinc-700' : 'bg-zinc-200 text-zinc-700 border-zinc-300'
                }`}>
                  LOCAL
                </span>
              )}
              <p className={`text-[13px] truncate ${
                isDark ? 'text-[#B3B3B3]' : 'text-zinc-500'
              }`}>
                {track.artist}
              </p>
            </div>
            {track.matchedLyricLine && (
              <div className="flex flex-wrap items-center gap-1.5 mt-1">
                <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wider bg-[#1DB954]/15 text-[#1DB954] border border-[#1DB954]/30 shrink-0">
                  Matched in lyrics
                </span>
                <span
                  className={`inline-flex items-center max-w-full px-2 py-0.5 rounded-full text-[11px] italic truncate border ${
                    isDark
                      ? 'bg-[#1DB954]/10 border-[#1DB954]/30 text-[#1DB954]'
                      : 'bg-emerald-50 border-emerald-200 text-emerald-700'
                  }`}
                  title={track.matchedLyricLine}
                >
                  &ldquo; ...{track.matchedLyricLine}... &rdquo;
                </span>
                {typeof track.lyricTimestampSeconds === 'number' && track.lyricTimestampSeconds >= 0 && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      playTrack(track, null, { fromSearch: prefix === 'search-res' || currentTab === 'search' });
                      engine.seek(track.lyricTimestampSeconds);
                    }}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#1DB954] text-black hover:brightness-110 active:scale-95 transition-all shrink-0"
                    title={`Play from ${engine.formatTime(track.lyricTimestampSeconds)}`}
                  >
                    <Play className="w-2.5 h-2.5 fill-current" />
                    <span>Play from {engine.formatTime(track.lyricTimestampSeconds)}</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Middle: Album Name */}
        <div className={`hidden md:block w-1/4 text-xs truncate pr-4 ${
          isDark ? 'text-[#B3B3B3]' : 'text-zinc-500'
        }`}>
          {track.album || 'Masakali'}
        </div>

        {/* Actions: Heart (20px) & 3-Dot (20px) spaced 12px apart */}
        <div className="flex items-center gap-3 shrink-0">

          {/* Like Heart */}
          <button
            onClick={(e) => {
              e.stopPropagation();
              toggleLike(track.id);
            }}
            className="p-1.5 rounded-full flex items-center justify-center tap-scale"
            title="Like"
          >
            <Heart
              key={isTrackLiked ? `liked-${track.id}` : `unliked-${track.id}`}
              className={`w-5 h-5 ${
                isTrackLiked
                  ? 'fill-[#1DB954] text-[#1DB954] animate-heart-pop'
                  : isDark ? 'text-[#B3B3B3] hover:text-white' : 'text-zinc-500 hover:text-black'
              }`}
            />
          </button>

          {/* 3-Dot Options Menu */}
          <button
            onClick={(e) => {
              e.stopPropagation();
              setActionTrack(track);
            }}
            className={`p-1.5 rounded-full flex items-center justify-center transition-colors ${
              isDark ? 'text-[#B3B3B3] hover:text-white' : 'text-zinc-500 hover:text-black'
            }`}
            title="More Options"
          >
            <MoreVertical className="w-5 h-5" />
          </button>

          <span className={`text-xs font-mono w-10 text-right hidden sm:inline ${
            isDark ? 'text-[#B3B3B3]' : 'text-zinc-500'
          }`}>
            {track.durationFormatted}
          </span>
        </div>
      </div>
    );
  };

  return (
    <div className="relative min-h-screen bg-transparent text-[var(--text-primary)] flex flex-col overflow-x-hidden transition-colors duration-700">

      {/* Global Toast Notification Banner (visible above FullScreenPlayer & all modals/drawers) */}
      {toastMessage && (
        <div className={`fixed top-5 left-1/2 -translate-x-1/2 z-[120] pointer-events-none max-w-[90vw] text-xs font-semibold px-4 py-2.5 rounded-full border shadow-2xl flex items-center gap-2 animate-in fade-in slide-in-from-top-4 ${
          isDark ? 'bg-zinc-900/95 text-white border-zinc-700 backdrop-blur-md' : 'bg-white/95 text-black border-zinc-300 backdrop-blur-md'
        }`}>
          <span className={`w-2 h-2 rounded-full shrink-0 ${isDark ? 'bg-emerald-400' : 'bg-emerald-600'} animate-pulse`} />
          <span className="truncate">{toastMessage}</span>
        </div>
      )}

      {/* Global Active Sleep Timer Alert Pill (visible on every tab, FullScreenPlayer, and drawer) */}
      {engine.sleepTimerSetting && (
        <div className={`fixed top-4 right-4 z-[115] flex items-center gap-2 pl-3 pr-1.5 py-1.5 rounded-full border shadow-xl text-xs font-semibold backdrop-blur-md ${
          isDark ? 'bg-zinc-900/90 text-white border-white/15' : 'bg-white/90 text-zinc-950 border-zinc-300'
        }`}>
          <Moon className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          <span className="tabular-nums whitespace-nowrap">
            {engine.sleepTimerSetting === 'end_of_track'
              ? 'Sleep: End of song'
              : `Sleep: ${formatTime(Math.max(0, engine.sleepTimerRemaining || 0))}`}
          </span>
          <button
            type="button"
            onClick={() => engine.clearSleepTimer?.()}
            className={`w-6 h-6 rounded-full flex items-center justify-center transition-colors ${
              isDark ? 'hover:bg-white/15 text-zinc-300 hover:text-white' : 'hover:bg-zinc-200 text-zinc-600 hover:text-black'
            }`}
            aria-label="Cancel sleep timer"
            title="Cancel sleep timer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Main App Layout: Left Sidebar + Central Feed */}
      <div className="flex-1 flex overflow-hidden">

        {/* Desktop Left Sidebar */}
        <Sidebar
          currentTab={currentTab}
          setCurrentTab={(tab) => {
            setCurrentTab(tab);
            if (tab === 'library') setActivePlaylistId(null);
          }}
          onOpenStudio={() => setIsStudioOpen(true)}
          onOpenQueue={() => setIsQueueOpen(true)}
          onOpenStats={() => setIsStatsOpen(true)}
          onOpenSettings={() => setIsSettingsOpen(true)}
          likedCount={likedTrackIds.length}
          offlineCount={cachedTrackIds.length}
          localCount={localTracks.length}
          queueCount={queue.length}
          onSelectPlaylist={handlePlaylistClick}
          onLocalFilesSelect={handleLocalFilesSelect}
          onShareApp={handleShareApp}
          onOpenSupport={() => setIsSupportModalOpen(true)}
          onOpenDownload={() => setIsDownloadModalOpen(true)}
          isInstalled={isInstalled}
        />

        {/* Central Scrollable Feed */}
        <main className="flex-1 overflow-y-auto pb-40 md:pb-28 px-5 sm:px-7 lg:px-9 pt-2 sm:pt-4 space-y-6">

          {/* Minimal Sticky Top Header: Logo + Search + Settings */}
          <div className="sticky top-0 z-30 -mx-5 sm:-mx-7 lg:-mx-9 px-5 sm:px-7 lg:px-9 py-2 backdrop-blur-2xl border-b transition-colors duration-700 bg-[var(--bg-surface)]/85 border-[var(--border-subtle)]">
            <div className="flex items-center justify-between gap-3">
              <div className="flex-1">
                <MasakaliHeader
                  onOpenSearch={() => {
                    setCurrentTab('search');
                    setTimeout(() => globalSearchInputRef.current?.focus(), 120);
                  }}
                  onOpenSettings={() => setIsSettingsOpen(true)}
                />
              </div>

              {/* Render Cold-Start Wake-Up Status Pill */}
              {isWakingServer && (
                <div
                  className={`flex items-center gap-2 px-3 py-1.5 rounded-full border text-[11px] font-medium shrink-0 animate-pulse ${
                    isDark
                      ? 'bg-zinc-900/90 border-zinc-700 text-zinc-300'
                      : 'bg-zinc-100 border-zinc-300 text-zinc-700'
                  }`}
                  role="status"
                  aria-live="polite"
                >
                  <RefreshCw className="w-3 h-3 animate-spin" />
                  <span className="hidden sm:inline">Waking up music server...</span>
                </div>
              )}
            </div>
          </div>

          {/* ========================================================= */}
          {/* 1. DEDICATED HOME VIEW (Dynamic Personalized Layout)       */}
          {/* ========================================================= */}
          {currentTab === 'home' && (() => {
            const spotlightSource = personalizedFeed.spotlight.length > 0
              ? personalizedFeed.spotlight
              : (personalizedFeed.vibeRow.length > 0 ? personalizedFeed.vibeRow : uniqueTrendingTracks);
            const spotlightPicks = spotlightSource.slice(0, 4);
            const safeSpotlightIdx = spotlightPicks.length > 0 ? spotlightIndex % spotlightPicks.length : 0;
            const spotTrack = spotlightPicks[safeSpotlightIdx] || null;
            const feedTracks = activeMood === 'trending'
              ? (personalizedFeed.vibeRow.length > 0 ? personalizedFeed.vibeRow : uniqueTrendingTracks)
              : deduplicateTracks(moodTracks);
            const isFeedLoading = activeMood === 'trending'
              ? ((personalizedFeed.loading || isLoadingTrending) && feedTracks.length === 0)
              : isLoadingMood;
            const isSpotlightLoading = (personalizedFeed.loading || isLoadingTrending) && !spotTrack;

            return (
              <div key="home" className="space-y-6 animate-tab-settle">

                {/* 0. Original Time-Adaptive Masakali Hero Greeting */}
                <HeroGreeting />

                {/* 1. Dynamic Personalized "Vibe Spotlight" Hero Card (Compact & Horizontal on Desktop) */}
                {isSpotlightLoading ? (
                  <div className={`w-full h-44 sm:h-52 md:h-60 max-h-[240px] rounded-3xl animate-pulse ${
                    isDark ? 'bg-zinc-900' : 'bg-zinc-200'
                  }`} />
                ) : spotTrack && (
                  <section
                    onTouchStart={(e) => {
                      spotlightTouchStartX.current = e.touches?.[0]?.clientX ?? null;
                    }}
                    onTouchEnd={(e) => {
                      if (spotlightTouchStartX.current === null || spotlightPicks.length <= 1) return;
                      const endX = e.changedTouches?.[0]?.clientX ?? spotlightTouchStartX.current;
                      const diff = spotlightTouchStartX.current - endX;
                      if (Math.abs(diff) > 36) {
                        setSpotlightIndex((prev) =>
                          diff > 0
                            ? (prev + 1) % spotlightPicks.length
                            : (prev - 1 + spotlightPicks.length) % spotlightPicks.length
                        );
                      }
                      spotlightTouchStartX.current = null;
                    }}
                    className="relative w-full min-h-[168px] sm:h-48 md:h-56 rounded-3xl overflow-hidden shadow-2xl border border-white/15 select-none group bg-white/[0.04] backdrop-blur-2xl"
                  >
                    <img
                      key={`spot-bg-${spotTrack.id}`}
                      src={getHighResThumbnail(spotTrack.cover, spotTrack.id)}
                      alt=""
                      aria-hidden="true"
                      referrerPolicy="no-referrer"
                      onError={(e) => handleCoverImageError(e, spotTrack?.id)}
                      className="absolute inset-0 w-full h-full object-cover object-center blur-2xl scale-125 opacity-55 transition-transform duration-700 group-hover:scale-110"
                    />
                    <div className="absolute inset-0 bg-gradient-to-br from-black/55 via-black/35 to-white/[0.06] backdrop-blur-md" />

                    {/* Glassmorphic Content Layout: Visible Album Artwork on Mobile + Desktop */}
                    <div className="relative z-10 h-full p-4 sm:p-5 md:px-6 flex flex-col justify-between gap-3">
                      {/* Top Row: Live Soundwave Visualizer + Mood Label + Swipe Dots */}
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 px-2.5 py-1 rounded-full bg-white/10 backdrop-blur-xl border border-white/15">
                          <div className="flex items-end gap-[2.5px] h-3">
                            <span className="w-[2.5px] h-2.5 bg-[#1DB954] rounded-full animate-eq-1" />
                            <span className="w-[2.5px] h-3 bg-[#1DB954] rounded-full animate-eq-2" />
                            <span className="w-[2.5px] h-2 bg-[#1DB954] rounded-full animate-eq-3" />
                          </div>
                          <span className="text-[10px] font-bold tracking-wider uppercase text-white/95">
                            {personalizedFeed.topMood || 'For You'}
                          </span>
                        </div>

                        {spotlightPicks.length > 1 && (
                          <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/10 backdrop-blur-xl border border-white/10">
                            {spotlightPicks.map((_, i) => (
                              <button
                                key={`spot-dot-${i}`}
                                onClick={() => setSpotlightIndex(i)}
                                aria-label={`Spotlight ${i + 1}`}
                                className={`h-1.5 rounded-full transition-all ${
                                  i === safeSpotlightIdx ? 'w-4 bg-white' : 'w-1.5 bg-white/45 hover:bg-white/75'
                                }`}
                              />
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Bottom Row: Album Cover + Title, Artist & Play Now Glass CTA */}
                      <div className="flex items-center gap-3.5 sm:gap-4">
                        <div className="w-20 h-20 sm:w-24 sm:h-24 md:w-32 md:h-32 rounded-2xl overflow-hidden shadow-2xl border border-white/20 shrink-0 bg-black/40">
                          <img
                            key={`spot-art-${spotTrack.id}`}
                            src={getHighResThumbnail(spotTrack.cover, spotTrack.id)}
                            alt={spotTrack.title}
                            referrerPolicy="no-referrer"
                            onError={(e) => handleCoverImageError(e, spotTrack?.id)}
                            className="w-full h-full object-cover object-center transition-transform duration-500 group-hover:scale-105"
                          />
                        </div>

                        <div className="min-w-0 flex-1 flex flex-col sm:flex-row sm:items-end justify-between gap-2.5">
                          <div className="min-w-0 flex-1">
                            <h2 className="text-base sm:text-xl md:text-2xl font-black text-white tracking-tight truncate drop-shadow">
                              {spotTrack.title}
                            </h2>
                            <p className="text-xs sm:text-sm text-white/80 font-medium truncate mt-0.5">
                              {spotTrack.artist}
                            </p>
                          </div>

                          <button
                            onClick={() => {
                              playTrack(spotTrack);
                            }}
                            className="self-start sm:self-auto shrink-0 px-4 py-2 rounded-full bg-white/90 hover:bg-white text-black font-bold text-xs flex items-center gap-1.5 shadow-xl hover:scale-105 active:scale-95 transition-all"
                          >
                            <Play className="w-3.5 h-3.5 fill-black" />
                            <span>Play Now</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  </section>
                )}

                {/* 1b. One-Tap "Continue Listening" Pill */}
                {resumeSession?.track?.id && !(engine.isPlaying && currentTrack?.id === resumeSession.track.id) && (
                  <div
                    onPointerEnter={() => predictiveWarmTrack(resumeSession.track.id)}
                    onTouchStart={() => predictiveWarmTrack(resumeSession.track.id)}
                    onClick={() => {
                                  const targetTrack = resumeSession.track;
                      const targetSec = Number(resumeSession.currentTime || 0);
                      playTrack(targetTrack);
                      if (targetSec > 1) {
                        setTimeout(() => engine.seek(targetSec), 450);
                      }
                      setResumeSession(null);
                    }}
                    className={`flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-2xl border backdrop-blur-md cursor-pointer transition-all active:scale-[0.99] ${
                      isDark
                        ? 'bg-zinc-900/75 border-white/10 hover:bg-zinc-900 text-white'
                        : 'bg-white/85 border-zinc-200 hover:bg-zinc-50 text-zinc-950 shadow-sm'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <img
                        src={getHighResThumbnail(resumeSession.track.cover, resumeSession.track.id)}
                        alt={resumeSession.track.title}
                        referrerPolicy="no-referrer"
                        onError={(e) => handleCoverImageError(e, resumeSession.track?.id)}
                        className="w-10 h-10 rounded-xl object-cover shrink-0 border border-white/10"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className={`text-[10px] font-bold uppercase tracking-wider ${
                            isDark ? 'text-zinc-400' : 'text-zinc-500'
                          }`}>
                            Continue Listening
                          </span>
                          {Number(resumeSession.currentTime) > 0 && (
                            <span className={`text-[10px] font-mono px-1.5 py-0.5 rounded-md ${
                              isDark ? 'bg-white/10 text-zinc-300' : 'bg-zinc-100 text-zinc-700'
                            }`}>
                              {engine.formatTime(resumeSession.currentTime)}
                            </span>
                          )}
                        </div>
                        <p className="text-xs sm:text-sm font-bold truncate mt-0.5">
                          {resumeSession.track.title}
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      aria-label="Resume track"
                      className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 transition-transform hover:scale-105 active:scale-95 ${
                        isDark ? 'bg-white text-black' : 'bg-black text-white'
                      }`}
                    >
                      <Play className="w-4 h-4 fill-current ml-0.5" />
                    </button>
                  </div>
                )}

                {/* 2. SimpMusic-Style Moods & Genres Pills */}
                <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-none">
                  {MOOD_CHIPS.map((chip) => {
                    const isSelected = activeMood === chip.id;
                    const ChipIcon = chip.icon;
                    return (
                      <button
                        key={chip.id}
                        onClick={() => handleMoodChipClick(chip)}
                        className={`shrink-0 px-3.5 py-2 rounded-xl text-xs font-bold tap-scale transition-all border inline-flex items-center gap-1.5 ${
                          isSelected
                            ? isDark
                              ? 'bg-white text-black border-white shadow-sm'
                              : 'bg-black text-white border-black shadow-sm'
                            : isDark
                              ? 'bg-[var(--bg-card)] text-zinc-200 border-[var(--border-subtle)] hover:bg-[var(--bg-elevated)] hover:text-white'
                              : 'bg-zinc-100 text-zinc-700 border-zinc-200 hover:bg-zinc-200 hover:text-black'
                        }`}
                      >
                        {ChipIcon && <ChipIcon className="w-3.5 h-3.5 shrink-0" />}
                        <span>{chip.label}</span>
                      </button>
                    );
                  })}
                </div>

                {/* 2b. SimpMusic-Style Quick Picks (Compact 2-Column Track Grid) */}
                {feedTracks.length > 0 && (
                  <section className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className={`text-base sm:text-lg font-extrabold tracking-tight ${isDark ? 'text-white' : 'text-zinc-950'}`}>
                        Quick Picks
                      </h3>
                      <span className={`text-[11px] font-semibold ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>
                        {greeting}
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {feedTracks.slice(0, 6).map((qpTrack) => {
                        const isQpCurrent = currentTrack?.id === qpTrack.id;
                        return (
                          <div
                            key={`qp-${qpTrack.id}`}
                            onClick={() => playTrack(qpTrack, feedTracks)}
                            onPointerEnter={() => predictiveWarmTrack(qpTrack.id)}
                            onTouchStart={() => predictiveWarmTrack(qpTrack.id)}
                            className={`flex items-center gap-3 p-2 rounded-2xl border cursor-pointer transition-all active:scale-[0.99] ${
                              isQpCurrent
                                ? isDark
                                  ? 'bg-[#1DB954]/15 border-[#1DB954]/40'
                                  : 'bg-emerald-50 border-emerald-300'
                                : isDark
                                  ? 'bg-[#14141A] hover:bg-[#1C1C24] border-white/5'
                                  : 'bg-zinc-50 hover:bg-zinc-100 border-zinc-200'
                            }`}
                          >
                            <img
                              src={getHighResThumbnail(qpTrack.cover, qpTrack.id)}
                              alt={qpTrack.title}
                              referrerPolicy="no-referrer"
                              onError={(e) => handleCoverImageError(e, qpTrack?.id)}
                              className="w-12 h-12 rounded-xl object-cover shrink-0 bg-zinc-900"
                            />
                            <div className="min-w-0 flex-1">
                              <p className={`text-sm font-bold truncate ${isQpCurrent ? 'text-[#1DB954]' : isDark ? 'text-white' : 'text-zinc-950'}`}>
                                {qpTrack.title}
                              </p>
                              <p className={`text-xs truncate ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>
                                {qpTrack.artist}
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setActionTrack(qpTrack);
                              }}
                              className={`p-1.5 rounded-full shrink-0 ${isDark ? 'text-zinc-400 hover:text-white' : 'text-zinc-500 hover:text-black'}`}
                              aria-label="More options"
                            >
                              <MoreVertical className="w-4 h-4" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                )}

                {/* 3. Clean Artist Circles (Spotify-Style Horizontal Scroll) */}
                {uniqueTrendingTracks.length > 0 && (
                  <section className="space-y-3">
                    <h3 className={`text-base sm:text-lg font-bold tracking-tight ${isDark ? 'text-white' : 'text-zinc-950'}`}>
                      Artists
                    </h3>
                    <div className="flex items-center gap-4 overflow-x-auto pb-1 scrollbar-none snap-x">
                      {Array.from(
                        new Map(
                          uniqueTrendingTracks
                            .filter((t) => t.artist)
                            .map((t) => [t.artist.split(',')[0].trim(), t])
                        ).entries()
                      )
                        .slice(0, 8)
                        .map(([artistName, track]) => {
                          const isArtistPlaying =
                            isPlaying &&
                            currentTrack?.artist &&
                            currentTrack.artist.toLowerCase().includes(artistName.toLowerCase());
                          return (
                            <button
                              key={`home-artist-${artistName}`}
                              onClick={() => {
                                setSearchQuery(artistName);
                                setCurrentTab('search');
                              }}
                              className="group shrink-0 flex flex-col items-center gap-2 w-18 sm:w-20 snap-start text-center focus:outline-none"
                            >
                              <div
                                className={`relative w-16 h-16 sm:w-20 sm:h-20 rounded-full overflow-hidden transition-all duration-300 shadow-md ${
                                  isArtistPlaying
                                    ? isDark
                                      ? 'ring-2 ring-white ring-offset-2 ring-offset-[#0A0A0A]'
                                      : 'ring-2 ring-black ring-offset-2 ring-offset-white'
                                    : isDark
                                      ? 'ring-1 ring-white/10 group-hover:ring-white/30'
                                      : 'ring-1 ring-black/10 group-hover:ring-black/30'
                                }`}
                              >
                                <img
                                  src={getHighResThumbnail(track.cover, track.id)}
                                  alt={artistName}
                                  referrerPolicy="no-referrer"
                            onError={handleCoverImageError}
                                  className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                                  loading="lazy"
                                />
                              </div>
                              <span className={`text-[11px] font-semibold truncate w-16 sm:w-20 ${
                                isDark ? 'text-zinc-300 group-hover:text-white' : 'text-zinc-700 group-hover:text-black'
                              }`}>
                                {artistName}
                              </span>
                            </button>
                          );
                        })}
                    </div>
                  </section>
                )}

                {/* 3a. Real-Time Behavioral "Made For You" / "Your Vibe Feed" (3 Adaptive Rows) */}
                {activeMood === 'trending' && (recFeed.vibingRow.length > 0 || recFeed.moreLikeRow.length > 0 || recFeed.freshPicksRow.length > 0) && (
                  <div className="space-y-6">
                    {/* Row 1: Based on What You're Vibing To */}
                    {recFeed.vibingRow.length > 0 && (
                      <section className="space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <h3 className={`text-base sm:text-lg font-bold tracking-tight ${isDark ? 'text-white' : 'text-zinc-950'}`}>
                              {recFeed.hasProfile ? "Based on What You're Vibing To" : 'Made For You • Trending Hits'}
                            </h3>
                            <p className={`text-[11px] font-medium ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>
                              {recFeed.topArtist
                                ? `Tuned to ${recFeed.topArtist} & your ${recFeed.topMood || 'vibe'}`
                                : 'Adapts live as you play, like, or skip'}
                            </p>
                          </div>
                          <button
                            onClick={recFeed.refreshFeed}
                            className={`p-1.5 rounded-full transition-colors ${isDark ? 'text-zinc-400 hover:text-white hover:bg-white/10' : 'text-zinc-500 hover:text-black hover:bg-black/5'}`}
                            title="Refresh Your Vibe Feed"
                          >
                            <RefreshCw className={`w-3.5 h-3.5 ${recFeed.isLoading ? 'animate-spin' : ''}`} />
                          </button>
                        </div>
                        <div className="flex items-center gap-3 overflow-x-auto pb-1 scrollbar-none snap-x">
                          {recFeed.vibingRow.map((track, idx) => {
                            const isActive = currentTrack?.id === track.id;
                            return (
                              <div
                                key={`vibe-row-${track.id}-${idx}`}
                                onPointerEnter={() => predictiveWarmTrack(track.id)}
                                onTouchStart={() => predictiveWarmTrack(track.id)}
                                onClick={() => {
                                                          playTrack(track);
                                }}
                                className={`group shrink-0 w-36 sm:w-40 snap-start p-2.5 rounded-2xl border cursor-pointer transition-all space-y-2 ${
                                  isDark
                                    ? 'bg-[#121212] hover:bg-[#1E1E1E] border-white/5'
                                    : 'bg-white hover:bg-zinc-50 border-zinc-200 shadow-sm'
                                }`}
                              >
                                <div className="aspect-square w-full rounded-xl overflow-hidden relative">
                                  <img
                                    src={getHighResThumbnail(track.cover, track.id)}
                                    alt={track.title}
                                    referrerPolicy="no-referrer"
                            onError={handleCoverImageError}
                                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                                    loading="lazy"
                                  />
                                </div>
                                <div>
                                  <h4 className={`text-xs font-bold truncate ${isActive ? 'text-[#1DB954]' : isDark ? 'text-white' : 'text-zinc-950'}`}>
                                    {track.title}
                                  </h4>
                                  <p className={`text-[11px] truncate mt-0.5 ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>
                                    {track.artist}
                                  </p>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </section>
                    )}

                    {/* Row 2: More Like [Last Completed/Liked Song] */}
                    {recFeed.anchorTrack && recFeed.moreLikeRow.length > 0 && (
                      <section className="space-y-3">
                        <div>
                          <h3 className={`text-base sm:text-lg font-bold tracking-tight truncate ${isDark ? 'text-white' : 'text-zinc-950'}`}>
                            More Like {recFeed.anchorTrack.title}
                          </h3>
                          <p className={`text-[11px] font-medium truncate ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>
                            Because you listened to {recFeed.anchorTrack.title}
                          </p>
                        </div>
                        <div className="flex items-center gap-3 overflow-x-auto pb-1 scrollbar-none snap-x">
                          {recFeed.moreLikeRow.map((track, idx) => {
                            const isActive = currentTrack?.id === track.id;
                            return (
                              <div
                                key={`more-like-${track.id}-${idx}`}
                                onPointerEnter={() => predictiveWarmTrack(track.id)}
                                onTouchStart={() => predictiveWarmTrack(track.id)}
                                onClick={() => {
                                                          playTrack(track);
                                }}
                                className={`group shrink-0 w-36 sm:w-40 snap-start p-2.5 rounded-2xl border cursor-pointer transition-all space-y-2 ${
                                  isDark
                                    ? 'bg-[#121212] hover:bg-[#1E1E1E] border-white/5'
                                    : 'bg-white hover:bg-zinc-50 border-zinc-200 shadow-sm'
                                }`}
                              >
                                <div className="aspect-square w-full rounded-xl overflow-hidden relative">
                                  <img
                                    src={getHighResThumbnail(track.cover, track.id)}
                                    alt={track.title}
                                    referrerPolicy="no-referrer"
                            onError={handleCoverImageError}
                                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                                    loading="lazy"
                                  />
                                </div>
                                <div>
                                  <h4 className={`text-xs font-bold truncate ${isActive ? 'text-[#1DB954]' : isDark ? 'text-white' : 'text-zinc-950'}`}>
                                    {track.title}
                                  </h4>
                                  <p className={`text-[11px] truncate mt-0.5 ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>
                                    {track.artist}
                                  </p>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </section>
                    )}

                    {/* Row 3: Fresh Picks For You (80% Taste + 20% Discovery) */}
                    {recFeed.freshPicksRow.length > 0 && (
                      <section className="space-y-3">
                        <div>
                          <h3 className={`text-base sm:text-lg font-bold tracking-tight ${isDark ? 'text-white' : 'text-zinc-950'}`}>
                            Fresh Picks For You
                          </h3>
                          <p className={`text-[11px] font-medium ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>
                            Your top taste blended with fresh discovery
                          </p>
                        </div>
                        <div className="flex items-center gap-3 overflow-x-auto pb-1 scrollbar-none snap-x">
                          {recFeed.freshPicksRow.map((track, idx) => {
                            const isActive = currentTrack?.id === track.id;
                            return (
                              <div
                                key={`fresh-pick-${track.id}-${idx}`}
                                onPointerEnter={() => predictiveWarmTrack(track.id)}
                                onTouchStart={() => predictiveWarmTrack(track.id)}
                                onClick={() => {
                                                          playTrack(track);
                                }}
                                className={`group shrink-0 w-36 sm:w-40 snap-start p-2.5 rounded-2xl border cursor-pointer transition-all space-y-2 ${
                                  isDark
                                    ? 'bg-[#121212] hover:bg-[#1E1E1E] border-white/5'
                                    : 'bg-white hover:bg-zinc-50 border-zinc-200 shadow-sm'
                                }`}
                              >
                                <div className="aspect-square w-full rounded-xl overflow-hidden relative">
                                  <img
                                    src={getHighResThumbnail(track.cover, track.id)}
                                    alt={track.title}
                                    referrerPolicy="no-referrer"
                            onError={handleCoverImageError}
                                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                                    loading="lazy"
                                  />
                                </div>
                                <div>
                                  <h4 className={`text-xs font-bold truncate ${isActive ? 'text-[#1DB954]' : isDark ? 'text-white' : 'text-zinc-950'}`}>
                                    {track.title}
                                  </h4>
                                  <p className={`text-[11px] truncate mt-0.5 ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>
                                    {track.feedReason || track.artist}
                                  </p>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </section>
                    )}
                  </div>
                )}

                {/* 3a-extra. Dynamic Commute Mood Mix (Morning Commute Boost / Evening Drive & Unwind) */}
                {activeMood === 'trending' && (() => {
                  const hr = new Date().getHours();
                  const isMorning = hr >= 5 && hr < 12;
                  const isEvening = hr >= 17 && hr <= 23;
                  const CommuteIcon = isMorning ? Sunrise : isEvening ? Sunset : Headphones;
                  const commuteTitle = isMorning
                    ? 'Morning Commute Boost'
                    : isEvening
                    ? 'Evening Drive & Unwind'
                    : 'Travel & Focus Mix';
                  const commutePool = deduplicateTracks([
                    ...personalizedFeed.vibeRow,
                    ...listeningHistory.slice(0, 8),
                    ...uniqueTrendingTracks
                  ]).slice(0, 10);
                  if (commutePool.length === 0) return null;
                  return (
                    <section className="space-y-3">
                      <div className="flex items-center justify-between">
                        <h3 className={`text-base sm:text-lg font-bold tracking-tight flex items-center gap-2 ${isDark ? 'text-white' : 'text-zinc-950'}`}>
                          <CommuteIcon className="w-4 h-4 text-[var(--accent-primary)] shrink-0" />
                          <span>{commuteTitle}</span>
                        </h3>
                      </div>
                      <div className="flex items-center gap-3 overflow-x-auto pb-1 scrollbar-none snap-x">
                        {commutePool.map((track, idx) => (
                          <div
                            key={`commute-${track.id}-${idx}`}
                            onPointerEnter={() => predictiveWarmTrack(track.id)}
                            onTouchStart={() => predictiveWarmTrack(track.id)}
                            onClick={() => {
                                                  playTrack(track, commutePool);
                            }}
                            className={`group shrink-0 w-36 sm:w-40 snap-start p-2.5 rounded-2xl border cursor-pointer transition-all space-y-2 ${
                              isDark
                                ? 'bg-[#14141A] hover:bg-[#1C1C24] border-white/5'
                                : 'bg-white hover:bg-zinc-50 border-zinc-200 shadow-sm'
                            }`}
                          >
                            <div className="aspect-square w-full rounded-xl overflow-hidden relative">
                              <img
                                src={getHighResThumbnail(track.cover, track.id)}
                                alt={track.title}
                                referrerPolicy="no-referrer"
                                onError={(e) => handleCoverImageError(e, track?.id)}
                                className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                                loading="lazy"
                              />
                            </div>
                            <div>
                              <h4 className={`text-xs font-bold truncate ${currentTrack?.id === track.id ? 'text-[#1DB954]' : isDark ? 'text-white' : 'text-zinc-950'}`}>
                                {track.title}
                              </h4>
                              <p className={`text-[11px] truncate mt-0.5 ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>
                                {track.artist}
                              </p>
                            </div>
                          </div>
                        ))}
                      </div>
                    </section>
                  );
                })()}

                {/* 3b. Personalized Row: Because You Listen to [Top Artist] */}
                {activeMood === 'trending' && personalizedFeed.artistRow.length > 0 && (
                  <section className="space-y-3">
                    <h3 className={`text-base sm:text-lg font-bold tracking-tight ${isDark ? 'text-white' : 'text-zinc-950'}`}>
                      Because You Listen to {personalizedFeed.meta?.topArtist || 'Your Favorites'}
                    </h3>
                    <div className="flex items-center gap-3 overflow-x-auto pb-1 scrollbar-none snap-x">
                      {personalizedFeed.artistRow.slice(0, 8).map((track, idx) => (
                        <div
                          key={`pers-artist-${track.id}-${idx}`}
                          onPointerEnter={() => predictiveWarmTrack(track.id)}
                          onTouchStart={() => predictiveWarmTrack(track.id)}
                          onClick={() => {
                                              playTrack(track);
                          }}
                          className={`group shrink-0 w-36 sm:w-40 snap-start p-2.5 rounded-2xl border cursor-pointer transition-all space-y-2 ${
                            isDark
                              ? 'bg-[#121212] hover:bg-zinc-900 border-white/5'
                              : 'bg-white hover:bg-zinc-50 border-zinc-200 shadow-sm'
                          }`}
                        >
                          <div className="aspect-square w-full rounded-xl overflow-hidden relative">
                            <img
                              src={getHighResThumbnail(track.cover, track.id)}
                              alt={track.title}
                              referrerPolicy="no-referrer"
                            onError={handleCoverImageError}
                              className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                              loading="lazy"
                            />
                          </div>
                          <div>
                            <h4 className={`text-xs font-bold truncate ${isDark ? 'text-white' : 'text-zinc-950'}`}>{track.title}</h4>
                            <p className={`text-[11px] truncate mt-0.5 ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>{track.artist}</p>
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                {/* 3c. Personalized Row: [Selected Language] Mix For You */}
                {activeMood === 'trending' && personalizedFeed.languageRow.length > 0 && (
                  <section className="space-y-3">
                    <h3 className={`text-base sm:text-lg font-bold tracking-tight ${isDark ? 'text-white' : 'text-zinc-950'}`}>
                      {personalizedFeed.meta?.selectedLanguage || 'Custom'} Mix For You
                    </h3>
                    <div className="flex items-center gap-3 overflow-x-auto pb-1 scrollbar-none snap-x">
                      {personalizedFeed.languageRow.slice(0, 8).map((track, idx) => (
                        <div
                          key={`pers-lang-${track.id}-${idx}`}
                          onPointerEnter={() => predictiveWarmTrack(track.id)}
                          onTouchStart={() => predictiveWarmTrack(track.id)}
                          onClick={() => {
                                              playTrack(track);
                          }}
                          className={`group shrink-0 w-36 sm:w-40 snap-start p-2.5 rounded-2xl border cursor-pointer transition-all space-y-2 ${
                            isDark
                              ? 'bg-[#121212] hover:bg-zinc-900 border-white/5'
                              : 'bg-white hover:bg-zinc-50 border-zinc-200 shadow-sm'
                          }`}
                        >
                          <div className="aspect-square w-full rounded-xl overflow-hidden relative">
                            <img
                              src={getHighResThumbnail(track.cover, track.id)}
                              alt={track.title}
                              referrerPolicy="no-referrer"
                            onError={handleCoverImageError}
                              className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                              loading="lazy"
                            />
                          </div>
                          <div>
                            <h4 className={`text-xs font-bold truncate ${isDark ? 'text-white' : 'text-zinc-950'}`}>{track.title}</h4>
                            <p className={`text-[11px] truncate mt-0.5 ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>{track.artist}</p>
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                {/* 4. Clean "Fresh Picks Based on Your Vibe" Editorial List */}
                <section className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className={`text-base sm:text-lg font-bold tracking-tight ${isDark ? 'text-white' : 'text-zinc-950'}`}>
                      {activeMood === 'trending'
                        ? 'Fresh Picks Based on Your Vibe'
                        : `${MOOD_CHIPS.find((c) => c.id === activeMood)?.label || 'Vibe'} • Up Next`}
                    </h3>
                  </div>

                  {isFeedLoading ? (
                    <div className={`rounded-2xl border overflow-hidden divide-y ${
                      isDark ? 'bg-zinc-950/60 border-white/5 divide-white/5' : 'bg-white border-zinc-200 divide-zinc-100 shadow-sm'
                    }`}>
                      {[0, 1, 2, 3, 4].map((i) => (
                        <div key={`skeleton-pick-${i}`} className="flex items-center gap-3.5 px-3.5 py-3 animate-pulse">
                          <div className={`w-12 h-12 rounded-xl shrink-0 ${isDark ? 'bg-zinc-800' : 'bg-zinc-200'}`} />
                          <div className="flex-1 space-y-2">
                            <div className={`h-3.5 w-2/3 rounded ${isDark ? 'bg-zinc-800' : 'bg-zinc-200'}`} />
                            <div className={`h-3 w-1/3 rounded ${isDark ? 'bg-zinc-800/70' : 'bg-zinc-200/70'}`} />
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : feedTracks.length === 0 ? (
                    <div className={`rounded-2xl border p-6 text-center space-y-3 ${
                      isDark ? 'bg-zinc-950/60 border-white/5 text-zinc-400' : 'bg-white border-zinc-200 text-zinc-500'
                    }`}>
                      <p className="text-sm">No tracks loaded yet.</p>
                      <button
                        onClick={async () => {
                          if (activeMood === 'trending') {
                            setIsLoadingTrending(true);
                            try {
                              const status = await wakeUpBackend((waking) => setIsWakingServer(waking));
                              setIsBackendOnline(status.online);
                              setIsWakingServer(false);
                              const data = await fetchTrendingMusic(true);
                              if (Array.isArray(data) && data.length > 0) {
                                setTrendingTracks(shuffleList(data));
                              }
                            } finally {
                              setIsLoadingTrending(false);
                            }
                          } else {
                            const chip = MOOD_CHIPS.find((c) => c.id === activeMood);
                            if (chip) handleMoodChipClick(chip);
                          }
                        }}
                        className={`px-4 py-2 rounded-full text-xs font-bold transition-transform active:scale-95 ${
                          isDark ? 'bg-white text-black' : 'bg-black text-white'
                        }`}
                      >
                        Retry
                      </button>
                    </div>
                  ) : (
                    <div className={`rounded-2xl border overflow-hidden divide-y ${
                      isDark ? 'bg-zinc-950/60 border-white/5 divide-white/5' : 'bg-white border-zinc-200 divide-zinc-100 shadow-sm'
                    }`}>
                      {feedTracks.slice(0, 15).map((t, idx) => {
                        const isCurrent = currentTrack?.id === t.id;
                        const rowKey = `fresh-pick-${t.id}-${idx}`;
                        const rowOffset = swipeRow.key === rowKey ? swipeRow.dx : 0;
                        return (
                          <div
                            key={rowKey}
                            {...getRowSwipeHandlers(rowKey, t)}
                            onPointerEnter={() => predictiveWarmTrack(t.id)}
                            onTouchStart={() => predictiveWarmTrack(t.id)}
                            onClick={() => {
                                                  playTrack(t);
                            }}
                            style={{
                              transform: rowOffset ? `translateX(${rowOffset * 0.6}px)` : undefined,
                              transition: rowOffset ? 'none' : 'transform 180ms ease-out'
                            }}
                            className={`relative flex items-center justify-between gap-3 px-3.5 py-3 cursor-pointer transition-colors ${
                              isCurrent
                                ? isDark ? 'bg-white/10' : 'bg-zinc-100'
                                : isDark ? 'hover:bg-white/5' : 'hover:bg-zinc-50'
                            }`}
                          >
                            {rowOffset > 20 && (
                              <span className="absolute left-2 top-1/2 -translate-y-1/2 px-2 py-0.5 rounded-full bg-emerald-500 text-black text-[10px] font-bold pointer-events-none z-10">
                                Play Next
                              </span>
                            )}
                            <div className="flex items-center gap-3.5 min-w-0 flex-1">
                              <img
                                src={getHighResThumbnail(t.cover, t.id)}
                                alt={t.title}
                                referrerPolicy="no-referrer"
                            onError={handleCoverImageError}
                                className="w-12 h-12 rounded-xl object-cover shrink-0 shadow-sm"
                                loading="lazy"
                              />
                              <div className="min-w-0 flex-1">
                                <h4 className={`text-sm font-bold truncate ${
                                  isDark ? 'text-white' : 'text-zinc-950'
                                }`}>
                                  {t.title}
                                </h4>
                                <p className={`text-xs truncate mt-0.5 ${
                                  isDark ? 'text-zinc-400' : 'text-zinc-500'
                                }`}>
                                  {t.artist}
                                </p>
                              </div>
                            </div>

                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                setActionTrack(t);
                              }}
                              className={`w-11 h-11 rounded-full flex items-center justify-center shrink-0 transition-colors ${
                                isDark ? 'text-zinc-400 hover:text-white hover:bg-white/10' : 'text-zinc-500 hover:text-black hover:bg-zinc-200/70'
                              }`}
                              title="Track Options"
                            >
                              <MoreVertical className="w-4 h-4" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>

              </div>
            );
          })()}

          {/* ========================================================= */}
          {/* 2. DEDICATED SEARCH VIEW                                 */}
          {/* ========================================================= */}
          {currentTab === 'search' && (
            <div key="search" className="space-y-6 animate-tab-settle">

              {/* Search Bar & Smart Suggestions */}
              <div className="space-y-2.5 max-w-2xl">
                <div className="relative">
                  <Search className={`w-5 h-5 absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none ${
                    isDark ? 'text-zinc-500' : 'text-zinc-400'
                  }`} />
                  <input
                    type="text"
                    autoFocus
                    placeholder={isBackendOnline ? "Search songs, artists, albums, or lyrics..." : "Search local tracks..."}
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className={`w-full text-sm pl-11 pr-11 py-3.5 rounded-2xl border focus:outline-none transition-all shadow-sm ${
                      isDark 
                        ? 'bg-zinc-900 border-zinc-800 text-white placeholder-zinc-500 focus:border-zinc-500' 
                        : 'bg-zinc-100 border-zinc-200 text-zinc-950 placeholder-zinc-400 focus:border-zinc-400'
                    }`}
                  />
                  {searchQuery && (
                    <button
                      onClick={() => {
                        setSearchQuery('');
                        setSearchSuggestions([]);
                        setCorrectedSearchQuery(null);
                      }}
                      className={`absolute right-1 top-1/2 -translate-y-1/2 w-11 h-11 flex items-center justify-center rounded-full transition-colors ${
                        isDark ? 'text-zinc-400 hover:text-white' : 'text-zinc-500 hover:text-black'
                      }`}
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>

                {/* 1-Line "Mood-to-Playlist" Smart Generator */}
                <form onSubmit={handleCreateMoodMix} className="flex items-center gap-2 pt-1">
                  <input
                    type="text"
                    value={moodPrompt}
                    onChange={(e) => setMoodPrompt(e.target.value)}
                    placeholder="Describe a mood (e.g. Late night rain drive Hindi)..."
                    className={`flex-1 text-xs px-4 py-2.5 rounded-2xl border focus:outline-none ${
                      isDark
                        ? 'bg-zinc-900/70 border-zinc-800 text-white placeholder-zinc-500 focus:border-zinc-600'
                        : 'bg-zinc-100 border-zinc-200 text-zinc-950 placeholder-zinc-400 focus:border-zinc-400'
                    }`}
                  />
                  <button
                    type="submit"
                    disabled={isGeneratingMoodMix || !moodPrompt.trim()}
                    className={`shrink-0 px-4 py-2.5 rounded-2xl text-xs font-bold flex items-center gap-1.5 transition-transform active:scale-95 disabled:opacity-40 ${
                      isDark ? 'bg-white text-black' : 'bg-black text-white'
                    }`}
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>{isGeneratingMoodMix ? 'Mixing...' : 'Create Mood Mix'}</span>
                  </button>
                </form>

                {/* Smart Search Suggestion Pills */}
                {searchSuggestions.length > 0 && (
                  <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none pt-0.5">
                    {searchSuggestions.slice(0, 5).map((sug, i) => (
                      <button
                        key={`sug-${sug}-${i}`}
                        onClick={() => {
                          setSearchQuery(sug);
                          setSearchSuggestions([]);
                        }}
                        className={`px-3 py-1.5 rounded-full text-xs font-medium border flex items-center gap-1.5 transition-all shrink-0 ${
                          isDark 
                            ? 'bg-zinc-900 border-zinc-800 text-zinc-300 hover:text-white hover:bg-zinc-800' 
                            : 'bg-zinc-100 border-zinc-200 text-zinc-700 hover:text-black hover:bg-zinc-200'
                        }`}
                      >
                        <span>{sug}</span>
                      </button>
                    ))}
                  </div>
                )}

                {/* Matched From Lyrics Pill / Auto-Corrected Query Banner */}
                {lyricMatchInfo ? (
                  <div className={`px-3.5 py-2.5 rounded-xl border text-xs flex items-center justify-between gap-2 animate-in fade-in ${
                    isDark ? 'bg-zinc-900 border-zinc-700 text-zinc-100' : 'bg-zinc-100 border-zinc-300 text-zinc-900'
                  }`}>
                    <span className="truncate inline-flex items-center gap-1.5">
                      <Quote className="w-3.5 h-3.5 text-[#1DB954] shrink-0" />
                      <span>
                        Matched from lyrics: <strong>{lyricMatchInfo.title}</strong>
                        {lyricMatchInfo.artist ? ` • ${lyricMatchInfo.artist}` : ''}
                      </span>
                    </span>
                    <button
                      onClick={() => setLyricMatchInfo(null)}
                      className={`text-[11px] shrink-0 ${isDark ? 'text-zinc-400 hover:text-white' : 'text-zinc-500 hover:text-black'}`}
                    >
                      Dismiss
                    </button>
                  </div>
                ) : correctedSearchQuery && (
                  <div className={`p-3 rounded-xl border text-xs flex items-center justify-between animate-in fade-in ${
                    isDark ? 'bg-zinc-900 border-zinc-700 text-zinc-200' : 'bg-zinc-100 border-zinc-300 text-zinc-800'
                  }`}>
                    <div className="flex items-center gap-2">
                      <span>
                        Showing songs for <strong className="underline">{correctedSearchQuery}</strong>
                        <span className={`ml-1.5 hidden sm:inline ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>(Auto-corrected)</span>
                      </span>
                    </div>
                    <button
                      onClick={() => setCorrectedSearchQuery(null)}
                      className={`text-[11px] ${isDark ? 'text-zinc-400 hover:text-white' : 'text-zinc-500 hover:text-black'}`}
                    >
                      Dismiss
                    </button>
                  </div>
                )}
              </div>

              {/* Search Skeleton Shimmer Loader */}
              {isSearching && (
                <div className={`rounded-2xl border overflow-hidden divide-y ${
                  isDark ? 'bg-zinc-950/60 border-white/5 divide-white/5' : 'bg-white border-zinc-200 divide-zinc-100 shadow-sm'
                }`}>
                  {[0, 1, 2, 3, 4].map((i) => (
                    <div key={`search-skel-${i}`} className="flex items-center gap-3.5 px-3.5 py-3 animate-pulse">
                      <div className={`w-12 h-12 rounded-xl shrink-0 ${isDark ? 'bg-zinc-800' : 'bg-zinc-200'}`} />
                      <div className="flex-1 space-y-2">
                        <div className={`h-3.5 w-2/3 rounded ${isDark ? 'bg-zinc-800' : 'bg-zinc-200'}`} />
                        <div className={`h-3 w-1/3 rounded ${isDark ? 'bg-zinc-800/70' : 'bg-zinc-200/70'}`} />
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Live Search Results */}
              {searchQuery.trim().length > 0 ? (
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <h3 className={`text-sm font-bold uppercase tracking-wider ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>
                      Results for "{searchQuery}" ({filteredSearchResults.length})
                    </h3>
                  </div>

                  {/* Multi-Category Filter Chips */}
                  {uniqueSearchResults.length > 0 && (
                    <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-none">
                      {[
                        { id: 'all', label: 'All' },
                        { id: 'songs', label: 'Songs' },
                        ...(searchArtists.length > 0 ? [{ id: 'artists', label: `Artists (${searchArtists.length})` }] : []),
                        ...(searchAlbums.length > 0 ? [{ id: 'albums', label: `Albums (${searchAlbums.length})` }] : []),
                        { id: 'remixes', label: 'Remixes & Unplugged' }
                      ].map((cat) => (
                        <button
                          key={cat.id}
                          onClick={() => setSearchCategory(cat.id)}
                          className={`shrink-0 px-3.5 py-1.5 rounded-full text-xs font-bold border transition-all ${
                            searchCategory === cat.id
                              ? isDark ? 'bg-white text-black border-white' : 'bg-black text-white border-black'
                              : isDark ? 'bg-zinc-900/70 text-zinc-300 border-white/10 hover:bg-zinc-800' : 'bg-zinc-100 text-zinc-700 border-zinc-200 hover:bg-zinc-200'
                          }`}
                        >
                          {cat.label}
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Matching Artists Strip */}
                  {(searchCategory === 'all' || searchCategory === 'artists') && searchArtists.length > 0 && (
                    <div className="flex items-center gap-3 overflow-x-auto pb-1 scrollbar-none">
                      {searchArtists.map((art, idx) => (
                        <button
                          key={`s-art-${art.name}-${idx}`}
                          onClick={() => setSearchQuery(`${art.name} songs`)}
                          className={`shrink-0 flex items-center gap-2.5 pr-3.5 pl-1.5 py-1.5 rounded-full border transition-all ${
                            isDark ? 'bg-zinc-900/80 border-white/10 hover:bg-zinc-800 text-white' : 'bg-zinc-50 border-zinc-200 hover:bg-zinc-100 text-zinc-950'
                          }`}
                        >
                          <img
                            src={getHighResThumbnail(art.image, art.sampleTrackId)}
                            alt={art.name}
                            referrerPolicy="no-referrer"
                            onError={handleCoverImageError}
                            className="w-8 h-8 rounded-full object-cover shrink-0"
                          />
                          <div className="text-left">
                            <div className="text-xs font-bold truncate max-w-[120px]">{art.name}</div>
                            <div className={`text-[10px] ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>Artist</div>
                          </div>
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Matching Albums Strip */}
                  {searchCategory === 'albums' && searchAlbums.length > 0 && (
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                      {searchAlbums.map((alb, idx) => (
                        <button
                          key={`s-alb-${alb.name}-${idx}`}
                          onClick={() => setSearchQuery(`${alb.name} ${alb.artist}`)}
                          className={`p-2.5 rounded-2xl border text-left transition-all flex items-center gap-2.5 ${
                            isDark ? 'bg-zinc-900/70 border-white/10 hover:bg-zinc-800 text-white' : 'bg-white border-zinc-200 hover:bg-zinc-50 text-zinc-950'
                          }`}
                        >
                          <img
                            src={getHighResThumbnail(alb.cover, alb.sampleTrackId)}
                            alt={alb.name}
                            referrerPolicy="no-referrer"
                            onError={handleCoverImageError}
                            className="w-11 h-11 rounded-xl object-cover shrink-0"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-bold truncate">{alb.name}</div>
                            <div className={`text-[10px] truncate ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>{alb.artist}</div>
                          </div>
                        </button>
                      ))}
                    </div>
                  )}

                  {filteredSearchResults.length === 0 && !isSearching ? (
                    <div className={`p-12 text-center rounded-2xl border space-y-2 ${
                      isDark ? 'bg-zinc-900/40 border-zinc-800' : 'bg-zinc-50 border-zinc-200'
                    }`}>
                      <Music className={`w-8 h-8 mx-auto ${isDark ? 'text-zinc-600' : 'text-zinc-400'}`} />
                      <h4 className={`text-sm font-bold ${isDark ? 'text-zinc-300' : 'text-zinc-700'}`}>No tracks found</h4>
                      <p className={`text-xs ${isDark ? 'text-zinc-500' : 'text-zinc-400'}`}>Try a different spelling, switch category, or search for an artist</p>
                    </div>
                  ) : searchCategory !== 'artists' && searchCategory !== 'albums' && (
                    <>
                      <div className={`-mx-4 sm:mx-0 overflow-hidden ${
                        isDark ? 'bg-[#121212]' : 'bg-white'
                      }`}>
                        {filteredSearchResults.map((t, idx) => renderTrackItem(t, idx, '', 'search-res'))}
                      </div>

                      {/* Infinite Scroll Sentinel & Pagination Shimmer (80px+ bottom clearance for mini-player) */}
                      <div ref={searchLoadMoreRef} className="py-2 pb-24">
                        {isLoadingMoreSearch && (
                          <div className={`rounded-2xl border overflow-hidden divide-y ${
                            isDark ? 'bg-zinc-950/60 border-white/5 divide-white/5' : 'bg-white border-zinc-200 divide-zinc-100'
                          }`}>
                            {[0, 1, 2].map((i) => (
                              <div key={`more-skel-${i}`} className="flex items-center gap-3.5 px-3.5 py-3 animate-pulse">
                                <div className={`w-12 h-12 rounded-xl shrink-0 ${isDark ? 'bg-zinc-800' : 'bg-zinc-200'}`} />
                                <div className="flex-1 space-y-2">
                                  <div className={`h-3.5 w-1/2 rounded ${isDark ? 'bg-zinc-800' : 'bg-zinc-200'}`} />
                                  <div className={`h-3 w-1/3 rounded ${isDark ? 'bg-zinc-800/70' : 'bg-zinc-200/70'}`} />
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </>
                  )}
                </div>
              ) : (
                /* Frictionless Search: Recent Searches + Popular Right Now + Browse Genres */
                <div className="space-y-6">
                  {recentSearches.length > 0 && (
                    <div className="space-y-2.5">
                      <h3 className={`text-xs font-bold uppercase tracking-wider ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>
                        Recent Searches
                      </h3>
                      <div className="flex flex-wrap gap-2">
                        {recentSearches.map((term) => (
                          <div
                            key={`recent-q-${term}`}
                            className={`inline-flex items-center gap-1.5 pl-3 pr-1.5 py-1.5 rounded-full border text-xs font-medium ${
                              isDark ? 'bg-zinc-900 border-zinc-800 text-zinc-200' : 'bg-zinc-100 border-zinc-200 text-zinc-800'
                            }`}
                          >
                            <button onClick={() => setSearchQuery(term)} className="hover:underline">
                              {term}
                            </button>
                            <button
                              onClick={() => removeRecentSearch(term)}
                              className="p-1 rounded-full opacity-60 hover:opacity-100"
                              aria-label={`Remove ${term}`}
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="space-y-2.5">
                    <h3 className={`text-xs font-bold uppercase tracking-wider ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>
                      Popular Right Now
                    </h3>
                    <div className="flex flex-wrap gap-2">
                      {['Arijit Singh', 'Kumar Sanu 90s', 'Diljit Dosanjh', 'Acoustic Hits', 'Atif Aslam', 'Punjabi Hits'].map((pop) => (
                        <button
                          key={`pop-${pop}`}
                          onClick={() => {
                            setSearchQuery(pop);
                            saveRecentSearch(pop);
                          }}
                          className={`px-3.5 py-2 rounded-full border text-xs font-semibold transition-all active:scale-95 ${
                            isDark ? 'bg-zinc-900/70 border-zinc-800 text-zinc-300 hover:text-white' : 'bg-zinc-100 border-zinc-200 text-zinc-700 hover:text-black'
                          }`}
                        >
                          {pop}
                        </button>
                      ))}
                    </div>
                  </div>

                  <h3 className={`text-base font-bold flex items-center gap-2 ${isDark ? 'text-white' : 'text-zinc-950'}`}>
                    <Compass className="w-4 h-4 opacity-70" />
                    <span>Browse All Genres & Moods</span>
                  </h3>

                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                    {VIBE_CATEGORIES.map((cat, i) => (
                      <button
                        key={`vibe-cat-${cat.id}-${i}`}
                        onClick={() => setSearchQuery(cat.name)}
                        className={`p-4 rounded-2xl border text-left transition-all hover:scale-[1.01] shadow-sm ${
                          isDark 
                            ? 'bg-zinc-900/60 border-zinc-800 hover:border-zinc-700 hover:bg-zinc-900' 
                            : 'bg-zinc-50 border-zinc-200 hover:border-zinc-300 hover:bg-zinc-100'
                        }`}
                      >
                        <h4 className={`text-sm font-bold ${isDark ? 'text-white' : 'text-zinc-950'}`}>{cat.name}</h4>
                        <p className={`text-[11px] mt-1 ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>Explore hits</p>
                      </button>
                    ))}
                  </div>
                </div>
              )}

            </div>
          )}

          {/* ========================================================= */}
          {/* 3. DEDICATED LIBRARY VIEW                                */}
          {/* ========================================================= */}
          {currentTab === 'library' && (
            <div key="library" className="space-y-6 animate-tab-settle">

              {/* Library Header */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h1 className={`text-2xl font-black flex items-center gap-2.5 ${isDark ? 'text-white' : 'text-zinc-950'}`}>
                    <LibraryIcon className={`w-6 h-6 ${isDark ? 'text-zinc-200' : 'text-zinc-800'}`} />
                    <span>Your Library</span>
                  </h1>
                  <p className={`text-xs mt-0.5 ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>
                    Device songs, playlists, saved tracks, and listening history
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  {/* Listening Stats Trigger */}
                  <button
                    onClick={() => setIsStatsOpen(true)}
                    className={`px-3.5 py-2.5 rounded-xl border font-bold text-xs flex items-center justify-center gap-2 transition-all hover:scale-[1.02] active:scale-95 shadow-sm ${
                      isDark ? 'bg-zinc-900 hover:bg-zinc-800 border-zinc-800 text-white' : 'bg-zinc-100 hover:bg-zinc-200 border-zinc-200 text-zinc-900'
                    }`}
                    title="View Your Music Stats & Personal Wrapped"
                  >
                    <BarChart2 className={`w-4 h-4 ${isDark ? 'text-white' : 'text-black'}`} />
                    <span>Listening Stats</span>
                  </button>

                  {/* 1-Tap Play Local Audio Device Button */}
                  <label className={`cursor-pointer px-4 py-2.5 rounded-xl border font-bold text-xs flex items-center justify-center gap-2 hover:scale-[1.02] active:scale-95 transition-all shadow-sm ${
                    isDark ? 'bg-white hover:bg-zinc-200 text-black border-white' : 'bg-black hover:bg-zinc-800 text-white border-black'
                  }`}>
                    <FolderOpen className={`w-4 h-4 ${isDark ? 'text-black' : 'text-white'}`} />
                    <span>Play Local Audio</span>
                    <input
                      type="file"
                      accept="audio/*"
                      multiple
                      onChange={handleLocalFilesSelect}
                      className="hidden"
                    />
                  </label>
                </div>
              </div>

              {/* 1-Line "Mood-to-Playlist" Smart Generator inside Library */}
              <form onSubmit={handleCreateMoodMix} className="flex items-center gap-2 max-w-2xl">
                <input
                  type="text"
                  value={moodPrompt}
                  onChange={(e) => setMoodPrompt(e.target.value)}
                  placeholder="Create Mood Mix (e.g. Gym bass Punjabi, Late night rain drive Hindi)..."
                  className={`flex-1 text-xs px-4 py-3 rounded-2xl border focus:outline-none ${
                    isDark
                      ? 'bg-zinc-900/70 border-zinc-800 text-white placeholder-zinc-500 focus:border-zinc-600'
                      : 'bg-zinc-100 border-zinc-200 text-zinc-950 placeholder-zinc-400 focus:border-zinc-400'
                  }`}
                />
                <button
                  type="submit"
                  disabled={isGeneratingMoodMix || !moodPrompt.trim()}
                  className={`shrink-0 px-4 py-3 rounded-2xl text-xs font-bold flex items-center gap-1.5 transition-transform active:scale-95 disabled:opacity-40 ${
                    isDark ? 'bg-white text-black' : 'bg-black text-white'
                  }`}
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>{isGeneratingMoodMix ? 'Mixing...' : 'Create Mood Mix'}</span>
                </button>
              </form>

              {/* Sub-Tabs: Liked, Offline, Local Audio, History, Playlists */}
              <div className={`flex items-center gap-2 pb-1 border-b overflow-x-auto scrollbar-none ${
                isDark ? 'border-zinc-800' : 'border-zinc-200'
              }`}>
                <button
                  onClick={() => {
                    setLibrarySubTab('liked');
                    setActivePlaylistId(null);
                  }}
                  className={`px-4 py-2 rounded-xl text-xs font-bold transition-all shrink-0 ${
                    librarySubTab === 'liked' && !activePlaylistId
                      ? isDark ? 'bg-white text-black shadow-sm' : 'bg-black text-white shadow-sm'
                      : isDark ? 'bg-zinc-900/60 text-zinc-400 hover:text-white border border-zinc-800' : 'bg-zinc-100 text-zinc-600 hover:text-black border border-zinc-200'
                  }`}
                >
                  Liked Songs ({likedTrackIds.length})
                </button>

                <button
                  onClick={() => {
                    setLibrarySubTab('offline');
                    setActivePlaylistId(null);
                  }}
                  className={`px-4 py-2 rounded-xl text-xs font-bold transition-all shrink-0 ${
                    librarySubTab === 'offline' && !activePlaylistId
                      ? isDark ? 'bg-white text-black shadow-sm' : 'bg-black text-white shadow-sm'
                      : isDark ? 'bg-zinc-900/60 text-zinc-400 hover:text-white border border-zinc-800' : 'bg-zinc-100 text-zinc-600 hover:text-black border border-zinc-200'
                  }`}
                >
                  Offline ({cachedTrackIds.length})
                </button>

                <button
                  onClick={() => {
                    setLibrarySubTab('local');
                    setActivePlaylistId(null);
                  }}
                  className={`px-4 py-2 rounded-xl text-xs font-bold transition-all shrink-0 ${
                    librarySubTab === 'local' && !activePlaylistId
                      ? isDark ? 'bg-white text-black shadow-sm' : 'bg-black text-white shadow-sm'
                      : isDark ? 'bg-zinc-900/60 text-zinc-400 hover:text-white border border-zinc-800' : 'bg-zinc-100 text-zinc-600 hover:text-black border border-zinc-200'
                  }`}
                >
                  Local Audio ({localTracks.length})
                </button>

                <button
                  onClick={() => {
                    setLibrarySubTab('history');
                    setActivePlaylistId(null);
                  }}
                  className={`px-4 py-2 rounded-xl text-xs font-bold transition-all shrink-0 ${
                    librarySubTab === 'history' && !activePlaylistId
                      ? isDark ? 'bg-white text-black shadow-sm' : 'bg-black text-white shadow-sm'
                      : isDark ? 'bg-zinc-900/60 text-zinc-400 hover:text-white border border-zinc-800' : 'bg-zinc-100 text-zinc-600 hover:text-black border border-zinc-200'
                  }`}
                >
                  History ({listeningHistory.length})
                </button>

                <button
                  onClick={() => setLibrarySubTab('playlists')}
                  className={`px-4 py-2 rounded-xl text-xs font-bold transition-all shrink-0 ${
                    librarySubTab === 'playlists' || activePlaylistId
                      ? isDark ? 'bg-white text-black shadow-sm' : 'bg-black text-white shadow-sm'
                      : isDark ? 'bg-zinc-900/60 text-zinc-400 hover:text-white border border-zinc-800' : 'bg-zinc-100 text-zinc-600 hover:text-black border border-zinc-200'
                  }`}
                >
                  Playlists ({customPlaylists.length})
                </button>
              </div>

              {/* 3a. Liked Songs List */}
              {librarySubTab === 'liked' && !activePlaylistId && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className={`text-sm font-bold ${isDark ? 'text-zinc-300' : 'text-zinc-700'}`}>
                      {likedTracksList.length} Liked Songs
                    </h3>
                    {likedTracksList.length > 0 && (
                      <button
                        onClick={() => playTrack(likedTracksList[0])}
                        className={`px-3.5 py-1.5 rounded-full font-bold text-xs flex items-center gap-1.5 shadow-sm hover:scale-105 transition-transform ${
                          isDark ? 'bg-white text-black hover:bg-zinc-200' : 'bg-black text-white hover:bg-zinc-800'
                        }`}
                      >
                        <Play className={`w-3 h-3 ${isDark ? 'fill-black' : 'fill-white'}`} />
                        <span>Play All</span>
                      </button>
                    )}
                  </div>

                  {likedTracksList.length === 0 ? (
                    <div className={`p-12 text-center rounded-2xl border space-y-2 ${
                      isDark ? 'bg-zinc-900/40 border-zinc-800' : 'bg-zinc-50 border-zinc-200'
                    }`}>
                      <Heart className="w-8 h-8 text-zinc-400 mx-auto" />
                      <h4 className={`text-sm font-bold ${isDark ? 'text-zinc-300' : 'text-zinc-800'}`}>No liked songs yet</h4>
                      <p className={`text-xs ${isDark ? 'text-zinc-500' : 'text-zinc-400'}`}>Tap the heart icon on any song to save it here</p>
                    </div>
                  ) : (
                    <div className={`rounded-2xl border overflow-hidden divide-y ${
                      isDark ? 'bg-zinc-950/80 border-zinc-800 divide-zinc-800/60' : 'bg-white border-zinc-200 divide-zinc-100 shadow-sm'
                    }`}>
                      {uniqueLikedTracks.map((t, idx) => renderTrackItem(t, idx, '', 'liked'))}
                    </div>
                  )}
                </div>
              )}

              {/* 3b. Offline Tracks List */}
              {librarySubTab === 'offline' && !activePlaylistId && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className={`text-sm font-bold ${isDark ? 'text-zinc-300' : 'text-zinc-700'}`}>
                      {offlineTracksList.length} Downloaded Songs
                    </h3>
                    {offlineTracksList.length > 0 && (
                      <button
                        onClick={() => playTrack(offlineTracksList[0])}
                        className={`px-3.5 py-1.5 rounded-full font-bold text-xs flex items-center gap-1.5 shadow-sm hover:scale-105 transition-transform ${
                          isDark ? 'bg-white text-black hover:bg-zinc-200' : 'bg-black text-white hover:bg-zinc-800'
                        }`}
                      >
                        <Play className={`w-3 h-3 ${isDark ? 'fill-black' : 'fill-white'}`} />
                        <span>Play Offline</span>
                      </button>
                    )}
                  </div>

                  {offlineTracksList.length === 0 ? (
                    <div className={`p-12 text-center rounded-2xl border space-y-2 ${
                      isDark ? 'bg-zinc-900/40 border-zinc-800' : 'bg-zinc-50 border-zinc-200'
                    }`}>
                      <Download className="w-8 h-8 text-zinc-400 mx-auto" />
                      <h4 className={`text-sm font-bold ${isDark ? 'text-zinc-300' : 'text-zinc-800'}`}>No offline downloads</h4>
                      <p className={`text-xs ${isDark ? 'text-zinc-500' : 'text-zinc-400'}`}>Tap the 3 dots or download icon on any song to cache it for zero-internet playback</p>
                    </div>
                  ) : (
                    <div className={`rounded-2xl border overflow-hidden divide-y ${
                      isDark ? 'bg-zinc-950/80 border-zinc-800 divide-zinc-800/60' : 'bg-white border-zinc-200 divide-zinc-100 shadow-sm'
                    }`}>
                      {uniqueOfflineTracks.map((t, idx) => renderTrackItem(t, idx, '', 'offline'))}
                    </div>
                  )}
                </div>
              )}

              {/* 3c. Local Device Audio Files List */}
              {librarySubTab === 'local' && !activePlaylistId && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <h3 className={`text-sm font-bold ${isDark ? 'text-zinc-300' : 'text-zinc-700'}`}>
                        {localTracks.length} Local Audio Files
                      </h3>
                      <p className={`text-xs ${isDark ? 'text-zinc-500' : 'text-zinc-400'}`}>
                        Plays directly from your device with Audio Studio &amp; Synced Lyrics
                      </p>
                    </div>

                    <div className="flex items-center gap-2">
                      <label className={`cursor-pointer px-3.5 py-1.5 rounded-full border font-bold text-xs flex items-center gap-1.5 transition-all ${
                        isDark ? 'bg-zinc-900 hover:bg-zinc-800 text-white border-zinc-800' : 'bg-zinc-100 hover:bg-zinc-200 text-black border-zinc-200'
                      }`}>
                        <FolderOpen className="w-3.5 h-3.5" />
                        <span>+ Add More</span>
                        <input
                          type="file"
                          accept="audio/*"
                          multiple
                          onChange={handleLocalFilesSelect}
                          className="hidden"
                        />
                      </label>

                      {localTracks.length > 0 && (
                        <button
                          onClick={() => playTrack(localTracks[0])}
                          className={`px-3.5 py-1.5 rounded-full font-bold text-xs flex items-center gap-1.5 shadow-sm hover:scale-105 transition-transform ${
                            isDark ? 'bg-white text-black hover:bg-zinc-200' : 'bg-black text-white hover:bg-zinc-800'
                          }`}
                        >
                          <Play className={`w-3 h-3 ${isDark ? 'fill-black' : 'fill-white'}`} />
                          <span>Play All</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {localTracks.length === 0 ? (
                    <div className={`p-12 text-center rounded-2xl border space-y-3 ${
                      isDark ? 'bg-zinc-900/40 border-zinc-800' : 'bg-zinc-50 border-zinc-200'
                    }`}>
                      <FolderOpen className={`w-10 h-10 mx-auto ${isDark ? 'text-zinc-400' : 'text-zinc-600'}`} />
                      <div>
                        <h4 className={`text-sm font-bold ${isDark ? 'text-zinc-300' : 'text-zinc-800'}`}>No local audio loaded</h4>
                        <p className={`text-xs mt-1 max-w-sm mx-auto ${isDark ? 'text-zinc-500' : 'text-zinc-400'}`}>
                          Select any MP3, WAV, or M4A files on your device to play them with zero internet and live audio editing.
                        </p>
                      </div>
                      <label className={`cursor-pointer inline-flex items-center gap-2 px-5 py-2.5 rounded-xl font-bold text-xs shadow-sm hover:scale-105 active:scale-95 transition-all ${
                        isDark ? 'bg-white text-black hover:bg-zinc-200' : 'bg-black text-white hover:bg-zinc-800'
                      }`}>
                        <FolderOpen className={`w-4 h-4 ${isDark ? 'fill-black' : 'fill-white'}`} />
                        <span>Choose Audio Files from Device</span>
                        <input
                          type="file"
                          accept="audio/*"
                          multiple
                          onChange={handleLocalFilesSelect}
                          className="hidden"
                        />
                      </label>
                    </div>
                  ) : (
                    <div className={`rounded-2xl border overflow-hidden divide-y ${
                      isDark ? 'bg-zinc-950/80 border-zinc-800 divide-zinc-800/60' : 'bg-white border-zinc-200 divide-zinc-100 shadow-sm'
                    }`}>
                      {uniqueLocalTracks.map((t, idx) => renderTrackItem(t, idx, '', 'local'))}
                    </div>
                  )}
                </div>
              )}

              {/* 3e. Listening History List (Grouped by Today, Yesterday, Earlier) */}
              {librarySubTab === 'history' && !activePlaylistId && (
                <div className="space-y-6">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <h3 className={`text-sm font-bold flex items-center gap-2 ${isDark ? 'text-zinc-300' : 'text-zinc-800'}`}>
                        <Clock className="w-4 h-4" />
                        <span>Listening History ({listeningHistory.length})</span>
                      </h3>
                      <p className={`text-xs ${isDark ? 'text-zinc-500' : 'text-zinc-400'}`}>
                        Last 100 played songs grouped chronologically
                      </p>
                    </div>

                    <div className="flex items-center gap-2">
                      {listeningHistory.length > 0 && (
                        <>
                          <button
                            onClick={handleClearHistory}
                            className={`px-3.5 py-1.5 rounded-full border text-xs font-semibold flex items-center gap-1.5 transition-colors ${
                              isDark ? 'bg-zinc-900 hover:bg-rose-950/40 text-zinc-400 hover:text-rose-400 border-zinc-800' : 'bg-zinc-100 hover:bg-rose-50 text-zinc-600 hover:text-rose-600 border-zinc-200'
                            }`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Clear History</span>
                          </button>

                          <button
                            onClick={() => playTrack(listeningHistory[0])}
                            className={`px-3.5 py-1.5 rounded-full font-bold text-xs flex items-center gap-1.5 shadow-sm hover:scale-105 transition-transform ${
                              isDark ? 'bg-white text-black hover:bg-zinc-200' : 'bg-black text-white hover:bg-zinc-800'
                            }`}
                          >
                            <Play className={`w-3 h-3 ${isDark ? 'fill-black' : 'fill-white'}`} />
                            <span>Play All</span>
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {listeningHistory.length === 0 ? (
                    <div className={`p-12 text-center rounded-2xl border space-y-2 ${
                      isDark ? 'bg-zinc-900/40 border-zinc-800' : 'bg-zinc-50 border-zinc-200'
                    }`}>
                      <Clock className="w-8 h-8 text-zinc-400 mx-auto" />
                      <h4 className={`text-sm font-bold ${isDark ? 'text-zinc-300' : 'text-zinc-800'}`}>No listening history yet</h4>
                      <p className={`text-xs ${isDark ? 'text-zinc-500' : 'text-zinc-400'}`}>Songs you stream or play from your local files will appear here automatically</p>
                    </div>
                  ) : (
                    <div className="space-y-5">
                      {/* Today */}
                      {uniqueGroupedHistory.today.length > 0 && (
                        <div className="space-y-2">
                          <div className={`text-xs font-bold uppercase tracking-wider flex items-center gap-2 px-1 ${
                            isDark ? 'text-white' : 'text-zinc-900'
                          }`}>
                            <span>Today</span>
                            <span className="text-[10px] text-zinc-500 font-mono">({uniqueGroupedHistory.today.length})</span>
                          </div>
                          <div className={`rounded-2xl border overflow-hidden divide-y ${
                            isDark ? 'bg-zinc-950/80 border-zinc-800 divide-zinc-800/60' : 'bg-white border-zinc-200 divide-zinc-100 shadow-sm'
                          }`}>
                            {uniqueGroupedHistory.today.map((t, idx) => renderTrackItem(t, idx, '', 'hist-today'))}
                          </div>
                        </div>
                      )}

                      {/* Yesterday */}
                      {uniqueGroupedHistory.yesterday.length > 0 && (
                        <div className="space-y-2">
                          <div className={`text-xs font-bold uppercase tracking-wider flex items-center gap-2 px-1 ${
                            isDark ? 'text-zinc-400' : 'text-zinc-600'
                          }`}>
                            <span>Yesterday</span>
                            <span className="text-[10px] text-zinc-500 font-mono">({uniqueGroupedHistory.yesterday.length})</span>
                          </div>
                          <div className={`rounded-2xl border overflow-hidden divide-y ${
                            isDark ? 'bg-zinc-950/80 border-zinc-800 divide-zinc-800/60' : 'bg-white border-zinc-200 divide-zinc-100 shadow-sm'
                          }`}>
                            {uniqueGroupedHistory.yesterday.map((t, idx) => renderTrackItem(t, idx, '', 'hist-yest'))}
                          </div>
                        </div>
                      )}

                      {/* Earlier */}
                      {uniqueGroupedHistory.earlier.length > 0 && (
                        <div className="space-y-2">
                          <div className={`text-xs font-bold uppercase tracking-wider flex items-center gap-2 px-1 ${
                            isDark ? 'text-zinc-500' : 'text-zinc-400'
                          }`}>
                            <span>Earlier</span>
                            <span className="text-[10px] text-zinc-500 font-mono">({uniqueGroupedHistory.earlier.length})</span>
                          </div>
                          <div className={`rounded-2xl border overflow-hidden divide-y ${
                            isDark ? 'bg-zinc-950/80 border-zinc-800 divide-zinc-800/60' : 'bg-white border-zinc-200 divide-zinc-100 shadow-sm'
                          }`}>
                            {uniqueGroupedHistory.earlier.map((t, idx) => renderTrackItem(t, idx, '', 'hist-earlier'))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* 3d. Playlists List & Detail View */}
              {(librarySubTab === 'playlists' || activePlaylistId) && (
                <div className="space-y-4">

                  {/* Active Playlist Detail */}
                  {activePlaylistId && activeCustomPlaylist ? (
                    <div className="space-y-4">
                      <div className="flex items-center justify-between">
                        <button
                          onClick={() => setActivePlaylistId(null)}
                          className={`text-xs font-semibold hover:underline ${isDark ? 'text-zinc-400 hover:text-white' : 'text-zinc-600 hover:text-black'}`}
                        >
                          ← Back to All Playlists
                        </button>
                        {activeCustomPlaylistTracks.length > 0 && (
                          <button
                            onClick={() => playTrack(activeCustomPlaylistTracks[0])}
                            className={`px-3.5 py-1.5 rounded-full font-bold text-xs flex items-center gap-1.5 shadow-sm hover:scale-105 transition-transform ${
                              isDark ? 'bg-white text-black hover:bg-zinc-200' : 'bg-black text-white hover:bg-zinc-800'
                            }`}
                          >
                            <Play className={`w-3 h-3 ${isDark ? 'fill-black' : 'fill-white'}`} />
                            <span>Play Playlist</span>
                          </button>
                        )}
                      </div>

                      <div className={`p-5 rounded-2xl border space-y-1 ${
                        isDark ? 'bg-zinc-900/60 border-zinc-800 text-white' : 'bg-zinc-100 border-zinc-200 text-zinc-900'
                      }`}>
                        <h2 className="text-xl font-bold">{activeCustomPlaylist.title}</h2>
                        <p className={`text-xs ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>{activeCustomPlaylistTracks.length} tracks</p>
                      </div>

                      {activeCustomPlaylistTracks.length === 0 ? (
                        <div className={`p-8 text-center rounded-2xl border text-xs ${
                          isDark ? 'bg-zinc-900/40 border-zinc-800 text-zinc-500' : 'bg-zinc-50 border-zinc-200 text-zinc-400'
                        }`}>
                          This playlist is empty. Tap the 3 dots (⋮) on any song to add it!
                        </div>
                      ) : (
                        <div className={`rounded-2xl border overflow-hidden divide-y ${
                          isDark ? 'bg-zinc-950/80 border-zinc-800 divide-zinc-800/60' : 'bg-white border-zinc-200 divide-zinc-100 shadow-sm'
                        }`}>
                          {uniqueActiveCustomPlaylistTracks.map((t, idx) => renderTrackItem(t, idx, '', 'cpl-track'))}
                        </div>
                      )}
                    </div>
                  ) : (
                    /* Playlists Grid */
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                      {customPlaylists.map((pl, idx) => (
                        <div
                          key={`cpl-${pl.id}-${idx}`}
                          onClick={() => setActivePlaylistId(pl.id)}
                          className={`p-4 rounded-2xl border cursor-pointer transition-all space-y-3 ${
                            isDark 
                              ? 'bg-zinc-900/40 hover:bg-zinc-900 border-zinc-800 hover:border-zinc-700' 
                              : 'bg-zinc-50 hover:bg-zinc-100 border-zinc-200 hover:border-zinc-300 shadow-sm'
                          }`}
                        >
                          <div className={`w-10 h-10 rounded-xl flex items-center justify-center border ${
                            isDark ? 'bg-zinc-800 border-zinc-700 text-white' : 'bg-zinc-200 border-zinc-300 text-zinc-900'
                          }`}>
                            <Music className="w-5 h-5" />
                          </div>
                          <div>
                            <h4 className={`text-sm font-bold truncate ${isDark ? 'text-white' : 'text-zinc-950'}`}>{pl.title}</h4>
                            <p className={`text-xs mt-0.5 ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>{pl.trackIds?.length || 0} songs</p>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                </div>
              )}

            </div>
          )}

          {/* Clear Footer Disclaimer for Google Safe Browsing / Fair Use */}
          <footer className={`pt-10 pb-16 text-center text-xs transition-colors border-t mt-12 ${
            isDark ? 'border-zinc-900 text-zinc-500' : 'border-zinc-200 text-zinc-400'
          }`}>
            <p className="max-w-xl mx-auto px-4 leading-relaxed text-[11px]">
              Masakali is an educational open-source audio player interface. All media belongs to respective owners.
            </p>
          </footer>

        </main>
      </div>

      {/* Mobile Bottom Tab Bar */}
      <MobileTabBar
        currentTab={currentTab}
        setCurrentTab={(tab) => {
          setCurrentTab(tab);
          if (tab === 'library') setActivePlaylistId(null);
        }}
        onOpenStudio={() => setIsStudioOpen(true)}
        onOpenQueue={() => setIsQueueOpen(true)}
        likedCount={likedTrackIds.length}
        queueCount={queue.length}
        isHidden={isKeyboardOpen}
      />

      {/* Persistent Bottom Mini-Player Bar */}
      <MiniPlayer
        engine={engine}
        isLyricsOpen={isLyricsOpen}
        setIsLyricsOpen={setIsLyricsOpen}
        isStudioOpen={isStudioOpen}
        setIsStudioOpen={setIsStudioOpen}
        isQueueOpen={isQueueOpen}
        setIsQueueOpen={setIsQueueOpen}
        onOpenFullScreen={() => setIsFullScreenOpen(true)}
        likedTrackIds={likedTrackIds}
        onToggleLike={toggleLike}
        onOpenListenTogether={() => setIsListenTogetherOpen(true)}
        onShareApp={handleShareApp}
        onOpenSupport={() => setIsSupportModalOpen(true)}
        isHiddenOnMobile={isKeyboardOpen}
      />

      {/* Lazy-Loaded Modals & Drawers (zero initial bundle overhead) */}
      <Suspense fallback={null}>
        {isFullScreenOpen && (
          <FullScreenPlayer
            isOpen={isFullScreenOpen}
            onClose={() => setIsFullScreenOpen(false)}
            engine={engine}
            likedTrackIds={likedTrackIds}
            onToggleLike={toggleLike}
            ambientGlow={ambientGlow}
            onOpenClipper={(t) => setClipperTrack(t || currentTrack)}
            onOpenLyricCard={(idx) => {
              setLyricCardInitialIndex(idx);
              setIsLyricCardOpen(true);
            }}
            onShareApp={handleShareApp}
            onOpenSupport={() => setIsSupportModalOpen(true)}
            onOpenSearch={() => {
              setCurrentTab('search');
              setTimeout(() => globalSearchInputRef.current?.focus(), 150);
            }}
          />
        )}

        {actionTrack && (
          <TrackActionSheet
            isOpen={!!actionTrack}
            onClose={() => setActionTrack(null)}
            track={actionTrack}
            engine={engine}
            isLiked={actionTrack ? likedTrackIds.includes(actionTrack.id) : false}
            onToggleLike={toggleLike}
            onOpenStudio={() => setIsStudioOpen(true)}
            onOpenClipper={(t) => setClipperTrack(t || currentTrack)}
            onOpenLyricCard={(idx) => {
              setLyricCardInitialIndex(idx);
              setIsLyricCardOpen(true);
            }}
            onShareApp={handleShareApp}
            onOpenSupport={() => setIsSupportModalOpen(true)}
          />
        )}

        {isStudioOpen && (
          <AudioStudioDrawer
            isOpen={isStudioOpen}
            onClose={() => setIsStudioOpen(false)}
            engine={engine}
            onOpenClipper={(t) => setClipperTrack(t || currentTrack)}
          />
        )}

        {isLyricsOpen && (
          <SyncedLyricsDrawer
            isOpen={isLyricsOpen}
            onClose={() => setIsLyricsOpen(false)}
            engine={engine}
            onOpenLyricCard={(idx) => {
              setLyricCardInitialIndex(idx);
              setIsLyricCardOpen(true);
            }}
          />
        )}

        {isQueueOpen && (
          <SmartQueueDrawer
            isOpen={isQueueOpen}
            onClose={() => setIsQueueOpen(false)}
            engine={engine}
            autoPlayRadio={autoPlayRadio}
            toggleAutoPlayRadio={toggleAutoPlayRadio}
          />
        )}

        {clipperTrack && (
          <RingtoneClipperModal
            isOpen={!!clipperTrack}
            onClose={() => setClipperTrack(null)}
            track={clipperTrack || currentTrack}
            engine={engine}
          />
        )}

        {isLyricCardOpen && (
          <LyricStatusCardModal
            isOpen={isLyricCardOpen}
            onClose={() => setIsLyricCardOpen(false)}
            track={currentTrack}
            lyrics={currentTrack?.lyrics || []}
            initialLineIndex={lyricCardInitialIndex}
            showToast={engine.showToast}
          />
        )}

        {isSupportModalOpen && (
          <SupportDevModal
            isOpen={isSupportModalOpen}
            onClose={() => setIsSupportModalOpen(false)}
            showToast={engine.showToast}
          />
        )}

        {isSettingsOpen && (
          <SettingsDrawer
            isOpen={isSettingsOpen}
            onClose={() => setIsSettingsOpen(false)}
            onOpenSupport={() => {
              setIsSettingsOpen(false);
              setIsSupportModalOpen(true);
            }}
            onShareApp={handleShareApp}
            onOpenStats={() => setIsStatsOpen(true)}
            onOpenDownload={handleOpenDownload}
            onOpenTastePicker={() => {
              setIsTasteMandatory(false);
              setIsTasteModalOpen(true);
            }}
            roomCode={roomCode}
            isInstalled={isInstalled}
            showToast={engine.showToast}
          />
        )}

        {isTasteModalOpen && (
          <TasteOnboardingModal
            isOpen={isTasteModalOpen}
            initialTaste={userTaste}
            isMandatory={isTasteMandatory}
            onSave={handleSaveTaste}
            onClose={() => setIsTasteModalOpen(false)}
          />
        )}

        {isListenTogetherOpen && (
          <ListenTogetherModal
            isOpen={isListenTogetherOpen}
            onClose={() => setIsListenTogetherOpen(false)}
            roomCode={roomCode}
            onCreateRoom={handleCreateRoom}
            onJoinRoom={handleJoinRoom}
            onLeaveRoom={handleLeaveRoom}
            isSyncing={isSyncingRoom}
            showToast={engine.showToast}
          />
        )}

        {isStatsOpen && (
          <ListeningStatsModal
            isOpen={isStatsOpen}
            onClose={() => setIsStatsOpen(false)}
            onPlayTrack={playTrack}
            showToast={engine.showToast}
          />
        )}

        {isDownloadModalOpen && (
          <DownloadAppModal
            isOpen={isDownloadModalOpen}
            onClose={() => setIsDownloadModalOpen(false)}
            onInstallNative={promptInstall}
            canInstallNative={canInstall}
            isInstalled={isInstalled}
            isIOS={isIOS}
          />
        )}
      </Suspense>

    </div>
  );
}
