'use client';

import { Alert } from '@brewops/ui';
import jsQR from 'jsqr';
import { useEffect, useRef, useState } from 'react';

const SCAN_EVERY_MS = 150;

/** Reads a QR code with the device's camera and calls `onScan` once with its text. */
export function QrScanner({ onScan }: { onScan: (text: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(onScan);
  useEffect(() => {
    latest.current = onScan;
  });

  useEffect(() => {
    let stopped = false;
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { willReadFrequently: true })!;

    const scan = () => {
      const v = video.current;
      if (stopped || !v) return;
      if (v.videoWidth) {
        // 640 px wide is plenty for a receipt QR and keeps slow tablets responsive
        const scale = Math.min(1, 640 / v.videoWidth);
        canvas.width = Math.round(v.videoWidth * scale);
        canvas.height = Math.round(v.videoHeight * scale);
        context.drawImage(v, 0, 0, canvas.width, canvas.height);
        const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
        const text = jsQR(data, width, height, { inversionAttempts: 'dontInvert' })?.data;
        if (text) {
          stopped = true;
          latest.current(text);
          return;
        }
      }
      timer = setTimeout(scan, SCAN_EVERY_MS);
    };

    const start = async () => {
      try {
        if (!navigator.mediaDevices) throw new Error('no camera API');
        const got = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment' },
        });
        if (stopped || !video.current) return got.getTracks().forEach((t) => t.stop());
        stream = got;
        video.current.srcObject = got;
        await video.current.play();
        scan();
      } catch {
        if (!stopped) {
          setError('The camera can’t be used. Allow it in the browser, or type the code instead.');
        }
      }
    };
    void start();
    return () => {
      stopped = true;
      clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  if (error) return <Alert>{error}</Alert>;
  return (
    <video
      ref={video}
      muted
      playsInline
      aria-label="Camera view"
      className="aspect-square w-full rounded-xl bg-black object-cover"
    />
  );
}
