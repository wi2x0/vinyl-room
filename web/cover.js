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

// The back of the sleeve: what is playing, and how far along it is.
const isRTL = s => /\p{Script=Arabic}|\p{Script=Hebrew}/u.test(s), clock = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
export function drawBack(pal, now, cover, at, length) {
  const c = make(640), g = c.getContext('2d'), M = 44, W = 640 - 2 * M, rtl = isRTL(now.title || ''), ink = '#241a14';
  const L = pal.main[0] * .3 + pal.main[1] * .59 + pal.main[2] * .11, tint = `rgb(${pal.main.map(v => Math.round(L > 130 ? v * 130 / L : v))})`;
  g.fillStyle = '#e4d8c0'; g.fillRect(0, 0, 640, 640); g.fillStyle = tint; g.fillRect(0, 0, 640, 18);
  g.imageSmoothingQuality = 'high'; g.drawImage(cover, rtl ? 640 - M - 168 : M, 58, 168, 168); g.fillStyle = ink;
  const x = rtl ? 640 - M : M, side = rtl ? 640 - M - 192 : M + 192;
  const line = (s, px, y, weight, font, alpha, at = x, w = W) => {
    g.direction = isRTL(s) ? 'rtl' : 'ltr'; g.textAlign = rtl ? 'right' : 'left'; g.globalAlpha = alpha;
    do g.font = `${weight} ${px}px ${font}`; while (g.measureText(s).width > w && --px > 22);
    while (s.length > 3 && g.measureText(s).width > w) s = s.slice(0, -2).trimEnd() + '\u2026'; g.fillText(s, at, y);
  };
  line('SIDE A', 22, 80, 600, SANS, .9, side, W - 192); line('33\u2153 RPM', 22, 110, 500, SANS, .6, side, W - 192); line(now.album || '', 27, 220, 400, SERIF, .85, side, W - 192);
  g.globalAlpha = .35; g.fillRect(M, 262, W, 2);
  let rows, px = 66, fits; do {                                      // as large as it goes: two rows, or three small ones
    px -= 2; g.font = `400 ${px}px ${SERIF}`; rows = [''];
    for (const w of (now.title || 'Vinyl Room').split(/\s+/)) { const k = rows.length - 1, t = rows[k] ? rows[k] + ' ' + w : w; if (rows[k] && g.measureText(t).width > W) rows.push(w); else rows[k] = t; }
    fits = rows.length <= (px > 46 ? 2 : 3) && rows.every(r => g.measureText(r).width <= W);
  } while (!fits && px > 30);
  if (rows.length > 3) rows = [rows[0], rows[1], rows.slice(2).join(' ')];
  const gap = px * 1.1; rows.forEach((r, i) => line(r, px, 280 + px + i * gap, 400, SERIF, 1)); line(now.artist || '', 32, 280 + px + (rows.length - 1) * gap + 54, 500, SANS, .75);
  const p = length > 0 ? Math.min(1, at / length) : 0; g.globalAlpha = .25; g.fillRect(M, 556, W, 5); g.globalAlpha = 1; g.fillStyle = tint; g.fillRect(M, 556, W * p, 5); g.beginPath(); g.arc(M + W * p, 558.5, 10, 0, 7); g.fill();
  g.fillStyle = ink; g.globalAlpha = .75; g.direction = 'ltr'; g.font = `500 24px ${SANS}`; g.textAlign = 'left'; g.fillText(clock(at), M, 604); if (length > 0) { g.textAlign = 'right'; g.fillText(clock(length), 640 - M, 604); }
  g.globalAlpha = 1; return c;
}

export function drawFallbackCover(title, artist = '') {
  let h = 7; for (const ch of title + artist) h = (h * 31 + ch.codePointAt(0)) >>> 0; const rnd = () => ((h = (h * 1664525 + 1013904223) >>> 0) / 4294967296);
  const sets = [['#e9d9bd', '#c8452b', '#1f2a33', '#e39a3b'], ['#17313a', '#e6a34a', '#e9dcc3', '#b5452f'], ['#d9c7a6', '#2f5d56', '#d8662f', '#20201e'], ['#2a1f2b', '#d96a4a', '#efd9b4', '#6c7f86']], p = sets[Math.floor(rnd() * 4)];
  const c = make(640), g = c.getContext('2d'); g.fillStyle = p[0]; g.fillRect(0, 0, 640, 640);
  const cx = 200 + rnd() * 240, cy = 210 + rnd() * 90, R = 150 + rnd() * 50; g.fillStyle = p[1]; g.beginPath(); g.arc(cx, cy, R, 0, 7); g.fill();
  for (let i = 0; i < 6; i++) { g.fillStyle = p[i % 2 ? 2 : 3]; g.beginPath(); const y = 330 + i * 34; g.moveTo(0, y + 30); for (let x = 0; x <= 640; x += 16) g.lineTo(x, y + Math.sin(x * .008 + i * .7 + rnd() * .02) * (26 - i * 2)); g.lineTo(640, 640); g.lineTo(0, 640); g.fill(); }
  g.fillStyle = p[0]; g.fillRect(0, 548, 640, 92); g.fillStyle = p[0] < '#5' ? '#f1e4cb' : '#1c1815'; let px = 40; do g.font = `600 ${px}px ${SERIF}`; while (g.measureText(title).width > 580 && --px > 18); g.fillText(title, 30, 592); g.font = `500 20px ${SANS}`; g.globalAlpha = .75; g.fillText(artist, 30, 620); return c;
}
