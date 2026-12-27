// Masakali Search Coverage Regression Test Suite
// Run with: node scripts/search-regression.mjs
import songsHandler from '../api/search/songs.js';
import { rankOfficialTracks } from '../src/services/ytEngine.js';

const TEST_CASES = [
  { category: 'Target Case', query: 'Meri Banogi Kya Ritviz', expect: /meri banogi kya/i },
  { category: 'Target Case', query: 'Meri Banogi Kya', expect: /meri banogi kya/i },
  { category: 'Target Case', query: 'Meri Banogi Kya Rito Riba', expect: /meri banogi kya/i },
  { category: 'Popular Hindi', query: 'Tum Hi Ho', expect: /tum hi ho/i },
  { category: 'Popular Hindi', query: 'Kesariya', expect: /kesariya/i },
  { category: 'Independent Indian', query: 'Alag Aasmaan Anuv Jain', expect: /alag aasmaan/i },
  { category: 'Independent Indian', query: 'Liggi Ritviz', expect: /liggi/i },
  { category: 'Less Popular Indie', query: 'Kasoor Prateek Kuhad', expect: /kasoor/i },
  { category: 'English Popular', query: 'Blinding Lights', expect: /blinding lights/i },
  { category: 'English Popular', query: 'Shape of You', expect: /shape of you/i },
  { category: 'Hindi / Devanagari', query: 'केसरिया', expect: /kesariya|केसरिया/i },
  { category: 'Roman Hindi Alt', query: 'chana mereya', expect: /channa mereya/i },
  { category: 'Roman Hindi Alt', query: 'dil ibadat', expect: /dil ibaadat/i },
  { category: 'Noise Words', query: 'Kesariya official full song video', expect: /kesariya/i },
  { category: 'Partial Title', query: 'agar tum saath', expect: /agar tum saath/i },
  { category: 'Artist Search', query: 'Ritviz', expect: /ritviz/i },
  { category: 'Artist Search', query: 'Anuv Jain', expect: /anuv jain/i },
  { category: 'Punctuation', query: 'Meri-Banogi! Kya?', expect: /meri banogi kya/i }
];

async function runSongsApi(q, limit = 20, page = 1) {
  return new Promise((resolve) => {
    const res = {
      setHeader() {},
      status(code) { this.code = code; return this; },
      json(data) { resolve({ code: this.code, data }); },
      end() { resolve({ code: this.code }); }
    };
    songsHandler({ method: 'GET', query: { q, limit: String(limit), page: String(page) } }, res);
  });
}

let passed = 0;
let failed = 0;

for (const tc of TEST_CASES) {
  const { code, data } = await runSongsApi(tc.query);
  const rawTracks = Array.isArray(data?.tracks) ? data.tracks : [];
  const ranked = rankOfficialTracks(rawTracks, tc.query);
  const found = ranked.some((t) => tc.expect.test(`${t.title} ${t.artist}`));
  const top = ranked[0] ? `${ranked[0].title} — ${ranked[0].artist}` : 'NONE';
  const reason = found ? 'OK' : (rawTracks.length === 0 ? `HTTP ${code}: 0 results` : 'Expected track missing from results');

  if (found) passed += 1;
  else failed += 1;

  console.log(`${found ? 'PASS' : 'FAIL'} | ${tc.category.padEnd(19)} | q="${tc.query}" | count=${rawTracks.length} | top="${top}" | ${reason}`);
}

console.log(`\nSummary: ${passed}/${TEST_CASES.length} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
