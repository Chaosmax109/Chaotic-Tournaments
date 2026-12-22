// Datenspeicher: Supabase (Postgres), wenn DATABASE_URL gesetzt ist, sonst eine lokale Datei.
// Beide verstehen dasselbe SQL mit $1, $2 ... als Platzhaltern.
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

// Eigenes Schema: "public" wäre bei Supabase über die Daten-API von außen erreichbar.
// RLS ohne Regeln sperrt zusätzlich alle außer dem Datenbankbesitzer aus.
const TABLES = ['profiles', 'tournaments', 'settings', 'teams', 'images', 'messages'];
export const POSTGRES_SCHEMA = [
  'CREATE SCHEMA IF NOT EXISTS turnier',
  // Konten liegen in Supabase Auth; hier stehen nur Anzeigename und Rolle auf diesem Server
  'CREATE TABLE IF NOT EXISTS turnier.profiles (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, role TEXT NOT NULL, seen BIGINT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS turnier.tournaments (slug TEXT PRIMARY KEY, created BIGINT NOT NULL, rev INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS turnier.settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS turnier.teams (id TEXT PRIMARY KEY, created BIGINT NOT NULL, rev INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL)',
  // Hochgeladene Bilder (Avatare, Team-Logos, Spiel-Bilder), klein gerechnet im Browser
  'CREATE TABLE IF NOT EXISTS turnier.images (id TEXT PRIMARY KEY, owner TEXT NOT NULL, mime TEXT NOT NULL, data TEXT NOT NULL, created BIGINT NOT NULL)',
  // Offene Nachrichten aus dem Kontaktformular; erledigte werden gelöscht
  'CREATE TABLE IF NOT EXISTS turnier.messages (id TEXT PRIMARY KEY, created BIGINT NOT NULL, data TEXT NOT NULL)',
  'ALTER TABLE turnier.profiles ADD COLUMN IF NOT EXISTS avatar TEXT',
  // Name des verbundenen Discord-Kontos (leer = nicht verbunden)
  'ALTER TABLE turnier.profiles ADD COLUMN IF NOT EXISTS discord TEXT',
  ...TABLES.map((t) => `ALTER TABLE turnier.${t} ENABLE ROW LEVEL SECURITY`),
];
const SQLITE_SCHEMA = `
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS profiles (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, role TEXT NOT NULL, seen INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS tournaments (slug TEXT PRIMARY KEY, created INTEGER NOT NULL, rev INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS teams (id TEXT PRIMARY KEY, created INTEGER NOT NULL, rev INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS images (id TEXT PRIMARY KEY, owner TEXT NOT NULL, mime TEXT NOT NULL, data TEXT NOT NULL, created INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, created INTEGER NOT NULL, data TEXT NOT NULL);
`;

async function openSqlite(file) {
  const { DatabaseSync } = await import('node:sqlite');
  if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(SQLITE_SCHEMA);
  // Ältere Dateien kennen die Spalte noch nicht
  const cols = db.prepare('PRAGMA table_info(profiles)').all().map((c) => c.name);
  if (!cols.includes('avatar')) db.exec('ALTER TABLE profiles ADD COLUMN avatar TEXT');
  if (!cols.includes('discord')) db.exec('ALTER TABLE profiles ADD COLUMN discord TEXT');
  return {
    kind: 'lokale Datei',
    query: async (sql, params = []) => db.prepare(sql.replaceAll('turnier.', '').replace(/\$(\d+)/g, '?$1')).all(...params),
  };
}

async function openPostgres(address, caFile) {
  const { default: pg } = await import('pg');
  let url;
  try { url = new URL(address); } catch {
    throw new Error('DATABASE_URL ist keine gültige Adresse. Sonderzeichen im Passwort müssen umgeschrieben werden, z. B. @ als %40 und # als %23.');
  }
  // TLS steuern wir hier selbst; nur der eigene PC (Tests) darf unverschlüsselt sein
  url.searchParams.delete('sslmode');
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  const ca = existsSync(caFile) ? readFileSync(caFile, 'utf8') : null;
  if (!local && !ca) console.warn('  Hinweis: supabase-ca.crt fehlt. Die Verbindung ist verschlüsselt, aber die Echtheit des Datenbankservers wird nicht geprüft (siehe README).');
  const pool = new pg.Pool({
    connectionString: url.href, max: 5, connectionTimeoutMillis: 10000,
    ssl: local ? false : ca ? { ca } : { rejectUnauthorized: false },
  });
  pool.on('error', (err) => console.error('Datenbankverbindung unterbrochen:', err.message));
  for (const sql of POSTGRES_SCHEMA) await pool.query(sql);
  return {
    kind: 'Supabase',
    // Postgres speichert in Texten keine Nullzeichen
    query: async (sql, params = []) => (await pool.query(sql, params.map((p) => (typeof p === 'string' ? p.replaceAll('\0', '') : p)))).rows,
  };
}

export const openStore = ({ url, file, caFile }) => (url ? openPostgres(url, caFile) : openSqlite(file));
