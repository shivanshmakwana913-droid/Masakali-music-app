// AS Music - Zero-Dependency Native IndexedDB Offline Music Cache
const DB_NAME = 'as_music_offline_db';
const DB_VERSION = 1;
const STORE_NAME = 'cached_tracks';
const MAX_LRU_TRACKS = 35;
const activeBlobUrls = new Map();

function getOrCreateBlobUrl(id, blob) {
  if (!blob) return null;
  if (activeBlobUrls.has(id)) return activeBlobUrls.get(id);
  const url = URL.createObjectURL(blob);
  activeBlobUrls.set(id, url);
  return url;
}

export function revokeOfflineBlobUrl(trackId) {
  if (!trackId) return;
  const url = activeBlobUrls.get(trackId);
  if (url) {
    try { URL.revokeObjectURL(url); } catch (_) {}
    activeBlobUrls.delete(trackId);
  }
}

function openDB() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) {
      reject(new Error('IndexedDB not supported in this browser'));
      return;
    }

    const request = window.indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/**
 * Save track audio stream and lyrics to IndexedDB for 100% offline playback
 */
export async function saveTrackOffline(track, audioUrl) {
  try {
    const urlToFetch = audioUrl || track.directAudioUrl || track.audioUrl;
    let audioBlob = null;

    // Fetch audio blob only when a valid audio URL is available (never fetch undefined/HTML pages)
    if (urlToFetch) {
      try {
        const response = await fetch(urlToFetch);
        const ct = response.headers.get('content-type') || '';
        if (response.ok && !/text\/html/i.test(ct)) {
          audioBlob = await response.blob();
        }
      } catch (err) {
        console.warn('Could not fetch binary audio blob for offline, saving metadata only:', err);
      }
    }

    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);

      const record = {
        id: track.id,
        title: track.title,
        artist: track.artist,
        album: track.album,
        duration: track.duration,
        durationFormatted: track.durationFormatted,
        cover: track.cover,
        genre: track.genre,
        tags: track.tags || [],
        lyrics: track.lyrics || [],
        audioBlob: audioBlob,
        savedAt: Date.now()
      };

      const putRequest = store.put(record);
      putRequest.onsuccess = () => {
        // LRU Disk Cache Eviction: keep latest MAX_LRU_TRACKS by savedAt
        try {
          const allReq = store.getAll();
          allReq.onsuccess = () => {
            const items = allReq.result || [];
            if (items.length > MAX_LRU_TRACKS) {
              items.sort((a, b) => (a.savedAt || 0) - (b.savedAt || 0));
              const toDelete = items.slice(0, items.length - MAX_LRU_TRACKS);
              for (const old of toDelete) {
                if (old?.id && old.id !== track.id) store.delete(old.id);
              }
            }
          };
        } catch (_) {}
        resolve(true);
      };
      putRequest.onerror = () => reject(putRequest.error);
    });
  } catch (error) {
    console.error('saveTrackOffline error:', error);
    return false;
  }
}

/**
 * Retrieve cached offline track record by ID
 */
export async function getOfflineTrack(trackId) {
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(trackId);

      req.onsuccess = () => {
        const record = req.result;
        if (!record) {
          resolve(null);
          return;
        }

        // Reuse cached object URL per track ID to prevent Blob memory leaks
        const localAudioUrl = record.audioBlob ? getOrCreateBlobUrl(record.id, record.audioBlob) : null;

        resolve({
          ...record,
          audioUrl: localAudioUrl || record.audioUrl,
          isOfflineSaved: true
        });
      };
      req.onerror = () => reject(req.error);
    });
  } catch (error) {
    console.error('getOfflineTrack error:', error);
    return null;
  }
}

/**
 * Retrieve all offline cached tracks
 */
export async function getAllOfflineTracks() {
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();

      req.onsuccess = () => {
        const results = req.result || [];
        const mapped = results.map((record) => {
          const localAudioUrl = record.audioBlob ? getOrCreateBlobUrl(record.id, record.audioBlob) : null;
          return {
            ...record,
            audioUrl: localAudioUrl || record.audioUrl,
            isOfflineSaved: true
          };
        });
        resolve(mapped);
      };
      req.onerror = () => reject(req.error);
    });
  } catch (error) {
    console.error('getAllOfflineTracks error:', error);
    return [];
  }
}

/**
 * Remove track from IndexedDB
 */
export async function removeOfflineTrack(trackId) {
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.delete(trackId);

      req.onsuccess = () => {
        for (const id of activeBlobUrls.keys()) {
          revokeOfflineBlobUrl(id);
        }
        resolve(true);
      };
      req.onerror = () => reject(req.error);
    });
  } catch (error) {
    console.error('removeOfflineTrack error:', error);
    return false;
  }
}

/**
 * Check if a track is cached offline
 */
export async function isTrackOffline(trackId) {
  try {
    const db = await openDB();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getKey(trackId);

      req.onsuccess = () => resolve(req.result !== undefined);
      req.onerror = () => resolve(false);
    });
  } catch {
    return false;
  }
}

/**
 * Clear all cached offline tracks from IndexedDB
 */
export async function clearOfflineDatabase() {
  try {
    const db = await openDB();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.clear();
      req.onsuccess = () => {
        for (const id of activeBlobUrls.keys()) {
          revokeOfflineBlobUrl(id);
        }
        resolve(true);
      };
      req.onerror = () => resolve(false);
    });
  } catch {
    return false;
  }
}
