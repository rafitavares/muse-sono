// Análise depois da noite. Trabalha só com o que foi gravado, então pode ser refeita a qualquer momento.
import { bandpass, median, mean, quantile, clamp, findPeaks, correlation } from './dsp.js';
import { FAST_HZ as HZ, NF, NS, NE, EP, EPOCH, FAST, SLOW } from './signals.js';

export const STAGE = { W: 0, R: 1, L: 2, D: 3, S: 4 };       // S = dormindo, fase não determinada
export const STAGE_NAMES = ['Acordado', 'REM', 'Leve', 'Profundo', 'Sem fase'];
export const POS = ['costas', 'esquerda', 'direita', 'brucos', 'sentado'];
export const POS_NAMES = { costas: 'De costas', esquerda: 'Lado esquerdo', direita: 'Lado direito', brucos: 'De bruços', sentado: 'Sentado / em pé' };
export const WHO = { me: 'Você', other: 'Outra pessoa', unknown: 'Não identificado' };

// ---------- Posição ----------
const norm = v => { const n = Math.hypot(...v); return n > 0 ? v.map(x => x / n) : null; };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const angle = (a, b) => Math.acos(clamp(dot(norm(a), norm(b)), -1, 1)) * 180 / Math.PI;

/** Menor ângulo entre as poses calibradas; abaixo de 30° elas se confundem. */
export function calibrationProblem(c) {
  const k = ['sentado', 'costas', 'esquerda', 'direita'].filter(p => c[p]);
  for (let i = 0; i < k.length; i++) for (let j = i + 1; j < k.length; j++) if (angle(c[k[i]], c[k[j]]) < 30) return [k[i], k[j]];
  return null;
}
export function classifyPosition(v, calib) {
  const g = norm(v);
  if (!g || !calib?.costas) return null;
  const refs = { ...calib, brucos: calib.brucos || calib.costas.map(x => -x) };
  let best = null, bd = 0.55;
  for (const p of POS) if (refs[p]) { const d = dot(g, norm(refs[p])); if (d > bd) { bd = d; best = p; } }
  return best;
}

// ---------- Fases ----------
function robust(x) {
  const m = median(x), s = Math.max(1e-6, (quantile(x, 0.84) - quantile(x, 0.16)) / 2);
  return x.map(v => (v - m) / s);
}
function smooth(x, r) {
  return x.map((v, i) => (Number.isFinite(v) ? mean(x.slice(Math.max(0, i - r), i + r + 1)) : NaN));
}
export function scoreStages(ep, moveSec, present) {
  const n = ep.length / NE, at = (i, k) => ep[i * NE + k], col = f => Array.from({ length: n }, (_, i) => (at(i, EP.good) > 0 ? f(i) : NaN));
  const lg = k => col(i => Math.log(at(i, k) + 1e-3));
  const D = lg(EP.delta), T = lg(EP.theta), A = lg(EP.alpha), S = lg(EP.sigma), B = lg(EP.beta), M = lg(EP.emg);
  const depth = smooth(D.map((v, i) => v - B[i]), 1), zDepth = robust(depth), zD = robust(smooth(D, 1)), zM = robust(smooth(M, 1));
  const zB = robust(smooth(B, 1)), at_ = robust(smooth(A.map((v, i) => v - T[i]), 1)), zS = robust(smooth(S.map((v, i) => v - (T[i] + B[i]) / 2), 1));
  const eyes = smooth(col(i => at(i, EP.eye) || 0), 2), spin = smooth(col(i => at(i, EP.spindle) || 0), 1), slow = smooth(col(i => at(i, EP.slow) || 0), 1);
  const zMove = moveSec;

  const emit = (i, sinceSleep) => {
    const mv = zMove[i] || 0;
    if (!Number.isFinite(D[i])) return present[i] ? [mv > 6 ? 1 : -1, -9, mv > 6 ? -1 : 1, -9] : [0, 0, 0, 0];
    const w = 0.9 * zM[i] + 0.7 * zB[i] + 0.6 * at_[i] - 0.8 * zDepth[i] + 0.25 * Math.min(mv, 12) - 1.6;
    // O sono profundo exige evidência absoluta (ondas lentas), não só "o mais profundo desta noite".
    const gate = slow[i] > 0.2 ? 0.8 : slow[i] > 0.08 ? -0.4 : -2.5;
    const d = 1.1 * zDepth[i] + 0.7 * zD[i] + gate - 0.5 * Math.min(mv, 5) - 0.7;
    const r = 0.55 * Math.min(eyes[i], 5) - 0.7 * zM[i] - 0.5 * zS[i] - 0.6 * Math.max(0, zDepth[i] - 0.3) - 0.5 * Math.min(spin[i], 3) - 0.5 * Math.min(mv, 5) - (sinceSleep < 50 ? 2.5 : 0) - 0.2;
    const l = 0.5 + 0.35 * Math.min(spin[i], 3) - 0.35 * Math.abs(zDepth[i]) - 0.15 * Math.min(mv, 6);
    return [w, r, l, d];
  };
  // Viterbi: evita que a fase pisque de uma época para outra e proíbe saltos improváveis.
  const TR = [[0, -6, -2.2, -7], [-2.8, 0, -2.6, -6], [-2.8, -3, 0, -2.6], [-3.6, -6, -2.4, 0]];
  let onsetGuess = 0;
  for (let i = 0; i < n; i++) if ((spin[i] > 0.5 || zDepth[i] > 0) && (zMove[i] || 0) < 3) { onsetGuess = i; break; }
  let v = [0, -9, -1, -9]; const back = [];
  for (let i = 0; i < n; i++) {
    const e = emit(i, (i - onsetGuess) * EPOCH / 60), nv = [], bk = [];
    for (let s = 0; s < 4; s++) {
      let b = -Infinity, bi = 0;
      for (let q = 0; q < 4; q++) { const x = v[q] + TR[q][s]; if (x > b) { b = x; bi = q; } }
      nv[s] = b + clamp(e[s], -5, 5); bk[s] = bi;
    }
    v = nv; back.push(bk);
  }
  const out = new Array(n);
  let s = v.indexOf(Math.max(...v));
  for (let i = n - 1; i >= 0; i--) { out[i] = s; s = back[i][s]; }
  return out.map((s2, i) => (!present[i] ? null : Number.isFinite(D[i]) ? s2 : (zMove[i] > 6 ? STAGE.W : STAGE.S)));
}

// ---------- Respiração ----------
function column(fast, k) {
  const n = fast.length / NF, x = new Float64Array(n), ok = new Uint8Array(n);
  let last = NaN;
  for (let i = 0; i < n; i++) { const v = fast[i * NF + k]; if (Number.isFinite(v)) { last = v; ok[i] = 1; } x[i] = last; }
  let first = 0; while (first < n && !Number.isFinite(x[first])) first++;
  x.fill(first < n ? x[first] : 0, 0, first);
  return { x, ok };
}
function rolling(x, w, f) {                       // média móvel centrada
  const c = new Float64Array(x.length + 1);
  for (let i = 0; i < x.length; i++) c[i + 1] = c[i] + f(x[i]);
  const h = Math.floor(w / 2), y = new Float64Array(x.length);
  for (let i = 0; i < x.length; i++) { const a = Math.max(0, i - h), b = Math.min(x.length, i + h + 1); y[i] = (c[b] - c[a]) / (b - a); }
  return y;
}
export function respiration(fast) {
  const n = fast.length / NF, ax = [0, 1, 2].map(k => column(fast, k)), gy = column(fast, FAST.gyro).x;
  const f = ax.map(a => bandpass(a.x, 0.13, 0.6, HZ)), ok = ax[0].ok;
  const e2 = new Float64Array(n);
  for (let i = 0; i < n; i++) e2[i] = f[0][i] ** 2 + f[1][i] ** 2 + f[2][i] ** 2;
  const env = rolling(e2, 4 * HZ, v => v).map(Math.sqrt);
  // Forma de onda em trechos de 60 s: eixo com mais energia; qualidade = autocorrelação respiratória.
  const seg = 60 * HZ, wave = new Float64Array(n), segs = [];
  for (let s = 0; s < n; s += seg) {
    const e = Math.min(n, s + seg), pow = f.map(x => { let p = 0; for (let i = s; i < e; i++) p += x[i] * x[i]; return p; }), k = pow.indexOf(Math.max(...pow));
    for (let i = s; i < e; i++) wave[i] = f[k][i];
    let q = 0, lagBest = 0;
    const w = f[k].subarray(s, e);
    for (let lag = Math.round(2.2 * HZ); lag <= 7.5 * HZ && lag < w.length / 2; lag++) {
      const c = correlation(w.subarray(0, w.length - lag), w.subarray(lag)); if (c > q) { q = c; lagBest = lag; }
    }
    let good = 0; for (let i = s; i < e; i++) good += ok[i];
    segs.push({ q: good > seg * 0.8 ? q : 0, rate: q > 0.4 && lagBest ? 60 * HZ / lagBest : NaN, axis: k });
  }
  return { env, wave, segs, seg, gyro: gy, ok };
}

function respiratoryEvents(resp, spo2, hr, fast, snores, asleepAt, n) {
  const { env, segs, seg, gyro, ok } = resp, audio = column(fast, FAST.audio), out = [];
  // Referência local da amplitude, em blocos de 10 s com mediana de ±60 s.
  const B = 10 * HZ, blocks = [];
  for (let i = 0; i < n; i += B) blocks.push(median(env.subarray(i, i + B)));
  const base = blocks.map((_, i) => quantile(blocks.slice(Math.max(0, i - 9), i + 7), 0.65));
  const noiseMed = median(gyro);
  let i = 0, evaluable = 0;
  for (let s = 0; s < segs.length; s++) if (asleepAt(s * 60) && Math.max(segs[s].q, segs[s - 1]?.q || 0) > 0.35) evaluable++;
  while (i < n) {
    const b = base[Math.floor(i / B)];
    if (!ok[i] || env[i] > 0.4 * b) { i++; continue; }
    let j = i; while (j < n && ok[j] && env[j] <= 0.4 * base[Math.floor(j / B)]) j++;
    // A média móvel de 4 s encurta a pausa nas pontas; devolve 2 s.
    const t0 = i / HZ - 1, dur = (j - i) / HZ + 2, end = t0 + dur, k = Math.floor(i / seg);
    const prevQ = Math.max(segs[k]?.q || 0, segs[k - 1]?.q || 0);
    i = j + 1;
    if (dur < 10 || dur > 120 || prevQ < 0.35 || !asleepAt(t0)) continue;
    const win = (a, from, to) => a.slice(Math.max(0, Math.floor(from)), Math.max(0, Math.ceil(to)));
    const before = quantile(win(spo2, t0 - 40, t0 + 5), 0.8), low = quantile(win(spo2, t0 + 8, end + 40), 0.05), drop = before - low;
    const h0 = median(win(hr, t0 - 20, end)), h1 = quantile(win(hr, end, end + 25), 0.9), rise = h1 - h0;
    const snB = snores.some(s => s.t > t0 - 45 && s.t < t0 + 1), snA = snores.some(s => s.t >= end - 3 && s.t < end + 12), snI = snores.some(s => s.t > t0 + 2 && s.t < end - 3);
    const aIn = mean(win(audio.x, (t0 + 2) * HZ, (end - 2) * HZ)), aB = quantile(win(audio.x, (t0 - 30) * HZ, t0 * HZ), 0.8), hush = !snI && snB && aB - aIn > 5;
    const mv = Math.max(...win(gyro, end * HZ, (end + 10) * HZ)) > noiseMed + 4;
    const why = ['pausa no movimento respiratório'];
    let score = 1;
    if (drop >= 3) { score += 2; why.push(`SpO₂ caiu ${drop.toFixed(0)} pontos`); }
    if (rise >= 6) { score++; why.push(`pulso subiu ${rise.toFixed(0)} bpm`); }
    if (hush) { score++; why.push(snA ? 'ronco parou e voltou' : 'ronco silenciou'); }
    if (mv) { score += 0.5; why.push('movimento ao retomar'); }
    out.push({ t: t0, dur, score, level: score >= 3 ? 'forte' : score >= 2 ? 'moderado' : 'fraco', drop: Number.isFinite(drop) ? drop : null, why });
  }
  return { events: out, evaluableMin: evaluable };
}

// ---------- Ronco: é regular? de quem? ----------
export const feat = e => [...e.bands.map(b => b * 2), Math.log(Math.max(40, e.f0 || 90)) * 1.5, e.voiced, e.db / 12];
function runs(events) {
  const out = []; let cur = [];
  for (const e of events) { if (cur.length && e.t - cur[cur.length - 1].t > 25) { out.push(cur); cur = []; } cur.push(e); }
  if (cur.length) out.push(cur);
  // Ronco segue o ritmo da respiração; fala e barulhos soltos não.
  return out.filter(r => {
    if (r.length < 4) return false;
    const iv = r.slice(1).map((e, i) => e.t - r[i].t), ok = iv.filter(v => v > 1.8 && v < 9), m = median(ok);
    return ok.length >= iv.length * 0.55 && ok.filter(v => Math.abs(v - m) < 0.35 * m).length >= ok.length * 0.55;
  });
}
/** Trava de fase entre os sons e a SUA respiração medida pela faixa. */
function coupling(run, resp) {
  const ph = [];
  for (const e of run) {
    const c = Math.round(e.t * HZ), a = Math.max(0, c - 9 * HZ), b = Math.min(resp.wave.length, c + 9 * HZ), s = resp.segs[Math.floor(c / resp.seg)];
    if (!s || s.q < 0.4) continue;
    const w = resp.wave.subarray(a, b), pk = findPeaks(w, 2 * HZ, 0).map(p => p + a);
    const k = pk.findIndex(p => p > c);
    if (k > 0) ph.push({ p: 2 * Math.PI * (e.t * HZ - pk[k - 1]) / (pk[k] - pk[k - 1]), axis: s.axis });
  }
  // A fase muda quando muda o eixo dominante; avalia cada eixo à parte.
  let best = null;
  for (const ax of [0, 1, 2]) {
    const p = ph.filter(x => x.axis === ax); if (p.length < 6) continue;
    const R = Math.hypot(mean(p.map(x => Math.cos(x.p))), mean(p.map(x => Math.sin(x.p))));
    if (!best || p.length > best.n) best = { R, n: p.length };
  }
  return best;
}
function logGauss(x, m) { let s = 0; for (let i = 0; i < x.length; i++) s -= 0.5 * ((x[i] - m.mu[i]) ** 2 / m.v[i] + Math.log(m.v[i])); return s; }
function model(list) {
  const mu = list[0].map((_, i) => mean(list.map(x => x[i])));
  return { mu, v: mu.map((m, i) => mean(list.map(x => (x[i] - m) ** 2)) + 0.15), n: list.length };
}
/** Divide os sons em dois timbres, se forem mesmo distintos: duas pessoas podem roncar intercaladas. */
function splitVoices(events) {
  if (events.length < 24) return [events];
  const F = events.map(feat), d2 = (a, b) => a.reduce((s, v, i) => s + (v - b[i]) ** 2, 0), cen = l => l[0].map((_, i) => mean(l.map(x => x[i])));
  const c0 = cen(F), far = l => F.reduce((b, x) => (d2(x, l) > d2(b, l) ? x : b), F[0]);
  let A = far(c0), B = far(A), side = [];
  for (let k = 0; k < 15; k++) {
    side = F.map(x => d2(x, A) < d2(x, B)); const a = F.filter((_, i) => side[i]), b = F.filter((_, i) => !side[i]);
    if (a.length < 8 || b.length < 8) return [events];
    A = cen(a); B = cen(b);
  }
  const within = Math.sqrt(mean(F.map((x, i) => d2(x, side[i] ? A : B))));
  return Math.sqrt(d2(A, B)) > 1.8 * within ? [events.filter((_, i) => side[i]), events.filter((_, i) => !side[i])] : [events];
}
export function attributeSnores(events, resp, { alone = false, voices = {}, marks = [] } = {}) {
  const whole = (alone ? [events] : splitVoices(events)).flatMap(runs);
  const rs = whole.flatMap(r => { const o = []; for (let i = 0; i < r.length; i += 40) o.push({ r: r.slice(i, i + 40), parent: r }); return o; });
  // Resposta da pessoa ao ouvir um trecho vale mais que qualquer regra: vale para o grupo de roncos daquele trecho.
  const hint = new Map();
  for (const m of marks) {
    const inn = e => e.t >= m.t - 1 && e.t < m.t + 10, best = rs.map(x => [x, x.r.filter(inn).length]).sort((a, b) => b[1] - a[1])[0];
    if (best?.[1]) { best[0].mark = m.label; hint.set(best[0].parent, m.label); }
    else if (m.label !== 'none') { const r = events.filter(inn); if (r.length) rs.push({ r, parent: r, mark: m.label }); }
  }
  const info = rs.map(x => ({ ...x, c: alone ? null : coupling(x.r, resp), f: x.r.map(feat) }));
  const seed = { me: [...(voices.me || [])], other: [...(voices.other || [])], none: [...(voices.none || [])] };
  for (const x of info) if (x.c && x.c.n >= 8) {
    if (x.c.R > 0.75) { x.seed = 'me'; seed.me.push(...x.f); } else if (x.c.R < 0.3) { x.seed = 'other'; seed.other.push(...x.f); }
  }
  const M = Object.fromEntries(Object.entries(seed).map(([k, l]) => [k, l.length >= 6 ? model(l) : null]));
  const out = [];
  for (const x of info) {
    if (x.mark === 'none') continue;
    let lo = { me: 2, other: -2 }[hint.get(x.parent)] || 0;
    if (x.c) lo += clamp((x.c.R - 0.5) * 8, -3, 3) * Math.min(1, x.c.n / 12);
    if (M.me && M.other) lo += clamp(mean(x.f.map(f => logGauss(f, M.me) - logGauss(f, M.other))) / 2, -3, 3);
    else if (M.me || M.other) {     // só uma voz conhecida: parecido com ela conta a favor; muito diferente, um pouco contra
      const m = M.me || M.other, z = mean(x.f.map(f => mean(f.map((v, i) => (v - m.mu[i]) ** 2 / m.v[i])))), s = z < 2 ? 1.5 : z > 6 ? -0.8 : 0;
      lo += M.me ? s : -s;
    }
    const who = x.mark ? x.mark : alone ? 'me' : lo > 1 ? 'me' : lo < -1 ? 'other' : 'unknown';
    if (!x.mark && M.none && (voices.none || []).length >= 6) {
      const s = k => (M[k] ? mean(x.f.map(f => logGauss(f, M[k]))) : -Infinity);
      if (s('none') > Math.max(s('me'), s('other')) + 1) continue;
    }
    for (const e of x.r) out.push({ t: e.t, dur: e.dur, db: e.db, who });
  }
  return out.sort((a, b) => a.t - b.t);
}

// ---------- Tudo junto ----------
const SLOPE = { 730: 110, 660: 25 };   // pontos de SpO₂ por unidade de R

export function analyze(d, opt = {}) {
  const { calib, tags = {}, voices, marks, kind = 730, oxi = null, audio = true } = opt;
  const nE = d.ep.length / NE, nF = d.fast.length / NF, nS = d.seconds;
  // Movimento por segundo e por época
  const moving = new Uint8Array(nS), gy = new Float64Array(nS).fill(NaN);
  for (let s = 0; s < nS; s++) gy[s] = mean(Array.from({ length: HZ }, (_, i) => d.fast[(s * HZ + i) * NF + FAST.gyro]));
  const still = median(gy) || 0;
  for (let s = 0; s < nS; s++) moving[s] = gy[s] > still + 5 ? 1 : 0;
  const move = Array.from({ length: nE }, (_, e) => { let c = 0; for (let s = e * EPOCH; s < (e + 1) * EPOCH; s++) c += moving[s] || 0; return c; });
  const present = Array.from({ length: nE }, (_, e) => { let c = 0; for (let s = e * EPOCH; s < (e + 1) * EPOCH; s++) c += Number.isFinite(gy[s]) ? 1 : 0; return c > EPOCH * 0.4 || d.ep[e * NE] > 0; });
  const stages = scoreStages(d.ep, move, present);

  // Posição da cabeça
  const positions = Array.from({ length: nE }, (_, e) => {
    const v = [0, 1, 2].map(k => { const a = []; for (let i = e * EPOCH * HZ; i < (e + 1) * EPOCH * HZ; i++) a.push(d.fast[i * NF + k]); return median(a); });
    return v.every(Number.isFinite) ? classifyPosition(v, calib) : null;
  });

  // Pulso e SpO₂
  const hrRaw = [], spRaw = [], rs = [];
  for (let s = 0; s < nS; s++) {
    const [h, hc, r, rc] = d.slow.subarray(s * NS, s * NS + NS);
    hrRaw.push(hc > 0.5 && !moving[s] ? h : NaN);
    const good = rc > 0.8 && !moving[s] && r > 0 && r < 3; spRaw.push(good ? r : NaN); if (good) rs.push(r);
  }
  const R0 = rs.length > 120 ? median(rs) : NaN, anchor = oxi || 97;
  const med = (a, w) => a.map((_, i) => { const x = a.slice(Math.max(0, i - w), i + w + 1).filter(Number.isFinite); return x.length > w / 2 ? median(x) : NaN; });
  const hr = med(hrRaw, 3), spo2 = med(spRaw, 3).map(r => (Number.isFinite(r) ? clamp(anchor - (r - R0) * SLOPE[kind], 60, 100) : NaN));

  const asleep = s => s !== null && s !== STAGE.W, asleepAt = t => asleep(stages[Math.floor(t / EPOCH)] ?? null);
  const resp = respiration(d.fast);
  const snores = audio ? attributeSnores(d.events, resp, { alone: tags.sozinho, voices, marks }) : [];
  const mine = snores.filter(s => s.who === 'me');
  const ap = respiratoryEvents(resp, spo2, hr, d.fast, snores.filter(s => s.who !== 'other'), asleepAt, nF);

  // Quedas de oxigênio (≥3 pontos), com ou sem pausa
  const dips = [];
  for (let s = 60; s < nS; s++) {
    const b = quantile(spo2.slice(s - 60, s), 0.8);
    if (spo2[s] <= b - 3 && asleepAt(s)) { let e = s; while (e < nS && spo2[e] <= b - 2) e++; if (e - s >= 6 && e - s < 180) dips.push({ t: s, dur: e - s, drop: b - Math.min(...spo2.slice(s, e).filter(Number.isFinite)) }); s = e + 5; }
  }

  // Resumo por época para gráficos
  const ep = stages.map((st, e) => {
    const a = e * EPOCH, z = a + EPOCH, F = k => d.ep[e * NE + k], tot = [1, 2, 3, 4, 5].reduce((s, k) => s + F(k), 0);
    const r = v => (Number.isFinite(v) ? Math.round(v * 10) / 10 : null);
    return {
      stage: st, pos: positions[e], move: move[e], hr: r(median(hr.slice(a, z))), spo2: r(mean(spo2.slice(a, z))), spo2Min: r(quantile(spo2.slice(a, z), 0.05)),
      resp: r(resp.segs[Math.floor(a / 60)]?.rate), delta: r(100 * F(EP.delta) / tot), theta: r(100 * F(EP.theta) / tot), alpha: r(100 * F(EP.alpha) / tot),
      sigma: r(100 * F(EP.sigma) / tot), beta: r(100 * F(EP.beta) / tot), me: mine.filter(s => s.t >= a && s.t < z).length,
    };
  });

  const count = f => ep.filter(f).length * EPOCH / 60, sleepEp = ep.filter(e => asleep(e.stage)), tst = sleepEp.length / 2;
  const first = ep.findIndex((e, i) => asleep(e.stage) && ep.slice(i, i + 6).filter(x => asleep(x.stage)).length >= 5);
  let last = ep.length - 1; while (last > 0 && !asleep(ep[last].stage)) last--;
  const solid = ap.events.filter(e => e.level !== 'fraco'), evalH = ap.evaluableMin / 60;
  const summarize = list => {
    const idx = new Set(list.map(e => ep.indexOf(e))), h = list.length / 120, inn = x => idx.has(Math.floor(x.t / EPOCH));
    const s = list.filter(e => e.stage !== STAGE.S);
    return {
      min: list.length / 2, deep: 100 * s.filter(e => e.stage === STAGE.D).length / s.length || 0, rem: 100 * s.filter(e => e.stage === STAGE.R).length / s.length || 0,
      snoreH: h ? mine.filter(inn).length / h : 0, snoreMin: list.filter(e => e.me >= 2).length / 2, eventsH: h ? solid.filter(inn).length / h : 0, events: solid.filter(inn).length,
      spo2: mean(list.map(e => e.spo2 ?? NaN)), spo2Min: Math.min(...list.map(e => e.spo2Min ?? Infinity)), hr: mean(list.map(e => e.hr ?? NaN)), delta: mean(list.map(e => e.delta ?? NaN)), alpha: mean(list.map(e => e.alpha ?? NaN)),
    };
  };
  const byPos = {};
  for (const p of POS) { const l = sleepEp.filter(e => e.pos === p); if (l.length >= 4) byPos[p] = summarize(l); }
  // Em que posição você estava quando ENTROU em cada fase
  const entries = { [STAGE.D]: {}, [STAGE.R]: {} };
  let prev = null;
  for (const e of ep) { if (e.stage !== prev && entries[e.stage] && e.pos) entries[e.stage][e.pos] = (entries[e.stage][e.pos] || 0) + 1; prev = e.stage; }
  let turns = 0, cur = null;
  ep.forEach((e, i) => { if (e.pos && asleep(e.stage) && e.pos !== cur && ep[i + 1]?.pos === e.pos) { if (cur) turns++; cur = e.pos; } });
  let awakenings = 0;
  for (let i = first + 1; i > 0 && i <= last; i++) if (ep[i].stage === STAGE.W && asleep(ep[i - 1].stage)) awakenings++;
  // Já são roncos aceitos: um novo episódio começa depois de 1 min de silêncio.
  const episodes = w => { const l = snores.filter(s => s.who === w); return l.filter((s, i) => !i || s.t - l[i - 1].t > 60).length; }, all = summarize(sleepEp);
  const eegOk = 100 * ep.filter((_, e) => d.ep[e * NE] > 0).length / (nE || 1);

  return {
    v: 2, epochs: ep, snores, resp: ap.events, dips, byPos, entries, calibrated: !!calib?.costas, hasAudio: audio, oxiBase: oxi ? 'oxímetro' : 'assumida',
    sum: {
      total: nE / 2, sleep: tst, latency: first >= 0 ? first / 2 : null, onset: first >= 0 ? first * EPOCH : null, wake: first >= 0 ? (last + 1) * EPOCH : null,
      efficiency: nE ? 100 * tst / (ep.filter(e => e.stage !== null).length / 2) : 0,
      W: count(e => e.stage === 0), R: count(e => e.stage === 1), L: count(e => e.stage === 2), D: count(e => e.stage === 3), S: count(e => e.stage === 4), gap: count(e => e.stage === null),
      deepPct: all.deep, remPct: all.rem, awakenings, turns, spo2: all.spo2, spo2Min: Number.isFinite(all.spo2Min) ? all.spo2Min : null, dipsH: tst && rs.length > 120 ? dips.length / (tst / 60) : null,
      hr: all.hr, hrMin: Math.min(...sleepEp.map(e => e.hr ?? Infinity)), resp: median(sleepEp.map(e => e.resp ?? NaN)),
      snoreMe: mine.length, snoreEpisodes: episodes('me'), snoreMin: ep.filter(e => e.me >= 2).length / 2, snoreOther: snores.filter(s => s.who === 'other').length, otherEpisodes: episodes('other'),
      snoreUnknown: snores.filter(s => s.who === 'unknown').length, events: solid.length, weak: ap.events.length - solid.length, eventsH: evalH >= 1 ? solid.length / evalH : null, evalH,
      longest: Math.max(0, ...solid.map(e => e.dur)), eegOk,
    },
  };
}

/** Destaques da noite, em frases. */
export function highlights(r) {
  const s = r.sum, h = [], N = p => POS_NAMES[p].toLowerCase(), P = Object.entries(r.byPos).filter(([p, x]) => p !== 'sentado' && x.min >= 20);
  if (s.sleep < 20) return [{ k: 'warn', t: 'Gravação curta demais para tirar conclusões sobre a noite.' }];
  const deepIn = Object.entries(r.entries[STAGE.D]).sort((a, b) => b[1] - a[1]);
  if (deepIn.length) { const n = deepIn.reduce((a, b) => a + b[1], 0); h.push({ k: 'info', t: `Você entrou em sono profundo ${n} ${n === 1 ? 'vez' : 'vezes'}, ${deepIn[0][1]} delas ${pose(deepIn[0][0])}.` }); }
  if (P.length > 1) {
    const top = k => P.slice().sort((a, b) => b[1][k] - a[1][k]);
    const d = top('deep'); if (d[0][1].deep - d[d.length - 1][1].deep > 5) h.push({ k: 'info', t: `Mais sono profundo ${pose(d[0][0])} (${d[0][1].deep.toFixed(0)}% do tempo) do que ${pose(d[d.length - 1][0])} (${d[d.length - 1][1].deep.toFixed(0)}%).` });
    const n = top('snoreH'); if (n[0][1].snoreH > 15) h.push({ k: 'info', t: `Você roncou mais ${pose(n[0][0])}: ${n[0][1].snoreH.toFixed(0)} roncos por hora, contra ${n[n.length - 1][1].snoreH.toFixed(0)} ${pose(n[n.length - 1][0])}.` });
    const a = top('eventsH'); if (a[0][1].events >= 3) h.push({ k: 'warn', t: `As possíveis pausas respiratórias se concentraram ${pose(a[0][0])} (${a[0][1].eventsH.toFixed(1).replace('.', ',')} por hora).` });
  }
  if (r.hasAudio && !s.snoreMe) h.push({ k: 'good', t: s.snoreUnknown ? 'Nenhum ronco foi atribuído com segurança a você; há roncos não identificados.' : 'Nenhum ronco seu foi detectado.' });
  if (s.eventsH !== null && s.events === 0) h.push({ k: 'good', t: 'Nenhuma possível pausa respiratória com evidência suficiente.' });
  if (s.gap > 5) h.push({ k: 'warn', t: `Faltam ${s.gap.toFixed(0)} min de dados da faixa (desconexão ou tela apagada).` });
  if (s.eegOk < 70) h.push({ k: 'warn', t: `O EEG só foi legível em ${s.eegOk.toFixed(0)}% da noite: ajuste a faixa. As fases são menos confiáveis.` });
  return h;
}
export const pose = p => ({ costas: 'de costas', esquerda: 'do lado esquerdo', direita: 'do lado direito', brucos: 'de bruços', sentado: 'sentado' })[p];
