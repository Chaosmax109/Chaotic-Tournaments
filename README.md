# Chaotic Tournaments

Turniersoftware für jede Sportart und jedes Spiel, IRL oder Gaming.

**Öffentlicher Server:** [tournaments.chaotic-fun.de](https://tournaments.chaotic-fun.de)

Es gibt drei Teile:

| Teil | Adresse | Wofür |
|---|---|---|
| Zuschauerseite | `/` | Alle öffentlichen Turniere, Spielplan, Tabellen, Turnierbaum, Anmeldung, Beamer-Ansicht. Ohne Konto. |
| Verwaltung | `/verwaltung` | Anmelden, Turniere anlegen (über das **+**), verwalten, Ergebnisse eintragen, Helfer. |
| Windows-App | [Releases](../../releases/latest) | Die Verwaltung als eigenes Programm. Verbindet sich von selbst mit dem öffentlichen Server. |

**Wo liegt was?**
- **Anmeldung:** immer über das zentrale Supabase-Projekt (E-Mail und Passwort oder Discord). Ein Konto gilt auf allen Servern.
- **Turniere:** auf dem Server, mit dem man verbunden ist. Entweder auf einem selbst betriebenen Server (Datei oder eigene Datenbank) oder auf dem öffentlichen Server [tournaments.chaotic-fun.de](https://tournaments.chaotic-fun.de).

## Download

Die Windows-App gibt es unter [Releases](../../releases/latest):
- `Chaotic-Tournaments-Setup-<Version>.exe` installiert die App mit Startmenü-Eintrag.
- `Chaotic-Tournaments-<Version>-portable.exe` läuft ohne Installation.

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
| `SMTP_URL`, `KONTAKT_MAIL` | Schickt Nachrichten aus dem Kontaktformular zusätzlich per E-Mail an `KONTAKT_MAIL`, z. B. `smtp://name%40domain.de:PASSWORT@mail.domain.de:587`. Verschlüsselung ist Pflicht (`smtp://` mit STARTTLS, `smtps://` mit TLS). Absender ist der SMTP-Benutzer oder `KONTAKT_VON` |
| `TRUST_PROXY=1` | Nur hinter einem Reverse Proxy (z. B. Caddy, nginx) setzen |

## Kontaktformular

Im Dashboard unter *Website* einschalten. Danach steht *Kontakt* am Seitenende (`/kontakt`), und das Impressum verlinkt darauf. Nachrichten erscheinen im Dashboard unter *Nachrichten*, bis sie jemand als erledigt löscht. Mit `SMTP_URL` und `KONTAKT_MAIL` kommen sie zusätzlich per E-Mail. Server-Manager sehen sie nur, wenn der Betreiber den Bereich freigibt.

## Konto und Datenschutz

**Kontaktdaten bei der Anmeldung:** Wer sich mit Konto zu einem Turnier anmeldet (allein oder mit Team), wählt, ob die Turnierleitung seine E-Mail-Adresse und seinen Discord-Namen sieht. Standard ist bei beiden „Nein“. Die Zuschauerseite zeigt diese Angaben nie.

**Konto löschen:** Unter *Mein Konto → Konto löschen*. Gelöscht werden das Konto beim Anmeldedienst und auf dem Server, auf dem man gerade ist: Profil, Avatar, eigene Turniere und Anmeldungen zu Turnieren, die noch nicht begonnen haben. In laufenden oder beendeten Turnieren bleiben die Ergebnisse, der Name wird zu „Gelöschtes Konto“. Gegründete Teams gehen an das nächste Mitglied, ohne weitere Mitglieder werden sie gelöscht. Der einzige Betreiber eines Servers muss vorher einen anderen Betreiber ernennen.

Dafür muss im zentralen Supabase-Projekt einmal die Datei [`supabase/konto-loeschen.sql`](supabase/konto-loeschen.sql) im SQL Editor ausgeführt werden.

## Punkte und Bestenliste

- Beim Modus **Nach Punkten (Bestenliste)** gibt es keinen Spielplan. Alle sammeln Punkte für Aktionen, die Bestenliste entscheidet.
- In allen anderen Modi lässt sich unter Einstellungen zusätzlich „Punkte für Aktionen“ einschalten.
- Jedes Spiel hat Standard-Punkte, zum Beispiel Minecraft: Kill 1, Final Kill 3, Bett zerstört 5. Counter-Strike 2: Kill 2, Assist 1, Headshot 1. Der Betreiber ändert sie in der Spieleliste, jede Turnierleitung pro Turnier unter Einstellungen.
- Punkte vergeben Turnierleitung und Helfer unter **Verwalten → Punkte**. Bei Teams geht das auch pro Spieler, dann gibt es zusätzlich „Beste Spieler“. Jeder Eintrag lässt sich rückgängig machen.
- Die Bestenliste mit allen Teilnehmern aktualisiert sich live auf der Turnierseite, der Zuschauerseite und dem Beamer.
- **Lobby-Runden mit Verliererrunden** (z. B. Bedwars solo mit 32 Spielern): Alle werden auf Lobbys verteilt (Standard 8 Plätze, 4 kommen weiter, beides einstellbar). Wer in seiner Lobby die meisten Punkte holt, kommt weiter, die anderen spielen in den Verliererrunden um den Einzug ins Finale. Punkte gibt es pro Lobby, Leitung oder Helfer schließen eine Lobby ab, danach geht es automatisch weiter. Der Turnierbaum zeigt von Anfang an alle Runden mit den Spielern und kommenden Lobbys.
- **Verwalten** ist in Untertabs aufgeteilt: Übersicht, Teilnehmer bzw. Teams, Punkte, Helfer und Einstellungen.

## Private Turniere

Ein Turnier ohne Haken „Öffentlich“ ist privat und erscheint in keiner Liste. Jedes Turnier hat einen **Turniercode** (z. B. `KH64-VZ7C`). Die Turnierleitung kopiert ihn oder einen Einladungslink in der Übersicht. Wer den Code oben unter *Turniercode* eingibt, tritt bei. Dafür braucht man ein Konto; ohne Anmeldung wird der Code gemerkt und nach der Registrierung eingelöst.

Unter *Einstellungen* legt die Turnierleitung fest, ob Online-Anmeldungen **automatisch bestätigt** werden (Standard bei neuen Turnieren aus dem **+**-Assistenten) oder ob sie jede Anmeldung selbst bestätigt.

Bei „Es treten an“ gibt es *Teams und Einzelspieler* (Standard), *Nur Teams* und *Nur einzelne Spieler*.

## Teams

Jeder mit Konto kann unter *Verwaltung → Teams* ein Team erstellen, Mitglieder per E-Mail-Adresse hinzufügen und Discord, Website oder Stream hinterlegen. Bei Turnieren, in denen Teams antreten, meldet man unter *Anmelden* das Team an und wählt, welche Mitglieder mitspielen.

Es gibt vier Grundrollen: **Captain**, **Manager**, **Sponsor** und **Member**. Was jede Rolle darf (Team bearbeiten, Mitglieder hinzufügen/entfernen, Rollen vergeben, Rechte anpassen, zu Turnieren anmelden, Team löschen), legt der Betreiber im Dashboard unter *Team-Rollen* fest. Dort kann er auch weitere Rollen anlegen. Captains können die Rechte für ihr eigenes Team anpassen. Niemand kann dabei mehr Rechte vergeben, als er selbst hat. Wer ein Team gegründet hat, darf darin immer alles.

Teams lassen sich unter *Teams* durchsuchen. Wer mitmachen will, stellt auf der Teamseite eine **Beitrittsanfrage**; wer im Team das Recht „Mitglieder hinzufügen“ hat, nimmt sie an oder lehnt sie ab. Anfragen lassen sich pro Team abschalten. Mit dem Recht „Beitrittscodes erstellen“ erzeugt man **Beitrittscodes** (z. B. ABCD-EF23) mit Rolle, Anzahl der Nutzungen und Ablaufdatum. Wer so einen Code unter *Teams → Beitrittscode* eingibt, ist sofort im Team.

## Windows-App

Download unter [Releases](../../releases/latest). Selbst gebaut landen die Dateien in `desktop/dist`.

Beim Öffnen verbindet sich die App automatisch mit dem zuletzt genutzten Server, beim ersten Start mit dem öffentlichen Server `tournaments.chaotic-fun.de`. Ist der Server nicht erreichbar, versucht sie es eine Minute lang alle 5 Sekunden.

Die App ist nicht signiert. Windows zeigt deshalb beim ersten Start „Der Computer wurde durch Windows geschützt“. Dann auf *Weitere Informationen → Trotzdem ausführen* klicken.

**Dashboard:** Nur in der App gibt es das Dashboard (Menü *Chaotic Tournaments → Dashboard* oder Strg+D): Übersicht, Spieleliste mit Symbolen und Bildern, Nutzer und Rollen, Team-Rollen, Website-Texte. Betreiber sehen alle Bereiche. **Server-Manager** sehen nur die Bereiche, die der Betreiber unter *Server-Manager* freigibt (z. B. auch „Alle Turniere verwalten“ oder „Alle Teams verwalten“). Hinweis: Das ist eine Frage der Anzeige. Die Rechte prüft der Server über die Rolle, nicht darüber, ob jemand die App benutzt.

Server wechseln: Menü *Chaotic Tournaments → Server wechseln*. Der öffentliche Server steht immer oben in der Liste. Er ist in `desktop/main.js` bei `GLOBAL_SERVER` eingetragen und muss per HTTPS erreichbar sein.

**Neues Release:** Versionsnummer in `desktop/package.json` erhöhen, auf GitHub ein Release mit dem Tag `v<Version>` veröffentlichen (z. B. `v1.4.0`). GitHub Actions baut dann beide .exe unter Windows und hängt sie an das Release an (`.github/workflows/release.yml`).

Selbst bauen (in `desktop`): `npm install`, dann `npm run build`. Liegt der Ordner sehr tief, bricht der Installer-Bau wegen eines zu langen Pfads ab. Dann den Ordner `desktop` an einen kurzen Ort kopieren (z. B. `C:\tp`) und dort bauen.

## Entwicklung

- `npm test` führt alle Tests aus (Turnierlogik, Server mit lokaler Datei und mit PostgreSQL). Die Tests nutzen einen nachgebauten Anmeldedienst und berühren Supabase nie.
- `lib/engine.js` Turnierlogik, `lib/catalog.js` Standard-Spieleliste, `lib/store.js` Speicher, `server.js` Server, `public/` beide Websites.

## Geplant

- Verschiedene Sprachen
- Farben ändern bzw. Dark/Light Mode umschalten
- Zwei-Faktor-Authentifizierung (2FA)
- Signierte Windows-App (ohne SmartScreen-Warnung)
- Weitere Anmelde-Verbindungen: Google, Microsoft, Chess.com und weitere
