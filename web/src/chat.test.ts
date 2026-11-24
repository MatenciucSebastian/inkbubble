// Run: npm test. Node has no WebRTC, so a stand-in RTCPeerConnection records what the Mesh does with it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanMessage, linkNote, MAX_MESSAGE, Mesh, missedNote, nameList } from './chat.ts';

class FakePeerConnection {
  offered = false;
  closed = false;
  iceGatheringState = 'complete';
  localDescription = { type: 'offer', sdp: 'v=0' };
  createDataChannel() {
    this.offered = true; // only the offering side creates the channel
    return {};
  }
  async createOffer() {
    return this.localDescription;
  }
  async setLocalDescription() {}
  addEventListener() {}
  close() {
    this.closed = true;
  }
}
(globalThis as any).RTCPeerConnection = FakePeerConnection;

test('the newer Member offers, leavers are dropped, a new id starts over', async () => {
  const signals: string[] = [];
  const mesh = new Mesh((to, payload) => signals.push(`${to} ${payload}`), () => true, () => {}, () => {});
  const pc = (id: number) => mesh.links.get(id)!.pc as unknown as FakePeerConnection;

  mesh.sync(5, [2, 5, 7]);
  assert.deepEqual([...mesh.links.keys()], [2, 7]);
  assert.equal(pc(2).offered, true); // 5 is newer than 2
  assert.equal(pc(7).offered, false); // 7 is newer than 5, so 7 offers
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(signals, ['2 {"type":"offer","sdp":"v=0"}']);
  assert.equal(mesh.state(2), 'connecting');

  const old = pc(2);
  mesh.sync(5, [5, 7]);
  assert.equal(old.closed, true);
  assert.deepEqual([...mesh.links.keys()], [7]);

  const seven = pc(7);
  mesh.sync(9, [5, 7, 9]); // reconnected as member 9
  assert.equal(seven.closed, true);
  assert.deepEqual([...mesh.links.keys()], [5, 7]);
  assert.ok(pc(5).offered && pc(7).offered);
  mesh.sync(9, []); // everyone left: also clears the give-up timers, so the test can end
});

test('with WebRTC turned off, Members have no Direct link and chat through the server', () => {
  const real = (globalThis as any).RTCPeerConnection;
  (globalThis as any).RTCPeerConnection = class {
    constructor() {
      throw new Error('WebRTC disabled');
    }
  };
  const relayed: string[] = [];
  const mesh = new Mesh(() => {}, (to, text) => relayed.push(`${to} ${text}`) > 0, () => {}, () => {});
  mesh.sync(5, [2, 5]);
  assert.equal(mesh.state(2), 'none');
  assert.deepEqual(mesh.send('hi'), [2]);
  assert.deepEqual(relayed, ['2 hi']);
  mesh.sync(5, []);
  (globalThis as any).RTCPeerConnection = real;
});

test('a Message goes over open Direct links, through the server to the rest, and misses them while it is down', () => {
  const relayed: string[] = [];
  const direct: string[] = [];
  const mesh = new Mesh(() => {}, (to, text) => to !== 7 && relayed.push(`${to} ${text}`) > 0, () => {}, () => {});
  mesh.sync(5, [2, 3, 5, 7]);
  mesh.links.get(2)!.channel = { readyState: 'open', send: (t: string) => direct.push(t) } as unknown as RTCDataChannel;
  assert.deepEqual(mesh.send('hi'), [2, 3]); // 7's relay "failed": the server connection was down
  assert.deepEqual(direct, ['hi']);
  assert.deepEqual(relayed, ['3 hi']);
  mesh.sync(5, []);
});

test('received Messages, either way, arrive cleaned', () => {
  const got: string[] = [];
  const mesh = new Mesh(() => {}, () => true, (from, text) => got.push(`${from} ${text}`), () => {});
  mesh.receive(3, 'a\nb');
  mesh.receive(3, '\x00');
  mesh.receive(3, new ArrayBuffer(2));
  assert.deepEqual(got, ['3 a b']);
});

test('notes name who missed a Message and who chats through the server', () => {
  assert.equal(nameList(['Cy']), 'Cy');
  assert.equal(nameList(['Cy', 'Di']), 'Cy and Di');
  assert.equal(nameList(['Cy', 'Di', 'Ed']), 'Cy, Di and Ed');
  assert.equal(missedNote([], 2), '');
  assert.equal(missedNote(['Cy'], 1), 'Cy didn’t get this'); // alone with Cy: name them, not "nobody"
  assert.equal(missedNote(['Cy'], 2), 'Cy didn’t get this');
  assert.equal(missedNote(['Cy', 'Di'], 2), 'Nobody else got this');
  assert.equal(linkNote([], 3), '');
  assert.match(linkNote(['Cy'], 1), /^Messages with Cy go through the server: your browsers couldn’t connect/);
  assert.match(linkNote(['Cy', 'Di'], 3), /^Messages with Cy and Di go through the server/);
  assert.match(linkNote(['Cy', 'Di'], 2), /^All your Messages go through the server/);
});

test('incoming Messages are one clean line, capped', () => {
  assert.equal(cleanMessage('  hi\nthere\t'), 'hi there');
  assert.equal(cleanMessage('x'.repeat(MAX_MESSAGE + 10)).length, MAX_MESSAGE);
  assert.equal(cleanMessage('\x00\x07'), '');
});
