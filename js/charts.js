import { STAGE_NAMES, POS, POS_NAMES, WHO } from './analysis.js';
import { EPOCH } from './signals.js';

export function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'class') e.className = v; else if (k in e && k !== 'list') e[k] = v; else e.setAttribute(k, v);
  }
  e.append(...kids.flat(9).filter(x => x !== null && x !== undefined && x !== false));
  return e;
}
const s = (tag, a = {}, text) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const k in a) e.setAttribute(k, a[k]); if (text !== undefined) e.textContent = text; return e; };
export const hm = sec => new Date(sec * 1000).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
export const dur = min => { if (!Number.isFinite(min)) return '–'; const m = Math.round(min); return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`; };
export const num = (v, d = 0, u = '') => (v === null || !Number.isFinite(v) ? '–' : v.toFixed(d).replace('.', ',') + u);
export const COLORS = ['var(--W)', 'var(--R)', 'var(--L)', 'var(--D)', 'var(--S)'];
export const legend = items => h('div', { class: 'legend' }, items.map(([c, t]) => h('span', {}, h('i', { style: `background:${c}` }), t)));

/** Linha do tempo interativa: várias faixas, um só eixo de horas. */
export function timeline(r, start) {
  const E = r.epochs, total = E.length * EPOCH, wrap = h('div'), read = h('div', { class: 'read', 'aria-live': 'polite' }), box = h('div');
  let a = 0, b = total, cur = null;
  const setZoom = (span, mid = cur ?? (a + b) / 2) => { span = Math.min(span, total); a = Math.max(0, Math.min(total - span, mid - span / 2)); b = a + span; draw(); };
  const zooms = [['Noite toda', Infinity], ['2 h', 7200], ['30 min', 1800]];
  const seg = h('div', { class: 'row seg' }, zooms.map(([t, z]) => h('button', { onclick: () => setZoom(z), 'data-z': z }, t)),
    h('button', { 'aria-label': 'Mais cedo', onclick: () => setZoom(b - a, (a + b) / 2 - (b - a) * 0.8) }, '◀'), h('button', { 'aria-label': 'Mais tarde', onclick: () => setZoom(b - a, (a + b) / 2 + (b - a) * 0.8) }, '▶'));
  const posUsed = POS.filter(p => E.some(e => e.pos === p));

  function draw() {
    const W = Math.max(300, box.clientWidth || 340), L = 78, R = W - 6, X = t => L + (t - a) / (b - a) * (R - L), vis = x => x.t + (x.dur || 0) >= a && x.t <= b;
    let y = 0; const g = s('g');
    const title = t => { g.append(s('text', { x: 0, y: y + 14, class: 't' }, t)); y += 22; };
    const label = (t, yy) => g.append(s('text', { x: 0, y: yy + 4 }, t)), rule = yy => g.append(s('line', { x1: L, x2: R, y1: yy, y2: yy, stroke: 'var(--line)' }));
    const i0 = Math.floor(a / EPOCH), i1 = Math.min(E.length, Math.ceil(b / EPOCH));
    const steps = (get, row, color, ht) => {        // blocos contínuos por categoria
      for (let i = i0; i < i1;) { const v = get(E[i]); let j = i + 1; while (j < i1 && get(E[j]) === v) j++; if (v !== null && v !== undefined && row(v) >= 0) { const x = Math.max(L, X(i * EPOCH)), x2 = Math.min(R, X(j * EPOCH)); g.append(s('rect', { x, y: row(v), width: Math.max(1, x2 - x), height: ht, rx: 2, fill: color(v) })); } i = j; }
    };
    title('Fases do sono');
    const rows = E.some(e => e.stage === 4) ? [0, 1, 2, 3, 4] : [0, 1, 2, 3], y0 = y;
    rows.forEach((k, i) => { label(STAGE_NAMES[k], y0 + i * 20 + 8); rule(y0 + i * 20 + 17); });
    steps(e => e.stage, k => y0 + rows.indexOf(k) * 20 + 1, k => COLORS[k], 14); y += rows.length * 20 + 10;
    title('Posição da cabeça');
    if (posUsed.length) {
      const y1 = y, short = { costas: 'Costas', esquerda: 'Esquerda', direita: 'Direita', brucos: 'Bruços', sentado: 'Sentado' };
      posUsed.forEach((p, i) => { label(short[p], y1 + i * 18 + 7); rule(y1 + i * 18 + 15); });
      steps(e => e.pos, p => y1 + posUsed.indexOf(p) * 18 + 1, () => 'var(--dim)', 12); y += posUsed.length * 18 + 10;
    } else { g.append(s('text', { x: L, y: y + 8 }, 'Calibre as posições para ver esta faixa.')); y += 24; }
    if (r.hasAudio) {
      title('Ronco');
      for (const w of ['me', 'other', 'unknown']) {
        const l = r.snores.filter(x => x.who === w); if (!l.length && w === 'unknown') continue;
        label({ me: 'Você', other: 'Outra', unknown: 'Quem?' }[w], y + 7);
        let last = -9; for (const x of l.filter(vis)) { const p = X(x.t); if (p < L || p - last < 1.5) continue; last = p; g.append(s('line', { x1: p, x2: p, y1: y, y2: y + 13, stroke: w === 'me' ? 'var(--W)' : 'var(--dim)', 'stroke-width': 1.5 })); }
        rule(y + 16); y += 20;
      }
      y += 8;
    }
    title('Possíveis pausas respiratórias'); rule(y + 16);
    for (const x of r.resp.filter(vis)) { const p = Math.max(L + 4, X(x.t + x.dur / 2)), f = x.level === 'forte', z = f ? 6 : 4.5; g.append(s('path', { d: `M${p - z} ${y + 14}L${p} ${y + 14 - z * 2}L${p + z} ${y + 14}Z`, fill: x.level === 'fraco' ? 'none' : 'var(--bad)', stroke: 'var(--bad)' })); }
    label('▲ = evidência', y + 9); y += 30;
    const line = (name, key, color, minSpan, digits = 0) => {
      title(name); const vals = E.map(e => e[key]).filter(Number.isFinite); if (!vals.length) { g.append(s('text', { x: L, y: y + 8 }, 'Sem leitura confiável.')); y += 26; return; }
      let lo = Math.min(...vals), hi = Math.max(...vals); if (hi - lo < minSpan) { const m = (hi + lo) / 2; lo = Math.max(0, m - minSpan / 2); hi = lo + minSpan; }
      const H = 58, Y = v => y + H - (v - lo) / (hi - lo) * H; for (const v of [hi, lo]) { label(num(v, digits), Y(v)); rule(Y(v)); }
      let d = '', pen = false; const st = Math.max(1, Math.floor((i1 - i0) / (R - L)));
      for (let i = i0; i < i1; i += st) { const v = E[i][key]; if (!Number.isFinite(v)) { pen = false; continue; } const px = X((i + 0.5) * EPOCH); if (px < L || px > R) continue; d += (pen ? 'L' : 'M') + px.toFixed(1) + ' ' + Y(v).toFixed(1); pen = true; }
      g.append(s('path', { d, fill: 'none', stroke: color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' })); y += H + 16;
    };
    line('SpO₂ estimado, mínimo a cada 30 s (%)', 'spo2Min', 'var(--accent)', 6); line('Pulso (bpm)', 'hr', 'var(--accent)', 12);
    line('Ondas delta (% do EEG)', 'delta', 'var(--accent)', 20); line('Respirações por minuto', 'resp', 'var(--accent)', 6); line('Segundos em movimento a cada 30 s', 'move', 'var(--accent)', 10);
    const span = b - a, step = span > 14400 ? 7200 : span > 5400 ? 3600 / 2 : span > 2400 ? 900 : 300;
    for (let t = Math.ceil((start + a) / step) * step - start; t <= b; t += step) { const x = X(t); g.append(s('line', { x1: x, x2: x, y1: 20, y2: y, stroke: 'var(--line)', 'stroke-dasharray': '2 4' }), s('text', { x, y: y + 14, 'text-anchor': x > R - 20 ? 'end' : x < L + 20 ? 'start' : 'middle' }, hm(start + t))); }
    const cross = s('line', { y1: 20, y2: y, stroke: 'var(--ink)', 'stroke-width': 1, visibility: 'hidden' });
    const svg = s('svg', { viewBox: `0 0 ${W} ${y + 20}`, height: y + 20, role: 'img', tabindex: 0, 'aria-label': 'Linha do tempo da noite. Use as setas para percorrer.' });
    svg.append(g, cross);
    const show = t => {
      cur = Math.max(a, Math.min(b - 1, t)); const i = Math.floor(cur / EPOCH), e = E[i]; if (!e) return; const x = X((i + 0.5) * EPOCH); cross.setAttribute('x1', x); cross.setAttribute('x2', x); cross.setAttribute('visibility', 'visible');
      const at = i * EPOCH, ev = r.resp.find(q => q.t < at + EPOCH && q.t + q.dur > at), sn = {}; r.snores.forEach(q => { if (q.t >= at && q.t < at + EPOCH) sn[q.who] = (sn[q.who] || 0) + 1; });
      read.replaceChildren(h('div', {}, h('b', {}, hm(start + at)), ' · ', e.stage === null ? 'Sem dados da faixa' : STAGE_NAMES[e.stage], e.pos ? ' · ' + POS_NAMES[e.pos] : ''),
        h('div', { class: 'dim' }, `SpO₂ ${num(e.spo2)}% · pulso ${num(e.hr)} · respiração ${num(e.resp)}/min · delta ${num(e.delta)}% · alfa ${num(e.alpha)}%`),
        Object.keys(sn).length ? h('div', {}, 'Roncos: ' + Object.entries(sn).map(([w, n]) => `${WHO[w].toLowerCase()} ${n}`).join(', ')) : '',
        ev ? h('div', {}, `▲ ${Math.round(ev.dur)} s, evidência ${ev.level}: ${ev.why.join(', ')}`) : '');
    };
    const mv = e => { const q = svg.getBoundingClientRect(); show(a + ((e.clientX - q.left) * W / q.width - L) / (R - L) * (b - a)); };
    svg.addEventListener('pointermove', mv); svg.addEventListener('pointerdown', mv);
    svg.addEventListener('keydown', e => { const k = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (k) { e.preventDefault(); show((cur ?? a) + k * EPOCH); } });
    box.replaceChildren(svg); if (cur !== null && cur >= a && cur <= b) show(cur);
    seg.querySelectorAll('[data-z]').forEach(x => x.setAttribute('aria-pressed', Math.abs(Math.min(total, +x.dataset.z) - (b - a)) < 1));
  }
  read.append(h('span', { class: 'dim' }, 'Toque ou arraste no gráfico para ver o que acontecia em cada momento.'));
  wrap.append(seg, read, box);
  requestAnimationFrame(draw); let w0 = innerWidth; const rs = () => { if (!wrap.isConnected) return removeEventListener('resize', rs); if (innerWidth !== w0) { w0 = innerWidth; draw(); } }; addEventListener('resize', rs);
  return wrap;
}

/** Barras por noite; toque mostra valor e recursos usados. */
export function nightBars(list, val, fmt, describe) {
  const read = h('div', { class: 'read', style: 'min-height:62px' }, h('span', { class: 'dim' }, 'Toque em uma barra para ver a noite.')), W = 340, H = 150, n = list.length, bw = Math.min(24, (W - 44) / n - 2), v = list.map(val), max = Math.max(...v.filter(Number.isFinite), 1e-6);
  const svg = s('svg', { viewBox: `0 0 ${W} ${H + 24}`, role: 'group', 'aria-label': 'Valor por noite' });
  for (const k of [0, 0.5, 1]) { const y = H - k * (H - 14); svg.append(s('line', { x1: 40, x2: W, y1: y, y2: y, stroke: 'var(--line)' }), s('text', { x: 0, y: y + 4 }, fmt(max * k))); }
  list.forEach((x, i) => {
    const cx = 44 + (i + 0.5) * (W - 48) / n, hh = Number.isFinite(v[i]) ? Math.max(2, v[i] / max * (H - 14)) : 0, r = Math.min(4, hh, bw / 2);
    const bar = s('path', { d: `M${cx - bw / 2} ${H}v${-(hh - r)}q0 ${-r} ${r} ${-r}h${bw - 2 * r}q${r} 0 ${r} ${r}v${hh - r}z`, fill: 'var(--accent)' }), hit = s('rect', { x: cx - (W - 48) / n / 2, y: 0, width: (W - 48) / n, height: H + 24, fill: 'transparent', tabindex: 0, role: 'button', 'aria-label': `${describe(x)}: ${fmt(v[i])}` });
    const sel = () => { svg.querySelectorAll('path').forEach(p => p.setAttribute('opacity', 0.45)); bar.setAttribute('opacity', 1); read.replaceChildren(h('b', {}, fmt(v[i])), h('div', { class: 'dim' }, describe(x))); };
    hit.addEventListener('pointerenter', sel); hit.addEventListener('click', sel); hit.addEventListener('focus', sel); svg.append(bar, hit);
    if (n < 9 || i % Math.ceil(n / 7) === 0) svg.append(s('text', { x: cx, y: H + 17, 'text-anchor': 'middle' }, new Date(x.start * 1000).toLocaleDateString('pt-BR', { day: 'numeric', month: 'numeric' })));
  });
  return h('div', {}, svg, read);
}
