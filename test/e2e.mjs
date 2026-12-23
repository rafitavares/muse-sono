// Teste no Chrome real: Muse falsa por Web Bluetooth + microfone alimentado por WAV. Uso: node test/e2e.mjs [url] [pasta] [cal|rec|demo|busca]
import { spawn } from 'node:child_process'; import { createServer } from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
import { wavBlob, RATE } from '../js/audio.js';
const out = process.argv[3] || '/tmp', root = path.resolve(import.meta.dirname, '..'), secs = 44, part = process.argv[4] || 'demo', N = { cal: 0, rec: 1, demo: 2, busca: 3 }[part];
const pcm = new Int16Array(41 * RATE); for (let i = 0; i < pcm.length; i++) { const p = i / RATE % 4.1; pcm[i] = 32767 * ((Math.random() - .5) * .001 + (p < 1.2 ? .15 * Math.sin(Math.PI * p / 1.2) * ((p * 90 % 1) < .25 ? Math.sin(2 * Math.PI * 260 * p) : .1 * (Math.random() - .5)) : 0)); }
fs.writeFileSync(out + `/snore${N}.wav`, Buffer.from(await wavBlob({ pcm, rate: RATE }).arrayBuffer()));
const mime = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.svg': 'image/svg+xml' };
const srv = createServer((q, r) => { const f = q.url === '/snore.wav' ? `${out}/snore${N}.wav` : path.join(root, q.url.split('?')[0].replace(/\/$/, '/index.html')); fs.readFile(f, (e, d) => { r.writeHead(e ? 404 : 200, { 'content-type': mime[path.extname(f)] || 'text/plain', 'access-control-allow-origin': '*' }); r.end(d); }); }).listen(8099 + N);
const url = process.argv[2] || `http://localhost:${8099 + N}/`, prof = fs.mkdtempSync(out + '/chrome-');
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', '--remote-debugging-port=' + (9333 + N), '--user-data-dir=' + prof, '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-audio-capture=' + out + `/snore${N}.wav`, '--autoplay-policy=no-user-gesture-required', 'about:blank'], { stdio: 'ignore' });
const wait = ms => new Promise(r => setTimeout(r, ms)); let tab; for (let i = 0; i < 40 && !tab; i++) { await wait(500); try { tab = (await (await fetch(`http://127.0.0.1:${9333 + N}/json`)).json()).find(t => t.type === 'page'); } catch {} }
const ws = new WebSocket(tab.webSocketDebuggerUrl); await new Promise(r => { ws.onopen = r; }); let id = 0; const pend = new Map(), errs = [];
ws.onmessage = m => { const j = JSON.parse(m.data); if (j.id) pend.get(j.id)?.(j); if (j.method === 'Runtime.exceptionThrown') errs.push(j.params.exceptionDetails.exception?.description || j.params.exceptionDetails.text); if (j.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(j.params.type)) errs.push(j.params.args.map(a => a.value || a.description).join(' ')); };
const cmd = (method, params = {}) => new Promise(r => { pend.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
const js = async e => { const r = await cmd('Runtime.evaluate', { expression: `(async()=>{${e}})()`, awaitPromise: true, returnByValue: true, userGesture: true }); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails)); return r.result.result.value; };
const shot = async n => { const d = await js('return document.documentElement.scrollHeight'); await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: n.startsWith('rec') ? 844 : Math.min(d, 6000), deviceScaleFactor: 1, mobile: true }); await wait(400); const r = await cmd('Page.captureScreenshot'); fs.writeFileSync(`${out}/${n}.png`, Buffer.from(r.result.data, 'base64')); await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); };
const click = t => js(`for(let i=0;i<40&&![...document.querySelectorAll('button')].some(b=>b.textContent.includes(${JSON.stringify(t)})&&!b.disabled);i++)await new Promise(r=>setTimeout(r,200));const b=[...document.querySelectorAll('button')].find(b=>b.textContent.includes(${JSON.stringify(t)})&&!b.disabled);if(!b)throw new Error('sem botão '+${JSON.stringify(t)});b.click()`);
const text = () => js('return document.body.innerText');

function fake(wav) {                                   // roda na página
  const pack = (v, w) => { const o = []; let a = 0n, b = 0n; for (const x of v) { a |= BigInt(Math.round(x)) << b; b += BigInt(w); while (b >= 8n) { o.push(Number(a & 255n)); a >>= 8n; b -= 8n; } } return o; };
  const T = window.__fake = { pose: [0.1, 0, 0.99], cmds: [], drops: 0, connects: 0 };
  let cb, t0, n = 0, timer, conn = false, onD = [];
  const pkt = (tag, d) => { const b = [0, 1, 0, 0, 0, 0, 0, 0, 0, tag, 0, 0, 0, 0, ...d]; b[0] = b.length; return b; };
  const stop = () => { clearInterval(timer); conn = false; };
  const start = () => { t0 = performance.now(); n = 0; let ni = 0, no = 0; clearInterval(timer); timer = setInterval(() => {
    const t = (performance.now() - t0) / 1000;
    for (; n / 256 < t; n += 4) { const v = []; for (let k = 0; k < 4; k++) for (let c = 0; c < 4; c++) v.push(8192 + (25 * Math.sin(2 * Math.PI * 1.1 * (n + k) / 256) + (Math.random() - .5) * 12) / 0.0885); cb(pkt(0x11, pack(v, 14))); }
    for (; no / 64 < t; no += 3) { const v = []; for (let k = 0; k < 3; k++) { const w = Math.sin(2 * Math.PI * 58 / 60 * (no + k) / 64); v.push(3e5 * (1 - .002 * w), 3e5 * (1 - .002 * w), 5e5 * (1 - .005 * w), 5e5 * (1 - .005 * w)); } cb(pkt(0x34, pack(v, 20))); }
    for (; ni / 52 < t; ni += 3) { const a = new Int16Array(18); for (let k = 0; k < 3; k++) for (let x = 0; x < 3; x++) a[k * 6 + x] = 16384 * (T.pose[x] + .004 * Math.sin(2 * Math.PI * (Date.now() / 1000) / 4.1)); cb(pkt(0x47, new Uint8Array(a.buffer))); }
    if (Math.random() < .05) cb(pkt(0x88, [0, 91, 1, 1]));
  }, 40); };
  const mk = u => ({ uuid: u, startNotifications: async () => {}, addEventListener: (_, f) => { if (u.includes('0013')) cb = b => { const x = Uint8Array.from(b); f({ target: { value: new DataView(x.buffer) } }); }; }, removeEventListener() {}, writeValueWithoutResponse: async b => { const s = new TextDecoder().decode(b.slice(1, -1)); T.cmds.push(s); if (b[0] !== b.length - 1) throw new Error('tamanho'); if (s === 'd') start(); if (s === 'h') clearInterval(timer); } });
  const gatt = { get connected() { return conn; }, connect: async () => { conn = true; T.connects++; return { getPrimaryService: async () => ({ getCharacteristic: async mku => mk(mku) }) }; }, disconnect: stop };
  T.drop = () => { T.drops++; stop(); };
  navigator.mediaDevices.getUserMedia = async () => { const c = new AudioContext(), d = c.createMediaStreamDestination(), b = c.createBufferSource(); b.buffer = await c.decodeAudioData(await (await fetch(wav)).arrayBuffer()); b.loop = true; b.connect(d); b.start(); return d.stream; };
  Object.defineProperty(navigator, 'bluetooth', { value: { requestDevice: async o => { T.req = o; (T.reqs ??= []).push(JSON.stringify(o)); if (T.fail === 'mudo' && !o.acceptAllDevices) return Promise.reject(undefined); if (T.fail === 1) { await new Promise(r => setTimeout(r, 1300)); throw new DOMException('User cancelled', 'NotFoundError'); } return { name: 'MuseS-FAKE', gatt }; } } });
}
try {
  await cmd('Runtime.enable'); await cmd('Page.enable'); await cmd('Page.addScriptToEvaluateOnNewDocument', { source: `(${fake})('data:audio/wav;base64,${fs.readFileSync(`${out}/snore${N}.wav`).toString('base64')}')` });
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await cmd('Page.navigate', { url }); await wait(2500);
  if (part === 'busca') {
    await js('__fake.fail=1'); await click('Conectar a Muse'); await wait(2200); await shot('busca'); console.log('mostra ajuda e erro:', /Detalhe: 1: NotFoundError: User cancelled/.test(await text()), JSON.stringify(await js('return __fake.req')));
    await js('__fake.fail="mudo";__fake.reqs=[]'); await click('Conectar a Muse'); await wait(11000); console.log('recusa muda, tentativas:', await js('return __fake.reqs.length'), 'conectou:', /Conectada/.test(await text()));
  }
  if (part === 'cal') {
    await click('Conectar a Muse'); await wait(11500); await click('Calibrar');
    for (const p of [[.1, 0, .99], [-.95, .05, .3], [-.1, -.97, .2], [-.1, .97, .2]]) { await js(`__fake.pose=${JSON.stringify(p)}`); await wait(11500); }
    await wait(2500); const c = await js(`const D=await import('./js/store.js');return D.getKV('calib')`); console.log('comandos:', await js('return __fake.cmds.join(",")'), '\ncalibração:', /Calibrado em/.test(await text()), c);
  }
  if (part === 'rec') {
    await js(`const D=await import('./js/store.js');await D.setKV('calib',{at:Date.now(),sentado:[.1,0,.99],costas:[-.95,.05,.3],esquerda:[-.1,-.97,.2],direita:[-.1,.97,.2]});__fake.pose=[-.95,.05,.3]`); await cmd('Page.reload'); await wait(2000); await js('__fake.pose=[-.95,.05,.3]');
    await click('Conectar a Muse'); await click('Ligar microfone'); await wait(3000); console.log('microfone aos 3 s:', /Ouvindo/.test(await text())); await wait(8000); await shot('setup'); console.log('microfone aos 11 s:', /Ouvindo/.test(await text()));
    await click('Começar a gravar'); await wait(2000); await shot('rec'); await wait(secs / 2 * 1000); await js('__fake.drop()'); await wait(secs / 2 * 1000 + 8000); await shot('rec-dark');
    console.log('reconexões:', await js('return __fake.connects-1'), '|', (await js('return document.querySelector("#rec").innerText')).replace(/\n+/g, ' | '));
    await js(`document.querySelector('#rec').dispatchEvent(new PointerEvent('pointerdown'));document.querySelector('#hold').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))`); await wait(4000); await shot('report'); console.log(/Você dormiu/.test(await text()) ? 'relatório abriu' : 'SEM RELATÓRIO');
    console.log(await js(`const D=await import('./js/store.js');const n=(await D.nights())[0];const a=D.assemble(await D.chunks(n.id),n.start);return {bons:[...a.ep].filter((_,i)=>i%10===0),sons:a.events.map(e=>+e.t.toFixed(1)),clips:(await D.clips(n.id)).length,donos:n.result.snores.map(s=>s.who),pos:n.result.epochs.map(e=>e.pos),pulso:n.result.epochs.map(e=>e.hr)}`));
    await js(`[...document.querySelectorAll('.clip button')].find(b=>b.textContent==='Eu').click()`); await wait(500); await click('Recalcular'); await wait(1500);
    console.log('depois de marcar Eu:', (await text()).match(/Você roncou\s+.*\s+.*/)?.[0].replace(/\n+/g, ' '));
    console.log('backup ida e volta:', await js(`const D=await import('./js/store.js');const n=(await D.nights())[0];const s=await (await D.exportNight(n.id)).text();const f=async()=>JSON.stringify(D.assemble(await D.chunks(n.id),0).events);const b=await f();await D.mergeAudio(n.id,s);await D.importNight(s);return b===await f()`));
  }
  if (part === 'demo') {
    await js(`location.hash='noites'`); await wait(700); await click('Ver demonstração');
    for (let i = 0; i < 40 && !(await js(`return document.querySelectorAll('a.night').length`)); i++) await wait(1000);
    await shot('demo-list'); await js(`document.querySelectorAll('a.night')[5].click()`); await wait(1500);
    await js(`const e=document.querySelector('svg');const r=e.getBoundingClientRect();e.dispatchEvent(new PointerEvent('pointermove',{clientX:r.left+r.width*.45,clientY:r.top+30}))`); await shot('demo-report');
    await js(`location.hash='comparar'`); await wait(800); await shot('demo-compare'); await js(`location.hash='ajuda'`); await wait(500); await shot('help');
  }
} finally { console.log('erros na página:', errs.length ? errs : 'nenhum'); ws.close(); chrome.kill(); srv.close(); }
