/**
 * The table and paper textures, painted once per page load (module cache) on small canvases.
 *
 * Review fix: the sketch's procedural wood was too busy (cathedral figure, dense pores, high contrast).
 * This is the same oiled oak, calmer: narrow lightness range per plank, soft long grain, few pores and a
 * faint figure only, so the prints and the clock read first.
 */

let woodUrl: string | null | undefined;
let fibreUrl: string | null | undefined;

function mulberry32(a: number) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function woodTexture(): string | null {
  if (woodUrl !== undefined) return woodUrl;
  try {
    const cw = 1280;
    const ch = 800;
    const c = Object.assign(document.createElement("canvas"), { width: cw, height: ch });
    const x = c.getContext("2d");
    if (!x) return (woodUrl = null);
    const rnd = mulberry32(11);
    let y0 = 0;
    while (y0 < ch) {
      const ph = Math.min(ch - y0, 190 + rnd() * 70);
      const hue = 27 + rnd() * 3;
      const sat = 33 + rnd() * 5;
      const lig = 37 + rnd() * 3.5;
      const gr = x.createLinearGradient(0, y0, cw, y0 + ph);
      gr.addColorStop(0, `hsl(${hue},${sat}%,${lig - 1}%)`);
      gr.addColorStop(0.45, `hsl(${hue + 1},${sat + 2}%,${lig + 1.5}%)`);
      gr.addColorStop(1, `hsl(${hue},${sat}%,${lig - 2}%)`);
      x.save();
      x.beginPath();
      x.rect(0, y0, cw, ph);
      x.clip();
      x.fillStyle = gr;
      x.fillRect(0, y0, cw, ph);
      const xc = rnd() * cw;
      const sig = 200 + rnd() * 300;
      const mid = y0 + ph * (0.3 + rnd() * 0.4);
      const line = (y: number, amp: number, fq: number, phs: number, bump: number) => {
        x.beginPath();
        for (let px = -10; px <= cw + 10; px += 14) {
          const g = Math.exp(-((px - xc) ** 2) / (2 * sig * sig));
          const yy = y + Math.sin(px * fq + phs) * amp + Math.sin(px * fq * 3.3 + phs) * amp * 0.3 - bump * g * 0.5;
          if (px < 0) x.moveTo(px, yy);
          else x.lineTo(px, yy);
        }
        x.stroke();
      };
      // broad, soft colour streaks
      for (let k = 0; k < 10; k++) {
        x.strokeStyle = rnd() < 0.5 ? `hsla(${hue + 3},${sat + 6}%,${lig + 9}%,.045)` : `hsla(${hue - 3},${sat + 4}%,${lig - 9}%,.05)`;
        x.lineWidth = 8 + rnd() * 20;
        line(y0 + rnd() * ph, 2 + rnd() * 3, 0.001 + rnd() * 0.0015, rnd() * 6.28, (rnd() - 0.5) * 20);
      }
      // fine long grain, low contrast
      for (let k = 0; k < 90; k++) {
        const y = y0 - 20 + rnd() * (ph + 40);
        x.strokeStyle = `hsla(${hue - 4},${sat + 8}%,${lig - 11 - rnd() * 7}%,${(0.035 + rnd() * 0.08).toFixed(3)})`;
        x.lineWidth = 0.5 + rnd() * 1.3;
        line(y, 1 + rnd() * 2.5, 0.0012 + rnd() * 0.0025, rnd() * 6.28, (y - mid) * (0.35 + rnd() * 0.3) * (rnd() < 0.7 ? 1 : 0));
      }
      // a few pores
      for (let band = 0; band < 3; band++) {
        const by = y0 + rnd() * ph;
        const bh = 6 + rnd() * 18;
        x.fillStyle = `hsla(${hue - 5},40%,${lig - 18}%,${(0.1 + rnd() * 0.08).toFixed(2)})`;
        for (let k = 0; k < 110; k++) x.fillRect(rnd() * cw, by + (rnd() - 0.5) * bh, 3 + rnd() * 7, 0.8);
      }
      // a faint figure on some planks
      if (rnd() < 0.45) {
        const dir = rnd() < 0.5 ? 1 : -1;
        const tip0 = cw * (0.25 + rnd() * 0.5);
        const L = 30 + rnd() * 30;
        for (let j = 1; j <= 7; j++) {
          const hj = j * 9;
          x.strokeStyle = `hsla(${hue - 5},${sat + 8}%,${lig - 13}%,${(0.05 + rnd() * 0.05).toFixed(3)})`;
          x.lineWidth = 1 + rnd() * 1.6;
          x.beginPath();
          for (let u = -hj * 3; u <= hj * 3; u += 3) {
            const xx = tip0 + dir * j * L - (dir * (u * u)) / (hj * hj) * (cw * 0.16);
            const yy = mid + u * 0.3;
            if (u === -hj * 3) x.moveTo(xx, yy);
            else x.lineTo(xx, yy);
          }
          x.stroke();
        }
      }
      x.restore();
      // soft plank joint
      x.fillStyle = "rgba(38,18,6,.42)";
      x.fillRect(0, y0, cw, 2);
      x.fillStyle = "rgba(255,226,190,.07)";
      x.fillRect(0, y0 + 2, cw, 1.2);
      y0 += ph;
    }
    // grain-direction noise (rows drift slowly), lighter than the sketch's
    const id = x.getImageData(0, 0, cw, ch);
    const d = id.data;
    for (let yy = 0; yy < ch; yy++) {
      const a = (rnd() - 0.5) * 6;
      const b = (rnd() - 0.5) * 6;
      const ph2 = rnd() * 6.28;
      const f = 0.002 + rnd() * 0.005;
      for (let xx = 0; xx < cw; xx++) {
        const i = (yy * cw + xx) * 4;
        const n = a + b * Math.sin(xx * f + ph2) + (rnd() - 0.5) * 3;
        d[i] = d[i]! + n;
        d[i + 1] = d[i + 1]! + n * 0.9;
        d[i + 2] = d[i + 2]! + n * 0.78;
      }
    }
    x.putImageData(id, 0, 0);
    woodUrl = c.toDataURL("image/jpeg", 0.86);
  } catch {
    woodUrl = null;
  }
  return woodUrl;
}

/** A small tile of paper fibre (static PNG; cheaper to raster than an SVG turbulence per print layer). */
export function fibreTexture(): string | null {
  if (fibreUrl !== undefined) return fibreUrl;
  try {
    const n = 128;
    const c = Object.assign(document.createElement("canvas"), { width: n, height: n });
    const x = c.getContext("2d");
    if (!x) return (fibreUrl = null);
    const rnd = mulberry32(7);
    const img = x.createImageData(n, n);
    for (let i = 0; i < n * n; i++) {
      const v = rnd() * 0.6 + rnd() * 0.4;
      img.data.set([107, 86, 64, Math.round(255 * Math.max(0, (v - 0.42) * 0.16))], i * 4);
    }
    x.putImageData(img, 0, 0);
    // a few short fibres
    x.strokeStyle = "rgba(120,96,70,.08)";
    x.lineWidth = 0.6;
    for (let k = 0; k < 40; k++) {
      const px = rnd() * n;
      const py = rnd() * n;
      const a = rnd() * Math.PI;
      x.beginPath();
      x.moveTo(px, py);
      x.lineTo(px + Math.cos(a) * 6, py + Math.sin(a) * 6);
      x.stroke();
    }
    fibreUrl = c.toDataURL("image/png");
  } catch {
    fibreUrl = null;
  }
  return fibreUrl;
}
