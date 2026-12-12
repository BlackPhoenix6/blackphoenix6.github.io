// Dart-Cup: unser eigenes Turnier im Minispiel.
//
// Ablauf: Anmeldung (offen, bis der Admin startet) -> Auslosung in Gruppen (jeder gegen jeden)
// -> K.-o.-Runden bis zum Finale.
// Gespielt wird entweder live (beide gleichzeitig online) oder zeitversetzt: Jeder wirft seine
// Partie allein, wann er Zeit hat, und wer weniger Darts zum Finish braucht, gewinnt.
//
// Alles steht im Dokument meta/cup. Tabellen, Bracket, Fristen und Sieger werden daraus bei jedem
// Anzeigen neu berechnet. Deshalb muss niemand "die nächste Runde anlegen": Sobald zwei Gegner
// feststehen, ist ihr Spiel freigeschaltet.
import { cupSolo, cupLive } from './game.js?v=11';

const DAY = 86400000;
const ROOM_TTL = 3 * 3600 * 1000;
const DEFAULTS = { mode: '501', doubleOut: true, level: 'normal', groups: 0, advance: 0, groupDays: 5, koDays: 3 };
const LEVEL_LABEL = { profi: 'Profi', normal: 'Normal', kneipe: 'Kneipe 🍺' };
const GL = 'ABCDEFGHIJKLMNOP';
const HOW = {
  live: '🌐 live gespielt', darts: 'weniger Darts gewinnt', best: 'gleich viele Darts: höhere beste Aufnahme gewinnt',
  los: '🎲 per Los entschieden', frist: '⏰ Frist verpasst: kampflos', aufgabe: 'aufgegeben', freilos: 'Freilos', admin: 'vom Admin entschieden',
};

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-3);
function hash(s) {
  let h = 2166136261;
  for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
const endOfDay = ts => { const d = new Date(ts); d.setHours(23, 59, 59, 0); return d.getTime(); };
const fmtDl = ts => new Date(ts).toLocaleString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
function timeLeft(ts, now) {
  const d = ts - now;
  if (d <= 0) return 'abgelaufen';
  const h = Math.floor(d / 3600000);
  if (h >= 48) return `noch ${Math.floor(h / 24)} Tage`;
  if (h >= 1) return `noch ${h} Std.`;
  return `noch ${Math.max(1, Math.round(d / 60000))} Min.`;
}
const avgOf = x => x.darts ? x.scored / x.darts * 3 : 0;
const roundName = players => ({ 2: 'Finale', 4: 'Halbfinale', 8: 'Viertelfinale', 16: 'Achtelfinale' }[players] || `Runde der letzten ${players}`);
const modeLabel = s => `${s.mode}${s.doubleOut ? ' Double-Out' : ''} · Treffsicherheit ${LEVEL_LABEL[s.level] || s.level}`;

export const signupList = t => Object.entries(t?.signups || {}).filter(([, s]) => s && s.name)
  .map(([id, s]) => ({ id, ...s })).sort((a, b) => a.ts - b.ts);

// Wie viele Gruppen, wie viele kommen weiter?  0 = automatisch
export function plan(n, s) {
  let groups = s.groups || Math.max(1, Math.round(n / 4));
  groups = Math.max(1, Math.min(groups, Math.floor(n / 2) || 1));
  const minSize = Math.floor(n / groups);
  let advance = s.advance || (groups === 1 ? (n >= 4 ? 4 : 2) : 2);
  advance = Math.max(groups === 1 ? 2 : 1, Math.min(advance, minSize));
  const Q = groups * advance;
  let size = 2;
  while (size < Q) size *= 2;
  const sizes = Array.from({ length: groups }, (_, i) => Math.floor(n / groups) + (i < n % groups ? 1 : 0));
  return { groups, advance, Q, size, sizes };
}

// Setzliste fürs Bracket: 1 gegen 8, 4 gegen 5, … (die Besten treffen erst spät aufeinander)
function seedOrder(n) {
  let o = [1];
  while (o.length < n) { const m = o.length * 2; o = o.flatMap(s => [s, m + 1 - s]); }
  return o;
}

// ---------- Alles aus den gespeicherten Daten berechnen ----------
export function compute(t, now = Date.now()) {
  const D = t?.draw;
  if (!D || !Array.isArray(D.groups)) return null;
  // Gruppen sind als {0: id, 1: id, …} gespeichert (Firestore erlaubt keine Listen in Listen)
  const G = D.groups.map(g => Array.isArray(g) ? g : Object.keys(g || {}).sort((x, y) => x - y).map(k => g[k]));
  const s = { ...DEFAULTS, ...(t.settings || {}) };
  const res = t.res || {}, out = t.out || {}, sub = t.sub || {}, ext = t.ext || {};
  // Wer spielt auf diesem Platz? (Nachrücker ersetzen Leute, die nicht mehr mitmachen)
  const who = id => { let x = id, i = 0; while (x && sub[x] && i++ < 20) x = sub[x]; return x; };
  const name = id => id ? (t.signups?.[who(id)]?.name || '?') : '';
  const los = id => (hash(D.seed + id) & 1) ? 'a' : 'b';
  // Zahlen eines Spielers in einem fertigen Spiel (für den Schnitt)
  const statOf = (m, side) => {
    const r = m.r;
    if (r.live?.winner) return r.live[side] || null;
    return r.a?.done && r.b?.done ? r[side] : null;
  };

  function ev(m) {
    const r = res[m.id] || {};
    const o = { ...m, r, winner: null, decided: false, how: '', at: 0 };
    const fin = (winner, how, at) => Object.assign(o, { winner, how, at, decided: true });
    if (!m.ready) return o; // Gegner stehen noch nicht fest
    if (!m.a || !m.b) return fin(m.a ? 'a' : m.b ? 'b' : null, 'freilos', m.start);
    if (r.admin === 'a' || r.admin === 'b') return fin(r.admin, 'admin', Math.max(m.start, r.adminTs || 0));
    if (r.live?.winner === 'a' || r.live?.winner === 'b') return fin(r.live.winner, 'live', r.live.ts || m.start);
    const A = !!r.a?.done, B = !!r.b?.done;
    if (A && B) {
      const at = Math.max(r.a.ts || 0, r.b.ts || 0, m.start);
      if (r.a.darts !== r.b.darts) return fin(r.a.darts < r.b.darts ? 'a' : 'b', 'darts', at);
      if ((r.a.best || 0) !== (r.b.best || 0)) return fin(r.a.best > r.b.best ? 'a' : 'b', 'best', at);
      return fin(los(m.id), 'los', at);
    }
    const oa = out[who(m.a)], ob = out[who(m.b)];
    if (oa || ob) return fin(oa && ob ? los(m.id) : oa ? 'b' : 'a', 'aufgabe', Math.max(m.start, Math.min(oa || Infinity, ob || Infinity)));
    if (now > m.deadline) return fin(A ? 'a' : B ? 'b' : los(m.id), A || B ? 'frist' : 'los', m.deadline);
    return o;
  }

  // Gruppenphase
  const gDeadline = endOfDay(D.start + s.groupDays * DAY) + (ext.g || 0);
  const groups = G.map((ids, gi) => {
    const ms = [];
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
      ms.push(ev({ id: `g${gi}-${i}-${j}`, stage: 'g', gi, a: ids[i], b: ids[j], ready: true, start: D.start, deadline: gDeadline }));
    }
    const rows = ids.map(id => ({ id, p: 0, w: 0, l: 0, darts: 0, scored: 0 }));
    const R = Object.fromEntries(rows.map(x => [x.id, x]));
    for (const m of ms) {
      if (!m.decided || !m.winner) continue;
      const win = m.winner, lose = win === 'a' ? 'b' : 'a';
      R[m.a].p++; R[m.b].p++; R[m[win]].w++; R[m[lose]].l++;
      for (const side of ['a', 'b']) {
        const x = statOf(m, side);
        if (x) { R[m[side]].darts += x.darts || 0; R[m[side]].scored += x.scored || 0; }
      }
    }
    rows.sort((x, y) => y.w - x.w || avgOf(y) - avgOf(x) || hash(D.seed + y.id) - hash(D.seed + x.id));
    return { gi, label: GL[gi], ids, ms, rows, done: ms.every(m => m.decided) };
  });
  const groupsDone = groups.every(g => g.done);
  const labels = {};
  groups.forEach(g => g.rows.forEach((r, k) => { if (groupsDone) labels[r.id] = g.label + (k + 1); }));

  // K.-o.-Phase: startet, sobald alle Gruppenspiele entschieden sind
  const rounds = [];
  let champion;
  if (groupsDone) {
    const groupEnd = Math.max(D.start, ...groups.flatMap(g => g.ms.map(m => m.at)));
    const quals = [];
    for (let k = 0; k < D.advance; k++) {
      const tier = groups.filter(g => g.rows[k]).map(g => ({ id: g.rows[k].id, gi: g.gi, row: g.rows[k] }));
      tier.sort((x, y) => y.row.w - x.row.w || avgOf(y.row) - avgOf(x.row));
      quals.push(...tier);
    }
    let size = 2;
    while (size < quals.length) size *= 2;
    const order = seedOrder(size);
    const pairs = [];
    for (let i = 0; i < size; i += 2) pairs.push([quals[order[i] - 1] || null, quals[order[i + 1] - 1] || null]);
    // in der ersten K.-o.-Runde nicht gleich wieder gegen jemanden aus der eigenen Gruppe
    for (let i = 0; i < pairs.length; i++) {
      const [x, y] = pairs[i];
      if (!x || !y || x.gi !== y.gi) continue;
      for (let j = 0; j < pairs.length; j++) {
        const [x2, y2] = pairs[j];
        if (j !== i && y2 && y2.gi !== x.gi && (!x2 || x2.gi !== y.gi)) { pairs[i][1] = y2; pairs[j][1] = y; break; }
      }
    }
    let prev = null;
    for (let r = 0, n = size / 2; n >= 1; r++, n /= 2) {
      const ms = [];
      for (let pos = 0; pos < n; pos++) {
        let a, b, ready, start;
        if (r === 0) { a = pairs[pos][0]?.id || null; b = pairs[pos][1]?.id || null; ready = true; start = groupEnd; }
        else {
          const f1 = prev[pos * 2], f2 = prev[pos * 2 + 1];
          a = f1.decided ? (f1.winner ? f1[f1.winner] : null) : undefined;
          b = f2.decided ? (f2.winner ? f2[f2.winner] : null) : undefined;
          ready = f1.decided && f2.decided;
          start = Math.max(f1.at, f2.at);
        }
        const deadline = endOfDay(start + s.koDays * DAY) + (ext['k' + r] || 0);
        ms.push(ev({ id: `k${r}-${pos}`, stage: 'k', rd: r, pos, a, b, ready, start, deadline }));
      }
      rounds.push({ r, name: roundName(n * 2), ms });
      prev = ms;
    }
    const fin = rounds[rounds.length - 1].ms[0];
    if (fin.decided) champion = fin.winner ? fin[fin.winner] : null;
  }
  const all = [...groups.flatMap(g => g.ms), ...rounds.flatMap(r => r.ms)];
  const phase = !groupsDone ? 'gruppen' : champion !== undefined ? 'fertig' : 'ko';
  return { s, D, G, groups, gDeadline, groupsDone, rounds, champion, all, phase, labels, who, name };
}

// ---------- Anzeige ----------
let C = null; // Verbindung zur Website (Daten, Datenbank, Toast …), kommt bei jedem Zeichnen neu

const T = () => C.T || {};
const settings = () => ({ ...DEFAULTS, ...(T().settings || {}) });
function mySid() {
  const list = signupList(T());
  const saved = localStorage.getItem('dwm_cup_me');
  if (saved && list.some(x => x.id === saved)) return saved;
  const byPid = C.tippId && list.find(x => x.pid === C.tippId);
  return byPid ? byPid.id : null;
}
function liveRoom(mid) {
  const now = Date.now();
  return Object.entries(C.meta || {}).map(([id, r]) => id.startsWith('game_') && r?.cup?.mid === mid && now - (r.updated || 0) < ROOM_TTL && r.status !== 'over' ? r : null)
    .find(Boolean) || null;
}
const save = val => C.store.set('meta', 'cup', val);

// Offene Spiele der Person an diesem Gerät (für die Zahl am Reiter)
export function cupOpenCount(c) {
  C = c;
  const me = mySid();
  const X = me && compute(T());
  if (!X) return 0;
  return X.all.filter(m => m.ready && !m.decided && [X.who(m.a), X.who(m.b)].includes(me)
    && !m.r[X.who(m.a) === me ? 'a' : 'b']?.done).length;
}

export function cupView(c) {
  C = c;
  const t = T();
  const X = compute(t);
  const me = mySid();
  let html = headCard(X);
  if (!X) html += signupCard(me) + (C.admin ? adminSetup() : adminHint());
  else {
    if (X.phase === 'fertig') html += champCard(X);
    html += statusCard(X, me);
    if (me && X.G.flat().some(id => X.who(id) === me)) html += myCard(X, me);
    else html += whoCard(X, me);
    if (X.groupsDone) html += bracketCard(X, me);
    html += X.groups.map(g => groupCard(g, X, me)).join('');
    html += waitCard(X, me);
    if (C.admin) html += adminRunning(X);
  }
  return html;
}

function headCard(X) {
  const s = X ? X.s : settings();
  return `<section class="card">
    <h2>🏆 Dart-Cup</h2>
    <p class="muted">Unser eigenes Turnier im Minispiel: erst Gruppen (jeder gegen jeden), dann K.-o.-Runden bis zum Finale.
      Gespielt wird ${esc(modeLabel(s))}.</p>
    <details class="mt-s"><summary>So funktioniert's</summary>
      <ul class="cup-rules small">
        <li><b>Live:</b> Habt ihr beide gleichzeitig Zeit, spielt ihr live gegeneinander, jeder am eigenen Handy. Wer zuerst auf 0 kommt, gewinnt.</li>
        <li><b>Allein (zeitversetzt):</b> Sonst wirft jeder seine Partie, wann er Zeit hat. <b>Wer weniger Darts bis zum Finish braucht, gewinnt.</b>
          Das Ergebnis bleibt verdeckt, bis beide gespielt haben. Bei Gleichstand gewinnt die höhere beste Aufnahme, dann das Los.</li>
        <li>Eine Allein-Partie zählt ab dem ersten Dart. Nach jedem Dart wird gespeichert: Du kannst pausieren und später weitermachen, auch an einem anderen Gerät.</li>
        <li><b>Fristen:</b> Die Gruppenphase dauert ${s.groupDays} Tage, jedes K.-o.-Spiel ${s.koDays} Tage (jeweils bis 23:59 Uhr).
          Ein K.-o.-Spiel ist freigeschaltet, sobald beide Gegner feststehen. Niemand muss auf die ganze Runde warten.</li>
        <li><b>Frist verpasst?</b> Wer fertig gespielt hat, gewinnt kampflos. Hat keiner fertig gespielt, entscheidet das Los 🎲.</li>
        <li><b>Gruppen:</b> Platzierung nach Siegen, bei Gleichstand nach Schnitt (Ø pro 3 Darts). Die Besten jeder Gruppe kommen ins Bracket.</li>
        <li><b>Später dazugekommen?</b> Nach dem Start landet man auf der Nachrückerliste und kann für jemanden einspringen, der nicht mehr mitmacht.</li>
      </ul>
    </details>
  </section>`;
}

function signupCard(me) {
  const list = signupList(T());
  const mine = list.find(x => x.id === me);
  return `<section class="card">
    <div class="between"><h3>Anmeldung <span class="tag open">offen</span></h3><span class="muted small">${list.length} dabei</span></div>
    ${mine
      ? `<p>Du bist angemeldet als <b>${esc(mine.name)}</b> ✓ <button class="link" data-cup="signoff">abmelden</button></p>`
      : `<form class="row mt-s" data-cup-form="signup">
          <input name="name" maxlength="30" placeholder="Dein Name" value="${esc(C.tippName || '')}" autocomplete="off" required>
          <button class="btn primary" type="submit">Anmelden</button>
        </form>`}
    ${list.length ? `<ol class="cup-list">${list.map(x => `<li>${esc(x.name)}${x.id === me ? ' <span class="muted small">(du)</span>' : ''}
        ${!me ? `<button class="link small" data-cup="iam" data-v="${x.id}">das bin ich</button>` : ''}
        ${C.admin ? `<button class="link small danger-t" data-cup="remove" data-v="${x.id}" title="entfernen">✕</button>` : ''}</li>`).join('')}</ol>`
      : '<p class="muted small mt-s">Noch niemand angemeldet. Sei die oder der Erste!</p>'}
    <p class="muted small">Die Anmeldung bleibt offen, bis der Admin das Turnier startet. Dann werden die Gruppen ausgelost.</p>
  </section>`;
}

function adminHint() {
  return `<p class="muted small center">Starten kann, wer im <a href="#admin">Admin-Bereich</a> entsperrt ist.</p>`;
}

function adminSetup() {
  const s = settings();
  const n = signupList(T()).length;
  const P = plan(n, s);
  const sel = (key, opts, cur) => `<select data-cup-set="${key}">${opts.map(([v, l]) => `<option value="${v}" ${String(cur) === String(v) ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
  const days = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => [a + i, `${a + i} ${a + i === 1 ? 'Tag' : 'Tage'}`]);
  const maxG = Math.max(1, Math.floor(n / 2));
  const perGroup = P.sizes.length ? Math.min(...P.sizes) : 0;
  const ko = n >= 3 ? `${P.Q} kommen weiter → K.-o. ab ${roundName(P.size)}${P.size > P.Q ? ` (${P.size - P.Q} Freilos${P.size - P.Q > 1 ? 'e' : ''})` : ''}` : '';
  return `<section class="card">
    <h3>⚙️ Turnier einrichten <span class="muted small">(Admin)</span></h3>
    <div class="cup-grid mt-s">
      <label>Spielmodus ${sel('mode', [['501', '501'], ['301', '301']], s.mode)}</label>
      <label>Treffsicherheit ${sel('level', Object.entries(LEVEL_LABEL), s.level)}</label>
      <label>Gruppen ${sel('groups', [[0, `Automatisch (${P.groups})`], ...Array.from({ length: Math.min(8, maxG) }, (_, i) => [i + 1, String(i + 1)])], s.groups)}</label>
      <label>Weiter pro Gruppe ${sel('advance', [[0, `Automatisch (${P.advance})`], [1, '1'], [2, '2'], [3, '3'], [4, '4']], s.advance)}</label>
      <label>Frist Gruppenphase ${sel('groupDays', days(1, 14), s.groupDays)}</label>
      <label>Frist pro K.-o.-Spiel ${sel('koDays', days(1, 7), s.koDays)}</label>
    </div>
    <label class="g-check"><input type="checkbox" data-cup-set="doubleOut" ${s.doubleOut ? 'checked' : ''}> Double-Out (letzter Dart muss ein Doppel sein)</label>
    <p class="small mt">${n >= 3
      ? `<b>Vorschau:</b> ${n} Leute → ${P.groups} ${P.groups === 1 ? 'Gruppe' : 'Gruppen'} (${P.sizes.join(', ')}), jeder spielt ${perGroup - 1}${P.sizes.some(x => x !== perGroup) ? '–' + (Math.max(...P.sizes) - 1) : ''} Gruppenspiele · ${ko}`
      : '<span class="muted">Ab 3 Anmeldungen kann das Turnier starten.</span>'}</p>
    <div class="mt"><button class="btn primary" data-cup="start" ${n >= 3 ? '' : 'disabled'}>🎲 Auslosen &amp; Turnier starten</button></div>
  </section>`;
}

function champCard(X) {
  return `<section class="card cup-champ">
    <div class="g-trophy">🏆</div>
    <div class="muted small">Sieger des Dart-Cups</div>
    <h2>${X.champion ? esc(X.name(X.champion)) : 'niemand'}</h2>
    ${X.champion ? `<div class="muted small">${['Absolut goated 🐐', 'Die nächste Runde geht auf den Champion 🍻', 'Aura: unendlich ✨'][hash(X.champion) % 3]}</div>` : ''}
  </section>`;
}

function statusCard(X, me) {
  const now = Date.now();
  let txt;
  if (X.phase === 'gruppen') {
    const open = X.groups.reduce((n, g) => n + g.ms.filter(m => !m.decided).length, 0);
    txt = `<b>Gruppenphase</b> · noch ${open} ${open === 1 ? 'Spiel' : 'Spiele'} offen · Frist ${fmtDl(X.gDeadline)} (${timeLeft(X.gDeadline, now)})`;
  } else if (X.phase === 'ko') {
    const open = X.rounds.flatMap(r => r.ms).filter(m => m.ready && !m.decided);
    const rd = X.rounds.find(r => r.ms.some(m => !m.decided));
    txt = `<b>K.-o.-Phase</b> · ${esc(rd?.name || '')} · ${open.length} ${open.length === 1 ? 'Spiel läuft' : 'Spiele laufen'}`;
  } else txt = '<b>Turnier beendet</b>';
  return `<section class="card cup-status"><div>${txt}</div><div class="muted small">${esc(modeLabel(X.s))}</div></section>`;
}

// Wer bin ich? (nur, wenn dieses Gerät noch niemandem zugeordnet ist)
function whoCard(X, me) {
  const ids = [...new Set(X.G.flat().map(X.who))];
  if (me) return '';
  return `<section class="card">
    <h3>Wer bist du?</h3>
    <p class="muted small">Tipp auf deinen Namen, dann siehst du hier deine Spiele.</p>
    <div class="pills g-wrap">${ids.map(id => `<button class="pill" data-cup="iam" data-v="${id}">${esc(T().signups?.[id]?.name || '?')}</button>`).join('')}</div>
  </section>`;
}

function myCard(X, me) {
  const sideOf = m => X.who(m.a) === me ? 'a' : 'b';
  const mine = X.all.filter(m => m.ready && m.a && m.b && [X.who(m.a), X.who(m.b)].includes(me));
  const open = mine.filter(m => !m.decided);
  const now = Date.now();
  const out = (T().out || {})[me];
  const stillIn = !out && inTournament(X, me);
  const items = open.map(m => {
    const side = sideOf(m), opp = side === 'a' ? 'b' : 'a';
    const oppName = esc(X.name(m[opp]));
    const p = m.r[side], q = m.r[opp];
    const room = liveRoom(m.id);
    const where = m.stage === 'g' ? `Gruppe ${GL[m.gi]}` : esc(X.rounds[m.rd]?.name || '');
    let body;
    if (p?.done) {
      body = `<p>✓ Du hast gespielt: <b>${p.darts} Darts</b>. Jetzt ist ${oppName} dran (${q ? (q.done ? 'fertig' : 'spielt gerade') : 'noch nicht angefangen'}).</p>`;
    } else if (p) {
      body = `<p>Deine Allein-Partie läuft: ${p.darts} Darts geworfen, Rest ${p.rest}.</p>
        <div class="row"><button class="btn primary" data-cup="solo" data-v="${m.id}">🎯 Weiterspielen</button></div>`;
    } else {
      const canLive = !q;
      const inRoom = room && room.members?.[localStorage.getItem('dwm_dev')];
      body = `${room ? (inRoom ? `<p class="cup-live">🌐 Du hast ein Live-Spiel offen. ${oppName} sieht hier „Live beitreten“.</p>`
        : `<p class="cup-live">🌐 <b>${esc(room.hostName)}</b> wartet live auf dich!</p>`) : ''}
        ${q ? `<p class="small">${oppName} hat ${q.done ? 'schon gespielt (Ergebnis verdeckt)' : 'die Allein-Partie schon angefangen'}: Du spielst also auch allein.</p>` : ''}
        <div class="row">
          ${canLive ? `<button class="btn ${room ? 'primary' : ''}" data-cup="live" data-v="${m.id}">🌐 ${inRoom ? 'Zurück zum Live-Spiel' : room ? 'Live beitreten' : `Live gegen ${oppName}`}</button>` : ''}
          <button class="btn ${room ? '' : 'primary'}" data-cup="solo" data-v="${m.id}">🎯 Allein spielen</button>
        </div>`;
    }
    return `<div class="cup-my">
      <div class="between"><b>gegen ${oppName}</b><span class="muted small">${where}</span></div>
      ${body}
      <div class="muted small">Frist ${fmtDl(m.deadline)} · ${timeLeft(m.deadline, now)}</div>
    </div>`;
  });
  const name = esc(T().signups?.[me]?.name || '');
  let empty = '';
  if (!items.length) {
    if (out) empty = '<p class="muted">Du hast aufgegeben.</p>';
    else if (X.champion === me) empty = '<p>🏆 Du hast den Cup gewonnen! Glückwunsch!</p>';
    else if (stillIn) empty = '<p class="muted">Gerade nichts zu tun. Dein nächstes Spiel wartet noch auf den Gegner.</p>';
    else empty = `<p class="muted">Du bist ausgeschieden. ${['Danke fürs Mitspielen! 🍻', 'Kopf hoch, das nächste Bier wartet schon. 🍺', 'GG. Nächstes Mal ist es deins. 🫡'][hash(me) % 3]}</p>`;
  }
  return `<section class="card">
    <div class="between"><h3>🎯 Deine Spiele <span class="muted small">(${name})</span></h3><button class="link small" data-cup="notme">nicht du?</button></div>
    ${items.join('') || empty}
    ${stillIn && !out && X.phase !== 'fertig' ? '<div class="right"><button class="link small danger-t" data-cup="giveup">aufgeben</button></div>' : ''}
  </section>`;
}

// Ist die Person noch im Rennen? (Gruppenphase: ja; K.-o.: letztes eigenes Spiel offen oder gewonnen)
function inTournament(X, me) {
  if (X.phase === 'gruppen') return true;
  if (X.phase === 'fertig') return false;
  let last = null;
  for (const rd of X.rounds) for (const m of rd.ms) if ((m.a && X.who(m.a) === me) || (m.b && X.who(m.b) === me)) last = m;
  if (!last) return false;
  return !last.decided || (last.winner && X.who(last[last.winner]) === me);
}

// Zahl/Text neben einem Namen
function scoreTxt(m, side, short = false) {
  const r = m.r, p = r[side];
  if (m.decided) {
    if (m.how === 'live') {
      const x = r.live?.[side];
      return m.winner === side ? (short ? '✓' : '🎯 gecheckt') : x ? (short ? `R${x.rest}` : `Rest ${x.rest}`) : '';
    }
    if (p?.done) return short ? String(p.darts) : `${p.darts} Darts`;
    return m.how === 'frist' || m.how === 'aufgabe' ? '–' : '';
  }
  if (!m.ready || !m.a || !m.b) return '';
  return p?.done ? (short ? '✓' : '✓ gespielt') : p ? (short ? '…' : '⏳ spielt') : (short ? '' : 'offen');
}

function matchRow(m, X, me) {
  const now = Date.now();
  const side = s => {
    const won = m.decided && m.winner === s, lost = m.decided && m.winner && m.winner !== s;
    const isMe = me && X.who(m[s]) === me;
    return `<div class="cup-p ${won ? 'w' : ''} ${lost ? 'l' : ''}">
      <span class="cup-n">${won ? '🏆 ' : ''}${esc(X.name(m[s]))}${isMe ? ' <span class="muted small">(du)</span>' : ''}</span>
      <span class="cup-s">${scoreTxt(m, s)}</span></div>`;
  };
  const room = !m.decided && liveRoom(m.id);
  const foot = m.decided ? HOW[m.how] || '' : `${room ? '🌐 live-Spiel offen · ' : ''}Frist ${fmtDl(m.deadline)} · ${timeLeft(m.deadline, now)}`;
  const admin = C.admin ? `<select class="cup-adm" data-cup-set="adminwin" data-mid="${m.id}" title="Admin: Sieger festlegen">
      <option value="">Admin: –</option><option value="a" ${m.r.admin === 'a' ? 'selected' : ''}>${esc(X.name(m.a))} gewinnt</option>
      <option value="b" ${m.r.admin === 'b' ? 'selected' : ''}>${esc(X.name(m.b))} gewinnt</option></select>` : '';
  return `<div class="cup-m ${m.decided ? 'done' : ''}">${side('a')}${side('b')}<div class="cup-f muted small">${foot}${admin}</div></div>`;
}

function groupCard(g, X, me) {
  const adv = X.D.advance;
  const open = g.ms.filter(m => !m.decided).length;
  return `<section class="card">
    <div class="between"><h3>Gruppe ${g.label}</h3><span class="muted small">${open ? `${open} offen` : 'fertig ✓'}</span></div>
    <table class="g-table cup-tab">
      <tr><th></th><th>Sp.</th><th>Siege</th><th>Nied.</th><th>Ø</th></tr>
      ${g.rows.map((r, k) => `<tr class="${k < adv ? 'q' : ''}"><td>${k + 1}. ${esc(X.name(r.id))}${me && X.who(r.id) === me ? ' <span class="muted small">(du)</span>' : ''}</td>
        <td>${r.p}</td><td><b>${r.w}</b></td><td>${r.l}</td><td>${r.darts ? avgOf(r).toFixed(1) : '–'}</td></tr>`).join('')}
    </table>
    <p class="muted small">Grün = kommt weiter (die besten ${adv}).</p>
    <details class="mt-s" ${g.done ? '' : 'open'}><summary>Spiele (${g.ms.length})</summary>
      <div class="cup-ms">${g.ms.map(m => matchRow(m, X, me)).join('')}</div>
    </details>
  </section>`;
}

function bracketCard(X, me) {
  const box = m => {
    const row = s => {
      const id = m[s];
      const nm = id === undefined ? '<span class="muted">offen</span>' : id === null ? '<span class="muted">Freilos</span>' : esc(X.name(id));
      const cls = m.decided && m.winner && id ? (m.winner === s ? 'w' : 'l') : '';
      const isMe = me && id && X.who(id) === me;
      return `<div class="bp ${cls}"><span class="seed">${id ? esc(X.labels[id] || '') : ''}</span><span class="bn">${nm}${isMe ? ' ←' : ''}</span><span class="bs">${id ? scoreTxt(m, s, true) : ''}</span></div>`;
    };
    const foot = m.decided ? (m.how === 'freilos' ? '' : (HOW[m.how] || '').replace('weniger Darts gewinnt', 'Darts')) : m.ready ? `bis ${fmtDl(m.deadline)}` : '';
    return `<div class="bm ${m.decided ? 'done' : ''}">${row('a')}${row('b')}${foot ? `<div class="bfoot">${foot}</div>` : ''}</div>`;
  };
  const cols = X.rounds.map(rd => ({ title: rd.name, boxes: rd.ms.map(box) }));
  cols.push({
    title: 'Sieger', boxes: [`<div class="bm champ">${X.champion !== undefined
      ? `<div class="champ-k">🏆 Cup-Sieger</div><div class="champ-n">${X.champion ? esc(X.name(X.champion)) : '–'}</div>`
      : '<div class="champ-k">🏆</div><div class="muted">noch offen</div>'}</div>`],
  });
  const html = cols.map((c, ci) => {
    const slots = c.boxes.map(b => `<div class="bslot">${b}</div>`);
    const pairs = [];
    if (slots.length === 1) pairs.push(`<div class="bpair single">${slots[0]}</div>`);
    else for (let k = 0; k < slots.length; k += 2) pairs.push(`<div class="bpair">${slots[k]}${slots[k + 1]}</div>`);
    return `<div class="bcol ${ci === 0 ? 'first' : ''} ${ci === cols.length - 1 ? 'last' : ''}"><div class="bhead">${esc(c.title)}</div><div class="bbody">${pairs.join('')}</div></div>`;
  }).join('');
  const openKo = X.rounds.flatMap(r => r.ms).filter(m => m.ready && m.a && m.b);
  return `<section class="card">
    <h3>🏆 K.-o.-Runde</h3>
    <div class="bracketwrap"><div class="bracket">${html}</div></div>
    <p class="muted small">A1 = Gruppe A, Platz 1. Zahl = benötigte Darts (allein gespielt), ✓ = live gewonnen, R = Rest.</p>
    <details class="mt-s"><summary>Alle K.-o.-Spiele (${openKo.length})</summary>
      <div class="cup-ms">${openKo.map(m => matchRow(m, X, me)).join('')}</div>
    </details>
  </section>`;
}

function waitCard(X, me) {
  const t = T();
  const used = new Set([...X.G.flat(), ...Object.values(t.sub || {})]);
  const wait = signupList(t).filter(x => !used.has(x.id));
  const mineWaiting = me && wait.some(x => x.id === me);
  if (X.phase === 'fertig' && !wait.length) return '';
  return `<section class="card">
    <h3>Nachrückerliste</h3>
    ${wait.length ? `<ol class="cup-list">${wait.map(x => `<li>${esc(x.name)}${x.id === me ? ' <span class="muted small">(du)</span>' : ''}</li>`).join('')}</ol>`
      : '<p class="muted small">Niemand auf der Liste.</p>'}
    ${mineWaiting ? '<p class="small">Du stehst auf der Liste. Wenn jemand aussteigt, kann der Admin dich einsetzen.</p>'
      : !me && X.phase !== 'fertig' ? `<form class="row mt-s" data-cup-form="signup">
          <input name="name" maxlength="30" placeholder="Dein Name" value="${esc(C.tippName || '')}" autocomplete="off" required>
          <button class="btn" type="submit">Auf die Liste</button></form>` : ''}
  </section>`;
}

function adminRunning(X) {
  const t = T();
  const used = new Set([...X.G.flat(), ...Object.values(t.sub || {})]);
  const wait = signupList(t).filter(x => !used.has(x.id));
  const playing = [...new Set(X.G.flat().map(X.who))];
  const cur = X.phase === 'gruppen' ? { key: 'g', label: 'Gruppenphase' }
    : X.phase === 'ko' ? (() => { const rd = X.rounds.find(r => r.ms.some(m => !m.decided)); return { key: 'k' + rd.r, label: rd.name }; })() : null;
  return `<section class="card">
    <h3>⚙️ Admin</h3>
    ${cur ? `<div class="row"><button class="btn small" data-cup="extend" data-v="${cur.key}">⏰ Frist ${esc(cur.label)} +1 Tag</button></div>` : ''}
    ${wait.length && X.phase !== 'fertig' ? `<form class="row mt" data-cup-form="replace">
      <select name="old">${playing.map(id => `<option value="${id}">${esc(t.signups?.[id]?.name || '?')}</option>`).join('')}</select>
      <span class="muted small">ersetzen durch</span>
      <select name="neu">${wait.map(x => `<option value="${x.id}">${esc(x.name)}</option>`).join('')}</select>
      <button class="btn small" type="submit">Einsetzen</button>
    </form>
    <p class="muted small">Der Nachrücker übernimmt den Platz mit allen Ergebnissen und noch offenen Spielen.</p>` : ''}
    <p class="muted small mt">Bei jedem Spiel kannst du unten über „Admin: –“ den Sieger von Hand festlegen (z. B. nach einem Verbindungsproblem).</p>
    <div class="row mt">
      <button class="btn small" data-cup="again">Neues Turnier vorbereiten (Anmeldungen behalten)</button>
      <button class="btn small danger" data-cup="reset">Alles löschen</button>
    </div>
  </section>`;
}

// ---------- Bedienung ----------
export async function cupClick(el) {
  const a = el.dataset.cup, v = el.dataset.v;
  const t = T();
  if (a === 'iam') { localStorage.setItem('dwm_cup_me', v); C.render(); return; }
  if (a === 'notme') { localStorage.removeItem('dwm_cup_me'); C.render(); return; }
  if (a === 'signoff') {
    const me = mySid();
    if (me && confirm('Wirklich abmelden?')) { await save({ signups: { [me]: null } }); localStorage.removeItem('dwm_cup_me'); C.toast('Abgemeldet'); }
    return;
  }
  if (a === 'remove' && C.admin) {
    if (confirm(`${t.signups?.[v]?.name} von der Liste nehmen?`)) await save({ signups: { [v]: null } });
    return;
  }
  if (a === 'start' && C.admin) return startCup();
  if (a === 'extend' && C.admin) {
    await save({ ext: { [v]: ((t.ext || {})[v] || 0) + DAY } });
    C.toast('Frist um 1 Tag verlängert');
    return;
  }
  if (a === 'again' && C.admin) {
    if (!confirm('Neues Turnier vorbereiten? Ergebnisse und Bracket werden gelöscht, die Anmeldungen bleiben.')) return;
    await C.store.set('meta', 'cup', { signups: Object.fromEntries(signupList(t).map(({ id, ...x }) => [id, x])), settings: t.settings || {} }, false);
    C.toast('Anmeldung ist wieder offen');
    return;
  }
  if (a === 'reset' && C.admin) {
    if (!confirm('Wirklich ALLES zum Cup löschen (Anmeldungen, Ergebnisse, Bracket)?')) return;
    if (!confirm('Ganz sicher? Das kann man nicht rückgängig machen.')) return;
    await C.store.remove('meta', 'cup');
    localStorage.removeItem('dwm_cup_me');
    C.toast('Cup gelöscht');
    return;
  }
  if (a === 'giveup') {
    const me = mySid();
    if (me && confirm('Wirklich aufgeben? Alle deine offenen Spiele gehen dann kampflos an die Gegner.')) {
      await save({ out: { [me]: Date.now() } });
      C.toast('Du hast aufgegeben');
    }
    return;
  }
  if (a === 'solo' || a === 'live') {
    const X = compute(t);
    const me = mySid();
    const m = X?.all.find(x => x.id === v);
    if (!m || m.decided || !m.ready) { C.toast('Das Spiel ist schon entschieden.'); C.render(); return; }
    const side = X.who(m.a) === me ? 'a' : X.who(m.b) === me ? 'b' : null;
    if (!side) { C.toast('Das ist nicht dein Spiel.'); return; }
    const opp = side === 'a' ? 'b' : 'a';
    const title = m.stage === 'g' ? `Gruppe ${GL[m.gi]}` : X.rounds[m.rd].name;
    const opts = { mid: m.id, side, name: X.name(m[side]), opp: X.name(m[opp]), title, mode: X.s.mode, doubleOut: X.s.doubleOut, level: X.s.level };
    if (a === 'solo') {
      if (!m.r[side] && !confirm(`Allein-Partie gegen ${opts.opp} starten?\n\nSie zählt ab dem ersten Dart. Du kannst zwischendurch pausieren und später weitermachen.`)) return;
      cupSolo(C.gameCtx, { ...opts, prog: m.r[side] || null });
    } else {
      if (m.r.a || m.r.b) { C.toast('Einer von euch hat schon allein angefangen, also bitte allein weiterspielen.'); return; }
      await cupLive(C.gameCtx, { ...opts, a: X.name(m.a), b: X.name(m.b) });
    }
    location.hash = '#spiel';
  }
}

async function startCup() {
  const t = T();
  const list = signupList(t);
  const s = settings();
  const P = plan(list.length, s);
  if (list.length < 3) { C.toast('Es braucht mindestens 3 Leute.'); return; }
  if (!confirm(`Turnier mit ${list.length} Leuten starten?\n\n${P.groups} ${P.groups === 1 ? 'Gruppe' : 'Gruppen'}, ${P.Q} kommen ins K.-o. Danach kann sich niemand mehr direkt anmelden (nur noch Nachrückerliste).`)) return;
  // zufällig mischen und reihum auf die Gruppen verteilen
  const ids = list.map(x => x.id);
  for (let i = ids.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [ids[i], ids[j]] = [ids[j], ids[i]]; }
  const groups = Array.from({ length: P.groups }, () => []);
  ids.forEach((id, i) => groups[i % P.groups].push(id));
  // Firestore mag keine Listen in Listen, deshalb jede Gruppe als Objekt {0: id, 1: id, …}
  await save({ draw: { seed: uid(), start: Date.now(), groups: groups.map(g => Object.assign({}, g)), advance: P.advance }, settings: s });
  C.toast('Ausgelost! Viel Spaß 🎯');
}

export async function cupForm(f) {
  const t = T();
  if (f.dataset.cupForm === 'signup') {
    const name = f.name.value.trim().replace(/\s+/g, ' ').slice(0, 30);
    if (!name) return;
    if (signupList(t).some(x => x.name.toLowerCase() === name.toLowerCase())) { C.toast('Der Name ist schon angemeldet. Tipp dort auf „das bin ich“.'); return; }
    const id = uid();
    await save({ signups: { [id]: { name, ts: Date.now(), ...(C.tippId && name === C.tippName ? { pid: C.tippId } : {}) } } });
    localStorage.setItem('dwm_cup_me', id);
    C.toast(t.draw ? 'Du stehst auf der Nachrückerliste ✓' : 'Angemeldet ✓');
  } else if (f.dataset.cupForm === 'replace' && C.admin) {
    const old = f.old.value, neu = f.neu.value;
    if (!old || !neu) return;
    if (!confirm(`${t.signups?.[neu]?.name} übernimmt den Platz von ${t.signups?.[old]?.name}?`)) return;
    await save({ sub: { [old]: neu } });
    C.toast('Nachrücker eingesetzt');
  }
}

export async function cupChange(el) {
  const k = el.dataset.cupSet;
  if (!C.admin) return;
  if (k === 'adminwin') {
    await save({ res: { [el.dataset.mid]: { admin: el.value || null, adminTs: Date.now() } } });
    C.toast(el.value ? 'Sieger festgelegt' : 'Admin-Entscheidung entfernt');
    return;
  }
  const v = k === 'doubleOut' ? el.checked : ['groups', 'advance', 'groupDays', 'koDays'].includes(k) ? +el.value : el.value;
  await save({ settings: { [k]: v } });
}
