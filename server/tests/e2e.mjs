// End-to-end check against a running server, over real sockets: node server/tests/e2e.mjs [http://localhost:8080]
// Needs Node 22+ (built-in WebSocket); no packages.
import net from 'node:net';

const base = process.argv[2] ?? 'http://localhost:8080';
const { hostname, port, host } = new URL(base);
const room = 'e2e' + Date.now().toString(36).slice(-6);
let failed = 0;

const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failed++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 3000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (fn()) return true;
  return false;
}

function join(name, roomId = room) {
  const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/ws/${roomId}`);
  const c = { ws, lines: [], closeCode: null };
  c.has = (prefix) => c.lines.some((l) => l.startsWith(prefix));
  ws.onopen = () => ws.send(`JOIN 0 ${name}`);
  ws.onmessage = (e) => c.lines.push(...e.data.split('\n').filter(Boolean));
  ws.onclose = (e) => (c.closeCode = e.code);
  return c;
}

// Sends raw bytes and returns everything the server sends back within `ms`.
function raw(bytes, ms = 1000) {
  return new Promise((resolve) => {
    const chunks = [];
    const s = net.connect(Number(port) || 80, hostname, () => s.write(bytes));
    s.on('data', (d) => chunks.push(d));
    s.on('error', () => {});
    s.on('close', () => resolve(Buffer.concat(chunks)));
    setTimeout(() => s.destroy(), ms);
  });
}
const handshake = (extra = '') =>
  `GET /ws/${room} HTTP/1.1\r\nHost: ${host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
  `Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n${extra}\r\n`;

const a = join('Ana');
check(await waitFor(() => a.has('WELCOME')), 'Ana joins and gets WELCOME');
const b = join('Bo Li');
check(await waitFor(() => a.lines.some((l) => /^MEMBER \d+ Bo Li$/.test(l))), 'Ana sees Bo join');

a.ws.send('DRAW rectangle #112233 hatch:#ff0000 10 20 30 40');
check(await waitFor(() => a.has('SHAPE') && b.has('SHAPE')), 'both Members get the Shape');

a.ws.send('DRAW pen #000000 -' + ' 1234 -5678'.repeat(2000)); // ~22 KB: 16-bit frame lengths both ways
check(await waitFor(() => b.lines.some((l) => l.includes(' pen '))), 'a 2000-point pen stroke round-trips');

b.ws.send('UNDO'); // Bo drew nothing, so nothing happens
a.ws.send('UNDO'); // removes Ana's pen
check(await waitFor(() => b.has('REMOVE')), 'UNDO removes a Shape');
await sleep(200);
check(b.lines.filter((l) => l.startsWith('REMOVE')).length === 1, "Bo's UNDO removed nothing of Ana's");

const aId = a.lines.find((l) => l.startsWith('WELCOME')).split(' ')[1];
const bId = b.lines.find((l) => l.startsWith('WELCOME')).split(' ')[1];
b.ws.send(`SIGNAL ${aId} {"type":"offer","sdp":"v=0"}`);
check(await waitFor(() => a.lines.includes(`SIGNAL ${bId} {"type":"offer","sdp":"v=0"}`)), 'SIGNAL is relayed to the named Member');
b.ws.send(`CHAT ${aId} hi Ana`);
check(await waitFor(() => a.lines.includes(`CHAT ${bId} hi Ana`)), 'CHAT is relayed to the named Member');

const rooms = await (await fetch(`${base}/rooms`)).text();
check(rooms.includes(`ROOM ${room} 2\n`), '/rooms lists the Room with 2 Members');

const more = Array.from({ length: 6 }, (_, i) => join(`m${i}`));
await waitFor(() => more.every((m) => m.has('WELCOME')));
const ninth = join('ninth');
check(await waitFor(() => ninth.has('FULL room') && ninth.closeCode !== null), 'a 9th Member is turned away');

b.ws.close();
check(await waitFor(() => a.has('LEFT')), 'Ana sees Bo leave');

const nameless = join('', room + 'x'); // "JOIN 0 " has no name
check(await waitFor(() => nameless.closeCode === 1008), 'a JOIN without a name is closed with 1008');

const accepted = (await raw(handshake())).toString('latin1');
check(accepted.startsWith('HTTP/1.1 101') && accepted.includes('s3pPLMBiTxaQ9kYGzzhZRbK+xOo='), 'handshake accept key');

const forbidden = (await raw(handshake('Origin: http://evil.example\r\n'))).toString('latin1');
check(forbidden.startsWith('HTTP/1.1 403'), 'a page from another site cannot open a WebSocket');

const unmasked = await raw(Buffer.concat([Buffer.from(handshake()), Buffer.from([0x81, 0x02, 0x68, 0x69])]));
check(unmasked.includes(Buffer.from([0x88, 0x02, 0x03, 0xea])), 'an unmasked frame is closed with 1002');

const slow = await raw(`GET / HTTP/1.1\r\nHost: ${host}\r\n`, 500); // never finishes its headers
check(slow.length === 0, 'an unfinished request gets no reply');

for (const c of [a, ...more, ninth]) c.ws.close();
console.log(failed ? `${failed} check(s) failed` : 'all end-to-end checks passed');
process.exit(failed ? 1 : 0);
