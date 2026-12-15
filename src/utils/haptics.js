/**
 * Trigger a subtle 10ms tactile micro-haptic pulse on supported mobile devices.
 */
export function triggerHaptic(ms = 10) {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(ms);
    }
  } catch (_) {}
}
