import { createStore } from './store.js?v=11';
import { showGame } from './game.js?v=11';
import { cupView, cupClick, cupForm, cupChange, cupOpenCount } from './cup.js?v=11';

// ---------- Einstellungen ----------
const POINTS_EXACT = 3;   // exaktes Satzergebnis
const POINTS_WINNER = 1;  // richtiger Sieger
const WM_ROUNDS = [
  ['1. Runde', 3], ['2. Runde', 3], ['3. Runde', 4], ['Achtelfinale', 4],
  ['Viertelfinale', 5], ['Halbfinale', 6], ['Finale', 7],
];
const COLORS = ['#e23b3b', '#2fbf71', '#f2c14e', '#4ea8f2', '#c77dff', '#ff8c42', '#3dd6d0', '#f25ea8', '#a3d65c', '#b0a18a', '#7f8cff', '#ff6b6b'];

// ---------- Zustand ----------
let S = { players: {}, rounds: {}, tips: {}, meta: {} };
let store = null;
let ready = false;
let pendingRender = false;
let me = localStorage.getItem('dwm_me');
let adminOk = sessionStorage.getItem('dwm_admin') === '1';
let selRound = null;
let adminRound = null;
let loadError = null;
let bracketSec = null; // 0–7 = Sektion, 8 = Finalrunden
// Filter/Sortierung der Spiele auf der Tipp-Seite (wird im Browser gemerkt)
let tipFilter = localStorage.getItem('dwm_filter') || 'alle';
let tipSort = localStorage.getItem('dwm_sort') || 'zeit';
const keepShown = new Set(); // gerade getippte Spiele bleiben sichtbar, bis man den Filter wechselt
let focusMatch = null; // Spiel, zu dem nach dem Klick im Turnierbaum gesprungen wird

const $app = document.getElementById('app');
const TABS = [
  ['tippen', 'Tippen'], ['turnier', 'Turnierbaum'], ['rangliste', 'Rangliste'], ['statistik', 'Statistik'], ['spiel', 'Minispiel 🎯'], ['cup', 'Dart-Cup 🏆'], ['admin', 'Admin'],
];
const currentTab = () => {
  const t = location.hash.slice(1);
  return TABS.some(([k]) => k === t) ? t : 'tippen';
};

// ---------- Hilfsfunktionen ----------
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-3);
const pad = n => String(n).padStart(2, '0');

const sortedRounds = () => Object.entries(S.rounds).map(([id, r]) => ({ id, ...r }))
  .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
const sortedPlayers = () => Object.entries(S.players).map(([id, p]) => ({ id, ...p }))
  .sort((a, b) => a.name.localeCompare(b.name, 'de'));
const sortedMatches = r => (r.matches || []).map((m, i) => ({ ...m, _i: i }))
  .sort((a, b) => (a.start || '9999').localeCompare(b.start || '9999') || a._i - b._i);

const pick = (rid, pid, mid) => S.tips[`${rid}_${pid}`]?.picks?.[mid] ?? null;
const parseRes = r => {
  if (!r) return null;
  const [a, b] = r.split(':').map(Number);
  return { a, b, w: a > b ? 1 : 2 };
};
function points(tip, res) {
  const t = parseRes(tip), r = parseRes(res);
  if (!t || !r) return 0;
  if (t.a === r.a && t.b === r.b) return POINTS_EXACT;
  if (t.w === r.w) return POINTS_WINNER;
  return 0;
}
function isLocked(r, m) {
  if (m.result || m.locked || r.locked) return true;
  const now = Date.now();
  if (m.start && now >= new Date(m.start).getTime()) return true;
  if (r.deadline && now >= new Date(r.deadline).getTime()) return true;
  return false;
}
// Ergebnis aus Sicht des Siegers: "Littler 3:1"
function fmtTip(m, val) {
  const t = parseRes(val);
  if (!t) return '–';
  return t.w === 1 ? `${m.p1} ${t.a}:${t.b}` : `${m.p2} ${t.b}:${t.a}`;
}
const fmtDate = iso => iso ? new Date(iso).toLocaleString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) + ' Uhr' : '';
const setsLabel = n => `Best of ${2 * n - 1} (${n} Gewinnsätze)`;

function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), 1800);
}

function openUntipped(r) {
  if (!me) return 0;
  return (r.matches || []).filter(m => !isLocked(r, m) && !pick(r.id, me, m.id)).length;
}

// ---------- Rendering ----------
function render() {
  const a = document.activeElement;
  if (a && $app.contains(a) && ['INPUT', 'TEXTAREA', 'SELECT'].includes(a.tagName)) {
    pendingRender = true; // nicht beim Tippen in ein Feld neu zeichnen
    return;
  }
  pendingRender = false;
  if (me && ready && !S.players[me]) { me = null; localStorage.removeItem('dwm_me'); }

  const tab = currentTab();
  const cupOpen = ready ? cupOpenCount(cupCtx()) : 0;
  document.getElementById('tabs').innerHTML = TABS.map(([k, l]) =>
    `<a href="#${k}" class="tab ${tab === k ? 'on' : ''}">${l}${k === 'cup' && cupOpen ? ` <span class="badge">${cupOpen}</span>` : ''}</a>`).join('');

  document.getElementById('userbox').innerHTML = me && S.players[me]
    ? `<span class="muted">Hallo</span> <b>${esc(S.players[me].name)}</b> <button class="link" data-act="logout">wechseln</button>`
    : '';

  let banner = '';
  if (loadError) banner = `<div class="banner err"><b>Datenbank-Fehler:</b> ${esc(loadError)}</div>`;
  else if (store?.mode === 'demo') banner = `<div class="banner">Demo-Modus: Es ist noch keine Datenbank verbunden. Alles wird nur in <b>diesem Browser</b> gespeichert. Wie du sie verbindest, steht in der README.</div>`;
  document.getElementById('banner').innerHTML = banner;

  // Minispiel hat einen eigenen Bereich, damit ein laufendes Spiel beim Neuzeichnen nicht verloren geht
  const $game = document.getElementById('game');
  $app.hidden = tab === 'spiel';
  $game.hidden = tab !== 'spiel';
  if (tab === 'spiel') { showGame($game, gameCtx); return; }

  if (!ready) { $app.innerHTML = '<p class="muted">Lädt …</p>'; return; }

  const views = { tippen: viewTippen, turnier: viewTurnier, rangliste: viewRangliste, statistik: viewStatistik, admin: viewAdmin, cup: () => cupView(cupCtx()) };
  $app.innerHTML = views[tab]();

  // nach Klick im Turnierbaum: zum Spiel scrollen und kurz aufleuchten lassen
  if (focusMatch && tab === 'tippen') {
    const el = document.getElementById('m-' + focusMatch);
    focusMatch = null;
    if (el) {
      el.scrollIntoView({ block: 'center' });
      el.classList.add('flash');
      setTimeout(() => el.classList.remove('flash'), 2000);
    } else window.scrollTo(0, 0);
  }
}

// ---------- Ansicht: Login ----------
function viewLogin() {
  const ps = sortedPlayers();
  return `
  <section class="card hero">
    <h2>Wer bist du?</h2>
    <p class="muted">Tipp auf deinen Namen. Du bist neu dabei? Dann trag dich unten ein.</p>
    ${ps.length ? `<div class="namegrid">${ps.map(p =>
      `<button class="namebtn" data-act="login" data-id="${p.id}">${esc(p.name)}</button>`).join('')}</div>` : ''}
    <form data-form="join" class="row">
      <input name="name" maxlength="24" placeholder="Dein Name" required autocomplete="off">
      <button class="btn primary">Mitmachen</button>
    </form>
  </section>
  ${rulesBox()}`;
}

function rulesBox() {
  return `<section class="card rules">
    <h3>So funktioniert's</h3>
    <ul>
      <li>Tippe für jedes Spiel, <b>wer gewinnt und mit wie vielen Sätzen</b>.</li>
      <li><b>${POINTS_EXACT} Punkte</b> für das exakte Satzergebnis, <b>${POINTS_WINNER} Punkt</b> für den richtigen Sieger.</li>
      <li>Du kannst deinen Tipp bis zum Spielbeginn ändern. Danach siehst du die Tipps der anderen.</li>
    </ul>
  </section>`;
}

// ---------- Ansicht: Tippen ----------
function defaultRound(rounds) {
  const open = rounds.find(r => (r.matches || []).some(m => !isLocked(r, m)));
  if (open) return open.id;
  const withMatches = rounds.filter(r => (r.matches || []).length);
  return (withMatches[withMatches.length - 1] || rounds[0]).id;
}

function viewTippen() {
  if (!me || !S.players[me]) return viewLogin();
  const rounds = sortedRounds();
  if (!rounds.length) {
    return `<section class="card empty">
      <h2>Noch keine Spiele</h2>
      <p class="muted">Sobald die Spiele im <a href="#admin">Admin-Bereich</a> eingetragen sind, kannst du hier tippen.</p>
    </section>${rulesBox()}`;
  }
  if (!selRound || !S.rounds[selRound]) selRound = defaultRound(rounds);
  const r = rounds.find(x => x.id === selRound);
  const ms = sortedMatches(r);
  const openMs = ms.filter(m => !isLocked(r, m));
  const tippedOpen = openMs.filter(m => pick(r.id, me, m.id)).length;
  const myPts = ms.reduce((s, m) => s + (m.result ? points(pick(r.id, me, m.id), m.result) : 0), 0);

  // Filter: welche Spiele gehören in welche Gruppe?
  const FILTERS = [
    ['alle', 'Alle', () => true],
    ['tippen', 'Noch tippen', m => !isLocked(r, m) && !pick(r.id, me, m.id)],
    ['getippt', 'Getippt', m => !isLocked(r, m) && pick(r.id, me, m.id)],
    ['laeuft', 'Gesperrt', m => isLocked(r, m) && !m.result],
    ['fertig', 'Ergebnis', m => !!m.result],
  ];
  const fn = (FILTERS.find(f => f[0] === tipFilter) || FILTERS[0])[2];
  let shown = ms.filter(m => fn(m) || keepShown.has(m.id));
  if (tipSort === 'neu') shown = shown.slice().reverse();
  const filterBar = ms.length ? `
  <div class="filterbar">
    <div class="fchips">${FILTERS.map(([k, label, f]) => {
      const n = ms.filter(f).length;
      if (!n && k !== 'alle' && k !== tipFilter) return '';
      return `<button class="fchip ${tipFilter === k ? 'on' : ''} ${k === 'tippen' && n ? 'hot' : ''}" data-act="tipfilter" data-id="${k}">${label} <span class="fcount">${n}</span></button>`;
    }).join('')}</div>
    <button class="fchip sortbtn" data-act="tipsort" title="Reihenfolge umdrehen">${tipSort === 'neu' ? '↑ Späteste zuerst' : '↓ Früheste zuerst'}</button>
  </div>` : '';
  const emptyMsg = {
    tippen: '🎯 Alles getippt! Hier ist gerade nichts mehr offen. Zeit für ein Kaltgetränk 🍻',
    getippt: 'Du hast in dieser Runde noch kein offenes Spiel getippt.',
    laeuft: 'Gerade läuft kein Spiel.',
    fertig: 'Noch keine Ergebnisse in dieser Runde.',
  }[tipFilter] || 'Keine Spiele.';

  return `
  <div class="pills">${rounds.map(x => {
    const n = openUntipped(x);
    return `<button class="pill ${x.id === selRound ? 'on' : ''}" data-act="selround" data-id="${x.id}">${esc(x.name)}${n ? `<span class="badge" title="noch nicht getippt">${n}</span>` : ''}</button>`;
  }).join('')}</div>

  <section class="roundhead">
    <div>
      <h2>${esc(r.name)}</h2>
      <div class="muted small">${setsLabel(r.setsToWin)}${r.deadline ? ` · Tippschluss ${fmtDate(r.deadline)}` : ''}${r.locked ? ' · <b>gesperrt</b>' : ''}</div>
    </div>
    <div class="roundstats">
      ${openMs.length ? `<div class="stat"><b>${tippedOpen}/${openMs.length}</b><span>offene getippt</span></div>` : ''}
      <div class="stat"><b>${myPts}</b><span>Punkte</span></div>
    </div>
  </section>

  ${filterBar}
  ${!ms.length ? '<p class="card muted">In dieser Runde sind noch keine Spiele eingetragen.</p>'
    : shown.length ? shown.map(m => matchCard(r, m)).join('')
    : `<p class="card muted center">${emptyMsg} <button class="linkbtn" data-act="tipfilter" data-id="alle">Alle Spiele zeigen</button></p>`}`;
}

function matchCard(r, m) {
  const locked = isLocked(r, m);
  const my = pick(r.id, me, m.id);
  const n = r.setsToWin;
  const status = m.result
    ? `<span class="tag done">Ergebnis</span>`
    : locked ? `<span class="tag lock">Tipps gesperrt</span>` : `<span class="tag open">offen</span>`;

  let body;
  if (!locked) {
    const row = (side, name) => {
      const btns = [];
      for (let lo = 0; lo < n; lo++) {
        const val = side === 1 ? `${n}:${lo}` : `${lo}:${n}`;
        btns.push(`<button class="sbtn ${my === val ? 'on' : ''}" data-act="tip" data-rid="${r.id}" data-mid="${m.id}" data-val="${val}">${n}:${lo}</button>`);
      }
      const isPick = my && parseRes(my).w === side;
      return `<div class="tiprow ${isPick ? 'picked' : ''}"><div class="pname">${esc(name)}</div><div class="sbtns">${btns.join('')}</div></div>`;
    };
    body = `${row(1, m.p1)}${row(2, m.p2)}
      <div class="small muted tipnote">${my ? `Dein Tipp: <b>${esc(fmtTip(m, my))}</b>` : 'Noch kein Tipp: Wähl beim Sieger das Satzergebnis aus.'}</div>`;
  } else {
    const res = parseRes(m.result);
    const nameCls = side => res ? (res.w === side ? 'win' : 'lose') : '';
    const score = res ? `<div class="score">${res.a} : ${res.b}</div>` : '<div class="score muted">vs</div>';
    const myPts = m.result && my ? points(my, m.result) : null;
    body = `
      <div class="versus">
        <div class="pname ${nameCls(1)}">${esc(m.p1)}</div>
        ${score}
        <div class="pname right ${nameCls(2)}">${esc(m.p2)}</div>
      </div>
      <div class="small mytip">Dein Tipp: <b>${my ? esc(fmtTip(m, my)) : 'keiner'}</b>${myPts !== null ? ptsChip(myPts) : ''}</div>
      ${othersTips(r, m)}`;
  }

  return `<article class="card match ${locked ? 'locked' : ''}" id="m-${esc(m.id)}">
    <div class="mhead"><span class="small muted">${m.start ? fmtDate(m.start) : ''}</span>${status}</div>
    ${body}
  </article>`;
}

function ptsChip(p) {
  const cls = p === POINTS_EXACT ? 'exact' : p > 0 ? 'win' : 'zero';
  return ` <span class="pts ${cls}">+${p}</span>`;
}

function othersTips(r, m) {
  const ps = sortedPlayers();
  const tips = ps.map(p => ({ p, t: pick(r.id, p.id, m.id) })).filter(x => x.t);
  if (!tips.length) return '<div class="small muted">Niemand hat getippt.</div>';
  const p1 = tips.filter(x => parseRes(x.t).w === 1).length;
  const pct = Math.round(100 * p1 / tips.length);
  return `
    <div class="consensus" title="${p1} von ${tips.length} tippen ${esc(m.p1)}">
      <div class="bar"><span style="width:${pct}%"></span></div>
      <div class="small muted split"><span>${esc(m.p1)} ${pct}%</span><span>${100 - pct}% ${esc(m.p2)}</span></div>
    </div>
    <div class="others">${tips.map(({ p, t }) =>
      `<span class="otip ${p.id === me ? 'me' : ''}">${esc(p.name)}: ${esc(fmtTip(m, t))}${m.result ? ptsChip(points(t, m.result)) : ''}</span>`).join('')}</div>`;
}

// ---------- Ansicht: Turnierbaum ----------
// Jedes Spiel hat (vom Wikipedia-Skript) eine Position "pos" in seiner Runde.
// Spiel pos in Runde k+1 = Sieger aus pos*2 und pos*2+1 in Runde k.
const BR_ROUNDS = ['1. Runde', '2. Runde', '3. Runde', 'Achtelfinale', 'Viertelfinale', 'Halbfinale', 'Finale'];
const BR_SHORT = ['1. Runde', '2. Runde', '3. Runde', 'Achtelfinale', 'Viertelfinale', 'Halbfinale', 'Finale'];

function brRound(ri) { return sortedRounds().find(r => r.name === BR_ROUNDS[ri]) || null; }
function brMatch(ri, pos) {
  const r = brRound(ri);
  return { r, m: r ? (r.matches || []).find(m => m.pos === pos) || null : null };
}
function winnerOf(m) {
  const res = m && parseRes(m.result);
  return res ? (res.w === 1 ? { name: m.p1, seed: m.seed1 } : { name: m.p2, seed: m.seed2 }) : null;
}
// Spiel an einer Stelle, oder (falls noch nicht angelegt) die bekannten Sieger davor
function brSlot(ri, pos) {
  const { r, m } = brMatch(ri, pos);
  if (m) return { r, m };
  if (ri === 0) return { r, m: null };
  const a = winnerOf(brMatch(ri - 1, pos * 2).m), b = winnerOf(brMatch(ri - 1, pos * 2 + 1).m);
  if (!a && !b) return { r, m: null };
  return { r, m: { p1: a?.name || '', p2: b?.name || '', seed1: a?.seed || '', seed2: b?.seed || '', virtual: true } };
}

const fmtShort = iso => new Date(iso).toLocaleString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

function brBox(ri, pos) {
  const { r, m } = brSlot(ri, pos);
  if (!m) return `<div class="bm empty"><div class="bp"><span class="bn muted">offen</span></div><div class="bp"><span class="bn muted">offen</span></div></div>`;
  const res = parseRes(m.result);
  const row = (side, name, seed, score) => `
    <div class="bp ${res ? (res.w === side ? 'w' : 'l') : ''}">
      <span class="seed">${seed ? esc(seed) : ''}</span>
      <span class="bn">${name ? esc(name) : '<span class="muted">offen</span>'}</span>
      <span class="bs">${res ? score : ''}</span>
    </div>`;
  let foot = '';
  if (!m.virtual) {
    const t = me ? pick(r.id, me, m.id) : null;
    if (m.result) foot = t ? `Dein Tipp ${esc(t)}${ptsChip(points(t, m.result))}` : '';
    else if (isLocked(r, m)) foot = '🔒 läuft / gesperrt';
    else foot = `${m.start ? fmtShort(m.start) : 'Zeit offen'}${me ? (t ? ' · <span class="ok">getippt ✓</span>' : ' · <span class="todo">noch tippen!</span>') : ''}`;
  }
  const click = m.virtual ? '' : `data-act="gotoround" data-id="${r.id}" data-mid="${esc(m.id)}"`;
  return `<div class="bm ${m.virtual ? '' : 'click'} ${res ? 'done' : ''}" ${click}>${row(1, m.p1, m.seed1, res?.a)}${row(2, m.p2, m.seed2, res?.b)}${foot ? `<div class="bfoot">${foot}</div>` : ''}</div>`;
}

function brColumns(cols) {
  return `<div class="bracketwrap"><div class="bracket">${cols.map((c, ci) => {
    const slots = [];
    for (let k = 0; k < c.n; k++) slots.push(`<div class="bslot">${c.box ? c.box() : brBox(c.ri, c.from + k)}</div>`);
    const pairs = [];
    if (c.n === 1) pairs.push(`<div class="bpair single">${slots[0]}</div>`);
    else for (let k = 0; k < c.n; k += 2) pairs.push(`<div class="bpair">${slots[k]}${slots[k + 1]}</div>`);
    return `<div class="bcol ${ci === 0 ? 'first' : ''} ${ci === cols.length - 1 ? 'last' : ''}">
      <div class="bhead">${esc(c.title)}</div><div class="bbody">${pairs.join('')}</div></div>`;
  }).join('')}</div></div>`;
}

function viewTurnier() {
  const r1 = brRound(0);
  if (!r1 || !(r1.matches || []).some(m => typeof m.pos === 'number')) {
    return `<section class="card empty"><h2>Turnierbaum</h2><p class="muted">Der Turnierbaum erscheint, sobald die Spiele mit ihrer Position im Baum eingetragen sind. Das passiert automatisch über den Wikipedia-Abgleich.</p></section>`;
  }
  if (bracketSec === null) bracketSec = (brRound(4)?.matches || []).length ? 8 : 0;
  const surname = n => (n || '').split(' ').slice(-1)[0];
  const secName = s => {
    const top = brMatch(0, s * 8).m;
    return top ? surname(top.p1) : `Sektion ${s + 1}`;
  };
  const champ = winnerOf(brMatch(6, 0).m);
  const tabs = [...Array(8).keys()].map(s => `<button class="pill ${bracketSec === s ? 'on' : ''}" data-act="bracketsec" data-id="${s}">
      <span class="muted">${s + 1}</span> ${esc(secName(s))}</button>`).join('')
    + `<button class="pill ${bracketSec === 8 ? 'on' : ''}" data-act="bracketsec" data-id="8">🏆 Finalrunden</button>`;

  let cols, title, sub;
  if (bracketSec === 8) {
    title = 'Finalrunden';
    sub = 'Viertelfinale bis Finale';
    cols = [
      { title: BR_SHORT[4], ri: 4, from: 0, n: 4 },
      { title: BR_SHORT[5], ri: 5, from: 0, n: 2 },
      { title: BR_SHORT[6], ri: 6, from: 0, n: 1 },
      { title: 'Weltmeister', n: 1, box: () => `<div class="bm champ">${champ ? `<div class="champ-k">🏆 Weltmeister</div><div class="champ-n">${esc(champ.name)}</div>` : '<div class="champ-k">🏆</div><div class="muted">noch offen</div>'}</div>` },
    ];
  } else {
    const s = bracketSec;
    const q = Math.floor(s / 2) + 1;
    title = `Sektion ${s + 1}`;
    sub = `${q}. Viertel des Turnierbaums · Siegerin oder Sieger kommt ins Viertelfinale`;
    cols = [
      { title: BR_SHORT[0], ri: 0, from: s * 8, n: 8 },
      { title: BR_SHORT[1], ri: 1, from: s * 4, n: 4 },
      { title: BR_SHORT[2], ri: 2, from: s * 2, n: 2 },
      { title: BR_SHORT[3], ri: 3, from: s, n: 1 },
    ];
  }

  return `
  <div class="pills">${tabs}</div>
  <section class="roundhead"><div><h2>${title}</h2><div class="muted small">${sub}</div></div></section>
  ${brColumns(cols)}
  <p class="muted small legend-b">Zahl vor dem Namen = Setzplatz, Q = Qualifikant. Gewinner sind hervorgehoben. Tipp auf ein Spiel, um zur Tipp-Seite der Runde zu kommen.</p>`;
}

// ---------- Statistik-Berechnung ----------
function computeStats() {
  const ps = sortedPlayers();
  const st = {};
  ps.forEach(p => { st[p.id] = { ...p, pts: 0, exact: 0, win: 0, tipped: 0, judged: 0, under: 0, perRound: {} }; });
  const rounds = sortedRounds();
  const scoredRounds = [];
  let best = null;

  for (const r of rounds) {
    let any = false;
    for (const m of r.matches || []) {
      for (const p of ps) if (pick(r.id, p.id, m.id)) st[p.id].tipped++;
      if (!m.result) continue;
      any = true;
      const res = parseRes(m.result);
      const tippers = ps.filter(p => pick(r.id, p.id, m.id));
      const winPickers = tippers.filter(p => parseRes(pick(r.id, p.id, m.id)).w === res.w).length;
      for (const p of tippers) {
        const s = st[p.id];
        const pt = points(pick(r.id, p.id, m.id), m.result);
        s.judged++;
        s.pts += pt;
        s.perRound[r.id] = (s.perRound[r.id] || 0) + pt;
        if (pt === POINTS_EXACT) s.exact++;
        if (pt > 0) s.win++;
        if (pt > 0 && tippers.length >= 3 && winPickers / tippers.length <= 1 / 3) s.under++;
      }
    }
    if (any) {
      scoredRounds.push(r);
      for (const p of ps) {
        const v = st[p.id].perRound[r.id] || 0;
        if (v > 0 && (!best || v > best.pts)) best = { name: p.name, round: r.name, pts: v };
      }
    }
  }
  const list = Object.values(st).sort((a, b) => b.pts - a.pts || b.exact - a.exact || a.name.localeCompare(b.name, 'de'));
  list.forEach((s, i) => {
    const prev = list[i - 1];
    s.place = i && prev.pts === s.pts && prev.exact === s.exact ? prev.place : i + 1;
    s.rate = s.judged ? Math.round(100 * s.win / s.judged) : null;
  });
  return { list, scoredRounds, best };
}

// ---------- Ansicht: Rangliste ----------
function viewRangliste() {
  const { list } = computeStats();
  if (!list.length) return `<section class="card empty"><h2>Noch niemand dabei</h2><p class="muted">Trag dich unter <a href="#tippen">Tippen</a> ein.</p></section>`;
  const medal = p => ({ 1: '🥇', 2: '🥈', 3: '🥉' }[p] || p + '.');
  return `
  <section class="card">
    <h2>Rangliste</h2>
    <div class="tablewrap"><table class="table">
      <thead><tr><th>#</th><th>Name</th><th class="num">Punkte</th><th class="num" title="exaktes Satzergebnis">Volltreffer</th><th class="num" title="richtiger Sieger">Richtig</th><th class="num">Quote</th></tr></thead>
      <tbody>${list.map(s => `
        <tr class="${s.id === me ? 'me' : ''}">
          <td class="place">${s.pts || s.judged ? medal(s.place) : '–'}</td>
          <td>${esc(s.name)}</td>
          <td class="num big">${s.pts}</td>
          <td class="num">${s.exact}</td>
          <td class="num">${s.win}/${s.judged}</td>
          <td class="num">${s.rate === null ? '–' : s.rate + '%'}</td>
        </tr>`).join('')}</tbody>
    </table></div>
  </section>
  ${rulesBox()}`;
}

// ---------- Ansicht: Statistik ----------
function viewStatistik() {
  const { list, scoredRounds, best } = computeStats();
  if (!scoredRounds.length) {
    return `<section class="card empty"><h2>Noch keine Statistik</h2><p class="muted">Sobald die ersten Ergebnisse eingetragen sind, siehst du hier Verlauf, Punkte pro Runde und mehr.</p></section>`;
  }
  const color = {};
  sortedPlayers().forEach((p, i) => { color[p.id] = COLORS[i % COLORS.length]; });

  const top = (key, label, unit = '') => {
    const max = Math.max(...list.map(s => s[key] || 0));
    if (!max) return '';
    const who = list.filter(s => s[key] === max).map(s => esc(s.name)).join(', ');
    return `<div class="fact"><div class="fact-k">${label}</div><div class="fact-v">${who}</div><div class="muted small">${max}${unit}</div></div>`;
  };
  const rated = list.filter(s => s.judged >= 3);
  const bestRate = rated.length ? rated.reduce((a, b) => (b.rate > a.rate ? b : a)) : null;

  return `
  <section class="card">
    <h2>Punkteverlauf</h2>
    ${chart(list, scoredRounds, color)}
    <div class="legend">${list.map(s => `<span><i style="background:${color[s.id]}"></i>${esc(s.name)}</span>`).join('')}</div>
  </section>

  <section class="facts">
    ${top('pts', '👑 Spitzenreiter', ' Punkte')}
    ${top('exact', '🎯 Volltreffer-König', ' exakte Ergebnisse')}
    ${top('under', '🔮 Außenseiter-Riecher', ' Treffer, die kaum einer hatte')}
    ${best ? `<div class="fact"><div class="fact-k">🔥 Beste Runde</div><div class="fact-v">${esc(best.name)}</div><div class="muted small">${best.pts} Punkte in ${esc(best.round)}</div></div>` : ''}
    ${bestRate ? `<div class="fact"><div class="fact-k">📈 Beste Trefferquote</div><div class="fact-v">${esc(bestRate.name)}</div><div class="muted small">${bestRate.rate}% richtige Sieger</div></div>` : ''}
    ${top('tipped', '✍️ Fleißigster Tipper', ' Tipps abgegeben')}
  </section>

  <section class="card">
    <h2>Punkte pro Runde</h2>
    <div class="tablewrap"><table class="table">
      <thead><tr><th>Name</th>${scoredRounds.map(r => `<th class="num">${esc(r.name)}</th>`).join('')}<th class="num">Gesamt</th></tr></thead>
      <tbody>${list.map(s => `<tr class="${s.id === me ? 'me' : ''}"><td>${esc(s.name)}</td>${scoredRounds.map(r => {
        const v = s.perRound[r.id] || 0;
        const maxR = Math.max(...list.map(x => x.perRound[r.id] || 0));
        return `<td class="num ${v && v === maxR ? 'hi' : ''}">${v}</td>`;
      }).join('')}<td class="num big">${s.pts}</td></tr>`).join('')}</tbody>
    </table></div>
  </section>`;
}

function chart(list, rounds, color) {
  const W = 640, H = 260, L = 34, R = 12, T = 12, B = 40;
  const n = rounds.length;
  const series = list.map(s => {
    let acc = 0;
    return { s, pts: [0, ...rounds.map(r => (acc += s.perRound[r.id] || 0))] };
  });
  const max = Math.max(1, ...series.flatMap(x => x.pts));
  const x = i => L + (W - L - R) * (n ? i / n : 0);
  const y = v => T + (H - T - B) * (1 - v / max);
  const step = Math.max(1, Math.ceil(max / 5));
  let grid = '';
  for (let v = 0; v <= max; v += step) {
    grid += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" class="gl"/><text x="${L - 6}" y="${y(v) + 4}" class="ax" text-anchor="end">${v}</text>`;
  }
  const labels = ['Start', ...rounds.map(r => r.name)].map((l, i) =>
    `<text x="${x(i)}" y="${H - B + 18}" class="ax" text-anchor="middle">${esc(l.replace('finale', 'f.').replace('. Runde', '. R.'))}</text>`).join('');
  const lines = series.map(({ s, pts }) => `
    <polyline points="${pts.map((v, i) => `${x(i)},${y(v)}`).join(' ')}" fill="none" stroke="${color[s.id]}" stroke-width="2.5" stroke-linejoin="round"/>
    ${pts.map((v, i) => `<circle cx="${x(i)}" cy="${y(v)}" r="3.5" fill="${color[s.id]}"><title>${esc(s.name)}: ${v}</title></circle>`).join('')}`).join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Punkteverlauf">${grid}${labels}${lines}</svg>`;
}

// ---------- Ansicht: Admin ----------
function viewAdmin() {
  const pin = S.meta.settings?.adminPin;
  if (!pin) {
    return `<section class="card narrow">
      <h2>Admin-Bereich einrichten</h2>
      <p class="muted">Leg eine Admin-PIN fest. Mit ihr kann man Runden, Spiele und Ergebnisse eintragen. Gib sie nur an die Leute weiter, die das machen sollen.</p>
      <form data-form="setpin" class="row"><input name="pin" type="password" minlength="4" placeholder="Neue Admin-PIN" required><button class="btn primary">Festlegen</button></form>
    </section>`;
  }
  if (!adminOk) {
    return `<section class="card narrow">
      <h2>Admin</h2>
      <form data-form="unlock" class="row"><input name="pin" type="password" placeholder="Admin-PIN" required autocomplete="current-password"><button class="btn primary">Entsperren</button></form>
    </section>`;
  }

  const rounds = sortedRounds();
  if (adminRound && !S.rounds[adminRound]) adminRound = null;
  if (!adminRound && rounds.length) adminRound = defaultRound(rounds);
  const r = rounds.find(x => x.id === adminRound);

  return `
  <section class="card">
    <div class="between"><h2>Runden</h2><button class="link" data-act="adminlogout">Admin sperren</button></div>
    ${rounds.length ? `<div class="pills">${rounds.map(x =>
      `<button class="pill ${x.id === adminRound ? 'on' : ''}" data-act="adminround" data-id="${x.id}">${esc(x.name)} <span class="muted">(${(x.matches || []).length})</span></button>`).join('')}</div>`
      : `<p class="muted">Noch keine Runden. Leg am besten gleich alle WM-Runden auf einmal an:</p>
         <button class="btn primary" data-act="createwm">Alle WM-Runden anlegen (1. Runde bis Finale)</button>`}
    <details class="mt"><summary>Eigene Runde anlegen</summary>
      <form data-form="addround" class="grid2 mt">
        <label>Name<input name="name" required placeholder="z. B. 1. Runde"></label>
        <label>Format<select name="sets">${[2, 3, 4, 5, 6, 7].map(k => `<option value="${k}" ${k === 3 ? 'selected' : ''}>${setsLabel(k)}</option>`).join('')}</select></label>
        <button class="btn">Runde anlegen</button>
      </form>
    </details>
  </section>

  ${r ? adminRoundEditor(r) : ''}

  <section class="card">
    <h2>Tipper (${Object.keys(S.players).length})</h2>
    ${sortedPlayers().map(p => `<div class="between line"><span>${esc(p.name)}</span><span>
      <button class="link" data-act="renameplayer" data-id="${p.id}">umbenennen</button>
      <button class="link danger" data-act="delplayer" data-id="${p.id}">löschen</button></span></div>`).join('') || '<p class="muted">Noch niemand.</p>'}
  </section>

  <section class="card">
    <h2>Sonstiges</h2>
    <div class="row wrapbtns">
      <button class="btn" data-act="export">Sicherung herunterladen (JSON)</button>
      <button class="btn" data-act="changepin">Admin-PIN ändern</button>
    </div>
  </section>`;
}

function adminRoundEditor(r) {
  const ms = sortedMatches(r);
  const opts = (() => {
    const n = r.setsToWin, o = [];
    for (let lo = 0; lo < n; lo++) o.push(`${n}:${lo}`);
    for (let lo = n - 1; lo >= 0; lo--) o.push(`${lo}:${n}`);
    return o;
  })();
  return `
  <section class="card">
    <div class="between"><h2>${esc(r.name)}</h2>
      <span><button class="btn small ${r.locked ? 'primary' : ''}" data-act="lockround" data-id="${r.id}">${r.locked ? '🔒 Runde gesperrt' : 'Runde sperren'}</button>
      <button class="btn small danger" data-act="delround" data-id="${r.id}">Runde löschen</button></span></div>

    <form data-form="editround" data-id="${r.id}" class="grid3 mt">
      <label>Name<input name="name" value="${esc(r.name)}" required></label>
      <label>Format<select name="sets">${[2, 3, 4, 5, 6, 7].map(k => `<option value="${k}" ${k === r.setsToWin ? 'selected' : ''}>${setsLabel(k)}</option>`).join('')}</select></label>
      <label>Tippschluss für die ganze Runde (optional)<input name="deadline" type="datetime-local" value="${esc(r.deadline || '')}"></label>
      <button class="btn">Speichern</button>
    </form>

    <details class="mt" ${ms.length ? '' : 'open'}><summary>Spiele hinzufügen</summary>
      <form data-form="bulk" data-id="${r.id}" class="mt">
        <p class="small muted">Ein Spiel pro Zeile. Die Uhrzeit davor ist optional. Ab dann ist das Spiel für Tipps gesperrt.</p>
        <textarea name="lines" rows="6" placeholder="Luke Littler - Michael van Gerwen&#10;14.12. 20:00 Luke Humphries - Gerwyn Price&#10;15.12. 13:30 Stephen Bunting vs Rob Cross"></textarea>
        <button class="btn primary">Spiele hinzufügen</button>
      </form>
    </details>

    <div class="mt">${ms.map(m => `
      <div class="amatch ${m.result ? 'hasres' : ''}">
        <div class="between">
          <b>${esc(m.p1)} <span class="muted">vs</span> ${esc(m.p2)}</b>
          <span>
            <button class="link" data-act="swapmatch" data-rid="${r.id}" data-mid="${m.id}" title="Spieler tauschen">⇄</button>
            <button class="link danger" data-act="delmatch" data-rid="${r.id}" data-mid="${m.id}">löschen</button>
          </span>
        </div>
        <div class="row small mt-s">
          <label class="inline">Beginn <input type="datetime-local" value="${esc(m.start || '')}" data-change="matchstart" data-rid="${r.id}" data-mid="${m.id}"></label>
          <label class="inline"><input type="checkbox" ${m.locked ? 'checked' : ''} data-change="matchlock" data-rid="${r.id}" data-mid="${m.id}"> Tipps sperren</label>
          <span class="muted">${Object.keys(S.players).filter(pid => pick(r.id, pid, m.id)).length} Tipps</span>
        </div>
        <div class="resbtns mt-s"><span class="small muted">Ergebnis (${esc(m.p1)} : ${esc(m.p2)})</span>
          ${opts.map(o => `<button class="sbtn ${m.result === o ? 'on' : ''}" data-act="setresult" data-rid="${r.id}" data-mid="${m.id}" data-val="${o}">${o}</button>`).join('')}
          ${m.result ? `<button class="link" data-act="clearresult" data-rid="${r.id}" data-mid="${m.id}">Ergebnis löschen</button>` : ''}
        </div>
      </div>`).join('') || '<p class="muted">Noch keine Spiele in dieser Runde.</p>'}</div>
  </section>`;
}

// Zeilen wie "14.12. 20:00 A - B" oder "A vs B" auslesen
function parseLines(text) {
  const ok = [], bad = [];
  const now = new Date();
  for (const raw of text.split('\n')) {
    let l = raw.trim();
    if (!l) continue;
    let start = '';
    const dm = l.match(/^(\d{1,2})\.(\d{1,2})\.(\d{2,4})?\s*,?\s*(\d{1,2})[:.](\d{2})(?:\s*Uhr)?\s*[|;,:]?\s*/i);
    if (dm) {
      const [, d, mo, yy, h, mi] = dm;
      let y = yy ? (yy.length === 2 ? 2000 + +yy : +yy) : now.getFullYear();
      if (!yy && +mo < now.getMonth() + 1 - 5) y++; // z. B. Januar, wenn jetzt Dezember ist
      start = `${y}-${pad(mo)}-${pad(d)}T${pad(h)}:${mi}`;
      l = l.slice(dm[0].length);
    }
    const parts = l.split(/\s+(?:-|–|—|vs\.?|v\.?|gegen)\s+/i);
    if (parts.length === 2 && parts[0].trim() && parts[1].trim()) {
      ok.push({ id: uid(), p1: parts[0].trim(), p2: parts[1].trim(), start, result: null, locked: false });
    } else bad.push(raw.trim());
  }
  return { ok, bad };
}

const updMatches = (rid, fn) => {
  const ms = structuredClone(S.rounds[rid].matches || []);
  fn(ms);
  return store.set('rounds', rid, { matches: ms });
};
const findMatch = (ms, mid) => ms.find(m => m.id === mid);

// ---------- Aktionen ----------
const actions = {
  login: el => { me = el.dataset.id; localStorage.setItem('dwm_me', me); selRound = null; render(); },
  logout: () => { me = null; localStorage.removeItem('dwm_me'); location.hash = '#tippen'; render(); },
  selround: el => { selRound = el.dataset.id; keepShown.clear(); render(); },
  tipfilter: el => { tipFilter = el.dataset.id; localStorage.setItem('dwm_filter', tipFilter); keepShown.clear(); render(); },
  tipsort: () => { tipSort = tipSort === 'neu' ? 'zeit' : 'neu'; localStorage.setItem('dwm_sort', tipSort); render(); },
  bracketsec: el => { bracketSec = +el.dataset.id; render(); },
  gotoround: el => {
    selRound = el.dataset.id;
    focusMatch = el.dataset.mid || null;
    keepShown.clear();
    if (focusMatch) keepShown.add(focusMatch); // auch sichtbar, wenn ein Filter es sonst ausblenden würde
    if (location.hash === '#tippen') render(); else location.hash = '#tippen'; // Hash-Wechsel zeichnet neu
  },
  adminround: el => { adminRound = el.dataset.id; render(); },
  async tip(el) {
    const { rid, mid, val } = el.dataset;
    const r = S.rounds[rid], m = findMatch(r.matches || [], mid);
    if (!m || isLocked(r, m)) { toast('Das Spiel ist schon gesperrt.'); render(); return; }
    keepShown.add(mid); // bleibt sichtbar, damit man den Tipp noch ändern kann
    await store.set('tips', `${rid}_${me}`, { roundId: rid, playerId: me, picks: { [mid]: val } });
    toast('Tipp gespeichert ✓');
  },
  adminlogout: () => { adminOk = false; sessionStorage.removeItem('dwm_admin'); render(); },
  async createwm() {
    const base = Math.max(0, ...Object.values(S.rounds).map(r => r.order ?? 0));
    for (const [i, [name, sets]] of WM_ROUNDS.entries()) {
      await store.set('rounds', uid(), { name, setsToWin: sets, order: base + i + 1, matches: [], locked: false, deadline: '' }, false);
    }
    toast('WM-Runden angelegt');
  },
  async lockround(el) {
    const r = S.rounds[el.dataset.id];
    await store.set('rounds', el.dataset.id, { locked: !r.locked });
  },
  async delround(el) {
    const r = S.rounds[el.dataset.id];
    if (!confirm(`Runde "${r.name}" mit allen Spielen und Tipps wirklich löschen?`)) return;
    await store.remove('rounds', el.dataset.id);
    for (const id of Object.keys(S.tips)) if (S.tips[id].roundId === el.dataset.id) await store.remove('tips', id);
    toast('Runde gelöscht');
  },
  async swapmatch(el) {
    await updMatches(el.dataset.rid, ms => {
      const m = findMatch(ms, el.dataset.mid);
      [m.p1, m.p2] = [m.p2, m.p1];
      if (m.result) m.result = m.result.split(':').reverse().join(':');
    });
    toast('Getauscht (bereits abgegebene Tipps bleiben, wie sie sind)');
  },
  async delmatch(el) {
    const m = findMatch(S.rounds[el.dataset.rid].matches, el.dataset.mid);
    if (!confirm(`Spiel ${m.p1} vs ${m.p2} löschen?`)) return;
    await updMatches(el.dataset.rid, ms => ms.splice(ms.findIndex(x => x.id === el.dataset.mid), 1));
  },
  async setresult(el) {
    await updMatches(el.dataset.rid, ms => { findMatch(ms, el.dataset.mid).result = el.dataset.val; });
    toast('Ergebnis gespeichert');
  },
  async clearresult(el) {
    await updMatches(el.dataset.rid, ms => { findMatch(ms, el.dataset.mid).result = null; });
  },
  async renameplayer(el) {
    const p = S.players[el.dataset.id];
    const name = prompt('Neuer Name:', p.name)?.trim();
    if (!name || name === p.name) return;
    if (nameTaken(name, el.dataset.id)) return alert('Den Namen gibt es schon.');
    await store.set('players', el.dataset.id, { name });
  },
  async delplayer(el) {
    const p = S.players[el.dataset.id];
    if (!confirm(`${p.name} und alle Tipps von ${p.name} löschen?`)) return;
    await store.remove('players', el.dataset.id);
    for (const id of Object.keys(S.tips)) if (S.tips[id].playerId === el.dataset.id) await store.remove('tips', id);
  },
  export() {
    const blob = new Blob([JSON.stringify(S, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `dart-wm-tippspiel-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
  },
  async changepin() {
    const pin = prompt('Neue Admin-PIN (mind. 4 Zeichen):')?.trim();
    if (!pin) return;
    if (pin.length < 4) return alert('Mindestens 4 Zeichen.');
    await store.set('meta', 'settings', { adminPin: pin });
    toast('PIN geändert');
  },
};

const nameTaken = (name, exceptId) => Object.entries(S.players)
  .some(([id, p]) => id !== exceptId && p.name.toLowerCase() === name.toLowerCase());

const forms = {
  async join(f) {
    const name = f.name.value.trim().replace(/\s+/g, ' ');
    if (!name) return;
    const existing = Object.entries(S.players).find(([, p]) => p.name.toLowerCase() === name.toLowerCase());
    if (existing) {
      if (!confirm(`"${existing[1].name}" gibt es schon. Bist du das?`)) return;
      me = existing[0];
    } else {
      me = uid();
      await store.set('players', me, { name, joined: new Date().toISOString() }, false);
    }
    localStorage.setItem('dwm_me', me);
    toast(`Willkommen, ${name}!`);
    render();
  },
  async setpin(f) {
    await store.set('meta', 'settings', { adminPin: f.pin.value.trim() });
    adminOk = true; sessionStorage.setItem('dwm_admin', '1');
    toast('Admin-PIN gespeichert');
    render();
  },
  unlock(f) {
    if (f.pin.value.trim() === S.meta.settings?.adminPin) {
      adminOk = true; sessionStorage.setItem('dwm_admin', '1'); render();
    } else toast('Falsche PIN');
  },
  async addround(f) {
    const order = Math.max(0, ...Object.values(S.rounds).map(r => r.order ?? 0)) + 1;
    const id = uid();
    await store.set('rounds', id, { name: f.name.value.trim(), setsToWin: +f.sets.value, order, matches: [], locked: false, deadline: '' }, false);
    adminRound = id;
    toast('Runde angelegt');
  },
  async editround(f) {
    await store.set('rounds', f.dataset.id, { name: f.name.value.trim(), setsToWin: +f.sets.value, deadline: f.deadline.value || '' });
    toast('Gespeichert');
  },
  async bulk(f) {
    const { ok, bad } = parseLines(f.lines.value);
    if (ok.length) await updMatches(f.dataset.id, ms => ms.push(...ok));
    if (bad.length) alert(`Diese Zeilen konnte ich nicht lesen (Format: "Spieler A - Spieler B"):\n\n${bad.join('\n')}`);
    else toast(`${ok.length} Spiele hinzugefügt`);
  },
};

const changes = {
  async matchstart(el) {
    await updMatches(el.dataset.rid, ms => { findMatch(ms, el.dataset.mid).start = el.value || ''; });
    toast('Beginn gespeichert');
  },
  async matchlock(el) {
    await updMatches(el.dataset.rid, ms => { findMatch(ms, el.dataset.mid).locked = el.checked; });
  },
};

// ---------- Events ----------
$app.addEventListener('click', e => {
  const cup = e.target.closest('[data-cup]');
  if (cup) { e.preventDefault(); run(() => cupClick(cup)); return; }
  const el = e.target.closest('[data-act]');
  if (el && actions[el.dataset.act]) { e.preventDefault(); run(() => actions[el.dataset.act](el)); }
});
document.getElementById('userbox').addEventListener('click', e => {
  const el = e.target.closest('[data-act]');
  if (el && actions[el.dataset.act]) run(() => actions[el.dataset.act](el));
});
$app.addEventListener('submit', e => {
  const cf = e.target.closest('form[data-cup-form]');
  if (cf) { e.preventDefault(); document.activeElement?.blur(); run(() => cupForm(cf)); return; }
  const f = e.target.closest('form[data-form]');
  if (!f) return;
  e.preventDefault();
  document.activeElement?.blur();
  run(() => forms[f.dataset.form](f));
});
$app.addEventListener('change', e => {
  const ce = e.target.closest('[data-cup-set]');
  if (ce) { run(() => cupChange(ce)); return; }
  const el = e.target.closest('[data-change]');
  if (el) run(() => changes[el.dataset.change](el));
});
$app.addEventListener('focusout', () => {
  setTimeout(() => { if (pendingRender) render(); }, 250);
});
window.addEventListener('hashchange', render);
// Sperrzeiten laufen ab, also jede Minute neu zeichnen
setInterval(render, 60_000);

async function run(fn) {
  try { await fn(); }
  catch (err) { console.error(err); toast('Fehler: ' + (err.message || err)); }
}

const gameCtx = {
  players: () => sortedPlayers().map(p => p.name),
  me: () => (me && S.players[me]?.name) || null,
  store: () => store,
  meta: () => S.meta,
  ready: () => ready,
  toast,
};

const cupCtx = () => ({
  T: S.meta.cup || null, meta: S.meta, store, admin: adminOk, tippId: me, tippName: (me && S.players[me]?.name) || '',
  toast, render, gameCtx,
});

// Easter Egg: 5× schnell aufs Logo tippen -> Prost! 🍻
let logoTaps = [];
document.querySelector('.logo')?.addEventListener('click', () => {
  const now = Date.now();
  logoTaps = [...logoTaps.filter(t => now - t < 2500), now];
  if (logoTaps.length < 5) return;
  logoTaps = [];
  toast('Prost! 🍻');
  for (let i = 0; i < 28; i++) {
    const e = document.createElement('span');
    e.className = 'rain';
    e.textContent = ['🍺', '🍻', '🎯', '🥨', '🎯', '6️⃣7️⃣'][i % 6];
    e.style.left = Math.random() * 100 + 'vw';
    e.style.animationDelay = Math.random() * 0.9 + 's';
    e.style.fontSize = 18 + Math.random() * 18 + 'px';
    document.body.appendChild(e);
    setTimeout(() => e.remove(), 3500);
  }
});

// ---------- Start ----------
render();
try {
  store = await createStore(
    data => { S = data; ready = true; loadError = null; render(); },
    err => { console.error(err); loadError = err.message; render(); }
  );
  render();
  // Ergebnisse von Wikipedia holen (nur mit echter Datenbank, nicht im Demo-Modus)
  if (store.mode === 'firebase') import('./ergebnisse.js?v=11').then(m => m.startAutoSync()).catch(e => console.info('[Ergebnisse]', e.message));
} catch (err) {
  console.error(err);
  loadError = 'Konnte die Datenbank nicht laden: ' + err.message;
  render();
}
