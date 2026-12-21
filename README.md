# Chaotic Tournaments

Turniersoftware für jede Sportart und jedes Spiel, IRL oder Gaming.

Es gibt drei Teile:

| Teil | Adresse | Wofür |
|---|---|---|
| Zuschauerseite | `/` | Alle öffentlichen Turniere, Spielplan, Tabellen, Turnierbaum, Anmeldung, Beamer-Ansicht. Ohne Konto. |
| Verwaltung | `/verwaltung` | Anmelden, Turniere anlegen (über das **+**), verwalten, Ergebnisse eintragen, Helfer. |
| Windows-App | [Releases](../../releases/latest) | Die Verwaltung als eigenes Programm. Man wählt beim Start den Server. |

**Wo liegt was?**
- **Anmeldung:** immer über das zentrale Supabase-Projekt (E-Mail und Passwort oder Discord). Ein Konto gilt auf allen Servern.
- **Turniere:** auf dem Server, mit dem man verbunden ist. Entweder auf einem selbst betriebenen Server (Datei oder eigene Datenbank) oder auf dem globalen Server, sobald es ihn gibt.

## Download

Die Windows-App gibt es unter [Releases](../../releases/latest):
- `Chaotic-Tournaments-Setup-1.3.0.exe` installiert die App mit Startmenü-Eintrag.
- `Chaotic-Tournaments-1.3.0-portable.exe` läuft ohne Installation.

## Rollen

- **Jeder mit Konto** darf Turniere anlegen und verwaltet seine eigenen.
- **Helfer** fügt der Besitzer pro Turnier hinzu (per E-Mail oder Name). Sie dürfen nur Ergebnisse eintragen. Sie müssen sich vorher einmal auf dem Server angemeldet haben.
- **Betreiber** eines Servers dürfen alle Turniere bearbeiten, Betreiber ernennen, Impressum und Datenschutz pflegen und die **Spieleliste** (IRL und Gaming, mit Spielarten) bearbeiten. Betreiber wird man mit dem **Einrichtungscode**, der beim Start im Serverfenster steht.

## Eigenen Server einrichten

**Windows:** Rechtsklick auf `server-einrichten.ps1` → *Mit PowerShell ausführen*. Das Skript prüft Node.js, lädt die Programmteile, fragt Port, Erreichbarkeit und Speicherort ab, richtet auf Wunsch Firewall und Autostart ein und zeigt den Einrichtungscode. Später startet man den Server mit `start.bat`.

**Linux (Docker):** `sh server-einrichten.sh`. Mit eigener Domain gibt es automatisch HTTPS (Caddy). Danach läuft der Server dauerhaft und startet nach einem Neustart von selbst.

Danach: `/verwaltung` öffnen, anmelden, Einrichtungscode eingeben.

### Einstellungen in `.env`

| Name | Bedeutung |
|---|---|
| `PORT`, `HOST` | Port und Erreichbarkeit (`127.0.0.1` = nur dieser PC, `0.0.0.0` = alle Geräte) |
| `DATABASE_URL` | Eigene PostgreSQL- oder Supabase-Datenbank. Ohne diese Zeile: Datei `data/turnier.db` |
| `SETUP_CODE` | Fester Einrichtungscode (sonst bei jedem Start neu) |
| `SUPABASE_PUBLISHABLE_KEY` | Öffentlicher Schlüssel des Anmeldedienstes. Entfällt, wenn er in `server.js` bei `PUBLIC_KEY` steht |
| `LOGIN_PROVIDERS` | Angebotene Anmeldungen, Standard `email`. Später z. B. `email,azure,google,discord`, sobald diese in Supabase eingerichtet sind |
| `TRUST_PROXY=1` | Nur hinter einem Reverse Proxy (z. B. Caddy, nginx) setzen |

## Anmeldedienst (einmalig, für den Betreiber des Supabase-Projekts)

Im Supabase-Dashboard des Projekts:

1. **Project Settings → API Keys:** den *Publishable key* kopieren und in `server.js` bei `PUBLIC_KEY` eintragen (oder in `.env`). Er ist öffentlich, das ist so gedacht.
2. **Authentication → Sign In / Providers:**
   - *Email* aktivieren.
   - *Azure* (= Microsoft), *Google* und *Discord* aktivieren. Für jeden braucht man eine App beim jeweiligen Anbieter (Client-ID und Secret). Als Callback-Adresse dort `https://iecdxpstijmcettrzgqz.supabase.co/auth/v1/callback` eintragen. Bei Azure als Tenant `common` nehmen, damit private und Firmenkonten gehen.
3. **Authentication → URL Configuration → Redirect URLs:** eintragen
   - `http://127.0.0.1:53682/rueckmeldung` (Windows-App)
   - `http://localhost:3000/verwaltung` (eigener PC)
   - die Adresse jedes Servers mit `/verwaltung` am Ende, z. B. `https://turniere.meinverein.de/verwaltung`, und später die des globalen Servers.
   Bei *Site URL* die Hauptadresse eintragen; dorthin führen die Links in Bestätigungs-E-Mails.
4. Empfohlen: unter *Authentication → Sign In / Providers → Email* „Secure password change“ einschalten.

**Wichtig:** Ein selbst betriebener Server sieht die Anmeldeschlüssel seiner Nutzer und könnte damit in ihrem Namen andere Server bedienen. Man sollte sich also nur auf Servern anmelden, deren Betreiber man vertraut.

## Private Turniere

Ein Turnier ohne Haken „Öffentlich“ ist privat und erscheint in keiner Liste. Jedes Turnier hat einen **Turniercode** (z. B. `KH64-VZ7C`). Die Turnierleitung kopiert ihn oder einen Einladungslink in der Übersicht. Wer den Code oben unter *Turniercode* eingibt, tritt bei. Dafür braucht man ein Konto; ohne Anmeldung wird der Code gemerkt und nach der Registrierung eingelöst.

Bei „Es treten an“ gibt es *Teams und Einzelspieler* (Standard), *Nur Teams* und *Nur einzelne Spieler*.

## Teams

Jeder mit Konto kann unter *Verwaltung → Teams* ein Team erstellen, Mitglieder per E-Mail-Adresse hinzufügen und Discord, Website oder Stream hinterlegen. Bei Turnieren, in denen Teams antreten, meldet man unter *Anmelden* das Team an und wählt, welche Mitglieder mitspielen.

Es gibt vier Grundrollen: **Captain**, **Manager**, **Sponsor** und **Member**. Was jede Rolle darf (Team bearbeiten, Mitglieder hinzufügen/entfernen, Rollen vergeben, Rechte anpassen, zu Turnieren anmelden, Team löschen), legt der Betreiber im Dashboard unter *Team-Rollen* fest. Dort kann er auch weitere Rollen anlegen. Captains können die Rechte für ihr eigenes Team anpassen. Niemand kann dabei mehr Rechte vergeben, als er selbst hat. Wer ein Team gegründet hat, darf darin immer alles.

Teams lassen sich unter *Teams* durchsuchen. Wer mitmachen will, stellt auf der Teamseite eine **Beitrittsanfrage**; wer im Team das Recht „Mitglieder hinzufügen“ hat, nimmt sie an oder lehnt sie ab. Anfragen lassen sich pro Team abschalten. Mit dem Recht „Beitrittscodes erstellen“ erzeugt man **Beitrittscodes** (z. B. ABCD-EF23) mit Rolle, Anzahl der Nutzungen und Ablaufdatum. Wer so einen Code unter *Teams → Beitrittscode* eingibt, ist sofort im Team.

## Windows-App

Download unter [Releases](../../releases/latest). Selbst gebaut landen die Dateien in `desktop/dist`.

Beim Öffnen verbindet sich die App automatisch wieder mit dem zuletzt genutzten Server. Ist er nicht erreichbar, versucht sie es eine Minute lang alle 5 Sekunden.

Die App ist nicht signiert. Windows zeigt deshalb beim ersten Start „Der Computer wurde durch Windows geschützt“. Dann auf *Weitere Informationen → Trotzdem ausführen* klicken.

**Dashboard:** Nur in der App gibt es das Dashboard (Menü *Chaotic Tournaments → Dashboard* oder Strg+D): Übersicht, Spieleliste mit Symbolen und Bildern, Nutzer und Rollen, Team-Rollen, Website-Texte. Betreiber sehen alle Bereiche. **Server-Manager** sehen nur die Bereiche, die der Betreiber unter *Server-Manager* freigibt (z. B. auch „Alle Turniere verwalten“ oder „Alle Teams verwalten“). Hinweis: Das ist eine Frage der Anzeige. Die Rechte prüft der Server über die Rolle, nicht darüber, ob jemand die App benutzt.

Server wechseln: Menü *Chaotic Tournaments → Server wechseln*. Den globalen Server später in `desktop/main.js` bei `GLOBAL_SERVER` eintragen, dann steht er immer oben in der Liste.

Neu bauen (in `desktop`): `npm install`, dann `npm run build`. Liegt der Ordner sehr tief, bricht der Installer-Bau wegen eines zu langen Pfads ab. Dann den Ordner `desktop` an einen kurzen Ort kopieren (z. B. `C:\tp`) und dort bauen.

## Entwicklung

- `npm test` führt alle Tests aus (Turnierlogik, Server mit lokaler Datei und mit PostgreSQL). Die Tests nutzen einen nachgebauten Anmeldedienst und berühren Supabase nie.
- `lib/engine.js` Turnierlogik, `lib/catalog.js` Standard-Spieleliste, `lib/store.js` Speicher, `server.js` Server, `public/` beide Websites.

## Geplant

- Verschiedene Sprachen
- Farben ändern bzw. Dark/Light Mode umschalten
- Zwei-Faktor-Authentifizierung (2FA)
- Öffentlicher Server, im Installer automatisch ausgewählt
- Weitere Anmelde-Verbindungen: Google, Microsoft, Chess.com und weitere
