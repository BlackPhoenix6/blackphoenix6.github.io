// Dart-Minispiel: auf die Scheibe zielen und werfen.
// Mehrere Spieler wechseln sich am selben Gerät ab (Handy weitergeben).
//
// Steuerung: Unten liegt ein Dart. Antippen und mit Schwung nach oben wischen:
// Wischrichtung = links/rechts, Schwung = Höhe auf der Scheibe.

// Zahlen auf der Scheibe im Uhrzeigersinn, oben beginnend
const ORDER = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
// Radien einer echten Steeldartscheibe in Millimetern
const R = { bull: 6.35, outer: 15.9, tIn: 99, tOut: 107, dIn: 162, dOut: 170, board: 225 };

const LEVELS = {
  profi: { label: 'Profi', spread: 2.5 },
  normal: { label: 'Normal', spread: 5 },
  kneipe: { label: 'Kneipe 🍺', spread: 10 },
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
    id: Math.random().toString(36).slice(2, 12), started: Date.now(),
  };
  st.history = [];
  st.saved = false;
  st.screen = 'play';
}

// ---------- Kleine Überraschungen ----------
// Sprüche kommen nur bei besonderen Würfen und nur manchmal, damit sie nicht nerven.
const pick = a => a[Math.floor(Math.random() * a.length)];
const maybe = (p, a, b) => Math.random() < p ? a : b;
function turnMsg(p, total, bust, darts) {
  const n = esc(p.name);
  if (bust) return maybe(0.3, pick([
    `😬 Überworfen! Rechnen nach dem dritten Bier ist halt schwer. ${n} bleibt bei ${p.score}.`,
    `😬 Überworfen. Sheesh. ${n} bleibt bei ${p.score}.`,
  ]), `😬 Überworfen! ${n} bleibt bei ${p.score}.`);
  if (total === 180) return '🎯🎯🎯 ONE HUNDRED AND EIGHTY!' + maybe(0.5, pick([' +1000 Aura ✨', ' Absolut goated 🐐', ' Das geht aufs Haus 🍻']), '');
  if (darts.length === 3 && darts.every(d => d.h.v === 50)) return '🐂🐂🐂 Dreimal Bull. No cap, das ist wild.';
  if (total >= 140) return `🔥 Starke Aufnahme: ${total}!`;
  if (p.score === 67 && st.g.mode !== 'jagd') return `${n} wirft ${total}. Rest: 6️⃣7️⃣ 🤷`;
  if (total === 100) return maybe(0.5, '💯 Ton! Läuft bei dir.', `${n} wirft 100.`);
  if (total === 67) return '6️⃣7️⃣ … ja, genau die. 🤷';
  if (total === 69) return 'Nice. 😏';
  if (total === 26) return maybe(0.6, '🛏️🍳 26, der Klassiker: „Bed & Breakfast“.', `${n} wirft 26.`);
  if (total === 0) return maybe(0.45, pick([
    '🙈 Bro hat die Scheibe gesehen und sich dagegen entschieden.',
    '💀 Keine Punkte. −1000 Aura.',
    '🍺 War das Bier schuld? Wir sagen ja.',
  ]), '🙈 Keine Punkte in dieser Aufnahme.');
  if (total < 10) return maybe(0.3, `${total} Punkte. Lowkey cringe, aber wir reden nicht drüber. 🤐`, `${n} wirft ${total}.`);
  return `${n} wirft ${total}.`;
}
// Stufe „Kneipe“: Die Hand zittert ein bisschen, solange man den Dart hält 🍺
const sway = () => st.g?.level === 'kneipe' ? Math.sin(performance.now() / 330) * 6 : 0;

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
      if (ns === 0) { endTurn(false); g.winner = p.name; g.msg = `🏆 Game shot! ${esc(p.name)} checkt ${g.turnStart} aus.${maybe(0.35, ' Die Runde geht auf dich 🍻', '')}`; }
      else if (g.darts.length === 3) endTurn(false);
    }
  }
  afterChange();
}

function endTurn(bust) {
  const g = st.g, p = g.players[g.cur];
  const total = bust ? 0 : g.darts.reduce((s, d) => s + d.h.v, 0);
  p.turns.push(bust ? -1 : total);
  p.scored += total;
  p.best = Math.max(p.best, total);
  g.msg = turnMsg(p, total, bust, g.darts);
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
  if (st.cup || room()?.cup || !st.history.length || (st.online && !myTurn())) return;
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
  if (st.cup?.kind === 'solo') {
    cupSave();
    const g = st.g;
    if (g.pending && !g.winner) setTimeout(() => { if (st.g === g && g.pending) nextPlayer(); }, 1300);
  }
  if (st.online && !remote && st.g.pending && !st.g.winner) {
    // online geht es nach kurzer Pause automatisch weiter
    const seq = st.g.seq;
    setTimeout(() => { if (st.g?.seq === seq && st.g.pending) nextPlayer(); }, 2500);
  }
  if (st.g.winner && st.screen === 'play') {
    // kurz die Scheibe zeigen, dann Endstand
    renderPlay();
    setTimeout(() => { if (st.g?.winner) { st.screen = 'over'; saveResult(); render(); } }, 1400);
    return;
  }
  renderPlay();
}

// Fertiges Spiel speichern: Spielverlauf + Siege (meta/minigame.games) und bei der Punktejagd die Bestenliste.
// Gleiche Spiel-ID = gleicher Eintrag, deshalb landet ein Spiel nie doppelt in der Liste.
function saveResult() {
  const g = st.g, store = ctx.store();
  if (!store || !g?.winner || !g.id || st.cup?.kind === 'solo') return;
  if (st.online && room()?.host !== DEV) return; // online speichert nur, wer das Spiel erstellt hat
  const cu = room()?.cup;
  if (cu && !st.cupSaved?.[g.id]) { // Live-Spiel im Cup: Ergebnis ins Turnier eintragen
    st.cupSaved = { ...(st.cupSaved || {}), [g.id]: true };
    const stat = p => p ? { rest: p.score, darts: p.darts, scored: p.scored, best: p.best, turns: p.turns } : null;
    const side = g.winner === cu.a ? 'a' : g.winner === cu.b ? 'b' : null;
    if (side) {
      store.set('meta', 'cup', { res: { [cu.mid]: { live: { winner: side, ts: Date.now(),
        a: stat(g.players.find(p => p.name === cu.a)), b: stat(g.players.find(p => p.name === cu.b)) } } } })
        .catch(err => { console.error(err); ctx.toast('Cup-Ergebnis konnte nicht gespeichert werden!'); });
    }
  }
  const jagd = g.mode === 'jagd';
  const top = jagd ? Math.max(...g.players.map(p => p.score)) : 0;
  const date = new Date().toISOString().slice(0, 10);
  const val = {
    games: {
      [g.id]: {
        ts: Date.now(), mode: g.mode, level: g.level, doubleOut: !!g.doubleOut, online: !!st.online,
        players: g.players.map(p => ({
          name: p.name.slice(0, 30), score: p.score, darts: p.darts, scored: p.scored, best: p.best, turns: p.turns,
          won: g.players.length > 1 && (jagd ? p.score === top : p.score === 0),
        })),
      },
    },
  };
  if (jagd) {
    val.scores = {};
    g.players.forEach((p, i) => { val.scores[g.id + i] = { name: p.name.slice(0, 30), score: p.score, level: g.level, date }; });
  }
  store.set('meta', 'minigame', val).catch(err => console.error(err));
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
async function createRoom(nameArg, extra = null) {
  const name = (nameArg || onlineName()).trim();
  if (!name) { ctx.toast('Gib zuerst deinen Namen ein.'); return; }
  const code = Array.from({ length: 4 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ'[Math.floor(Math.random() * 24)]).join('');
  setOnline({ code });
  // alte, verwaiste Räume bei der Gelegenheit aufräumen
  for (const [id, r] of Object.entries(ctx.meta() || {})) {
    if (id.startsWith('game_') && Date.now() - (r?.updated || 0) > 12 * 3600 * 1000) ctx.store().remove('meta', id).catch(() => {});
  }
  await roomSet({ code, host: DEV, hostName: name, mode: st.mode, doubleOut: st.doubleOut, level: st.level,
    status: 'lobby', state: '', created: Date.now(), members: { [DEV]: { name, t: Date.now() } }, ...(extra || {}) });
  st.screen = 'lobby'; render();
}
async function joinRoom(code, spectator = false, nameArg = '') {
  const name = (nameArg || onlineName()).trim();
  const r = ctx.meta()?.[roomId(code)];
  // Cup-Spiele: mitspielen dürfen nur die beiden Gegner, alle anderen schauen zu
  if (r?.cup && !spectator && ![r.cup.a, r.cup.b].includes(name)) {
    spectator = true;
    ctx.toast(`Das ist ein Cup-Spiel von ${r.cup.a} und ${r.cup.b}. Du schaust zu.`);
  }
  if (!spectator && !name) { ctx.toast('Gib zuerst deinen Namen ein.'); return; }
  setOnline({ code, spectator });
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
  setOnline(null); st.g = null; st.cup = null; st.screen = 'setup'; render();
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
  if (newDart) { // Flug des Darts auch bei den Zuschauern zeigen
    const d = remote.darts[remote.darts.length - 1];
    startFly({ x0: REST.x, y0: REST.y, x1: d.x, y1: d.y, t0: performance.now(), dur: 230, ang: Math.atan2(d.x - REST.x, -(d.y - REST.y)), remote: true });
  }
  if (!wasMine && myTurn() && !remote.winner) { navigator.vibrate?.(120); }
  if (remote.winner) { if (st.screen !== 'over') { st.screen = 'play'; afterChange(true); } else render(); }
  else { st.screen = 'play'; render(); kick(); }
}

// ---------- Zeichnen ----------
// Die Leinwand hat oben die Scheibe und darunter eine Wurfzone, in der der Dart liegt.
const ZONE = 0.45;              // Höhe der Wurfzone im Verhältnis zur Scheibe
const REST = { x: 0, y: R.board + 2 * R.board * ZONE * 0.62 }; // Ruheplatz des Darts (mm, relativ zur Bull-Mitte)
const V0 = 2300;                // "normaler" Wurfschwung in mm/s -> landet auf Höhe des Bulls
const BASE = 2.2;               // doppelter/halber Schwung (≈ ×2,2) verschiebt den Treffer um RANGE
const RANGE = 185;              // mm
const cv = { el: null, ctx: null, size: 0, dpr: 1, cache: null, hold: null, fly: null, trail: null, raf: 0 };

function setupCanvas() {
  const wrap = root.querySelector('.g-boardwrap');
  if (!wrap || !wrap.clientWidth) return; // Reiter gerade unsichtbar: später beim Anzeigen
  // so groß wie möglich, aber ganz sichtbar (Seite oben gescrollt)
  const top = wrap.getBoundingClientRect().top + window.scrollY;
  const availH = Math.max(380, window.innerHeight - top - 10);
  const size = Math.floor(Math.min(wrap.clientWidth, 460, availH / (1 + ZONE)));
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  if (!cv.el) {
    cv.el = document.createElement('canvas');
    cv.el.className = 'g-board';
    cv.el.addEventListener('pointerdown', onDown);
    cv.el.addEventListener('pointermove', onMove);
    cv.el.addEventListener('pointerup', onUp);
    cv.el.addEventListener('pointercancel', () => { cv.hold = null; draw(); });
    cv.el.addEventListener('contextmenu', e => e.preventDefault());
  }
  if (cv.el.parentNode !== wrap) wrap.appendChild(cv.el);
  if (size !== cv.size || dpr !== cv.dpr) {
    cv.size = size; cv.dpr = dpr;
    const h = Math.round(size * (1 + ZONE));
    cv.el.width = size * dpr; cv.el.height = h * dpr;
    cv.el.style.width = size + 'px'; cv.el.style.height = h + 'px';
    cv.ctx = cv.el.getContext('2d');
    cv.cache = drawBoardCache(size * dpr);
  }
  draw();
}

const scale = () => cv.size / (2 * R.board); // CSS-Pixel pro mm
const zoneTop = R.board;                      // Oberkante der Wurfzone (mm)
const zoneBottom = R.board + 2 * R.board * ZONE;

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


// Ein Dart von der Seite gesehen, Spitze zeigt in Richtung "ang" (0 = nach oben). Längen in mm.
function drawDart(x, cx, cy, k = 1, ang = 0) {
  x.save();
  x.translate(cx, cy); x.rotate(ang); x.scale(k, k);
  x.lineCap = 'round';
  // Schatten
  x.fillStyle = 'rgba(0,0,0,.35)';
  x.beginPath(); x.ellipse(6, 8, 7, 52, 0, 0, Math.PI * 2); x.fill();
  // Spitze
  x.strokeStyle = '#d9d9d9'; x.lineWidth = 2.4;
  x.beginPath(); x.moveTo(0, -62); x.lineTo(0, -40); x.stroke();
  // Barrel mit Rillen
  const g = x.createLinearGradient(-5, 0, 5, 0);
  g.addColorStop(0, '#6f7a80'); g.addColorStop(.5, '#e6ecef'); g.addColorStop(1, '#5d676c');
  x.fillStyle = g;
  x.beginPath(); x.roundRect(-5, -41, 10, 40, 4); x.fill();
  x.strokeStyle = 'rgba(40,40,40,.55)'; x.lineWidth = 1;
  for (let yy = -35; yy < -5; yy += 5) { x.beginPath(); x.moveTo(-5, yy); x.lineTo(5, yy); x.stroke(); }
  // Schaft
  x.fillStyle = '#1d1d1d';
  x.fillRect(-2.2, -2, 4.4, 26);
  // Flights
  x.fillStyle = '#e23b3b';
  x.beginPath(); x.moveTo(-2, 10); x.lineTo(-17, 36); x.lineTo(-13, 48); x.lineTo(-2, 40); x.closePath(); x.fill();
  x.beginPath(); x.moveTo(2, 10); x.lineTo(17, 36); x.lineTo(13, 48); x.lineTo(2, 40); x.closePath(); x.fill();
  x.fillStyle = '#b52428';
  x.fillRect(-2, 10, 4, 34);
  x.restore();
}

// Steckender Dart, von vorne gesehen
function drawStuck(x, d, i, fresh) {
  x.fillStyle = 'rgba(0,0,0,.45)';
  x.beginPath(); x.ellipse(d.x + 5, d.y + 7, 6, 4, .6, 0, Math.PI * 2); x.fill();
  x.strokeStyle = '#1d1d1d'; x.lineWidth = 2.2;
  x.beginPath(); x.moveTo(d.x, d.y); x.lineTo(d.x + 9, d.y + 11); x.stroke();
  x.fillStyle = '#e23b3b';
  x.beginPath(); x.moveTo(d.x + 9, d.y + 11); x.lineTo(d.x + 19, d.y + 11); x.lineTo(d.x + 9, d.y + 21); x.closePath(); x.fill();
  x.fillStyle = fresh ? '#fff' : '#f2c14e'; x.strokeStyle = '#1a1a1a'; x.lineWidth = 1.4;
  x.beginPath(); x.arc(d.x, d.y, 4.2, 0, Math.PI * 2); x.fill(); x.stroke();
  x.fillStyle = '#1a1a1a'; x.font = 'bold 6px system-ui, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
  x.fillText(String(i + 1), d.x, d.y + 0.3);
}

function draw() {
  if (!cv.ctx) return;
  const x = cv.ctx, px = cv.size * cv.dpr, s = px / (2 * R.board);
  x.setTransform(1, 0, 0, 1, 0, 0);
  x.clearRect(0, 0, cv.el.width, cv.el.height);
  x.drawImage(cv.cache, 0, 0);
  x.translate(px / 2, px / 2);
  x.scale(s, s);
  const g = st.g;
  // Wurfzone
  const zg = x.createLinearGradient(0, zoneTop, 0, zoneBottom);
  zg.addColorStop(0, 'rgba(255,255,255,0)'); zg.addColorStop(1, 'rgba(255,255,255,.05)');
  x.fillStyle = zg; x.fillRect(-R.board, zoneTop + 4, 2 * R.board, zoneBottom - zoneTop);
  x.strokeStyle = 'rgba(242,193,78,.25)'; x.setLineDash([6, 8]); x.lineWidth = 1.5;
  x.beginPath(); x.moveTo(-R.board + 20, zoneTop + 14); x.lineTo(R.board - 20, zoneTop + 14); x.stroke();
  x.setLineDash([]);
  // Flugbahn des letzten Wurfs
  if (cv.trail && g?.darts.length) {
    x.strokeStyle = 'rgba(242,193,78,.18)'; x.lineWidth = 3;
    x.beginPath(); x.moveTo(cv.trail.x0, cv.trail.y0); x.lineTo(cv.trail.x1, cv.trail.y1); x.stroke();
  }
  // steckende Darts
  const stuck = (g?.darts || []).slice(0, cv.fly?.remote ? -1 : undefined);
  stuck.forEach((d, i) => drawStuck(x, d, i, i === g.darts.length - 1));
  // fliegender Dart
  if (cv.fly) {
    const f = cv.fly, t = Math.min(1, (performance.now() - f.t0) / f.dur), e = 1 - (1 - t) ** 2;
    const fx = f.x0 + (f.x1 - f.x0) * e, fy = f.y0 + (f.y1 - f.y0) * e - Math.sin(Math.PI * t) * 25;
    drawDart(x, fx, fy, 1.3 - 0.95 * e, f.ang);
  }
  // Dart in der Hand oder auf dem Ruheplatz
  const canThrow = g && !g.pending && !g.winner && myTurn() && !cv.fly && g.darts.length < 3;
  if (canThrow) {
    const p = cv.hold ? { x: cv.hold.pos.x + sway(), y: cv.hold.pos.y } : REST;
    drawDart(x, p.x, p.y, 1.3, 0);
    if (!cv.hold) {
      x.fillStyle = 'rgba(243,234,215,.55)'; x.font = '600 15px system-ui, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
      x.fillText('↑ wischen zum Werfen', 0, zoneBottom - 16);
    }
  }
  // Hinweise in der Wurfzone
  if (g?.pending && !g.winner && myTurn()) {
    x.fillStyle = '#f3ead7'; x.font = 'bold 18px system-ui, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.fillText(`Tippen: ${g.players[(g.cur + 1) % g.players.length].name} ist dran`, 0, (zoneTop + zoneBottom) / 2 + 10);
  } else if (g && !g.winner && !myTurn()) {
    x.fillStyle = 'rgba(243,234,215,.6)'; x.font = '600 16px system-ui, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.fillText(`${g.players[g.cur].name} wirft …`, 0, (zoneTop + zoneBottom) / 2 + 10);
  }
}

// Flug beenden (auch per Zeitgeber, falls die Animation pausiert, z. B. weil der Tab im Hintergrund ist)
function finishFly(f) {
  if (cv.fly !== f) return;
  cv.fly = null;
  if (!f.remote) throwDart(f.x1, f.y1);
  draw();
}
function startFly(f) {
  cv.fly = f;
  setTimeout(() => finishFly(f), f.dur + 60);
  kick();
}

function loop() {
  draw();
  if (cv.fly && performance.now() - cv.fly.t0 >= cv.fly.dur) finishFly(cv.fly);
  if (cv.hold || cv.fly) cv.raf = requestAnimationFrame(loop);
  else { cv.raf = 0; draw(); }
}
const kick = () => { if (!cv.raf) cv.raf = requestAnimationFrame(loop); };

function toMm(e) {
  const r = cv.el.getBoundingClientRect(), s = scale();
  return { x: (e.clientX - r.left - cv.size / 2) / s, y: (e.clientY - r.top - cv.size / 2) / s };
}
// Dart bleibt in der Wurfzone und etwas über dem Finger, damit man ihn sieht
function dartPos(p, touch) {
  return {
    x: Math.max(-R.board + 25, Math.min(R.board - 25, p.x)),
    y: Math.max(zoneTop + 70, Math.min(zoneBottom - 50, p.y - (touch ? 45 : 20))),
  };
}
function onDown(e) {
  const g = st.g;
  if (!g || g.winner) return;
  e.preventDefault();
  if (!myTurn()) { ctx.toast(`${g.players[g.cur].name} ist dran.`); return; }
  if (g.pending) { nextPlayer(); return; }
  if (cv.fly || g.darts.length >= 3) return;
  const p = toMm(e);
  const touch = e.pointerType === 'touch';
  cv.hold = { id: e.pointerId, touch, pos: dartPos(p, touch), samples: [{ t: performance.now(), x: p.x, y: p.y }] };
  try { cv.el.setPointerCapture(e.pointerId); } catch { /* egal */ }
  kick();
}
function onMove(e) {
  const h = cv.hold;
  if (!h || e.pointerId !== h.id) return;
  const p = toMm(e), now = performance.now();
  h.samples.push({ t: now, x: p.x, y: p.y });
  while (h.samples.length > 2 && now - h.samples[0].t > 150) h.samples.shift();
  h.pos = dartPos(p, h.touch);
}
function gauss() {
  let u = 0, v = 0;
  while (!u) u = Math.random();
  while (!v) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
// Schwung der letzten ~90 ms in mm/s
function velocity(h, now) {
  const recent = h.samples.filter(p => now - p.t <= 90);
  const a = recent.length >= 2 ? recent[0] : h.samples[Math.max(0, h.samples.length - 2)];
  const b = h.samples[h.samples.length - 1];
  const dt = Math.max(0.008, (b.t - a.t) / 1000);
  return { vx: (b.x - a.x) / dt, vy: (b.y - a.y) / dt };
}
function onUp(e) {
  const h = cv.hold;
  if (!h || e.pointerId !== h.id) return;
  cv.hold = null;
  const now = performance.now();
  const p = toMm(e);
  h.samples.push({ t: now, x: p.x, y: p.y });
  const { vx, vy } = velocity(h, now);
  const speed = Math.hypot(vx, vy);
  if (vy > -300 || speed < 400) { // kein richtiger Wurf: Dart zurücklegen
    if (Math.abs(p.y - h.samples[0].y) > 15) ctx.toast('Mehr Schwung! Schnell nach oben wischen und loslassen.');
    draw();
    return;
  }
  // Richtung = Wischrichtung, Weite = Schwung (stärker -> weiter oben)
  // dist = wie weit der Dart nach oben fliegt: normaler Schwung (V0) -> Höhe des Bulls
  const lvl = LEVELS[st.g.level];
  const sx = h.pos.x + sway();
  const dist = h.pos.y + RANGE * Math.log(speed / V0) / Math.log(BASE);
  const lx = sx + (vx / -vy) * dist + gauss() * lvl.spread;
  const ly = h.pos.y - dist + gauss() * lvl.spread;
  cv.trail = { x0: sx, y0: h.pos.y, x1: lx, y1: ly };
  startFly({ x0: sx, y0: h.pos.y, x1: lx, y1: ly, t0: now, dur: 230, ang: Math.atan2(lx - sx, -(ly - h.pos.y)) });
}

// ---------- Ansichten ----------
// 3-Dart-Schnitt über fertige Aufnahmen (die laufende zählt erst, wenn sie vorbei ist)
function avg(p) {
  const g = st.g;
  const open = g && g.players[g.cur] === p && !g.pending && !g.winner ? g.darts.length : 0;
  const d = p.darts - open;
  if (d <= 0) return '–';
  const v = (p.scored / d * 3).toFixed(1);
  return Math.floor(+v) === 67 ? v + ' 🤷' : v; // 6-7 …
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
    ${st.cup?.kind === 'solo' ? `<div class="g-online">🏆 Dart-Cup · ${esc(st.cup.title)} · Allein-Partie gegen ${esc(st.cup.opp)}: Weniger Darts gewinnt.</div>` : ''}
    ${room()?.cup ? `<div class="g-online">🏆 Dart-Cup · ${esc(room().cup.title || '')} · ${esc(room().cup.a)} gegen ${esc(room().cup.b)}</div>` : ''}
    ${st.online ? `<div class="g-online">🌐 Online · Code <b>${esc(st.online.code)}</b> · ${myTurn() ? '<span class="g-you">Du bist dran!</span>' : st.online.spectator ? 'Du schaust zu' : `Warte auf ${esc(p.name)} …`}</div>` : ''}
    <div class="g-turn">
      <div class="g-who"><b>${esc(p.name)}</b> <span class="muted">${jagd ? `Aufnahme ${turnNo} von ${MODES.jagd.turns}` : 'wirft'}</span></div>
      <div class="g-darts">${[0, 1, 2].map(i => `<span class="g-dart ${g.darts[i] ? 'set' : ''}">${g.darts[i] ? esc(g.darts[i].h.label) : '–'}</span>`).join('')}
        <span class="g-total">= ${total}</span></div>
    </div>
    <div class="g-msg">${g.msg || (co ? `Checkout: <b>${co.join(' · ')}</b>` : '&nbsp;')}</div>`;

  root.querySelector('.g-bottom').innerHTML = `
    <div class="row g-btns">
      ${st.cup || room()?.cup ? '' : `<button class="btn small" data-g="undo" ${st.history.length && myTurn() ? '' : 'disabled'}>↶ Rückgängig</button>`}
      ${g.pending && !g.winner && myTurn() ? `<button class="btn primary" data-g="next">Weiter: ${esc(g.players[(g.cur + 1) % g.players.length].name)} →</button>` : ''}
      ${st.cup?.kind === 'solo' ? '<button class="btn small" data-g="cuppause">⏸ Pause (später weiter)</button>' : `<button class="btn small danger" data-g="quit">${st.online ? (room()?.host === DEV ? 'Spiel für alle beenden' : 'Verlassen') : 'Spiel beenden'}</button>`}
    </div>
    <p class="muted small g-help">Dart unten antippen und <b>mit Schwung nach oben wischen</b>.
    Die Richtung bestimmt links/rechts, der Schwung die Höhe: sanft = unten, kräftig = oben.
    Du kannst den Dart vorher zur Seite schieben.
    ${g.mode === 'jagd' ? '' : g.doubleOut ? 'Zum Schluss musst du genau auf 0 kommen und dabei ein Doppel (äußerer Ring oder Bull) treffen.' : 'Wer zuerst genau auf 0 kommt, gewinnt.'}</p>`;
  setupCanvas();
}

// ---------- Siege & Spielverlauf ----------
const allGames = () => Object.entries(ctx.meta()?.minigame?.games || {})
  .filter(([, x]) => x && Array.isArray(x.players)).map(([id, x]) => ({ id, ...x })).sort((a, b) => b.ts - a.ts);
const fmtWhen = ts => new Date(ts).toLocaleString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const gameLabel = x => `${MODES[x.mode]?.label || x.mode}${x.doubleOut && x.mode !== 'jagd' ? ' DO' : ''}`;
const turnCell = t => t < 0 ? '<span class="g-bust" title="überworfen">✗</span>' : t >= 100 ? `<b>${t}</b>` : t;

// Aufnahme für Aufnahme, eine Zeile pro Spieler
function turnTable(players) {
  const n = Math.max(...players.map(p => (p.turns || []).length), 0);
  if (!n) return '';
  return `<div class="g-tt-wrap"><table class="g-tt">
    <tr><th></th>${Array.from({ length: n }, (_, i) => `<th>${i + 1}</th>`).join('')}</tr>
    ${players.map(p => `<tr><td>${esc(p.name)}</td>${Array.from({ length: n }, (_, i) => `<td>${p.turns?.[i] !== undefined ? turnCell(p.turns[i]) : ''}</td>`).join('')}</tr>`).join('')}
  </table></div>`;
}

function statsBox() {
  const games = allGames();
  const f = st.statMode || 'alle';
  const sel = games.filter(x => f === 'alle' || x.mode === f);
  const by = {};
  for (const x of sel) for (const p of x.players) {
    const s = by[p.name] ||= { name: p.name, games: 0, wins: 0, darts: 0, scored: 0, best: 0, multi: 0 };
    s.games++; s.darts += p.darts || 0; s.scored += p.scored || 0; s.best = Math.max(s.best, p.best || 0);
    if (x.players.length > 1) { s.multi++; if (p.won) s.wins++; }
  }
  const rows = Object.values(by).sort((a, b) => b.wins - a.wins || (b.wins / (b.multi || 1)) - (a.wins / (a.multi || 1)) || b.scored / (b.darts || 1) - a.scored / (a.darts || 1));
  const shown = sel.slice(0, st.histN || 8);
  const chip = (k, l) => `<button class="fchip ${f === k ? 'on' : ''}" data-g="statmode" data-v="${k}">${l}</button>`;
  return `<section class="card">
    <h3>🏆 Siege</h3>
    <div class="fchips">${chip('alle', 'Alle')}${chip('501', '501')}${chip('301', '301')}${chip('jagd', 'Punktejagd')}</div>
    ${rows.length ? `<div class="g-tt-wrap"><table class="g-table g-wins">
      <tr><th></th><th>Siege</th><th>Spiele</th><th>Quote</th><th>Ø 3 Darts</th><th>Beste</th></tr>
      ${rows.map((r, i) => `<tr><td>${i === 0 && r.wins ? '👑 ' : ''}${esc(r.name)}</td><td><b>${r.wins}</b></td><td>${r.multi}${r.games > r.multi ? `<span class="muted small" title="Solo-Spiele"> +${r.games - r.multi}</span>` : ''}</td>
        <td>${r.multi ? Math.round(100 * r.wins / r.multi) + ' %' : '–'}</td><td>${r.darts ? (r.scored / r.darts * 3).toFixed(1) : '–'}</td><td>${r.best}</td></tr>`).join('')}
    </table></div>
    <p class="muted small">Siege zählen nur in Spielen mit mindestens 2 Leuten. „+2“ = zusätzliche Solo-Spiele.</p>`
      : '<p class="muted small mt-s">Noch keine fertigen Spiele. Sobald ein Spiel zu Ende ist, taucht es hier auf.</p>'}
  </section>
  ${sel.length ? `<section class="card">
    <h3>📜 Spielverlauf</h3>
    <div class="g-hist">${shown.map(x => {
      const jagd = x.mode === 'jagd';
      const ps = [...x.players].sort((a, b) => (b.won - a.won) || (jagd ? b.score - a.score : a.score - b.score));
      return `<details class="g-game">
        <summary>
          <span class="g-when">${esc(fmtWhen(x.ts))}</span>
          <span class="g-mode">${esc(gameLabel(x))}${x.online ? ' 🌐' : ''}</span>
          <span class="g-res">${ps.map(p => `<span class="${p.won ? 'g-won' : ''}">${p.won ? '🏆 ' : ''}${esc(p.name)} <span class="muted">${p.score}</span></span>`).join(' · ')}</span>
        </summary>
        <div class="g-detail">
          <div class="muted small">${LEVELS[x.level]?.label || ''} · ${jagd ? 'Punkte' : 'Restpunkte'} · Ø = Schnitt pro 3 Darts</div>
          <table class="g-table"><tr><th></th><th>${jagd ? 'Punkte' : 'Rest'}</th><th>Ø</th><th>Beste</th><th>Darts</th></tr>
            ${ps.map(p => `<tr><td>${esc(p.name)}</td><td>${p.score}</td><td>${p.darts ? (p.scored / p.darts * 3).toFixed(1) : '–'}</td><td>${p.best}</td><td>${p.darts}</td></tr>`).join('')}</table>
          <div class="small mt-s"><b>Aufnahmen</b> <span class="muted">(✗ = überworfen)</span></div>
          ${turnTable(x.players)}
        </div>
      </details>`;
    }).join('')}</div>
    ${sel.length > shown.length ? `<div class="mt-s"><button class="btn small" data-g="histmore">Ältere Spiele zeigen (${sel.length - shown.length})</button></div>` : ''}
  </section>` : ''}`;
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
  ${statsBox()}
  ${leaderboard()}`;
}

function onlineBox() {
  const rooms = openRooms();
  const me = ctx.me();
  const roomLine = r => {
    const ms = members(r);
    const info = `${esc(MODES[r.mode]?.label || r.mode)}${r.doubleOut && r.mode !== 'jagd' ? ' · Double-Out' : ''} · ${LEVELS[r.level]?.label || ''}`;
    return `<li class="g-room">
      <div><b>${r.cup ? `🏆 Cup: ${esc(r.cup.a)} – ${esc(r.cup.b)}` : `Spiel von ${esc(r.hostName)}`}</b> <span class="muted small">· ${info}</span>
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
    <h3 class="mt">Dabei (${ms.length}/${r.cup ? 2 : MAX_PLAYERS})</h3>
    <ol class="g-members">${ms.map(m => `<li>${esc(m.name)}${m.dev === r.host ? ' <span class="muted small">(erstellt)</span>' : ''}${m.dev === DEV ? ' <span class="muted small">← du</span>' : ''}</li>`).join('')}</ol>
    <p class="muted small">${r.cup ? `Cup-Spiel: ${esc(r.cup.a === r.hostName ? r.cup.b : r.cup.a)} sieht im Reiter „Dart-Cup“ den Knopf „Live beitreten“. Schick am besten kurz eine Nachricht!`
      : 'Die anderen öffnen die Website, gehen auf „Minispiel“ und tippen bei diesem Spiel auf „Mitspielen“.'}</p>
    <div class="row mt">
      ${host ? `<button class="btn primary" data-g="ostart" ${ms.length >= 2 ? '' : 'disabled'}>${ms.length >= 2 ? 'Spiel starten' : 'Warte auf Mitspieler …'}</button>`
        : `<span class="muted">Warte, bis ${esc(r.hostName)} das Spiel startet …</span>`}
      <button class="btn small danger" data-g="leave">${host ? 'Spiel löschen' : 'Verlassen'}</button>
    </div>
  </section>`;
}

function renderOver() {
  const g = st.g;
  if (st.cup?.kind === 'solo') {
    const p = g.players[0];
    root.innerHTML = `
    <section class="card g-over">
      <div class="g-trophy">🎯</div>
      <h2>Geschafft!</h2>
      <p>Du hast ${MODES[g.mode].label} in <b>${p.darts} Darts</b> gecheckt (Ø ${avg(p)}, beste Aufnahme ${p.best}).</p>
      <p class="muted small">Gegen ${esc(st.cup.opp)} gewinnt, wer weniger Darts braucht. Das Ergebnis siehst du im Cup, sobald ${esc(st.cup.opp)} auch gespielt hat.</p>
      <div class="small mt" style="text-align:left"><b>Aufnahmen</b> <span class="muted">(✗ = überworfen)</span></div>
      ${turnTable(g.players)}
      <div class="row mt" style="justify-content:center"><button class="btn primary" data-g="cupback">Zurück zum Cup</button></div>
    </section>`;
    return;
  }
  const cupRoom = room()?.cup;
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
    <div class="small mt" style="text-align:left"><b>Aufnahmen</b> <span class="muted">(✗ = überworfen)</span></div>
    ${turnTable(g.players)}
    <div class="row mt" style="justify-content:center">
      ${cupRoom ? '<button class="btn primary" data-g="cupback">Zurück zum Cup</button>' : st.online
        ? (room()?.host === DEV ? '<button class="btn primary" data-g="oagain">Revanche starten</button>' : '<span class="muted small">Revanche kann starten, wer das Spiel erstellt hat.</span>')
          + '<button class="btn" data-g="leave">Verlassen</button>'
        : `<button class="btn primary" data-g="again">Nochmal</button>
      <button class="btn" data-g="setup">Neues Spiel</button>
      ${jagd ? '' : '<button class="btn small" data-g="undo">↶ Letzten Wurf zurück</button>'}`}
    </div>
  </section>
  ${jagd ? leaderboard() : ''}
  ${statsBox()}`;
}

function render() {
  if (!root) return; // Reiter wurde noch nie geöffnet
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
  else if (a === 'cuppause') { st.g = null; st.cup = null; st.screen = 'setup'; render(); location.hash = '#cup'; }
  else if (a === 'cupback') { if (st.online) leaveRoom(); else { st.g = null; st.cup = null; st.screen = 'setup'; render(); } location.hash = '#cup'; }
  else if (a === 'statmode') { st.statMode = v; st.histN = 8; render(); }
  else if (a === 'histmore') { st.histN = (st.histN || 8) + 15; render(); }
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
  if (/^6\s*-?\s*7$/.test(n)) ctx.toast('6️⃣7️⃣ 🤷 …okay, wenn du meinst.');
  if (!st.guests.includes(n) && !ctx.players().includes(n)) st.guests.push(n);
  if (!st.sel.includes(n) && st.sel.length < MAX_PLAYERS) st.sel.push(n);
  render();
  root.querySelector('[name=guest]')?.focus();
}

// ---------- Dart-Cup ----------
// Allein-Partie: Fortschritt wird nach jedem Dart in meta/cup.res[Spiel][Seite] gespeichert.
function cupSave() {
  const g = st.g, p = g.players[0];
  const prog = {
    rest: p.score, darts: p.darts, scored: p.scored, best: p.best, turns: p.turns,
    cur: g.pending || g.winner ? [] : g.darts, turnStart: g.pending ? p.score : g.turnStart,
    done: !!g.winner, ts: Date.now(),
  };
  ctx.store().set('meta', 'cup', { res: { [st.cup.mid]: { [st.cup.side]: prog } } })
    .catch(err => { console.error(err); ctx.toast('Speichern hat nicht geklappt. Internet prüfen!'); });
}
export function cupSolo(c, o) {
  ctx = c;
  if (st.online) leaveRoom();
  st.cup = { kind: 'solo', mid: o.mid, side: o.side, title: o.title, opp: o.opp };
  newGame([{ name: o.name, dev: '' }], { mode: o.mode, doubleOut: o.doubleOut, level: o.level });
  const p = st.g.players[0], pr = o.prog;
  if (pr && Number.isFinite(pr.rest)) { // angefangene Partie fortsetzen
    Object.assign(p, { score: pr.rest, darts: pr.darts || 0, scored: pr.scored || 0, best: pr.best || 0, turns: pr.turns || [] });
    st.g.darts = pr.cur || [];
    st.g.turnStart = pr.turnStart ?? pr.rest;
  }
  if (root) render();
}
// Live-Spiel: offenen Raum für dieses Spiel betreten oder einen neuen erstellen
export async function cupLive(c, o) {
  ctx = c;
  st.cup = null;
  const r = openRooms().find(x => x.cup?.mid === o.mid && x.status !== 'over');
  if (r && st.online?.code === r.code) { st.screen = r.status === 'lobby' ? 'lobby' : 'play'; render(); return; } // schon drin
  if (st.online) leaveRoom();
  if (r && (r.status === 'lobby' || r.members?.[DEV])) { await joinRoom(r.code, false, o.name); return; }
  st.mode = o.mode; st.doubleOut = o.doubleOut; st.level = o.level;
  await createRoom(o.name, { cup: { mid: o.mid, title: o.title, a: o.a, b: o.b } });
}

// ---------- Einbindung in die Website ----------
// Wird bei jedem Öffnen des Reiters (und bei neuen Daten) aufgerufen.
export function showGame(el, c) {
  ctx = c;
  if (root !== el) {
    root = el;
    const h = new Date().getHours();
    if (h < 5 && !sessionStorage.getItem('dwm_nacht')) {
      sessionStorage.setItem('dwm_nacht', '1');
      setTimeout(() => ctx.toast(`🌙 ${new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} Uhr und noch am Darten? Respekt. Wasser zwischendurch 💧`), 1200);
    }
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
