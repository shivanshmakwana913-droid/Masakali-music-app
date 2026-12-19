import { useState, useEffect, useCallback, useRef } from 'react';
import { searchMusic, fetchRadioTracks, fetchTrendingMusic } from '../services/musicApi';
import { getTopTasteProfile, isTrackInSkipCooldown, scoreTrackByTaste } from '../utils/tasteEngine';
import { scoreAndRankCandidates, normalizeSongCoreTitle } from '../utils/recommendationEngine';
import { getTimeOfDayMood, getUserTaste } from '../utils/nextSongAlgo';

function dedupeAndFilter(list = [], excludeIds = new Set(), seenCores = new Set()) {
  const out = [];
  for (const t of list) {
    if (!t?.id || excludeIds.has(t.id) || isTrackInSkipCooldown(t.id)) continue;
    const core = normalizeSongCoreTitle(t.title);
    if (core && seenCores.has(core)) continue;
    excludeIds.add(t.id);
    if (core) seenCores.add(core);
    out.push(t);
  }
  return out;
}

export function useRecommendationFeed(fallbackTrending = []) {
  const [feed, setFeed] = useState({
    vibingRow: [],
    moreLikeRow: [],
    freshPicksRow: [],
    anchorTrack: null,
    topArtist: null,
    topMood: null,
    hasProfile: false,
    isLoading: true
  });

  const fetchSeqRef = useRef(0);
  const refreshTimerRef = useRef(null);

  const loadFeed = useCallback(async (silent = false) => {
    const seq = ++fetchSeqRef.current;
    if (!silent) {
      setFeed((prev) => ({ ...prev, isLoading: true }));
    }

    try {
      const profile = getTopTasteProfile();
      const onboardingTaste = getUserTaste();
      const timeMood = getTimeOfDayMood();

      const skippedSet = new Set(profile.skippedIds);
      const recentSet = new Set(profile.recentPlayedIds.slice(-15));
      const baseExcludes = new Set([...skippedSet, ...recentSet]);

      const primaryArtist = profile.topArtists[0] || onboardingTaste?.artists?.[0] || '';
      const primaryMood = profile.topMoods[0] || '';
      const primaryLang = profile.topLanguages[0] || onboardingTaste?.languages?.[0] || 'hindi';
      const anchor = profile.lastPositiveTrack;

      // Cold start: brand new user with zero history -> show Trending & Popular hits
      if (!profile.hasProfile && !primaryArtist) {
        const trendingPool = fallbackTrending.length > 0
          ? fallbackTrending
          : await fetchTrendingMusic().catch(() => []);
        if (fetchSeqRef.current !== seq) return;

        const cleanTrending = dedupeAndFilter(trendingPool, new Set(skippedSet), new Set());
        setFeed({
          vibingRow: cleanTrending.slice(0, 10),
          moreLikeRow: [],
          freshPicksRow: cleanTrending.slice(10, 22),
          anchorTrack: null,
          topArtist: null,
          topMood: timeMood.label,
          hasProfile: false,
          isLoading: false
        });
        return;
      }

      const vibingQuery = [primaryArtist, primaryMood, primaryLang, 'songs']
        .filter(Boolean)
        .join(' ')
        .trim() || `${timeMood.keyword} hindi songs`;

      const tasteDiscoverQuery = [
        profile.topArtists[1] || primaryArtist,
        profile.topMoods[1] || primaryMood || 'hits',
        primaryLang
      ]
        .filter(Boolean)
        .join(' ')
        .trim();

      const [vibingRes, radioRes, tasteRes, trendingRes] = await Promise.all([
        searchMusic(vibingQuery, false).catch(() => ({ tracks: [] })),
        anchor?.id
          ? fetchRadioTracks(anchor.id, anchor.title, anchor.artist, [...baseExcludes]).catch(() => [])
          : Promise.resolve([]),
        searchMusic(tasteDiscoverQuery, false).catch(() => ({ tracks: [] })),
        fallbackTrending.length > 0
          ? Promise.resolve(fallbackTrending)
          : fetchTrendingMusic().catch(() => [])
      ]);

      if (fetchSeqRef.current !== seq) return;

      const globalSeenIds = new Set(baseExcludes);
      const globalSeenCores = new Set();

      // Row 1: "Based on What You're Vibing To"
      const rawVibing = dedupeAndFilter(vibingRes?.tracks || [], new Set(skippedSet), new Set());
      const rankedVibing = scoreAndRankCandidates(
        rawVibing,
        anchor || profile.positiveHistory[profile.positiveHistory.length - 1] || null,
        [...baseExcludes],
        12
      );
      const vibingRow = dedupeAndFilter(rankedVibing, globalSeenIds, globalSeenCores).slice(0, 10);

      // Row 2: "More Like [Last Completed/Liked Song]" (strictly anchored to positive track)
      let moreLikeRow = [];
      if (anchor?.id) {
        const rawRadio = Array.isArray(radioRes) ? radioRes : [];
        const rankedRadio = scoreAndRankCandidates(rawRadio, anchor, [...globalSeenIds], 12);
        moreLikeRow = dedupeAndFilter(rankedRadio, globalSeenIds, globalSeenCores).slice(0, 10);
      }

      // Row 3: "Fresh Picks For You" (80% taste-aligned + 20% trending discovery)
      const tasteCandidates = dedupeAndFilter(tasteRes?.tracks || [], new Set(globalSeenIds), new Set(globalSeenCores))
        .sort((a, b) => scoreTrackByTaste(b) - scoreTrackByTaste(a));
      const trendingCandidates = dedupeAndFilter(trendingRes || [], new Set(globalSeenIds), new Set(globalSeenCores));

      const freshMix = [];
      const tasteTarget = 8;
      const trendTarget = 2;
      for (const t of tasteCandidates.slice(0, tasteTarget)) {
        freshMix.push({ ...t, feedReason: primaryArtist ? `Because you vibe with ${primaryArtist}` : 'Matched to your taste' });
      }
      for (const t of trendingCandidates.slice(0, trendTarget)) {
        freshMix.push({ ...t, feedReason: 'Trending Discovery' });
      }
      const freshPicksRow = dedupeAndFilter(freshMix, globalSeenIds, globalSeenCores).slice(0, 10);

      setFeed({
        vibingRow,
        moreLikeRow,
        freshPicksRow,
        anchorTrack: anchor,
        topArtist: primaryArtist || null,
        topMood: primaryMood || timeMood.label,
        hasProfile: profile.hasProfile,
        isLoading: false
      });
    } catch {
      if (fetchSeqRef.current === seq) {
        setFeed((prev) => ({ ...prev, isLoading: false }));
      }
    }
  }, [fallbackTrending]);

  useEffect(() => {
    loadFeed(false);
  }, [loadFeed]);

  // Real-time background feed adaptation on taste changes (debounced so playback never stutters)
  useEffect(() => {
    const onTasteUpdated = () => {
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = setTimeout(() => {
        loadFeed(true);
      }, 1800);
    };
    window.addEventListener('masakali:taste-updated', onTasteUpdated);
    return () => {
      window.removeEventListener('masakali:taste-updated', onTasteUpdated);
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    };
  }, [loadFeed]);

  return {
    ...feed,
    refreshFeed: () => loadFeed(false)
  };
}
