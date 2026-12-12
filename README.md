# 🎯 Dart-WM Tippspiel

Kleine Tippspiel-Seite für die Darts-WM, für unsere Gruppe.
Jeder meldet sich mit seinem Namen an und tippt Runde für Runde Sieger und Satzergebnis.
Dazu gibt es eine Rangliste und Statistiken.

## Punkte

- **3 Punkte** für das exakte Satzergebnis
- **1 Punkt** für den richtigen Sieger
- Tipps lassen sich bis Spielbeginn ändern. Danach sind sie gesperrt und alle Tipps werden sichtbar.

(Die Punktzahlen kann man oben in `app.js` ändern.)

## Dateien

| Datei | Wofür |
|---|---|
| `index.html` | Grundgerüst der Seite |
| `style.css` | Aussehen |
| `app.js` | Die ganze Logik: Tippen, Rangliste, Statistik, Admin |
| `store.js` | Speichern: Firebase (online) oder Demo-Modus (nur im Browser) |
| `game.js` | Dart-Minispiel (Scheibe, Würfe, Online-Räume) |
| `cup.js` | Dart-Cup: Anmeldung, Gruppen, Bracket, Fristen |
| `ergebnisse.js` | Holt die WM-Ergebnisse von Wikipedia und trägt sie ein |
| `config.js` | **Hier kommt die Firebase-Konfiguration rein** |
| `firestore.rules` | Regeln für die Datenbank (in Firebase einfügen) |

## 1. Datenbank einrichten (Firebase, kostenlos)

GitHub Pages liefert nur fertige Dateien aus und kann keine Daten speichern.
Damit alle dieselben Tipps sehen, nutzt die Seite **Firebase Firestore** von Google.

1. Auf <https://console.firebase.google.com> mit einem Google-Konto anmelden.
2. **Projekt erstellen**, z. B. Name `dart-wm-tippspiel`. Google Analytics kannst du ausschalten.
3. Links im Menü **Build → Firestore Database** → **Datenbank erstellen**.
   - Standort: `eur3 (europe-west)` oder `europe-west3 (Frankfurt)`
   - Modus: **Produktionsmodus** (die Regeln setzen wir gleich selbst)
4. In Firestore oben den Reiter **Regeln** öffnen, alles durch den Inhalt von `firestore.rules` ersetzen und **Veröffentlichen** klicken.
5. Zahnrad oben links → **Projekteinstellungen** → unten bei „Meine Apps“ auf das Web-Symbol **`</>`** klicken, einen Namen eingeben (kein Hosting nötig) → **App registrieren**.
6. Firebase zeigt dann `const firebaseConfig = { apiKey: ..., ... }`. Diesen Block in `config.js` einsetzen, also `null` durch das Objekt ersetzen.

Diese Werte sind nicht geheim. Sie dürfen öffentlich auf GitHub stehen.
Wer darf was, regeln allein die Regeln aus Schritt 4.

## 2. Auf GitHub Pages veröffentlichen

```bash
git add -A
git commit -m "Firebase verbunden"
git push
```

Nach ungefähr einer Minute ist die neue Version unter dem GitHub-Pages-Link online.

## 3. Vor der WM: Admin-Kram

1. Seite öffnen → **Admin** → eine Admin-PIN festlegen.
2. **„Alle WM-Runden anlegen“** klicken. Das legt die Runden von der 1. Runde bis zum Finale mit dem passenden Satzformat an.
3. Bei einer Runde unter **„Spiele hinzufügen“** die Spiele einfügen, eins pro Zeile:
   ```
   14.12. 20:00 Luke Littler - Michael van Gerwen
   14.12. 20:45 Luke Humphries vs Gerwyn Price
   Stephen Bunting - Rob Cross
   ```
   Mit Uhrzeit wird das Spiel ab dann automatisch für Tipps gesperrt.
   Ohne Uhrzeit kann man es per Häkchen sperren oder die ganze Runde sperren.
4. Nach jedem Spiel das **Ergebnis** anklicken. Rangliste und Statistik rechnen sich dann von selbst neu.

## Ehrlicher Hinweis zur Sicherheit

Das ist ein Spaß-Projekt für Freunde. Es gibt keine richtigen Konten:
Wer den Link hat, könnte sich theoretisch als jemand anderes ausgeben.
Die Admin-PIN ist nur eine kleine Hürde und kein echter Schutz.
Für eine private Gruppe reicht das völlig. Bitte trotzdem keine sensiblen Daten eintragen.

## Lokal testen

```bash
python3 -m http.server 8123
```

Danach <http://localhost:8123> öffnen. Ohne Firebase-Konfiguration läuft die Seite im Demo-Modus.

## Updates veröffentlichen

Browser speichern die Dateien eine Weile zwischen. Wenn du etwas änderst, zähl die Versionsnummer
`?v=2` hoch (in `index.html`, `app.js` und `store.js`), damit alle sofort die neue Version bekommen.

## Ergebnisse automatisch

Den Abgleich macht hauptsächlich die Seite selbst (`ergebnisse.js`): Wer die Seite offen hat, schaut höchstens
alle 10 Minuten bei Wikipedia nach und trägt Fehlendes ein (nur mit echter Datenbank, nicht im Demo-Modus).
Ist niemand auf der Seite, wird beim nächsten Öffnen nachgetragen. Probelauf ohne Speichern: Seite mit `?probe`
öffnen, die Ausgabe steht in der Browser-Konsole.

Als Reserve gibt es dasselbe als `tools/ergebnisse.py` (GitHub Action, `.github/workflows/ergebnisse.yml`).
GitHub startet den Zeitplan dort leider nicht zuverlässig, per Hand geht es aber immer.

Beide lesen die Turnierbäume auf der englischen Wikipedia-Seite der WM und
- trägt Ergebnisse ein, aber nur bei Spielen, die noch keins haben (Korrekturen von Hand bleiben),
- legt Spiele der nächsten Runde an, sobald beide Spieler feststehen (ohne Uhrzeit!),
- sperrt ein Spiel, sobald Wikipedia einen Zwischenstand zeigt,
- trägt aus dem Spielplan-Abschnitt („Schedule“) die Startzeit ein, wenn ein Spiel noch keine hat.
  Das ist der Beginn der Session: Ab dann sind alle Spiele dieser Session gesperrt.

Eine Uhrzeit, die schon drinsteht (z. B. von Hand eingetragen), wird nicht überschrieben.
Läufe ansehen oder per Hand starten: Repo auf GitHub → **Actions** → „WM-Ergebnisse eintragen“.

## Dart-Minispiel (Reiter „Minispiel 🎯“)

Unten liegt ein Dart: antippen und mit Schwung nach oben wischen. Die Wischrichtung bestimmt links/rechts,
der Schwung die Höhe (sanft = unten, kräftig = oben). Abstimmen lässt sich das in `game.js` über `V0`, `BASE` und `RANGE`.

- **Modi:** 501 oder 301 (wahlweise mit Double-Out) sowie „Punktejagd“ (5 Aufnahmen, höchste Summe).
  Ergebnisse der Punktejagd landen in einer Bestenliste (Datenbank: `meta/minigame`).
- **Treffsicherheit:** Profi, Normal oder Kneipe.
- **Siege & Spielverlauf:** Jedes fertige Spiel wird mit allen Aufnahmen gespeichert (`meta/minigame.games`).
  Daraus entstehen die Siege-Tabelle (filterbar nach Modus) und der Spielverlauf. Abgebrochene Spiele zählen nicht.
- **An einem Gerät:** bis zu 4 Spieler, das Handy wird weitergegeben.
- **Online:** Jeder spielt am eigenen Handy. Einer erstellt ein Spiel, die anderen tippen auf „Mitspielen“.
  Der Spielstand liegt in der Datenbank unter `meta/game_CODE` und wird gelöscht, wenn der Ersteller das Spiel beendet.
  Räume ohne Aktivität werden nach 3 Stunden ausgeblendet und später automatisch aufgeräumt.

## Dart-Cup (Reiter „Dart-Cup 🏆“)

Ein eigenes Turnier im Minispiel. Alles steht im Dokument `meta/cup`; Tabellen, Bracket, Fristen und
Sieger rechnet `cup.js` bei jedem Anzeigen daraus neu aus. Niemand muss Runden von Hand anlegen.

- **Anmeldung:** offen, bis der Admin (Admin-PIN entsperrt) auf „Auslosen & Turnier starten“ drückt.
  Spätere Anmeldungen landen auf der Nachrückerliste; der Admin kann Nachrücker für jemanden einsetzen.
- **Format:** Gruppen (jeder gegen jeden), die Besten kommen ins K.-o.-Bracket (über Kreuz gesetzt).
  Gruppenzahl, Weiterkommende, Spielmodus und Fristen stellt der Admin vor dem Start ein.
- **Spielen:** live (Online-Raum mit Cup-Kennung, Ergebnis trägt der Ersteller des Raums ein) oder allein:
  Jeder wirft seine Partie, weniger Darts gewinnt. Der Fortschritt wird nach jedem Dart gespeichert.
- **Fristen:** Gruppenphase X Tage, jedes K.-o.-Spiel Y Tage ab dem Moment, in dem beide Gegner feststehen
  (jeweils bis 23:59). Danach: Wer fertig gespielt hat, gewinnt kampflos, sonst entscheidet ein festes Los.
- **Admin:** Fristen verlängern, Sieger von Hand festlegen, Nachrücker einsetzen, neues Turnier vorbereiten.
- Die Datenbank-Regeln erlauben Schreiben nur bis Ende Februar 2027 (`firestore.rules`). Für einen späteren
  Cup das Datum dort verlängern und die Regeln in der Firebase-Konsole neu veröffentlichen.
