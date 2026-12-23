// Noite sintética (com gabarito conhecido) para demonstração e testes.
import { FAST_HZ as HZ, NF, NS, NE, EPOCH } from './signals.js';
import { MIN } from './store.js';

export function rng(seed) { return () => { seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
export const DEMO_CALIB = { sentado: [0.1, 0, 0.99], costas: [-0.95, 0.05, 0.3], esquerda: [-0.1, -0.97, 0.2], direita: [-0.1, 0.97, 0.2] };

export function synthNight({ hours = 7.5, seed = 7, apnea = 1, snore = 1 } = {}) {
  const r = rng(seed), g = () => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());
  const M = Math.round(hours * 60), nE = M * 2, chunks = [], truth = { stages: [], pos: [], apneas: [], mine: 0, other: 0, who: new Map() };
  // Ciclos de ~90 min: profundo no começo da noite, REM no fim.
  const cycle = c => [['L', 18], ['D', Math.max(4, 38 - c * 9)], ['L', 16 + c * 5], ['R', 8 + c * 8], ['W', c % 2 ? 2 : 0]];
  const plan = [['W', 12]]; for (let c = 0; c < 7; c++) plan.push(...cycle(c));
  for (const [s, m] of plan) for (let i = 0; i < m * 2 && truth.stages.length < nE; i++) truth.stages.push(s);
  while (truth.stages.length < nE) truth.stages.push('L');
  const seq = ['costas', 'esquerda', 'costas', 'direita', 'esquerda', 'costas', 'direita', 'brucos', 'direita'], hold = nE / seq.length;
  for (let e = 0; e < nE; e++) truth.pos.push(seq[Math.min(seq.length - 1, Math.floor(e / hold))]);
  for (let m = 0; m < M; m++) chunks.push({ night: 0, m, events: [], fast: new Float32Array(MIN * HZ * NF), slow: new Float32Array(MIN * NS), ep: new Float32Array(MIN / EPOCH * NE) });
  // Pausas: só de costas, dormindo
  if (apnea) for (let e = 30; e < nE - 4; e++) if (truth.pos[e] === 'costas' && 'LR'.includes(truth.stages[e]) && truth.stages[e + 2] !== 'W' && r() < 0.10 * apnea) { truth.apneas.push({ t: e * EPOCH + 5, dur: 14 + r() * 14 }); e += 4; }
  const inAp = t => truth.apneas.find(a => t >= a.t && t < a.t + a.dur), afterAp = t => truth.apneas.find(a => t >= a.t + a.dur && t < a.t + a.dur + 8);

  const P = { W: [3.6, 2.6, 3.4, 1.3, 3.2, 3.0], L: [5.0, 3.3, 2.3, 2.1, 1.6, 0.6], D: [7.0, 3.7, 2.3, 1.7, 1.1, 0.4], R: [4.2, 3.4, 2.1, 0.9, 1.8, 0.1] };
  for (let e = 0; e < nE; e++) {
    const s = truth.stages[e], f = [4]; for (const v of P[s]) f.push(Math.exp(v + g() * 0.25));
    f.push(Math.max(0, { W: 0.05, L: 0.07, D: 0.55, R: 0.03 }[s] + g() * 0.03), Math.max(0, Math.round({ W: 2, L: 0.2, D: 0, R: 5 }[s] + g())), Math.max(0, Math.round({ W: 0, L: 2.5, D: 0.8, R: 0 }[s] + g() * 0.8)));
    chunks[Math.floor(e / 2)].ep.set(f, (e % 2) * NE);
  }
  // Respiração, movimento, som
  const G = { ...DEMO_CALIB, brucos: DEMO_CALIB.costas.map(x => -x) };
  let ph = 0, ph2 = 0, dip = 0; const evs = [];
  const add = (t, me) => {
    const b = me ? [-1.4, -.6, -.5, -.7, -1.1, -1.6, -2.1, -2.6, -3] : [-2.6, -1.8, -.8, -.45, -.6, -1, -1.5, -2, -2.4];
    const ev = { t, dur: 0.9 + r() * 0.5, db: (me ? -38 : -47) + g() * 2, snr: 18, f0: me ? 88 + g() * 6 : 172 + g() * 10, voiced: 0.6 + r() * 0.2, bands: b.map(v => v + g() * 0.08) };
    evs.push(ev); chunks[Math.floor(t / 60)]?.events.push(ev); truth[me ? 'mine' : 'other']++; truth.who.set(t, me ? 'me' : 'other');
  };
  let bumpUntil = 0, other = 0;
  for (let i = 0; i < M * 60 * HZ; i++) {
    const t = i / HZ, e = Math.floor(t / EPOCH), s = truth.stages[e], c = chunks[Math.floor(i / (60 * HZ))], k = (i % (60 * HZ)) * NF, ap = inAp(t);
    const turn = e && truth.pos[e] !== truth.pos[e - 1] && t - e * EPOCH < 8;
    if ((s === 'W' && r() < 0.01) || (afterAp(t) && r() < 0.05)) bumpUntil = t + 1.5;
    const mv = turn || t < bumpUntil, p0 = ph;
    ph += (0.24 + 0.02 * Math.sin(t / 97)) / HZ; ph2 += 0.283 / HZ;
    const amp = ap ? 0.0002 : 0.004, br = amp * Math.sin(2 * Math.PI * ph), v = G[truth.pos[e]];
    c.fast[k] = v[0] + br * 0.7 + g() * 0.0004 + (mv ? g() * 0.05 : 0); c.fast[k + 1] = v[1] + br * 0.5 + g() * 0.0004 + (mv ? g() * 0.05 : 0);
    c.fast[k + 2] = v[2] + br + g() * 0.0004 + (mv ? g() * 0.05 : 0); c.fast[k + 3] = 0.8 + Math.abs(g()) * 0.3 + (mv ? 30 : 0); c.fast[k + 4] = 5e5 + g() * 200;
    let db = -66 + g();
    if (snore && Math.floor(ph) !== Math.floor(p0) && !ap && 'LD'.includes(s) && truth.pos[e] === 'costas' && Math.sin(t / 700) > -0.4) add(t + g() * 0.12, true);
    if (i % (60 * HZ * 20) === 0) other = r() < 0.3 * snore ? 1 : 0;
    if (other && Math.floor(ph2) !== Math.floor(ph2 - 0.283 / HZ)) add(t + g() * 0.12, false);
    for (let q = evs.length - 1; q >= 0 && q > evs.length - 4; q--) if (t >= evs[q].t && t < evs[q].t + evs[q].dur) db = Math.max(db, evs[q].db);
    c.fast[k + 5] = db;
    if (i % HZ === 0) {
      const a = truth.apneas.find(x => t > x.t + 10 && t < x.t + x.dur + 14);
      dip += ((a ? 7 : 0) - dip) * (a ? 0.12 : 0.16);
      const hr = { W: 66, L: 57, D: 53, R: 61 }[s] + (afterAp(t) ? 10 : 0) + g() * 0.8;
      c.slow.set([hr, mv ? 0.2 : 0.9, 0.42 + dip / 110 + g() * 0.004, mv ? 0.3 : 0.95], (i / HZ % 60) * NS);
    }
  }
  for (const c of chunks) c.events.sort((a, b) => a.t - b.t);
  return { chunks, truth };
}
