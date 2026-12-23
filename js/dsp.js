// Ferramentas de processamento de sinal, sem dependências.

export function biquad(type, f0, fs, Q = Math.SQRT1_2) {
  const w = 2 * Math.PI * f0 / fs, c = Math.cos(w), a = Math.sin(w) / (2 * Q);
  let b0, b1, b2;
  if (type === 'lp') { b1 = 1 - c; b0 = b2 = b1 / 2; }
  else if (type === 'hp') { b1 = -(1 + c); b0 = b2 = -b1 / 2; }
  else if (type === 'notch') { b0 = b2 = 1; b1 = -2 * c; }
  else throw new Error('filtro desconhecido: ' + type);
  const a0 = 1 + a;
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: -2 * c / a0, a2: (1 - a) / a0 };
}

function pass(x, f) {
  // Estado inicial de regime permanente: evita o transiente de partida.
  const g = (f.b0 + f.b1 + f.b2) / (1 + f.a1 + f.a2);
  let x1 = x[0], x2 = x[0], y1 = x[0] * g, y2 = y1;
  const y = new Float64Array(x.length);
  for (let i = 0; i < x.length; i++) {
    const v = f.b0 * x[i] + f.b1 * x1 + f.b2 * x2 - f.a1 * y1 - f.a2 * y2;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v;
  }
  return y;
}

/** Filtro de fase zero (ida e volta). */
export function filtfilt(x, filters) {
  let y = Float64Array.from(x);
  if (!y.length) return y;
  for (const f of filters) y = pass(pass(y, f).reverse(), f).reverse();
  return y;
}

export const bandpass = (x, lo, hi, fs) => filtfilt(x, [biquad('hp', lo, fs), biquad('lp', hi, fs)]);

/** Filtro contínuo, para áudio em blocos. */
export class StreamFilter {
  constructor(f) { this.f = f; this.x1 = this.x2 = this.y1 = this.y2 = 0; }
  step(x) {
    const f = this.f;
    const y = f.b0 * x + f.b1 * this.x1 + f.b2 * this.x2 - f.a1 * this.y1 - f.a2 * this.y2;
    this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y;
    return y;
  }
}

export function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, half = len >> 1;
    for (let k = 0; k < half; k++) {
      const wr = Math.cos(ang * k), wi = Math.sin(ang * k);
      for (let i = k; i < n; i += len) {
        const j = i + half;
        const tr = re[j] * wr - im[j] * wi, ti = re[j] * wi + im[j] * wr;
        re[j] = re[i] - tr; im[j] = im[i] - ti; re[i] += tr; im[i] += ti;
      }
    }
  }
}

const hannCache = new Map();
function hann(n) {
  if (!hannCache.has(n)) hannCache.set(n, Float64Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n)));
  return hannCache.get(n);
}

/** Densidade espectral de potência unilateral de uma janela (tamanho potência de 2). */
export function psd(x, fs) {
  const n = x.length, w = hann(n), re = new Float64Array(n), im = new Float64Array(n);
  let m = 0, sw = 0;
  for (let i = 0; i < n; i++) m += x[i];
  m /= n;
  for (let i = 0; i < n; i++) { re[i] = (x[i] - m) * w[i]; sw += w[i] * w[i]; }
  fft(re, im);
  const p = new Float64Array(n / 2 + 1);
  for (let i = 0; i <= n / 2; i++) p[i] = (re[i] * re[i] + im[i] * im[i]) / (fs * sw) * (i && i < n / 2 ? 2 : 1);
  return p;
}

export function bandPower(p, df, lo, hi) {
  let s = 0;
  for (let i = Math.ceil(lo / df); i < hi / df && i < p.length; i++) s += p[i];
  return s * df;
}

export function quantile(arr, q) {
  const a = Array.from(arr).filter(Number.isFinite).sort((x, y) => x - y);
  if (!a.length) return NaN;
  const p = (a.length - 1) * q, i = Math.floor(p);
  return i + 1 < a.length ? a[i] + (a[i + 1] - a[i]) * (p - i) : a[i];
}
export const median = a => quantile(a, 0.5);
export function mean(a) {
  let s = 0, n = 0;
  for (const v of a) if (Number.isFinite(v)) { s += v; n++; }
  return n ? s / n : NaN;
}
export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export function correlation(x, y, from = 0, to = x.length) {
  let sx = 0, sy = 0;
  const n = to - from;
  for (let i = from; i < to; i++) { sx += x[i]; sy += y[i]; }
  sx /= n; sy /= n;
  let xy = 0, xx = 0, yy = 0;
  for (let i = from; i < to; i++) { const a = x[i] - sx, b = y[i] - sy; xy += a * b; xx += a * a; yy += b * b; }
  return xx > 0 && yy > 0 ? xy / Math.sqrt(xx * yy) : 0;
}

/** Picos locais com distância e altura mínimas. */
export function findPeaks(x, minDist, minHeight) {
  const c = [];
  for (let i = 1; i < x.length - 1; i++) if (x[i] > minHeight && x[i] >= x[i - 1] && x[i] > x[i + 1]) c.push(i);
  c.sort((a, b) => x[b] - x[a]);
  const keep = [];
  for (const i of c) if (keep.every(k => Math.abs(k - i) >= minDist)) keep.push(i);
  return keep.sort((a, b) => a - b);
}
