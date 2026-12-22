// Nachbau eines Mailservers für Tests: nimmt jede Nachricht an und legt sie in die Liste.
import net from 'node:net';

export async function fakeSmtp(mails) {
  const server = net.createServer((sock) => {
    let buf = '';
    let inData = false;
    sock.on('error', () => {});
    sock.write('220 test ESMTP\r\n');
    sock.on('data', (d) => {
      buf += d;
      for (;;) {
        const end = buf.indexOf(inData ? '\r\n.\r\n' : '\r\n');
        if (end < 0) return;
        const part = buf.slice(0, end);
        buf = buf.slice(end + (inData ? 5 : 2));
        if (inData) { mails.push(part); inData = false; sock.write('250 OK\r\n'); }
        else if (/^DATA/i.test(part)) { inData = true; sock.write('354 los\r\n'); }
        else if (/^QUIT/i.test(part)) sock.end('221 Tschüss\r\n');
        else sock.write('250 OK\r\n');
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return server;
}
