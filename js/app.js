import { Muse } from './muse.js?v=2';
import { SignalHub, EPOCH } from './signals.js';
import { Mic, wavBlob } from './audio.js?v=3';
import * as db from './store.js';
import { analyze, highlights, calibrationProblem, feat, STAGE, STAGE_NAMES, POS_NAMES, pose, WHO } from './analysis.js?v=3';
import { h, timeline, nightBars, legend, COLORS, hm, dur, num } from './charts.js';

const view = document.getElementById('view'), toastEl = document.getElementById('toast');
const TAGS = [['chapa', 'Chapa dentária (bruxismo)'], ['strip', 'Strip nasal'], ['cpap', 'CPAP'], ['sozinho', 'Dormi sozinho (todo ronco é meu)'], ['alcool', 'Bebi álcool'], ['cafeina', 'Cafeína depois das 15h'], ['nariz', 'Nariz entupido']];
const SHORT = { chapa: 'Chapa', strip: 'Strip nasal', cpap: 'CPAP', sozinho: 'Sozinho', alcool: 'Álcool', cafeina: 'Cafeína', nariz: 'Nariz entupido' };
const wait = ms => new Promise(r => setTimeout(r, ms));
let toastT; const toast = t => { toastEl.textContent = t; toastEl.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { toastEl.hidden = true; }, 5000); };
const state = (k, t) => h('div', { class: 'state ' + k }, h('b', {}, { ok: '✓', warn: '!', bad: '✕' }[k]), h('span', {}, t));
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

const hub = new SignalHub(), mic = new Mic();
let museState = 'off', museDetail = '';
const muse = new Muse(hub.handlers(), (s, d) => { museState = s; museDetail = d; });
let rec = null, ticker = null, renderId = 0;

// ---------- Tela sempre acesa ----------
let lock = null;
async function keepAwake() {
  try { navigator.bluetooth?.setScreenDimEnabled?.(false); } catch { /* só existe no Bluefy */ }
  try { if (navigator.wakeLock && !lock) { lock = await navigator.wakeLock.request('screen'); lock.addEventListener('release', () => { lock = null; }); } } catch { /* sem suporte */ }
  return !!lock;
}
document.addEventListener('visibilitychange', () => { if (rec && !document.hidden) keepAwake(); });
addEventListener('beforeunload', e => { if (rec) { e.preventDefault(); e.returnValue = ''; } });

// ---------- Rotas ----------
async function route() {
  if (rec) return;
  const [page, arg] = (location.hash.slice(1) || 'noite').split('/'), id = ++renderId;
  document.querySelectorAll('#tabs a').forEach(a => { const on = a.hash.slice(1) === (page === 'relatorio' ? 'noites' : page); a.classList.toggle('on', on); on ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'); });
  clearInterval(ticker);
  let node;
  try { node = await ({ noite: setup, noites: list, relatorio: () => report(+arg), comparar: compare, ajuda: help }[page] || setup)(); }
  catch (e) { console.error(e); node = [h('h1', {}, 'Algo deu errado'), h('p', {}, e.message)]; }
  if (id === renderId) { view.replaceChildren(...[node].flat(9).filter(Boolean)); scrollTo(0, 0); }
}
addEventListener('hashchange', route);

// ---------- Preparar a noite ----------
async function setup() {
  let calib = await db.getKV('calib');
  const saved = await db.getKV('tags', {}), all = await db.nights(), open = all.find(n => n.status === 'recording');
  const mBox = h('div'), aBox = h('div'), cBox = h('div'), go = h('button', { class: 'main', onclick: () => begin() }, 'Começar a gravar'), goNote = h('p', { class: 'small dim', style: 'margin:8px 0 0' });
  let btErr = '';
  const search = async all => { btErr = ''; try { await muse.choose(all); } catch (e) { btErr = e.message; } };
  const connect = h('button', { onclick: () => (muse.wanted ? muse.disconnect() : search(false)) }),
    everything = h('button', { class: 'ghost', onclick: () => search(true) }, 'Não apareceu? Listar todos os aparelhos'), micBtn = h('button', { onclick: async () => {
    micErr = ''; micWait = true;
    try { await Promise.race([mic.start(), wait(20000).then(() => { throw new Error('O microfone não respondeu.'); })]); }
    catch (e) { micErr = e.name === 'NotAllowedError' ? 'O acesso ao microfone foi negado.' : e.message; }
    micWait = false;
  } }, 'Ligar microfone');
  let micErr = '', micWait = false;
  const tags = Object.fromEntries(TAGS.map(([k]) => [k, h('input', { type: 'checkbox', checked: !!saved[k] })]));
  const notes = h('textarea', { rows: 2, placeholder: 'Ex.: jantei tarde, dor nas costas', 'aria-label': 'Observações' }), oxi = h('input', { type: 'number', inputMode: 'numeric', min: 80, max: 100, style: 'width:110px', 'aria-label': 'Leitura do oxímetro de dedo em %' });

  const draw = () => {
    const c = hub.contacts(), names = ['Orelha E', 'Testa E', 'Testa D', 'Orelha D'], tx = { wait: 'Aguardando', off: 'Sem contato', bad: 'Ruim', fair: 'Regular', good: 'Bom' }, on = museState === 'on', L = hub.live;
    connect.textContent = muse.wanted ? 'Desconectar' : 'Conectar a Muse'; everything.hidden = muse.wanted;
    mBox.replaceChildren(!Muse.supported ? noBluetooth() : on ? state('ok', `Conectada${Number.isFinite(L.battery) ? `, bateria ${L.battery.toFixed(0)}%` : ''}`) : muse.wanted ? state('warn', { connecting: 'Conectando…', starting: 'Iniciando sensores…', lost: `Tentando de novo… ${museDetail}` }[museState] || 'Conectando…') : btErr ? h('div', {}, state('bad', 'A faixa não foi conectada.'), h('ul', { class: 'small' }, h('li', {}, 'Feche o app oficial da Muse por completo, no celular e em outros aparelhos: a faixa some da busca quando está conectada a algo.'), h('li', {}, 'Desligue e ligue a faixa. A luz deve piscar, procurando conexão.'), isIOS ? h('li', {}, 'Em Ajustes › Privacidade e Segurança › Bluetooth, deixe o Bluefy ativado.') : '', h('li', {}, 'Use “Listar todos os aparelhos” e escolha o que começa com Muse.')), h('p', { class: 'small dim' }, 'Detalhe: ' + btErr))
        : h('p', { class: 'dim' }, 'Ligue a faixa. Se o app oficial da Muse estiver aberto, feche-o antes.'),
      on ? h('div', { class: 'contacts' }, c.map((k, i) => h('div', { class: { good: 'ok', fair: 'warn' }[k] || 'bad' }, names[i], h('strong', {}, tx[k])))) : '',
      on ? h('p', { class: 'small dim' }, `Pulso ${L.hrConf > 0.5 ? num(L.hr) + ' bpm' : 'aguardando'} · óptico ${L.ratioConf > 0.8 ? 'bom' : 'aguardando sinal estável'}. Fique parado alguns segundos.`) : '',
      on && Number.isFinite(L.battery) && L.battery < 60 ? state('warn', 'Bateria abaixo de 60%: pode não durar a noite.') : '');
    aBox.replaceChildren(mic.active ? state('ok', `Ouvindo. Imite um ronco: a barra deve subir. Sons parecidos com ronco até agora: ${mic.det?.count || 0}.`) : micWait ? h('p', {}, 'Pedindo acesso ao microfone…') : micErr ? state('bad', micErr + ' Sem som não há detecção de ronco. Veja em Ajuda como usar um segundo aparelho.') : h('p', { class: 'dim' }, 'Detecta ronco. Só trechos de 10 s ficam guardados, neste aparelho.'), h('div', { class: 'meter' }, h('i', { style: `width:${mic.active ? Math.max(2, Math.min(100, (mic.level - (mic.det?.floor ?? mic.level)) * 2.5)) : 0}%` })));
    micBtn.hidden = mic.active;
    cBox.replaceChildren(calib ? state('ok', `Calibrado em ${new Date(calib.at).toLocaleDateString('pt-BR')}`) : state('warn', 'Ainda não calibrado. Sem isso o app não sabe qual lado é qual.'));
    calBtn.disabled = !on; go.disabled = !(on || (mic.active && !muse.wanted));
    goNote.textContent = on ? (mic.active ? '' : 'Microfone desligado: a noite será gravada sem ronco.') : mic.active ? 'Sem a faixa, será gravado só o som (útil como segundo aparelho).' : 'Conecte a faixa para começar.';
  };
  const calBtn = h('button', { onclick: async () => { const c = await calibrate(); if (c) { calib = c; await db.setKV('calib', c); toast('Posições calibradas.'); } } }, 'Calibrar posições (1 min)');
  async function begin(resume) {
    const t = Object.fromEntries(Object.entries(tags).map(([k, e]) => [k, e.checked]));
    await db.setKV('tags', t);
    const o = parseFloat(oxi.value);
    if (oxi.value && !(o >= 80 && o <= 100)) return toast('O valor do oxímetro precisa estar entre 80 e 100.');
    const start = Date.now() / 1000;
    await record(resume || { id: Math.round(start * 1000), start, status: 'recording', tags: t, notes: notes.value.trim(), calib, oxi: o || null, audio: mic.active, gaps: [] }, !!resume);
  }
  ticker = setInterval(draw, 500); setTimeout(draw);
  const recent = open && Date.now() / 1000 - (open.lastSeen || open.start) < 4 * 3600;
  return [h('h1', {}, 'Esta noite'), h('p', { class: 'dim' }, 'Prepare tudo sentado na cama e comece a gravar.'),
    open ? h('section', {}, h('h2', {}, 'Gravação interrompida'), h('p', {}, `A noite de ${new Date(open.start * 1000).toLocaleDateString('pt-BR')} às ${hm(open.start)} não foi encerrada. Os dados estão salvos.`), h('div', { class: 'row' },
      recent ? h('button', { onclick: () => (museState === 'on' || mic.active ? begin(open) : toast('Conecte a faixa abaixo e toque de novo em continuar.')) }, 'Continuar gravando') : '', h('button', { onclick: async () => { toast('Analisando…'); await finish(open); } }, 'Encerrar e ver relatório'))) : '',
    h('section', {}, h('h2', {}, '1. Faixa'), mBox, Muse.supported ? h('div', { class: 'row' }, connect, everything) : ''),
    h('section', {}, h('h2', {}, '2. Microfone'), aBox, micBtn),
    h('section', {}, h('h2', {}, '3. Posições'), cBox, calBtn),
    h('section', {}, h('h2', {}, '4. O que você está usando'), TAGS.map(([k, t]) => h('label', { class: 'check' }, tags[k], t)), h('h3', {}, 'Oxímetro de dedo (opcional)'), h('p', { class: 'small dim' }, 'Se tiver um, digite a leitura de agora para ajustar o SpO₂ da faixa.'), h('div', { class: 'row' }, oxi, '%'), h('h3', {}, 'Observações'), notes),
    h('section', {}, h('h2', {}, '5. Celular'), h('p', {}, 'Deixe no carregador, ao lado da cama e do seu lado, com o microfone livre. O app precisa ficar aberto a noite toda; a tela escurece sozinha.'), isIOS ? h('p', {}, h('b', {}, 'No iPhone: '), 'em Ajustes › Tela e Brilho › Bloqueio Automático, escolha “Nunca”. Se a tela bloquear, a gravação para.') : h('p', {}, 'Não troque de aplicativo durante a noite.')),
    go, goNote];
}
function noBluetooth() {
  return h('div', {}, state('bad', 'Este navegador não acessa Bluetooth.'), isIOS
    ? h('p', {}, 'O Safari e o Chrome do iPhone não permitem. Instale o navegador gratuito Bluefy na App Store e abra este mesmo endereço nele.') : h('p', {}, 'Abra esta página no Google Chrome (Android ou Mac).'),
  h('button', { onclick: async () => { try { await navigator.clipboard.writeText(location.href.split('#')[0]); toast('Endereço copiado.'); } catch { toast(location.href.split('#')[0]); } } }, 'Copiar endereço'));
}

// ---------- Calibração guiada ----------
let actx; function beep(f = 660) { try { actx ??= new (window.AudioContext || window.webkitAudioContext)(); actx.resume(); const o = actx.createOscillator(), g = actx.createGain(); o.frequency.value = f; g.gain.setValueAtTime(0.15, actx.currentTime); g.gain.exponentialRampToValueAtTime(0.001, actx.currentTime + 0.3); o.connect(g).connect(actx.destination); o.start(); o.stop(actx.currentTime + 0.3); } catch { /* sem som */ } }
function say(t) { try { const u = new SpeechSynthesisUtterance(t); u.lang = 'pt-BR'; speechSynthesis.cancel(); speechSynthesis.speak(u); } catch { /* sem voz */ } }
async function calibrate() {
  let stop = false; const t = h('h1', {}), n = h('div', { class: 'big' }), p = h('p', { class: 'dim' }, 'Use o travesseiro como de costume. Siga a voz ou o texto.');
  const el = h('div', { id: 'cal', role: 'dialog', 'aria-label': 'Calibração' }, t, n, p, h('button', { onclick: () => { stop = true; } }, 'Cancelar')); document.body.append(el);
  const out = { at: Date.now() };
  try {
    for (const [k, text] of [['sentado', 'Sente-se com a cabeça reta'], ['costas', 'Deite de costas'], ['esquerda', 'Vire para o lado esquerdo'], ['direita', 'Vire para o lado direito']]) {
      for (let tries = 0; !out[k]; tries++) {
        t.textContent = text; say(text); for (let s = 8; s > 0 && !stop; s--) { n.textContent = s; await wait(1000); }
        t.textContent = 'Fique parado'; beep(); for (let s = 3; s > 0 && !stop; s--) { n.textContent = s; await wait(1000); }
        if (stop) return null;
        const g = hub.gravity(); if (museState !== 'on' || !g) { toast('A faixa parou de enviar dados. Tente de novo.'); return null; }
        const m = Math.hypot(...g.v); if (g.gyro < 15 && m > 0.7 && m < 1.3) out[k] = g.v; else if (tries > 2) { toast('Muito movimento para calibrar. Tente de novo.'); return null; }
        beep(880); await wait(300);
      }
    }
    const bad = calibrationProblem(out); if (bad) { toast(`“${POS_NAMES[bad[0]]}” e “${POS_NAMES[bad[1]]}” ficaram parecidas demais. Repita, virando bem a cabeça.`); return null; }
    say('Pronto'); return out;
  } finally { el.remove(); }
}

// ---------- Gravação ----------
async function record(night, resume) {
  clearInterval(ticker);
  await keepAwake(); try { navigator.storage?.persist?.(); } catch { /* opcional */ }
  if (mic.active) night.audio = true;
  const w = new db.NightWriter(night); if (resume) await w.resume();
  await db.put('nights', night);
  rec = { night, w }; hub.startEpochs(); hub.sink = w; mic.sink = w;
  let clipN = (await db.clips(night.id)).length;
  if (mic.det) Object.assign(mic.det, { lastClip: -1e9, recent: [], filled: 0, count: 0 });
  mic.onClip = c => { if (clipN++ < 40) db.put('clips', { night: night.id, t: c.t - night.start, pcm: c.pcm, rate: c.rate }).catch(console.warn); };
  const clock = h('div', { class: 'clock' }), info = h('div'), hold = h('button', { id: 'hold', class: 'hide' }, h('i'), 'Segure para encerrar'), el = h('div', { id: 'rec' }, clock, info, hold, h('p', { class: 'small hide' }, 'A tela escurece em instantes. Toque para acender. Não bloqueie o celular.'));
  document.body.append(el);
  let shown = Date.now(), lastTick = Date.now(), lastFlush = Date.now(), err = '', holdT;
  el.addEventListener('pointerdown', () => { shown = Date.now(); el.classList.remove('dark'); });
  hold.addEventListener('contextmenu', e => e.preventDefault());
  hold.addEventListener('pointerdown', () => { if (el.classList.contains('dark')) return; hold.classList.add('on'); holdT = setTimeout(end, 1500); });
  for (const e of ['pointerup', 'pointerleave', 'pointercancel']) hold.addEventListener(e, () => { hold.classList.remove('on'); clearTimeout(holdT); });
  hold.addEventListener('keydown', e => { if (e.key === 'Enter') end(); });
  const tick = async () => {
    const now = Date.now();
    if (now - lastTick > 15000) { night.gaps.push({ t: lastTick / 1000 - night.start, dur: (now - lastTick) / 1000 }); keepAwake(); }
    lastTick = now;
    if (!lock) keepAwake();
    clock.textContent = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    const live = museState === 'on' && now - muse.lastData < 5000, only = !muse.wanted;
    info.replaceChildren(only ? state('warn', 'Gravando só o som') : live ? state('ok', `Faixa gravando${Number.isFinite(hub.live.battery) ? `, ${hub.live.battery.toFixed(0)}%` : ''}`) : state('bad', 'Faixa sem sinal, reconectando'), night.audio ? (mic.active && now - mic.last < 8000 ? state('ok', `Microfone gravando, ${mic.det.count} sons parecidos com ronco`) : state('bad', 'Microfone parado, tentando voltar')) : state('warn', 'Sem microfone'), h('div', { class: 'small' }, `${dur((now / 1000 - night.start) / 60)} gravados`), err ? state('bad', err) : '');
    el.classList.toggle('dark', now - shown > 25000);
    if (night.audio) mic.heal();
    if (now - lastFlush > 15000) { lastFlush = now; night.lastSeen = now / 1000; night.kind = w.kind; try { await w.flush(); await db.put('nights', night); err = ''; } catch (e) { err = e.name === 'QuotaExceededError' ? 'Sem espaço no aparelho' : 'Falha ao salvar'; } }
  };
  const iv = setInterval(tick, 1000); tick();
  async function end() {
    if (!rec) return; clearInterval(iv); info.replaceChildren('Analisando a noite…'); hold.remove();
    hub.closeEpoch(); hub.sink = null; mic.sink = null; night.kind = w.kind;
    while (w.busy) await wait(50);
    try { await w.flush(); } catch { toast('O último minuto não pôde ser salvo.'); }
    mic.stop(); muse.disconnect(); lock?.release?.(); await wait(50);
    try { await finish(night); } catch (e) { console.error(e); toast('Dados salvos, mas a análise falhou: ' + e.message); location.hash = 'noites'; } finally { rec = null; el.remove(); route(); }
  }
}
async function voices() {
  const v = { me: [], other: [], none: [] }; for (const x of Object.values(await db.getKV('labels', {}))) v[x.label]?.push(...x.feats); return v;
}
async function marks(id) {
  return Object.entries(await db.getKV('labels', {})).filter(([k]) => k.startsWith(id + ':')).map(([k, x]) => ({ t: +k.slice(String(id).length + 1), label: x.label }));
}
async function compute(night) {
  const c = await db.chunks(night.id); if (!c.length) return false;
  const calib = night.calib || await db.getKV('calib');
  night.result = analyze(db.assemble(c, night.start), { calib, tags: night.tags, voices: await voices(), marks: await marks(night.id), kind: night.kind, oxi: night.oxi, audio: night.audio });
  await db.put('nights', night); return true;
}
async function finish(night) {
  night.status = 'done'; night.end = night.lastSeen || Date.now() / 1000;
  if (!await compute(night)) { await db.removeNight(night.id); toast('Nada foi gravado.'); return route(); }
  location.hash = 'relatorio/' + night.id;
}

// ---------- Relatórios ----------
const title = n => new Date(n.start * 1000).toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' });
const tagList = t => { const on = Object.keys(SHORT).filter(k => t?.[k]); return h('div', { class: 'tags' }, on.length ? on.map(k => h('span', {}, SHORT[k])) : h('span', {}, 'Nada marcado')); };
const stack = s => h('div', { class: 'stack', role: 'img', 'aria-label': [0, 1, 2, 3].map(i => `${STAGE_NAMES[i]} ${dur(s['WRLD'[i]])}`).join(', ') }, [3, 2, 1, 0, 4].map(i => (s['WRLDS'[i]] ? h('i', { style: `flex:${s['WRLDS'[i]]};background:${COLORS[i]}` }) : '')));
async function list() {
  const all = (await db.nights()).filter(n => n.result), file = h('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: async e => { try { const n = await db.importNight(await e.target.files[0].text()); toast('Noite importada.'); location.hash = 'relatorio/' + n.id; } catch (x) { toast(x.message); } } });
  return [h('h1', {}, 'Relatórios'), all.some(n => n.demo) ? h('section', {}, state('warn', 'Há noites de demonstração, com dados inventados.'), h('button', { onclick: async () => { for (const n of all) if (n.demo) await db.removeNight(n.id); route(); } }, 'Apagar demonstração')) : '',
    all.length ? '' : h('section', {}, h('p', {}, 'Nenhuma noite gravada ainda. Veja como fica com dados inventados:'), h('button', { onclick: demo }, 'Ver demonstração')),
    all.map(n => { const s = n.result.sum; return h('a', { class: 'night', href: '#relatorio/' + n.id }, h('section', {}, h('div', { class: 'row between' }, h('h2', {}, title(n)), h('b', {}, dur(s.sleep))), n.demo ? h('div', { class: 'small dim' }, 'Demonstração') : '', stack(s), h('div', { class: 'small dim' }, `Profundo ${dur(s.D)} · REM ${dur(s.R)} · ${n.result.hasAudio ? `${s.snoreEpisodes} episódios de ronco` : 'sem som'} · SpO₂ mín. ${num(s.spo2Min)}%`), tagList(n.tags))); }),
    all.length ? legend([3, 2, 1, 0].map(i => [COLORS[i], STAGE_NAMES[i]])) : '',
    h('div', { class: 'row' }, h('button', { class: 'ghost', onclick: () => file.click() }, 'Importar backup'), file)];
}
async function share(blob, name) {
  const f = new File([blob], name, { type: blob.type });
  try { if (navigator.canShare?.({ files: [f] })) return await navigator.share({ files: [f] }); } catch (e) { if (e.name === 'AbortError') return; }
  const a = h('a', { href: URL.createObjectURL(blob), download: name }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
async function report(id) {
  const n = await db.get('nights', id); if (!n?.result) return [h('h1', {}, 'Relatório não encontrado'), h('a', { href: '#noites' }, 'Voltar')];
  if (n.result.v !== 2 && !n.demo) { try { await compute(n); } catch (e) { console.warn(e); } }   // noite analisada por versão antiga
  const r = n.result, s = r.sum, day = new Date(n.start * 1000).toLocaleDateString('sv'), redo = async m => { toast('Recalculando…'); await wait(30); await compute(n); toast(m); route(); };
  const tile = (t, v, d) => h('div', {}, h('dt', {}, t), h('dd', {}, v, d ? h('small', {}, d) : ''));
  const calNow = await db.getKV('calib'), pos = Object.entries(r.byPos), clips = await db.clips(id), labels = await db.getKV('labels', {});
  const ent = k => Object.entries(r.entries[k]).sort((a, b) => b[1] - a[1]).map(([p, c]) => `${c}× ${pose(p)}`).join(', ') || 'não aconteceu ou posição desconhecida';
  const mergeIn = h('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: async e => { try { await db.mergeAudio(id, await e.target.files[0].text()); n.audio = true; await redo('Som incluído na noite.'); } catch (x) { toast(x.message); } } });
  return [h('h1', {}, title(n)), h('p', { class: 'dim' }, `${hm(n.start)} às ${hm(n.start + s.total * 60)}${n.demo ? ' · Demonstração, dados inventados' : ''}`),
    h('section', {}, h('div', { class: 'dim' }, 'Você dormiu'), h('div', { class: 'big' }, dur(s.sleep)), stack(s), legend([3, 2, 1, 0, ...(s.S ? [4] : [])].map(i => [COLORS[i], `${STAGE_NAMES[i]} ${dur(s['WRLDS'[i]])}`]))),
    h('section', {}, h('h2', {}, 'Destaques da noite'), h('ul', { class: 'hl' }, highlights(r).map(x => h('li', { class: x.k }, x.t)))),
    h('section', {}, h('dl', { class: 'tiles', style: 'margin:0' },
      tile('Para adormecer', dur(s.latency)), tile('Eficiência', num(s.efficiency, 0, '%'), 'do tempo na cama, dormindo'), tile('Despertares', num(s.awakenings)),
      tile('SpO₂ médio (estimado)', num(s.spo2, 0, '%'), `mínimo ${num(s.spo2Min, 0, '%')}; base ${r.oxiBase}`), tile('Quedas de SpO₂', num(s.dipsH, 1, '/h'), '3 pontos ou mais'), tile('Pulso médio', num(s.hr, 0, ' bpm'), `mínimo ${num(s.hrMin)}`),
      tile('Você roncou', r.hasAudio ? `${s.snoreEpisodes} ${s.snoreEpisodes === 1 ? 'episódio' : 'episódios'}` : 'sem som', r.hasAudio ? `${s.snoreMe} roncos em ${dur(s.snoreMin)}` : 'microfone desligado'), r.hasAudio ? tile('Outra pessoa', `${s.otherEpisodes} ${s.otherEpisodes === 1 ? 'episódio' : 'episódios'}`, `${s.snoreOther} roncos`) : '', r.hasAudio && s.snoreUnknown ? tile('Ronco sem dono', num(s.snoreUnknown), 'responda em “Quem está roncando?”') : '',
      tile('Possíveis pausas', s.eventsH === null ? 'não avaliado' : num(s.eventsH, 1, '/h'), s.eventsH === null ? 'respiração pouco visível no sensor' : `${s.events} no total, maior ${num(s.longest, 0, ' s')}`), tile('Mudanças de posição', num(s.turns)))),
    h('section', {}, h('h2', {}, 'Linha do tempo'), timeline(r, n.start)),
    h('section', {}, h('h2', {}, 'O que acontece em cada posição'), !r.calibrated ? h('div', {}, h('p', {}, 'Esta noite foi gravada sem calibração. Calibre em “Esta noite” e recalcule: as posições aparecem depois.'), calNow ? h('button', { onclick: () => { n.calib = calNow; redo('Posições calculadas.'); } }, 'Usar calibração atual') : '') : '',
      pos.length ? h('div', {}, h('p', {}, `Ao entrar em sono profundo: ${ent(STAGE.D)}.`), h('p', {}, `Ao entrar em REM: ${ent(STAGE.R)}.`), h('div', { class: 'scroll', tabindex: 0 }, h('table', {}, h('thead', {}, h('tr', {}, ['', ...pos.map(([p]) => POS_NAMES[p])].map(t => h('th', { scope: 'col' }, t)))), h('tbody', {},
        [['Tempo dormindo', x => dur(x.min)], ['Sono profundo', x => num(x.deep, 0, '%')], ['REM', x => num(x.rem, 0, '%')], ['Ondas delta', x => num(x.delta, 0, '%')], ['Ondas alfa', x => num(x.alpha, 0, '%')], ['Seus roncos/h', x => (r.hasAudio ? num(x.snoreH) : '–')], ['Possíveis pausas/h', x => num(x.eventsH, 1)], ['SpO₂ médio', x => num(x.spo2, 0, '%')], ['SpO₂ mínimo', x => num(x.spo2Min, 0, '%')], ['Pulso', x => num(x.hr)]]
          .map(([t, f]) => h('tr', {}, h('td', {}, t), pos.map(([, x]) => h('td', {}, f(x))))))))) : '', h('p', { class: 'small dim', style: 'margin-top:10px' }, 'A faixa mede a posição da cabeça. O tronco pode estar em outra.')),
    h('section', {}, h('h2', {}, 'Possíveis pausas respiratórias'), h('p', { class: 'small dim' }, 'Triagem, não diagnóstico. Conta só quando há pausa de 10 s ou mais no movimento da respiração e outro sinal junto (queda de SpO₂, pulso subindo, ronco que para e volta).'),
      r.resp.filter(e => e.level !== 'fraco').length ? h('details', {}, h('summary', {}, `Ver ${s.events} ${s.events === 1 ? 'evento' : 'eventos'}`), h('ul', { class: 'hl' }, r.resp.filter(e => e.level !== 'fraco').map(e => h('li', { class: 'warn' }, `${hm(n.start + e.t)}, ${Math.round(e.dur)} s, evidência ${e.level}: ${e.why.join(', ')}`)))) : h('p', {}, s.eventsH === null ? 'O movimento da respiração não apareceu bem o bastante para avaliar.' : 'Nenhuma com evidência suficiente.'), s.weak ? h('p', { class: 'small dim' }, `Outras ${s.weak} pausas fracas, sem segundo sinal, ficaram fora da conta.`) : ''),
    r.hasAudio && clips.length ? h('section', {}, h('h2', {}, 'Quem está roncando?'), h('p', { class: 'small dim' }, 'Diga de quem é o som. O app aprende as duas vozes e melhora também as próximas noites.'), clips.map(c => {
      const key = `${id}:${c.t}`, who = r.snores.filter(x => x.t >= c.t && x.t < c.t + 10).map(x => x.who)[0];
      const mark = async l => { const ch = (await db.chunks(id)).flatMap(x => x.events).filter(e => e.t >= c.t - 1 && e.t < c.t + 10); labels[key] = { label: l, feats: ch.map(feat) }; await db.setKV('labels', labels); row.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.dataset.l === l)); dirty.hidden = false; };
      const row = h('div', { class: 'row seg' }, [['me', 'Eu'], ['other', 'Ela'], ['none', 'Não é ronco']].map(([l, t]) => h('button', { 'data-l': l, 'aria-pressed': labels[key]?.label === l, onclick: () => mark(l) }, t)));
      return h('div', { class: 'clip' }, h('div', { class: 'small' }, `${hm(n.start + c.t)} · o app acha: ${who ? WHO[who].toLowerCase() : 'não é ronco'}`), h('audio', { controls: true, preload: 'none', src: URL.createObjectURL(wavBlob(c)) }), row);
    }), dirty) : '',
    h('section', {}, h('h2', {}, 'O que foi usado'), n.demo ? tagList(n.tags) : TAGS.map(([k, t]) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!n.tags[k], onchange: async e => { n.tags[k] = e.target.checked; if (k === 'sozinho') await redo('Atualizado.'); else await db.put('nights', n); } }), t)), n.notes ? h('p', {}, n.notes) : ''),
    n.demo ? '' : h('section', {}, h('h2', {}, 'Guardar e exportar'), h('p', { class: 'small dim' }, 'Os dados ficam só neste navegador. Se ele for apagado, somem: faça backup das noites importantes.'), h('div', { class: 'row' }, h('button', { onclick: async () => share(await db.exportNight(id), `muse-sono-${day}.json`) }, 'Backup completo'), h('button', { onclick: () => share(csv(n), `muse-sono-${day}.csv`) }, 'Tabela CSV'), h('button', { onclick: () => mergeIn.click() }, 'Juntar som de outro aparelho'), mergeIn, h('button', { class: 'ghost', onclick: async () => { if (confirm('Apagar esta noite? Não dá para desfazer.')) { await db.removeNight(id); location.hash = 'noites'; } } }, 'Apagar noite')))];
}
const dirty = h('button', { class: 'main', hidden: true, onclick: async () => { const n = await db.get('nights', +location.hash.split('/')[1]); dirty.hidden = true; toast('Recalculando…'); await wait(30); await compute(n); route(); } }, 'Recalcular com as minhas respostas');
function csv(n) {
  const k = ['pos', 'hr', 'spo2', 'spo2Min', 'resp', 'move', 'delta', 'theta', 'alpha', 'sigma', 'beta', 'me'];
  return new Blob([['hora', 'fase', 'posicao', 'pulso', 'spo2_estimado', 'spo2_min', 'respiracao', 'segundos_movimento', 'delta', 'teta', 'alfa', 'sigma', 'beta', 'meus_roncos'].join(',') + '\n' + n.result.epochs.map((e, i) => [new Date((n.start + i * EPOCH) * 1000).toLocaleString('sv'), e.stage === null ? '' : STAGE_NAMES[e.stage], ...k.map(x => e[x] ?? '')].join(',')).join('\n')], { type: 'text/csv' });
}

// ---------- Comparar ----------
const METRICS = [['Sono profundo', s => s.D, v => dur(v)], ['REM', s => s.R, v => dur(v)], ['Tempo dormindo', s => s.sleep, v => dur(v)], ['Seus roncos por hora', (s, r) => (r.hasAudio ? s.snoreMe / (s.sleep / 60) : NaN), v => num(v)], ['Possíveis pausas por hora', s => s.eventsH ?? NaN, v => num(v, 1)], ['SpO₂ mínimo estimado', s => s.spo2Min ?? NaN, v => num(v, 0, '%')], ['Despertares', s => s.awakenings, v => num(v)], ['Pulso médio', s => s.hr, v => num(v)]];
let metric = 0;
async function compare() {
  const real = (await db.nights()).filter(n => n.result && n.result.sum.sleep >= 180), any = real.filter(n => !n.demo), all = (any.length ? any : real).sort((a, b) => a.start - b.start).slice(-30);
  if (all.length < 2) return [h('h1', {}, 'Comparar noites'), h('section', {}, h('p', {}, 'A comparação aparece a partir de duas noites com 3 horas de sono ou mais. Marque sempre o que usou.'), all.length ? '' : h('button', { onclick: demo }, 'Ver demonstração'))];
  const [name, f, fmt] = METRICS[metric], val = n => { const v = f(n.result.sum, n.result); return v === null ? NaN : v; }, avg = l => { const v = l.map(val).filter(Number.isFinite); return v.length ? v.reduce((a, b) => a + b) / v.length : NaN; };
  const sel = h('select', { 'aria-label': 'Medida', onchange: e => { metric = +e.target.value; route(); } }, METRICS.map(([t], i) => h('option', { value: i, selected: i === metric }, t)));
  return [h('h1', {}, 'Comparar noites'), all[0].demo ? state('warn', 'Demonstração, dados inventados.') : '', h('div', { style: 'margin:12px 0' }, sel),
    h('section', {}, h('h2', {}, `${name} por noite`), nightBars(all, val, fmt, n => `${title(n)}. ${Object.keys(SHORT).filter(k => n.tags?.[k]).map(k => SHORT[k]).join(', ') || 'Nada marcado'}`)),
    h('section', {}, h('h2', {}, 'Com e sem cada recurso'), h('div', { class: 'scroll' }, h('table', {}, h('thead', {}, h('tr', {}, ['', 'Com', 'Sem', 'Noites'].map(t => h('th', { scope: 'col' }, t)))), h('tbody', {}, Object.keys(SHORT).map(k => { const w = all.filter(n => n.tags?.[k]), o = all.filter(n => !n.tags?.[k]); return w.length ? h('tr', {}, h('td', {}, SHORT[k]), h('td', {}, fmt(avg(w))), h('td', {}, o.length ? fmt(avg(o)) : '–'), h('td', {}, `${w.length} / ${o.length}`)) : ''; })))),
      h('p', { class: 'small dim', style: 'margin-top:10px' }, 'Médias. Com menos de umas 5 noites de cada lado, a diferença pode ser acaso. Mude uma coisa por vez.'))];
}
async function demo() {
  toast('Criando noites de exemplo…'); await wait(50);
  const { synthNight, DEMO_CALIB } = await import('./demo.js'), T = [{}, { strip: 1 }, {}, { chapa: 1 }, { cpap: 1 }, { cpap: 1, chapa: 1 }, { strip: 1 }, { cpap: 1 }], base = new Date(); base.setHours(23, 10, 0, 0);
  for (let i = 0; i < T.length; i++) {
    const t = T[i], { chunks } = synthNight({ seed: 11 + i * 5, hours: 6.8 + (i * 7 % 5) / 4, apnea: t.cpap ? 0 : t.strip ? 0.6 : 1, snore: t.cpap ? 0 : 1 }), start = base / 1000 - (T.length - i) * 86400;
    await db.put('nights', { id: Math.round(start * 1000), start, status: 'done', demo: true, tags: t, audio: true, result: analyze(db.assemble(chunks, start), { calib: DEMO_CALIB }) });
  }
  route();
}

// ---------- Ajuda ----------
function help() {
  const S = (t, ...p) => h('section', {}, h('h2', {}, t), p.map(x => (typeof x === 'string' ? h('p', {}, x) : x)));
  return [h('h1', {}, 'Ajuda'), h('p', { class: 'small dim' }, 'Versão 3'),
    S('Antes da primeira noite', 'iPhone: use o navegador Bluefy. Android ou Mac: use o Chrome. Faça um teste de 10 minutos antes de dormir para conferir faixa, microfone e gravação.'),
    S('Se o microfone não funcionar', 'Use dois aparelhos com este mesmo endereço. Um grava a faixa. No outro (Safari serve), ligue só o microfone e comece a gravar. De manhã, no segundo, faça “Backup completo” e envie o arquivo ao primeiro. No relatório, toque em “Juntar som de outro aparelho”.'),
    S('Como o app decide quem ronca', 'A faixa mede a sua respiração. Ronco que acompanha o seu ritmo é seu; o que segue outro ritmo é de outra pessoa. O app também compara o timbre e aprende com as suas respostas no relatório. Quando não dá para saber, ele diz “não identificado”.'),
    S('O que é estimativa', 'As fases vêm do EEG por regras, sem comparação com um laboratório de sono. O SpO₂ da testa parte de uma base assumida de 97%, ou da leitura do seu oxímetro: confie mais nas quedas do que no número. As pausas são triagem.', h('p', {}, h('b', {}, 'Não pare nem mude o CPAP por causa deste app.'), ' Se aparecerem muitas pausas ou quedas de SpO₂, leve o relatório a um médico do sono.')),
    S('Privacidade', 'Nada é enviado pela internet: tudo fica neste navegador. O microfone guarda até 40 trechos de 10 s por noite. Avise quem dorme com você.')];
}

if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
route();
