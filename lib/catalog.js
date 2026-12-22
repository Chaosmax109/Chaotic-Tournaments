// Vordefinierte Spiele und Sportarten. Jeder Server kann die Liste in der Verwaltung ändern.
// Eine Unterart gibt Vorgaben für neue Turniere: wer antritt, wie gezählt wird, Spieldauer, Modus.
import { MODES, cleanPointRules } from './engine.js';

const v = (name, entrant, teamSize, score, draw, minutes, mode) => ({ name, entrant, teamSize, score, draw, minutes, mode });
const team = (name, size, score, draw, minutes, mode = 'gruppen') => v(name, 'teams', size, score, draw, minutes, mode);
const solo = (name, score, draw, minutes, mode = 'ko') => v(name, 'spieler', 1, score, draw, minutes, mode);

export const DEFAULT_CATALOG = {
  irl: [
    { name: 'Fußball', variants: [team('Kleinfeld', 5, 'Tore', true, 12), team('Halle', 5, 'Tore', true, 10), team('Großfeld', 11, 'Tore', true, 30), solo('Elfmeterschießen', 'Tore', false, 5)] },
    { name: 'Basketball', variants: [team('5 gegen 5', 5, 'Punkte', false, 20), team('3x3', 3, 'Punkte', false, 10)] },
    { name: 'Volleyball', variants: [team('Halle', 6, 'Sätze', false, 30), team('Beach', 2, 'Sätze', false, 25)] },
    { name: 'Handball', variants: [team('Halle', 7, 'Tore', true, 20), team('Beach', 4, 'Sätze', false, 20)] },
    { name: 'Tischtennis', variants: [solo('Einzel', 'Sätze', false, 20, 'gruppen'), team('Doppel', 2, 'Sätze', false, 20)] },
    { name: 'Badminton', variants: [solo('Einzel', 'Sätze', false, 25, 'gruppen'), team('Doppel', 2, 'Sätze', false, 25)] },
    { name: 'Tennis', variants: [solo('Einzel', 'Sätze', false, 60), team('Doppel', 2, 'Sätze', false, 60)] },
    { name: 'Darts', variants: [solo('501 Double Out', 'Legs', false, 20, 'doppelko'), solo('Cricket', 'Legs', false, 20, 'doppelko'), team('Team-Darts', 2, 'Legs', false, 25)] },
    { name: 'Billard', variants: [solo('8-Ball', 'Frames', false, 30, 'doppelko'), solo('9-Ball', 'Frames', false, 30, 'doppelko')] },
    { name: 'Schach', variants: [solo('Blitz', 'Punkte', true, 10, 'schweizer'), solo('Schnellschach', 'Punkte', true, 30, 'schweizer'), solo('Klassisch', 'Punkte', true, 120, 'schweizer')] },
    { name: 'Tischkicker', variants: [solo('Einzel', 'Tore', false, 10, 'doppelko'), team('Doppel', 2, 'Tore', false, 10, 'doppelko')] },
    { name: 'Bowling', variants: [solo('Einzel', 'Pins', false, 20, 'gruppen'), team('Team', 4, 'Pins', false, 40)] },
  ],
  gaming: [
    { name: 'EA Sports FC', variants: [solo('1 gegen 1', 'Tore', true, 15, 'gruppen'), team('2 gegen 2', 2, 'Tore', true, 15), team('Pro Clubs', 11, 'Tore', true, 20)] },
    { name: 'Counter-Strike 2', variants: [team('5 gegen 5', 5, 'Maps', false, 90, 'doppelko'), team('Wingman 2 gegen 2', 2, 'Runden', false, 30)] },
    { name: 'Valorant', variants: [team('5 gegen 5', 5, 'Maps', false, 90, 'doppelko')] },
    { name: 'League of Legends', variants: [team('5 gegen 5', 5, 'Spiele', false, 45, 'ko'), team('ARAM', 5, 'Spiele', false, 25, 'ko')] },
    { name: 'Dota 2', variants: [team('5 gegen 5', 5, 'Spiele', false, 60, 'ko')] },
    { name: 'Rocket League', variants: [solo('1 gegen 1', 'Tore', false, 10, 'doppelko'), team('2 gegen 2', 2, 'Tore', false, 10), team('3 gegen 3', 3, 'Tore', false, 10)] },
    { name: 'Overwatch 2', variants: [team('5 gegen 5', 5, 'Maps', false, 60, 'doppelko')] },
    { name: 'Super Smash Bros. Ultimate', variants: [solo('1 gegen 1', 'Spiele', false, 10, 'doppelko'), team('2 gegen 2', 2, 'Spiele', false, 15, 'doppelko')] },
    { name: 'Street Fighter 6', variants: [solo('1 gegen 1', 'Spiele', false, 10, 'doppelko')] },
    { name: 'Tekken 8', variants: [solo('1 gegen 1', 'Spiele', false, 10, 'doppelko')] },
    { name: 'Mario Kart 8 Deluxe', variants: [solo('1 gegen 1', 'Rennen', false, 10, 'doppelko'), team('2 gegen 2', 2, 'Punkte', false, 15, 'doppelko')] },
    { name: 'Mario Kart World', variants: [solo('1 gegen 1', 'Rennen', false, 10, 'doppelko'), team('2 gegen 2', 2, 'Punkte', false, 15, 'doppelko'), solo('Grand Prix', 'Punkte', true, 20, 'schweizer')] },
    { name: 'Schach (Chess.com)', variants: [solo('Bullet', 'Punkte', true, 5, 'schweizer'), solo('Blitz', 'Punkte', true, 10, 'schweizer')] },
    { name: 'Minecraft', variants: [solo('PvP 1 gegen 1', 'Runden', false, 10, 'doppelko'), team('Bedwars 4 gegen 4', 4, 'Runden', false, 25, 'ko'), team('SkyWars Teams', 2, 'Runden', false, 15)] },
    { name: 'Bopl Battle', variants: [solo('1 gegen 1', 'Runden', false, 10, 'doppelko'), team('2 gegen 2', 2, 'Runden', false, 15)] },
    { name: 'One-Armed Robber', variants: [team('Raubzug-Duell', 4, 'Beute', false, 30, 'liga'), team('2er-Team', 2, 'Beute', false, 30, 'liga')] },
    { name: 'Shred a Billion', variants: [solo('1 gegen 1', 'Punkte', false, 15, 'gruppen'), team('Team', 2, 'Punkte', false, 20)] },
    { name: 'theHunter: Call of the Wild', variants: [solo('Jagdwettbewerb', 'Trophäenpunkte', true, 60, 'schweizer'), team('Team-Jagd', 2, 'Trophäenpunkte', true, 60, 'liga')] },
    { name: 'Ghillie Wars', variants: [solo('1 gegen 1', 'Runden', false, 15, 'doppelko'), team('Teams', 4, 'Runden', false, 25)] },
    { name: 'Lethal Company', variants: [team('Quoten-Duell', 4, 'Schrottwert', false, 45, 'liga'), team('2er-Crew', 2, 'Schrottwert', false, 45, 'liga')] },
  ],
};

// Standard-Punkte für Aktionen (Turniere „nach Punkten“ und Bestenliste). Jede Turnierleitung kann sie anpassen.
const P = (list) => list.map(([name, points]) => ({ name, points }));
const GENERIC_POINTS = P([['Sieg', 3], ['Unentschieden', 1], ['Teilnahme', 1]]);
export const DEFAULT_POINTS = {
  'Fußball': P([['Tor', 3], ['Vorlage', 1], ['Zu null gespielt', 2], ['Sieg', 3]]),
  Basketball: P([['Korb (2 Punkte)', 2], ['Dreier', 3], ['Freiwurf', 1], ['Sieg', 3]]),
  Volleyball: P([['Ass', 2], ['Block', 1], ['Satzgewinn', 3], ['Sieg', 5]]),
  Handball: P([['Tor', 2], ['Vorlage', 1], ['Gehaltener Siebenmeter', 3], ['Sieg', 3]]),
  Darts: P([['180', 5], ['High Finish (über 100)', 3], ['Leg gewonnen', 2], ['Sieg', 5]]),
  Billard: P([['Frame gewonnen', 2], ['Break and Run', 5], ['Sieg', 5]]),
  Schach: P([['Sieg', 2], ['Remis', 1]]),
  Bowling: P([['Strike', 2], ['Spare', 1], ['Sieg', 5]]),
  'EA Sports FC': P([['Tor', 3], ['Vorlage', 2], ['Zu null gespielt', 2], ['Sieg', 5]]),
  'Counter-Strike 2': P([['Kill', 2], ['Assist', 1], ['Headshot', 1], ['Bombe gelegt', 2], ['Bombe entschärft', 3], ['Ace', 5], ['Rundensieg', 1], ['Mapsieg', 10]]),
  Valorant: P([['Kill', 2], ['Assist', 1], ['Spike gelegt', 2], ['Spike entschärft', 3], ['Ace', 5], ['Rundensieg', 1], ['Mapsieg', 10]]),
  'League of Legends': P([['Kill', 3], ['Assist', 1], ['Tod', -1], ['Turm zerstört', 2], ['Drache', 3], ['Baron', 5], ['Sieg', 10]]),
  'Dota 2': P([['Kill', 3], ['Assist', 1], ['Tod', -1], ['Turm zerstört', 2], ['Roshan', 5], ['Sieg', 10]]),
  'Rocket League': P([['Tor', 3], ['Vorlage', 2], ['Parade', 1], ['Sieg', 5]]),
  'Overwatch 2': P([['Elimination', 1], ['Final Blow', 2], ['Punkt erobert', 3], ['Sieg', 10]]),
  'Super Smash Bros. Ultimate': P([['KO', 2], ['Stock übrig am Ende', 1], ['Sieg', 5]]),
  'Street Fighter 6': P([['Runde gewonnen', 2], ['Perfect', 3], ['Sieg', 5]]),
  'Tekken 8': P([['Runde gewonnen', 2], ['Perfect', 3], ['Sieg', 5]]),
  'Mario Kart 8 Deluxe': P([['1. Platz', 15], ['2. Platz', 12], ['3. Platz', 10], ['4. Platz', 8], ['5. bis 8. Platz', 4], ['Ins Ziel gekommen', 1]]),
  'Mario Kart World': P([['1. Platz', 15], ['2. Platz', 12], ['3. Platz', 10], ['4. Platz', 8], ['5. bis 12. Platz', 4], ['Ins Ziel gekommen', 1]]),
  'Schach (Chess.com)': P([['Sieg', 2], ['Remis', 1]]),
  Minecraft: P([['Kill', 1], ['Final Kill', 3], ['Bett zerstört', 5], ['Runde überlebt', 2], ['Sieg', 10]]),
  'Bopl Battle': P([['Kill', 1], ['Rundensieg', 3], ['Sieg', 5]]),
  'One-Armed Robber': P([['Beute (je 1.000 $)', 1], ['Entkommen', 3], ['Erwischt', -2], ['Sieg', 5]]),
  'Shred a Billion': P([['Trick', 1], ['Combo', 3], ['Sieg', 5]]),
  'theHunter: Call of the Wild': P([['Abschuss', 1], ['Bronze-Trophäe', 1], ['Silber-Trophäe', 3], ['Gold-Trophäe', 5], ['Diamant-Trophäe', 10]]),
  'Ghillie Wars': P([['Kill', 1], ['Headshot', 2], ['Rundensieg', 3], ['Sieg', 5]]),
  'Lethal Company': P([['Schrott (je 100 Wert)', 1], ['Überlebt', 3], ['Quote erfüllt', 5], ['Gestorben', -2]]),
};

// Standard-Symbole. Betreiber können je Spiel ein anderes Symbol oder ein eigenes Bild setzen.
export const ICONS = {
  'Fußball': '⚽', Basketball: '🏀', Volleyball: '🏐', Handball: '🤾', Tischtennis: '🏓', Badminton: '🏸', Tennis: '🎾', Darts: '🎯',
  Billard: '🎱', Schach: '♟️', Tischkicker: '⚽', Bowling: '🎳', 'EA Sports FC': '⚽', 'Counter-Strike 2': '🔫', Valorant: '🎯',
  'League of Legends': '🧙', 'Dota 2': '🛡️', 'Rocket League': '🚗', 'Overwatch 2': '🦾', 'Super Smash Bros. Ultimate': '🥊',
  'Street Fighter 6': '🥋', 'Tekken 8': '🥋', 'Mario Kart 8 Deluxe': '🏎️', 'Mario Kart World': '🏁', 'Schach (Chess.com)': '♞', Minecraft: '⛏️', 'Bopl Battle': '🟢',
  'One-Armed Robber': '💰', 'Shred a Billion': '🛹', 'theHunter: Call of the Wild': '🦌', 'Ghillie Wars': '🌿', 'Lethal Company': '👾',
};
export const IMAGE_ID = /^[a-f0-9]{32}$/;
// Offizielle Titelbilder von Steam (App-Nummer). Der Server lädt sie einmal und speichert sie selbst.
export const STEAM_APPS = {
  'EA Sports FC': 3405690, 'Counter-Strike 2': 730, 'Dota 2': 570, 'Rocket League': 252950, 'Overwatch 2': 2357570,
  'Street Fighter 6': 1364780, 'Tekken 8': 1778820, 'Bopl Battle': 1686940, 'One-Armed Robber': 2551020, 'Shred a Billion': 5472080,
  'theHunter: Call of the Wild': 518790, 'Ghillie Wars': 5211690, 'Lethal Company': 1966720,
};
export const STEAM_IMAGE = /^steam:(\d{1,10})$/;
// Logos und Bilder von den offiziellen Seiten der Spiele. fit: 'contain' = ganzes Logo auf Markenfarbe zeigen.
export const WEB_IMAGES = {
  chesscom: { name: 'Chess.com', url: 'https://www.chess.com/bundles/web/images/brand/chesscom_pawn.png', fit: 'contain', bg: '#312e2b' },
  minecraft: { name: 'Minecraft', url: 'https://www.minecraft.net/content/dam/minecraftnet/games/minecraft/logos/Global-Header_MCPrimary-Logo_300x51_no-fixed-dimension.svg', fit: 'contain', bg: '#3c8527' },
  valorant: { name: 'Valorant', url: 'https://cmsassets.rgpub.io/sanity/images/dsfx7636/news/7b76209193f1bfe190d3ae6ef8728328870be9c3-736x138.png', fit: 'contain', bg: '#ff4655' },
  mk8: { name: 'Mario Kart 8 Deluxe', url: 'https://assets.nintendo.com/image/upload/c_fill,w_1200/q_auto/f_jpg/store/software/switch/70010000000153/de697f487a36d802dd9a5ff0341f717c8486221f2f1219b675af37aca63bc453', fit: 'cover', bg: '#000' },
  mkworld: { name: 'Mario Kart World', url: 'https://assets.nintendo.com/image/upload/c_fill,w_1200/q_auto/f_jpg/store/software/switch2/70010000095431/0485f410193ca12f92a2f615ea608bb437540f321bd05e464593c33fefa09bf2', fit: 'cover', bg: '#000' },
  smash: { name: 'Super Smash Bros. Ultimate', url: 'https://assets.nintendo.com/image/upload/c_fill,w_1200/q_auto/f_jpg/store/software/switch/70010000012332/ac4d1fc9824876ce756406f0525d50c57ded4b2a666f6dfe40a6ac5c3563fad9', fit: 'cover', bg: '#000' },
  lol: { name: 'League of Legends', url: 'https://cmsassets.rgpub.io/sanity/images/dsfx7636/content_organization_live/bdc123b2cae1ff76fea465b287240cab8f3208a7-1200x630.jpg', fit: 'cover', bg: '#0a1428' },
};
export const WEB_IMAGE = /^web:([a-z0-9]{1,20})$/;
const WEB_DEFAULTS = { 'Schach (Chess.com)': 'chesscom', Minecraft: 'minecraft', Valorant: 'valorant', 'League of Legends': 'lol',
  'Mario Kart 8 Deluxe': 'mk8', 'Mario Kart World': 'mkworld', 'Super Smash Bros. Ultimate': 'smash' };
// Alte Namen, die durch neue ersetzt wurden
export const RENAMED = { 'Schach online': 'Schach (Chess.com)' };
// Bild eines Spiels: eigenes Bild, Steam-Bild, 'none' (bewusst keins) oder leer (= Standard)
function gameImage(name, raw) {
  const v = String(raw ?? '');
  if (IMAGE_ID.test(v) || STEAM_IMAGE.test(v) || v === 'none' || (WEB_IMAGE.test(v) && WEB_IMAGES[v.slice(4)])) return v;
  if (WEB_DEFAULTS[name]) return `web:${WEB_DEFAULTS[name]}`;
  return STEAM_APPS[name] ? `steam:${STEAM_APPS[name]}` : '';
}

const text = (x, max) => String(x ?? '').trim().slice(0, max);
const int = (x, min, max, dflt) => (Number.isInteger(Number(x)) && x !== '' && x !== null ? Math.min(max, Math.max(min, Number(x))) : dflt);

function variant(x) {
  const name = text(x?.name, 60);
  if (!name) return null;
  return {
    name,
    entrant: ['spieler', 'beides'].includes(x.entrant) ? x.entrant : 'teams',
    teamSize: int(x.teamSize, 1, 50, 1),
    score: text(x.score, 20) || 'Punkte',
    draw: Boolean(x.draw),
    minutes: int(x.minutes, 1, 600, 15),
    mode: MODES.includes(x.mode) ? x.mode : 'gruppen',
  };
}

// Bringt eine eingeschickte Liste in eine sichere, vollständige Form
export function normalizeCatalog(input) {
  const out = {};
  for (const kind of ['irl', 'gaming']) {
    const games = Array.isArray(input?.[kind]) ? input[kind] : [];
    const seen = new Set();
    out[kind] = games.slice(0, 200).flatMap((g) => {
      let name = text(g?.name, 60);
      if (RENAMED[name] && !games.some((x) => x?.name === RENAMED[name])) name = RENAMED[name];
      if (!name || seen.has(name.toLowerCase())) return [];
      seen.add(name.toLowerCase());
      const variants = (Array.isArray(g.variants) ? g.variants : []).slice(0, 30).map(variant).filter(Boolean);
      const icon = g.icon === undefined ? ICONS[name] ?? (kind === 'irl' ? '🏆' : '🎮') : text(g.icon, 8);
      const points = cleanPointRules(Array.isArray(g.points) ? g.points : DEFAULT_POINTS[name] ?? GENERIC_POINTS);
      return [{ name, hidden: Boolean(g.hidden), icon, image: gameImage(name, g.image), variants, points }];
    });
  }
  return out;
}
