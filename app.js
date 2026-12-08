'use strict';
/* DLMS Mini Control - PWA. Protokol teks BLE (Nordic UART style), lihat ble.h di firmware.
   ch: 0=IN1 1=IN2 2..5=OUT1..OUT4 */
const SVC = '6e400001-b5a3-f393-e0a9-e50e24dcca9e', RXU = '6e400002-b5a3-f393-e0a9-e50e24dcca9e', TXU = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';
const CH = ['IN 1', 'IN 2', 'OUT 1', 'OUT 2', 'OUT 3', 'OUT 4'];
const $ = s => document.querySelector(s);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const GEQ_F = [25, 40, 63, 100, 160, 250, 400, 630, 1000, 1600, 2500, 4000, 6300, 10000, 16000];
const GEQ_L = ['25', '40', '63', '100', '160', '250', '400', '630', '1K', '1.6K', '2.5K', '4K', '6.3K', '10K', '16K'];
const PEQ_T = ['Peak', 'Low Shelf', 'High Shelf', 'Notch'];
const XO_T = ['Butterworth', 'Linkwitz-Riley', 'Bessel'];
const SLOPES = [[0, 6, 12, 18, 24, 36, 48], [0, 12, 24, 48], [0, 12, 24]];
const POL = ['0°', '45°', '90°', '135°', '180°'];
const MX = ['IN 1', 'IN 2', 'IN 1+2'];
const SIG = ['Sine', 'Pink Noise', 'White Noise', '1 kHz'];
const THEMES = ['Gelap', 'Terang', 'Biru', 'Neon', 'Hutan', 'Sunset', 'Samudra', 'Magenta', 'Emas', 'Merah', 'Ungu', 'Mint', 'Es', 'Lava', 'Matrix'];
const LEDM = ['Dot', 'Dot PH', 'Bar Peak', 'Bar'], ICONS = ['Warna', 'Tema', 'Mono'], VIEWS = ['LED + MUTE', 'LED BESAR', 'VU METER', 'RTA', 'STANDBY'];
const PEQ_DEF = [40, 100, 250, 630, 1600, 4000, 10000];

/* ------------------------------ state ------------------------------ */
function newState() {
  const S = {
    fw: '-', sy: null, bn: 'DLMS',
    gain: Array(6).fill(0), mute: Array(6).fill(false), pol: Array(6).fill(0), delay: Array(6).fill(0), mx: [0, 0, 1, 1], gq: Array(6).fill(2),
    geq: [0, 1].map(() => Array(15).fill(0)),
    peq: Array.from({ length: 6 }, () => PEQ_DEF.map(f => ({ on: false, gain: 0, freq: f, q: 1.4, type: 0 }))),
    xo: Array.from({ length: 6 }, () => ({ hf: 20, ht: 1, hs: 0, lf: 20000, lt: 1, ls: 0 })),
    lm: Array.from({ length: 6 }, () => ({ thr: 0, atk: 1, rel: 100, rat: 1 })),
    gt: Array.from({ length: 6 }, () => ({ thr: -80, knee: 0, atk: 5, rel: 100 })),
    pr: Array.from({ length: 10 }, (_, i) => ({ used: false, name: 'Preset ' + (i + 1) })),
    tg: { type: 0, freq: 1000, level: -20, out: 0, on: false },
    sb: { on: false, lvl: 50, freq: 80, out: 0 },
    st: { theme: 0, led: 0, icon: 0, view: 0 },
    mt: Array(6).fill(0), gr: Array(4).fill(0), cpu: 0, rt: Array(30).fill(0),
    peak: Array(6).fill(0), peakT: Array(6).fill(0), clip: Array(2).fill(0), lim: Array(4).fill(0)
  };
  return S;
}
let S = newState();

/* ------------------------------ transport ------------------------------ */
let link = null;            // {send(line), close(), name}
let connected = false, demo = false, rxBuf = '', rxTimer = 0;
const KNOWN = /^(FW|GN|MU|PL|DL|MX|GQ|GA|PE|XO|LM|GT|PR|BN|TG|ST|SY|SB|MT|RT|END)(,|$)/;
function feed(chunk) {                      // satu notifikasi = satu baris; bila terpotong MTU, sambung lagi
  if (KNOWN.test(chunk) || chunk.includes('\n')) flushRx();
  rxBuf += chunk.replace(/[\r\n]+/g, '');
  clearTimeout(rxTimer); rxTimer = setTimeout(flushRx, 40);
}
function flushRx() { clearTimeout(rxTimer); if (rxBuf) { const l = rxBuf; rxBuf = ''; parse(l); } }

const sendQ = new Map(); let sendTimer = 0;
function tx(key, line) {                    // gabungkan perintah dengan kunci sama (geser slider)
  if (!connected) return;
  sendQ.set(key, line);
  if (!sendTimer) sendTimer = setTimeout(flushTx, 60);
}
async function flushTx() {
  sendTimer = 0;
  const lines = [...sendQ.values()]; sendQ.clear();
  for (const l of lines) { try { await link.send(l); } catch (e) { console.warn(e); } }
}
const txNow = l => { if (connected) link.send(l).catch(console.warn); };

async function bleConnect() {
  if (!navigator.bluetooth) { toast('Browser tidak mendukung Web Bluetooth (pakai Chrome/Edge, HTTPS)'); return; }
  try {
    const dev = await navigator.bluetooth.requestDevice({ filters: [{ services: [SVC] }], optionalServices: [SVC] });
    const srv = await dev.gatt.connect();
    const svc = await srv.getPrimaryService(SVC);
    const rx = await svc.getCharacteristic(RXU), txc = await svc.getCharacteristic(TXU);
    await txc.startNotifications();
    txc.addEventListener('characteristicvaluechanged', e => feed(new TextDecoder().decode(e.target.value)));
    dev.addEventListener('gattserverdisconnected', () => onDisc('Terputus'));
    const enc = new TextEncoder();
    let busy = Promise.resolve();
    link = {
      name: dev.name || 'DLMS',
      send(line) {                          // pecah 20 byte supaya aman di MTU default
        const b = enc.encode(line + '\n');
        busy = busy.then(async () => { for (let i = 0; i < b.length; i += 20) { const part = b.slice(i, i + 20); try { await rx.writeValueWithoutResponse(part); } catch (_) { await rx.writeValue(part); } } });
        return busy;
      },
      close() { try { dev.gatt.disconnect(); } catch (_) { } }
    };
    onConn(false);
  } catch (e) { if (e && e.name !== 'NotFoundError') toast('Gagal: ' + (e.message || e)); }
}
function onConn(isDemo) {
  connected = true; demo = isDemo; S = isDemo ? S : newState();
  $('#btnConn').textContent = 'Putus'; $('#btnConn').classList.add('on');
  $('#sub').textContent = (isDemo ? 'Mode demo' : 'Terhubung · ' + link.name);
  txNow('GET'); setTimeout(() => txNow('LV,1'), 600);
  toast(isDemo ? 'Mode demo aktif' : 'Terhubung'); render();
}
function onDisc(msg) {
  connected = false; demo = false; link = null; stopDemo();
  $('#btnConn').textContent = 'Hubungkan'; $('#btnConn').classList.remove('on'); $('#sub').textContent = 'Belum terhubung';
  toast(msg || 'Terputus'); render();
}

/* ------------------------------ parser ------------------------------ */
function parse(line) {
  const t = line.split(','), c = t[0], n = i => +t[i], i = n(1);
  switch (c) {
    case 'FW': S.fw = t[1]; break;
    case 'GN': S.gain[i] = n(2); break;
    case 'MU': S.mute[i] = n(2) !== 0; break;
    case 'PL': S.pol[i] = n(2); break;
    case 'DL': S.delay[i] = n(2); break;
    case 'MX': S.mx[i] = n(2); break;
    case 'GQ': S.gq[i] = n(2); break;
    case 'GA': if (i < 2) for (let b = 0; b < 15; b++) S.geq[i][b] = n(2 + b); break;
    case 'PE': { const p = S.peq[i][n(2)]; if (p) Object.assign(p, { on: n(3) !== 0, gain: n(4), freq: n(5), q: n(6), type: n(7) }); break; }
    case 'XO': Object.assign(S.xo[i], { hf: n(2), ht: n(3), hs: n(4), lf: n(5), lt: n(6), ls: n(7) }); break;
    case 'LM': Object.assign(S.lm[i], { thr: n(2), atk: n(3), rel: n(4), rat: n(5) }); break;
    case 'GT': Object.assign(S.gt[i], { thr: n(2), knee: n(3), atk: n(4), rel: n(5) }); break;
    case 'PR': if (t[1] === 'I') S.pr[n(2)] = { used: n(3) !== 0, name: t.slice(4).join(',') || ('Preset ' + (n(2) + 1)) }; break;
    case 'BN': S.bn = t.slice(1).join(','); break;
    case 'TG': S.tg = { type: n(1), freq: n(2), level: n(3), out: n(4), on: n(5) !== 0 }; break;
    case 'SB': S.sb = { on: n(1) !== 0, lvl: n(2), freq: n(3), out: n(4) }; break;
    case 'ST': S.st = { theme: n(1), led: n(2), icon: n(3), view: n(4) }; break;
    case 'SY': S.sy = { flash: n(1), psram: n(2), heap: n(3) }; break;
    case 'MT': onMeter(t); return;
    case 'RT': { const s = t[1] || ''; for (let b = 0; b < 30; b++) S.rt[b] = parseInt(s.substr(b * 2, 2), 10) / 99 || 0; drawRta(); return; }
    case 'END': break;
    default: return;
  }
  scheduleRender();
}
function onMeter(t) {
  const now = performance.now();
  for (let c = 0; c < 6; c++) {
    const v = +t[1 + c] / 99; S.mt[c] = v;
    if (v >= S.peak[c] || now - S.peakT[c] > 1200) { S.peak[c] = v; S.peakT[c] = now; }
    if (S.mt[c] > 0.985) { if (c < 2) S.clip[c] = now; }
  }
  for (let o = 0; o < 4; o++) { S.gr[o] = (+t[7 + o] || 0) / 2; if (S.gr[o] > 0.4) S.lim[o] = now; }
  S.cpu = +t[11] || 0;
  drawMeters();
}

/* ------------------------------ helpers UI ------------------------------ */
let toastT = 0;
function toast(m) { const e = $('#toast'); e.textContent = m; e.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => e.classList.remove('show'), 2200); }
const B = []; let page = 'overview', selIn = 0, selOut = 2, selPeqBand = 0, interacting = false, renderT = 0;
function scheduleRender() { clearTimeout(renderT); renderT = setTimeout(() => { if (!interacting) render(); }, 120); }
const bind = o => { B.push(o); return B.length - 1; };
const f1 = v => (Math.round(v * 10) / 10).toFixed(1);
const fHz = f => f >= 1000 ? (f / 1000).toFixed(f >= 10000 ? 1 : 2).replace(/\.?0+$/, '') + ' kHz' : Math.round(f) + ' Hz';
const logPos = (f, a = 20, b = 20000) => Math.round(Math.log(f / a) / Math.log(b / a) * 1000);
const logVal = (p, a = 20, b = 20000) => a * Math.pow(b / a, p / 1000);
function slider(label, min, max, step, get, set, fmt, cls) {
  const id = bind({ min, max, step, get, set, fmt, log: false });
  return `<div class="row ${cls || ''}"><label>${label}</label><input type="range" data-b="${id}" min="${min}" max="${max}" step="${step}" value="${get()}"><span class="val" id="v${id}">${fmt(get())}</span></div>`;
}
function fslider(label, get, set, a = 20, b = 20000) {
  const id = bind({ log: true, a, b, get, set, fmt: fHz });
  return `<div class="row"><label>${label}</label><input type="range" data-b="${id}" min="0" max="1000" step="1" value="${logPos(get(), a, b)}"><span class="val" id="v${id}">${fHz(get())}</span></div>`;
}
function seg(items, cur, act, extra) {
  return '<div class="seg">' + items.map((n, i) => `<button class="${i === cur ? 'act' : ''}" data-a="${act}" data-v="${i}" ${extra || ''}>${n}</button>`).join('') + '</div>';
}
function sw(on, act, v) { return `<button class="sw ${on ? 'on' : ''}" data-a="${act}" data-v="${v === undefined ? '' : v}" aria-pressed="${on}"></button>`; }
function chTabs(sel, act, from, to) {
  let h = '<div class="tabs">';
  for (let c = from; c <= to; c++) h += `<button class="${c < 2 ? 'in' : ''} ${c === sel ? 'act' : ''}" data-a="${act}" data-v="${c}">${CH[c]}</button>`;
  return h + '</div>';
}

/* ------------------------------ kurva ------------------------------ */
function cvs(id, h) { const c = document.getElementById(id); if (!c) return null; const dpr = window.devicePixelRatio || 1, w = c.clientWidth || 300; c.width = w * dpr; c.height = h * dpr; c.style.height = h + 'px'; const g = c.getContext('2d'); g.scale(dpr, dpr); g.W = w; g.H = h; return g; }
function fx(g, f) { return 28 + (Math.log10(f / 20) / 3) * (g.W - 36); }
function gridFreq(g, top, bot) {
  g.strokeStyle = '#1b2b4a'; g.fillStyle = '#6f7fa0'; g.font = '10px system-ui'; g.lineWidth = 1;
  [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000].forEach(f => {
    const x = fx(g, f); g.beginPath(); g.moveTo(x, top); g.lineTo(x, bot); g.stroke();
    g.textAlign = 'center'; g.fillText(f >= 1000 ? f / 1000 + 'k' : f, x, g.H - 3);
  });
}
function biquadMag(type, f0, gainDb, q, f) {   // RBJ
  const A = Math.pow(10, gainDb / 40), w0 = 2 * Math.PI * f0 / 48000, cs = Math.cos(w0), al = Math.sin(w0) / (2 * q);
  let b0, b1, b2, a0, a1, a2;
  if (type === 0) { b0 = 1 + al * A; b1 = -2 * cs; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * cs; a2 = 1 - al / A; }
  else if (type === 3) { b0 = 1; b1 = -2 * cs; b2 = 1; a0 = 1 + al; a1 = -2 * cs; a2 = 1 - al; }
  else {
    const sq = 2 * Math.sqrt(A) * al, s = type === 1 ? 1 : -1;
    b0 = A * ((A + 1) - s * (A - 1) * cs + sq); b1 = s * 2 * A * ((A - 1) - s * (A + 1) * cs); b2 = A * ((A + 1) - s * (A - 1) * cs - sq);
    a0 = (A + 1) + s * (A - 1) * cs + sq; a1 = -s * 2 * ((A - 1) + s * (A + 1) * cs); a2 = (A + 1) + s * (A - 1) * cs - sq;
  }
  const w = 2 * Math.PI * f / 48000, c1 = Math.cos(w), s1 = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
  const nr = b0 + b1 * c1 + b2 * c2, ni = -(b1 * s1 + b2 * s2), dr = a0 + a1 * c1 + a2 * c2, di = -(a1 * s1 + a2 * s2);
  return 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di));
}
function xoDb(x, f) {
  let db = 0;
  const part = (type, slopeIdx, fc, hp) => {
    const sl = SLOPES[type][slopeIdx] || 0; if (!sl) return 0;
    const r = hp ? fc / f : f / fc, n = sl / 6;
    if (type === 1) return -20 * Math.log10(1 + Math.pow(r, n));
    return -10 * Math.log10(1 + Math.pow(r, 2 * n));
  };
  db += part(x.ht, x.hs, x.hf, true); db += part(x.lt, x.ls, x.lf, false);
  return db;
}
function drawFreqCurve(id, fn, opt) {
  const g = cvs(id, opt.h || 190); if (!g) return;
  const top = 8, bot = g.H - 16, lo = opt.lo, hi = opt.hi, y = d => bot - (clamp(d, lo, hi) - lo) / (hi - lo) * (bot - top);
  g.fillStyle = '#0a1324'; g.fillRect(0, 0, g.W, g.H);
  gridFreq(g, top, bot);
  g.strokeStyle = '#1b2b4a'; g.fillStyle = '#6f7fa0'; g.textAlign = 'right';
  for (let d = Math.ceil(lo / opt.step) * opt.step; d <= hi; d += opt.step) { g.beginPath(); g.moveTo(28, y(d)); g.lineTo(g.W - 8, y(d)); g.stroke(); g.fillText(d, 24, y(d) + 3); }
  const ser = opt.series || [{ fn, col: '#fb923c' }];
  ser.forEach(s => {
    g.beginPath(); g.strokeStyle = s.col; g.lineWidth = s.w || 2;
    for (let px = 0; px <= g.W - 36; px += 2) { const f = 20 * Math.pow(1000, px / (g.W - 36)), v = s.fn(f); px ? g.lineTo(28 + px, y(v)) : g.moveTo(28 + px, y(v)); }
    g.stroke();
    if (s.fill) { g.lineTo(g.W - 8, y(0)); g.lineTo(28, y(0)); g.closePath(); g.fillStyle = s.fill; g.fill(); }
  });
  return { g, y, top, bot };
}
function drawXo() {
  const x = S.xo[selOut]; drawFreqCurve('cvXo', null, { lo: -48, hi: 6, step: 12, series: [{ fn: f => xoDb(x, f), col: '#22d3ee', fill: 'rgba(34,211,238,.12)' }] });
}
function peqDb(ch, f) { let d = 0; S.peq[ch].forEach(p => { if (p.on) d += biquadMag(p.type, p.freq, p.gain, p.q, f); }); return d; }
let peqGeo = null;
function drawPeq() {
  const ch = selOut, r = drawFreqCurve('cvPeq', null, { h: 230, lo: -18, hi: 18, step: 6, series: [{ fn: f => peqDb(ch, f), col: '#fb923c', w: 2.5, fill: 'rgba(251,146,60,.10)' }] });
  if (!r) return; peqGeo = r;
  S.peq[ch].forEach((p, i) => {
    const x = fx(r.g, p.freq), y = r.y(p.type === 3 ? 0 : p.gain);
    r.g.beginPath(); r.g.arc(x, y, i === selPeqBand ? 9 : 7, 0, 7); r.g.fillStyle = p.on ? (i === selPeqBand ? '#fb923c' : '#22d3ee') : '#2a3a5c'; r.g.fill();
    r.g.fillStyle = p.on ? '#04222a' : '#9fb0cf'; r.g.font = 'bold 10px system-ui'; r.g.textAlign = 'center'; r.g.fillText(i + 1, x, y + 3.5);
  });
}
function drawGeq() {
  const ch = selIn; drawFreqCurve('cvGeq', null, { h: 120, lo: -15, hi: 15, step: 5, series: [{ fn: f => { const L = Math.log(f); let d = 0; const q = Math.max(S.gq[ch], .3); S.geq[ch].forEach((g, b) => { if (g) d += biquadMag(0, GEQ_F[b], g, q, f); }); return d; }, col: '#22d3ee', w: 2.5, fill: 'rgba(34,211,238,.10)' }] });
}
function drawComp() {
  const c = document.getElementById('cvLm'); if (!c) return; const L = S.lm[selOut], g = cvs('cvLm', 190);
  const s = g.H - 24, x0 = 30, y0 = 8, X = d => x0 + (d + 60) / 60 * (g.W - x0 - 10), Y = d => y0 + (1 - (d + 60) / 60) * (g.H - 24 - y0);
  g.fillStyle = '#0a1324'; g.fillRect(0, 0, g.W, g.H); g.strokeStyle = '#1b2b4a'; g.fillStyle = '#6f7fa0'; g.font = '10px system-ui';
  for (let d = -60; d <= 0; d += 12) { g.beginPath(); g.moveTo(X(d), y0); g.lineTo(X(d), Y(-60)); g.stroke(); g.beginPath(); g.moveTo(x0, Y(d)); g.lineTo(g.W - 10, Y(d)); g.stroke(); g.textAlign = 'center'; g.fillText(d, X(d), g.H - 8); g.textAlign = 'right'; g.fillText(d, 26, Y(d) + 3); }
  g.strokeStyle = '#33476f'; g.setLineDash([4, 4]); g.beginPath(); g.moveTo(X(-60), Y(-60)); g.lineTo(X(0), Y(0)); g.stroke(); g.setLineDash([]);
  g.strokeStyle = '#fb923c'; g.lineWidth = 2.5; g.beginPath();
  for (let d = -60; d <= 0; d += 1) { const o = d <= L.thr ? d : (L.rat >= 20 ? L.thr : L.thr + (d - L.thr) / L.rat); d === -60 ? g.moveTo(X(d), Y(o)) : g.lineTo(X(d), Y(o)); } g.stroke();
  g.fillStyle = '#22d3ee'; g.beginPath(); g.arc(X(L.thr), Y(L.thr), 5, 0, 7); g.fill();
}
function drawGate() {
  const g = cvs('cvGt', 120); if (!g) return; const G = S.gt[selIn];
  const X = d => 30 + (d + 80) / 80 * (g.W - 40), Y = d => 8 + (1 - (d + 80) / 80) * (g.H - 24);
  g.fillStyle = '#0a1324'; g.fillRect(0, 0, g.W, g.H); g.strokeStyle = '#1b2b4a'; g.fillStyle = '#6f7fa0'; g.font = '10px system-ui'; g.textAlign = 'center';
  for (let d = -80; d <= 0; d += 20) { g.beginPath(); g.moveTo(X(d), 8); g.lineTo(X(d), Y(-80)); g.stroke(); g.fillText(d, X(d), g.H - 4); }
  g.strokeStyle = '#22d3ee'; g.lineWidth = 2.5; g.beginPath(); g.moveTo(X(-80), Y(-80));
  const lo = G.thr - G.knee; g.lineTo(X(lo), Y(-80)); g.lineTo(X(G.thr), Y(G.thr)); g.lineTo(X(0), Y(0)); g.stroke();
}
function drawRta() {
  const g = cvs('cvRta', 120); if (!g) return; g.fillStyle = '#0a1324'; g.fillRect(0, 0, g.W, g.H);
  const n = 30, w = (g.W - 12) / n;
  for (let i = 0; i < n; i++) { const v = S.rt[i], h = v * (g.H - 8); const gr = g.createLinearGradient(0, g.H, 0, 0); gr.addColorStop(0, '#22d3ee'); gr.addColorStop(.7, '#4ade80'); gr.addColorStop(1, '#facc15'); g.fillStyle = gr; g.fillRect(6 + i * w + 1, g.H - 4 - h, w - 2, h); }
}
function drawMeters() {
  const now = performance.now();
  for (let c = 0; c < 6; c++) {
    const e = document.getElementById('m' + c); if (!e) continue;
    e.querySelector('i').style.height = (S.mt[c] * 100) + '%';
    e.querySelector('b').style.bottom = clamp(S.peak[c] * 100 - 1, 0, 98) + '%';
    e.parentNode.querySelector('.db').textContent = S.mt[c] <= 0.001 ? '-∞' : Math.round(S.mt[c] * 60 - 60) + ' dB';
    const l = document.getElementById('l' + c);
    if (l) { l.className = 'lamp' + (c < 2 ? (now - S.clip[c] < 700 ? ' clip' : '') : (now - S.lim[c - 2] < 700 ? ' lim' : '')); }
  }
}

/* ------------------------------ halaman ------------------------------ */
const ICON = {
  overview: '<svg viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/></svg>',
  inputs: '<svg viewBox="0 0 24 24"><path d="M3 12h11M10 7l5 5-5 5"/><rect x="16" y="4" width="5" height="16" rx="1.5"/></svg>',
  outputs: '<svg viewBox="0 0 24 24"><path d="M10 12h11M17 7l5 5-5 5" transform="translate(-2 0)"/><rect x="3" y="4" width="5" height="16" rx="1.5"/></svg>',
  xover: '<svg viewBox="0 0 24 24"><path d="M3 18c6 0 6-12 9-12s3 12 9 12"/></svg>',
  eq: '<svg viewBox="0 0 24 24"><path d="M4 20V10M12 20V4M20 20v-7"/><circle cx="4" cy="8" r="2"/><circle cx="12" cy="6" r="2"/><circle cx="20" cy="11" r="2"/></svg>',
  presets: '<svg viewBox="0 0 24 24"><path d="M5 3h11l3 3v15H5z"/><path d="M8 3v6h7V3M8 21v-7h8v7"/></svg>',
  tools: '<svg viewBox="0 0 24 24"><path d="M14 6a4 4 0 0 0 5 5l-9 9a2.1 2.1 0 0 1-3-3l9-9a4 4 0 0 0-2-2z"/></svg>',
  bt: '<svg viewBox="0 0 24 24"><path d="M7 7l10 10-5 4V3l5 4L7 17"/></svg>'
};
const PAGES = [['overview', 'Overview'], ['inputs', 'Inputs'], ['outputs', 'Outputs'], ['xover', 'X-Over'], ['eq', 'EQ Curve'], ['presets', 'Presets'], ['tools', 'Tools'], ['bt', 'Bluetooth']];
function buildNav() { $('#nav').innerHTML = PAGES.map(([k, n]) => `<button data-a="page" data-v="${k}" class="${k === page ? 'act' : ''}">${ICON[k === 'xover' ? 'xover' : k]}${n}</button>`).join(''); }

function pgOverview() {
  let m = '<div class="meters">';
  for (let c = 0; c < 6; c++) m += `<div class="mt ${c < 2 ? 'in' : 'out'}"><span class="nm">${CH[c]}</span><div class="lamp" id="l${c}"></div><div class="bar" id="m${c}"><i></i><b></b></div><span class="db">-∞</span><button class="mute ${S.mute[c] ? 'on' : ''}" data-a="mute" data-v="${c}">MUTE</button></div>`;
  m += '</div>';
  const slots = S.pr.map((p, i) => `<div class="slot ${p.used ? 'used' : ''}" data-a="loadp" data-v="${i}"><b>${i + 1}</b><span>${esc(p.name)}</span></div>`).join('');
  return `<div class="card"><h3>Console <small>${connected ? 'CPU ' + Math.round(S.cpu) + '%' : 'offline'}</small></h3>${m}</div>
  <div class="card"><h3>Preset aktif <small>ketuk untuk memuat</small></h3><div class="slots">${slots}</div></div>
  <div class="card"><h3>Analyzer RTA <small>1/3 oktaf</small></h3><canvas id="cvRta"></canvas></div>
  <div class="card"><h3>Matrix output</h3>${[0, 1, 2, 3].map(o => `<div class="row"><label>OUT ${o + 1}</label>${seg(MX, S.mx[o], 'mx' + o)}</div>`).join('')}</div>`;
}
function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function polRow(c) { return `<div class="row"><label>Polaritas</label>${seg(POL, S.pol[c], 'pol')}</div>`; }
function pgInputs() {
  const c = selIn, G = S.gt[c];
  let geq = '<div class="geq">';
  for (let b = 0; b < 15; b++) { const id = bind({ min: -15, max: 15, step: .5, get: () => S.geq[c][b], set: v => { S.geq[c][b] = v; tx('GB' + c + ',' + b, `GB,${c},${b},${v}`); drawGeq(); }, fmt: f1 }); geq += `<div><span id="v${id}">${S.geq[c][b] ? f1(S.geq[c][b]) : '0'}</span><input type="range" data-b="${id}" min="-15" max="15" step="0.5" value="${S.geq[c][b]}"><span>${GEQ_L[b]}</span></div>`; }
  geq += '</div>';
  return chTabs(c, 'selIn', 0, 1) + `<div class="grid g2">
  <div class="card"><h3>Preamp</h3>${slider('Gain', -40, 15, .5, () => S.gain[c], v => { S.gain[c] = v; tx('GN' + c, `GN,${c},${v}`); }, v => (v > 0 ? '+' : '') + f1(v) + ' dB')}${polRow(c)}
   ${slider('Delay', 0, 100, .01, () => S.delay[c], v => { S.delay[c] = v; tx('DL' + c, `DL,${c},${v}`); }, v => v.toFixed(2) + ' ms')}
   <div class="row"><label>Mute</label>${sw(S.mute[c], 'mute', c)}</div></div>
  <div class="card"><h3>Noise Gate</h3><canvas id="cvGt"></canvas>
   ${slider('Threshold', -80, 0, 1, () => G.thr, v => { G.thr = v; sendGt(c); drawGate(); }, v => v + ' dB')}${slider('Knee', 0, 20, 1, () => G.knee, v => { G.knee = v; sendGt(c); drawGate(); }, v => v + ' dB')}
   ${slider('Attack', 1, 100, 1, () => G.atk, v => { G.atk = v; sendGt(c); }, v => v + ' ms')}${slider('Release', 10, 1000, 10, () => G.rel, v => { G.rel = v; sendGt(c); }, v => v + ' ms')}</div></div>
  <div class="card"><h3>GEQ 15 band <small><button class="btn" data-a="geqflat" style="padding:4px 10px">Flat</button></small></h3><canvas id="cvGeq"></canvas>${geq}
   ${slider('Q', .5, 10, .1, () => S.gq[c], v => { S.gq[c] = v; tx('GQ' + c, `GQ,${c},${v}`); drawGeq(); }, f1)}</div>`;
}
const sendGt = c => { const G = S.gt[c]; tx('GT' + c, `GT,${c},${G.thr},${G.knee},${G.atk},${G.rel}`); };
const sendLm = c => { const L = S.lm[c]; tx('LM' + c, `LM,${c},${L.thr},${L.atk},${L.rel},${L.rat}`); };
function pgOutputs() {
  const c = selOut, L = S.lm[c], o = c - 2;
  return chTabs(c, 'selOut', 2, 5) + `<div class="grid g2">
  <div class="card"><h3>Output</h3><div class="row"><label>Sumber</label>${seg(MX, S.mx[o], 'mx' + o)}</div>
   ${slider('Gain', -40, 15, .5, () => S.gain[c], v => { S.gain[c] = v; tx('GN' + c, `GN,${c},${v}`); }, v => (v > 0 ? '+' : '') + f1(v) + ' dB', 'or')}${polRow(c)}
   ${slider('Delay', 0, 300, .01, () => S.delay[c], v => { S.delay[c] = v; tx('DL' + c, `DL,${c},${v}`); }, v => v.toFixed(2) + ' ms', 'or')}
   <div class="row"><label>Jarak</label><span class="note">≈ ${(S.delay[c] * 0.343).toFixed(2)} m (time alignment)</span></div>
   <div class="row"><label>Mute</label>${sw(S.mute[c], 'mute', c)}</div></div>
  <div class="card"><h3>Comp &amp; Limit <small>GR ${f1(S.gr[o])} dB</small></h3><canvas id="cvLm"></canvas>
   ${slider('Threshold', -60, 0, 1, () => L.thr, v => { L.thr = v; sendLm(c); drawComp(); }, v => v + ' dB', 'or')}${slider('Attack', 1, 100, 1, () => L.atk, v => { L.atk = v; sendLm(c); }, v => v + ' ms', 'or')}
   ${slider('Release', 10, 1000, 10, () => L.rel, v => { L.rel = v; sendLm(c); }, v => v + ' ms', 'or')}${slider('Ratio', 1, 20, .5, () => L.rat, v => { L.rat = v; sendLm(c); drawComp(); }, v => (v >= 20 ? '∞' : f1(v)) + ':1', 'or')}</div></div>`;
}
const sendXo = c => { const x = S.xo[c]; tx('XO' + c, `XO,${c},${x.hf},${x.ht},${x.hs},${x.lf},${x.lt},${x.ls}`); };
const XO_PRE = [['Full range', { hf: 20, ht: 1, hs: 0, lf: 20000, lt: 1, ls: 0 }], ['Sub 80 Hz', { hf: 20, ht: 1, hs: 0, lf: 80, lt: 1, ls: 2 }], ['Low 80–500', { hf: 80, ht: 1, hs: 2, lf: 500, lt: 1, ls: 2 }],
  ['Mid 500–3k', { hf: 500, ht: 1, hs: 2, lf: 3000, lt: 1, ls: 2 }], ['High 3k↑', { hf: 3000, ht: 1, hs: 2, lf: 20000, lt: 1, ls: 0 }], ['HPF 30 Hz', { hf: 30, ht: 0, hs: 4, lf: 20000, lt: 1, ls: 0 }]];
function pgXover() {
  const c = selOut, x = S.xo[c];
  const sl = (t, cur, act) => '<div class="seg">' + SLOPES[t].map((s, i) => `<button class="${i === cur ? 'act' : ''}" data-a="${act}" data-v="${i}">${s ? s + ' dB' : 'OFF'}</button>`).join('') + '</div>';
  return chTabs(c, 'selOut', 2, 5) + `<div class="card"><h3>Respons X-Over</h3><canvas id="cvXo"></canvas>
  <div class="chips">${XO_PRE.map((p, i) => `<button class="chip" data-a="xopre" data-v="${i}">${p[0]}</button>`).join('')}</div></div>
  <div class="grid g2"><div class="card"><h3>HPF</h3>${fslider('Frekuensi', () => x.hf, v => { x.hf = Math.round(v); sendXo(c); drawXo(); })}
   <div class="row"><label>Tipe</label>${seg(XO_T, x.ht, 'hpt')}</div><div class="row"><label>Slope</label>${sl(x.ht, x.hs, 'hps')}</div></div>
  <div class="card"><h3>LPF</h3>${fslider('Frekuensi', () => x.lf, v => { x.lf = Math.round(v); sendXo(c); drawXo(); })}
   <div class="row"><label>Tipe</label>${seg(XO_T, x.lt, 'lpt')}</div><div class="row"><label>Slope</label>${sl(x.lt, x.ls, 'lps')}</div></div></div>`;
}
const sendPe = (c, b) => { const p = S.peq[c][b]; tx('PE' + c + b, `PE,${c},${b},${p.on ? 1 : 0},${p.gain},${p.freq},${p.q},${p.type}`); };
function pgEq() {
  const c = selOut, b = selPeqBand, p = S.peq[c][b];
  return chTabs(c, 'selOut', 2, 5) + `<div class="card"><h3>PEQ 7 band <small><button class="btn" data-a="peqflat" style="padding:4px 10px">Reset</button></small></h3><canvas id="cvPeq"></canvas>
  <div class="chips">${S.peq[c].map((q, i) => `<button class="chip ${i === b ? 'act' : ''} ${q.on ? '' : 'dim'}" data-a="band" data-v="${i}">${i + 1}</button>`).join('')}</div></div>
  <div class="card"><h3>Band ${b + 1} <small>${sw(p.on, 'peqon')}</small></h3><div class="row"><label>Tipe</label>${seg(PEQ_T, p.type, 'peqt')}</div>
   ${fslider('Frekuensi', () => p.freq, v => { p.freq = Math.round(v); sendPe(c, b); drawPeq(); })}
   ${slider('Gain', -15, 15, .5, () => p.gain, v => { p.gain = v; sendPe(c, b); drawPeq(); }, v => (v > 0 ? '+' : '') + f1(v) + ' dB', 'or')}
   ${slider('Q', .5, 10, .1, () => p.q, v => { p.q = v; sendPe(c, b); drawPeq(); }, f1, 'or')}</div>`;
}
function pgPresets() {
  return `<div class="card"><h3>Preset <small>10 slot</small></h3>` + S.pr.map((p, i) => `<div class="row"><b style="flex:0 0 22px;color:var(--cy)">${i + 1}</b><span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(p.name)} <span class="note">${p.used ? '' : '(kosong)'}</span></span>
   <button class="btn cy" data-a="loadp" data-v="${i}" ${p.used ? '' : 'disabled'}>Muat</button><button class="btn or" data-a="savep" data-v="${i}">Simpan</button><button class="btn" data-a="renp" data-v="${i}">Nama</button><button class="btn rd" data-a="delp" data-v="${i}" ${p.used ? '' : 'disabled'}>✕</button></div>`).join('') + '</div>' +
    `<div class="card"><h3>Ganti nama</h3><div class="row"><input type="text" id="prName" maxlength="8" placeholder="maks 8 huruf, pilih slot lalu ketuk Nama"></div></div>`;
}
function pgTools() {
  const t = S.tg, s = S.sb, y = S.st;
  return `<div class="grid g2"><div class="card"><h3>Tone Generator <small>${sw(t.on, 'tgon')}</small></h3><div class="row"><label>Sinyal</label>${seg(SIG, t.type, 'tgt')}</div>
   ${t.type === 0 ? fslider('Frekuensi', () => t.freq, v => { t.freq = Math.round(v); sendTg(); }) : ''}${slider('Level', -80, 0, 1, () => t.level, v => { t.level = v; sendTg(); }, v => v + ' dBFS')}
   <div class="row"><label>Output</label>${seg(['Semua', 'OUT 1', 'OUT 2', 'OUT 3', 'OUT 4'], t.out, 'tgo')}</div><p class="note">Turunkan level amplifier sebelum menyalakan generator.</p></div>
  <div class="card"><h3>Sub Harmonic <small>${sw(s.on, 'sbon')}</small></h3>${slider('Level', 0, 100, 1, () => s.lvl, v => { s.lvl = v; sendSb(); }, v => v + ' %', 'or')}
   ${slider('Frekuensi', 40, 120, 5, () => s.freq, v => { s.freq = v; sendSb(); }, v => v + ' Hz → ' + (v / 2) + ' Hz', 'or')}<div class="row"><label>Output</label>${seg(['Semua', 'OUT 1', 'OUT 2', 'OUT 3', 'OUT 4'], s.out, 'sbo')}</div></div></div>
  <div class="card"><h3>RTA</h3><canvas id="cvRta"></canvas></div>
  <div class="card"><h3>Tampilan perangkat</h3>
   <div class="row"><label>Tema</label><select data-a="stheme">${THEMES.map((n, i) => `<option value="${i}" ${i === y.theme ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
   <div class="row"><label>LED bar</label>${seg(LEDM, y.led, 'sled')}</div><div class="row"><label>Ikon</label>${seg(ICONS, y.icon, 'sicon')}</div>
   <div class="row"><label>Layar Home</label>${seg(VIEWS, y.view, 'sview')}</div></div>
  <div class="grid g2"><div class="card"><h3>Sistem</h3><div class="kv"><span>Firmware</span><b>${esc(S.fw)}</b><span>Nama BT</span><b>${esc(S.bn)}</b><span>Flash / PSRAM</span><b>${S.sy ? S.sy.flash + ' MB / ' + S.sy.psram + ' MB' : '-'}</b><span>Heap bebas</span><b>${S.sy ? S.sy.heap + ' KB' : '-'}</b></div></div>
  <div class="card"><h3>OTA &amp; Logo</h3><p class="note">Di perangkat: <b>Menu ▸ Tema/Sistem ▸ OTA &amp; Pengaturan</b>. Sambungkan HP ke Wi-Fi perangkat, buka <b>http://192.168.4.1</b> (halaman perangkat) untuk update firmware dan ganti logo Standby/Booting. Bluetooth mati saat mode OTA.</p></div>
  <div class="card"><h3>Keamanan</h3><p class="note">PIN Lock dan Auto Lock diatur di perangkat (Sistem ▸ PIN Lock). Saat perangkat terkunci, perintah dari aplikasi diabaikan sampai PIN dibuka.</p></div>
  <div class="card"><h3>DSP Pro</h3><p class="note">Tersedia: Tone Generator dan Sub Harmonic (di atas). Fitur lain menyusul.</p></div></div>`;
}
const sendTg = () => { const t = S.tg; tx('TG', `TG,${t.type},${t.freq},${t.level},${t.out},${t.on ? 1 : 0}`); };
const sendSb = () => { const s = S.sb; tx('SB', `SB,${s.on ? 1 : 0},${s.lvl},${s.freq},${s.out}`); };
const sendSt = () => { const y = S.st; txNow(`ST,${y.theme},${y.led},${y.icon},${y.view}`); };
function pgBt() {
  return `<div class="card hero"><img src="icons/logo.png" alt="DNE Music"><h3 style="justify-content:center;margin-top:14px">${connected ? (demo ? 'Mode demo' : 'Terhubung') : 'Belum terhubung'}</h3>
  <p class="note">${connected ? esc(demo ? 'Simulasi tanpa perangkat' : link.name) : 'Nyalakan Bluetooth perangkat (Menu ▸ Bluetooth), lalu ketuk Hubungkan.'}</p>
  <div class="seg" style="justify-content:center"><button class="btn or" data-a="conn">${connected ? 'Putuskan' : 'Hubungkan BLE'}</button>${connected ? '' : '<button class="btn cy" data-a="demo">Coba mode demo</button>'}</div></div>
  <div class="card ${('bluetooth' in navigator) ? '' : 'warn'}"><h3>Kompatibilitas</h3><p class="note">Web Bluetooth tersedia di Chrome/Edge (Android, Windows, macOS, Linux, ChromeOS) dan harus dibuka lewat <b>HTTPS</b> atau localhost. iPhone/Safari belum mendukung. ${('bluetooth' in navigator) ? 'Browser ini mendukung.' : '<b>Browser ini tidak mendukung Web Bluetooth.</b>'}</p></div>
  <div class="card"><h3>Nama Bluetooth</h3><div class="row"><input type="text" id="btName" maxlength="12" value="${esc(S.bn)}"><button class="btn cy" data-a="rename">Ganti</button></div><p class="note">Perangkat akan restart BLE; sambungkan ulang setelah nama berubah.</p></div>
  <div class="card"><h3>Pasang sebagai aplikasi</h3><p class="note">Chrome ▸ menu ⋮ ▸ <b>Instal aplikasi</b> / <b>Tambahkan ke layar utama</b>.</p></div>`;
}

/* ------------------------------ render ------------------------------ */
const PG = { overview: pgOverview, inputs: pgInputs, outputs: pgOutputs, xover: pgXover, eq: pgEq, presets: pgPresets, tools: pgTools, bt: pgBt };
function render() {
  B.length = 0; buildNav();
  $('#view').innerHTML = PG[page]();
  ({ overview: () => { drawRta(); drawMeters(); }, inputs: () => { drawGeq(); drawGate(); }, outputs: drawComp, xover: drawXo, eq: drawPeq, tools: drawRta })[page]?.();
}
window.addEventListener('resize', () => { if (!interacting) render(); });

/* ------------------------------ events ------------------------------ */
document.addEventListener('input', e => {
  const t = e.target; if (t.dataset.b === undefined) return;
  const o = B[+t.dataset.b]; let v = +t.value;
  if (o.log) v = logVal(v, o.a, o.b); else if (o.step < 1) v = Math.round(v / o.step) * o.step;
  o.set(v); const lab = document.getElementById('v' + t.dataset.b); if (lab) lab.textContent = o.fmt(o.log ? o.get() : v);
});
document.addEventListener('pointerdown', e => { if (e.target.type === 'range') interacting = true; });
document.addEventListener('pointerup', () => { if (interacting) { interacting = false; scheduleRender(); } });
document.addEventListener('change', e => { if (e.target.dataset.a === 'stheme') { S.st.theme = +e.target.value; sendSt(); } });
document.addEventListener('click', e => {
  const t = e.target.closest('[data-a]'); if (!t || t.tagName === 'SELECT') return;
  const a = t.dataset.a, v = t.dataset.v, i = +v;
  const c = page === 'inputs' ? selIn : selOut;
  switch (a) {
    case 'page': page = v; render(); window.scrollTo(0, 0); return;
    case 'conn': connected ? (link && link.close(), onDisc('Terputus')) : bleConnect(); return;
    case 'demo': startDemo(); return;
    case 'selIn': selIn = i; break; case 'selOut': selOut = i; break;
    case 'mute': S.mute[i] = !S.mute[i]; txNow(`MU,${i},${S.mute[i] ? 1 : 0}`); break;
    case 'pol': if (c < 2) S.pol[c] = i; else S.pol[c] = i; txNow(`PL,${c},${i}`); break;
    case 'geqflat': S.geq[selIn].fill(0); txNow(`GA,${selIn},${Array(15).fill(0).join(',')}`); break;
    case 'xopre': Object.assign(S.xo[selOut], XO_PRE[i][1]); sendXo(selOut); break;
    case 'hpt': S.xo[c].ht = i; S.xo[c].hs = Math.min(S.xo[c].hs, SLOPES[i].length - 1); sendXo(c); break;
    case 'lpt': S.xo[c].lt = i; S.xo[c].ls = Math.min(S.xo[c].ls, SLOPES[i].length - 1); sendXo(c); break;
    case 'hps': S.xo[c].hs = i; sendXo(c); break; case 'lps': S.xo[c].ls = i; sendXo(c); break;
    case 'band': selPeqBand = i; break;
    case 'peqon': S.peq[c][selPeqBand].on = !S.peq[c][selPeqBand].on; sendPe(c, selPeqBand); break;
    case 'peqt': S.peq[c][selPeqBand].type = i; sendPe(c, selPeqBand); break;
    case 'peqflat': S.peq[c].forEach((p, b) => { p.gain = 0; p.on = false; p.freq = PEQ_DEF[b]; p.q = 1.4; p.type = 0; sendPe(c, b); }); break;
    case 'loadp': if (!S.pr[i].used) { toast('Slot kosong'); return; } txNow(`PR,L,${i}`); toast('Memuat preset ' + (i + 1)); break;
    case 'savep': txNow(`PR,S,${i}`); S.pr[i].used = true; toast('Preset ' + (i + 1) + ' disimpan'); break;
    case 'delp': txNow(`PR,D,${i}`); S.pr[i].used = false; break;
    case 'renp': { const n = ($('#prName')?.value || '').replace(/,/g, ' ').trim().slice(0, 8); if (!n) { toast('Isi nama dulu'); return; } S.pr[i].name = n; txNow(`PR,N,${i},${n}`); break; }
    case 'tgon': S.tg.on = !S.tg.on; sendTg(); break; case 'tgt': S.tg.type = i; sendTg(); break; case 'tgo': S.tg.out = i; sendTg(); break;
    case 'sbon': S.sb.on = !S.sb.on; sendSb(); break; case 'sbo': S.sb.out = i; sendSb(); break;
    case 'sled': S.st.led = i; sendSt(); break; case 'sicon': S.st.icon = i; sendSt(); break; case 'sview': S.st.view = i; sendSt(); break;
    case 'rename': { const n = ($('#btName').value || '').replace(/[^\x20-\x7e,]/g, '').replace(/,/g, '').slice(0, 12); if (n) { txNow('BN,' + n); S.bn = n; toast('Nama dikirim'); } return; }
    default:
      if (/^mx\d$/.test(a)) { S.mx[+a[2]] = i; txNow(`MX,${a[2]},${i}`); break; }
      return;
  }
  render();
});
/* geser titik PEQ di kurva */
(() => {
  let drag = -1;
  const pos = e => { const c = document.getElementById('cvPeq'), r = c.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  document.addEventListener('pointerdown', e => {
    if (e.target.id !== 'cvPeq' || !peqGeo) return; const [x, y] = pos(e); let best = 1e9, bi = -1;
    S.peq[selOut].forEach((p, i) => { const d = Math.hypot(fx(peqGeo.g, p.freq) - x, peqGeo.y(p.type === 3 ? 0 : p.gain) - y); if (d < best) { best = d; bi = i; } });
    if (best < 28) { drag = bi; selPeqBand = bi; interacting = true; e.target.setPointerCapture(e.pointerId); }
  });
  document.addEventListener('pointermove', e => {
    if (drag < 0) return; const [x, y] = pos(e), g = peqGeo.g, p = S.peq[selOut][drag];
    p.freq = Math.round(clamp(20 * Math.pow(10, (x - 28) / (g.W - 36) * 3), 20, 20000)); if (p.type !== 3) p.gain = Math.round(clamp(18 - (y - peqGeo.top) / (peqGeo.bot - peqGeo.top) * 36, -15, 15) * 2) / 2;
    if (!p.on) p.on = true; sendPe(selOut, drag); drawPeq();
  });
  document.addEventListener('pointerup', () => { if (drag >= 0) { drag = -1; interacting = false; render(); } });
})();

/* ------------------------------ mode demo (perangkat simulasi) ------------------------------ */
let demoT = 0, demoStore = {};
function dumpDemo() {
  const L = [];
  L.push('FW,1.20.0');
  for (let i = 0; i < 6; i++) L.push(`GN,${i},${S.gain[i]}`);
  S.pr.forEach((p, i) => L.push(`PR,I,${i},${p.used ? 1 : 0},${p.name}`));
  L.push('BN,' + S.bn, 'SY,16,8,214', 'END');
  L.forEach((l, k) => setTimeout(() => parse(l), k * 4));
}
function startDemo() {
  if (connected) return;
  S = newState(); S.fw = '1.20.0'; S.bn = 'DLMS-DEMO'; S.sy = { flash: 16, psram: 8, heap: 214 };
  S.peq[2][0] = { on: true, gain: 3, freq: 63, q: 1.2, type: 1 }; S.peq[2][3] = { on: true, gain: -4, freq: 630, q: 2, type: 0 };
  S.xo[2] = { hf: 20, ht: 1, hs: 0, lf: 80, lt: 1, ls: 2 }; S.xo[3] = { hf: 80, ht: 1, hs: 2, lf: 3000, lt: 1, ls: 2 }; S.xo[4] = { hf: 3000, ht: 1, hs: 2, lf: 20000, lt: 1, ls: 0 };
  S.lm[2] = { thr: -12, atk: 5, rel: 200, rat: 4 }; S.pr[0] = { used: true, name: 'Flat' }; S.pr[1] = { used: true, name: 'Konser' };
  link = {
    name: 'DEMO',
    async send(line) {
      const t = line.split(',');
      if (t[0] === 'GET') dumpDemo();
      else if (t[0] === 'PR' && t[1] === 'S') demoStore[t[2]] = JSON.stringify(S);
      else if (t[0] === 'PR' && t[1] === 'L' && demoStore[t[2]]) { const o = JSON.parse(demoStore[t[2]]); S.gain = o.gain; S.mute = o.mute; S.peq = o.peq; S.xo = o.xo; S.lm = o.lm; S.geq = o.geq; scheduleRender(); }
      else if (t[0] === 'LV') { if (t[1] === '1') demoLive(); }
    }, close() { }
  };
  onConn(true);
}
function demoLive() {
  stopDemo(); let k = 0;
  demoT = setInterval(() => {
    k++; const m = ['MT'];
    for (let c = 0; c < 6; c++) {
      const base = (c < 2 ? 0.78 : 0.7) + 0.15 * Math.sin(k / 6 + c) + 0.1 * Math.random();
      m.push(S.mute[c] ? 0 : Math.round(clamp(base + (Math.random() < 0.03 ? .2 : 0), 0, 1) * 99));
    }
    for (let o = 0; o < 4; o++) m.push(Math.round(Math.max(0, Math.sin(k / 9 + o) * 8 + 4)));
    m.push(37); feed(m.join(',')); flushRx();
    let r = 'RT,'; for (let b = 0; b < 30; b++) r += String(Math.round(clamp(0.8 - b * 0.012 + 0.12 * Math.sin(k / 5 + b / 3) + 0.08 * Math.random(), 0, 1) * 99)).padStart(2, '0');
    feed(r); flushRx();
  }, 90);
}
function stopDemo() { clearInterval(demoT); demoT = 0; }

/* ------------------------------ start ------------------------------ */
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => { });
render();
