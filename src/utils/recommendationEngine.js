// Masakali Zero-Cost Real-Time Reinforcement Learning Recommendation Engine
// Zero paid APIs, < 1MB bundle friendly, works offline/online with session learning

import { fetchRadioTracks } from '../services/musicApi.js';
import {
  extractArtists,
  getUserTaste,
  getArtistAffinityMap,
  recordArtistAffinity
} from './nextSongAlgo.js';
import {
  getSkippedCooldownIds,
  isTrackInSkipCooldown,
  scoreTrackByTaste,
  loadTasteProfile,
  extractMoods
} from './tasteEngine.js';

const RL_SESSION_KEY = 'masakali_rl_session_v1';
const MAX_PLAYED_HISTORY = 60;

const JUNK_CLIP_REGEX = /\b(1\s*min(?:ute)?|insta\s*viral|viral\s*mix|trending\s*version|whatsapp\s*status|status\s*video|ringtone|short\s*version|30\s*sec(?:ond)?s?|mashup|tiktok\s*version|reels?\s*audio)\b/i;

const TAG_PATTERNS = {
  romantic: /\b(romantic|love|ishq|pyar|mohabbat|dil|jaan|valentine|melody|raataan|kesariya|tum hi ho|samjhawan|hawayein|gerua|shayad|channa mereya|tera ban jaunga|arijit|shreya ghoshal|atif aslam|pritam|mithoon|rahat fateh|armaan malik|jubin nautiyal|darshan raval|mohit chauhan|vishal mishra)\b/i,
  chill: /\b(chill|ambient|night drive|relax|calm|soothing|peaceful|soft)\b/i,
  party: /\b(party|club|bass|dj|remix|dance|edm|trap|bhangra|workout|hype|phonk)\b/i,
  sad: /\b(sad|dard|tanhai|heartbreak|broken|judai|bewafa|cry|alone|emotional|tadap|hamari adhuri|agar tum saath)\b/i,
  acoustic: /\b(acoustic|unplugged|mtv|coke studio|guitar|piano|live|sufi|ghazal)\b/i,
  '90s': /\b(90s|80s|retro|old hindi|evergreen|kumar sanu|udit narayan|alka yagnik|kishore kumar|lata mangeshkar|mohammed rafi|jagjit singh|sonu nigam)\b/i,
  punjabi: /\b(punjabi|karan aujla|aujla|diljit dosanjh|sidhu moose|moosewala|ap dhillon|shubh|guru randhawa|hardy sandhu|harrdy sandhu|b praak|jaani|parmish|gippy|babbu maan|talwiinder|sukha|cheema|ikky|arjan dhillon|garry sandhu|ammy virk|jass manak|satinder sartaj)\b/i,
  hiphop: /\b(hip hop|hip-hop|rap|rapper|badshah|honey singh|raftaar|divine|krsna|emiway|mc stan|paradox|drake|eminem|desi hip hop|trap|phonk)\b/i,
  bhakti: /\b(bhajan|aarti|chalisa|mantra|stotra|bhakti|hanuman|shiva|krishna|ram|ganesh|durga|kirtan|devotional)\b/i
};

const FAST_TEMPO_REGEX = /\b(party|club|bass|dj|remix|dance|edm|trap|bhangra|workout|hype|phonk|rap|hip.?hop|upbeat|fast|item|peppy)\b/i;
const SLOW_TEMPO_REGEX = /\b(sad|dard|tanhai|heartbreak|broken|judai|acoustic|unplugged|guitar|piano|ghazal|chill|ambient|calm|peaceful|ballad|bhajan|aarti|sufi)\b/i;

const REGIONAL_SCENES = {
  punjabi: /\b(punjabi|karan aujla|aujla|diljit dosanjh|sidhu moose|moosewala|ap dhillon|shubh|guru randhawa|hardy sandhu|harrdy sandhu|b praak|jaani|parmish|gippy|babbu maan|talwiinder|sukha|cheema|ikky|arjan dhillon|garry sandhu|ammy virk|jass manak|satinder sartaj)\b/i,
  bhojpuri: /\b(bhojpuri|pawan singh|khesari lal|nirahua|ritesh pandey|shilpi raj|pramod premi|neelkamal)\b/i,
  english: /\b(taylor swift|the weeknd|weeknd|drake|ed sheeran|justin bieber|dua lipa|billie eilish|ariana grande|coldplay|imagine dragons|eminem|bruno mars|post malone|charlie puth|shawn mendes|maroon 5|selena gomez|camila cabello|harry styles|zayn|one direction|adele|alan walker|marshmello|chainsmokers|avicii|olivia rodrigo|sabrina carpenter|lana del rey|sza|kendrick lamar|travis scott|arctic monkeys|linkin park|katy perry|rihanna|beyonce|lady gaga|sia|shakira|calvin harris|david guetta|pitbull|akon|english|billboard|vevo)\b/i,
  retro_90s: /\b(90s|80s|retro|old hindi|evergreen|kumar sanu|udit narayan|alka yagnik|kishore kumar|lata mangeshkar|mohammed rafi|jagjit singh|anuradha paudwal)\b/i,
  devotional: /\b(bhajan|aarti|chalisa|mantra|stotra|bhakti|hanuman|shiva|krishna|ram|ganesh|durga|kirtan|devotional)\b/i,
  tamil: /\b(tamil|kollywood|anirudh|yuvan|ilayaraja|sid sriram)\b/i,
  telugu: /\b(telugu|tollywood|devi sri prasad|thaman)\b/i,
  marathi: /\b(marathi|ajay-atul|swapnil bandodkar)\b/i
};

const HINDI_LEXICAL_MARKERS = /\b(hindi|bollywood|filmi|t-series|zee music|sony music india|saregama|yrf|tips|arijit|shreya ghoshal|atif aslam|pritam|mithoon|rahat fateh|armaan malik|jubin nautiyal|darshan raval|mohit chauhan|vishal mishra|sonu nigam|kk|a\.?\s*r\.?\s*rahman|amit trivedi|vishal-shekhar|shankar-ehsaan-loy|neha kakkar|sunidhi chauhan|shaan|himesh|badshah|honey singh|raftaar|divine|anuv jain|prateek kuhad|aditya rikhari|jasleen royal|steven|stebin ben|ishq|pyar|pyaar|mohabbat|zindagi|dil|jaan|tum|mere|tere|tera|mera|sanam|yaar|saath|bewafa|judai|dard|aashiqui|khuda|rabba|sajna|mahiya|channa|kesariya|hawayein|raataan|ghazal|sufi|qawwali|hum|kya|nahi|hai|ho|se|mein|ke|ki|ka)\b/i;
const DEVANAGARI_REGEX = /[\u0900-\u097F]/;
const ENGLISH_LEXICAL_MARKERS = /\b(the|and|you|your|my|with|without|tonight|forever|lonely|broken|baby|girl|boy|love|heart|night|dream|falling|stay|away|never|again|feel|eyes|mind|fire|rain|dancing|shine|light|dark|stars|sky|song|official\s+music\s+video)\b/i;

const HINDI_ROMANTIC_REJECTION = /\b(arijit singh|shreya ghoshal|udit narayan|alka yagnik|kumar sanu|kishore kumar|lata mangeshkar|mohammed rafi|sonu nigam|jubin nautiyal|atif aslam|darshan raval|armaan malik|vishal mishra|mohit chauhan|jagjit singh|anuradha paudwal|jugraafiya|samjhawan)\b/i;

function safeLoadSession() {
  try {
    const raw = sessionStorage.getItem(RL_SESSION_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        return {
          playedHistory: Array.isArray(parsed.playedHistory) ? parsed.playedHistory.slice(-MAX_PLAYED_HISTORY) : [],
          playedCoreTitles: Array.isArray(parsed.playedCoreTitles) ? parsed.playedCoreTitles.slice(-MAX_PLAYED_HISTORY) : [],
          recentArtists: Array.isArray(parsed.recentArtists) ? parsed.recentArtists.slice(-20) : [],
          skippedSongs: Array.isArray(parsed.skippedSongs) ? parsed.skippedSongs.slice(-60) : [],
          artistWeights: parsed.artistWeights && typeof parsed.artistWeights === 'object' ? parsed.artistWeights : {},
          tagWeights: parsed.tagWeights && typeof parsed.tagWeights === 'object' ? parsed.tagWeights : {}
        };
      }
    }
  } catch (_) {}
  return {
    playedHistory: [],
    playedCoreTitles: [],
    recentArtists: [],
    skippedSongs: [],
    artistWeights: {},
    tagWeights: {}
  };
}

function safeSaveSession(state) {
  try {
    sessionStorage.setItem(RL_SESSION_KEY, JSON.stringify({
      playedHistory: (state.playedHistory || []).slice(-MAX_PLAYED_HISTORY),
      playedCoreTitles: (state.playedCoreTitles || []).slice(-MAX_PLAYED_HISTORY),
      recentArtists: (state.recentArtists || []).slice(-20),
      skippedSongs: (state.skippedSongs || []).slice(-60),
      artistWeights: state.artistWeights || {},
      tagWeights: state.tagWeights || {}
    }));
  } catch (_) {}
}

/**
 * Normalize a song's core title by stripping brackets, hyphens, variant suffixes,
 * cover-band names, and common spelling variations so duplicates are strictly blocked.
 */
export function normalizeSongCoreTitle(title = '') {
  return String(title || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/[-–—|]\s*(official|full|audio|video|lyrical?|lyrics|from\s+|unplugged|cover|reprise|remix|mashup|version|hd|4k).*$/i, ' ')
    .replace(/\b(kab aayeg[ei] tu|lofi|lo-fi|slowed|reverb|remix|hip\s*hop\s*mix|unplugged|cover|reprise|version|sanam|from\s+.*|full\s*song|audio|video|lyrics?|official|hd|4k|mix|mashup|karaoke|instrumental|8d|sped\s*up|nightcore)\b/gi, ' ')
    .replace(/\bsapnon\b/g, 'sapno')
    .replace(/\baayege\b/g, 'aayegi')
    .replace(/\bpyaar\b/g, 'pyar')
    .replace(/\bjindagi\b/g, 'zindagi')
    .replace(/\bishk\b/g, 'ishq')
    .replace(/\bdiwana\b/g, 'deewana')
    .replace(/\bintezar\b/g, 'intezaar')
    .replace(/[^a-z0-9]/g, '')
    .trim();
}

function hasCoreTitleMatch(core, seenList) {
  if (!core) return false;
  return seenList.includes(core);
}

/**
 * Extract normalized vibe/genre tags from a track's metadata.
 */
export function extractTrackTags(track) {
  if (!track) return [];
  const text = `${track.title || ''} ${track.artist || ''} ${track.genre || ''} ${(track.tags || []).join(' ')}`.toLowerCase();
  const tags = [];
  for (const [tag, regex] of Object.entries(TAG_PATTERNS)) {
    if (regex.test(text)) tags.push(tag);
  }
  return tags;
}

/**
 * Detect language/regional scene for strict isolation.
 */
/**
 * Detect language/regional scene using metadata, lyrics, script, and artist cues.
 * Returns 'unknown' when metadata is missing/ambiguous instead of blindly guessing.
 */
export function detectLanguageScene(track) {
  if (!track) return 'unknown';

  // 1. Explicit reliable language/genre metadata (e.g., from JioSaavn)
  const explicitLang = String(track.language || '').trim().toLowerCase();
  if (explicitLang) {
    if (explicitLang === 'hindi') return REGIONAL_SCENES.retro_90s.test(`${track.title || ''} ${track.artist || ''}`) ? 'retro_90s' : 'hindi';
    if (['english', 'punjabi', 'bhojpuri', 'tamil', 'telugu', 'marathi'].includes(explicitLang)) return explicitLang;
  }

  const lyricsText = Array.isArray(track.lyrics)
    ? track.lyrics.map((l) => l?.text || '').slice(0, 8).join(' ')
    : String(track.lyrics || track.matchedLyricLine || '');
  const text = `${track.title || ''} ${track.artist || ''} ${track.album || ''} ${track.genre || ''} ${(track.tags || []).join(' ')} ${lyricsText}`.toLowerCase();

  if (REGIONAL_SCENES.devotional.test(text)) return 'devotional';
  if (REGIONAL_SCENES.bhojpuri.test(text)) return 'bhojpuri';
  if (REGIONAL_SCENES.punjabi.test(text)) return 'punjabi';
  if (REGIONAL_SCENES.tamil.test(text)) return 'tamil';
  if (REGIONAL_SCENES.telugu.test(text)) return 'telugu';
  if (REGIONAL_SCENES.marathi.test(text)) return 'marathi';
  if (REGIONAL_SCENES.retro_90s.test(text)) return 'retro_90s';

  const hasDevanagari = DEVANAGARI_REGEX.test(text);
  const hasHindiCue = hasDevanagari || HINDI_LEXICAL_MARKERS.test(text);
  const hasEnglishArtistOrLabel = REGIONAL_SCENES.english.test(text);

  if (hasHindiCue && !hasEnglishArtistOrLabel) return 'hindi';
  if (hasEnglishArtistOrLabel && !hasHindiCue) return 'english';

  // Check English lexical markers only when zero Hindi/Indian cues are present
  if (!hasHindiCue) {
    const englishHits = (text.match(new RegExp(ENGLISH_LEXICAL_MARKERS.source, 'gi')) || []).length;
    if (englishHits >= 2) return 'english';
  }

  return hasHindiCue ? 'hindi' : 'unknown';
}

export function isJunkOrShortCandidate(track) {
  if (!track || !track.id) return true;
  if (JUNK_CLIP_REGEX.test(String(track.title || ''))) return true;
  const dur = Number(track.duration || 0);
  if (dur > 0 && dur < 90) return true;
  return false;
}

function isSceneCompatible(seedScene, candScene, candTrack, seedTags = null, candTags = null) {
  const text = `${candTrack.title || ''} ${candTrack.artist || ''} ${candTrack.genre || ''}`.toLowerCase();

  // Strict language/regional isolation
  if (seedScene === 'punjabi') {
    if (HINDI_ROMANTIC_REJECTION.test(text)) return false;
    if (candScene !== 'punjabi' && candScene !== 'hindi') return false;
  } else if (seedScene === 'bhojpuri') {
    if (candScene !== 'bhojpuri' && candScene !== 'hindi') return false;
  } else if (seedScene === 'english') {
    if (candScene !== 'english') return false;
  } else if (seedScene === 'devotional') {
    if (candScene !== 'devotional') return false;
  } else if (seedScene === 'tamil' || seedScene === 'telugu' || seedScene === 'marathi') {
    if (candScene !== seedScene) return false;
  } else if (seedScene === 'retro_90s') {
    if (candScene !== 'retro_90s' && candScene !== 'hindi') return false;
  } else if (seedScene === 'hindi') {
    // Hindi seeds strictly allow Hindi & Hindi-Retro (never English; unknown only if native-related with zero English markers)
    if (candScene === 'english') return false;
    if (candScene === 'unknown') {
      const hasEnglishCue = ENGLISH_LEXICAL_MARKERS.test(text) || REGIONAL_SCENES.english.test(text);
      if (!candTrack.isNativeRelated || hasEnglishCue) return false;
    } else if (candScene !== 'hindi' && candScene !== 'retro_90s') {
      return false;
    }
  } else if (seedScene === 'unknown') {
    // Avoid mixing English into unknown Indian seeds or vice-versa unless native related
    if (!candTrack.isNativeRelated && candScene !== 'unknown') return false;
  }

  // Strict genre/vibe compatibility: never jump from romantic/sad/acoustic/90s into rap/hip-hop/EDM party
  if (seedTags && candTags) {
    const seedIsRap = seedTags.has('hiphop');
    const candIsRap = candTags.includes('hiphop');
    const seedIsSoft = seedTags.has('romantic') || seedTags.has('sad') || seedTags.has('acoustic') || seedTags.has('90s');
    const candIsParty = candTags.includes('party');

    if (seedIsSoft && !seedIsRap && candIsRap) return false;
    if (seedIsSoft && !seedTags.has('party') && candIsParty) return false;
    if (seedIsRap && !seedIsSoft && (candTags.includes('bhakti') || (candTags.includes('romantic') && !candIsRap))) return false;
  }

  return true;
}

/**
 * Record a played track into session playedHistory (keeps last 40, prevents repeats).
 */
export function recordSessionPlay(track) {
  if (!track?.id) return;
  const session = safeLoadSession();
  session.playedHistory = [
    ...session.playedHistory.filter((id) => id !== track.id),
    track.id
  ].slice(-MAX_PLAYED_HISTORY);
  const core = normalizeSongCoreTitle(track.title);
  if (core) {
    session.playedCoreTitles = [
      ...session.playedCoreTitles.filter((c) => c !== core),
      core
    ].slice(-MAX_PLAYED_HISTORY);
  }
  const primary = extractArtists(track.artist)[0];
  if (primary) {
    session.recentArtists = [...(session.recentArtists || []).filter((a) => a !== primary), primary].slice(-20);
  }
  safeSaveSession(session);
}

/**
 * Early Skip Penalty (< 15s): down-rank artist (-25 pts) and mood/genre tags (-15 pts) for the session.
 */
export function recordSessionSkip(track, elapsedSeconds) {
  if (!track?.id || typeof elapsedSeconds !== 'number' || elapsedSeconds >= 15) return false;
  const session = safeLoadSession();
  if (!session.skippedSongs.includes(track.id)) {
    session.skippedSongs.push(track.id);
  }
  const artists = extractArtists(track.artist);
  for (const a of artists) {
    session.artistWeights[a] = Math.max(-100, Number(session.artistWeights[a] || 0) - 25);
  }
  const tags = extractTrackTags(track);
  for (const t of tags) {
    session.tagWeights[t] = Math.max(-80, Number(session.tagWeights[t] || 0) - 15);
  }
  safeSaveSession(session);
  recordArtistAffinity(track, -5);
  return true;
}

/**
 * Completion (>75%) & Like Boost: boost artist (+20 pts) and vibe tags (+15 pts).
 */
export function recordSessionReward(track) {
  if (!track?.id) return;
  const session = safeLoadSession();
  const artists = extractArtists(track.artist);
  for (const a of artists) {
    session.artistWeights[a] = Math.min(120, Number(session.artistWeights[a] || 0) + 20);
  }
  const tags = extractTrackTags(track);
  for (const t of tags) {
    session.tagWeights[t] = Math.min(100, Number(session.tagWeights[t] || 0) + 15);
  }
  safeSaveSession(session);
  recordArtistAffinity(track, 6);
}

export function extractMusicFeatures(track) {
  if (!track) {
    return {
      artists: [],
      tags: [],
      scene: 'hindi',
      era: 'modern',
      tempoEnergy: 1,
      style: 'standard',
      duration: 210
    };
  }
  const text = `${track.title || ''} ${track.artist || ''} ${track.album || ''} ${track.genre || ''} ${(track.tags || []).join(' ')}`.toLowerCase();
  const artists = extractArtists(track.artist);
  const tags = extractTrackTags(track);
  const scene = detectLanguageScene(track);

  let era = 'modern';
  if (/\b(90s|80s|retro|old hindi|evergreen|kumar sanu|udit narayan|alka yagnik|kishore kumar|lata mangeshkar|mohammed rafi|jagjit singh)\b/i.test(text)) {
    era = '90s';
  } else if (/\b(2000s|emraan hashmi|kk|atif aslam|himesh|pritam|shaan|mohit chauhan)\b/i.test(text)) {
    era = '2000s';
  }

  let tempoEnergy = 1; // 0 = slow/calm, 1 = medium/groove, 2 = fast/energetic
  if (FAST_TEMPO_REGEX.test(text) || tags.includes('party') || tags.includes('hiphop')) {
    tempoEnergy = 2;
  } else if (SLOW_TEMPO_REGEX.test(text) || tags.includes('sad') || tags.includes('acoustic') || tags.includes('chill') || tags.includes('bhakti')) {
    tempoEnergy = 0;
  }

  let style = 'standard';
  if (tags.includes('acoustic') || /\b(sufi|ghazal|unplugged)\b/i.test(text)) style = 'acoustic';
  else if (tags.includes('hiphop')) style = 'hiphop';
  else if (tags.includes('party') || /\b(edm|synth|electronic|club)\b/i.test(text)) style = 'electronic';
  else if (era === '90s' || tags.includes('90s')) style = 'retro';

  return {
    artists,
    tags,
    scene,
    era,
    tempoEnergy,
    style,
    duration: Number(track.duration || 210)
  };
}

function getPersistentRecentTrackInfo() {
  const ids = [];
  const cores = [];
  try {
    const raw = localStorage.getItem('as_music_recently_played');
    if (raw) {
      const list = JSON.parse(raw);
      if (Array.isArray(list)) {
        for (const t of list.slice(0, 30)) {
          if (t?.id) ids.push(t.id);
          const c = normalizeSongCoreTitle(t?.title || '');
          if (c) cores.push(c);
        }
      }
    }
  } catch (_) {}
  return { ids, cores };
}

/**
 * Score and rank candidate tracks using weighted multi-factor musical similarity + live session reinforcement.
 * Weights: Co-occurrence (25%), Genre/Mood/Style (30%), Tempo/Energy/Duration (15%), Language/Era (20%), Artist/RL (10%)
 */
export function scoreAndRankCandidates(candidates = [], seedTrack = null, extraExcludes = [], limit = 12) {
  if (!Array.isArray(candidates) || candidates.length === 0) return [];

  const session = safeLoadSession();
  const tasteProfile = loadTasteProfile();
  const persistentSkipped = getSkippedCooldownIds();
  const persistentAffinity = getArtistAffinityMap();
  const userTaste = getUserTaste();
  const persistentRecent = getPersistentRecentTrackInfo();
  const tasteLangs = (userTaste?.languages || []).map((l) => String(l).toLowerCase());
  const tasteArtists = (userTaste?.artists || []).map((a) => String(a).toLowerCase());

  const excludeSet = new Set([
    ...session.playedHistory,
    ...session.skippedSongs,
    ...persistentSkipped,
    ...persistentRecent.ids,
    ...(Array.isArray(extraExcludes) ? extraExcludes : []),
    ...(seedTrack?.id ? [seedTrack.id] : [])
  ]);

  const seedFeatures = extractMusicFeatures(seedTrack);
  const seedArtists = seedFeatures.artists;
  const seedPrimary = seedArtists[0] || '';
  const seedTags = new Set(seedFeatures.tags);
  const seedScene = seedFeatures.scene;
  const seedCoreTitle = normalizeSongCoreTitle(seedTrack?.title || '');

  const seenIds = new Set(excludeSet);
  const seenCoreTitles = [...new Set([...(session.playedCoreTitles || []), ...persistentRecent.cores])];
  if (seedCoreTitle && !seenCoreTitles.includes(seedCoreTitle)) {
    seenCoreTitles.push(seedCoreTitle);
  }
  const scored = [];

  for (let idx = 0; idx < candidates.length; idx++) {
    const cand = candidates[idx];
    if (!cand?.id || seenIds.has(cand.id)) continue;
    if (isJunkOrShortCandidate(cand)) continue;

    const candCoreTitle = normalizeSongCoreTitle(cand.title);
    if (hasCoreTitleMatch(candCoreTitle, seenCoreTitles)) continue;

    const candFeatures = extractMusicFeatures(cand);
    const candArtists = candFeatures.artists;
    const candTags = candFeatures.tags;
    const candScene = candFeatures.scene;
    if (seedTrack && !isSceneCompatible(seedScene, candScene, cand, seedTags, candTags)) continue;

    seenIds.add(cand.id);
    if (candCoreTitle) seenCoreTitles.push(candCoreTitle);

    // 1. Co-occurrence / Native Related Tracks (25%)
    let relatedScore = 0;
    const isNativeRelated = Boolean(cand.isNativeRelated || (cand.tags || []).some((t) => /upnext|suggestions|smart radio/i.test(String(t))));
    if (isNativeRelated) relatedScore += 25;
    else if (seedTrack?.album && cand.album && !/^(single|youtube music|audius|youTube music)$/i.test(seedTrack.album) && String(seedTrack.album).toLowerCase() === String(cand.album).toLowerCase()) {
      relatedScore += 10;
    }

    // 2. Genre, Mood & Musical Style Similarity (30%)
    let vibeScore = 0;
    if (seedTrack?.genre && cand.genre && !/^(song|music|youtube)$/i.test(seedTrack.genre) && String(seedTrack.genre).toLowerCase() === String(cand.genre).toLowerCase()) {
      vibeScore += 12;
    }
    if (seedTags.size > 0 && candTags.length > 0) {
      const overlap = candTags.filter((t) => seedTags.has(t)).length;
      const union = new Set([...seedTags, ...candTags]).size || 1;
      vibeScore += Math.round((overlap / union) * 18);
    }
    if (seedFeatures.style !== 'standard' && candFeatures.style === seedFeatures.style) {
      vibeScore += 8;
    }

    // 3. Tempo, Energy & Duration Continuity (15%)
    let tempoScore = 0;
    const energyDiff = Math.abs(seedFeatures.tempoEnergy - candFeatures.tempoEnergy);
    if (energyDiff === 0) tempoScore += 12;
    else if (energyDiff === 1) tempoScore += 5;
    else tempoScore -= 25;

    if (seedFeatures.duration > 60 && candFeatures.duration > 60) {
      const durRatio = Math.min(seedFeatures.duration, candFeatures.duration) / Math.max(seedFeatures.duration, candFeatures.duration);
      if (durRatio >= 0.65) tempoScore += 5;
    }

    // 4. Language, Regional Scene & Era Alignment (20%)
    let langEraScore = candScene === seedScene ? 15 : 0;
    if (candFeatures.era === seedFeatures.era) langEraScore += 5;
    if (tasteLangs.includes(candScene)) langEraScore += 3;

    // 5. Artist & Collaborator Connection + Session Reinforcement (10%)
    let artistScore = 0;
    if (candArtists.some((a) => seedArtists.slice(1).includes(a))) {
      artistScore += 9; // Collaborator / featured artist connection
    } else if (seedPrimary && candArtists.some((a) => a === seedPrimary || a.includes(seedPrimary) || seedPrimary.includes(a))) {
      artistScore += 4;
    }
    if (tasteArtists.some((ta) => candArtists.some((ca) => ca.includes(ta) || ta.includes(ca)))) {
      artistScore += 4;
    }

    // Real-Time Reinforcement Modifier (capped so user's current song vibe always leads)
    let rlScore = 0;
    for (const a of candArtists) {
      rlScore += Math.max(-30, Math.min(20, Number(session.artistWeights[a] || 0) * 0.4));
      rlScore += Math.min(6, Number(persistentAffinity[a] || 0) * 0.25);
    }
    for (const t of candTags) {
      rlScore += Math.max(-20, Math.min(15, Number(session.tagWeights[t] || 0) * 0.4));
    }
    rlScore += Math.max(-15, Math.min(12, scoreTrackByTaste(cand, tasteProfile) * 0.2));

    // Cooldown penalty for recently played artists in this session
    const candPrimary = candArtists[0] || '';
    const recentWindow = (session.recentArtists || []).slice(-3);
    if (candPrimary && recentWindow.includes(candPrimary)) {
      rlScore -= 18;
    }

    const totalScore = relatedScore + vibeScore + tempoScore + langEraScore + artistScore + rlScore;
    scored.push({ track: cand, score: totalScore, primaryArtist: candPrimary, idx });
  }

  scored.sort((a, b) => (b.score - a.score) || (a.idx - b.idx) || String(a.track.id).localeCompare(String(b.track.id)));

  // Enforce strict anti-back-to-back singer & max 1 same-artist song per 4 tracks
  const diverse = [];
  const deferred = [];
  let lastPrimary = seedPrimary;
  const recentArtistQueue = [...(session.recentArtists || []).slice(-2)];
  let sinceSameArtist = 0;

  for (const item of scored) {
    const p = item.primaryArtist;
    const isSeedArtist = Boolean(seedPrimary && p && (p === seedPrimary || p.includes(seedPrimary) || seedPrimary.includes(p)));
    const isBackToBack = Boolean((lastPrimary && p && p === lastPrimary) || (p && recentArtistQueue.includes(p)));

    if (isBackToBack || (isSeedArtist && sinceSameArtist < 4)) {
      deferred.push(item.track);
      continue;
    }
    diverse.push(item.track);
    lastPrimary = p;
    if (p) {
      recentArtistQueue.push(p);
      if (recentArtistQueue.length > 2) recentArtistQueue.shift();
    }
    sinceSameArtist = isSeedArtist ? 0 : sinceSameArtist + 1;
    if (diverse.length >= limit) break;
  }

  for (const dt of deferred) {
    if (diverse.length >= limit) break;
    const p = extractArtists(dt.artist)[0] || '';
    if (diverse.length > 0 && p && p === lastPrimary) continue;
    diverse.push(dt);
    lastPrimary = p;
  }

  // Relaxed pass: if strict history/scene filtering starved candidates (< 3), allow older non-skipped tracks
  if (diverse.length < 3 && candidates.length > diverse.length) {
    const pickedIds = new Set(diverse.map((t) => t.id));
    const hardExcludes = new Set([
      ...session.skippedSongs,
      ...persistentSkipped,
      ...(seedTrack?.id ? [seedTrack.id] : [])
    ]);
    for (const cand of candidates) {
      if (diverse.length >= limit) break;
      if (!cand?.id || pickedIds.has(cand.id) || hardExcludes.has(cand.id)) continue;
      if (isJunkOrShortCandidate(cand)) continue;
      pickedIds.add(cand.id);
      diverse.push(cand);
    }
  }

  return diverse;
}

/**
 * Live Queue Re-Ranking: re-orders remaining Up Next queue immediately after skip/like/>70% listen.
 * When skipContext.earlySkip is true, also strips queued tracks by the skipped primary artist or identical sub-mood.
 */
export function reRankQueue(queueTracks = [], seedTrack = null, skipContext = null) {
  if (!Array.isArray(queueTracks) || queueTracks.length === 0) return queueTracks;
  const session = safeLoadSession();
  const skipSet = new Set([...session.skippedSongs, ...getSkippedCooldownIds()]);

  // Preserve manually queued tracks in their exact user-chosen order and priority
  const manualItems = queueTracks.filter((t) => t?.id && t.isManualQueue);
  const autoItems = queueTracks.filter((t) => {
    if (!t?.id || t.isManualQueue || skipSet.has(t.id) || isTrackInSkipCooldown(t.id)) return false;
    if (skipContext?.earlySkip) {
      const pArtist = extractArtists(t.artist)[0] || '';
      if (skipContext.primaryArtist && pArtist && pArtist === skipContext.primaryArtist) {
        return false;
      }
      if (Array.isArray(skipContext.moods) && skipContext.moods.length > 0) {
        const tMoods = extractMoods(t);
        if (tMoods.some((m) => skipContext.moods.includes(m))) {
          return false;
        }
      }
    }
    return true;
  });

  if (autoItems.length <= 1) return [...manualItems, ...autoItems];
  const rerankedAuto = scoreAndRankCandidates(autoItems, seedTrack, [], autoItems.length);
  return [...manualItems, ...(rerankedAuto.length > 0 ? rerankedAuto : autoItems)];
}

/**
 * Optional zero-cost Last.fm track.getSimilar enrichment when VITE_LASTFM_API_KEY is configured.
 */
async function fetchLastFmSimilarHints(title, artist) {
  const apiKey = typeof import.meta !== 'undefined' ? import.meta.env?.VITE_LASTFM_API_KEY : '';
  if (!apiKey || !title || !artist) return [];
  try {
    const url = `https://ws.audioscrobbler.com/2.0/?method=track.getSimilar&artist=${encodeURIComponent(artist)}&track=${encodeURIComponent(title)}&api_key=${encodeURIComponent(apiKey)}&format=json&limit=8`;
    const res = await fetch(url, { signal: AbortSignal.timeout(2500) });
    if (!res.ok) return [];
    const data = await res.json();
    const list = data?.similartracks?.track;
    if (!Array.isArray(list)) return [];
    return list.map((t) => (t?.artist?.name || '').toLowerCase()).filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Fetch & rank top 10 matching Up Next tracks from zero-cost sources.
 */
export async function fetchZeroCostRecommendations(seedTrack, extraExcludes = [], limit = 10) {
  if (!seedTrack?.id) return [];
  const session = safeLoadSession();
  const excludeList = [...new Set([
    ...session.playedHistory,
    ...session.skippedSongs,
    ...getSkippedCooldownIds(),
    ...(Array.isArray(extraExcludes) ? extraExcludes : []),
    seedTrack.id
  ])].slice(-40);

  const [radioCandidates, similarArtists] = await Promise.all([
    fetchRadioTracks(seedTrack.id, seedTrack.title, seedTrack.artist, excludeList).catch(() => []),
    fetchLastFmSimilarHints(seedTrack.title, seedTrack.artist)
  ]);

  const enriched = (Array.isArray(radioCandidates) ? radioCandidates : []).map((t) => {
    if (similarArtists.length > 0 && similarArtists.some((sa) => (t.artist || '').toLowerCase().includes(sa))) {
      return { ...t, tags: [...(t.tags || []), ...(extractTrackTags(seedTrack))] };
    }
    return t;
  });

  return scoreAndRankCandidates(enriched, seedTrack, extraExcludes, limit);
}

export function getSessionHistoryIds() {
  return safeLoadSession().playedHistory;
}
