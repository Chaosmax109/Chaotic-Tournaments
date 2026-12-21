const liste = document.getElementById('liste');
const fehler = document.getElementById('fehler');
const zeigeFehler = (text) => { fehler.textContent = text; fehler.hidden = !text; };
const params = new URLSearchParams(location.search);
const box = document.getElementById('verbinden');
const statusText = document.getElementById('verbinde-text');
let automatisch = null; // Timer für den nächsten automatischen Versuch

// Zwischen „Verbinde mit …“ und der Serverauswahl umschalten
function zeigeWahl(wahl) {
  box.hidden = wahl;
  document.querySelectorAll('.waehlen').forEach((el) => { el.hidden = !wahl; });
}

async function verbinden(url, knopf) {
  zeigeFehler('');
  if (knopf) knopf.disabled = true;
  const r = await window.serverWahl.connect(url);
  if (knopf) knopf.disabled = false;
  if (r?.error) zeigeFehler(r.error);
  return !r?.error;
}

// Beim Start: mit dem zuletzt genutzten Server verbinden, bei Fehlern alle 5 Sekunden neu versuchen
async function wiederVerbinden(url, versuch = 1) {
  zeigeWahl(false);
  statusText.textContent = versuch === 1 ? `Verbinde mit ${url} …` : `Verbinde mit ${url} … (Versuch ${versuch})`;
  const r = await window.serverWahl.connect(url);
  if (!r?.error) return;
  zeigeFehler(`${url} ist gerade nicht erreichbar. Neuer Versuch in 5 Sekunden.`);
  if (versuch >= 12) {
    zeigeFehler(`${url} ist gerade nicht erreichbar. Läuft der Server?`);
    return zeigeWahl(true);
  }
  automatisch = setTimeout(() => wiederVerbinden(url, versuch + 1), 5000);
}

document.getElementById('abbrechen').onclick = async () => {
  clearTimeout(automatisch);
  zeigeFehler('');
  zeichne(await window.serverWahl.forget());
  zeigeWahl(true);
};

function zeichne({ servers }) {
  liste.replaceChildren(...servers.map((s) => {
    const li = document.createElement('li');
    const knopf = document.createElement('button');
    knopf.className = 'server';
    const name = document.createElement('strong');
    name.textContent = s.name === 'Turnierplan' ? 'Chaotic Tournaments' : (s.name || s.url);
    const adresse = document.createElement('span');
    adresse.textContent = s.global ? `${s.url} · Globaler Server` : s.url;
    knopf.append(name, adresse);
    knopf.onclick = () => verbinden(s.url, knopf);
    li.append(knopf);
    if (!s.global) {
      const weg = document.createElement('button');
      weg.textContent = 'Entfernen';
      weg.setAttribute('aria-label', `${s.name || s.url} aus der Liste entfernen`);
      weg.onclick = async () => zeichne(await window.serverWahl.remove(s.url));
      li.append(weg);
    }
    return li;
  }));
  liste.hidden = !servers.length || !box.hidden;
}

document.getElementById('neu').onsubmit = (e) => {
  e.preventDefault();
  verbinden(document.getElementById('adresse').value.trim(), e.submitter);
};

window.serverWahl.list().then((data) => {
  zeichne(data);
  const ziel = params.get('verbinde');
  if (params.get('fehler')) zeigeFehler(params.get('fehler'));
  if (ziel) wiederVerbinden(ziel);
  else zeigeWahl(true);
  liste.hidden = !data.servers.length || !box.hidden;
});
