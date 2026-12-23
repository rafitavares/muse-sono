// Conexão Web Bluetooth + decodificador da Muse S Athena.
// A sequência de inicialização é a mesma do server.py, que já funciona com esta faixa.

const BASE = '4c4d-454d-96be-f03bac821358';
const SERVICE = 0xfe8d;
const CONTROL = `273e0001-${BASE}`;
const DATA = `273e0013-${BASE}`;

const LEN = { 0x11: 28, 0x12: 28, 0x34: 30, 0x35: 40, 0x36: 40, 0x47: 36, 0x53: 24, 0x98: 20 };
const OPT_CH = { 0x34: 4, 0x35: 8, 0x36: 16 };
const HEADER = 14, SUBHEADER = 5;

export function unpackLE(bytes, width) {
  const out = [], mask = 2 ** width - 1;
  let acc = 0, bits = 0;
  for (const b of bytes) {
    acc += b * 2 ** bits; bits += 8;
    while (bits >= width) { out.push(acc % (mask + 1)); acc = Math.floor(acc / (mask + 1)); bits -= width; }
  }
  return out;
}

/** Decodifica uma notificação BLE. h = { eeg(ch4), optics({red,ir,kind}), imu(a,g), battery(pct) } */
export function decodeMessage(data, h) {
  let off = 0, packets = 0;
  while (off + HEADER <= data.length) {
    let len = data[off];
    // Pacote com tamanho inválido: usa o resto da mensagem, como o server.py.
    if (len < HEADER || off + len > data.length) len = data.length - off;
    decodePacket(data.subarray(off, off + len), h);
    off += len; packets++;
  }
  return packets;
}

function decodePacket(p, h) {
  let tag = p[9], i = HEADER;
  for (;;) {
    if (tag === 0x88) { battery(p.subarray(i), h); return; }
    const n = LEN[tag];
    if (!n || i + n > p.length) return;
    decodeSensor(tag, p.subarray(i, i + n), h);
    i += n;
    if (i + SUBHEADER > p.length) return;
    tag = p[i]; i += SUBHEADER;
  }
}

function battery(b, h) {
  if (b.length < 2) return;
  const v = (b[0] | b[1] << 8) / 256;
  if (v > 0 && v <= 100) h.battery?.(v);
}

function decodeSensor(tag, b, h) {
  if (tag === 0x11 || tag === 0x12) {
    const v = unpackLE(b, 14), nc = tag === 0x11 ? 4 : 8;
    for (let i = 0; i + nc <= v.length; i += nc) h.eeg?.([0, 1, 2, 3].map(c => (v[i + c] - 8192) * 0.0885));
  } else if (OPT_CH[tag]) {
    const v = unpackLE(b, 20), nc = OPT_CH[tag];
    for (let i = 0; i + nc <= v.length; i += nc) {
      const s = v.slice(i, i + nc);
      // Canais internos (testa), [esquerda, direita]. Só o modo de 16 canais tem vermelho de 660 nm;
      // nos modos de 4 e 8 o par útil é 730 nm / 850 nm.
      if (nc === 4) h.optics?.({ red: [s[0], s[1]], ir: [s[2], s[3]], kind: 730 });
      else if (nc === 8) h.optics?.({ red: [s[4], s[5]], ir: [s[6], s[7]], kind: 730 });
      else h.optics?.({ red: [s[12], s[13]], ir: [s[6], s[7]], kind: 660 });
    }
  } else if (tag === 0x47) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    for (let s = 0; s < 3; s++) {
      const r = k => dv.getInt16(s * 12 + k * 2, true);
      h.imu?.([r(0), r(1), r(2)].map(x => x * 0.0000610352), [r(3), r(4), r(5)].map(x => x * -0.0074768));
    }
  } else if (tag === 0x98) battery(b, h);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const timeout = (p, ms, what) => Promise.race([p, sleep(ms).then(() => { throw new Error('tempo esgotado: ' + what); })]);

export class Muse {
  constructor(handlers, onStatus) {
    this.h = handlers; this.onStatus = onStatus;
    this.device = null; this.wanted = false; this.state = 'off';
    this.lastData = 0; this.reconnects = 0; this.loop = null;
    this.onData = e => {
      this.lastData = Date.now();
      const v = e.target.value;
      try { decodeMessage(new Uint8Array(v.buffer, v.byteOffset, v.byteLength), this.h); }
      catch (err) { console.warn('pacote inválido', err); }
    };
  }
  static get supported() { return !!navigator.bluetooth?.requestDevice; }
  set(state, detail = '') { this.state = state; this.onStatus?.(state, detail); }

  /** Precisa ser chamado por um toque do usuário. */
  async choose() {
    this.device = await navigator.bluetooth.requestDevice({
      filters: [{ namePrefix: 'Muse' }], optionalServices: [SERVICE],
    });
    this.wanted = true;
    if (!this.loop) this.loop = this.run().finally(() => { this.loop = null; });
  }

  async disconnect() {
    this.wanted = false;
    try { if (this.ctrl) await this.cmd('h', 100); } catch { /* já caiu */ }
    this.device?.gatt?.disconnect();
    this.set('off');
  }

  async cmd(text, wait) {
    const p = new Uint8Array(text.length + 2);
    p[0] = text.length + 1;
    for (let i = 0; i < text.length; i++) p[i + 1] = text.charCodeAt(i);
    p[p.length - 1] = 10;
    try {
      if (this.ctrl.writeValueWithoutResponse) await this.ctrl.writeValueWithoutResponse(p);
      else await this.ctrl.writeValue(p);
    } catch (e) { console.warn('comando', text, e); }
    await sleep(wait);
  }

  async run() {
    let fails = 0;
    while (this.wanted) {
      try {
        this.set('connecting');
        const server = await timeout(this.device.gatt.connect(), 20000, 'conexão');
        const svc = await timeout(server.getPrimaryService(SERVICE), 15000, 'serviço');
        this.ctrl = await svc.getCharacteristic(CONTROL);
        const data = await svc.getCharacteristic(DATA);
        this.data?.removeEventListener('characteristicvaluechanged', this.onData);
        this.data = data;
        try { await this.ctrl.startNotifications(); } catch { /* opcional */ }
        data.addEventListener('characteristicvaluechanged', this.onData);
        await data.startNotifications();
        await sleep(500);
        this.set('starting');
        this.h.reset?.();
        for (const [c, ms] of [['v6', 500], ['s', 500], ['h', 500], ['p21', 800], ['dc001', 900], ['L1', 900],
          ['h', 800], ['p1035', 900], ['dc001', 900], ['L1', 900], ['d', 500]]) await this.cmd(c, ms);
        this.lastData = Math.max(this.lastData, Date.now());
        this.set('on');
        const began = Date.now();
        while (this.wanted && this.device.gatt.connected && Date.now() - this.lastData < 8000) await sleep(1000);
        if (Date.now() - began > 30000) fails = 0;
      } catch (e) { this.set('lost', e.message); }
      if (!this.wanted) break;
      this.reconnects++; fails++;
      this.set('lost');
      try { this.device.gatt.disconnect(); } catch { /* ignora */ }
      await sleep(Math.min(20000, 1500 * fails));
    }
  }
}
