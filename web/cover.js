// Cover art: loading, colour picking, the paper label, and a printed cover for songs that have none.
const make = (w, h = w) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
const SANS = '"Segoe UI Variable Display", "Segoe UI", sans-serif', SERIF = '"Sitka Display", Georgia, serif';

export async function readCover(url, app = '') {
  const r = await fetch(url); if (!r.ok) throw new Error('no cover');
  const bmp = await createImageBitmap(await r.blob()); let { width: w, height: h } = bmp, x = 0, y = 0, s = Math.min(w, h);
  if (/spotify/i.test(app) && w === 300 && h === 300) {
    // Spotify pads its Windows thumbnail and prints its logo underneath; keep only the picture.
    const t = make(w, h).getContext('2d', { willReadFrequently: true }); t.drawImage(bmp, 0, 0); const d = t.getImageData(4, 0, 22, 230).data; let flat = true;
    for (let i = 4; i < d.length && flat; i += 4) for (let c = 0; c < 4; c++) if (Math.abs(d[i + c] - d[c]) > 6) flat = false;
    if (flat) { x = 34; y = 1; s = 233; }
  }
  if (!x) { x = (w - s) / 2; y = (h - s) / 2; }
  const c = make(640), g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(bmp, x, y, s, s, 0, 0, 640, 640); return c;
}

const lin = v => Math.pow(v / 255, 2.2);
export function palette(cv) {
  const t = make(40), g = t.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high'; g.drawImage(cv, 0, 0, 40, 40); const d = g.getImageData(0, 0, 40, 40).data;
  const bins = Array.from({ length: 18 }, () => [0, 0, 0, 0]); let mean = [0, 0, 0];
  for (let i = 0; i < d.length; i += 4) {
    const [r, gr, b] = [d[i], d[i + 1], d[i + 2]], mx = Math.max(r, gr, b), mn = Math.min(r, gr, b), c = mx - mn; mean = mean.map((m, k) => m + d[i + k] / 1600); if (c < 18) continue;
    let h = mx === r ? ((gr - b) / c + 6) % 6 : mx === gr ? (b - r) / c + 2 : (r - gr) / c + 4; const w = (c / 255) ** 1.4 * (.3 + mx / 255), o = bins[Math.floor(h * 3) % 18]; o[0] += r * w; o[1] += gr * w; o[2] += b * w; o[3] += w;
  }
  const best = bins.reduce((a, b) => b[3] > a[3] ? b : a); let main = best[3] > 6 ? best.slice(0, 3).map(v => v / best[3]) : null;
  // glow: same hue, pushed bright; a grey cover keeps the room's own amber
  let glow = [1, .47, .20]; if (main) { const l = main.map(lin), mx = Math.max(...l); glow = l.map(v => Math.pow(v / mx, 1.25) * .95 + .05); const lum = glow[0] * .3 + glow[1] * .6 + glow[2] * .1; glow = glow.map(v => v * Math.min(1.5, .52 / lum)); }
  return { main: main || (mean[0] + mean[1] + mean[2] > 380 ? [64, 58, 52] : [214, 200, 178]), glow };
}

export function drawLabel(pal, now) {
  const c = make(512), g = c.getContext('2d'), [r, gr, b] = pal.main, L = (r * .3 + gr * .59 + b * .11) / 255, ink = L > .5 ? '#1b1512' : '#f6ead6';
  g.fillStyle = `rgb(${r},${gr},${b})`; g.fillRect(0, 0, 512, 512); g.fillStyle = ink; g.strokeStyle = ink;
  g.globalAlpha = .9; g.fillRect(0, 262, 512, 3); g.globalAlpha = .5; g.lineWidth = 2; g.beginPath(); g.arc(256, 256, 240, 0, 7); g.stroke(); g.globalAlpha = 1; g.textAlign = 'center';
  const fit = (s, px, w, f) => { do g.font = `${f[0]} ${px}px ${f[1]}`; while (g.measureText(s).width > w && --px > 15); while (s.length > 3 && g.measureText(s).width > w) s = s.slice(0, -2).trimEnd() + '\u2026'; return s; };
  g.fillText(fit(now.title || 'Vinyl Room', 50, 390, [600, SERIF]), 256, 186); g.globalAlpha = .85; g.fillText(fit(now.artist || 'Side A', 30, 360, [500, SANS]), 256, 340);
  g.font = `600 21px ${SANS}`; g.fillText('SIDE A', 118, 246); g.fillText('33\u2153', 398, 246); g.font = `500 17px ${SANS}`; g.globalAlpha = .6; g.fillText('VINYL ROOM', 256, 420); return c;
}

export function drawFallbackCover(title, artist = '') {
  let h = 7; for (const ch of title + artist) h = (h * 31 + ch.codePointAt(0)) >>> 0; const rnd = () => ((h = (h * 1664525 + 1013904223) >>> 0) / 4294967296);
  const sets = [['#e9d9bd', '#c8452b', '#1f2a33', '#e39a3b'], ['#17313a', '#e6a34a', '#e9dcc3', '#b5452f'], ['#d9c7a6', '#2f5d56', '#d8662f', '#20201e'], ['#2a1f2b', '#d96a4a', '#efd9b4', '#6c7f86']], p = sets[Math.floor(rnd() * 4)];
  const c = make(640), g = c.getContext('2d'); g.fillStyle = p[0]; g.fillRect(0, 0, 640, 640);
  const cx = 200 + rnd() * 240, cy = 210 + rnd() * 90, R = 150 + rnd() * 50; g.fillStyle = p[1]; g.beginPath(); g.arc(cx, cy, R, 0, 7); g.fill();
  for (let i = 0; i < 6; i++) { g.fillStyle = p[i % 2 ? 2 : 3]; g.beginPath(); const y = 330 + i * 34; g.moveTo(0, y + 30); for (let x = 0; x <= 640; x += 16) g.lineTo(x, y + Math.sin(x * .008 + i * .7 + rnd() * .02) * (26 - i * 2)); g.lineTo(640, 640); g.lineTo(0, 640); g.fill(); }
  g.fillStyle = p[0]; g.fillRect(0, 548, 640, 92); g.fillStyle = p[0] < '#5' ? '#f1e4cb' : '#1c1815'; let px = 40; do g.font = `600 ${px}px ${SERIF}`; while (g.measureText(title).width > 580 && --px > 18); g.fillText(title, 30, 592); g.font = `500 20px ${SANS}`; g.globalAlpha = .75; g.fillText(artist, 30, 620); return c;
}
