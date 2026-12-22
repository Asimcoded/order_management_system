'use client';

import { useCallback, useRef, useState } from 'react';

/**
 * A two-note chime. Browsers only allow sound after a tap, so it starts off: `toggle` must be
 * called from a click, and `play` does nothing until then.
 */
export function useChime(): {
  on: boolean;
  toggle: () => void;
  play: () => void;
  /** Switches sound on without playing; for the first tap on a screen that should always chime */
  unlock: () => void;
} {
  const audio = useRef<AudioContext | null>(null);
  const [on, setOn] = useState(false);

  const play = useCallback(() => {
    const ctx = audio.current;
    if (!ctx || ctx.state !== 'running') return;
    [0, 0.18].forEach((delay, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = i ? 1046 : 784;
      gain.gain.setValueAtTime(0.25, ctx.currentTime + delay);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + delay + 0.35);
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + delay);
      osc.stop(ctx.currentTime + delay + 0.4);
    });
  }, []);

  const toggle = useCallback(() => {
    if (on) void audio.current?.suspend();
    else {
      audio.current ??= new AudioContext();
      void audio.current.resume().then(play);
    }
    setOn(!on);
  }, [on, play]);

  const unlock = useCallback(() => {
    audio.current ??= new AudioContext();
    void audio.current.resume();
    setOn(true);
  }, []);

  return { on, toggle, play, unlock };
}
