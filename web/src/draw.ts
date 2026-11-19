import type { Shape } from './board.ts';

const tones = new Map<string, CanvasPattern>();

// A manga screentone: a repeating 8x8 tile of dots or diagonal hatching in one colour, see-through between.
function tone(ctx: CanvasRenderingContext2D, style: string, color: string): CanvasPattern {
  const key = style + color;
  let pattern = tones.get(key);
  if (!pattern) {
    const tile = document.createElement('canvas');
    tile.width = tile.height = 8;
    const t = tile.getContext('2d')!;
    t.fillStyle = t.strokeStyle = color;
    t.beginPath();
    if (style === 'dots') {
      t.arc(2, 2, 1.3, 0, Math.PI * 2);
      t.moveTo(7.3, 6);
      t.arc(6, 6, 1.3, 0, Math.PI * 2);
      t.fill();
    } else {
      t.lineWidth = 1.2;
      for (const d of [0, 8, 16]) {
        t.moveTo(d - 10, 10); // lines x + y = d, long enough to cross the tile edges
        t.lineTo(d + 2, -2);
      }
      t.stroke();
    }
    pattern = ctx.createPattern(tile, 'repeat')!;
    tones.set(key, pattern);
  }
  return pattern;
}

export function drawShape(ctx: CanvasRenderingContext2D, s: Shape, dashed = false) {
  const p = s.points;
  ctx.beginPath();
  if (s.type === 'rectangle') {
    ctx.rect(p[0], p[1], p[2] - p[0], p[3] - p[1]);
  } else if (s.type === 'ellipse') {
    ctx.ellipse((p[0] + p[2]) / 2, (p[1] + p[3]) / 2, Math.abs(p[2] - p[0]) / 2, Math.abs(p[3] - p[1]) / 2, 0, 0, Math.PI * 2);
  } else if (s.type === 'circle') {
    ctx.arc(p[0], p[1], Math.hypot(p[2] - p[0], p[3] - p[1]), 0, Math.PI * 2); // center, then a point on the edge
  } else {
    ctx.moveTo(p[0], p[1]); // line and pen
    for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i], p[i + 1]);
  }
  if (s.fill !== '-') {
    const [style, color] = s.fill.split(':');
    if (style === 'solid') {
      ctx.fillStyle = color;
    } else {
      // Screentone is printed texture: its dots stay 8 screen pixels apart whatever the Board's scale, so it never shimmers.
      const pattern = tone(ctx, style, color);
      const m = ctx.getTransform();
      pattern.setTransform(new DOMMatrix().scale(devicePixelRatio / m.a, devicePixelRatio / m.d));
      ctx.fillStyle = pattern;
    }
    ctx.fill();
  }
  ctx.setLineDash(dashed ? [8, 6] : []);
  // 4 Board units, but never thinner than 1.6 screen pixels: on a phone the Board is scaled far down.
  ctx.lineWidth = Math.max(4, (1.6 * devicePixelRatio) / ctx.getTransform().a);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = s.outline;
  ctx.stroke();
}
