// Time-synced lyrics from LRCLIB (lrclib.net): free, no account. Only the song title, artist, album and length are sent.
import { demoLyrics } from './demo.js';

const cache = new Map();
const clean = s => s
  .replace(/\s*[([](feat|ft|with|prod)\.?\s[^)\]]*[)\]]/gi, '')
  .replace(/\s+-\s+.*(remaster|version|edit|mix|mono|stereo|live|single|bonus).*$/i, '')
  .replace(/\s*[([][^)\]]*(remaster|version|deluxe|edit)[^)\]]*[)\]]/gi, '').trim();

function parse(lrc) {
  const out = [];
  for (const row of lrc.split(/\r?\n/)) {
    const tags = [...row.matchAll(/\[(\d+):(\d+(?:[.:]\d+)?)\]/g)]; if (!tags.length) continue;
    const text = row.replace(/\[[^\]]*\]/g, '').replace(/<[^>]*>/g, '').trim();
    for (const t of tags) { const at = +t[1] * 60 + parseFloat(t[2].replace(':', '.')); if (text || at > 0) out.push({ t: at, text }); }   // some use 0:00 for "no idea"
  }
  const shift = +(lrc.match(/^\[offset:\s*([+-]?\d+)\s*\]/mi)?.[1] || 0) / 1000; if (shift) for (const l of out) l.t = Math.max(0, l.t - shift);
  out.sort((a, b) => a.t - b.t);
  return out.length > 1 ? out : null;
}

// Another version of a song has other timings, so the length has to match. fade is Spotify's crossfade, which it leaves out of the length.
export const fullLength = n => n.dur > 0 ? n.dur + Math.max(0, n.fade || 0) : 0;
export function pickVersion(list, n) {
  const full = fullLength(n), timed = list.filter(x => x.syncedLyrics); if (!full) return timed[0];
  const near = to => timed.filter(x => Math.abs(x.duration - to) < 3).sort((a, b) => Math.abs(a.duration - to) - Math.abs(b.duration - to));
  if (!(n.fade < 0)) return near(full)[0];
  // crossfade not known yet: it can be up to 12 s, so take the length most people have
  const could = timed.filter(x => x.duration > n.dur - 2 && x.duration < n.dur + 13), votes = x => could.filter(y => Math.abs(y.duration - x.duration) <= 1).length;
  return could.sort((a, b) => votes(b) - votes(a) || a.duration - b.duration)[0];
}

// Several people timed the same song, and some did it badly. Even the site's own exact match can be one of those, so take the
// version that the others agree with most. Copies of one version count for something, but not as much as separate ones.
const same = s => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
export function mostAgreed(list) {
  const ids = new Set(), all = [];
  for (const x of list) {
    if (ids.has(x.id)) continue; ids.add(x.id);
    const lines = parse(x.syncedLyrics); if (!lines) continue;
    const print = lines.map(l => Math.round(l.t * 10)).join(), twin = all.find(a => a.print === print); if (twin) { twin.copies++; continue; }
    const at = new Map(); for (const l of lines) { const k = same(l.text); if (k.length > 5) at.set(k, [...at.get(k) || [], l.t]); }
    all.push({ x, print, at, copies: 1, n: lines.filter(l => l.text).length });
  }
  const most = Math.max(...all.map(a => a.n)); let best = null;
  for (const a of all) {
    let sum = 0, weight = 0;
    for (const b of all) {
      const w = 1 + Math.log2(b.copies); let d = 0, n = 0;
      for (const [k, t] of a.at) { const u = b.at.get(k); if (u?.length === t.length) t.forEach((v, i) => { d += Math.min(Math.abs(v - u[i]), 2); n++; }); }
      if (a === b) weight += w; else if (n >= 5) { sum += w * d / n; weight += w; }
    }
    a.off = sum / weight + (a.n < most * .6 ? 2 : 0); if (!best || a.off < best.off - .02) best = a;
  }
  return best?.x;
}
// null: this song has no timed lyrics. undefined: could not ask, try again.
export async function findLyrics(n, demo) {
  if (demo) return demoLyrics;
  const full = fullLength(n), key = `${n.title}|${n.artist}|${Math.round(full)}|${n.fade < 0}`; if (cache.has(key)) return cache.get(key);
  const artist = n.artist.split(/,|;| & | feat\.? /i)[0].trim(), title = clean(n.title); if (!title || !artist) return null;
  const get = async (path, q) => { const r = await fetch(`https://lrclib.net/api/${path}?${new URLSearchParams(q)}`, { signal: AbortSignal.timeout(12000), referrerPolicy: 'no-referrer' }); if (!r.ok && r.status !== 404 && r.status !== 400) throw new Error('busy'); return r.ok ? r.json() : null; };
  let found = null;
  try {
    const exact = full && n.album && !(n.fade < 0) ? get('get', { track_name: n.title, artist_name: n.artist, album_name: n.album, duration: Math.round(full) }) : null;
    const [some, first] = await Promise.all([get('search', { track_name: title, artist_name: artist }), exact]), list = some || [];
    found = first?.syncedLyrics ? first : pickVersion(list, n);
    if (found) found = mostAgreed([found, ...list.filter(x => x.syncedLyrics && Math.abs(x.duration - (full && !(n.fade < 0) ? full : found.duration)) < 3)]) || found;
  } catch { return undefined; }
  const lines = found?.syncedLyrics ? parse(found.syncedLyrics) : null;
  cache.set(key, lines); if (cache.size > 60) cache.delete(cache.keys().next().value);
  return lines;
}
