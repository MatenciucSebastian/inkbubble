// Run: npm test
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Board, drawCommand, makeShape, MAX_PEN_POINTS, penChunks } from './board.ts';

test('the Board follows the server', () => {
  const b = new Board();
  for (const line of [
    'WELCOME 3',
    'MEMBER 1 Ana',
    'MEMBER 3 Bo  Li',
    'CLEAR 1000',
    'SHAPE 1001 rectangle #000000 dots:#ff0000 1 2 3 4',
    'SHAPE 1002 pen #000000 - 0 0 5 5 9 9',
  ])
    b.apply(line);
  assert.equal(b.me, 3);
  assert.equal(b.members.get(3), 'Bo  Li');
  assert.deepEqual([...b.shapes.keys()], [1001, 1002]);
  assert.deepEqual(b.shapes.get(1001), { type: 'rectangle', outline: '#000000', fill: 'dots:#ff0000', points: [1, 2, 3, 4] });

  assert.deepEqual(b.apply('REMOVE 1003 1001'), { kind: 'redraw' });
  assert.deepEqual([...b.shapes.keys()], [1002]);
  assert.equal(b.lastId, 1003);
  b.apply('LEFT 1');
  assert.deepEqual([...b.members.keys()], [3]);
  assert.deepEqual(b.apply('FULL board'), { kind: 'full', what: 'board' });
  assert.deepEqual(b.apply('CLEAR 1004 3'), { kind: 'redraw', clearedBy: 3 }); // names who cleared
  assert.equal(b.shapes.size, 0);
  assert.deepEqual(b.apply('CLEAR 1004 3'), { kind: 'redraw' }); // nothing was there to clear: no notice
  assert.deepEqual(b.apply('RESTORED 3'), { kind: 'restored', by: 3 });

  b.apply('WELCOME 7'); // a reconnect: new member id, the list comes again, the Board position is kept
  assert.equal(b.me, 7);
  assert.equal(b.members.size, 0);
  assert.equal(b.lastId, 1004);
  assert.equal(b.apply('SOMETHING NEW'), null);
});

test('DRAW lines round points and drop fills from open shapes', () => {
  assert.equal(drawCommand(makeShape('rectangle', '#000000', 'hatch:#e60033', [0.4, 1.6, -2.5, 3])), 'DRAW rectangle #000000 hatch:#e60033 0 2 -2 3');
  assert.equal(drawCommand(makeShape('line', '#000000', 'solid:#ffffff', [0, 0, 1, 1])), 'DRAW line #000000 - 0 0 1 1');
  assert.equal(drawCommand(makeShape('pen', '#000000', 'solid:#ffffff', [0, 0, 1, 1])), 'DRAW pen #000000 - 0 0 1 1');
});

test('long strokes are split into connected pen Shapes', () => {
  const stroke = (n: number) => Array.from({ length: n * 2 }, (_, i) => i);
  assert.deepEqual(penChunks(stroke(2)), [stroke(2)]);
  assert.equal(penChunks(stroke(MAX_PEN_POINTS)).length, 1);
  for (const n of [MAX_PEN_POINTS + 1, 2 * MAX_PEN_POINTS, 5000]) {
    const chunks = penChunks(stroke(n));
    assert.ok(chunks.every((c) => c.length >= 4 && c.length <= MAX_PEN_POINTS * 2));
    // each chunk starts on the previous one's last point, so joined back (minus the repeats) they are the stroke
    const joined = chunks.flatMap((c, i) => (i ? c.slice(2) : c));
    assert.deepEqual(joined, stroke(n));
  }
});
