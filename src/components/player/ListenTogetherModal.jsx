import React, { useState } from 'react';
import { X, Users, Copy, Check, LogOut, Radio } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext';

export default function ListenTogetherModal({
  isOpen,
  onClose,
  roomCode,
  onCreateRoom,
  onJoinRoom,
  onLeaveRoom,
  isSyncing,
  showToast
}) {
  const { isDark } = useTheme();
  const [joinInput, setJoinInput] = useState('');
  const [copied, setCopied] = useState(false);

  if (!isOpen) return null;

  const shareUrl = roomCode && typeof window !== 'undefined'
    ? `${window.location.origin}/?room=${roomCode}`
    : '';

  const handleCopyInvite = async () => {
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      if (showToast) showToast('Room invite link copied!');
      setTimeout(() => setCopied(false), 2000);
    } catch (_) {
      if (showToast) showToast(`Share code: ${roomCode}`);
    }
  };

  const handleJoinSubmit = (e) => {
    e.preventDefault();
    const code = joinInput.trim();
    if (!/^\d{4}$/.test(code)) {
      if (showToast) showToast('Enter a valid 4-digit room code');
      return;
    }
    onJoinRoom(code);
    setJoinInput('');
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-in fade-in duration-200">
      <div className="absolute inset-0" onClick={onClose} />

      <div className={`relative w-full max-w-md border rounded-3xl p-5 sm:p-6 shadow-2xl z-10 space-y-5 ${
        isDark ? 'bg-zinc-950 border-zinc-800 text-white' : 'bg-white border-zinc-200 text-zinc-950'
      }`}>
        <div className={`flex items-center justify-between pb-3 border-b ${isDark ? 'border-zinc-800' : 'border-zinc-200'}`}>
          <div className="flex items-center gap-3">
            <div className={`w-10 h-10 rounded-xl border flex items-center justify-center ${
              isDark ? 'bg-zinc-900 border-zinc-800 text-white' : 'bg-zinc-100 border-zinc-200 text-black'
            }`}>
              <Users className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold">Listen Together</h3>
              <p className={`text-xs ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>
                Real-time playback sync with a friend
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className={`p-2 rounded-full ${isDark ? 'hover:bg-zinc-900 text-zinc-400 hover:text-white' : 'hover:bg-zinc-100 text-zinc-600'}`}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {roomCode ? (
          <div className="space-y-4">
            <div className={`p-4 rounded-2xl border text-center space-y-2 ${
              isDark ? 'bg-zinc-900/70 border-zinc-800' : 'bg-zinc-100 border-zinc-200'
            }`}>
              <div className="flex items-center justify-center gap-1.5 text-[11px] font-bold uppercase tracking-widest text-emerald-500">
                <Radio className="w-3.5 h-3.5 animate-pulse" />
                <span>Live Sync Active</span>
              </div>
              <div className="text-4xl font-black font-mono tracking-[0.25em]">{roomCode}</div>
              <p className={`text-xs ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>
                Share this 4-digit code or invite link so both devices stay on the same beat.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                onClick={handleCopyInvite}
                className={`py-3 px-4 rounded-2xl font-bold text-xs flex items-center justify-center gap-2 transition-transform active:scale-95 ${
                  isDark ? 'bg-white text-black' : 'bg-black text-white'
                }`}
              >
                {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                <span>{copied ? 'Link Copied' : 'Copy Invite Link'}</span>
              </button>

              <button
                onClick={onLeaveRoom}
                className={`py-3 px-4 rounded-2xl border font-bold text-xs flex items-center justify-center gap-2 transition-colors ${
                  isDark ? 'border-zinc-800 text-rose-400 hover:bg-rose-500/10' : 'border-zinc-300 text-rose-600 hover:bg-rose-50'
                }`}
              >
                <LogOut className="w-4 h-4" />
                <span>Leave Room</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <button
              onClick={onCreateRoom}
              disabled={isSyncing}
              className={`w-full py-3.5 px-4 rounded-2xl font-bold text-sm flex items-center justify-center gap-2 shadow-lg transition-transform active:scale-95 ${
                isDark ? 'bg-white text-black hover:bg-zinc-200' : 'bg-black text-white hover:bg-zinc-800'
              }`}
            >
              <Users className="w-4 h-4" />
              <span>{isSyncing ? 'Creating Room...' : 'Create 4-Digit Sync Room'}</span>
            </button>

            <div className="relative flex items-center py-1">
              <div className={`flex-grow border-t ${isDark ? 'border-zinc-800' : 'border-zinc-200'}`} />
              <span className={`px-3 text-[11px] font-mono uppercase ${isDark ? 'text-zinc-500' : 'text-zinc-400'}`}>or join a friend</span>
              <div className={`flex-grow border-t ${isDark ? 'border-zinc-800' : 'border-zinc-200'}`} />
            </div>

            <form onSubmit={handleJoinSubmit} className="flex gap-2">
              <input
                type="text"
                inputMode="numeric"
                maxLength={4}
                value={joinInput}
                onChange={(e) => setJoinInput(e.target.value.replace(/\D/g, '').slice(0, 4))}
                placeholder="4-digit code (e.g. 4829)"
                className={`flex-1 px-4 py-3 rounded-2xl border text-sm font-mono text-center tracking-widest focus:outline-none ${
                  isDark
                    ? 'bg-zinc-900 border-zinc-800 text-white placeholder-zinc-500 focus:border-zinc-600'
                    : 'bg-zinc-100 border-zinc-200 text-black placeholder-zinc-400 focus:border-zinc-400'
                }`}
              />
              <button
                type="submit"
                disabled={isSyncing || joinInput.length !== 4}
                className={`px-5 py-3 rounded-2xl font-bold text-xs transition-all disabled:opacity-40 ${
                  isDark ? 'bg-zinc-800 hover:bg-zinc-700 text-white' : 'bg-zinc-200 hover:bg-zinc-300 text-black'
                }`}
              >
                Join
              </button>
            </form>
          </div>
        )}
      </div>
    </div>
  );
}
