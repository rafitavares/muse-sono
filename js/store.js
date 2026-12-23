// Armazenamento local (IndexedDB). Nada sai do aparelho.
import { FAST_HZ, NF, NS, NE, EPOCH } from './signals.js';
export const MIN = 60;
let dbp;
const wrap = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });

function db() {
  return dbp ??= new Promise((ok, no) => {
    const r = indexedDB.open('muse-sono', 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('nights', { keyPath: 'id' });
      r.result.createObjectStore('chunks', { keyPath: ['night', 'm'] });
      r.result.createObjectStore('clips', { keyPath: ['night', 't'] });
      r.result.createObjectStore('kv');
    };
    r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
  });
}
async function tx(store, mode, fn) {
  const t = (await db()).transaction(store, mode);
  const done = new Promise((ok, no) => { t.oncomplete = ok; t.onerror = t.onabort = () => no(t.error); });
  const out = await fn(t.objectStore(store));
  await done;
  return out;
}
const range = id => IDBKeyRange.bound([id, -1], [id, Infinity]);
export const put = (s, v) => tx(s, 'readwrite', o => wrap(o.put(v)));
export const get = (s, k) => tx(s, 'readonly', o => wrap(o.get(k)));
export const getKV = async (k, d) => (await get('kv', k)) ?? d;
export const setKV = (k, v) => tx('kv', 'readwrite', o => wrap(o.put(v, k)));
export const nights = async () => (await tx('nights', 'readonly', o => wrap(o.getAll()))).sort((a, b) => b.start - a.start);
export const chunks = id => tx('chunks', 'readonly', o => wrap(o.getAll(range(id))));
export const clips = id => tx('clips', 'readonly', o => wrap(o.getAll(range(id))));
export async function removeNight(id) {
  await tx('nights', 'readwrite', o => wrap(o.delete(id)));
  for (const s of ['chunks', 'clips']) await tx(s, 'readwrite', o => wrap(o.delete(range(id))));
}

const newChunk = (night, m) => ({
  night, m, events: [],
  fast: new Float32Array(MIN * FAST_HZ * NF).fill(NaN), slow: new Float32Array(MIN * NS).fill(NaN),
  ep: new Float32Array(MIN / EPOCH * NE).fill(NaN),
});

/** Acumula a noite em blocos de 1 minuto e grava a cada 15 s: uma queda perde no máximo isso. */
export class NightWriter {
  constructor(night) { this.id = night.id; this.start = night.start; this.kind = night.kind || 730; this.map = new Map(); this.busy = false; }
  async resume() { for (const c of (await chunks(this.id)).slice(-2)) this.map.set(c.m, { c, n: new Uint16Array(c.fast.length), dirty: false }); }
  at(t) {
    const m = Math.floor((t - this.start) / MIN);
    if (m < 0) return null;
    let e = this.map.get(m);
    if (!e) this.map.set(m, e = { c: newChunk(this.id, m), n: new Uint16Array(MIN * FAST_HZ * NF) });
    e.dirty = true;
    return e;
  }
  fast(t, col, v) {
    const e = this.at(t); if (!e) return;
    const i = Math.floor((t - this.start - e.c.m * MIN) * FAST_HZ) * NF + col, k = ++e.n[i];
    e.c.fast[i] = k === 1 ? v : e.c.fast[i] + (v - e.c.fast[i]) / k;
  }
  slow(t, row) { const e = this.at(t); if (e) e.c.slow.set(row, Math.floor(t - this.start - e.c.m * MIN) * NS); }
  epoch(i, f) { const e = this.at(this.start + i * EPOCH + 1); if (e) e.c.ep.set(f, (i % (MIN / EPOCH)) * NE); }
  event(ev) { this.at(this.start + ev.t)?.c.events.push(ev); }
  async flush() {
    if (this.busy) return;
    this.busy = true;
    try {
      const last = Math.max(-1, ...this.map.keys());
      for (const [m, e] of [...this.map]) {
        if (e.dirty) { e.dirty = false; try { await put('chunks', e.c); } catch (err) { e.dirty = true; throw err; } }
        if (m < last - 2) this.map.delete(m);
      }
    } finally { this.busy = false; }
  }
}

/** Junta os blocos em vetores contínuos. */
export function assemble(list, start) {
  const M = list.length ? list[list.length - 1].m + 1 : 0;
  const d = {
    start, seconds: M * MIN, fast: new Float32Array(M * MIN * FAST_HZ * NF).fill(NaN),
    slow: new Float32Array(M * MIN * NS).fill(NaN), ep: new Float32Array(M * MIN / EPOCH * NE).fill(NaN), events: [],
  };
  for (const c of list) {
    d.fast.set(c.fast, c.m * MIN * FAST_HZ * NF); d.slow.set(c.slow, c.m * MIN * NS); d.ep.set(c.ep, c.m * MIN / EPOCH * NE);
    d.events.push(...c.events);
  }
  d.events.sort((a, b) => a.t - b.t);
  return d;
}

// ---------- Backup ----------
const b64 = buf => { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768)); return btoa(s); };
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0)).buffer;

export async function exportNight(id) {
  const night = await get('nights', id);
  const parts = [`{"app":"muse-sono","v":1,"night":${JSON.stringify(night)},"chunks":[`];
  (await chunks(id)).forEach((c, i) => parts.push((i ? ',' : '') + JSON.stringify({ m: c.m, events: c.events, fast: b64(c.fast.buffer), slow: b64(c.slow.buffer), ep: b64(c.ep.buffer) })));
  parts.push('],"clips":[');
  (await clips(id)).forEach((c, i) => parts.push((i ? ',' : '') + JSON.stringify({ ...c, pcm: b64(c.pcm.buffer) })));
  parts.push(']}');
  return new Blob(parts, { type: 'application/json' });
}
function parseBackup(text) {
  const j = JSON.parse(text);
  if (j.app !== 'muse-sono' || !Array.isArray(j.chunks) || !Number.isFinite(j.night?.start)) throw new Error('Este arquivo não é um backup do Muse Sono.');
  const f32 = s => new Float32Array(unb64(s));
  return {
    night: j.night, chunks: j.chunks.map(c => ({ ...c, night: j.night.id, fast: f32(c.fast), slow: f32(c.slow), ep: f32(c.ep) })),
    clips: j.clips.map(c => ({ ...c, night: j.night.id, pcm: new Int16Array(unb64(c.pcm)) })),
  };
}
export async function importNight(text) {
  const b = parseBackup(text);
  await put('nights', b.night);
  for (const c of b.chunks) await put('chunks', c);
  for (const c of b.clips) await put('clips', c);
  return b.night;
}
/** Traz o som gravado por outro aparelho para uma noite gravada pela faixa. */
export async function mergeAudio(id, text) {
  const night = await get('nights', id), b = parseBackup(text), shift = b.night.start - night.start;
  const map = new Map((await chunks(id)).map(c => [c.m, c]));
  let used = 0;
  for (const c of map.values()) { c.events = []; for (let i = 5; i < c.fast.length; i += NF) c.fast[i] = NaN; }
  for (const c of b.chunks) {
    for (let i = 0; i < MIN * FAST_HZ; i++) {
      const t = c.m * MIN + i / FAST_HZ + shift, d = map.get(Math.floor(t / MIN)), v = c.fast[i * NF + 5];
      if (d && Number.isFinite(v)) { d.fast[Math.floor((t - d.m * MIN) * FAST_HZ + 1e-6) * NF + 5] = v; used++; }
    }
    for (const e of c.events) { const t = e.t + shift; map.get(Math.floor(t / MIN))?.events.push({ ...e, t }); }
  }
  if (!used) throw new Error('Os horários das duas gravações não coincidem.');
  for (const c of map.values()) await put('chunks', c);
  for (const c of b.clips) if (c.t + shift >= 0) await put('clips', { ...c, night: id, t: c.t + shift });
  await put('nights', { ...night, audio: true });
}
