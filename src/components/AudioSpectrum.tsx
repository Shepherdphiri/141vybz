import React, { useEffect, useRef } from 'react';

interface AudioSpectrumProps {
  getFrequencyData: () => Uint8Array;
  active: boolean;
  height?: number;
}

export const AudioSpectrum: React.FC<AudioSpectrumProps> = ({
  getFrequencyData,
  active,
  height = 84,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const getFrequencyDataRef = useRef(getFrequencyData);
  getFrequencyDataRef.current = getFrequencyData;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    const barCount = 48;

    const render = () => {
      const dpr = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      const targetW = Math.max(1, Math.floor(rect.width * dpr));
      const targetH = Math.max(1, Math.floor(height * dpr));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const data = active ? getFrequencyDataRef.current() : new Uint8Array(0);
      const isDark = document.documentElement.classList.contains('dark');
      const w = canvas.width;
      const h = canvas.height;
      const gap = Math.max(2 * dpr, w * 0.008);
      const barWidth = Math.max(2 * dpr, (w - gap * (barCount - 1)) / barCount);

      for (let i = 0; i < barCount; i++) {
        const binIndex =
          data.length > 0
            ? Math.min(data.length - 1, Math.floor((i / barCount) * (data.length * 0.72)))
            : 0;
        const val = data.length > 0 ? data[binIndex] / 255 : 0;
        const minBar = 3 * dpr;
        const barH = Math.max(minBar, val * (h - 8 * dpr));
        const x = i * (barWidth + gap);
        const y = h - barH;

        ctx.fillStyle =
          val > 0.55
            ? '#F59E0B'
            : val > 0.16
            ? isDark
              ? 'rgba(244, 244, 245, 0.85)'
              : 'rgba(24, 24, 27, 0.8)'
            : isDark
            ? 'rgba(161, 161, 170, 0.25)'
            : 'rgba(113, 113, 122, 0.28)';

        ctx.beginPath();
        ctx.roundRect(x, y, barWidth, barH, Math.min(barWidth / 2, 3 * dpr));
        ctx.fill();
      }

      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafId);
  }, [active, height]);

  return (
    <canvas
      ref={canvasRef}
      style={{ height: `${height}px` }}
      className="w-full block"
      aria-label="Real-time audio frequency spectrum"
    />
  );
};
