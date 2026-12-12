// Ergebnisse der Darts-WM von Wikipedia holen und ins Tippspiel eintragen.
// Läuft im Browser von allen, die die Seite offen haben (höchstens alle 10 Minuten pro Gerät).
// Gleiche Regeln wie tools/ergebnisse.py (die GitHub-Version bleibt als Reserve):
// - trägt fertige Ergebnisse nur bei Spielen OHNE Ergebnis ein (Korrekturen von Hand bleiben)
// - legt Spiele der nächsten Runde an, sobald beide Spieler feststehen
// - sperrt Tipps, sobald Wikipedia einen Zwischenstand zeigt
// - trägt aus dem Spielplan die Startzeit ein, wenn ein Spiel noch keine hat
// Zum Testen ohne Speichern: Seite mit ?probe öffnen, dann steht in der Konsole, was passieren würde.
import { firebaseConfig } from './config.js?v=11';

const WIKI_PAGE = '2027_PDC_World_Darts_Championship';
const DB = `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/(default)/documents`;
const KEY = firebaseConfig.apiKey;
const EVERY = 10 * 60 * 1000;           // höchstens alle 10 Minuten pro Gerät
const UNTIL = Date.UTC(2027, 0, 5);     // nach der WM nicht mehr nachsehen
const LAST = 'dwm_sync_last';

const SECTION_ROUNDS = { RD1: '1. Runde', RD2: '2. Runde', RD3: '3. Runde', RD4: 'Achtelfinale' };
const FINAL_ROUNDS = { RD1: 'Viertelfinale', RD2: 'Halbfinale', RD3: 'Finale' };

// ---------- Wikipedia ----------
async function fetchWikitext() {
  const q = new URLSearchParams({ action: 'parse', page: WIKI_PAGE, prop: 'wikitext', format: 'json', formatversion: 2, origin: '*' });
  const r = await fetch(`https://en.wikipedia.org/w/api.php?${q}`, { cache: 'no-store' });
  if (!r.ok) throw new Error('Wikipedia ' + r.status);
  return (await r.json()).parse.wikitext;
}

function cleanName(v) {
  v = v.replace(/\{\{flagicon\|[^}]*\}\}/gi, '');
  const m = v.match(/\{\{PDCFlag\|([^}]*)\}\}/i);
  if (m) {
    const args = m[1].split('|').map(a => a.trim());
    const txt = args.filter(a => a.startsWith('txt=')).map(a => a.slice(4));
    const pos = args.filter(a => a && !a.includes('='));
    v = txt.length ? txt[0] : (pos.length ? pos[0] : '');
  }
  v = v.replace(/\[\[(?:[^|\]]*\|)?([^\]]*)\]\]/g, '$1'); // [[Link|Text]] -> Text
  v = v.replace(/<[^>]+>|'''?|&nbsp;/g, '');
  return v.trim();
}

function cleanScore(v) {
  const m = v.replace(/<[^>]+>/g, '').match(/\d+/);
  return m ? parseInt(m[0], 10) : null;
}

function cleanSeed(v) {
  v = v.replace(/&nbsp;|<[^>]+>|'''?/g, '').trim();
  return /^(\d{1,2}|Q)$/.test(v) ? v : '';
}

function parseBracket(block) {
  const fields = new Map();
  for (const part of block.split(/\|\s*(?=RD\d-(?:team|score|seed)\d+\s*=)/)) {
    const m = part.trim().match(/^(RD\d)-(team|score|seed)(\d+)\s*=([\s\S]*)/);
    if (m) fields.set(`${m[1]}|${m[2]}|${+m[3]}`, m[4].split('\n')[0]);
  }
  const get = (rd, t, n) => fields.get(`${rd}|${t}|${n}`) ?? '';
  const keys = [...fields.keys()].map(k => k.split('|'));
  const pairs = [];
  for (const rd of [...new Set(keys.map(k => k[0]))].sort()) {
    const nums = keys.filter(k => k[0] === rd && k[1] === 'team').map(k => +k[2]).sort((a, b) => a - b);
    for (let i = 0; i < nums.length - 1; i += 2) {
      const a = nums[i], b = nums[i + 1];
      pairs.push({
        rd,
        p1: cleanName(get(rd, 'team', a)), p2: cleanName(get(rd, 'team', b)),
        s1: cleanScore(get(rd, 'score', a)), s2: cleanScore(get(rd, 'score', b)),
        seed1: cleanSeed(get(rd, 'seed', a)), seed2: cleanSeed(get(rd, 'seed', b)),
        idx: i / 2, // Nummer des Spiels innerhalb dieser Runde des Baums
      });
    }
  }
  return pairs;
}

// Alle Paarungen mit Position im Gesamtbaum (pos 0 = oberstes Spiel der Runde)
function wikiMatches(text) {
  const out = [];
  [...text.matchAll(/\{\{#invoke:bracket\|16TeamBracket([\s\S]*?)\n\}\}/g)].forEach((blk, sec) => {
    for (const p of parseBracket(blk[1])) {
      if (!SECTION_ROUNDS[p.rd]) continue;
      const perSec = 8 >> (+p.rd[2] - 1); // RD1: 8, RD2: 4, RD3: 2, RD4: 1 Spiele pro Sektion
      out.push({ ...p, round: SECTION_ROUNDS[p.rd], pos: sec * perSec + p.idx });
    }
  });
  for (const blk of text.matchAll(/\{\{8TeamBracket([\s\S]*?)\n\}\}/g)) {
    for (const p of parseBracket(blk[1])) {
      if (FINAL_ROUNDS[p.rd]) out.push({ ...p, round: FINAL_ROUNDS[p.rd], pos: p.idx });
    }
  }
  return out;
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const pad = n => String(n).padStart(2, '0');

// Spielplan lesen: [[Startzeit deutsch 'YYYY-MM-DDTHH:MM', Spieler 1, Spieler 2], ...]
function scheduleSlots(text) {
  const i = text.indexOf('==Schedule=='), j = text.indexOf('==Draw==');
  if (i < 0) return [];
  const sched = text.slice(i, j > i ? j : undefined);
  const slots = [];
  for (const day of sched.split(/\{\{hidden begin[^}]*?title=/).slice(1)) {
    const dm = day.match(/^\s*\w+,\s*(\d{1,2})\s+(\w+)\s+(\d{4})/);
    if (!dm || !MONTHS.includes(dm[2].toLowerCase())) continue;
    for (const tbl of day.split(/\n\{\|/).slice(1)) {
      const tm = tbl.match(/session\s*\((\d{1,2}):(\d{2})\s*(?:\[\[[^\]|]*\|)?GMT/i);
      if (!tm) continue;
      // GMT -> deutsche Winterzeit (MEZ = GMT + 1 Stunde)
      const d = new Date(Date.UTC(+dm[3], MONTHS.indexOf(dm[2].toLowerCase()), +dm[1], +tm[1], +tm[2]) + 3600000);
      const local = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
      for (const row of tbl.matchAll(/\n\|\s*'''\d+'''\s*\|\|(.*)/g)) {
        let cells = row[1].split('||').map(c => c.trim());
        if (cells.length && (cells[0].includes('rowspan') || /^(\d|QF|SF|F|Final)$/.test(cells[0]))) cells = cells.slice(1);
        // Zell-Formatierung wie 'style="..." |' vor dem Inhalt entfernen
        cells = cells.map(c => c.replace(/^(?:[\w-]+\s*=\s*"[^"]*"\s*)+\|/, '').trim());
        if (cells.length < 3) continue;
        const p1 = cleanName(cells[0]), p2 = cleanName(cells[2]);
        if (['TBD', 'TBC'].includes(p1.toUpperCase()) || ['TBD', 'TBC'].includes(p2.toUpperCase())) continue;
        if (p1 && p2) slots.push([local, p1, p2]);
      }
    }
  }
  return slots;
}

// ---------- Namen vergleichen ----------
const norm = s => s.normalize('NFKD').replace(/[^\x00-\x7f]/g, '').toLowerCase().replace(/[^a-z ]/g, '').split(/\s+/).filter(Boolean);
function samePlayer(a, b) {
  const na = norm(a || ''), nb = norm(b || '');
  if (!na.length || !nb.length) return false;
  if (na.join(' ') === nb.join(' ')) return true;
  return na.at(-1) === nb.at(-1) && na[0][0] === nb[0][0]; // gleicher Nachname + Anfangsbuchstabe
}
const samePair = (m, p1, p2) => (samePlayer(m.p1, p1) && samePlayer(m.p2, p2)) || (samePlayer(m.p1, p2) && samePlayer(m.p2, p1));

// ---------- Firestore (direkt, mit Schutz gegen gleichzeitiges Speichern) ----------
function fromFs(v) {
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('nullValue' in v) return null;
  if ('mapValue' in v) return Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, fromFs(x)]));
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromFs);
  return { __raw: v }; // unbekannter Typ: unverändert zurückschreiben
}
function toFs(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toFs) } };
  if (v.__raw) return v.__raw;
  return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toFs(x)])) } };
}
async function loadRounds() {
  const r = await fetch(`${DB}/rounds?key=${KEY}&pageSize=100`, { cache: 'no-store' });
  if (!r.ok) throw new Error('Datenbank ' + r.status);
  return ((await r.json()).documents || []).map(d => ({
    id: d.name.split('/').pop(), updateTime: d.updateTime,
    ...Object.fromEntries(Object.entries(d.fields || {}).map(([k, v]) => [k, fromFs(v)])),
  }));
}
async function saveMatches(rnd) {
  const q = new URLSearchParams({ key: KEY, 'updateMask.fieldPaths': 'matches', 'currentDocument.updateTime': rnd.updateTime });
  const r = await fetch(`${DB}/rounds/${rnd.id}?${q}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: { matches: toFs(rnd.matches) } }),
  });
  // Fehler meist: Runde wurde gerade woanders geändert -> beim nächsten Mal nochmal
  if (!r.ok) throw new Error(`${r.status}`);
}

// ---------- Abgleich ----------
const newId = () => Array.from({ length: 11 }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');

export async function syncResults(probe = false) {
  const text = await fetchWikitext();
  const wm = wikiMatches(text);
  const rounds = Object.fromEntries((await loadRounds()).map(r => [r.name, r]));
  const log = [];
  let unmatched = 0;
  const changed = new Set();
  for (const r of Object.values(rounds)) r.matches ||= [];

  for (const w of wm) {
    const r = rounds[w.round];
    if (!r || !w.p1 || !w.p2) continue;
    const n = r.setsToWin || 3;
    let m = r.matches.find(x => samePair(x, w.p1, w.p2));
    let flipped = !!m && samePlayer(m.p1, w.p2);
    if (!m) {
      if (w.round === '1. Runde') { unmatched++; log.push(`? nicht gefunden: ${w.p1} - ${w.p2}`); continue; }
      m = { id: newId(), p1: w.p1, p2: w.p2, start: '', result: null, locked: false };
      r.matches.push(m); changed.add(r); flipped = false;
      log.push(`+ neues Spiel (${w.round}): ${w.p1} - ${w.p2}`);
    }
    // Position im Turnierbaum und Setzplätze (für den Reiter "Turnierbaum")
    const info = { pos: w.pos, seed1: flipped ? w.seed2 : w.seed1, seed2: flipped ? w.seed1 : w.seed2 };
    if (Object.entries(info).some(([k, v]) => m[k] !== v)) { Object.assign(m, info); changed.add(r); }

    const [s1, s2] = flipped ? [w.s2, w.s1] : [w.s1, w.s2];
    const done = s1 !== null && s2 !== null && Math.max(s1, s2) === n && Math.min(s1, s2) < n;
    if (done && !m.result) {
      m.result = `${s1}:${s2}`; changed.add(r);
      log.push(`✓ Ergebnis (${w.round}): ${m.p1} ${s1}:${s2} ${m.p2}`);
    } else if (!done && (s1 || s2) && !m.locked && !m.result) {
      m.locked = true; changed.add(r); // Spiel läuft schon
      log.push(`🔒 läuft gerade, Tipps gesperrt: ${m.p1} - ${m.p2}`);
    }
  }

  // Startzeiten aus dem Spielplan für Spiele, die noch keine haben
  const slots = scheduleSlots(text);
  for (const [start, p1, p2] of slots) {
    for (const r of Object.values(rounds)) {
      for (const m of r.matches) {
        if (!m.start && !m.result && samePair(m, p1, p2)) {
          m.start = start; changed.add(r);
          log.push(`🕒 Startzeit (${r.name}): ${m.p1} - ${m.p2} ab ${start}`);
        }
      }
    }
  }

  const head = `[Ergebnisse] Wikipedia: ${wm.length} Paarungen, ${slots.length} Spielplan-Einträge, ${unmatched} aus der 1. Runde nicht zugeordnet`;
  console.info([head, ...log.map(l => '  ' + l)].join('\n'));
  for (const r of changed) {
    if (probe) { console.info(`[Ergebnisse] Probe: würde „${r.name}“ speichern`); continue; }
    try { await saveMatches(r); console.info(`[Ergebnisse] gespeichert: ${r.name}`); }
    catch (e) { console.info(`[Ergebnisse] nicht gespeichert (${e.message}), nächstes Mal erneut: ${r.name}`); }
  }
  return { pairs: wm.length, slots: slots.length, unmatched, log, changed: [...changed].map(r => r.name) };
}

// Automatisch: beim Öffnen und danach jede Minute prüfen, ob 10 Minuten seit dem letzten Abgleich um sind.
let busy = false;
export function startAutoSync() {
  const probe = new URLSearchParams(location.search).has('probe');
  const tick = async () => {
    if (busy || document.hidden || Date.now() > UNTIL) return;
    const last = +localStorage.getItem(LAST) || 0;
    if (!probe && Date.now() - last < EVERY) return;
    busy = true;
    localStorage.setItem(LAST, String(Date.now()));
    try { await syncResults(probe); } catch (e) { console.info('[Ergebnisse] Abgleich fehlgeschlagen:', e.message); }
    busy = false;
  };
  setTimeout(tick, 3000 + Math.random() * 4000); // erst die Seite laden lassen
  setInterval(tick, 60 * 1000);
  document.addEventListener('visibilitychange', tick);
}
