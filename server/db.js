// MongoDB (Mongoose) connection & schemas for Masakali MERN backend
// Gracefully falls back to in-memory storage when MONGODB_URI is not configured.
import mongoose from 'mongoose';

let mongoConnected = false;

const userLibrarySchema = new mongoose.Schema(
  {
    syncKey: { type: String, required: true, unique: true, index: true, trim: true },
    likedTracks: { type: Array, default: [] },
    customPlaylists: { type: Array, default: [] },
    listeningHistory: { type: Array, default: [] },
    userTaste: { type: mongoose.Schema.Types.Mixed, default: null },
    stats: { type: mongoose.Schema.Types.Mixed, default: null },
    updatedAt: { type: Date, default: Date.now }
  },
  { versionKey: false }
);

export const UserLibrary =
  mongoose.models.UserLibrary || mongoose.model('UserLibrary', userLibrarySchema);

// Anonymous Collaborative Filtering Co-Play Graph: Song A -> Song B transitions
const songTransitionSchema = new mongoose.Schema(
  {
    fromTrackId: { type: String, required: true, index: true },
    toTrackId: { type: String, required: true },
    toTrackMeta: { type: mongoose.Schema.Types.Mixed, default: null },
    playCount: { type: Number, default: 0 },
    completeCount: { type: Number, default: 0 },
    skipCount: { type: Number, default: 0 },
    updatedAt: { type: Date, default: Date.now }
  },
  { versionKey: false }
);
songTransitionSchema.index({ fromTrackId: 1, toTrackId: 1 }, { unique: true });

export const SongTransition =
  mongoose.models.SongTransition || mongoose.model('SongTransition', songTransitionSchema);

export async function connectMongo() {
  const uri = process.env.MONGODB_URI || process.env.MONGO_URL || '';
  if (!uri) {
    console.log('[MongoDB] MONGODB_URI not set — running with in-memory fallback store');
    return false;
  }
  try {
    await mongoose.connect(uri, {
      serverSelectionTimeoutMS: 5000
    });
    mongoConnected = true;
    console.log('[MongoDB] Connected successfully');
    return true;
  } catch (err) {
    mongoConnected = false;
    console.warn('[MongoDB] Connection failed, using in-memory fallback:', err.message);
    return false;
  }
}

export function isMongoConnected() {
  return mongoConnected && mongoose.connection.readyState === 1;
}
