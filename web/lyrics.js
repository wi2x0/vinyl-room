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
    for (const t of tags) out.push({ t: +t[1] * 60 + parseFloat(t[2].replace(':', '.')), text });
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

// null: this song has no timed lyrics. undefined: could not ask, try again.
export async function findLyrics(n, demo) {
  if (demo) return demoLyrics;
  const full = fullLength(n), key = `${n.title}|${n.artist}|${Math.round(full)}|${n.fade < 0}`; if (cache.has(key)) return cache.get(key);
  const artist = n.artist.split(/,|;| & | feat\.? /i)[0].trim(), title = clean(n.title); if (!title || !artist) return null;
  const get = async (path, q) => { const r = await fetch(`https://lrclib.net/api/${path}?${new URLSearchParams(q)}`, { signal: AbortSignal.timeout(12000), referrerPolicy: 'no-referrer' }); return r.ok ? r.json() : null; };
  let found = null;
  try {
    if (full && n.album && !(n.fade < 0)) found = await get('get', { track_name: n.title, artist_name: n.artist, album_name: n.album, duration: Math.round(full) });
    if (!found?.syncedLyrics) found = pickVersion(await get('search', { track_name: title, artist_name: artist }) || [], n);
  } catch { return undefined; }
  const lines = found?.syncedLyrics ? parse(found.syncedLyrics) : null;
  cache.set(key, lines); if (cache.size > 60) cache.delete(cache.keys().next().value);
  return lines;
}
