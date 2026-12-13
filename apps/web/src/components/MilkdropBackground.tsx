import { useEffect, useRef } from 'react';
import { MilkdropRenderer, PixelScale, average, drawFallback, initialPixelScale, type Bands } from './Visualizer';

export interface MilkdropBackgroundProps {
  getAnalyser: () => AnalyserNode | null;
  /** Stop drawing while the full-screen visualizer is open. */
  paused: boolean;
}

/**
 * The same MilkDrop renderer as the visualizer, drawn behind the app shell.
 * It runs at a lower resolution and is dimmed by CSS, so text stays readable.
 */
export function MilkdropBackground({ getAnalyser, paused }: MilkdropBackgroundProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let renderer: MilkdropRenderer | null = null;
    try {
      renderer = new MilkdropRenderer(canvas, getAnalyser);
    } catch {
      renderer = null;
    }

    const scale = new PixelScale(initialPixelScale());
    const resize = (): void => {
      const rect = canvas.getBoundingClientRect();
      const size = scale.canvasSize(rect.width, rect.height);
      canvas.width = size.width;
      canvas.height = size.height;
      if (renderer) {
        try {
          renderer.resize(canvas.width, canvas.height);
        } catch {
          renderer?.dispose();
          renderer = null;
        }
      }
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);

    const smoothed: Bands = { bass: 0, mid: 0, treble: 0, level: 0 };
    let spectrum: Uint8Array | null = null;
    let spectrumFor: AnalyserNode | null = null;
    let lastSignal = 0;
    let frame = 0;

    const loop = (now: number): void => {
      frame = requestAnimationFrame(loop);
      if (pausedRef.current || document.visibilityState === 'hidden') return;

      const time = now / 1000;
      const analyser = getAnalyser();
      let bass = 0;
      let mid = 0;
      let treble = 0;
      let level = 0;

      if (analyser && analyser !== spectrumFor) {
        spectrumFor = analyser;
        spectrum = new Uint8Array(analyser.frequencyBinCount);
      }

      if (analyser && spectrum) {
        analyser.getByteFrequencyData(spectrum as Uint8Array<ArrayBuffer>);
        bass = average(spectrum, 1, 8) / 255;
        mid = average(spectrum, 8, 60) / 255;
        treble = average(spectrum, 60, 240) / 255;
        level = Math.max(bass, mid * 0.9, treble * 0.8);
      }

      if (level > 0.02) lastSignal = now;
      if (now - lastSignal > 1500) {
        // A synthetic kick keeps the presets moving when nothing plays.
        const pulse = Math.max(0, Math.sin(time * Math.PI * 4)) ** 6;
        bass = 0.22 + 0.46 * pulse;
        mid = 0.18 + 0.16 * Math.sin(time * 2.7 + 1.3) ** 2;
        treble = 0.14 + 0.14 * Math.sin(time * 4.1 + 2.1) ** 2;
        level = 0.24 + 0.1 * Math.sin(time * 1.3) ** 2;
      }

      smoothed.bass += (bass - smoothed.bass) * 0.16;
      smoothed.mid += (mid - smoothed.mid) * 0.16;
      smoothed.treble += (treble - smoothed.treble) * 0.18;
      smoothed.level += (level - smoothed.level) * 0.15;

      const hue = (0.58 + time * 0.03 + smoothed.bass * 0.05) % 1;
      const drawStart = performance.now();
      if (renderer) renderer.frame(time, smoothed, hue);
      else drawFallback(canvas, time, smoothed, hue);
      if (scale.sample(performance.now() - drawStart, now)) resize();
    };
    frame = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      renderer?.dispose();
    };
  }, [getAnalyser]);

  return (
    <div className="milkdrop-bg" aria-hidden="true">
      <canvas className="milkdrop-bg-canvas" ref={canvasRef} />
    </div>
  );
}
