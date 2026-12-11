// Dart-Minispiel: auf die Scheibe zielen und werfen.
// Mehrere Spieler wechseln sich am selben Gerät ab (Handy weitergeben).
//
// Steuerung: Finger/Maus auf die Scheibe drücken -> Zielkreuz erscheint und wackelt leicht,
// beim Loslassen fliegt der Dart. Je länger man hält, desto stärker zittert die Hand.

// Zahlen auf der Scheibe im Uhrzeigersinn, oben beginnend
const ORDER = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
// Radien einer echten Steeldartscheibe in Millimetern
const R = { bull: 6.35, outer: 15.9, tIn: 99, tOut: 107, dIn: 162, dOut: 170, board: 225 };

const LEVELS = {
  profi: { label: 'Profi', wobble: 5, spread: 3 },
  normal: { label: 'Normal', wobble: 8, spread: 4.5 },
  kneipe: { label: 'Kneipe 🍺', wobble: 13, spread: 7 },
};
const MODES = {
  '501': { label: '501', start: 501 },
  '301': { label: '301', start: 301 },
  jagd: { label: 'Punktejagd', turns: 5 },
};
const MAX_PLAYERS = 4;

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- Treffer berechnen ----------
export function hit(x, y) {
  const r = Math.hypot(x, y);
  if (r <= R.bull) return { v: 50, mult: 2, label: 'Bull' };
  if (r <= R.outer) return { v: 25, mult: 1, label: '25' };
  if (r > R.dOut) return { v: 0, mult: 0, label: 'Daneben' };
  const ang = (Math.atan2(x, -y) * 180 / Math.PI + 360 + 9) % 360; // 0° = oben, im Uhrzeigersinn
  const n = ORDER[Math.floor(ang / 18) % 20];
  if (r >= R.dIn) return { v: 2 * n, mult: 2, label: 'D' + n };
  if (r >= R.tIn && r <= R.tOut) return { v: 3 * n, mult: 3, label: 'T' + n };
  return { v: n, mult: 1, label: String(n) };
}

// ---------- Checkout-Vorschlag (Double-Out) ----------
const SETUP = [
  ...Array.from({ length: 20 }, (_, i) => ({ v: 3 * (20 - i), l: 'T' + (20 - i) })),
  { v: 25, l: '25' },
  ...Array.from({ length: 20 }, (_, i) => ({ v: 20 - i, l: String(20 - i) })),
];
const FINISH = [20, 16, 18, 12, 10, 8, 14, 6, 4, 2, 19, 17, 15, 13, 11, 9, 7, 5, 3, 1]
  .map(n => ({ v: 2 * n, l: 'D' + n })).concat([{ v: 50, l: 'Bull' }]);
const checkoutCache = new Map();
export function checkout(rest, dartsLeft) {
  if (rest > 170 || rest < 2 || dartsLeft < 1) return null;
  const key = rest + '/' + dartsLeft;
  if (checkoutCache.has(key)) return checkoutCache.get(key);
  let res = null;
  const f1 = FINISH.find(f => f.v === rest);
  if (f1) res = [f1.l];
  // bevorzugte Doppel zuerst (D20, D16, D18 …), davor möglichst hohe Felder
  if (!res && dartsLeft >= 2) {
    for (const f of FINISH) { const a = SETUP.find(a => a.v === rest - f.v); if (a) { res = [a.l, f.l]; break; } }
  }
  if (!res && dartsLeft >= 3) {
    outer: for (const f of FINISH) for (const a of SETUP) {
      const b = SETUP.find(b => b.v === rest - f.v - a.v);
      if (b) { res = [a.l, b.l, f.l]; break outer; }
    }
  }
  checkoutCache.set(key, res);
  return res;
}

// ---------- Zustand ----------
const st = {
  screen: 'setup', // setup | play | over
  mode: localStorage.getItem('dwm_g_mode') || '501',
  doubleOut: localStorage.getItem('dwm_g_do') !== '0',
  level: localStorage.getItem('dwm_g_level') || 'normal',
  sel: [],        // Namen der Mitspieler in Reihenfolge
  guests: [],
  g: null,        // laufendes Spiel
  history: [],    // für "Rückgängig"
  saved: false,
  online: JSON.parse(sessionStorage.getItem('dwm_g_online') || 'null'), // {code, spectator} bei Online-Spiel
  myName: localStorage.getItem('dwm_g_name') || '',
};
// Gerätekennung, damit jeder nur in seinem eigenen Zug werfen kann
const DEV = localStorage.getItem('dwm_dev') || (() => {
  const d = Math.random().toString(36).slice(2, 12);
  localStorage.setItem('dwm_dev', d);
  return d;
})();
const ROOM_TTL = 3 * 3600 * 1000; // Räume ohne Aktivität verschwinden nach 3 Stunden
let ctx = null;   // Verbindung zur Website (Spieler, Datenbank, Toast)
let root = null;

function newGame(players = st.sel.map(name => ({ name, dev: '' })), opts = st, seq = 0) {
  const m = MODES[opts.mode];
  st.g = {
    mode: opts.mode, doubleOut: opts.doubleOut && opts.mode !== 'jagd', level: opts.level,
    players: players.map(({ name, dev }) => ({ name, dev, score: m.start ?? 0, darts: 0, scored: 0, turns: [], best: 0 })),
    cur: 0, darts: [], turnStart: m.start ?? 0, pending: null, msg: '', winner: null, seq,
  };
  st.history = [];
  st.saved = false;
  st.screen = 'play';
}

// ---------- Spiellogik ----------
function throwDart(x, y) {
  const g = st.g;
  if (!g || g.pending || g.winner || !myTurn()) return;
  st.history.push(JSON.stringify(g));
  if (st.history.length > 40) st.history.shift();
  const h = hit(x, y);
  const p = g.players[g.cur];
  g.darts.push({ x, y, h });
  p.darts++;
  g.msg = '';
  if (g.mode === 'jagd') {
    p.score += h.v;
    if (g.darts.length === 3) endTurn(false);
  } else {
    const ns = p.score - h.v;
    const bust = ns < 0 || (g.doubleOut && ns === 1) || (ns === 0 && g.doubleOut && h.mult !== 2);
    if (bust) { p.score = g.turnStart; endTurn(true); }
    else {
      p.score = ns;
      if (ns === 0) { endTurn(false); g.winner = p.name; g.msg = `🏆 Game shot! ${esc(p.name)} checkt ${g.turnStart} aus.`; }
      else if (g.darts.length === 3) endTurn(false);
    }
  }
  afterChange();
}

function endTurn(bust) {
  const g = st.g, p = g.players[g.cur];
  const total = bust ? 0 : g.darts.reduce((s, d) => s + d.h.v, 0);
  p.turns.push(total);
  p.scored += total;
  p.best = Math.max(p.best, total);
  if (bust) g.msg = `😬 Überworfen! ${esc(p.name)} bleibt bei ${p.score}.`;
  else if (total === 180) g.msg = '🎯🎯🎯 ONE HUNDRED AND EIGHTY!';
  else if (total >= 140) g.msg = `🔥 Starke Aufnahme: ${total}!`;
  else if (total === 0) g.msg = '🙈 Keine Punkte in dieser Aufnahme.';
  else g.msg = `${esc(p.name)} wirft ${total}.`;
  if (g.mode === 'jagd' && g.players.every(q => q.turns.length >= MODES.jagd.turns)) {
    const top = Math.max(...g.players.map(q => q.score));
    const winners = g.players.filter(q => q.score === top).map(q => q.name);
    g.winner = winners.join(' & ');
    return;
  }
  g.pending = true;
}

function nextPlayer() {
  const g = st.g;
  if (!g.pending || !myTurn()) return;
  if (st.online) st.history = [];
  g.pending = null;
  g.darts = [];
  g.msg = '';
  g.cur = (g.cur + 1) % g.players.length;
  g.turnStart = g.players[g.cur].score;
  afterChange();
}

function undo() {
  if (!st.history.length || (st.online && !myTurn())) return;
  const seq = st.g.seq;
  st.g = JSON.parse(st.history.pop());
  st.g.seq = seq;
  st.screen = 'play';
  afterChange();
}

// Wer darf gerade werfen? Offline: immer. Online: nur das Gerät des Spielers, der dran ist.
function myTurn() {
  if (!st.online) return true;
  const p = st.g?.players[st.g.cur];
  return !!p && p.dev === DEV;
}

function afterChange(remote = false) {
  if (st.online && !remote) pushState();
  if (st.online && !remote && st.g.pending && !st.g.winner) {
    // online geht es nach kurzer Pause automatisch weiter
    const seq = st.g.seq;
    setTimeout(() => { if (st.g?.seq === seq && st.g.pending) nextPlayer(); }, 2500);
  }
  if (st.g.winner && st.screen === 'play') {
    // kurz die Scheibe zeigen, dann Endstand
    renderPlay();
    setTimeout(() => { if (st.g?.winner) { st.screen = 'over'; saveHighscores(); render(); } }, 1400);
    return;
  }
  renderPlay();
}

function saveHighscores() {
  const g = st.g, store = ctx.store();
  if (st.saved || g.mode !== 'jagd' || !store) return;
  if (st.online && room()?.host !== DEV) return; // online speichert nur, wer das Spiel erstellt hat
  st.saved = true;
  const scores = {};
  const date = new Date().toISOString().slice(0, 10);
  for (const p of g.players) {
    scores[Math.random().toString(36).slice(2, 10)] = { name: p.name.slice(0, 30), score: p.score, level: g.level, date };
  }
  store.set('meta', 'minigame', { scores }).catch(err => console.error(err));
}

// ---------- Online spielen ----------
// Ein Online-Spiel ist ein Dokument meta/game_CODE in der Datenbank.
// Der Spielstand liegt als Text darin; wer wirft, schreibt ihn, alle anderen sehen ihn live.
const roomId = code => 'game_' + code;
const room = () => st.online ? ctx.meta()?.[roomId(st.online.code)] || null : null;
const members = r => Object.entries(r?.members || {}).filter(([, m]) => m && m.name)
  .sort((a, b) => a[1].t - b[1].t).map(([dev, m]) => ({ dev, name: m.name }));
function openRooms() {
  const now = Date.now();
  return Object.entries(ctx.meta() || {})
    .filter(([id, r]) => id.startsWith('game_') && r && r.code && now - (r.updated || 0) < ROOM_TTL)
    .map(([, r]) => r).sort((a, b) => b.updated - a.updated);
}
function setOnline(o) {
  st.online = o;
  if (o) sessionStorage.setItem('dwm_g_online', JSON.stringify(o)); else sessionStorage.removeItem('dwm_g_online');
}
function roomSet(val) {
  return ctx.store().set('meta', roomId(st.online.code), { ...val, updated: Date.now() })
    .catch(err => { console.error(err); ctx.toast('Verbindung hakt, bitte nochmal versuchen.'); });
}
function pushState() {
  st.g.seq = (st.g.seq || 0) + 1;
  roomSet({ state: JSON.stringify(st.g), status: st.g.winner ? 'over' : 'play' });
}
function onlineName() {
  return (ctx.me() || st.myName || '').trim();
}
async function createRoom() {
  const name = onlineName();
  if (!name) { ctx.toast('Gib zuerst deinen Namen ein.'); return; }
  const code = Array.from({ length: 4 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ'[Math.floor(Math.random() * 24)]).join('');
  setOnline({ code });
  // alte, verwaiste Räume bei der Gelegenheit aufräumen
  for (const [id, r] of Object.entries(ctx.meta() || {})) {
    if (id.startsWith('game_') && Date.now() - (r?.updated || 0) > 12 * 3600 * 1000) ctx.store().remove('meta', id).catch(() => {});
  }
  await roomSet({ code, host: DEV, hostName: name, mode: st.mode, doubleOut: st.doubleOut, level: st.level,
    status: 'lobby', state: '', created: Date.now(), members: { [DEV]: { name, t: Date.now() } } });
  st.screen = 'lobby'; render();
}
async function joinRoom(code, spectator = false) {
  const name = onlineName();
  if (!spectator && !name) { ctx.toast('Gib zuerst deinen Namen ein.'); return; }
  setOnline({ code, spectator });
  const r = ctx.meta()?.[roomId(code)];
  if (!spectator && r?.status === 'lobby') {
    if (members(r).length >= MAX_PLAYERS && !r.members?.[DEV]) { ctx.toast('Das Spiel ist schon voll.'); setOnline(null); return; }
    await roomSet({ members: { [DEV]: { name, t: r.members?.[DEV]?.t || Date.now() } } });
  }
  st.screen = r?.status === 'lobby' ? 'lobby' : 'play';
  syncRoom(true);
}
function leaveRoom() {
  const r = room();
  if (r && r.host === DEV) ctx.store().remove('meta', roomId(st.online.code)).catch(() => {});
  else if (r && r.status === 'lobby' && r.members?.[DEV]) roomSet({ members: { [DEV]: null } });
  setOnline(null); st.g = null; st.screen = 'setup'; render();
}
function startOnline(again = false) {
  const r = room();
  if (!r || r.host !== DEV) return;
  let ps = members(r);
  if (again && st.g) { ps = st.g.players.map(p => ({ name: p.name, dev: p.dev })); ps.push(ps.shift()); }
  if (ps.length < 2) { ctx.toast('Es fehlt noch mindestens ein Mitspieler.'); return; }
  newGame(ps, r, (st.g?.seq || 0) + 1);
  st.history = [];
  roomSet({ state: JSON.stringify(st.g), status: 'play' });
  render();
}
// Neue Daten aus der Datenbank übernehmen
function syncRoom(force = false) {
  if (!st.online) return;
  const r = room();
  if (!r) {
    if (ctx.store() && ctx.ready()) { ctx.toast('Das Online-Spiel wurde beendet.'); setOnline(null); st.g = null; st.screen = 'setup'; render(); }
    return;
  }
  if (r.status === 'lobby') { st.screen = 'lobby'; render(); return; }
  let remote = null;
  try { remote = JSON.parse(r.state || 'null'); } catch { /* kaputt */ }
  if (!remote) return;
  if (!force && st.g && (remote.seq || 0) <= (st.g.seq || 0)) {
    if (st.screen === 'lobby') { st.screen = 'play'; render(); }
    return;
  }
  const wasMine = myTurn();
  const newDart = st.g && remote.darts.length > (st.g.darts?.length || 0);
  st.g = remote;
  st.history = [];
  if (newDart) cv.anim = performance.now();
  if (!wasMine && myTurn() && !remote.winner) { navigator.vibrate?.(120); }
  if (remote.winner) { if (st.screen !== 'over') { st.screen = 'play'; afterChange(true); } else render(); }
  else { st.screen = 'play'; render(); kick(); }
}

// ---------- Zeichnen ----------
const cv = { el: null, ctx: null, size: 0, dpr: 1, cache: null, aim: null, raf: 0, anim: 0 };

function setupCanvas() {
  const wrap = root.querySelector('.g-boardwrap');
  // so groß wie möglich, aber ganz sichtbar (Seite oben gescrollt)
  const top = wrap.getBoundingClientRect().top + window.scrollY;
  const avail = Math.min(wrap.clientWidth, 480, Math.max(260, window.innerHeight - top - 10));
  const size = Math.floor(avail);
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  if (!cv.el) {
    cv.el = document.createElement('canvas');
    cv.el.className = 'g-board';
    cv.el.addEventListener('pointerdown', onDown);
    cv.el.addEventListener('pointermove', onMove);
    cv.el.addEventListener('pointerup', onUp);
    cv.el.addEventListener('pointercancel', () => { cv.aim = null; draw(); });
    cv.el.addEventListener('contextmenu', e => e.preventDefault());
  }
  if (cv.el.parentNode !== wrap) wrap.appendChild(cv.el);
  if (size !== cv.size || dpr !== cv.dpr) {
    cv.size = size; cv.dpr = dpr;
    cv.el.width = size * dpr; cv.el.height = size * dpr;
    cv.el.style.width = cv.el.style.height = size + 'px';
    cv.ctx = cv.el.getContext('2d');
    cv.cache = drawBoardCache(size * dpr);
  }
  draw();
}

const scale = () => cv.size / (2 * R.board); // CSS-Pixel pro mm

function drawBoardCache(px) {
  const c = document.createElement('canvas');
  c.width = c.height = px;
  const x = c.getContext('2d');
  const s = px / (2 * R.board);
  x.translate(px / 2, px / 2);
  x.scale(s, s);
  x.fillStyle = '#0b0b0b';
  x.beginPath(); x.arc(0, 0, R.board, 0, Math.PI * 2); x.fill();
  const BLACK = '#161616', CREAM = '#efe3c4', RED = '#d4282d', GREEN = '#178a4a';
  const ring = (r1, r2, a1, a2, col) => {
    x.beginPath(); x.arc(0, 0, r2, a1, a2); x.arc(0, 0, r1, a2, a1, true); x.closePath();
    x.fillStyle = col; x.fill();
  };
  for (let i = 0; i < 20; i++) {
    const a1 = (-99 + 18 * i) * Math.PI / 180, a2 = a1 + Math.PI / 10;
    const even = i % 2 === 0;
    ring(R.outer, R.tIn, a1, a2, even ? BLACK : CREAM);
    ring(R.tIn, R.tOut, a1, a2, even ? RED : GREEN);
    ring(R.tOut, R.dIn, a1, a2, even ? BLACK : CREAM);
    ring(R.dIn, R.dOut, a1, a2, even ? RED : GREEN);
  }
  x.fillStyle = GREEN; x.beginPath(); x.arc(0, 0, R.outer, 0, Math.PI * 2); x.fill();
  x.fillStyle = RED; x.beginPath(); x.arc(0, 0, R.bull, 0, Math.PI * 2); x.fill();
  // Drähte
  x.strokeStyle = 'rgba(200,200,200,.55)';
  x.lineWidth = 0.8;
  for (const r of [R.bull, R.outer, R.tIn, R.tOut, R.dIn, R.dOut]) { x.beginPath(); x.arc(0, 0, r, 0, Math.PI * 2); x.stroke(); }
  for (let i = 0; i < 20; i++) {
    const a = (-99 + 18 * i) * Math.PI / 180;
    x.beginPath(); x.moveTo(Math.cos(a) * R.outer, Math.sin(a) * R.outer); x.lineTo(Math.cos(a) * R.dOut, Math.sin(a) * R.dOut); x.stroke();
  }
  // Zahlen
  x.fillStyle = '#f3ead7';
  x.font = 'bold 25px system-ui, sans-serif';
  x.textAlign = 'center'; x.textBaseline = 'middle';
  for (let i = 0; i < 20; i++) {
    const a = (-90 + 18 * i) * Math.PI / 180;
    x.fillText(String(ORDER[i]), Math.cos(a) * 197, Math.sin(a) * 197);
  }
  return c;
}

function wobble(t, A, ph) {
  return {
    x: A * (0.7 * Math.sin(1.9 * t + ph[0]) + 0.3 * Math.sin(4.7 * t + ph[1])),
    y: A * (0.7 * Math.sin(2.3 * t + ph[2]) + 0.3 * Math.sin(5.3 * t + ph[3])),
  };
}
function aimPoint(now) {
  const a = cv.aim, lvl = LEVELS[st.g?.level || st.level];
  const t = (now - a.t0) / 1000;
  const A = lvl.wobble * Math.min(4, 1 + Math.max(0, t - 1.5) * 0.9); // nach 1,5 s wird die Hand unruhig
  const w = wobble(t, A, a.ph);
  return { x: a.bx + w.x, y: a.by + a.oy + w.y, A };
}

function draw() {
  if (!cv.ctx) return;
  const x = cv.ctx, px = cv.size * cv.dpr, s = px / (2 * R.board);
  x.setTransform(1, 0, 0, 1, 0, 0);
  x.clearRect(0, 0, px, px);
  x.drawImage(cv.cache, 0, 0);
  x.translate(px / 2, px / 2);
  x.scale(s, s);
  const g = st.g;
  // geworfene Darts
  (g?.darts || []).forEach((d, i) => {
    const last = i === g.darts.length - 1;
    const grow = last && cv.anim ? Math.min(1, (performance.now() - cv.anim) / 160) : 1;
    const r = 4.2 * (2.2 - 1.2 * grow);
    x.fillStyle = 'rgba(0,0,0,.45)';
    x.beginPath(); x.arc(d.x + 1.5, d.y + 2, r, 0, Math.PI * 2); x.fill();
    x.fillStyle = '#f2c14e'; x.strokeStyle = '#1a1a1a'; x.lineWidth = 1.6;
    x.beginPath(); x.arc(d.x, d.y, r, 0, Math.PI * 2); x.fill(); x.stroke();
    x.fillStyle = '#1a1a1a'; x.font = 'bold 6px system-ui, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
    if (grow === 1) x.fillText(String(i + 1), d.x, d.y + 0.3);
  });
  // Zielkreuz
  if (cv.aim) {
    const p = aimPoint(performance.now());
    x.strokeStyle = 'rgba(255,255,255,.9)'; x.lineWidth = 1.4;
    x.beginPath(); x.arc(p.x, p.y, 9, 0, Math.PI * 2); x.stroke();
    x.beginPath(); x.moveTo(p.x - 15, p.y); x.lineTo(p.x - 4, p.y); x.moveTo(p.x + 4, p.y); x.lineTo(p.x + 15, p.y);
    x.moveTo(p.x, p.y - 15); x.lineTo(p.x, p.y - 4); x.moveTo(p.x, p.y + 4); x.lineTo(p.x, p.y + 15); x.stroke();
    x.fillStyle = '#e23b3b'; x.beginPath(); x.arc(p.x, p.y, 1.6, 0, Math.PI * 2); x.fill();
    // Ziel-Anzeige
    const lab = hit(p.x, p.y).label;
    x.font = 'bold 15px system-ui, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
    const ty = p.y < -150 ? p.y + 30 : p.y - 28;
    const w = x.measureText(lab).width + 12;
    x.fillStyle = 'rgba(13,18,16,.85)'; x.fillRect(p.x - w / 2, ty - 10, w, 20);
    x.fillStyle = '#f2c14e'; x.fillText(lab, p.x, ty + 1);
  }
  // Hinweis bei Spielerwechsel
  if (g?.pending && !g.winner && myTurn()) {
    x.fillStyle = 'rgba(13,18,16,.72)';
    x.fillRect(-R.board, 150, 2 * R.board, 60);
    x.fillStyle = '#f3ead7'; x.font = 'bold 17px system-ui, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.fillText(`Tippen: ${g.players[(g.cur + 1) % g.players.length].name} ist dran`, 0, 180);
  }
}

function loop() {
  draw();
  if (cv.aim || (cv.anim && performance.now() - cv.anim < 200)) cv.raf = requestAnimationFrame(loop);
  else { cv.raf = 0; cv.anim = 0; draw(); }
}
const kick = () => { if (!cv.raf) cv.raf = requestAnimationFrame(loop); };

function toMm(e) {
  const r = cv.el.getBoundingClientRect(), s = scale();
  return { x: (e.clientX - r.left - cv.size / 2) / s, y: (e.clientY - r.top - cv.size / 2) / s };
}
function onDown(e) {
  const g = st.g;
  if (!g || g.winner) return;
  e.preventDefault();
  if (!myTurn()) { ctx.toast(`${g.players[g.cur].name} ist dran.`); return; }
  if (g.pending) { nextPlayer(); return; }
  const p = toMm(e);
  // Auf dem Handy liegt das Zielkreuz über dem Finger, damit man es sieht
  const oy = e.pointerType === 'touch' ? -55 / scale() : 0;
  cv.aim = { bx: p.x, by: p.y, oy, t0: performance.now(), ph: [0, 1, 2, 3].map(() => Math.random() * 6.28), id: e.pointerId };
  try { cv.el.setPointerCapture(e.pointerId); } catch { /* egal */ }
  kick();
}
function onMove(e) {
  if (!cv.aim || e.pointerId !== cv.aim.id) return;
  const p = toMm(e);
  cv.aim.bx = p.x; cv.aim.by = p.y;
}
function gauss() {
  let u = 0, v = 0;
  while (!u) u = Math.random();
  while (!v) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
function onUp(e) {
  if (!cv.aim || e.pointerId !== cv.aim.id) return;
  const p = aimPoint(performance.now());
  cv.aim = null;
  const spread = LEVELS[st.g.level].spread;
  cv.anim = performance.now();
  throwDart(p.x + gauss() * spread, p.y + gauss() * spread);
  kick();
}

// ---------- Ansichten ----------
// 3-Dart-Schnitt über fertige Aufnahmen (die laufende zählt erst, wenn sie vorbei ist)
function avg(p) {
  const g = st.g;
  const open = g && g.players[g.cur] === p && !g.pending && !g.winner ? g.darts.length : 0;
  const d = p.darts - open;
  return d > 0 ? (p.scored / d * 3).toFixed(1) : '–';
}

function renderPlay() {
  const g = st.g;
  if (!root.querySelector('.g-play')) {
    root.innerHTML = `<div class="g-play">
      <div class="g-top"></div>
      <div class="g-boardwrap"></div>
      <div class="g-bottom"></div>
    </div>`;
  }
  const p = g.players[g.cur];
  const jagd = g.mode === 'jagd';
  const turnNo = Math.min(MODES.jagd.turns, p.turns.length + (g.pending ? 0 : 1));
  const total = g.darts.reduce((s, d) => s + d.h.v, 0);
  const co = !jagd && g.doubleOut && !g.pending && !g.winner ? checkout(p.score, 3 - g.darts.length) : null;

  root.querySelector('.g-top').innerHTML = `
    <div class="g-score">${g.players.map((q, i) => `
      <div class="g-pl ${i === g.cur ? 'on' : ''}">
        <div class="g-pn">${esc(q.name)}</div>
        <div class="g-ps">${q.score}</div>
        <div class="g-pa">Ø ${avg(q)}${jagd ? ` · ${q.turns.length}/${MODES.jagd.turns}` : ''}</div>
      </div>`).join('')}</div>
    ${st.online ? `<div class="g-online">🌐 Online · Code <b>${esc(st.online.code)}</b> · ${myTurn() ? '<span class="g-you">Du bist dran!</span>' : st.online.spectator ? 'Du schaust zu' : `Warte auf ${esc(p.name)} …`}</div>` : ''}
    <div class="g-turn">
      <div class="g-who"><b>${esc(p.name)}</b> <span class="muted">${jagd ? `Aufnahme ${turnNo} von ${MODES.jagd.turns}` : 'wirft'}</span></div>
      <div class="g-darts">${[0, 1, 2].map(i => `<span class="g-dart ${g.darts[i] ? 'set' : ''}">${g.darts[i] ? esc(g.darts[i].h.label) : '–'}</span>`).join('')}
        <span class="g-total">= ${total}</span></div>
    </div>
    <div class="g-msg">${g.msg || (co ? `Checkout: <b>${co.join(' · ')}</b>` : '&nbsp;')}</div>`;

  root.querySelector('.g-bottom').innerHTML = `
    <div class="row g-btns">
      <button class="btn small" data-g="undo" ${st.history.length && myTurn() ? '' : 'disabled'}>↶ Rückgängig</button>
      ${g.pending && !g.winner && myTurn() ? `<button class="btn primary" data-g="next">Weiter: ${esc(g.players[(g.cur + 1) % g.players.length].name)} →</button>` : ''}
      <button class="btn small danger" data-g="quit">${st.online ? (room()?.host === DEV ? 'Spiel für alle beenden' : 'Verlassen') : 'Spiel beenden'}</button>
    </div>
    <p class="muted small g-help">Finger oder Maus auf die Scheibe drücken, zielen, <b>loslassen = werfen</b>.
    Das Zielkreuz wackelt etwas, und je länger du hältst, desto mehr zittert die Hand.
    ${g.mode === 'jagd' ? '' : g.doubleOut ? 'Zum Schluss musst du genau auf 0 kommen und dabei ein Doppel (äußerer Ring oder Bull) treffen.' : 'Wer zuerst genau auf 0 kommt, gewinnt.'}</p>`;
  setupCanvas();
}

function leaderboard() {
  const all = Object.values(ctx.meta()?.minigame?.scores || {}).filter(s => s && s.level === st.level);
  all.sort((a, b) => b.score - a.score);
  const top = all.slice(0, 10);
  return `<section class="card">
    <h3>🏅 Bestenliste Punktejagd <span class="muted small">(${LEVELS[st.level].label})</span></h3>
    ${top.length ? `<ol class="g-lb">${top.map(s => `<li><span>${esc(s.name)}</span><b>${s.score}</b><span class="muted small">${esc((s.date || '').split('-').reverse().join('.'))}</span></li>`).join('')}</ol>`
      : '<p class="muted small">Noch keine Einträge. Spiel eine Punktejagd, um hier zu landen!</p>'}
  </section>`;
}

function renderSetup() {
  const names = [...new Set([...ctx.players(), ...st.guests])];
  st.sel = st.sel.filter(n => names.includes(n));
  if (!st.sel.length && ctx.me() && names.includes(ctx.me())) st.sel = [ctx.me()];
  const opt = (key, val, label, cur) => `<button class="pill ${cur === val ? 'on' : ''}" data-g="${key}" data-v="${esc(val)}">${label}</button>`;
  root.innerHTML = `
  <section class="card">
    <h2>🎯 Dart-Minispiel</h2>
    <p class="muted small">Werft abwechselnd auf die Scheibe. Gespielt wird an einem Gerät: Handy einfach weitergeben.</p>
    <h3 class="mt">Spielmodus</h3>
    <div class="pills g-wrap">
      ${opt('mode', '501', '501', st.mode)}${opt('mode', '301', '301', st.mode)}${opt('mode', 'jagd', 'Punktejagd', st.mode)}
    </div>
    <p class="muted small">${st.mode === 'jagd'
      ? `Jeder hat ${MODES.jagd.turns} Aufnahmen à 3 Darts. Die meisten Punkte gewinnen, und die Ergebnisse kommen in die Bestenliste.`
      : `Jeder startet bei ${st.mode} Punkten. Wer zuerst genau auf 0 kommt, gewinnt.`}</p>
    ${st.mode !== 'jagd' ? `<label class="g-check"><input type="checkbox" data-g="do" ${st.doubleOut ? 'checked' : ''}> Double-Out: Der letzte Dart muss ein Doppel sein (wie bei der WM)</label>` : ''}
    <h3 class="mt">Treffsicherheit</h3>
    <div class="pills g-wrap">${Object.entries(LEVELS).map(([k, l]) => opt('level', k, l.label, st.level)).join('')}</div>
    <h3 class="mt">Wer spielt mit? <span class="muted small">(1–${MAX_PLAYERS}, in Wurf-Reihenfolge)</span></h3>
    <div class="pills g-wrap">${names.map(n => {
      const i = st.sel.indexOf(n);
      return `<button class="pill ${i >= 0 ? 'on' : ''}" data-g="toggle" data-v="${esc(n)}">${i >= 0 ? `<b>${i + 1}.</b> ` : ''}${esc(n)}</button>`;
    }).join('') || '<span class="muted small">Noch niemand da. Füg unten einen Namen hinzu.</span>'}</div>
    <form class="row mt-s" data-g-form="guest">
      <input name="guest" maxlength="30" placeholder="Gast hinzufügen" autocomplete="off">
      <button class="btn small" type="submit">+ Hinzufügen</button>
    </form>
    <div class="mt"><button class="btn primary g-start" data-g="start" ${st.sel.length ? '' : 'disabled'}>An diesem Gerät starten${st.sel.length ? ` (${st.sel.length} Spieler)` : ''}</button></div>
  </section>
  ${onlineBox()}
  ${leaderboard()}`;
}

function onlineBox() {
  const rooms = openRooms();
  const me = ctx.me();
  const roomLine = r => {
    const ms = members(r);
    const info = `${esc(MODES[r.mode]?.label || r.mode)}${r.doubleOut && r.mode !== 'jagd' ? ' · Double-Out' : ''} · ${LEVELS[r.level]?.label || ''}`;
    return `<li class="g-room">
      <div><b>Spiel von ${esc(r.hostName)}</b> <span class="muted small">· ${info}</span>
        <div class="muted small">${ms.map(m => esc(m.name)).join(', ')}${r.status === 'lobby' ? ' · wartet auf Mitspieler' : ' · läuft'}</div></div>
      ${r.status === 'lobby'
        ? `<button class="btn small primary" data-g="join" data-v="${esc(r.code)}">${r.members?.[DEV] ? 'Zurück' : 'Mitspielen'}</button>`
        : `<button class="btn small" data-g="${members(r).some(m => m.dev === DEV) ? 'join' : 'watch'}" data-v="${esc(r.code)}">${members(r).some(m => m.dev === DEV) ? 'Zurück' : 'Zuschauen'}</button>`}
    </li>`;
  };
  return `<section class="card">
    <h3>🌐 Online spielen <span class="muted small">(jeder am eigenen Handy)</span></h3>
    <p class="muted small">Einer erstellt ein Spiel mit den Einstellungen von oben, die anderen tippen auf „Mitspielen“. Alle sehen die Würfe live.</p>
    ${me ? `<p class="small">Du spielst als <b>${esc(me)}</b>.</p>`
      : `<form class="row" data-g-form="name"><input name="myname" maxlength="30" placeholder="Dein Name" value="${esc(st.myName)}" autocomplete="off"><button class="btn small" type="submit">Speichern</button></form>`}
    <div class="mt-s"><button class="btn primary" data-g="create">+ Online-Spiel erstellen</button></div>
    ${rooms.length ? `<h3 class="mt">Offene Spiele</h3><ul class="g-rooms">${rooms.map(roomLine).join('')}</ul>` : '<p class="muted small mt-s">Gerade ist kein Online-Spiel offen.</p>'}
  </section>`;
}

function renderLobby() {
  const r = room();
  if (!r) { st.screen = 'setup'; renderSetup(); return; }
  const ms = members(r);
  const host = r.host === DEV;
  root.innerHTML = `
  <section class="card g-lobby">
    <h2>🌐 Spiel von ${esc(r.hostName)}</h2>
    <p class="muted small">${esc(MODES[r.mode]?.label || r.mode)}${r.doubleOut && r.mode !== 'jagd' ? ' · Double-Out' : ''} · ${LEVELS[r.level]?.label || ''} · Code <b>${esc(r.code)}</b></p>
    <h3 class="mt">Dabei (${ms.length}/${MAX_PLAYERS})</h3>
    <ol class="g-members">${ms.map(m => `<li>${esc(m.name)}${m.dev === r.host ? ' <span class="muted small">(erstellt)</span>' : ''}${m.dev === DEV ? ' <span class="muted small">← du</span>' : ''}</li>`).join('')}</ol>
    <p class="muted small">Die anderen öffnen die Website, gehen auf „Minispiel“ und tippen bei diesem Spiel auf „Mitspielen“.</p>
    <div class="row mt">
      ${host ? `<button class="btn primary" data-g="ostart" ${ms.length >= 2 ? '' : 'disabled'}>${ms.length >= 2 ? 'Spiel starten' : 'Warte auf Mitspieler …'}</button>`
        : `<span class="muted">Warte, bis ${esc(r.hostName)} das Spiel startet …</span>`}
      <button class="btn small danger" data-g="leave">${host ? 'Spiel löschen' : 'Verlassen'}</button>
    </div>
  </section>`;
}

function renderOver() {
  const g = st.g;
  const jagd = g.mode === 'jagd';
  const ranked = [...g.players].sort((a, b) => jagd ? b.score - a.score : a.score - b.score);
  root.innerHTML = `
  <section class="card g-over">
    <div class="g-trophy">🏆</div>
    <h2>${esc(g.winner)} ${g.winner.includes(' & ') ? 'gewinnen' : 'gewinnt'}!</h2>
    <p class="muted small">${MODES[g.mode].label}${g.doubleOut ? ' · Double-Out' : ''} · ${LEVELS[g.level].label}</p>
    <table class="g-table">
      <tr><th></th><th>${jagd ? 'Punkte' : 'Rest'}</th><th>Ø 3 Darts</th><th>Beste Aufnahme</th><th>Darts</th></tr>
      ${ranked.map((p, i) => `<tr><td>${i + 1}. ${esc(p.name)}</td><td><b>${p.score}</b></td><td>${avg(p)}</td><td>${p.best}</td><td>${p.darts}</td></tr>`).join('')}
    </table>
    <div class="row mt" style="justify-content:center">
      ${st.online
        ? (room()?.host === DEV ? '<button class="btn primary" data-g="oagain">Revanche starten</button>' : '<span class="muted small">Revanche kann starten, wer das Spiel erstellt hat.</span>')
          + '<button class="btn" data-g="leave">Verlassen</button>'
        : `<button class="btn primary" data-g="again">Nochmal</button>
      <button class="btn" data-g="setup">Neues Spiel</button>
      ${jagd ? '' : '<button class="btn small" data-g="undo">↶ Letzten Wurf zurück</button>'}`}
    </div>
  </section>
  ${jagd ? leaderboard() : ''}`;
}

function render() {
  if (st.screen === 'lobby' && st.online) renderLobby();
  else if (st.screen === 'play' && st.g) renderPlay();
  else if (st.screen === 'over' && st.g) renderOver();
  else { st.screen = 'setup'; renderSetup(); }
}

// ---------- Bedienung ----------
function onClick(e) {
  const b = e.target.closest('[data-g]');
  if (!b || !root.contains(b)) return;
  const a = b.dataset.g, v = b.dataset.v;
  if (a === 'mode') { st.mode = v; localStorage.setItem('dwm_g_mode', v); render(); }
  else if (a === 'level') { st.level = v; localStorage.setItem('dwm_g_level', v); render(); }
  else if (a === 'do') { st.doubleOut = b.checked; localStorage.setItem('dwm_g_do', b.checked ? '1' : '0'); }
  else if (a === 'toggle') {
    const i = st.sel.indexOf(v);
    if (i >= 0) st.sel.splice(i, 1);
    else if (st.sel.length < MAX_PLAYERS) st.sel.push(v);
    else ctx.toast(`Maximal ${MAX_PLAYERS} Spieler.`);
    render();
  }
  else if (a === 'start' && st.sel.length) { newGame(); render(); window.scrollTo(0, 0); }
  else if (a === 'next') nextPlayer();
  else if (a === 'undo') undo();
  else if (a === 'quit') {
    if (st.online) { if (confirm(room()?.host === DEV ? 'Spiel für alle beenden?' : 'Spiel verlassen?')) leaveRoom(); }
    else if (confirm('Spiel wirklich beenden?')) { st.g = null; st.screen = 'setup'; render(); }
  }
  else if (a === 'create') createRoom();
  else if (a === 'join') joinRoom(v);
  else if (a === 'watch') joinRoom(v, true);
  else if (a === 'leave') leaveRoom();
  else if (a === 'ostart') startOnline();
  else if (a === 'oagain') startOnline(true);
  else if (a === 'again') {
    // Startreihenfolge rotieren, damit nicht immer dieselbe Person anfängt
    st.sel = st.g.players.map(p => p.name);
    st.sel.push(st.sel.shift());
    newGame(); render(); window.scrollTo(0, 0);
  }
  else if (a === 'setup') { st.g = null; st.screen = 'setup'; render(); }
}
function onSubmit(e) {
  const nf = e.target.closest('[data-g-form="name"]');
  if (nf) {
    e.preventDefault();
    st.myName = nf.myname.value.trim().replace(/\s+/g, ' ');
    localStorage.setItem('dwm_g_name', st.myName);
    ctx.toast(st.myName ? `Gespeichert: ${st.myName}` : 'Name gelöscht');
    nf.myname.blur();
    render();
    return;
  }
  const f = e.target.closest('[data-g-form="guest"]');
  if (!f) return;
  e.preventDefault();
  const n = f.guest.value.trim().replace(/\s+/g, ' ');
  if (!n) return;
  if (!st.guests.includes(n) && !ctx.players().includes(n)) st.guests.push(n);
  if (!st.sel.includes(n) && st.sel.length < MAX_PLAYERS) st.sel.push(n);
  render();
  root.querySelector('[name=guest]')?.focus();
}

// ---------- Einbindung in die Website ----------
// Wird bei jedem Öffnen des Reiters (und bei neuen Daten) aufgerufen.
export function showGame(el, c) {
  ctx = c;
  if (root !== el) {
    root = el;
    el.addEventListener('click', onClick);
    el.addEventListener('submit', onSubmit);
    window.addEventListener('resize', () => { if (st.screen === 'play' && !root.hidden) setupCanvas(); });
    if (st.online) syncRoom(true); else render();
    return;
  }
  if (st.online) { syncRoom(); if (st.screen !== 'setup') return; }
  // Neue Daten (z. B. Bestenliste): nur Menüs neu zeichnen, nie ein laufendes Spiel stören
  const typing = document.activeElement && root.contains(document.activeElement) && document.activeElement.tagName === 'INPUT';
  if (st.screen === 'play') setupCanvas();
  else if (!typing) render();
}
