// Preview without music: open http://localhost:47813/?demo  (add &pause, &hour=14, &song=1, &nolyrics)
import { drawFallbackCover } from './cover.js';
const songs = [
  { title: 'Kitchen Light', artist: 'The Late Trams', album: 'Last Stop, Harbour Street', dur: 96 },
  { title: 'Paper Boats', artist: 'Mina Orchard', album: 'Low Tide Letters', dur: 96 },
];
export const demoLyrics = [
  [2, 'You left the kitchen light on'], [6.5, 'so I took the long way home'], [11, 'every window on the harbour'], [15.5, 'had a radio of its own'],
  [20.5, ''], [24, 'Put the needle where it wants to go'], [29, 'let the kettle find its tune'], [33.5, 'we were never good at leaving'], [38, 'and the last tram left at noon'],
  [44, 'Stay for one more side'], [49, 'stay for one more side'], [55, 'the rain can keep the hour'], [60, 'and the lamp can keep the light'],
].map(([t, text]) => ({ t, text }));
let t0 = performance.now(), covers = [], vol = 60;
export function demoDo(what) {
  if (what === 'toggle') window.demoPaused = !(window.demoPaused ?? new URLSearchParams(location.search).has('pause'));
  else if (what === 'next' || what === 'prev') { window.demoSong = ((window.demoSong ?? 0) + (what === 'next' ? 1 : songs.length - 1)) % songs.length; t0 = performance.now(); }
  else if (what.startsWith('vol&to=')) vol = +what.slice(7);
}
export function demoNow(q) {
  const i = window.demoSong ?? +(q.get('song') || 0), s = songs[i % songs.length]; covers[i] ??= drawFallbackCover(s.title, s.artist);
  const paused = window.demoPaused ?? q.has('pause'); if (paused) t0 += 700;
  return { ...s, app: 'demo', art: 'demo' + i, cover: covers[i], playing: !paused, pos: (+(q.get('at') || 0) + (performance.now() - t0) / 1000) % s.dur, vol, lyrics: !q.has('nolyrics'), covered: false };
}
