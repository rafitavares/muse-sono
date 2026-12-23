// Transforma amostras cruas da faixa em medidas compactas, guardadas a noite toda.
import { biquad, filtfilt, bandpass, psd, bandPower, quantile, median, mean, correlation, findPeaks, clamp } from './dsp.js';

export const FAST_HZ = 5;            // movimento/respiração/áudio
export const FAST = { ax: 0, ay: 1, az: 2, gyro: 3, ir: 4, audio: 5 }; export const NF = 6;
export const SLOW = { hr: 0, hrConf: 1, ratio: 2, ratioConf: 3 }; export const NS = 4;
export const EPOCH = 30;             // segundos por época
export const EP = { good: 0, delta: 1, theta: 2, alpha: 3, sigma: 4, beta: 5, emg: 6, slow: 7, eye: 8, spindle: 9 }; export const NE = 10;
const FS = 256;

/** Relógio de amostras: remove o tremor de chegada do Bluetooth. */
export class SampleClock {
  constructor(rate) { this.dt = 1 / rate; this.t = null; }
  reset() { this.t = null; }
  next(arrival) {
    if (this.t === null || Math.abs(arrival - this.t) > 1.5) this.t = arrival;
    else this.t += this.dt + 0.002 * (arrival - this.t);
    return this.t;
  }
}

/** Contato de um eletrodo a partir de ~4 s de sinal. */
export function contact(x) {
  if (x.length < FS) return 'wait';
  const y = bandpass(x, 1, 40, FS);
  let s = 0;
  for (let i = 64; i < y.length - 64; i++) s += y[i] * y[i];
  const rms = Math.sqrt(s / (y.length - 128));
  return rms < 0.5 ? 'off' : rms > 80 ? 'bad' : rms > 40 ? 'fair' : 'good';
}

/** Medidas de EEG de uma época. ch = [TP9, AF7, AF8, TP10], arrays em µV. */
export function eegFeatures(ch, notch = 50) {
  const out = new Float32Array(NE).fill(NaN);
  const WIN = 1024, df = FS / WIN, bands = [];
  const clean = ch.map(x => (x.length < WIN * 2 ? null : filtfilt(x, [biquad('notch', notch, FS, 12), biquad('hp', 0.3, FS)])));
  let good = 0;
  const usable = clean.map((x, c) => {
    if (!x) return false;
    const specs = [];
    let total = 0;
    for (let i = 0; i + WIN <= x.length; i += WIN / 2) {
      total++;
      let lo = Infinity, hi = -Infinity;
      for (let k = i; k < i + WIN; k++) { if (x[k] < lo) lo = x[k]; if (x[k] > hi) hi = x[k]; }
      // Limite alto de propósito: ondas lentas do sono profundo passam de 100 µV.
      if (hi - lo > 1.5 && hi - lo < 450) specs.push(psd(x.subarray(i, i + WIN), FS));
    }
    if (specs.length < total * 0.4) return false;
    const p = new Float64Array(specs[0].length);
    for (let i = 0; i < p.length; i++) p[i] = median(specs.map(s => s[i])) / 0.69;
    const b = [[0.5, 4], [4, 8], [8, 12], [12, 15], [16, 30], [35, 45]].map(([l, h]) => bandPower(p, df, l, h));
    if (Math.sqrt(b[4] + b[5]) > 40) return false;   // só ruído/contato ruim
    bands.push({ c, b });
    good++;
    return true;
  });
  out[EP.good] = good;
  if (!good) return out;
  // Preferência para a testa; as orelhas entram quando ela falha.
  const front = bands.filter(b => b.c === 1 || b.c === 2), use = front.length ? front : bands;
  for (let k = 0; k < 6; k++) out[EP.delta + k] = mean(use.map(u => u.b[k]));

  const main = clean[use[0].c], n = main.length, secs = Math.floor(n / FS);
  const slow = bandpass(main, 0.5, 2, FS), sig = bandpass(main, 11.5, 15.5, FS), broad = bandpass(main, 1, 30, FS);
  let nSlow = 0;
  for (let s = 0; s + 2 <= secs; s++) {
    let lo = Infinity, hi = -Infinity;
    for (let i = s * FS; i < (s + 2) * FS; i++) { if (slow[i] < lo) lo = slow[i]; if (slow[i] > hi) hi = slow[i]; }
    if (hi - lo > 60) nSlow++;
  }
  out[EP.slow] = nSlow / Math.max(1, secs - 1);

  // Fusos (N2): surtos de 0,5–2 s em 12–15 Hz.
  const H = 64, rs = [], rel = [];
  for (let i = 0; i + H * 2 <= n; i += H) {
    let a = 0, b = 0;
    for (let k = i; k < i + H * 2; k++) { a += sig[k] * sig[k]; b += broad[k] * broad[k]; }
    rs.push(Math.sqrt(a / (H * 2))); rel.push(b > 0 ? a / b : 0);
  }
  const base = median(rs);
  let run = 0, spindles = 0;
  for (let i = 0; i <= rs.length; i++) {
    if (i < rs.length && rs[i] > base * 2 && rel[i] > 0.15) run++;
    else { if (run >= 2 && run <= 8) spindles++; run = 0; }
  }
  out[EP.spindle] = spindles;

  // Movimentos oculares: AF7 e AF8 desviam em sentidos opostos (piscadas e ondas lentas vão juntas).
  if (usable[1] && usable[2]) {
    const L = bandpass(clean[1], 0.5, 5, FS), R = bandpass(clean[2], 0.5, 5, FS);
    let eyes = 0;
    for (let i = 0; i + FS <= Math.min(L.length, R.length); i += FS) {
      let lo = Infinity, hi = -Infinity;
      for (let k = i; k < i + FS; k++) { const d = L[k] - R[k]; if (d < lo) lo = d; if (d > hi) hi = d; }
      if (hi - lo > 45 && correlation(L, R, i, i + FS) < -0.3) eyes++;
    }
    out[EP.eye] = eyes;
  }
  return out;
}

/** Pulso e razão óptica em janelas de 10 s a 64 Hz. */
export function ppgFeatures(red, ir) {
  const fs = 64, out = { hr: NaN, hrConf: 0, ratio: NaN, ratioConf: 0 };
  for (let side = 0; side < 2; side++) {
    const I = ir[side], R = red[side];
    if (I.length < fs * 8) return out;
    const di = mean(I), dr = mean(R);
    if (!(di > 0) || !(dr > 0)) continue;
    const ai = bandpass(I, 0.7, 3.5, fs).subarray(fs / 2, -fs / 2), ar = bandpass(R, 0.7, 3.5, fs).subarray(fs / 2, -fs / 2);
    const sd = Math.sqrt(mean(ai.map(v => v * v)));
    if (sd < 1e-6) continue;
    for (const x of [ai, ai.map(v => -v)]) {
      const pk = findPeaks(x, fs * 0.38, sd * 0.5);
      const iv = pk.slice(1).map((p, i) => (p - pk[i]) / fs).filter(v => v > 0.38 && v < 1.7);
      if (iv.length < 4) continue;
      const m = median(iv), conf = clamp(1 - 4 * median(iv.map(v => Math.abs(v - m))) / m, 0, 1);
      if (conf > out.hrConf) { out.hr = 60 / m; out.hrConf = conf; }
    }
    // Inclinação da reta em vez da razão de RMS: ruído não correlacionado quase não altera.
    const c = correlation(ar, ai);
    if (c > out.ratioConf) {
      let xy = 0, xx = 0;
      for (let i = 0; i < ai.length; i++) { xy += ar[i] * ai[i]; xx += ai[i] * ai[i]; }
      out.ratio = (xy / xx) * di / dr; out.ratioConf = c;
    }
  }
  return out;
}

class Ring {
  constructor(n) { this.n = n; this.a = []; }
  push(v) { this.a.push(v); if (this.a.length > this.n * 2) this.a = this.a.slice(-this.n); }
  last(n = this.n) { return this.a.slice(-n); }
  clear() { this.a = []; }
}

/** Recebe amostras ao vivo e grava em `sink`. Sem `sink`, só alimenta a tela de preparo. */
export class SignalHub {
  constructor(now = () => Date.now() / 1000) {
    this.now = now; this.sink = null;
    this.clk = { eeg: new SampleClock(FS), opt: new SampleClock(64), imu: new SampleClock(52) };
    this.eeg = [0, 1, 2, 3].map(() => new Ring(FS * 5));
    this.red = [0, 1].map(() => new Ring(640)); this.ir = [0, 1].map(() => new Ring(640));
    this.grav = new Ring(104); this.kind = 730; this.notch = 50;
    this.live = { hr: NaN, hrConf: 0, ratio: NaN, ratioConf: 0, battery: NaN };
    this.counts = { eeg: 0, opt: 0, imu: 0 };
    this.epoch = null; this.epochIdx = -1; this.lastPpg = 0;
  }
  handlers() {
    return {
      eeg: v => this.onEeg(v), optics: v => this.onOptics(v), imu: (a, g) => this.onImu(a, g),
      battery: v => { this.live.battery = v; }, reset: () => this.reset(),
    };
  }
  reset() {
    Object.values(this.clk).forEach(c => c.reset());
    [...this.eeg, ...this.red, ...this.ir, this.grav].forEach(r => r.clear());
  }
  startEpochs() { this.epoch = null; this.epochIdx = -1; }
  onEeg(v) {
    const t = this.clk.eeg.next(this.now());
    this.counts.eeg++;
    v.forEach((x, c) => this.eeg[c].push(x));
    if (!this.sink) return;
    const e = Math.floor((t - this.sink.start) / EPOCH);
    if (e < 0) return;
    if (e !== this.epochIdx) { this.closeEpoch(); this.epochIdx = e; this.epoch = [[], [], [], []]; }
    v.forEach((x, c) => this.epoch[c].push(x));
  }
  closeEpoch() {
    if (!this.epoch || !this.sink) return;
    // Menos de 40% da época recebida não permite classificar.
    if (this.epoch[0].length > FS * EPOCH * 0.4) this.sink.epoch(this.epochIdx, eegFeatures(this.epoch, this.notch));
    this.epoch = null;
  }
  onOptics({ red, ir, kind }) {
    const t = this.clk.opt.next(this.now());
    this.counts.opt++; this.kind = kind;
    for (let s = 0; s < 2; s++) { this.red[s].push(red[s]); this.ir[s].push(ir[s]); }
    this.sink?.fast(t, FAST.ir, (ir[0] + ir[1]) / 2);
    if (t - this.lastPpg >= 1 || t < this.lastPpg) {
      this.lastPpg = t;
      Object.assign(this.live, ppgFeatures(this.red.map(r => r.last()), this.ir.map(r => r.last())));
      const L = this.live;
      if (this.sink) { this.sink.kind = kind; this.sink.slow(t, [L.hr, L.hrConf, L.ratio, L.ratioConf]); }
    }
  }
  onImu(a, g) {
    const t = this.clk.imu.next(this.now());
    this.counts.imu++;
    this.grav.push([...a, Math.hypot(...g)]);
    if (this.sink) { for (let i = 0; i < 3; i++) this.sink.fast(t, i, a[i]); this.sink.fast(t, FAST.gyro, Math.hypot(...g)); }
  }
  contacts() { return this.eeg.map(r => contact(r.last(FS * 4))); }
  gravity() {
    const g = this.grav.last();
    if (g.length < 60) return null;
    return { v: [0, 1, 2].map(i => mean(g.map(r => r[i]))), gyro: quantile(g.map(r => r[3]), 0.5) };
  }
}
