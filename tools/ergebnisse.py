#!/usr/bin/env python3
"""Ergebnisse der Darts-WM von Wikipedia holen und ins Tippspiel eintragen.

Läuft automatisch als GitHub Action (.github/workflows/ergebnisse.yml).
Lokal testen ohne zu speichern:   python3 tools/ergebnisse.py --probe

Was das Skript macht:
- liest die Turnierbäume auf der englischen Wikipedia-Seite der WM
- trägt fertige Ergebnisse ein, aber nur bei Spielen OHNE Ergebnis
  (von Hand korrigierte Ergebnisse werden nie überschrieben)
- legt Spiele der nächsten Runde an, sobald beide Spieler feststehen
- sperrt Tipps für ein Spiel, sobald Wikipedia einen Zwischenstand zeigt
- trägt aus dem Wikipedia-Spielplan die Startzeit ein, wenn ein Spiel noch keine hat
  (Startzeit = Beginn der Session; ab dann sind alle Spiele der Session gesperrt)
"""
import datetime
import json
import random
import re
import string
import sys
import unicodedata
import urllib.error
import urllib.parse
import urllib.request

WIKI_PAGE = "2027_PDC_World_Darts_Championship"
PROJECT = "dart-wm-tippspiel-6e82e"
API_KEY = "AIzaSyBFs4PQmZcKRn0ZlsnQ_RtevEtTwU6E-E0"  # öffentlicher Web-Schlüssel, kein Geheimnis
DB = f"https://firestore.googleapis.com/v1/projects/{PROJECT}/databases/(default)/documents"
UA = "dart-tippspiel-bot/1.0 (private Tipprunde)"

# Wikipedia-Runde -> Name der Runde im Tippspiel
SECTION_ROUNDS = {"RD1": "1. Runde", "RD2": "2. Runde", "RD3": "3. Runde", "RD4": "Achtelfinale"}
FINAL_ROUNDS = {"RD1": "Viertelfinale", "RD2": "Halbfinale", "RD3": "Finale"}

PROBE = "--probe" in sys.argv


# ---------- Wikipedia ----------
def fetch_wikitext():
    q = urllib.parse.urlencode({"action": "parse", "page": WIKI_PAGE, "prop": "wikitext",
                                "format": "json", "formatversion": 2})
    req = urllib.request.Request(f"https://en.wikipedia.org/w/api.php?{q}", headers={"User-Agent": UA})
    return json.load(urllib.request.urlopen(req, timeout=30))["parse"]["wikitext"]


def clean_name(v):
    v = re.sub(r"\{\{flagicon\|[^}]*\}\}", "", v, flags=re.I)
    m = re.search(r"\{\{PDCFlag\|([^}]*)\}\}", v, flags=re.I)
    if m:
        args = [a.strip() for a in m.group(1).split("|")]
        txt = [a[4:] for a in args if a.startswith("txt=")]
        pos = [a for a in args if a and "=" not in a]
        v = txt[0] if txt else (pos[0] if pos else "")
    v = re.sub(r"\[\[(?:[^|\]]*\|)?([^\]]*)\]\]", r"\1", v)  # [[Link|Text]] -> Text
    v = re.sub(r"<[^>]+>|'''?|&nbsp;", "", v)
    return v.strip()


def clean_score(v):
    m = re.search(r"\d+", re.sub(r"<[^>]+>", "", v))
    return int(m.group()) if m else None


def parse_bracket(block):
    fields = {}
    for part in re.split(r"\|\s*(?=RD\d-(?:team|score|seed)\d+\s*=)", block):
        m = re.match(r"(RD\d)-(team|score|seed)(\d+)\s*=(.*)", part.strip(), re.S)
        if m:
            fields[(m.group(1), m.group(2), int(m.group(3)))] = m.group(4).split("\n")[0]
    pairs = []
    for rd in sorted({k[0] for k in fields}):
        nums = sorted(k[2] for k in fields if k[0] == rd and k[1] == "team")
        for i in range(0, len(nums) - 1, 2):
            a, b = nums[i], nums[i + 1]
            pairs.append({
                "rd": rd,
                "p1": clean_name(fields.get((rd, "team", a), "")),
                "p2": clean_name(fields.get((rd, "team", b), "")),
                "s1": clean_score(fields.get((rd, "score", a), "")),
                "s2": clean_score(fields.get((rd, "score", b), "")),
                "seed1": clean_seed(fields.get((rd, "seed", a), "")),
                "seed2": clean_seed(fields.get((rd, "seed", b), "")),
                "idx": i // 2,  # Nummer des Spiels innerhalb dieser Runde des Baums
            })
    return pairs


def clean_seed(v):
    v = re.sub(r"&nbsp;|<[^>]+>|'''?", "", v).strip()
    return v if re.fullmatch(r"\d{1,2}|Q", v) else ""


def wiki_matches(text):
    """Alle Paarungen mit Position im Gesamtbaum (pos 0 = oberstes Spiel der Runde)."""
    out = []
    for sec, blk in enumerate(re.findall(r"\{\{#invoke:bracket\|16TeamBracket(.*?)\n\}\}", text, re.S)):
        for p in parse_bracket(blk):
            if p["rd"] in SECTION_ROUNDS:
                per_sec = 8 >> (int(p["rd"][2]) - 1)  # RD1: 8, RD2: 4, RD3: 2, RD4: 1 Spiele pro Sektion
                out.append({**p, "round": SECTION_ROUNDS[p["rd"]], "pos": sec * per_sec + p["idx"]})
    for blk in re.findall(r"\{\{8TeamBracket(.*?)\n\}\}", text, re.S):
        for p in parse_bracket(blk):
            if p["rd"] in FINAL_ROUNDS:
                out.append({**p, "round": FINAL_ROUNDS[p["rd"]], "pos": p["idx"]})
    return out


MONTHS = {m: i for i, m in enumerate(["january", "february", "march", "april", "may", "june", "july",
                                      "august", "september", "october", "november", "december"], 1)}


def schedule_slots(text):
    """Spielplan-Abschnitt lesen: [(Startzeit deutsch 'YYYY-MM-DDTHH:MM', Spieler 1, Spieler 2), ...]"""
    i, j = text.find("==Schedule=="), text.find("==Draw==")
    if i < 0:
        return []
    sched = text[i:j if j > i else None]
    slots = []
    days = re.split(r"\{\{hidden begin[^}]*?title=", sched)[1:]
    for day in days:
        dm = re.match(r"\s*\w+,\s*(\d{1,2})\s+(\w+)\s+(\d{4})", day)
        if not dm or dm.group(2).lower() not in MONTHS:
            continue
        date = datetime.date(int(dm.group(3)), MONTHS[dm.group(2).lower()], int(dm.group(1)))
        for tbl in re.split(r"\n\{\|", day)[1:]:
            tm = re.search(r"session\s*\((\d{1,2}):(\d{2})\s*(?:\[\[[^\]|]*\|)?GMT", tbl, re.I)
            if not tm:
                continue
            gmt = datetime.datetime.combine(date, datetime.time(int(tm.group(1)), int(tm.group(2))))
            local = gmt + datetime.timedelta(hours=1)  # GMT -> deutsche Winterzeit (MEZ)
            for row in re.findall(r"\n\|\s*'''\d+'''\s*\|\|(.*)", tbl):
                cells = [c.strip() for c in row.split("||")]
                if cells and ("rowspan" in cells[0] or re.fullmatch(r"(\d|QF|SF|F|Final)", cells[0])):
                    cells = cells[1:]
                # Zell-Formatierung wie 'style="..." |' vor dem Inhalt entfernen
                cells = [re.sub(r'^(?:[\w-]+\s*=\s*"[^"]*"\s*)+\|', "", c).strip() for c in cells]
                if len(cells) >= 3:
                    p1, p2 = clean_name(cells[0]), clean_name(cells[2])
                    if p1.upper() in ("TBD", "TBC") or p2.upper() in ("TBD", "TBC"):
                        continue
                    if p1 and p2:
                        slots.append((local.strftime("%Y-%m-%dT%H:%M"), p1, p2))
    return slots


# ---------- Namen vergleichen ----------
def norm(s):
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z ]", "", s).split()


def same_player(a, b):
    na, nb = norm(a), norm(b)
    if not na or not nb:
        return False
    if na == nb:
        return True
    return na[-1] == nb[-1] and na[0][0] == nb[0][0]  # gleicher Nachname + Anfangsbuchstabe


# ---------- Firestore ----------
def fs_req(url, body=None, method="GET"):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={"Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(req, timeout=30))


def from_fs(v):
    if "stringValue" in v: return v["stringValue"]
    if "integerValue" in v: return int(v["integerValue"])
    if "booleanValue" in v: return v["booleanValue"]
    if "nullValue" in v: return None
    if "mapValue" in v: return {k: from_fs(x) for k, x in v["mapValue"].get("fields", {}).items()}
    if "arrayValue" in v: return [from_fs(x) for x in v["arrayValue"].get("values", [])]
    return None


def to_fs(v):
    if v is None: return {"nullValue": None}
    if isinstance(v, bool): return {"booleanValue": v}
    if isinstance(v, int): return {"integerValue": str(v)}
    if isinstance(v, str): return {"stringValue": v}
    if isinstance(v, dict): return {"mapValue": {"fields": {k: to_fs(x) for k, x in v.items()}}}
    if isinstance(v, list): return {"arrayValue": {"values": [to_fs(x) for x in v]}}
    raise TypeError(type(v))


def load_rounds():
    docs = fs_req(f"{DB}/rounds?key={API_KEY}").get("documents", [])
    return [{"id": d["name"].split("/")[-1], "updateTime": d["updateTime"],
             **{k: from_fs(v) for k, v in d["fields"].items()}} for d in docs]


def save_matches(rnd):
    q = urllib.parse.urlencode({"key": API_KEY, "updateMask.fieldPaths": "matches",
                                "currentDocument.updateTime": rnd["updateTime"]})
    fs_req(f"{DB}/rounds/{rnd['id']}?{q}", {"fields": {"matches": to_fs(rnd["matches"])}}, "PATCH")


# ---------- Abgleich ----------
def new_id():
    return "".join(random.choices(string.ascii_lowercase + string.digits, k=11))


def main():
    text = fetch_wikitext()
    wm = wiki_matches(text)
    rounds = {r["name"]: r for r in load_rounds()}
    log, unmatched, pos_updates = [], 0, 0

    for r in rounds.values():
        r["_changed"] = False
        r.setdefault("matches", [])

    for w in wm:
        r = rounds.get(w["round"])
        if not r or not w["p1"] or not w["p2"]:
            continue
        n = r.get("setsToWin", 3)
        m = next((m for m in r["matches"]
                  if (same_player(m["p1"], w["p1"]) and same_player(m["p2"], w["p2"]))
                  or (same_player(m["p1"], w["p2"]) and same_player(m["p2"], w["p1"]))), None)
        flipped = m is not None and same_player(m["p1"], w["p2"])

        if m is None:
            if w["round"] == "1. Runde":
                unmatched += 1
                log.append(f"  ? nicht gefunden: {w['p1']} - {w['p2']}")
                continue
            m = {"id": new_id(), "p1": w["p1"], "p2": w["p2"], "start": "", "result": None, "locked": False}
            r["matches"].append(m)
            r["_changed"] = True
            log.append(f"  + neues Spiel ({w['round']}): {w['p1']} - {w['p2']}")
            flipped = False

        # Position im Turnierbaum und Setzplätze (für den Reiter "Turnierbaum")
        seed1, seed2 = (w["seed2"], w["seed1"]) if flipped else (w["seed1"], w["seed2"])
        info = {"pos": w["pos"], "seed1": seed1, "seed2": seed2}
        if any(m.get(k) != v for k, v in info.items()):
            m.update(info)
            r["_changed"] = True
            pos_updates += 1

        s1, s2 = (w["s2"], w["s1"]) if flipped else (w["s1"], w["s2"])
        done = s1 is not None and s2 is not None and max(s1, s2) == n and min(s1, s2) < n
        if done and not m.get("result"):
            m["result"] = f"{s1}:{s2}"
            r["_changed"] = True
            log.append(f"  ✓ Ergebnis ({w['round']}): {m['p1']} {s1}:{s2} {m['p2']}")
        elif not done and (s1 or s2) and not m.get("locked") and not m.get("result"):
            m["locked"] = True  # Spiel läuft schon
            r["_changed"] = True
            log.append(f"  🔒 läuft gerade, Tipps gesperrt: {m['p1']} - {m['p2']}")

    # Startzeiten aus dem Spielplan für Spiele, die noch keine haben
    slots = schedule_slots(text)
    for start, p1, p2 in slots:
        for r in rounds.values():
            for m in r["matches"]:
                if not m.get("start") and not m.get("result") and (
                        (same_player(m["p1"], p1) and same_player(m["p2"], p2))
                        or (same_player(m["p1"], p2) and same_player(m["p2"], p1))):
                    m["start"] = start
                    r["_changed"] = True
                    log.append(f"  🕒 Startzeit ({r['name']}): {m['p1']} - {m['p2']} ab {start}")

    print(f"Wikipedia: {len(wm)} Paarungen und {len(slots)} Spielplan-Einträge gelesen, "
          f"{unmatched} aus der 1. Runde nicht zugeordnet")
    if pos_updates:
        print(f"  Baum-Position/Setzplatz aktualisiert bei {pos_updates} Spielen")
    print("\n".join(log) or "  keine Änderungen")
    for r in rounds.values():
        if r["_changed"]:
            if PROBE:
                print(f"[Probe] würde Runde '{r['name']}' speichern")
            else:
                try:
                    save_matches(r)
                    print(f"gespeichert: {r['name']}")
                except urllib.error.HTTPError as e:
                    # meist: Runde wurde gerade woanders geändert -> beim nächsten Lauf nochmal
                    print(f"nicht gespeichert ({e.code}), nächster Lauf versucht es erneut: {r['name']}")


if __name__ == "__main__":
    main()
