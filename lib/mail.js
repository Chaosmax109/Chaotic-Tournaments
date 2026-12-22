// Verschickt Nachrichten aus dem Kontaktformular per E-Mail. Ohne SMTP_URL und KONTAKT_MAIL
// bleibt der Versand aus; die Nachrichten stehen dann nur im Dashboard.
import nodemailer from 'nodemailer';

export function openMailer({ url, to, from }) {
  if (!url || !to) return null;
  let u;
  try { u = new URL(url); } catch { /* unten */ }
  if (!u || !/^smtps?:$/.test(u.protocol) || !u.hostname) {
    throw new Error('SMTP_URL ist keine gültige Adresse. Sonderzeichen in Benutzername und Passwort müssen umgeschrieben werden, z. B. @ als %40 und # als %23.');
  }
  const secure = u.protocol === 'smtps:';
  const user = decodeURIComponent(u.username);
  // Unverschlüsselt nur zum eigenen Rechner (Tests)
  const local = ['localhost', '127.0.0.1'].includes(u.hostname);
  const transport = nodemailer.createTransport({
    host: u.hostname, port: Number(u.port) || (secure ? 465 : 587), secure, requireTLS: !secure && !local,
    auth: user ? { user, pass: decodeURIComponent(u.password) } : undefined,
    connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 20000,
  });
  const sender = from || (user.includes('@') ? user : to);
  return ({ subject, text, replyTo }) => transport.sendMail({ from: sender, to, subject, text, ...(replyTo ? { replyTo: { name: '', address: replyTo } } : {}) });
}
