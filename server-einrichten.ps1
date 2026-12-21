# Richtet einen eigenen Turnier-Server unter Windows ein.
# Start: Rechtsklick auf diese Datei -> "Mit PowerShell ausführen"
# oder in PowerShell:  powershell -ExecutionPolicy Bypass -File .\server-einrichten.ps1

$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot

function Frage([string]$text, [string]$vorgabe) {
    $antwort = Read-Host "$text [$vorgabe]"
    if ([string]::IsNullOrWhiteSpace($antwort)) { return $vorgabe }
    return $antwort.Trim()
}
function JaNein([string]$text, [bool]$vorgabe) {
    $v = if ($vorgabe) { 'j' } else { 'n' }
    return (Frage "$text (j/n)" $v) -match '^[jy]'
}
function Ende([string]$text) {
    Write-Host ""
    Write-Host $text -ForegroundColor Red
    Read-Host "Enter zum Schließen"
    exit 1
}

Write-Host ""
Write-Host "  Chaotic Tournaments - eigenen Server einrichten" -ForegroundColor Cyan
Write-Host "  Turniere werden auf diesem Server gespeichert. Die Anmeldung läuft über den zentralen Anmeldedienst."
Write-Host ""

# 1. Node.js prüfen
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
    if (Get-Command winget -ErrorAction SilentlyContinue) {
        if (JaNein "Node.js fehlt. Jetzt mit winget installieren?" $true) {
            winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements
            Ende "Node.js ist installiert. Bitte dieses Fenster schließen und das Skript neu starten."
        }
    }
    Ende "Bitte zuerst Node.js ab Version 24 installieren: https://nodejs.org"
}
$version = [int]((node -v) -replace '^v(\d+).*', '$1')
if ($version -lt 24) { Ende "Node.js $(node -v) ist zu alt. Bitte Version 24 oder neuer installieren: https://nodejs.org" }
Write-Host "Node.js $(node -v) gefunden." -ForegroundColor Green

# 2. Programmteile laden
Write-Host "Lade Programmteile ..."
npm install --omit=dev --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { Ende "Die Installation der Programmteile ist fehlgeschlagen." }

# 3. Einstellungen abfragen
$schreiben = $true
if (Test-Path .env) {
    $schreiben = JaNein "Es gibt schon Einstellungen (.env). Neu einrichten und überschreiben?" $false
}
if ($schreiben) {
    $port = Frage "Port" "3000"
    while ($port -notmatch '^\d{2,5}$' -or [int]$port -gt 65535) { $port = Frage "Bitte eine Zahl zwischen 10 und 65535" "3000" }

    Write-Host ""
    Write-Host "Soll der Server auch von anderen Geräten (Handy, Beamer-PC, Internet) erreichbar sein?"
    Write-Host "Nein = nur auf diesem PC. Für Zugriff aus dem Internet brauchst du zusätzlich eine Portfreigabe im Router."
    $extern = JaNein "Von anderen Geräten erreichbar" $true
    $hostIp = if ($extern) { '0.0.0.0' } else { '127.0.0.1' }

    Write-Host ""
    Write-Host "Wo sollen die Turniere gespeichert werden?"
    Write-Host "  1 = in einer Datei auf diesem PC (empfohlen, nichts weiter nötig)"
    Write-Host "  2 = in einer eigenen PostgreSQL- oder Supabase-Datenbank"
    $db = Frage "Auswahl" "1"
    $dbUrl = ''
    if ($db -eq '2') {
        Write-Host "Adresse der Datenbank, z. B. postgresql://benutzer:passwort@host:5432/postgres"
        Write-Host "Sonderzeichen im Passwort umschreiben: @ = %40, # = %23, / = %2F, : = %3A"
        $sicher = Read-Host "Datenbank-Adresse" -AsSecureString
        $dbUrl = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sicher))
        if ($dbUrl -notmatch '^postgres(ql)?://') { Ende "Das ist keine PostgreSQL-Adresse." }
    }

    # Anmeldeschlüssel nur abfragen, wenn er nicht fest im Programm steht
    $key = ''
    if ((Get-Content server.js -Raw) -match "const PUBLIC_KEY = '';") {
        Write-Host ""
        Write-Host "Öffentlicher Schlüssel des Anmeldedienstes (beginnt mit sb_publishable_)."
        Write-Host "Den bekommst du von dem, der den Anmeldedienst betreibt."
        $key = Frage "Schlüssel" ""
    }

    $code = Get-Random -Minimum 100000 -Maximum 999999
    $zeilen = @(
        "# Erstellt von server-einrichten.ps1",
        "PORT=$port",
        "HOST=$hostIp",
        "SETUP_CODE=$code"
    )
    if ($key) { $zeilen += "SUPABASE_PUBLISHABLE_KEY=$key" }
    if ($dbUrl) { $zeilen += "DATABASE_URL=$dbUrl" }
    # Ohne BOM speichern, sonst liest Node die erste Zeile falsch
    [IO.File]::WriteAllText((Join-Path $PSScriptRoot '.env'), ($zeilen -join "`n") + "`n", (New-Object Text.UTF8Encoding $false))
    Write-Host "Einstellungen gespeichert." -ForegroundColor Green

    if ($extern) {
        Write-Host ""
        Write-Host "Damit andere Geräte durchkommen, braucht die Windows-Firewall eine Freigabe."
        if (JaNein "Freigabe jetzt einrichten (fragt nach Administratorrechten)?" $true) {
            $befehl = "New-NetFirewallRule -DisplayName 'Chaotic Tournaments Port $port' -Direction Inbound -Protocol TCP -LocalPort $port -Action Allow -Profile Private,Domain"
            try { Start-Process powershell -Verb RunAs -Wait -ArgumentList '-NoProfile', '-Command', $befehl }
            catch { Write-Host "Freigabe übersprungen." -ForegroundColor Yellow }
        }
    }
}

# 4. Autostart
Write-Host ""
$startup = Join-Path ([Environment]::GetFolderPath('Startup')) 'Chaotic-Tournaments-Server.lnk'
if (JaNein "Server automatisch starten, wenn du dich bei Windows anmeldest?" (Test-Path $startup)) {
    $shell = New-Object -ComObject WScript.Shell
    $link = $shell.CreateShortcut($startup)
    $link.TargetPath = Join-Path $PSScriptRoot 'start.bat'
    $link.WorkingDirectory = $PSScriptRoot
    $link.WindowStyle = 7
    $link.Save()
    Write-Host "Autostart eingerichtet." -ForegroundColor Green
} elseif (Test-Path $startup) {
    Remove-Item $startup
    Write-Host "Autostart entfernt."
}

# 5. Zusammenfassung
$einstellungen = @{}
Get-Content .env | Where-Object { $_ -match '^\s*([A-Z_]+)=(.*)$' } | ForEach-Object { $einstellungen[$Matches[1]] = $Matches[2] }
$p = if ($einstellungen.PORT) { $einstellungen.PORT } else { '3000' }
Write-Host ""
Write-Host "  Fertig!" -ForegroundColor Green
Write-Host "  Zuschauerseite:  http://localhost:$p"
Write-Host "  Verwaltung:      http://localhost:$p/verwaltung"
if ($einstellungen.HOST -eq '0.0.0.0') {
    $ip = (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -notmatch '^(127\.|169\.254\.)' -and $_.PrefixOrigin -ne 'WellKnown' } | Select-Object -First 1).IPAddress
    if ($ip) { Write-Host "  Im Heimnetz:     http://${ip}:$p" }
}
if ($einstellungen.SETUP_CODE) {
    Write-Host ""
    Write-Host "  Einrichtungscode: $($einstellungen.SETUP_CODE)" -ForegroundColor Yellow
    Write-Host "  Melde dich in der Verwaltung an und gib diesen Code ein. Dann bist du Betreiber dieses Servers."
}
Write-Host ""
Write-Host ""
if (JaNein "Server jetzt starten?" $true) {
    Start-Process -FilePath (Join-Path $PSScriptRoot 'start.bat') -WorkingDirectory $PSScriptRoot
}
