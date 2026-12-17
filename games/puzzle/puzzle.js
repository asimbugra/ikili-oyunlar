import { Room, playerName, setPlayerName } from '../../shared/room.js';

// ---------- Sabitler ----------
const W = 1600, H = 1000;            // masa (dünya koordinatı)
const BW = 840, BH = 560;            // yapboz alanı
const BX = (W - BW) / 2, BY = (H - BH) / 2;
const HOST_COLOR = '#ffb547', GUEST_COLOR = '#8f7dff';

// ---------- DOM ----------
const $ = (id) => document.getElementById(id);
const cv = $('cv'), ctx = cv.getContext('2d');
const hitCtx = document.createElement('canvas').getContext('2d');

// ---------- Durum ----------
let S = null;          // paylaşılan durum: {seed, cols, rows, pieces:[{x,y,g,lk}], start, end, ver}
let geo = null;        // seed'den türetilen geometri: {pw, ph, m, pad, paths[], hT, vT}
let img = null, imgReady = false, sprites = [], flatSprites = [], spriteK = 0;
let order = [];        // çizim sırası (parça id'leri)
const holds = new Map(); // grup id -> 'me' | 'other'
let drag = null;       // {g, id, offX, offY}
let clockOffset = 0;   // ev sahibinin saatiyle fark
let view = { s: 1, ox: 0, oy: 0, dpr: 1 };
const me = { name: '', color: HOST_COLOR };
const other = { name: 'Arkadaşın', color: GUEST_COLOR, x: 0, y: 0, seen: 0, present: false };
let lastDragSend = 0, lastCurSend = 0;
let ghost = false;

const room = new Room('puzzle', {
  onStatus: setStatus,
  onPeerJoin: () => {
    room.send({ t: 'hello', name: me.name, ver: S ? S.ver : -1, seed: S ? S.seed : null });
  },
  onPeerLeave: () => {
    other.present = false;
    for (const [g, who] of holds) if (who === 'other') holds.delete(g);
    toast(`${other.name} ayrıldı`);
    setStatus(room.isHost ? 'waiting' : 'host-missing');
  },
  onMessage,
});

// ---------- Yardımcılar ----------
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const now = () => Date.now() + clockOffset;
const storeKey = () => 'ikili-puzzle-' + room.roomId;

function toast(msg, ms = 2200) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add('hidden'), ms);
}

let audioCtx = null;
function click(pitch = 1) {
  try {
    audioCtx = audioCtx || new AudioContext();
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.type = 'triangle';
    o.frequency.value = 520 * pitch;
    g.gain.setValueAtTime(0.12, audioCtx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.12);
    o.connect(g).connect(audioCtx.destination);
    o.start(); o.stop(audioCtx.currentTime + 0.13);
  } catch (_) {}
}

// ---------- Yapboz üretimi ----------
function newPuzzleState(cols, rows) {
  const seed = (Math.random() * 2 ** 31) | 0;
  const rng = mulberry32(seed ^ 0x5bd1e995);
  const pw = BW / cols, ph = BH / rows, pad = Math.min(pw, ph) * 0.4;
  const pieces = [];
  for (let i = 0; i < cols * rows; i++) {
    let x, y, tries = 0;
    do { // yapboz alanının dışına dağıt
      x = pad + rng() * (W - pw - 2 * pad);
      y = pad + rng() * (H - ph - 2 * pad);
      tries++;
    } while (tries < 200 && x + pw + pad > BX && x - pad < BX + BW && y + ph + pad > BY && y - pad < BY + BH);
    pieces.push({ x, y, g: i, lk: false });
  }
  return { seed, cols, rows, pieces, start: now(), end: 0, ver: 0 };
}

function buildGeometry() {
  const { cols, rows, seed } = S;
  const rng = mulberry32(seed);
  const pw = BW / cols, ph = BH / rows, m = Math.min(pw, ph);
  const hT = [], vT = [];
  for (let r = 0; r < rows - 1; r++) { hT.push([]); for (let c = 0; c < cols; c++) hT[r].push(rng() < 0.5 ? 1 : -1); }
  for (let r = 0; r < rows; r++) { vT.push([]); for (let c = 0; c < cols - 1; c++) vT[r].push(rng() < 0.5 ? 1 : -1); }
  const paths = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const top = r === 0 ? 0 : -hT[r - 1][c];
    const right = c === cols - 1 ? 0 : vT[r][c];
    const bottom = r === rows - 1 ? 0 : hT[r][c];
    const left = c === 0 ? 0 : -vT[r][c - 1];
    const p = new Path2D();
    p.moveTo(0, 0);
    edge(p, 0, 0, pw, 0, top, m);
    edge(p, pw, 0, pw, ph, right, m);
    edge(p, pw, ph, 0, ph, bottom, m);
    edge(p, 0, ph, 0, 0, left, m);
    p.closePath();
    paths.push(p);
  }
  geo = { pw, ph, m, pad: m * 0.36 + 4, paths, snap: m * 0.24 };
  order = S.pieces.map((_, i) => i);
  sortOrder();
}

// Saat yönünde bir kenar; s = +1 dışa çıkıntı, -1 içe girinti, 0 düz.
function edge(p, x0, y0, x1, y1, s, m) {
  if (!s) { p.lineTo(x1, y1); return; }
  const ux = x1 - x0, uy = y1 - y0, L = Math.hypot(ux, uy);
  const dx = ux / L, dy = uy / L, nx = dy, ny = -dx;
  const P = (t, h) => [x0 + dx * (L / 2 + t * m) + nx * h * m * s, y0 + dy * (L / 2 + t * m) + ny * h * m * s];
  p.lineTo(...P(-0.15, 0));
  p.bezierCurveTo(...P(-0.07, 0.07), ...P(-0.26, 0.30), ...P(0, 0.30));
  p.bezierCurveTo(...P(0.26, 0.30), ...P(0.07, 0.07), ...P(0.15, 0));
  p.lineTo(x1, y1);
}

function loadImage() {
  imgReady = false;
  sprites = []; flatSprites = [];
  const seed = S.seed;
  const im = new Image();
  im.crossOrigin = 'anonymous';
  im.onload = () => { if (S && S.seed === seed) { img = im; imgReady = true; buildSprites(); } };
  im.onerror = () => { if (S && S.seed === seed) { img = fallbackArt(seed); imgReady = true; buildSprites(); } };
  im.src = `https://picsum.photos/seed/ikili${seed}/1200/800`;
}

function fallbackArt(seed) {
  const c = document.createElement('canvas');
  c.width = 1200; c.height = 800;
  const g = c.getContext('2d'), rng = mulberry32(seed);
  const hue = rng() * 360;
  const grd = g.createLinearGradient(0, 0, 1200, 800);
  grd.addColorStop(0, `hsl(${hue},70%,55%)`);
  grd.addColorStop(1, `hsl(${(hue + 120) % 360},70%,40%)`);
  g.fillStyle = grd; g.fillRect(0, 0, 1200, 800);
  for (let i = 0; i < 60; i++) {
    g.beginPath();
    g.arc(rng() * 1200, rng() * 800, 20 + rng() * 140, 0, Math.PI * 2);
    g.fillStyle = `hsla(${(hue + rng() * 200) % 360},80%,${40 + rng() * 40}%,0.55)`;
    g.fill();
  }
  return c;
}

function buildSprites() {
  if (!geo || !imgReady) return;
  const k = Math.min(3, Math.max(0.6, view.s * view.dpr));
  spriteK = k;
  const { pw, ph, pad, paths } = geo;
  const sw = Math.ceil((pw + pad * 2) * k), sh = Math.ceil((ph + pad * 2) * k);
  sprites = []; flatSprites = [];
  for (let i = 0; i < paths.length; i++) {
    const c = i % S.cols, r = (i / S.cols) | 0;
    for (const flat of [false, true]) {
      const sc = document.createElement('canvas');
      sc.width = sw; sc.height = sh;
      const g = sc.getContext('2d');
      g.scale(k, k);
      g.translate(pad, pad);
      if (!flat) {
        g.save();
        g.shadowColor = 'rgba(0,0,0,0.5)'; g.shadowBlur = 7 * k; g.shadowOffsetY = 3 * k;
        g.fillStyle = '#000'; g.fill(paths[i]);
        g.restore();
      }
      g.save();
      g.clip(paths[i]);
      g.drawImage(img, -c * pw, -r * ph, BW, BH);
      g.restore();
      g.lineWidth = 1.2 / k * 1.5;
      g.strokeStyle = flat ? 'rgba(0,0,0,0.12)' : 'rgba(255,255,255,0.35)';
      g.stroke(paths[i]);
      (flat ? flatSprites : sprites).push(sc);
    }
  }
}

// ---------- Mantık ----------
const groupOf = (g) => { const a = []; S.pieces.forEach((p, i) => { if (p.g === g) a.push(i); }); return a; };
const correct = (i) => ({ x: BX + (i % S.cols) * geo.pw, y: BY + ((i / S.cols) | 0) * geo.ph });

function sortOrder() { // kilitli parçalar en altta
  order.sort((a, b) => (S.pieces[b].lk ? 1 : 0) - (S.pieces[a].lk ? 1 : 0));
}
function bringToTop(g) {
  const mem = new Set(groupOf(g));
  order = order.filter((i) => !mem.has(i)).concat([...mem]);
}
function moveGroup(g, dx, dy) {
  for (const p of S.pieces) if (p.g === g) { p.x += dx; p.y += dy; }
}

// Bırakılan grubu yerine/komşusuna oturt. Değişiklik olduysa true döner.
function settle(g) {
  let snapped = false;
  for (let guard = 0; guard < 50; guard++) {
    const mem = groupOf(g);
    // 1) Doğru yere yakınsa masaya kilitle
    for (const i of mem) {
      const c = correct(i), p = S.pieces[i];
      if (Math.abs(p.x - c.x) < geo.snap && Math.abs(p.y - c.y) < geo.snap) {
        moveGroup(g, c.x - p.x, c.y - p.y);
        for (const j of mem) S.pieces[j].lk = true;
        return true;
      }
    }
    // 2) Komşu parçaya yakınsa birleştir
    let merged = false;
    outer: for (const i of mem) {
      const ci = i % S.cols, ri = (i / S.cols) | 0;
      for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const cj = ci + dc, rj = ri + dr;
        if (cj < 0 || rj < 0 || cj >= S.cols || rj >= S.rows) continue;
        const j = rj * S.cols + cj, pi = S.pieces[i], pj = S.pieces[j];
        if (pj.g === g || pj.lk || holds.get(pj.g) === 'other') continue;
        const ex = (pj.x - pi.x) - dc * geo.pw, ey = (pj.y - pi.y) - dr * geo.ph;
        if (Math.abs(ex) < geo.snap && Math.abs(ey) < geo.snap) {
          moveGroup(g, ex, ey);
          const ng = Math.min(g, pj.g), og = pj.g;
          for (const p of S.pieces) if (p.g === g || p.g === og) p.g = ng;
          g = ng; merged = snapped = true;
          break outer;
        }
      }
    }
    if (!merged) break;
  }
  return snapped;
}

function lockedCount() { return S.pieces.reduce((n, p) => n + (p.lk ? 1 : 0), 0); }

function checkWin() {
  if (S.end || lockedCount() < S.pieces.length) return;
  S.end = now();
  showWin();
}
function showWin() {
  const sec = Math.round((S.end - S.start) / 1000);
  $('winText').textContent = `${S.pieces.length} parçayı ${fmt(sec)} sürede birlikte bitirdiniz.`;
  $('win').classList.remove('hidden');
  click(1.5); setTimeout(() => click(2), 120);
}
const fmt = (sec) => `${String((sec / 60) | 0).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;

function applyState(next, fromNet) {
  const changedLayout = !S || !geo || next.seed !== S.seed || next.cols !== S.cols || next.rows !== S.rows;
  S = next;
  if (changedLayout) {
    holds.clear(); drag = null;
    buildGeometry();
    loadImage();
    $('win').classList.add('hidden');
    $('size').value = `${S.cols}x${S.rows}`;
  } else {
    sortOrder();
  }
  if (S.end && fromNet && lockedCount() === S.pieces.length) showWin();
  save();
}

function save() {
  if (room.isHost && S) {
    try { localStorage.setItem(storeKey(), JSON.stringify(S)); } catch (_) {}
  }
}

function startNew(cols, rows) {
  if (room.isHost) {
    applyState(newPuzzleState(cols, rows));
    room.send({ t: 'state', S, now: Date.now() });
  } else {
    room.send({ t: 'newreq', cols, rows });
    toast('Yeni yapboz istendi…');
  }
}

// ---------- Ağ mesajları ----------
function onMessage(m) {
  switch (m.t) {
    case 'hello':
      other.name = m.name || 'Arkadaşın';
      other.present = true;
      setStatus('connected');
      toast(`${other.name} odada 👋`);
      if (room.isHost) {
        if (m.ver > (S ? S.ver : -1) && S && m.seed === S.seed) room.send({ t: 'needstate' });
        else room.send({ t: 'state', S, now: Date.now() });
      } else {
        // ev sahibine ismimizi zaten onPeerJoin'de gönderdik
      }
      break;
    case 'state':
      if (!room.isHost) clockOffset = m.now - Date.now();
      applyState(m.S, true);
      break;
    case 'needstate':
      if (S) room.send({ t: 'state', S, now: now() });
      break;
    case 'newreq':
      if (room.isHost) { startNew(m.cols, m.rows); toast(`${other.name} yeni yapboz başlattı`); }
      break;
    case 'grab':
      if (!S) return;
      if (holds.get(m.g) === 'me' && room.isHost) { room.send({ t: 'deny', g: m.g }); return; }
      if (holds.get(m.g) === 'me' && !room.isHost) { cancelDrag(); }
      holds.set(m.g, 'other');
      bringToTop(m.g);
      break;
    case 'deny':
      if (drag && drag.g === m.g) cancelDrag();
      holds.set(m.g, 'other');
      break;
    case 'drag': {
      if (!S || !S.pieces[m.id] || S.pieces[m.id].g !== m.g) return;
      const p = S.pieces[m.id];
      moveGroup(m.g, m.x - p.x, m.y - p.y);
      break;
    }
    case 'drop': {
      if (!S || m.seed !== S.seed) return;
      holds.delete(m.g);
      // Benim sürüklemekte olduğum grubun yerel konumunu koru
      const keep = drag ? groupOf(drag.g).map((i) => [i, S.pieces[i].x, S.pieces[i].y]) : [];
      S.pieces = m.pieces;
      for (const [i, x, y] of keep) { S.pieces[i].x = x; S.pieces[i].y = y; }
      S.ver = Math.max(S.ver, m.ver);
      if (m.end && !S.end) S.end = m.end;
      sortOrder();
      if (m.snap) click(1.2);
      save();
      if (S.end && lockedCount() === S.pieces.length) showWin();
      break;
    }
    case 'cur':
      other.x = m.x; other.y = m.y; other.seen = performance.now(); other.present = true;
      break;
    case 'name':
      other.name = m.name;
      break;
  }
}

function cancelDrag() {
  if (!drag) return;
  holds.delete(drag.g);
  drag = null;
}

// ---------- Girdi ----------
function toWorld(e) {
  const r = cv.getBoundingClientRect();
  return { x: (e.clientX - r.left - view.ox) / view.s, y: (e.clientY - r.top - view.oy) / view.s };
}

function pieceAt(wx, wy) {
  for (let k = order.length - 1; k >= 0; k--) {
    const i = order[k], p = S.pieces[i];
    if (p.lk) continue;
    const lx = wx - p.x, ly = wy - p.y;
    if (lx < -geo.pad || ly < -geo.pad || lx > geo.pw + geo.pad || ly > geo.ph + geo.pad) continue;
    if (hitCtx.isPointInPath(geo.paths[i], lx, ly)) return i;
  }
  return -1;
}

cv.addEventListener('pointerdown', (e) => {
  if (!S || !geo || drag) return;
  const w = toWorld(e), i = pieceAt(w.x, w.y);
  if (i < 0) return;
  const p = S.pieces[i];
  if (holds.get(p.g) === 'other') { toast(`${other.name} o parçayı tutuyor`); return; }
  cv.setPointerCapture(e.pointerId);
  drag = { g: p.g, id: i, offX: w.x - p.x, offY: w.y - p.y };
  holds.set(p.g, 'me');
  bringToTop(p.g);
  room.send({ t: 'grab', g: p.g });
  cv.style.cursor = 'grabbing';
});

cv.addEventListener('pointermove', (e) => {
  const w = toWorld(e);
  const t = performance.now();
  if (t - lastCurSend > 40) { lastCurSend = t; room.send({ t: 'cur', x: w.x, y: w.y }); }
  if (drag) {
    const p = S.pieces[drag.id];
    const nx = Math.max(-geo.pw / 2, Math.min(W - geo.pw / 2, w.x - drag.offX));
    const ny = Math.max(-geo.ph / 2, Math.min(H - geo.ph / 2, w.y - drag.offY));
    moveGroup(drag.g, nx - p.x, ny - p.y);
    if (t - lastDragSend > 30) { lastDragSend = t; room.send({ t: 'drag', g: drag.g, id: drag.id, x: p.x, y: p.y }); }
  } else if (S && geo) {
    const i = pieceAt(w.x, w.y);
    cv.style.cursor = i >= 0 ? (holds.get(S.pieces[i].g) === 'other' ? 'not-allowed' : 'grab') : 'default';
  }
});

function endDrag() {
  if (!drag) return;
  const g0 = drag.g;
  drag = null;
  holds.delete(g0);
  const snapped = settle(g0);
  S.ver++;
  sortOrder();
  if (snapped) click(1);
  checkWin();
  room.send({ t: 'drop', g: g0, seed: S.seed, pieces: S.pieces, ver: S.ver, end: S.end, snap: snapped });
  save();
  cv.style.cursor = 'grab';
}
cv.addEventListener('pointerup', endDrag);
cv.addEventListener('pointercancel', endDrag);
cv.addEventListener('pointerleave', () => room.send({ t: 'cur', x: -9999, y: -9999 }));

// ---------- Çizim ----------
function resize() {
  const r = cv.getBoundingClientRect();
  view.dpr = window.devicePixelRatio || 1;
  cv.width = Math.round(r.width * view.dpr);
  cv.height = Math.round(r.height * view.dpr);
  view.s = Math.min(r.width / W, r.height / H) * 0.98;
  view.ox = (r.width - W * view.s) / 2;
  view.oy = (r.height - H * view.s) / 2;
  const k = Math.min(3, Math.max(0.6, view.s * view.dpr));
  if (imgReady && Math.abs(k - spriteK) / spriteK > 0.25) buildSprites();
}
let resizeT;
window.addEventListener('resize', () => { clearTimeout(resizeT); resizeT = setTimeout(resize, 120); });

function roundRect(g, x, y, w, h, r) {
  g.beginPath(); g.roundRect ? g.roundRect(x, y, w, h, r) : g.rect(x, y, w, h);
}

function draw() {
  const { dpr, s, ox, oy } = view;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#14121f';
  ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * ox, dpr * oy);

  // masa
  roundRect(ctx, 0, 0, W, H, 28);
  ctx.fillStyle = '#221e35'; ctx.fill();
  // yapboz alanı
  ctx.fillStyle = '#17142a';
  ctx.fillRect(BX, BY, BW, BH);
  if (ghost && imgReady) { ctx.globalAlpha = 0.2; ctx.drawImage(img, BX, BY, BW, BH); ctx.globalAlpha = 1; }
  ctx.strokeStyle = 'rgba(255,255,255,0.12)'; ctx.lineWidth = 2;
  ctx.strokeRect(BX - 1, BY - 1, BW + 2, BH + 2);

  if (!S || !geo) {
    msg(room.isHost ? 'Hazırlanıyor…' : 'Odaya bağlanılıyor…');
  } else if (!imgReady || !sprites.length) {
    msg('Resim yükleniyor…');
  } else {
    const k = spriteK, pad = geo.pad;
    const sw = sprites[0].width / k, sh = sprites[0].height / k;
    for (const i of order) {
      const p = S.pieces[i];
      ctx.drawImage(p.lk ? flatSprites[i] : sprites[i], p.x - pad, p.y - pad, sw, sh);
    }
    // arkadaşın tuttuğu grubu renkli çerçevele
    ctx.lineWidth = 3 / s;
    for (const [g, who] of holds) {
      ctx.strokeStyle = who === 'other' ? other.color : me.color;
      for (const i of groupOf(g)) {
        const p = S.pieces[i];
        ctx.save(); ctx.translate(p.x, p.y); ctx.stroke(geo.paths[i]); ctx.restore();
      }
    }
  }

  // arkadaşın imleci
  if (room.connected && other.x > -1000 && performance.now() - other.seen < 8000) drawCursor(other.x, other.y, other.color, other.name);

  // zamanlayıcı & ilerleme
  if (S) {
    const sec = Math.max(0, Math.floor(((S.end || now()) - S.start) / 1000));
    $('timer').textContent = fmt(sec);
    $('progress').textContent = `${lockedCount()}/${S.pieces.length}`;
  }
  requestAnimationFrame(draw);
}

function msg(text) {
  ctx.fillStyle = '#a49cc4'; ctx.font = '600 28px Nunito, system-ui, sans-serif'; ctx.textAlign = 'center';
  ctx.fillText(text, W / 2, H / 2);
}

function drawCursor(x, y, color, name) {
  const sc = 1 / view.s;
  ctx.save();
  ctx.translate(x, y); ctx.scale(sc, sc);
  ctx.beginPath();
  ctx.moveTo(0, 0); ctx.lineTo(0, 20); ctx.lineTo(5, 15); ctx.lineTo(9, 24); ctx.lineTo(12, 22); ctx.lineTo(8, 14); ctx.lineTo(15, 14);
  ctx.closePath();
  ctx.fillStyle = color; ctx.fill();
  ctx.strokeStyle = '#000'; ctx.lineWidth = 1.5; ctx.stroke();
  ctx.font = '700 13px Nunito, system-ui, sans-serif';
  const tw = ctx.measureText(name).width;
  ctx.fillStyle = color;
  roundRect(ctx, 14, 22, tw + 14, 22, 11); ctx.fill();
  ctx.fillStyle = '#1a1428'; ctx.textAlign = 'left';
  ctx.fillText(name, 21, 38);
  ctx.restore();
}

// ---------- Durum çubuğu ----------
function setStatus(s, extra) {
  const el = $('status'), tx = $('statusText');
  el.className = 'pill ' + ({ connected: 'ok', waiting: 'wait', connecting: 'wait' }[s] || 'bad');
  tx.textContent = {
    connecting: 'Bağlanıyor…',
    waiting: 'Arkadaşını bekliyor',
    connected: `Bağlı: ${other.name}`,
    'host-missing': 'Oda sahibi çevrimdışı, tekrar deneniyor…',
    error: `Bağlantı sorunu (${extra || '?'})`,
  }[s] || s;
}

// ---------- Arayüz ----------
async function copyInvite() {
  const link = room.inviteLink;
  try { await navigator.clipboard.writeText(link); toast('Davet linki kopyalandı ✅'); }
  catch (_) { $('inviteInput').value = link; $('inviteModal').classList.remove('hidden'); $('inviteInput').select(); }
}
$('inviteBtn').onclick = copyInvite;
$('copyBtn').onclick = () => { copyInvite(); $('inviteModal').classList.add('hidden'); };
$('closeInvite').onclick = (e) => { e.preventDefault(); $('inviteModal').classList.add('hidden'); };
$('ghost').onchange = (e) => { ghost = e.target.checked; };
function askNew() {
  const [c, r] = $('size').value.split('x').map(Number);
  if (S && !S.end && lockedCount() > 0 && !confirm('Mevcut yapboz bırakılıp yenisi başlasın mı?')) return;
  $('win').classList.add('hidden');
  startNew(c, r);
}
$('newBtn').onclick = askNew;
$('againBtn').onclick = askNew;

function begin() {
  me.name = playerName();
  room.start();
  me.color = room.isHost ? HOST_COLOR : GUEST_COLOR;
  other.color = room.isHost ? GUEST_COLOR : HOST_COLOR;
  if (room.isHost) {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(storeKey())); } catch (_) {}
    if (saved && saved.pieces) applyState(saved);
    else {
      applyState(newPuzzleState(6, 4));
      $('inviteInput').value = room.inviteLink;
      $('inviteModal').classList.remove('hidden');
    }
  }
  resize();
  requestAnimationFrame(draw);
}

if (!playerName()) {
  $('nameModal').classList.remove('hidden');
  $('nameInput').focus();
  $('nameForm').onsubmit = (e) => {
    e.preventDefault();
    setPlayerName($('nameInput').value.trim().slice(0, 16) || 'Oyuncu');
    $('nameModal').classList.add('hidden');
    begin();
  };
} else {
  begin();
}

// Hata ayıklama için konsoldan erişim: __puzzle.S
window.__puzzle = { get S() { return S; }, get geo() { return geo; }, view };
