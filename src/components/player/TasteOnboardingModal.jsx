import React, { useState, useMemo } from 'react';
import { Check, Plus, Search, Sparkles, X, ChevronRight, ChevronLeft } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext';
import MasakaliLogo from '../common/MasakaliLogo';

export const TASTE_LANGUAGES = [
  { id: 'Hindi Bollywood', label: 'Hindi Bollywood', sub: 'Chartbusters & Melodies' },
  { id: 'Punjabi Hits', label: 'Punjabi Hits', sub: 'Beats & Bhangra' },
  { id: '90s Retro Gold', label: '90s Retro Gold', sub: 'Evergreen Classics' },
  { id: 'Acoustic & Indie', label: 'Acoustic & Indie', sub: 'Unplugged & Melodic' },
  { id: 'Bhojpuri', label: 'Bhojpuri', sub: 'Desi Vibes & Hits' },
  { id: 'Marathi', label: 'Marathi', sub: 'Folk & Modern' },
  { id: 'Devotional / Bhakti', label: 'Devotional / Bhakti', sub: 'Peaceful & Bhajans' },
  { id: 'English Pop', label: 'English Pop', sub: 'Global Pop & R&B' }
];

const ARTISTS_BY_LANGUAGE = {
  'Hindi Bollywood': ['Arijit Singh', 'Shreya Ghoshal', 'Atif Aslam', 'Jubin Nautiyal', 'King', 'Anuv Jain', 'Vishal Mishra', 'Darshan Raval'],
  'Punjabi Hits': ['Diljit Dosanjh', 'Karan Aujla', 'Sidhu Moose Wala', 'AP Dhillon', 'Shubh', 'Guru Randhawa', 'B Praak'],
  '90s Retro Gold': ['Kumar Sanu', 'Alka Yagnik', 'Udit Narayan', 'Sonu Nigam', 'Kishore Kumar', 'Lata Mangeshkar', 'Jagjit Singh'],
  'Acoustic & Indie': ['Anuv Jain', 'Arijit Singh', 'Prateek Kuhad', 'Ritviz', 'Atif Aslam', 'Armaan Malik'],
  'Bhojpuri': ['Pawan Singh', 'Khesari Lal Yadav', 'Shilpi Raj', 'Ritesh Pandey', 'Neelkamal Singh'],
  'Marathi': ['Ajay-Atul', 'Shreya Ghoshal', 'Avadhoot Gupte', 'Swapnil Bandodkar', 'Bela Shende'],
  'Devotional / Bhakti': ['Anup Jalota', 'Lakhbir Singh Lakkha', 'Hansraj Raghuwanshi', 'Jubin Nautiyal', 'Shankar Mahadevan'],
  'English Pop': ['The Weeknd', 'Taylor Swift', 'Dua Lipa', 'Ed Sheeran', 'Billie Eilish', 'Coldplay']
};

const DEFAULT_ARTISTS = [
  'Arijit Singh', 'Diljit Dosanjh', 'Karan Aujla', 'Shreya Ghoshal',
  'Atif Aslam', 'Kumar Sanu', 'Pawan Singh', 'King', 'Anuv Jain', 'The Weeknd'
];

export default function TasteOnboardingModal({
  isOpen,
  initialTaste = null,
  isMandatory = false,
  onSave,
  onClose
}) {
  const { isDark } = useTheme();
  const [step, setStep] = useState(1);
  const [selectedLanguages, setSelectedLanguages] = useState(
    () => initialTaste?.languages?.length ? initialTaste.languages : []
  );
  const [selectedArtists, setSelectedArtists] = useState(
    () => initialTaste?.artists?.length ? initialTaste.artists : []
  );
  const [artistSearch, setArtistSearch] = useState('');

  const suggestedArtists = useMemo(() => {
    const pool = new Set();
    if (selectedLanguages.length > 0) {
      selectedLanguages.forEach((lang) => {
        (ARTISTS_BY_LANGUAGE[lang] || []).forEach((a) => pool.add(a));
      });
    }
    DEFAULT_ARTISTS.forEach((a) => pool.add(a));
    selectedArtists.forEach((a) => pool.add(a));

    const list = Array.from(pool);
    const q = artistSearch.trim().toLowerCase();
    if (!q) return list;
    return list.filter((a) => a.toLowerCase().includes(q));
  }, [selectedLanguages, selectedArtists, artistSearch]);

  if (!isOpen) return null;

  const toggleLanguage = (langId) => {
    setSelectedLanguages((prev) =>
      prev.includes(langId) ? prev.filter((l) => l !== langId) : [...prev, langId]
    );
  };

  const toggleArtist = (artistName) => {
    setSelectedArtists((prev) =>
      prev.includes(artistName) ? prev.filter((a) => a !== artistName) : [...prev, artistName]
    );
  };

  const handleAddCustomArtist = (e) => {
    e.preventDefault();
    const clean = artistSearch.trim();
    if (clean.length < 2) return;
    if (!selectedArtists.some((a) => a.toLowerCase() === clean.toLowerCase())) {
      setSelectedArtists((prev) => [...prev, clean]);
    }
    setArtistSearch('');
  };

  const handleFinish = () => {
    if (selectedLanguages.length === 0 || selectedArtists.length < 3) return;
    onSave({
      languages: selectedLanguages,
      artists: selectedArtists
    });
  };

  return (
    <div className={`fixed inset-0 z-[60] flex items-center justify-center p-4 backdrop-blur-xl animate-in fade-in duration-200 ${
      isDark ? 'bg-black/95 text-white' : 'bg-white/95 text-zinc-950'
    }`}>
      <div className={`w-full max-w-lg rounded-3xl border p-5 sm:p-7 shadow-2xl space-y-6 max-h-[92vh] flex flex-col ${
        isDark ? 'bg-[#0E0E10] border-white/10' : 'bg-white border-zinc-200'
      }`}>
        {/* Header */}
        <div className="flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3">
            <MasakaliLogo className="w-9 h-9 rounded-xl bg-black object-contain shrink-0" />
            <div>
              <p className={`text-[10px] font-bold uppercase tracking-[0.2em] ${
                isDark ? 'text-zinc-400' : 'text-zinc-500'
              }`}>
                Step {step} of 2
              </p>
              <h2 className="text-lg sm:text-xl font-black tracking-tight">
                {step === 1 ? 'Choose Your Music Taste' : 'Pick 3+ Favorite Artists'}
              </h2>
            </div>
          </div>

          {!isMandatory && onClose && (
            <button
              onClick={onClose}
              className={`w-10 h-10 rounded-full flex items-center justify-center ${
                isDark ? 'hover:bg-zinc-900 text-zinc-400 hover:text-white' : 'hover:bg-zinc-100 text-zinc-500'
              }`}
              aria-label="Close"
            >
              <X className="w-5 h-5" />
            </button>
          )}
        </div>

        {/* Step 1: Languages & Vibes */}
        {step === 1 && (
          <div className="flex-1 overflow-y-auto space-y-4 pr-1">
            <p className={`text-xs sm:text-sm ${isDark ? 'text-zinc-400' : 'text-zinc-600'}`}>
              Select the languages & vibes you love so Masakali builds a feed unique to you.
            </p>

            <div className="grid grid-cols-2 gap-2.5">
              {TASTE_LANGUAGES.map((lang) => {
                const active = selectedLanguages.includes(lang.id);
                return (
                  <button
                    key={lang.id}
                    type="button"
                    onClick={() => toggleLanguage(lang.id)}
                    className={`p-3.5 rounded-2xl border text-left transition-all active:scale-[0.98] flex items-start justify-between gap-2 ${
                      active
                        ? isDark
                          ? 'bg-white text-black border-white shadow-md'
                          : 'bg-black text-white border-black shadow-md'
                        : isDark
                          ? 'bg-zinc-900/70 border-white/10 text-zinc-200 hover:border-white/25'
                          : 'bg-zinc-50 border-zinc-200 text-zinc-800 hover:border-zinc-300'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-xs sm:text-sm font-bold truncate">{lang.label}</div>
                      <div className={`text-[10px] mt-0.5 truncate ${active ? 'opacity-75' : 'opacity-60'}`}>
                        {lang.sub}
                      </div>
                    </div>
                    {active && <Check className="w-4 h-4 shrink-0 mt-0.5" />}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Step 2: 3+ Favorite Artists */}
        {step === 2 && (
          <div className="flex-1 overflow-y-auto space-y-4 pr-1">
            <p className={`text-xs sm:text-sm ${isDark ? 'text-zinc-400' : 'text-zinc-600'}`}>
              Pick at least <strong>3 singers</strong> (or add any artist below) to power your Spotlight & Up Next.
            </p>

            {/* Quick Search + Custom Add */}
            <form onSubmit={handleAddCustomArtist} className="flex gap-2">
              <div className="relative flex-1">
                <Search className={`w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 ${
                  isDark ? 'text-zinc-500' : 'text-zinc-400'
                }`} />
                <input
                  type="text"
                  value={artistSearch}
                  onChange={(e) => setArtistSearch(e.target.value)}
                  placeholder="Search or type any singer..."
                  className={`w-full pl-10 pr-3 py-2.5 rounded-2xl border text-xs sm:text-sm focus:outline-none ${
                    isDark
                      ? 'bg-zinc-900 border-zinc-800 text-white placeholder-zinc-500 focus:border-zinc-600'
                      : 'bg-zinc-100 border-zinc-200 text-zinc-950 placeholder-zinc-400 focus:border-zinc-400'
                  }`}
                />
              </div>
              {artistSearch.trim().length >= 2 && (
                <button
                  type="submit"
                  className={`px-3.5 py-2.5 rounded-2xl text-xs font-bold flex items-center gap-1 shrink-0 ${
                    isDark ? 'bg-white text-black' : 'bg-black text-white'
                  }`}
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add</span>
                </button>
              )}
            </form>

            {/* Dynamic Artist Cards */}
            <div className="flex flex-wrap gap-2">
              {suggestedArtists.map((artistName) => {
                const active = selectedArtists.includes(artistName);
                const initials = artistName
                  .split(' ')
                  .map((w) => w[0])
                  .join('')
                  .slice(0, 2)
                  .toUpperCase();
                return (
                  <button
                    key={artistName}
                    type="button"
                    onClick={() => toggleArtist(artistName)}
                    className={`pl-2 pr-3.5 py-2 rounded-full border text-xs font-bold flex items-center gap-2 transition-all active:scale-95 ${
                      active
                        ? isDark
                          ? 'bg-white text-black border-white shadow-md'
                          : 'bg-black text-white border-black shadow-md'
                        : isDark
                          ? 'bg-zinc-900/80 border-white/10 text-zinc-200 hover:border-white/25'
                          : 'bg-zinc-100 border-zinc-200 text-zinc-800 hover:border-zinc-300'
                    }`}
                  >
                    <span className={`w-6 h-6 rounded-full text-[10px] font-black flex items-center justify-center ${
                      active
                        ? isDark ? 'bg-black text-white' : 'bg-white text-black'
                        : isDark ? 'bg-zinc-800 text-zinc-300' : 'bg-zinc-200 text-zinc-700'
                    }`}>
                      {active ? <Check className="w-3.5 h-3.5" /> : initials}
                    </span>
                    <span>{artistName}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Footer Actions */}
        <div className={`pt-3 border-t flex items-center justify-between gap-3 shrink-0 ${
          isDark ? 'border-white/10' : 'border-zinc-200'
        }`}>
          {step === 1 ? (
            <>
              <span className={`text-xs ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>
                {selectedLanguages.length} selected
              </span>
              <button
                type="button"
                disabled={selectedLanguages.length === 0}
                onClick={() => setStep(2)}
                className={`px-5 py-3 rounded-2xl text-xs font-bold flex items-center gap-1.5 transition-all disabled:opacity-40 ${
                  isDark ? 'bg-white text-black' : 'bg-black text-white'
                }`}
              >
                <span>Next: Pick Artists</span>
                <ChevronRight className="w-4 h-4" />
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => setStep(1)}
                className={`px-4 py-3 rounded-2xl text-xs font-semibold flex items-center gap-1 border ${
                  isDark ? 'border-zinc-800 text-zinc-300 hover:bg-zinc-900' : 'border-zinc-200 text-zinc-700 hover:bg-zinc-100'
                }`}
              >
                <ChevronLeft className="w-4 h-4" />
                <span>Back</span>
              </button>

              <button
                type="button"
                disabled={selectedArtists.length < 3}
                onClick={handleFinish}
                className={`px-5 py-3 rounded-2xl text-xs font-bold flex items-center gap-1.5 transition-all disabled:opacity-40 ${
                  isDark ? 'bg-white text-black' : 'bg-black text-white'
                }`}
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>
                  {selectedArtists.length < 3
                    ? `Pick ${3 - selectedArtists.length} more`
                    : 'Build My Feed'}
                </span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
