import assert from 'node:assert/strict';
import { decodeMessage } from '../js/muse.js';
import { eegFeatures, ppgFeatures, EP, SignalHub } from '../js/signals.js';
import { SnoreDetector, RATE } from '../js/audio.js';
import { analyze, highlights, STAGE, attributeSnores, respiration, calibrationProblem, feat } from '../js/analysis.js';
import { synthNight, DEMO_CALIB, rng } from '../js/demo.js';
import { assemble } from '../js/store.js';
let n = 0; const ok = (name, f) => { f(); n++; console.log('ok  ' + name); };

export function packLE(vals, width) { const out = []; let acc = 0n, bits = 0n; for (const v of vals) { acc |= BigInt(v) << bits; bits += BigInt(width); while (bits >= 8n) { out.push(Number(acc & 255n)); acc >>= 8n; bits -= 8n; } } return out; }
const pkt = (tag, first, ...subs) => { const b = [0, 1, 0, 0, 0, 0, 0, 0, 0, tag, 0, 0, 0, 0, ...first]; for (const [t, d] of subs) b.push(t, 0, 0, 0, 0, ...d); b[0] = b.length; return b; };

ok('decodifica EEG, óptico, IMU e bateria, com vários pacotes por mensagem', () => {
  const got = { eeg: [], opt: [], imu: [], bat: [] };
  const h = { eeg: v => got.eeg.push(v), optics: v => got.opt.push(v), imu: (a, g) => got.imu.push([a, g]), battery: v => got.bat.push(v) };
  const eeg = packLE(Array.from({ length: 16 }, (_, i) => 8192 + i * 10), 14), opt = packLE([100001, 200002, 300003, 400004, 5, 6, 7, 8, 9, 10, 11, 1048575], 20);
  const imu = new Uint8Array(new Int16Array(Array.from({ length: 18 }, (_, i) => (i % 6 === 2 ? 16384 : -i))).buffer);
  const msg = Uint8Array.from([...pkt(0x11, eeg, [0x34, opt], [0x47, imu]), ...pkt(0x47, imu, [0x11, eeg]), ...pkt(0x88, [0, 80, 1, 2, 3])]);
  assert.equal(decodeMessage(msg, h), 3);
  assert.equal(got.eeg.length, 8); assert.ok(Math.abs(got.eeg[1][2] - 60 * 0.0885) < 1e-9);
  assert.equal(got.opt.length, 3); assert.deepEqual(got.opt[0], { red: [100001, 200002], ir: [300003, 400004], kind: 730 }); assert.equal(got.opt[2].ir[1], 1048575);
  assert.equal(got.imu.length, 6); assert.ok(Math.abs(got.imu[0][0][2] - 1) < 0.001); assert.deepEqual(got.bat, [80]);
});

ok('pacote truncado não derruba o decodificador', () => { for (let l = 0; l < 60; l++) decodeMessage(new Uint8Array(l).fill(0x11), {}); });

const r = rng(3), g = () => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());
ok('EEG: ondas lentas, fusos e olhos aparecem nas medidas certas', () => {
  const N = 7680, mk = f => [0, 1, 2, 3].map(c => Array.from({ length: N }, (_, i) => f(i / 256, c) + g() * 4 + 12 * Math.sin(2 * Math.PI * 50 * i / 256)));
  const deep = eegFeatures(mk(t => 60 * Math.sin(2 * Math.PI * 0.9 * t))), wake = eegFeatures(mk(t => 20 * Math.sin(2 * Math.PI * 10 * t)));
  const spin = eegFeatures(mk(t => (t % 6 < 1 ? 22 * Math.sin(2 * Math.PI * 13.5 * t) : 0))), rem = eegFeatures(mk((t, c) => (t % 3 < 0.6 ? (c === 1 ? 1 : c === 2 ? -1 : 0) * 50 * Math.sin(2 * Math.PI * t / 1.2) : 0)));
  assert.ok(deep[EP.slow] > 0.9 && wake[EP.slow] < 0.05); assert.ok(deep[EP.delta] > 20 * wake[EP.delta]); assert.ok(wake[EP.alpha] > 20 * deep[EP.alpha]);
  assert.ok(spin[EP.spindle] >= 4 && spin[EP.spindle] <= 6, 'fusos ' + spin[EP.spindle]); assert.ok(rem[EP.eye] >= 7, 'olhos ' + rem[EP.eye]); assert.equal(deep[EP.eye], 0);
  assert.equal(eegFeatures(mk(() => 0).map(x => x.fill(0)))[EP.good], 0);
});

ok('pulso e razão óptica', () => {
  for (const [bpm, R] of [[48, 0.4], [63, 0.55], [95, 0.45]]) {
    const w = i => Math.sin(2 * Math.PI * bpm / 60 * i / 64) + 0.3 * Math.sin(4 * Math.PI * bpm / 60 * i / 64), sig = (dc, a) => Array.from({ length: 640 }, (_, i) => dc * (1 - a * w(i)) + g() * dc * 0.0003);
    const f = ppgFeatures([sig(3e5, 0.005 * R), sig(3e5, 0.005 * R)], [sig(5e5, 0.005), sig(5e5, 0.005)]);
    assert.ok(Math.abs(f.hr - bpm) < 2, `bpm ${bpm} -> ${f.hr}`); assert.ok(Math.abs(f.ratio - R) < 0.03, `R ${R} -> ${f.ratio}`);
  }
});

// Áudio sintetizado: ronco = trem de pulsos grave; fala = sílabas curtas irregulares; CPAP = chiado constante.
export function audioScene(sec, { snore = false, talk = false, hiss = 0.0006 } = {}) {
  const x = new Float32Array(sec * RATE); let lp = 0, next = 1, end = 0;
  for (let i = 0; i < x.length; i++) {
    const t = i / RATE; lp += 0.12 * (g() * hiss * 4 - lp); x[i] = lp + g() * hiss * 0.2;
    if (snore) { const p = t % 4.1; if (p < 1.2) x[i] += 0.05 * Math.sin(Math.PI * p / 1.2) * ((p * 90 % 1) < 0.25 ? Math.sin(2 * Math.PI * 260 * p) : 0.15 * g()); }
    if (talk) { if (t > next) { end = t + 0.08 + r() * 0.15; next = end + 0.05 + r() * 0.3; } if (t < end) x[i] += 0.05 * Math.sin(2 * Math.PI * 180 * t) * Math.sin(2 * Math.PI * 900 * t); }
  }
  return x;
}
function detect(x) { const ev = [], clips = []; const d = new SnoreDetector({ onEvent: e => ev.push(e), onClip: c => clips.push(c) }); for (let i = 0; i + 1024 <= x.length; i += 1024) d.frame(x.subarray(i, i + 1024), i / RATE); return { ev, clips }; }
const flat = respiration(new Float32Array(300 * 5 * 6));
ok('ronco é detectado, com e sem chiado de CPAP; silêncio e fala não viram ronco', () => {
  for (const hiss of [0.0006, 0.004]) { const { ev, clips } = detect(audioScene(120, { snore: true, hiss })), s = attributeSnores(ev, flat, { alone: true }); assert.ok(s.length >= 24 && s.length <= 31, `hiss ${hiss}: ${s.length}/29`); assert.equal(clips.length, 1); }
  assert.equal(attributeSnores(detect(audioScene(120)).ev, flat, { alone: true }).length, 0);
  const t = attributeSnores(detect(audioScene(120, { talk: true })).ev, flat, { alone: true }).length; assert.ok(t <= 4, 'fala: ' + t);
});

ok('noite completa contra gabarito', () => {
  for (const seed of [7, 21, 99]) {
    const { chunks, truth } = synthNight({ seed }), t0 = Date.now(), a = analyze(assemble(chunks, 0), { calib: DEMO_CALIB });
    const map = { W: 0, R: 1, L: 2, D: 3 }, acc = truth.stages.filter((s, i) => map[s] === a.epochs[i].stage).length / truth.stages.length;
    const pos = truth.pos.filter((p, i) => p === a.epochs[i].pos).length / truth.pos.length;
    const near = (x, y) => Math.abs(x.t - y.t) < 12, solid = a.resp.filter(e => e.level !== 'fraco'), hit = truth.apneas.filter(x => solid.some(y => near(x, y))).length, fp = solid.filter(y => !truth.apneas.some(x => near(x, y))).length;
    const by = w => a.snores.filter(s => s.who === w).length;
    console.log(`    seed ${seed}: fases ${(100 * acc).toFixed(0)}% posição ${(100 * pos).toFixed(0)}% pausas ${hit}/${truth.apneas.length} falsas ${fp} | roncos eu ${by('me')}/${truth.mine} outra ${by('other')}/${truth.other} ? ${by('unknown')} | ${Date.now() - t0} ms`);
    console.log('    ' + highlights(a).map(h => h.t).join(' '));
    assert.ok(acc > 0.8); assert.ok(pos > 0.97); assert.ok(hit / truth.apneas.length > 0.8); assert.ok(fp <= 3);
    const wrong = a.snores.filter(s => s.who !== 'unknown' && truth.who.get(s.t) !== s.who).length, right = a.snores.filter(s => truth.who.get(s.t) === s.who).length;
    console.log(`    dono do ronco: ${right} certos, ${wrong} trocados`);
    assert.ok(wrong < truth.who.size * 0.03); assert.ok(right > truth.who.size * 0.85);
  }
});
ok('mesmo timbre nos dois: decide só pela respiração, ou admite que não sabe', () => {
  const { chunks, truth } = synthNight({ seed: 7 }), d = assemble(chunks, 0), b = d.events[0].bands;
  d.events.forEach(e => { e.bands = b.map(v => v + g() * 0.08); e.f0 = 110 + g() * 5; e.db = -42 + g(); e.voiced = 0.7; });
  const a = analyze(d, { calib: DEMO_CALIB }), w = a.snores.filter(s => s.who !== 'unknown'), bad = w.filter(s => truth.who.get(s.t) !== s.who).length;
  console.log(`    timbre igual: ${w.length} atribuídos, ${bad} trocados, ${a.snores.length - w.length} sem dono`); assert.ok(bad < w.length * 0.35);
});
ok('microfone 100x mais baixo ainda detecta, e o trecho salvo sai audível', () => {
  const x = audioScene(120, { snore: true }).map(v => Math.round(v * 0.01 * 32768) / 32768), { ev, clips } = detect(x);
  assert.ok(Math.abs(ev.length - 29) <= 3, String(ev.length)); assert.ok(clips[0].pcm.some(v => v > 25000));
  assert.equal(detect(new Float32Array(60 * RATE)).ev.length, 0);
});
ok('resposta "Eu"/"Ela"/"Não é ronco" entra na contagem, mesmo sendo a única', () => {
  const { ev, clips } = detect(audioScene(120, { snore: true })), t = clips[0].t, inn = ev.filter(e => e.t >= t - 1 && e.t < t + 10), f = inn.map(feat);
  const n = (label) => attributeSnores(ev, flat, { marks: [{ t, label }], voices: { [label]: f } });
  assert.ok(n('me').length >= 27 && n('me').every(s => s.who === 'me')); assert.ok(n('other').every(s => s.who === 'other')); assert.equal(n('none').length, 0);
  // sons irregulares demais para a regra, mas confirmados pela pessoa
  const odd = inn.slice(0, 2); assert.equal(attributeSnores(odd, flat, { marks: [{ t, label: 'me' }] }).length, odd.length);
});
ok('aprende a voz: noite seguinte sem resposta reconhece "Eu"', () => {
  const { ev } = detect(audioScene(120, { snore: true })); assert.ok(attributeSnores(ev, flat, { voices: { me: ev.slice(0, 8).map(feat) } }).every(s => s.who === 'me'));
});
ok('noite sem pausas nem ronco não inventa eventos', () => {
  const a = analyze(assemble(synthNight({ apnea: 0, snore: 0, seed: 5 }).chunks, 0), { calib: DEMO_CALIB }); assert.equal(a.sum.events, 0); assert.equal(a.snores.length, 0);
});
ok('noite vazia, curta ou sem faixa não quebra', () => {
  analyze(assemble([], 0)); const c = synthNight({ hours: 0.1 }).chunks; highlights(analyze(assemble(c, 0)));
  for (const x of c) { x.ep.fill(NaN); x.slow.fill(NaN); for (let i = 0; i < x.fast.length; i++) if (i % 6 < 5) x.fast[i] = NaN; }
  const a = analyze(assemble(c, 0)); assert.equal(a.sum.sleep, 0); JSON.stringify(a);
});
ok('calibração confusa é recusada', () => { assert.equal(calibrationProblem(DEMO_CALIB), null); assert.ok(calibrationProblem({ ...DEMO_CALIB, direita: DEMO_CALIB.costas })); });
ok('gravação ponta a ponta: amostras com tremor e queda viram épocas', () => {
  let now = 1000; const hub = new SignalHub(() => now), eps = []; let fastN = 0;
  hub.sink = { start: 1000, fast: () => fastN++, slow() {}, epoch: (i, f) => eps.push([i, f]) };
  for (let b = 0; b < 64 * 200; b++) { now = 1000 + b / 64 + r() * 0.05 + (b > 6400 ? 100 : 0); for (let k = 0; k < 4; k++) hub.onEeg([1, 2, 3, 4].map(() => g() * 15)); hub.onOptics({ red: [1, 1], ir: [1, 1], kind: 730 }); }
  assert.deepEqual(eps.map(e => e[0]).slice(0, 5), [0, 1, 2, 7, 8]); assert.ok(eps.every(e => e[1][0] === 4));
});
console.log(`\n${n} testes passaram`);
