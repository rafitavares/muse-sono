// Microfone: envelope sonoro, detecção de possíveis roncos e pequenos trechos para conferência.
import { StreamFilter, biquad, psd, bandPower, quantile, clamp } from './dsp.js';
import { FAST } from './signals.js';

export const RATE = 16000;
const FRAME = 1024, FT = FRAME / RATE, CLIP_S = 10;
const BANDS = [60, 120, 200, 320, 500, 800, 1300, 2200, 4000, 7000];

const WORKLET = `registerProcessor('tap', class extends AudioWorkletProcessor {
  constructor(){super();this.b=new Float32Array(4096);this.n=0}
  process(i){const c=i[0]&&i[0][0];if(c){for(let k=0;k<c.length;k++){this.b[this.n++]=c[k];if(this.n===4096){this.port.postMessage(this.b);this.b=new Float32Array(4096);this.n=0}}}return true}})`;

/** Lógica pura (testável sem microfone). Recebe PCM a 16 kHz. */
export class SnoreDetector {
  constructor({ onEnvelope, onEvent, onClip }) {
    Object.assign(this, { onEnvelope, onEvent, onClip });
    this.floorHist = []; this.floor = null; this.cur = null; this.quiet = 0; this.frames = 0;
    this.ring = new Float32Array(CLIP_S * RATE); this.count = 0; this.rp = 0; this.filled = 0; this.recent = []; this.lastClip = -1e9;
    this.db = -100;
  }
  frame(x, t) {
    for (let i = 0; i < FRAME; i++) { this.ring[this.rp] = x[i]; this.rp = (this.rp + 1) % this.ring.length; }
    this.filled += FRAME;
    const p = psd(x, RATE), df = RATE / FRAME;
    const e = BANDS.slice(0, -1).map((lo, i) => bandPower(p, df, lo, BANDS[i + 1]) + 1e-12);
    const body = e.slice(0, 7).reduce((a, b) => a + b), all = body + e[7] + e[8];
    const db = this.db = 10 * Math.log10(body);
    this.onEnvelope?.(t, db);
    // Chão de ruído adaptativo (percentil baixo de ~60 s): absorve CPAP, ventilador, ar-condicionado.
    if (this.frames++ % 4 === 0) { this.floorHist.push(db); if (this.floorHist.length > 235) this.floorHist.shift(); }
    if (this.floor === null || this.frames % 32 === 0) this.floor = quantile(this.floorHist, 0.2);
    const on = db > this.floor + (this.cur ? 4 : 6) && db > -108;   // relativo ao fundo: microfone baixo também serve
    if (on) {
      this.cur ??= { t, n: 0, e: new Float64Array(9), peak: -200, low: 0, f0: [] };
      const c = this.cur;
      c.n++; c.peak = Math.max(c.peak, db); c.low += body / all; e.forEach((v, i) => { c.e[i] += v; });
      const f = pitch(x); if (f) c.f0.push(f);
      this.quiet = 0;
    } else if (this.cur && ++this.quiet >= 3) this.finish(t);
    if (this.cur && this.cur.n * FT > 6) { this.cur = null; this.floorHist = []; this.floor = db; }  // som contínuo vira fundo
  }
  finish(t) {
    const c = this.cur; this.cur = null;
    const dur = c.n * FT, low = c.low / c.n;
    if (dur < 0.3 || dur > 4.5 || low < 0.55) return;
    const tot = c.e.reduce((a, b) => a + b);
    const bands = Array.from(c.e, v => Math.round(1000 * Math.log10(v / tot)) / 1000);
    const ev = { t: c.t, dur, db: c.peak, snr: c.peak - this.floor, f0: c.f0.length ? quantile(c.f0, 0.5) : 0, voiced: c.f0.length / c.n, bands };
    this.count++; this.onEvent?.(ev);
    this.recent = this.recent.filter(r => t - r < 40); this.recent.push(c.t);
    if (this.recent.length >= 4 && regular(this.recent) && t - this.lastClip > 240 && this.filled >= this.ring.length) {
      this.lastClip = t;
      const f = new Float32Array(this.ring.length);
      f.set(this.ring.subarray(this.rp)); f.set(this.ring.subarray(0, this.rp), this.ring.length - this.rp);
      const g = gainFor(f), pcm = Int16Array.from(f, v => clamp(v * g, -1, 1) * 32767);
      this.onClip?.({ t: t - CLIP_S, end: t, pcm, rate: RATE });
    }
  }
}
/** Ganho para ouvir bem: leva os picos (percentil 99,9, ignora estalos) a ~90%, no máximo 2000×. */
export function gainFor(f) {
  const a = Float32Array.from(f, Math.abs).sort(), p = a[Math.floor(a.length * 0.999)];
  return p > 0 ? clamp(0.9 / p, 1, 2000) : 1;
}
export function regular(ts) {
  const iv = ts.slice(1).map((t, i) => t - ts[i]);
  return iv.filter(v => v > 1.8 && v < 9).length >= Math.max(2, iv.length * 0.6);
}
function pitch(x) {
  const n = 640; let e = 0;
  for (let i = 0; i < n; i++) e += x[i] * x[i];
  if (e < 1e-9) return 0;
  let best = 0, bl = 0;
  for (let lag = 45; lag <= 266; lag += 2) {      // 60–355 Hz
    const m = Math.min(n, x.length - lag); let s = 0, e2 = 0;
    for (let i = 0; i < m; i++) { s += x[i] * x[i + lag]; e2 += x[i + lag] * x[i + lag]; }
    const r = s / Math.sqrt(e * e2 + 1e-12);
    if (r > best + 0.02) { best = r; bl = lag; }
  }
  return best > 0.45 ? RATE / bl : 0;
}

export class Mic {
  constructor() { this.level = -100; this.active = false; this.sink = null; this.last = 0; }
  async start() {
    if (this.active) return;
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Este navegador não dá acesso ao microfone.');
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
    this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    await this.ctx.resume();
    const src = this.ctx.createMediaStreamSource(this.stream), mute = this.ctx.createGain();
    mute.gain.value = 0; mute.connect(this.ctx.destination);
    const f = biquad('lp', 6800, this.ctx.sampleRate);
    this.aa = [new StreamFilter(f), new StreamFilter(f)];
    this.step = this.ctx.sampleRate / RATE; this.pos = 0; this.prev = 0; this.buf = new Float32Array(FRAME); this.n = 0;
    try {
      const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
      await this.ctx.audioWorklet.addModule(url);
      this.node = new AudioWorkletNode(this.ctx, 'tap');
      this.node.port.onmessage = e => this.block(e.data);
    } catch {
      this.node = this.ctx.createScriptProcessor(4096, 1, 1);
      this.node.onaudioprocess = e => this.block(e.inputBuffer.getChannelData(0));
    }
    src.connect(this.node); this.node.connect(mute);
    this.stream.getAudioTracks()[0].addEventListener('ended', () => { this.active = false; });
    this.active = true; this.last = Date.now();
    this.det = new SnoreDetector({
      onEnvelope: (t, db) => { this.level = db; this.sink?.fast(t, FAST.audio, db); },
      onEvent: e => this.sink?.event({ ...e, t: e.t - this.sink.start }),
      onClip: c => this.onClip?.(c),
    });
  }
  block(x) {
    this.last = Date.now();
    let t = Date.now() / 1000 - x.length / this.ctx.sampleRate;
    for (let i = 0; i < x.length; i++) {
      const y = this.aa[1].step(this.aa[0].step(x[i]));
      this.pos += 1;
      if (this.pos >= this.step) {                 // reamostragem com interpolação linear
        this.pos -= this.step;
        this.buf[this.n++] = y + (this.prev - y) * this.pos;
        if (this.n === FRAME) { this.det.frame(this.buf, t + i / this.ctx.sampleRate - FT); this.n = 0; }
      }
      this.prev = y;
    }
  }
  /** Ligações e alarmes podem interromper o áudio; tenta voltar. */
  async heal() {
    if (!this.stream || Date.now() - this.last < 8000) return;
    this.last = Date.now();
    try { await this.ctx.resume(); if (this.stream.getAudioTracks()[0].readyState === 'live') return; } catch { /* recria */ }
    this.stop(); try { await this.start(); } catch (e) { console.warn('microfone', e); }
  }
  stop() { this.stream?.getTracks().forEach(t => t.stop()); this.ctx?.close().catch(() => {}); this.active = false; }
}

export function wavBlob({ pcm, rate }) {
  // Trechos antigos foram guardados baixos: amplifica ao tocar.
  const g = gainFor(Float32Array.from(pcm, v => v / 32768)); if (g > 1.05) pcm = pcm.map(v => clamp(v * g, -32768, 32767));
  const h = new DataView(new ArrayBuffer(44)), s = (o, t) => [...t].forEach((c, i) => h.setUint8(o + i, c.charCodeAt(0)));
  s(0, 'RIFF'); h.setUint32(4, 36 + pcm.byteLength, true); s(8, 'WAVEfmt '); h.setUint32(16, 16, true); h.setUint16(20, 1, true); h.setUint16(22, 1, true);
  h.setUint32(24, rate, true); h.setUint32(28, rate * 2, true); h.setUint16(32, 2, true); h.setUint16(34, 16, true); s(36, 'data'); h.setUint32(40, pcm.byteLength, true);
  return new Blob([h, pcm], { type: 'audio/wav' });
}
