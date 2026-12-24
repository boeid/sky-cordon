/** The icons, drawn on small canvases at run time. Shapes are designed on a 100 x 100 grid. */
import { iconSize } from './iconKeys';
import type { IconId, MarkName } from './iconKeys';

export const BLUE = '#3fa9ff';
export const RED = '#ff4d4d';
export const SITE_WHITE = '#fff0d2';
const DARK = 'rgba(6, 12, 22, 0.95)';
const DEAD = '#8a929c';

/** Canvas pixels per CSS pixel, for sharp icons on dense screens. */
const DENSITY = 3;

type Ctx = CanvasRenderingContext2D;
type Points = readonly (readonly [number, number])[];

function poly(ctx: Ctx, points: Points): void {
  ctx.beginPath();
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.closePath();
}

function circle(ctx: Ctx, x: number, y: number, r: number): void {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
}

/** Dark edge outside, then the fill, so that the outline never eats into the shape. */
function solid(ctx: Ctx, fill: string, edge = 12): void {
  ctx.lineJoin = 'round';
  ctx.strokeStyle = DARK;
  ctx.lineWidth = edge;
  ctx.stroke();
  ctx.fillStyle = fill;
  ctx.fill();
}

function line(ctx: Ctx, points: Points, width: number, colour: string): void {
  ctx.beginPath();
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.lineWidth = width;
  ctx.strokeStyle = colour;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.stroke();
}

// ---------------------------------------------------------------- sites: bare silhouettes

function city(ctx: Ctx, fill: string): void {
  poly(ctx, [[8, 90], [8, 46], [30, 46], [30, 12], [56, 12], [56, 36], [68, 36], [68, 28], [80, 28], [80, 52], [92, 52], [92, 90]]);
  solid(ctx, fill);
  ctx.fillStyle = DARK;
  for (const [x, y] of [[15, 56], [15, 72], [37, 22], [37, 40], [37, 58], [37, 74], [72, 46], [72, 66]] as const) {
    ctx.fillRect(x, y, 9, 8);
  }
}

function airfield(ctx: Ctx, fill: string): void {
  poly(ctx, [[50, 5], [58, 16], [58, 37], [94, 58], [94, 68], [58, 57], [57, 76], [70, 86], [70, 94], [50, 89],
    [30, 94], [30, 86], [43, 76], [42, 57], [6, 68], [6, 58], [42, 37], [42, 16]]);
  solid(ctx, fill);
}

function power(ctx: Ctx, fill: string): void {
  poly(ctx, [[46, 4], [80, 4], [61, 37], [85, 37], [30, 96], [42, 57], [17, 57]]);
  solid(ctx, fill);
}

function harbour(ctx: Ctx, fill: string): void {
  const anchor = (width: number, colour: string): void => {
    ctx.lineWidth = width;
    ctx.strokeStyle = colour;
    ctx.lineCap = 'round';
    circle(ctx, 50, 18, 10);
    ctx.stroke();
    line(ctx, [[50, 29], [50, 87]], width, colour);
    line(ctx, [[30, 43], [70, 43]], width, colour);
    ctx.beginPath();
    ctx.arc(50, 53, 35, Math.PI * 0.08, Math.PI * 0.92);
    ctx.stroke();
    line(ctx, [[13, 74], [16, 57], [30, 66]], width, colour);
    line(ctx, [[87, 74], [84, 57], [70, 66]], width, colour);
  };
  anchor(22, DARK);
  anchor(11, fill);
}

/** A flare stack with its flame, two columns of different height and a ball tank. */
function refinery(ctx: Ctx, fill: string): void {
  // The stack and the columns stand on one base.
  poly(ctx, [[3, 95], [3, 83], [9, 83], [9, 43], [19, 43], [19, 83], [31, 83], [31, 22], [35, 15], [42, 15],
    [46, 22], [46, 83], [55, 83], [55, 48], [59, 43], [65, 43], [69, 48], [69, 83], [97, 83], [97, 95]]);
  solid(ctx, fill);
  // The flame stands free of its stack and leans with the wind.
  ctx.beginPath();
  ctx.moveTo(19, 2);
  ctx.bezierCurveTo(19, 13, 30, 17, 27, 27);
  ctx.bezierCurveTo(24, 37, 4, 37, 2, 26);
  ctx.bezierCurveTo(1, 18, 7, 16, 8, 9);
  ctx.bezierCurveTo(14, 13, 11, 18, 15, 20);
  ctx.bezierCurveTo(19, 16, 15, 9, 19, 2);
  ctx.closePath();
  solid(ctx, fill, 10);
  circle(ctx, 79, 66, 17);
  solid(ctx, fill);
}

// ---------------------------------------------------------------- defences and launchers: badges

type Glyph = (ctx: Ctx) => void;

interface Badge {
  shape: (ctx: Ctx) => void;
  glyph: Glyph;
}

const round = (ctx: Ctx): void => circle(ctx, 50, 50, 43);
const square = (ctx: Ctx): void => poly(ctx, [[12, 12], [88, 12], [88, 88], [12, 88]]);
const hexagon = (ctx: Ctx): void => poly(ctx, [[28, 9], [72, 9], [96, 50], [72, 91], [28, 91], [4, 50]]);
/** Pointed at the top. */
const house = (ctx: Ctx): void => poly(ctx, [[50, 3], [89, 35], [89, 92], [11, 92], [11, 35]]);
const triangle = (ctx: Ctx): void => poly(ctx, [[50, 5], [97, 89], [3, 89]]);
const octagon = (ctx: Ctx): void =>
  poly(ctx, [[31, 7], [69, 7], [93, 31], [93, 69], [69, 93], [31, 93], [7, 69], [7, 31]]);
const diamond = (ctx: Ctx): void => poly(ctx, [[50, 3], [97, 50], [50, 97], [3, 50]]);
/** Pointed at the bottom. */
const shield = (ctx: Ctx): void => poly(ctx, [[10, 9], [90, 9], [90, 55], [50, 96], [10, 55]]);

const WHITE = '#ffffff';

const DEFENCES: Record<string, Badge> = {
  radar: {
    shape: round,
    glyph: (ctx) => {
      ctx.strokeStyle = WHITE;
      ctx.lineWidth = 8;
      ctx.lineCap = 'round';
      for (const r of [17, 31]) {
        ctx.beginPath();
        ctx.arc(34, 66, r, -Math.PI / 2, 0);
        ctx.stroke();
      }
      ctx.fillStyle = WHITE;
      circle(ctx, 34, 66, 8);
      ctx.fill();
    },
  },
  longRange: {
    shape: hexagon,
    glyph: (ctx) => {
      poly(ctx, [[50, 18], [59, 33], [59, 62], [71, 78], [71, 82], [29, 82], [29, 78], [41, 62], [41, 33]]);
      ctx.fillStyle = WHITE;
      ctx.fill();
    },
  },
  highAltitude: {
    shape: house,
    glyph: (ctx) => {
      line(ctx, [[30, 56], [50, 36], [70, 56]], 10, WHITE);
      line(ctx, [[30, 77], [50, 57], [70, 77]], 10, WHITE);
    },
  },
  mediumRange: {
    shape: square,
    glyph: (ctx) => line(ctx, [[28, 63], [50, 37], [72, 63]], 13, WHITE),
  },
  shortRange: {
    shape: triangle,
    glyph: (ctx) => {
      ctx.fillStyle = WHITE;
      circle(ctx, 50, 61, 13);
      ctx.fill();
    },
  },
  gun: {
    shape: octagon,
    glyph: (ctx) => {
      line(ctx, [[50, 25], [50, 75]], 11, WHITE);
      line(ctx, [[25, 50], [75, 50]], 11, WHITE);
    },
  },
};

const LAUNCHERS: Record<string, Badge> = {
  ballistic: {
    shape: triangle,
    glyph: (ctx) => {
      ctx.strokeStyle = WHITE;
      ctx.lineWidth = 9;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(32, 76);
      ctx.quadraticCurveTo(50, 14, 68, 76);
      ctx.stroke();
    },
  },
  cruise: {
    shape: diamond,
    glyph: (ctx) => {
      poly(ctx, [[50, 20], [57, 40], [78, 57], [57, 57], [57, 74], [43, 74], [43, 57], [22, 57], [43, 40]]);
      ctx.fillStyle = WHITE;
      ctx.fill();
    },
  },
  drone: {
    shape: round,
    glyph: (ctx) => {
      poly(ctx, [[50, 22], [82, 70], [50, 58], [18, 70]]);
      ctx.fillStyle = WHITE;
      ctx.fill();
    },
  },
  rocket: {
    shape: shield,
    glyph: (ctx) => {
      for (const x of [30, 50, 70]) line(ctx, [[x, 28], [x, 58]], 11, WHITE);
    },
  },
};

const SITES: Record<string, (ctx: Ctx, fill: string) => void> = { city, airfield, power, harbour, refinery };

function unit(ctx: Ctx, id: Extract<IconId, { type: 'unit' }>): void {
  if (id.group === 'site') {
    SITES[id.kind]?.(ctx, id.dead ? DEAD : SITE_WHITE);
  } else {
    const badge = (id.group === 'defence' ? DEFENCES : LAUNCHERS)[id.kind];
    if (badge) {
      badge.shape(ctx);
      solid(ctx, id.dead ? DEAD : id.group === 'defence' ? BLUE : RED);
      badge.glyph(ctx);
    }
  }
  if (id.dead) {
    for (const [width, colour] of [[20, DARK], [10, RED]] as const) {
      line(ctx, [[20, 20], [80, 80]], width, colour);
      line(ctx, [[80, 20], [20, 80]], width, colour);
    }
  }
}

// ---------------------------------------------------------------- flying objects, pointing up

const FLYERS: Record<string, Points> = {
  ballistic: [[50, 3], [60, 20], [60, 66], [74, 84], [74, 95], [50, 86], [26, 95], [26, 84], [40, 66], [40, 20]],
  cruise: [[50, 3], [58, 18], [58, 40], [93, 60], [93, 71], [58, 63], [58, 79], [72, 91], [72, 96], [28, 96], [28, 91], [42, 79], [42, 63], [7, 71], [7, 60], [42, 40], [42, 18]],
  drone: [[50, 8], [95, 82], [62, 72], [50, 92], [38, 72], [5, 82]],
  rocket: [[50, 8], [68, 36], [64, 66], [80, 92], [50, 80], [20, 92], [36, 66], [32, 36]],
  interceptor: [[50, 4], [78, 88], [50, 70], [22, 88]],
};

function flyer(ctx: Ctx, kind: string): void {
  const shape = FLYERS[kind];
  if (!shape) return;
  poly(ctx, shape);
  solid(ctx, kind === 'interceptor' ? BLUE : RED, kind === 'interceptor' ? 16 : 12);
  ctx.fillStyle = WHITE;
  circle(ctx, 50, kind === 'drone' ? 50 : 34, 6);
  ctx.fill();
}

// ---------------------------------------------------------------- marks and effects

function glow(ctx: Ctx, stops: readonly (readonly [number, string])[], radius = 48): void {
  const gradient = ctx.createRadialGradient(50, 50, 0, 50, 50, radius);
  for (const [at, colour] of stops) gradient.addColorStop(at, colour);
  ctx.fillStyle = gradient;
  circle(ctx, 50, 50, radius);
  ctx.fill();
}

/** Around what is selected. */
const CHOSEN = '#ffe45c';
const TUBES = '#8fd0ff';

/** A battery's launcher: tubes on a base, without a unit's badge around them. */
function tubes(ctx: Ctx, fill: string): void {
  poly(ctx, [[12, 92], [12, 70], [18, 70], [18, 12], [40, 12], [40, 70], [60, 70], [60, 12], [82, 12], [82, 70], [88, 70], [88, 92]]);
  solid(ctx, fill, 16);
}

/** The same with a line around it, at the same size on a larger picture. */
function chosenTubes(ctx: Ctx, fill: string): void {
  const shrink = iconSize({ type: 'mark', mark: 'stand' }) / iconSize({ type: 'mark', mark: 'standChosen' });
  ctx.translate(50 - 50 * shrink, 50 - 50 * shrink);
  ctx.scale(shrink, shrink);
  tubes(ctx, fill);
  // Under what is drawn already.
  ctx.globalCompositeOperation = 'destination-over';
  for (const [width, colour] of [[36, CHOSEN], [46, DARK]] as const) {
    ctx.lineWidth = width;
    ctx.strokeStyle = colour;
    ctx.stroke();
  }
}

const MARKS: Record<MarkName, (ctx: Ctx) => void> = {
  highlight: (ctx) => {
    for (const [width, colour] of [[11, DARK], [5, CHOSEN]] as const) {
      ctx.lineWidth = width;
      ctx.strokeStyle = colour;
      circle(ctx, 50, 50, 42);
      ctx.stroke();
    }
  },
  // A wedge at the top edge: turned about the unit, it points where the sensor looks.
  facing: (ctx) => {
    poly(ctx, [[50, 2], [64, 19], [50, 14], [36, 19]]);
    solid(ctx, BLUE, 6);
  },
  stand: (ctx) => tubes(ctx, TUBES),
  standEmpty: (ctx) => tubes(ctx, DEAD),
  standChosen: (ctx) => chosenTubes(ctx, TUBES),
  standChosenEmpty: (ctx) => chosenTubes(ctx, DEAD),
  reticle: (ctx) => {
    for (const [width, colour] of [[11, DARK], [5, '#ff9d2e']] as const) {
      ctx.lineWidth = width;
      ctx.strokeStyle = colour;
      circle(ctx, 50, 50, 39);
      ctx.stroke();
      for (const [a, b] of [[[50, 2], [50, 22]], [[50, 78], [50, 98]], [[2, 50], [22, 50]], [[78, 50], [98, 50]]] as const) {
        line(ctx, [a, b], width, colour);
      }
    }
  },
  flash: (ctx) => glow(ctx, [[0, '#ffffff'], [0.3, '#fff3a8'], [1, 'rgba(255, 190, 60, 0)']]),
  burst: (ctx) => {
    // Streaks of uneven length under a fireball.
    for (let i = 0; i < 17; i++) {
      const angle = i * 2.39996;
      const reach = 30 + ((i * 37) % 19);
      const [x, y] = [50 + reach * Math.cos(angle), 50 + reach * Math.sin(angle)];
      line(ctx, [[50, 50], [x, y]], 1.6 + (i % 3) * 0.7, i % 2 ? 'rgba(255, 214, 120, 0.9)' : 'rgba(255, 150, 60, 0.8)');
    }
    glow(ctx, [[0, '#ffffff'], [0.22, '#fff2c0'], [0.45, 'rgba(255, 186, 70, 0.95)'], [0.72, 'rgba(255, 104, 24, 0.55)'], [1, 'rgba(200, 50, 10, 0)']], 38);
  },
  puff: (ctx) => glow(ctx, [[0, 'rgba(230, 232, 238, 0.95)'], [0.6, 'rgba(190, 196, 206, 0.7)'], [1, 'rgba(180, 186, 196, 0)']]),
  smoke: (ctx) => glow(ctx, [[0, 'rgba(110, 100, 92, 0.9)'], [0.65, 'rgba(90, 82, 76, 0.6)'], [1, 'rgba(70, 64, 60, 0)']]),
  scorch: (ctx) => {
    glow(ctx, [[0, 'rgba(10, 6, 4, 0.95)'], [0.55, 'rgba(30, 16, 8, 0.85)'], [0.8, 'rgba(90, 40, 10, 0.55)'], [1, 'rgba(60, 30, 10, 0)']]);
    for (let i = 0; i < 7; i++) {
      const a = i * 2.4;
      ctx.fillStyle = 'rgba(14, 8, 5, 0.8)';
      circle(ctx, 50 + 34 * Math.cos(a), 50 + 34 * Math.sin(a), 5 + (i % 3) * 2);
      ctx.fill();
    }
  },
};

export function makeIcon(id: IconId): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  const pixels = iconSize(id) * DENSITY;
  canvas.width = pixels;
  canvas.height = pixels;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  // A margin keeps the outlines from being cut off at the edges.
  const scale = pixels / 108;
  ctx.setTransform(scale, 0, 0, scale, 4 * scale, 4 * scale);
  if (id.type === 'unit') unit(ctx, id);
  else if (id.type === 'flyer') flyer(ctx, id.kind);
  else MARKS[id.mark](ctx);
  return canvas;
}
