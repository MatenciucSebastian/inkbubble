// The Board as this browser knows it, rebuilt from the server's lines (protocol: server/src/room.hpp).
export const BOARD_W = 1600; // every Member shares this coordinate space; each screen scales it to fit
export const BOARD_H = 1000;
export const MAX_PEN_POINTS = 2000;

export type ShapeType = 'pen' | 'line' | 'rectangle' | 'circle' | 'ellipse';

export interface Shape {
  type: ShapeType;
  outline: string; // #rrggbb
  fill: string; // "-" or "<solid|dots|hatch>:#rrggbb"
  points: number[]; // x1, y1, x2, y2, ...
}

export type Change =
  | { kind: 'shape'; shape: Shape } // goes on top of everything drawn so far
  | { kind: 'redraw'; clearedBy?: number } // clearedBy: who pressed Clear, when there was something to clear
  | { kind: 'restored'; by: number } // the brought-back Shapes follow as 'shape' changes
  | { kind: 'members' }
  | { kind: 'full'; what: string };

export class Board {
  shapes = new Map<number, Shape>(); // in drawing order
  members = new Map<number, string>();
  me = 0;
  lastId = 0; // sent with JOIN, so a reconnect only gets what it missed

  apply(line: string): Change | null {
    const [cmd, a, b, ...rest] = line.split(' ');
    switch (cmd) {
      case 'WELCOME': // also after a reconnect: the member list is resent in full
        this.me = Number(a);
        this.members.clear();
        return { kind: 'members' };
      case 'MEMBER':
        this.members.set(Number(a), line.split(' ').slice(2).join(' '));
        return { kind: 'members' };
      case 'LEFT':
        this.members.delete(Number(a));
        return { kind: 'members' };
      case 'SHAPE': {
        const shape: Shape = { type: b as ShapeType, outline: rest[0], fill: rest[1], points: rest.slice(2).map(Number) };
        this.lastId = Number(a);
        this.shapes.set(this.lastId, shape);
        return { kind: 'shape', shape };
      }
      case 'REMOVE':
        this.lastId = Number(a);
        this.shapes.delete(Number(b));
        return { kind: 'redraw' };
      case 'CLEAR': {
        const had = this.shapes.size > 0;
        this.lastId = Number(a);
        this.shapes.clear();
        return b && had ? { kind: 'redraw', clearedBy: Number(b) } : { kind: 'redraw' };
      }
      case 'RESTORED':
        return { kind: 'restored', by: Number(a) };
      case 'FULL':
        return { kind: 'full', what: a };
    }
    return null;
  }
}

export function makeShape(type: ShapeType, outline: string, fill: string, points: number[]): Shape {
  return { type, outline, fill: type === 'pen' || type === 'line' ? '-' : fill, points }; // open shapes have no inside
}

export const drawCommand = (s: Shape) => `DRAW ${s.type} ${s.outline} ${s.fill} ${s.points.map(Math.round).join(' ')}`;

// A stroke longer than the server allows goes out as several pen Shapes, each starting where the last ended.
export function penChunks(points: number[]): number[][] {
  const chunks: number[][] = [];
  for (let i = 0; i === 0 || i + 2 < points.length; i += (MAX_PEN_POINTS - 1) * 2) {
    chunks.push(points.slice(i, i + MAX_PEN_POINTS * 2));
  }
  return chunks;
}
