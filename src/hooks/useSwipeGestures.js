import { useRef, useState } from 'react';

/**
 * Lightweight 60fps one-thumb touch swipe gesture hook.
 * Supports onSwipeUp, onSwipeDown, onSwipeLeft, onSwipeRight and optional live drag offset.
 */
export function useSwipeGestures({
  onSwipeUp,
  onSwipeDown,
  onSwipeLeft,
  onSwipeRight,
  threshold = 48,
  trackAxis = null // 'x' | 'y' | null
} = {}) {
  const startX = useRef(null);
  const startY = useRef(null);
  const [offset, setOffset] = useState({ x: 0, y: 0 });

  const onTouchStart = (e) => {
    const t = e.touches?.[0];
    if (!t) return;
    startX.current = t.clientX;
    startY.current = t.clientY;
    if (trackAxis) setOffset({ x: 0, y: 0 });
  };

  const onTouchMove = (e) => {
    if (!trackAxis || startX.current === null || startY.current === null) return;
    const t = e.touches?.[0];
    if (!t) return;
    const dx = t.clientX - startX.current;
    const dy = t.clientY - startY.current;
    if (trackAxis === 'x' && Math.abs(dx) > Math.abs(dy)) {
      setOffset({ x: Math.max(-110, Math.min(110, dx)), y: 0 });
    } else if (trackAxis === 'y' && Math.abs(dy) > Math.abs(dx)) {
      setOffset({ x: 0, y: Math.max(-110, Math.min(110, dy)) });
    }
  };

  const onTouchEnd = (e) => {
    if (startX.current === null || startY.current === null) return;
    const t = e.changedTouches?.[0];
    if (!t) return;
    const dx = t.clientX - startX.current;
    const dy = t.clientY - startY.current;
    startX.current = null;
    startY.current = null;
    if (trackAxis) setOffset({ x: 0, y: 0 });

    if (Math.abs(dx) > Math.abs(dy)) {
      if (dx <= -threshold && onSwipeLeft) onSwipeLeft();
      else if (dx >= threshold && onSwipeRight) onSwipeRight();
    } else {
      if (dy <= -threshold && onSwipeUp) onSwipeUp();
      else if (dy >= threshold && onSwipeDown) onSwipeDown();
    }
  };

  return {
    offset,
    handlers: {
      onTouchStart,
      onTouchMove,
      onTouchEnd
    }
  };
}
