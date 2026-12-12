import { useEffect, useRef } from "react";

// A static field of fine filaments, drawn once at double resolution. This is
// the monitor's artwork, deliberately separate from the measured usage charts.
export function MonitorArt() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx) return;
    const width = 800, height = 300;
    ctx.setTransform(2, 0, 0, 2, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.globalCompositeOperation = "lighter";
    const light = ctx.createLinearGradient(0, 0, width, 0);
    light.addColorStop(0, "#13667a");
    light.addColorStop(0.34, "#19c898");
    light.addColorStop(0.58, "#59eaca");
    light.addColorStop(0.79, "#3b92e3");
    light.addColorStop(1, "#876de7");
    ctx.strokeStyle = light;
    ctx.fillStyle = light;
    for (let strand = 0; strand < 94; strand++) {
      const t = strand / 93;
      ctx.beginPath();
      for (let x = 0; x <= width; x += 2) {
        const phase = x / width;
        const amplitude = 36 + 59 * phase;
        const y = 173 - 51 * phase + (t - 0.5) * 54
          + amplitude * Math.sin(phase * 8.8 + t * 2.8 - 0.9)
          + 27 * Math.sin(phase * 15.2 - t * 2.4 + 0.6);
        ctx.lineTo(x, y);
        if (x % 10 === 0 && strand % 3 === 0) {
          ctx.globalAlpha = 0.52;
          ctx.fillRect(x, y, 1.1, 1.1);
        }
      }
      ctx.globalAlpha = 0.11 + 0.4 * Math.pow(1 - t, 5);
      ctx.lineWidth = 0.8;
      ctx.stroke();
    }
    for (let strand = 0; strand < 42; strand++) {
      const t = strand / 41;
      ctx.beginPath();
      for (let x = 0; x <= width; x += 2) {
        const phase = x / width;
        ctx.lineTo(x, 176 + 64 * Math.sin(phase * 9 - t * 1.7 + 1.04)
          + 28 * Math.sin(phase * 4.3 + t * 3.5) + t * 44);
      }
      ctx.globalAlpha = 0.08 + 0.17 * t;
      ctx.lineWidth = 0.75;
      ctx.stroke();
    }
  }, []);
  return <canvas ref={canvas} className="monitor-art" width={1600} height={600} aria-hidden="true" />;
}
