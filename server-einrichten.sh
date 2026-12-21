#!/bin/sh
# Richtet einen eigenen Turnier-Server unter Linux mit Docker ein.
# Start:  sh server-einrichten.sh
set -eu
cd "$(dirname "$0")"

frage() { # frage "Text" "Vorgabe" -> Antwort in $ANTWORT
  printf '%s [%s]: ' "$1" "$2"
  read -r ANTWORT || ANTWORT=''
  [ -n "$ANTWORT" ] || ANTWORT="$2"
}
janein() { frage "$1 (j/n)" "$2"; case "$ANTWORT" in [jJyY]*) return 0 ;; *) return 1 ;; esac; }
ende() { printf '\n%s\n' "$1" >&2; exit 1; }

printf '\n  Chaotic Tournaments - eigenen Server einrichten\n'
printf '  Turniere werden auf diesem Server gespeichert. Die Anmeldung läuft über den zentralen Anmeldedienst.\n\n'

command -v docker >/dev/null 2>&1 || ende "Docker fehlt. Anleitung: https://docs.docker.com/engine/install/"
docker compose version >/dev/null 2>&1 || ende "Docker Compose fehlt. Bitte das Paket docker-compose-plugin installieren."
SUDO=''
docker info >/dev/null 2>&1 || SUDO='sudo'

SCHREIBEN=1
if [ -f .env ]; then
  janein "Es gibt schon Einstellungen (.env). Neu einrichten und überschreiben?" "n" || SCHREIBEN=0
fi

if [ "$SCHREIBEN" = 1 ]; then
  printf '\nHat der Server eine eigene Domain (z. B. turniere.meinverein.de), die schon auf diesen Rechner zeigt?\n'
  printf 'Dann richte ich HTTPS mit einem kostenlosen Zertifikat ein (Ports 80 und 443 müssen frei sein).\n'
  frage "Domain (leer lassen für keine)" ""
  DOMAIN=$ANTWORT
  case "$DOMAIN" in *[!A-Za-z0-9.-]*) ende "Die Domain enthält ungültige Zeichen." ;; esac

  if [ -n "$DOMAIN" ]; then
    PUBLIC_PORT=3000; BIND=127.0.0.1
  else
    frage "Port" "3000"; PUBLIC_PORT=$ANTWORT
    case "$PUBLIC_PORT" in ''|*[!0-9]*) ende "Der Port muss eine Zahl sein." ;; esac
    BIND=0.0.0.0
  fi

  printf '\nWo sollen die Turniere gespeichert werden?\n  1 = in einer Datei auf diesem Server (empfohlen)\n  2 = in einer eigenen PostgreSQL- oder Supabase-Datenbank\n'
  frage "Auswahl" "1"
  DB_URL=''
  if [ "$ANTWORT" = 2 ]; then
    printf 'Datenbank-Adresse (postgresql://benutzer:passwort@host:5432/postgres): '
    stty -echo 2>/dev/null || true; read -r DB_URL; stty echo 2>/dev/null || true; printf '\n'
    case "$DB_URL" in postgres://*|postgresql://*) ;; *) ende "Das ist keine PostgreSQL-Adresse." ;; esac
  fi

  KEY=''
  if grep -q "const PUBLIC_KEY = '';" server.js; then
    printf '\nÖffentlicher Schlüssel des Anmeldedienstes (beginnt mit sb_publishable_).\nDen bekommst du von dem, der den Anmeldedienst betreibt.\n'
    frage "Schlüssel" ""; KEY=$ANTWORT
  fi

  CODE=$(od -An -N4 -tu4 /dev/urandom | tr -d ' ' | awk '{ printf "%06d", 100000 + $1 % 900000 }')
  umask 077
  {
    echo "# Erstellt von server-einrichten.sh"
    echo "PUBLIC_PORT=$PUBLIC_PORT"
    echo "BIND=$BIND"
    echo "SETUP_CODE=$CODE"
    [ -n "$DOMAIN" ] && echo "DOMAIN=$DOMAIN" && echo "TRUST_PROXY=1" && echo "COMPOSE_PROFILES=https"
    [ -n "$KEY" ] && echo "SUPABASE_PUBLISHABLE_KEY=$KEY"
    [ -n "$DB_URL" ] && echo "DATABASE_URL=$DB_URL"
    true
  } > .env
  printf 'Einstellungen gespeichert.\n'
fi

printf '\nStarte den Server (das erste Mal dauert es etwas) ...\n'
$SUDO docker compose up -d --build

PUBLIC_PORT=$(sed -n 's/^PUBLIC_PORT=//p' .env); DOMAIN=$(sed -n 's/^DOMAIN=//p' .env); CODE=$(sed -n 's/^SETUP_CODE=//p' .env)
if [ -n "$DOMAIN" ]; then ADRESSE="https://$DOMAIN"; else ADRESSE="http://$(hostname -I 2>/dev/null | awk '{print $1}'):${PUBLIC_PORT:-3000}"; fi
printf '\n  Fertig!\n  Zuschauerseite:  %s\n  Verwaltung:      %s/verwaltung\n' "$ADRESSE" "$ADRESSE"
[ -n "$CODE" ] && printf '\n  Einrichtungscode: %s\n  Melde dich in der Verwaltung an und gib diesen Code ein. Dann bist du Betreiber dieses Servers.\n' "$CODE"
printf '\n  Der Server startet nach einem Neustart von selbst.\n  Anzeigen der Meldungen:  docker compose logs -f\n  Aktualisieren:           git pull bzw. neue Dateien kopieren, dann: docker compose up -d --build\n'
