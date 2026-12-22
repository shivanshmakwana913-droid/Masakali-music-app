import React, { useState, useEffect } from 'react';
import { X, Heart, Copy, Check, ShieldCheck, Smartphone, Award, Coffee, Zap, Crown } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext';
import MasakaliLogo from '../common/MasakaliLogo';

export const UPI_ID = 'shivanshmakwana913@okaxis';
const SUPPORTER_KEY = 'masakali_supporter_badge';
const SUPPORT_TOAST_AT_KEY = 'masakali_support_toast_at';
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

export function maybeTriggerSupportToast(showToast) {
  if (typeof window === 'undefined' || typeof showToast !== 'function') return;
  try {
    if (localStorage.getItem(SUPPORTER_KEY) === 'true') return;
    const lastAt = Number(localStorage.getItem(SUPPORT_TOAST_AT_KEY) || 0);
    if (lastAt > 0 && Date.now() - lastAt < SEVEN_DAYS_MS) return;
    localStorage.setItem(SUPPORT_TOAST_AT_KEY, String(Date.now()));
    showToast('Enjoying ad-free music? Support solo dev Shivansh');
  } catch (_) {}
}

const PRESET_AMOUNTS = [
  { value: '20', label: '₹20', sub: 'Chai', Icon: Coffee },
  { value: '50', label: '₹50', sub: 'Server Boost', Icon: Zap },
  { value: '100', label: '₹100', sub: 'Patron', Icon: Crown }
];

export default function SupportDevModal({ isOpen, onClose, showToast }) {
  const { isDark } = useTheme();
  const [copied, setCopied] = useState(false);
  const [selectedAmount, setSelectedAmount] = useState('50');
  const [customAmount, setCustomAmount] = useState('');
  const [isSupporter, setIsSupporter] = useState(() => {
    try {
      return localStorage.getItem(SUPPORTER_KEY) === 'true';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    const sync = () => {
      try {
        setIsSupporter(localStorage.getItem(SUPPORTER_KEY) === 'true');
      } catch (_) {}
    };
    window.addEventListener('masakali-supporter-updated', sync);
    return () => window.removeEventListener('masakali-supporter-updated', sync);
  }, []);

  if (!isOpen) return null;

  const activeAmount = Math.max(1, parseInt(customAmount || selectedAmount, 10) || 50);
  const upiUri = `upi://pay?pa=${UPI_ID}&pn=Shivansh%20Makwana&am=${activeAmount}&cu=INR`;
  const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=200x200&margin=6&data=${encodeURIComponent(upiUri)}`;

  const handleCopyUPI = async () => {
    try {
      await navigator.clipboard.writeText(UPI_ID);
      setCopied(true);
      if (showToast) showToast('UPI ID copied to clipboard!');
      setTimeout(() => setCopied(false), 2500);
    } catch (_) {
      if (showToast) showToast('Failed to copy UPI ID');
    }
  };

  const handleToggleSupporter = () => {
    const next = !isSupporter;
    setIsSupporter(next);
    try {
      localStorage.setItem(SUPPORTER_KEY, next ? 'true' : 'false');
      window.dispatchEvent(new Event('masakali-supporter-updated'));
    } catch (_) {}
    if (showToast) {
      showToast(next ? 'Thank you! Supporter Badge unlocked' : 'Supporter Badge hidden');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-backdrop-fade">
      <div className="absolute inset-0" onClick={onClose} />

      <div
        className={`relative w-full max-w-md max-h-[90vh] overflow-y-auto overscroll-contain border rounded-3xl shadow-2xl p-5 sm:p-6 z-10 space-y-4 transition-colors duration-200 animate-modal-pop ${
          isDark ? 'bg-[#0E0E10] border-zinc-800 text-white' : 'bg-white border-zinc-200 text-zinc-950'
        }`}
      >
        {/* Header */}
        <div className="flex items-start justify-between">
          <div className="flex items-center gap-3">
            <MasakaliLogo className="w-10 h-10 rounded-2xl object-contain bg-black border border-zinc-800 shrink-0" />
            <div>
              <h3 className="text-base sm:text-lg font-bold tracking-tight">
                Keep Masakali Flying Free
              </h3>
              <p className={`text-xs ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>
                Solo-built in India • ₹0 Ad Revenue
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className={`p-1.5 rounded-full transition-colors ${
              isDark ? 'hover:bg-zinc-800 text-zinc-400 hover:text-white' : 'hover:bg-zinc-100 text-zinc-500 hover:text-black'
            }`}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Solo-Builder Story */}
        <div
          className={`p-3.5 rounded-2xl border text-xs leading-relaxed ${
            isDark ? 'bg-zinc-900/60 border-zinc-800 text-zinc-300' : 'bg-zinc-50 border-zinc-200 text-zinc-700'
          }`}
        >
          Built solo in India with ₹0 ad revenue so you can enjoy ad-free music, Audio Studio, and Ringtone Cutting forever. Keeping fast servers alive 24/7 takes real monthly server costs—if Masakali made your day better, fuel the next update!
        </div>

        {/* Amount Selector Chips + Custom Input */}
        <div className="space-y-2">
          <label className={`text-[11px] font-semibold block ${isDark ? 'text-zinc-400' : 'text-zinc-600'}`}>
            Choose Support Amount (INR):
          </label>
          <div className="grid grid-cols-3 gap-2">
            {PRESET_AMOUNTS.map((item) => {
              const active = !customAmount && selectedAmount === item.value;
              const ItemIcon = item.Icon;
              return (
                <button
                  key={item.value}
                  onClick={() => {
                    setSelectedAmount(item.value);
                    setCustomAmount('');
                  }}
                  className={`py-2 px-2 rounded-xl border text-center tap-scale transition-all ${
                    active
                      ? isDark
                        ? 'bg-white text-black border-white shadow-sm'
                        : 'bg-black text-white border-black shadow-sm'
                      : isDark
                        ? 'bg-zinc-900 border-zinc-800 text-zinc-300 hover:bg-zinc-800'
                        : 'bg-zinc-100 border-zinc-200 text-zinc-700 hover:bg-zinc-200'
                  }`}
                >
                  <div className="text-xs font-bold inline-flex items-center justify-center gap-1">
                    <ItemIcon className="w-3.5 h-3.5 shrink-0" />
                    <span>{item.label}</span>
                  </div>
                  <div className={`text-[10px] ${active ? 'opacity-80' : 'opacity-60'}`}>{item.sub}</div>
                </button>
              );
            })}
          </div>

          <div className="relative">
            <span className={`absolute left-3 top-1/2 -translate-y-1/2 text-xs font-bold ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>
              ₹
            </span>
            <input
              type="number"
              min="1"
              max="50000"
              inputMode="numeric"
              value={customAmount}
              onChange={(e) => setCustomAmount(e.target.value.replace(/[^0-9]/g, ''))}
              placeholder="Or enter custom ₹ amount"
              className={`w-full pl-7 pr-3 py-2 rounded-xl text-xs font-semibold border outline-none transition-colors ${
                isDark
                  ? 'bg-zinc-900 border-zinc-800 text-white placeholder-zinc-500 focus:border-white'
                  : 'bg-zinc-50 border-zinc-200 text-zinc-950 placeholder-zinc-400 focus:border-black'
              }`}
            />
          </div>
        </div>

        {/* Scannable Dynamic Amount UPI QR Code */}
        <div className="flex flex-col items-center gap-2 py-1">
          <div className="bg-white p-3 rounded-2xl border border-zinc-200 shadow-sm">
            <img
              src={qrUrl}
              alt={`Scan to pay ₹${activeAmount} to ${UPI_ID}`}
              className="w-36 h-36 sm:w-40 sm:h-40 object-contain"
              loading="lazy"
            />
          </div>
          <span className={`text-[11px] font-medium ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>
            Scan with GPay, PhonePe, Paytm, or BHIM for ₹{activeAmount}
          </span>
        </div>

        {/* Direct Mobile UPI Launch + Copy UPI ID */}
        <div className="space-y-2.5">
          <a
            href={upiUri}
            className={`w-full py-3 px-4 rounded-2xl text-xs sm:text-sm font-bold flex items-center justify-center gap-2 transition-all active:scale-95 shadow-md ${
              isDark ? 'bg-white text-black hover:bg-zinc-200' : 'bg-black text-white hover:bg-zinc-800'
            }`}
          >
            <Smartphone className="w-4 h-4" />
            <span>Pay ₹{activeAmount} Now via UPI App</span>
          </a>

          <div
            className={`p-3 rounded-2xl border flex items-center justify-between gap-3 ${
              isDark ? 'bg-zinc-900/80 border-zinc-800' : 'bg-zinc-50 border-zinc-200'
            }`}
          >
            <div className="min-w-0 flex-1">
              <span className={`text-[10px] font-medium block uppercase tracking-wider ${isDark ? 'text-zinc-500' : 'text-zinc-400'}`}>
                UPI ID
              </span>
              <span className="font-mono text-xs sm:text-sm font-bold select-all truncate block">
                {UPI_ID}
              </span>
            </div>

            <button
              onClick={handleCopyUPI}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 border transition-all active:scale-95 shrink-0 ${
                copied
                  ? 'bg-emerald-500 text-white border-emerald-500'
                  : isDark
                    ? 'bg-zinc-800 text-white border-zinc-700 hover:bg-zinc-700'
                    : 'bg-white text-black border-zinc-300 hover:bg-zinc-100'
              }`}
            >
              {copied ? <Check className="w-3.5 h-3.5 stroke-[3]" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'Copied!' : 'Copy UPI ID'}</span>
            </button>
          </div>

          {/* I Supported Toggle -> Unlocks Supporter Badge */}
          <button
            onClick={handleToggleSupporter}
            className={`w-full py-2.5 px-4 rounded-xl text-xs font-bold border flex items-center justify-center gap-2 transition-all ${
              isSupporter
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-400'
                : isDark
                  ? 'bg-zinc-900 border-zinc-800 text-zinc-300 hover:border-zinc-700'
                  : 'bg-zinc-50 border-zinc-200 text-zinc-700 hover:border-zinc-300'
            }`}
          >
            {isSupporter ? <Award className="w-4 h-4 text-emerald-400" /> : <Heart className="w-4 h-4" />}
            <span>{isSupporter ? 'Supporter Badge Active (Tap to toggle)' : 'I Supported — Unlock Supporter Badge'}</span>
          </button>
        </div>

        <div className={`pt-2 border-t text-[11px] flex items-center justify-center gap-1.5 ${isDark ? 'border-zinc-800/80 text-zinc-500' : 'border-zinc-200 text-zinc-400'}`}>
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
          <span>Direct zero-commission UPI transfer • 100% Safe</span>
        </div>
      </div>
    </div>
  );
}
