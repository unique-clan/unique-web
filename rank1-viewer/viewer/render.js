// Draws a map and the players of a demo like the game does. Sizes, offsets and
// animations are taken from the DDNet client.

const TICKS = 50;

/* ---------- images ---------- */
function premultiply(px) {
  for (let i = 0; i < px.length; i += 4) {
    const a = px[i + 3];
    if (a === 255) continue;
    px[i] = px[i] * a / 255; px[i + 1] = px[i + 1] * a / 255; px[i + 2] = px[i + 2] * a / 255;
  }
  return px;
}

// Tries again when a connection fails
export async function request(url, signal) {
  for (let tries = 0; ; tries++) {
    try { return await fetch(url, { signal }); } catch (err) {
      if (err.name === 'AbortError' || tries === 2) throw err;
      await new Promise(r => setTimeout(r, 200));
    }
  }
}

async function loadImage(kind, name, signal) {
  const res = await request(kind === 'core' ? `/rank1/assets/${name}.png` : `/rank1/${kind}/${encodeURIComponent(name)}`, signal);
  if (!res.ok) return null;
  const bmp = await createImageBitmap(await res.blob());
  return pixels(bmp, bmp.width, bmp.height);
}

function pixels(source, w, h) {
  const c = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
  c.drawImage(source, 0, 0, w, h);
  return { w, h, px: new Uint8Array(c.getImageData(0, 0, w, h).data.buffer) };
}

/* ---------- map file ---------- */
async function inflate(bytes) {
  const s = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

export async function parseMap(buffer) {
  const v = new DataView(buffer), int = o => v.getInt32(o, true);
  const version = int(4), nTypes = int(16), nItems = int(20), nData = int(24), itemSize = int(28), dataSize = int(32);
  let o = 36;
  const types = Array.from({ length: nTypes }, (_, i) => [int(o + i * 12), int(o + i * 12 + 4), int(o + i * 12 + 8)]);
  const itemOff = o += nTypes * 12;
  const dataOff = o += nItems * 4;
  const items = o += nData * (version === 4 ? 8 : 4), datas = items + itemSize;
  const list = type => {
    const t = types.find(t => t[0] === type);
    return Array.from({ length: t ? t[2] : 0 }, (_, i) => {
      const at = items + int(itemOff + (t[1] + i) * 4);
      return new Int32Array(buffer.slice(at + 8, at + 8 + int(at + 4)));
    });
  };
  const cache = {};
  const data = i => {
    if (i === undefined || i < 0 || i >= nData) return Promise.resolve(null);
    return cache[i] ??= (() => {
      const raw = new Uint8Array(buffer, datas + int(dataOff + i * 4), (i + 1 < nData ? int(dataOff + i * 4 + 4) : dataSize) - int(dataOff + i * 4));
      return version === 4 ? inflate(raw) : Promise.resolve(raw.slice());
    })();
  };

  const layers = list(5);
  const map = { groups: [], envelopes: [], images: [], width: 0, height: 0, game: null };

  map.images = list(2).map(it => ({
    w: it[1], h: it[2], rgb: it[0] >= 2 && it[7] === 0,
    external: it[3] !== 0, name: data(it[4]), data: it[3] ? null : () => data(it[5]),
  }));

  const envs = list(3), points = list(6)[0] || new Int32Array();
  const size = envs.some(e => e[0] >= 3) && points.length % 22 === 0 ? 22 : 6;
  map.envelopes = envs.map(e => ({
    points: Array.from({ length: e[3] }, (_, i) => points.subarray((e[2] + i) * size, (e[2] + i) * size + 6)).filter(p => p.length === 6),
  }));

  for (const g of list(4)) {
    const group = {
      offX: g[1], offY: g[2], parX: g[3], parY: g[4],
      clip: g[0] >= 2 && g[7] ? [g[8], g[9], g[10], g[11]] : null, layers: [],
    };
    for (const l of layers.slice(g[5], g[5] + g[6])) {
      if (l[1] === 3) {
        group.layers.push({ kind: 'quads', image: l[6], data: await data(l[5]), count: l[4] });
      } else if (l[1] === 2) {
        const w = l[4], h = l[5], extra = l[3] <= 2 ? 15 : 18;
        const special = [[1, 'game', 14, 4], [2, 'tele', extra, 2], [4, 'speedup', extra + 1, 6], [8, 'front', extra + 2, 4], [16, 'switch', extra + 3, 4], [32, 'tune', extra + 4, 2]].find(s => l[6] & s[0]);
        let bytes = await data(special ? l[special[2]] : l[14]);
        if (!bytes) continue;
        const stride = special ? special[3] : 4;
        if (stride === 4 && bytes.length < w * h * 4) bytes = unpackTiles(bytes, w * h);
        const layer = { kind: special ? special[1] : 'tiles', w, h, stride, data: bytes, image: l[13], color: [l[7], l[8], l[9], l[10]].map(c => c / 255), env: l[11], envOffset: l[12] };
        group.layers.push(layer);
        if (layer.kind === 'game') { map.game = layer; map.gameGroup = group; map.width = w; map.height = h; }
      }
    }
    map.groups.push(group);
  }
  if (!map.game) throw new Error('The map has no game layer');
  return map;
}

// Teeworlds 0.7 stores repeated tiles once, with their number
function unpackTiles(bytes, count) {
  const out = new Uint8Array(count * 4);
  for (let i = 0, o = 0; i + 3 < bytes.length && o < out.length; i += 4)
    for (let n = bytes[i + 2]; n >= 0 && o < out.length; n--, o += 4) { out[o] = bytes[i]; out[o + 1] = bytes[i + 1]; }
  return out;
}

function envelope(map, index, ms, fallback) {
  const p = map.envelopes[index]?.points;
  if (!p?.length) return fallback;
  const end = p[p.length - 1][0];
  if (p.length === 1 || end <= 0) return [...p[0].subarray(2)].map(v => v / 1024);
  ms = ((ms % end) + end) % end;
  let i = 0;
  while (i < p.length - 2 && ms >= p[i + 1][0]) i++;
  const [a, b] = [p[i], p[i + 1]];
  let f = Math.min(1, Math.max(0, (ms - a[0]) / ((b[0] - a[0]) || 1)));
  if (a[1] === 0) f = 0;
  else if (a[1] === 2) f = f ** 3;
  else if (a[1] === 3) f = 1 - (1 - f) ** 3;
  else if (a[1] >= 4) f = f * f * (3 - 2 * f);
  return [2, 3, 4, 5].map(c => (a[c] + (b[c] - a[c]) * f) / 1024);
}

/* ---------- shaders ---------- */
const TILE_VS = `#version 300 es
layout(location=0) in vec2 corner;
layout(location=1) in vec2 pos;
layout(location=2) in uvec2 tile;
uniform vec4 view;
out vec3 uv;
void main() {
  vec2 t = (tile.y & 8u) != 0u ? vec2(corner.y, 1.0 - corner.x) : corner;
  if ((tile.y & 1u) != 0u) t.x = 1.0 - t.x;
  if ((tile.y & 2u) != 0u) t.y = 1.0 - t.y;
  uv = vec3(t, float(tile.x));
  vec2 p = ((pos + corner) * 32.0 - view.xy) / view.zw;
  gl_Position = vec4(p.x * 2.0 - 1.0, 1.0 - p.y * 2.0, 0.0, 1.0);
}`;
const TILE_FS = `#version 300 es
precision mediump float;
precision mediump sampler2DArray;
uniform sampler2DArray tex;
uniform vec4 color;
in highp vec3 uv;
out vec4 result;
void main() { result = texture(tex, uv) * vec4(color.rgb * color.a, color.a); }`;
const QUAD_VS = `#version 300 es
layout(location=0) in vec2 pos;
layout(location=1) in vec2 texPos;
layout(location=2) in vec4 tint;
uniform vec4 view;
out vec2 uv;
out vec4 color;
void main() {
  uv = texPos;
  color = tint;
  vec2 p = (pos - view.xy) / view.zw;
  gl_Position = vec4(p.x * 2.0 - 1.0, 1.0 - p.y * 2.0, 0.0, 1.0);
}`;
const QUAD_FS = `#version 300 es
precision mediump float;
uniform sampler2D tex;
in highp vec2 uv;
in vec4 color;
out vec4 result;
void main() { result = texture(tex, uv) * vec4(color.rgb * color.a, color.a); }`;

/* ---------- sprites and animations of the game ---------- */
const part = (cols, rows, x, y, w, h) => [x / cols, y / rows, (x + w) / cols, (y + h) / rows];
const game = (...a) => part(32, 16, ...a), tee = (...a) => part(8, 4, ...a), particle = (...a) => part(8, 8, ...a);
const FLIP_Y = ([a, b, c, d]) => [a, d, c, b];
const sized = (w, h, size) => { const f = Math.hypot(w, h); return [size * w / f, size * h / f]; };

const CURSORS = [0, 4, 6, 8, 12, 10].map(y => game(0, y, 2, 2)), CURSOR = sized(2, 2, 64)[0];

const WEAPONS = [ // hammer, gun, shotgun, grenade, laser, ninja
  { uv: game(2, 1, 4, 3), size: sized(4, 3, 96), x: 4, y: -20 },
  { uv: game(2, 4, 4, 2), size: sized(4, 2, 64), x: 32, y: 4, hand: [-3 * Math.PI / 4, -15, 4], muzzle: [58.8752, 6, 64], muzzles: [8, 12, 16].map(x => game(x, 4, 4, 2)), shot: game(6, 4, 2, 2) },
  { uv: game(2, 6, 8, 2), size: sized(8, 2, 96), x: 24, y: -2, hand: [-Math.PI / 2, -5, 4], muzzle: [83.3128, 6, 96], muzzles: [12, 16, 20].map(x => game(x, 6, 4, 2)), shot: game(10, 6, 2, 2) },
  { uv: game(2, 8, 7, 2), size: sized(7, 2, 96), x: 24, y: -2, hand: [-Math.PI / 2, -4, 7], shot: game(10, 8, 2, 2) },
  { uv: game(2, 12, 7, 3), size: sized(7, 3, 92), x: 24, y: -2 },
  { uv: game(2, 10, 8, 2), size: sized(8, 2, 96), x: 0, y: 0 },
];
const CHAIN = game(2, 0, 1, 1), HOOK = game(3, 0, 2, 1);
const TEE = {
  body: tee(0, 0, 3, 3), bodyLine: tee(3, 0, 3, 3), foot: tee(6, 1, 2, 1), footLine: tee(6, 2, 2, 1), hand: tee(6, 0, 1, 1), handLine: tee(7, 0, 1, 1),
  eyes: [2, 4, 5, 7, 3, 2].map(x => tee(x, 3, 1, 1)), // normal, pain, happy, surprise, angry, blink
};
const WALK = {
  body: [[0, 0, 0, 0], [.2, 0, -1, 0], [.4, 0, 0, 0], [.6, 0, 0, 0], [.8, 0, -1, 0], [1, 0, 0, 0]],
  back: [[0, 8, 0, 0], [.2, -8, 0, 0], [.4, -10, -4, .2], [.6, -8, -8, .3], [.8, 4, -4, -.2], [1, 8, 0, 0]],
  front: [[0, -10, -4, .2], [.2, -8, -8, .3], [.4, 4, -4, -.2], [.6, 8, 0, 0], [.8, 8, 0, 0], [1, -10, -4, .2]],
};
const RUN_LEFT = {
  body: [[0, 0, -1, 0], [.2, 0, 0, 0], [.4, 0, -1, 0], [.6, 0, 0, 0], [.8, 0, 0, 0], [1, 0, -1, 0]],
  back: [[0, 18, -8, -.27], [.2, 6, 0, 0], [.4, -7, 0, 0], [.6, -13, -4.5, .05], [.8, 0, -8, -.2], [1, 18, -8, -.27]],
  front: [[0, -11, -2.5, .05], [.2, -14, -5, .1], [.4, 11, -8, -.3], [.6, 18, -8, -.27], [.8, 3, 0, 0], [1, -11, -2.5, .05]],
};
const RUN_RIGHT = {
  body: [[0, 0, -1, 0], [.2, 0, 0, 0], [.4, 0, 0, 0], [.6, 0, -1, 0], [.8, 0, 0, 0], [1, 0, -1, 0]],
  back: [[0, -18, -8, .27], [.2, 0, -8, .2], [.4, 13, -4.5, -.05], [.6, 7, 0, 0], [.8, -6, 0, 0], [1, -18, -8, .27]],
  front: [[0, 11, -2.5, -.05], [.2, -3, 0, 0], [.4, -18, -8, .27], [.6, -11, -8, .3], [.8, 14, -5, -.1], [1, 11, -2.5, -.05]],
};
const IDLE = { back: [[0, -7, 0, 0]], front: [[0, 7, 0, 0]] }, AIR = { back: [[0, -3, 0, -.1]], front: [[0, 3, 0, -.1]] };
const SWING = [[0, 0, 0, -.1], [.3, 0, 0, .25], [.4, 0, 0, .3], [.5, 0, 0, .25], [1, 0, 0, -.1]];
const NINJA_SWING = [[0, 0, 0, -.25], [.1, 0, 0, -.05], [.15, 0, 0, .35], [.42, 0, 0, .4], [.5, 0, 0, .35], [1, 0, 0, -.25]];

// Where a grenade or bullet is after some seconds
function flight(s, time) {
  const d = Math.max(0, time) * s.speed;
  return [s.x + s.vx * d, s.y + s.vy * d + s.curve / 10000 * d * d];
}

function frame(keys, t, x = 0, y = 0) {
  if (!keys) return [x, y, 0];
  let i = 0;
  while (i < keys.length - 2 && t >= keys[i + 1][0]) i++;
  const a = keys[i], b = keys[Math.min(i + 1, keys.length - 1)];
  const f = b === a ? 0 : Math.min(1, Math.max(0, (t - a[0]) / (b[0] - a[0])));
  return [1, 2, 3].map(c => a[c] + (b[c] - a[c]) * f).map((v, c) => v + [x, y, 0][c]);
}

/* ---------- skins ---------- */
function hsl(color) { // the game's packed colour, never darker than half
  const h = (color >> 16 & 255) / 255 * 6, s = (color >> 8 & 255) / 255, l = .5 + (color & 255) / 510;
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(h % 2 - 1)), m = l - c / 2;
  return [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]][Math.floor(h) % 6].map(v => v + m);
}

// Skins with custom colours are drawn in grey and tinted
function greySkin({ w, h, px }) {
  const out = px.slice(), freq = new Uint32Array(256), bw = w * 3 / 8, bh = h * 3 / 4;
  for (let i = 0; i < out.length; i += 4) out[i] = out[i + 1] = out[i + 2] = (px[i] + px[i + 1] + px[i + 2]) / 3;
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) if (out[(y * w + x) * 4 + 3] > 128) freq[out[(y * w + x) * 4]]++;
  let main = 1;
  for (let i = 1; i < 256; i++) if (freq[i] > freq[main]) main = i;
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
    const i = (y * w + x) * 4, v = out[i];
    out[i] = out[i + 1] = out[i + 2] = v <= main ? v / main * 192 : (v - main) / (255 - main) * 63 + 192;
  }
  return { w, h, px: out };
}

// Mean colour of a skin's body, as bright as possible. The splatter of a death has it.
function bloodColor({ w, h, px }) {
  const sum = [0, 0, 0], bw = w * 3 / 8, bh = h * 3 / 4;
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
    const i = (y * w + x) * 4;
    if (px[i + 3] > 128) for (const c of [0, 1, 2]) sum[c] += px[i + c];
  }
  const length = Math.hypot(...sum) || 1;
  return sum.map(v => v / length);
}

/* ---------- effects ---------- */
// The particles of the game with its values. They are calculated from where and when
// something happened, so that they look the same after seeking and in a video.
const STEP = .01, FRICTION_STEPS = 5;
const PARTICLES = {
  ball: [1, 0, 1, 1], splat0: [2, 0, 1, 1], splat1: [3, 0, 1, 1], splat2: [4, 0, 1, 1],
  smoke: [0, 1, 1, 1], shell: [0, 2, 2, 2], explosion: [0, 4, 4, 4], airjump: [2, 2, 2, 2], hit: [4, 1, 2, 2],
};
const CONFETTI = [[1, .4, .4], [.4, 1, .4], [.4, .4, 1], [1, 1, .4], [.4, 1, 1], [1, .4, 1]];
const LONGEST_EFFECT = 1.2 * TICKS;

function randomFrom(seed) {
  return () => {
    seed = seed + 0x6D2B79F5 | 0;
    let v = Math.imul(seed ^ seed >>> 15, 1 | seed);
    v = v + Math.imul(v ^ v >>> 7, 61 | v) ^ v;
    return ((v ^ v >>> 14) >>> 0) / 4294967296;
  };
}

// Path of a particle, which bounces off walls
function fly(p, random, solid) {
  if (!p.vx && !p.vy && !p.gravity) return;
  const steps = Math.ceil(p.life / STEP) + 1, path = p.path = new Float32Array(steps * 2 + 2);
  let { x, y, vx, vy } = p;
  for (let i = 0; i <= steps; i++) {
    path[i * 2] = x; path[i * 2 + 1] = y;
    vy += p.gravity * STEP;
    if (i % FRICTION_STEPS === FRICTION_STEPS - 1) { vx *= p.friction; vy *= p.friction; }
    const dx = vx * STEP, dy = vy * STEP, bounce = -(.1 + random() * .9);
    if (solid(x + dx, y + dy)) {
      const sideways = solid(x + dx, y), down = solid(x, y + dy), both = !sideways && !down;
      if (sideways || both) vx *= bounce;
      if (down || both) vy *= bounce;
    } else { x += dx; y += dy; }
  }
}

function particlesOf(e, solid) {
  const random = randomFrom(Math.imul(e.tick, 73856093) ^ Math.imul(Math.round(e.x), 19349663) ^ Math.imul(Math.round(e.y), 83492791));
  const between = (a, b) => a + (b - a) * random(), turn = () => random() * Math.PI * 2;
  const list = [];
  const add = p => {
    p = { x: e.x, y: e.y, vx: 0, vy: 0, to: 0, rot: 0, spin: 0, gravity: 0, friction: 0, color: [1, 1, 1], alpha: 1, delay: 0, ...p };
    p.uv = particle(...PARTICLES[p.sprite]);
    fly(p, random, solid);
    list.push(p);
  };
  const push = speed => { const a = turn(); return { vx: Math.cos(a) * speed, vy: Math.sin(a) * speed }; };
  const splat = () => 'splat' + Math.floor(random() * 3);
  switch (e.type) {
    case 'airjump': {
      const rot = turn();
      for (const side of [-6, 6]) add({ sprite: 'airjump', x: e.x + side, y: e.y + 16, vy: -200, life: .5, from: 48, rot, spin: Math.PI * 2, gravity: 500, friction: .7 });
      break;
    }
    case 'spawn':
      for (let i = 0; i < 32; i++) add({ sprite: 'shell', ...push(random() ** 3 * 600), life: between(.3, .6), from: between(64, 96), rot: turn(), spin: random(), gravity: -400 * random(), friction: .7, color: [181 / 255, 80 / 255, 203 / 255] });
      break;
    case 'death':
      for (let i = 0; i < 64; i++) { const v = between(.75, 1); add({ sprite: splat(), ...push(between(.1, 1.1) * 900), life: between(.3, .6), from: between(24, 40), rot: turn(), spin: between(-.5, .5) * Math.PI, gravity: 800, friction: .8, color: [v, v, v], alpha: .75 }); }
      break;
    case 'finish':
      for (const [spread, speed, a, b] of [[.2, 2000, 1, 1.2], [.8, 1500, .8, 1]]) for (let i = 0; i < 32; i++) {
        const angle = -Math.PI / 2 + between(-spread, spread), v = between(.01, 1) * speed;
        add({ sprite: splat(), vx: Math.cos(angle) * v, vy: Math.sin(angle) * v, life: between(a, b), from: between(12, 24), rot: turn(), spin: between(-.5, .5) * Math.PI, gravity: -700, friction: .6, color: CONFETTI[Math.floor(random() * 6)], alpha: .75 });
      }
      break;
    case 'explosion': {
      add({ sprite: 'explosion', front: true, life: .4, from: 150, rot: turn() });
      // The smoke starts next to the wall, it would get stuck inside
      let { x, y } = e;
      if (solid(x, y)) {
        const [nx, ny] = [x, y].map(v => { const inside = v - Math.trunc(v / 32) * 32; return v + (inside > 16 ? 32 : -1) - inside; });
        [x, y] = [[nx, y], [x, ny], [nx, ny]].find(([a, b]) => !solid(a, b)) || [x, y];
      }
      for (let i = 0; i < 24; i++) { const v = between(.5, .75); add({ sprite: 'smoke', x, y, ...push(between(1, 1.2) * 1000), life: between(.5, .9), from: between(32, 40), gravity: -800 * random(), friction: .4, color: [v, v, v] }); }
      break;
    }
    case 'hammer': add({ sprite: 'hit', front: true, life: .3, from: 120, rot: turn() }); break;
    case 'skid':
      for (const delay of [0, .01]) {
        const v = push(50);
        add({ sprite: 'smoke', delay, x: e.x - e.dir * 6, y: e.y + 12, vx: v.vx - e.dir * 100 * e.speed, vy: v.vy - 50, life: between(.5, 1), from: between(24, 36), gravity: -500 * random(), friction: .7, color: [.75, .75, .75] });
      }
      break;
    case 'trail': // behind a grenade or bullet
      for (let time = e.first; time < e.last; time += e.grenade ? .02 : .01) {
        const [x, y] = e.at(time), v = e.grenade ? push(50) : {};
        add(e.grenade
          ? { sprite: 'smoke', delay: time - e.first, x, y, ...v, life: between(.5, 1), from: between(12, 20), gravity: -500 * random(), friction: .7 }
          : { sprite: 'ball', delay: time - e.first, x, y, life: between(.25, .5), from: 8 });
      }
  }
  return list;
}

/* ---------- renderer ---------- */
export class Renderer {
  constructor(canvas) {
    const gl = this.gl = canvas.getContext('webgl2', { alpha: false, antialias: true, preserveDrawingBuffer: true });
    if (!gl) throw new Error('This browser has no WebGL 2, which the preview needs');
    this.canvas = canvas;
    this.tiles = this.program(TILE_VS, TILE_FS);
    this.quads = this.program(QUAD_VS, QUAD_FS);
    this.corner = this.buffer(new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]));
    this.edge = gl.createBuffer();
    this.batch = new Float32Array(6 * 8 * 2048);
    this.batchBuffer = gl.createBuffer();
    this.used = 0;
    this.white = this.texture({ w: 1, h: 1, px: new Uint8Array([255, 255, 255, 255]) });
    this.skins = new Map();
    this.calculated = [];
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  destroy() { this.gone = true; this.gl.getExtension('WEBGL_lose_context')?.loseContext(); }

  program(vs, fs) {
    const gl = this.gl, id = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(id, s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    }
    gl.linkProgram(id);
    return { id, view: gl.getUniformLocation(id, 'view'), color: gl.getUniformLocation(id, 'color') };
  }

  buffer(data) {
    const gl = this.gl, b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    return b;
  }

  texture(img, wrap) {
    const gl = this.gl, t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, img.w, img.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, premultiply(img.px.slice()));
    this.filter(gl.TEXTURE_2D, wrap ? gl.REPEAT : gl.CLAMP_TO_EDGE);
    // Smaller versions would mix neighbouring sprites
    if (!wrap) gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LOD, 2);
    return t;
  }

  // One layer per tile, so that neighbouring tiles can't bleed into each other
  tileTexture(img) {
    if (img.w % 16 || img.h % 16) {
      const c = new OffscreenCanvas(img.w, img.h);
      c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(img.px), img.w, img.h), 0, 0);
      img = pixels(c, 1024, 1024);
    }
    const gl = this.gl, t = gl.createTexture(), w = img.w / 16, h = img.h / 16, px = premultiply(img.px.slice()), row = w * 4;
    const out = new Uint8Array(px.length);
    for (let i = 0; i < 256; i++) for (let y = 0; y < h; y++) {
      const from = (((i >> 4) * h + y) * img.w + i % 16 * w) * 4;
      out.set(px.subarray(from, from + row), (i * h + y) * row);
    }
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, t);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, Math.floor(Math.log2(Math.max(w, h))) + 1, gl.RGBA8, w, h, 256);
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, 0, w, h, 256, gl.RGBA, gl.UNSIGNED_BYTE, out);
    this.filter(gl.TEXTURE_2D_ARRAY, gl.CLAMP_TO_EDGE);
    return t;
  }

  filter(target, wrap) {
    const gl = this.gl;
    gl.generateMipmap(target);
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(target, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(target, gl.TEXTURE_WRAP_T, wrap);
  }

  /* ----- loading ----- */
  async loadGraphics(signal) {
    const names = ['game', 'emoticons', 'particles'];
    const [images, skin] = [await Promise.all(names.map(n => loadImage('core', n, signal))), await loadImage('core', 'default', signal)];
    names.forEach((n, i) => { if (images[i]) this[n] = this.texture(images[i]); });
    if (skin) this.defaultSkin = { plain: this.texture(skin), grey: this.texture(greySkin(skin)), blood: bloodColor(skin) };
    return !!(this.game && skin);
  }


  async loadSkins(names, signal) {
    await Promise.all(names.filter(n => !this.skins.has(n)).map(async name => {
      this.skins.set(name, null);
      const img = await loadImage('skin', name, signal).catch(() => null);
      if (img && !this.gone) this.skins.set(name, { plain: this.texture(img), grey: this.texture(greySkin(img)), blood: bloodColor(img) });
    }));
  }

  async loadMap(map, signal) {
    this.map = map;
    const tileImages = new Set(), quadImages = new Set();
    for (const g of map.groups) for (const l of g.layers) if (l.image >= 0) (l.kind === 'quads' ? quadImages : l.kind === 'tiles' ? tileImages : new Set()).add(l.image);
    await Promise.all(map.images.map(async (img, i) => {
      if (!tileImages.has(i) && !quadImages.has(i)) return;
      let px = null;
      if (img.external) {
        const raw = await img.name;
        px = await loadImage('mapres', new TextDecoder().decode(raw.subarray(0, raw.indexOf(0))), signal);
      } else {
        let bytes = await img.data();
        if (bytes && img.rgb) {
          const full = new Uint8Array(img.w * img.h * 4).fill(255);
          for (let k = 0, n = img.w * img.h; k < n; k++) full.set(bytes.subarray(k * 3, k * 3 + 3), k * 4);
          bytes = full;
        }
        if (bytes?.length >= img.w * img.h * 4) px = { w: img.w, h: img.h, px: bytes.subarray(0, img.w * img.h * 4) };
      }
      if (!px || this.gone) return;
      if (tileImages.has(i)) img.tiles = this.tileTexture(px);
      if (quadImages.has(i)) img.quads = this.texture(px, true);
    }));
    for (const g of map.groups) for (const l of g.layers) if (l.kind !== 'quads') this.prepareTiles(l); else l.view = l.data && new DataView(l.data.buffer, l.data.byteOffset, l.data.byteLength);
  }

  // Puts the tiles that aren't empty into a buffer, row by row
  prepareTiles(l) {
    const { w, h, stride, data } = l;
    const at = { tele: 1, speedup: 2, switch: 1, tune: 1 }[l.kind] ?? 0;
    l.index = i => data[i * stride + at];
    l.flags = i => l.kind === 'switch' ? data[i * 4 + 2] : stride === 4 ? data[i * 4 + 1] : 0;
    let n = 0;
    for (let i = 0; i < w * h; i++) if (l.index(i)) n++;
    const buf = new ArrayBuffer(n * 8), xy = new Int16Array(buf), t = new Uint8Array(buf);
    l.rows = new Uint32Array(h + 1);
    l.arrows = [];
    for (let y = 0, o = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x, index = l.index(i);
        if (!index) continue;
        xy[o * 4] = x; xy[o * 4 + 1] = y; t[o * 8 + 4] = index; t[o * 8 + 5] = l.flags(i);
        o++;
        if (l.kind === 'speedup' && data[i * 6]) l.arrows.push([x, y, (data[i * 6 + 4] | data[i * 6 + 5] << 8) << 16 >> 16]);
      }
      l.rows[y + 1] = o;
    }
    l.buffer = this.buffer(t);
  }

  /* ----- drawing ----- */
  setView(x0, y0, w, h) { this.flush(); this.view = [x0, y0, w, h]; }

  drawTiles(l, texture, color) {
    if (!texture || color[3] <= 0) return;
    this.flush();
    const gl = this.gl, [x0, y0, vw, vh] = this.view;
    gl.useProgram(this.tiles.id);
    gl.uniform4fv(this.tiles.view, this.view);
    gl.uniform4fv(this.tiles.color, color);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, texture);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.corner);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(0, 0);
    const draw = (buffer, first, count) => {
      if (count <= 0) return;
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.enableVertexAttribArray(1); gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(1, 2, gl.SHORT, false, 8, first * 8);
      gl.vertexAttribIPointer(2, 2, gl.UNSIGNED_BYTE, 8, first * 8 + 4);
      gl.vertexAttribDivisor(1, 1); gl.vertexAttribDivisor(2, 1);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    };
    const left = Math.floor(x0 / 32), top = Math.floor(y0 / 32), right = Math.floor((x0 + vw) / 32), bottom = Math.floor((y0 + vh) / 32);
    const r0 = Math.min(l.h, Math.max(0, top)), r1 = Math.min(l.h, Math.max(0, bottom + 1));
    draw(l.buffer, l.rows[r0], l.rows[r1] - l.rows[r0]);

    // The game repeats the outermost tiles endlessly
    if (left < 0 || top < 0 || right >= l.w || bottom >= l.h) {
      const out = [], cx = (x0 + vw / 2) / 32, cy = (y0 + vh / 2) / 32, max = 250;
      for (let y = Math.max(top, Math.floor(cy - max)); y <= Math.min(bottom, cy + max); y++)
        for (let x = Math.max(left, Math.floor(cx - max)); x <= Math.min(right, cx + max); x++) {
          if (x >= 0 && y >= 0 && x < l.w && y < l.h) { x = l.w - 1; continue; }
          const i = Math.min(l.h - 1, Math.max(0, y)) * l.w + Math.min(l.w - 1, Math.max(0, x)), index = l.index(i);
          if (index) out.push(x, y, index | l.flags(i) << 8, 0);
        }
      gl.bindBuffer(gl.ARRAY_BUFFER, this.edge);
      gl.bufferData(gl.ARRAY_BUFFER, new Int16Array(out), gl.STREAM_DRAW);
      draw(this.edge, 0, out.length / 4);
    }
    gl.vertexAttribDivisor(1, 0); gl.vertexAttribDivisor(2, 0);
  }

  use(texture) { if (this.current !== texture) { this.flush(); this.current = texture; } }

  vertex(x, y, u, v, c) {
    if (this.used === this.batch.length) {
      // Only full triangles are in here, as its size is a multiple of one
      this.flush();
    }
    const b = this.batch, o = this.used;
    b[o] = x; b[o + 1] = y; b[o + 2] = u; b[o + 3] = v; b[o + 4] = c[0]; b[o + 5] = c[1]; b[o + 6] = c[2]; b[o + 7] = c[3];
    this.used += 8;
  }

  sprite(texture, [u0, v0, u1, v1], x, y, w, h, angle = 0, color = [1, 1, 1, 1]) {
    this.use(texture);
    if (this.fade !== undefined) color = [color[0], color[1], color[2], color[3] * this.fade];
    const c = Math.cos(angle), s = Math.sin(angle), hw = w / 2, hh = h / 2;
    const p = [[-hw, -hh, u0, v0], [hw, -hh, u1, v0], [-hw, hh, u0, v1], [hw, hh, u1, v1]];
    for (const i of [0, 1, 2, 2, 1, 3]) this.vertex(x + p[i][0] * c - p[i][1] * s, y + p[i][0] * s + p[i][1] * c, p[i][2], p[i][3], color);
  }

  flush() {
    if (!this.used) return;
    const gl = this.gl;
    gl.useProgram(this.quads.id);
    gl.uniform4fv(this.quads.view, this.view);
    gl.bindTexture(gl.TEXTURE_2D, this.current);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.batchBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.batch.subarray(0, this.used), gl.STREAM_DRAW);
    [[2, 0], [2, 8], [4, 16]].forEach(([n, o], i) => { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, gl.FLOAT, false, 32, o); gl.vertexAttribDivisor(i, 0); });
    gl.drawArrays(gl.TRIANGLES, 0, this.used / 8);
    this.used = 0;
  }

  drawQuads(l, ms, alpha) {
    if (!l.view || alpha <= 0) return;
    this.use(l.image >= 0 ? this.map.images[l.image]?.quads || null : this.white);
    if (!this.current) return;
    for (let q = 0; q < l.count && (q + 1) * 152 <= l.view.byteLength; q++) {
      const int = i => l.view.getInt32(q * 152 + i * 4, true);
      const tint = envelope(this.map, int(36), ms + int(37), [1, 1, 1, 1]);
      if (tint[3] <= 0) continue;
      const [mx, my, rot] = envelope(this.map, int(34), ms + int(35), [0, 0, 0, 0]);
      const px = int(8) / 1024, py = int(9) / 1024, c = Math.cos(rot * Math.PI / 180), s = Math.sin(rot * Math.PI / 180);
      const v = [0, 1, 2, 3].map(k => {
        const x = int(k * 2) / 1024 - px, y = int(k * 2 + 1) / 1024 - py;
        const col = [0, 1, 2, 3].map(j => int(10 + k * 4 + j) / 255 * tint[j]);
        col[3] *= alpha;
        return [px + x * c - y * s + mx, py + x * s + y * c + my, int(26 + k * 2) / 1024, int(27 + k * 2) / 1024, col];
      });
      for (const k of [0, 1, 3, 0, 3, 2]) this.vertex(...v[k]);
    }
  }

  // Size of the visible area in units, like the game computes it
  static screen(aspect, zoom) {
    const f = Math.sqrt(1150000) / Math.sqrt(aspect);
    let w = f * aspect, h = f;
    if (w > 1500) { w = 1500; h = w / aspect; }
    if (h > 1050) { h = 1050; w = h * aspect; }
    return [w * zoom, h * zoom];
  }

  groupView(g, cam, aspect) {
    const zoomPar = Math.min(100, Math.max(0, Math.max(g.parX, g.parY)));
    const [w, h] = Renderer.screen(aspect, 1).map(v => v * (zoomPar * (cam.zoom - 1) + 100) / 100);
    return [g.offX + cam.x * g.parX / 100 - w / 2, g.offY + cam.y * g.parY / 100 - h / 2, w, h];
  }

  gameView(cam, aspect) {
    const [w, h] = Renderer.screen(aspect, cam.zoom);
    return [cam.x - w / 2, cam.y - h / 2, w, h];
  }

  /** Draws everything that isn't text. `entities` goes from 0 (off) to 1 (only entities). */
  render(scene, t, cam, { entities = 0, cid = -1, others = 1, plainSkins = false, cursor = false, flag = true, vitals = false } = {}) {
    this.recordFlag = flag;
    Object.assign(this, { cid, others, plainSkins });
    const gl = this.gl, { width: W, height: H } = this.canvas, aspect = W / H, ms = t * 1000 / TICKS;
    gl.viewport(0, 0, W, H);
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(...(entities >= 1 ? [.5, .5, .5] : [0, 0, 0]), 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this.current = null;
    const view = this.gameView(cam, aspect);

    if (this.map) {
      let passed = false;
      for (const g of this.map.groups) {
        if (g.clip) {
          const [x, y, w, h] = g.clip, sx = (x - view[0]) / view[2] * W, sy = (y - view[1]) / view[3] * H;
          const ex = sx + w / view[2] * W, ey = sy + h / view[3] * H;
          this.flush();
          gl.enable(gl.SCISSOR_TEST);
          const [l, r] = [sx, ex].map(v => Math.round(Math.min(W, Math.max(0, v)))), [top, b] = [sy, ey].map(v => Math.round(Math.min(H, Math.max(0, v))));
          gl.scissor(l, H - b, Math.max(0, r - l), Math.max(0, b - top));
        }
        this.setView(...this.groupView(g, cam, aspect));
        for (const l of g.layers) {
          if (l.kind === 'quads') this.drawQuads(l, ms, 1 - entities);
          else if (l.kind === 'tiles') {
            const c = envelope(this.map, l.env, ms + l.envOffset, [1, 1, 1, 1]);
            this.drawTiles(l, this.map.images[l.image]?.tiles, l.color.map((v, i) => v * c[i] * (i === 3 ? 1 - entities : 1)));
          } else if (l.kind === 'game') {
            passed = true;
            this.flush();
            gl.disable(gl.SCISSOR_TEST);
            this.setView(...view);
            this.drawWorld(scene, t);
            // In front of the players and hooks, as in the game
            if (entities) this.drawEntities(entities);
            this.setView(...this.groupView(g, cam, aspect));
          }
        }
        this.flush();
        gl.disable(gl.SCISSOR_TEST);
      }
      if (passed) {
        this.setView(...view);
        this.drawEffects(scene, t);
        if (vitals) this.drawVitals(scene, t, view);
        if (cursor) this.drawCursor(scene, t, view, cam.zoom);
        return;
      }
    }
    this.setView(...view);
    this.drawWorld(scene, t);
    this.drawEffects(scene, t);
    if (vitals) this.drawVitals(scene, t, view);
    if (cursor) this.drawCursor(scene, t, view, cam.zoom);
  }

  // Where the followed player aims, at the edge of the picture if it's further away. Has the same size at every zoom, as in the game.
  drawCursor(scene, t, [x, y, w, h], zoom) {
    const c = scene.character(this.cid, t);
    if (!c || !this.game) return;
    const dx = c.x + c.targetX - x - w / 2, dy = c.y + c.targetY - y - h / 2, far = Math.max(1, Math.abs(dx) / (w / 2), Math.abs(dy) / (h / 2));
    this.setView(x, y, w, h);
    this.sprite(this.game, CURSORS[c.weapon] || CURSORS[0], x + w / 2 + dx / far, y + h / 2 + dy / far, CURSOR * zoom, CURSOR * zoom);
    this.flush();
  }

  // Hearts, shields and grenades of the followed player, in the corner as in the game
  drawVitals(scene, t, [x, y, w, h]) {
    const v = scene.vitals.get(this.cid)?.findLast(v => v.tick <= t);
    if (!v || !this.game || !scene.character(this.cid, t)) return;
    const u = Math.min(h / 300, w / 400), icon = (uv, i, row) => this.sprite(this.game, uv, x + (10 + i * 12) * u, y + (10 + row * 12) * u, 10 * u, 10 * u);
    this.setView(x, y, w, h);
    for (let i = 0; i < 10; i++) {
      icon(game(i < v.health ? 21 : 23, 0, 2, 2), i, 0);
      icon(game(i < v.armor ? 21 : 23, 2, 2, 2), i, 1);
      if (i < v.ammo) icon(WEAPONS[3].shot, i, 2);
    }
    this.flush();
  }

  drawEntities(alpha) {
    const layers = this.map.gameGroup.layers.filter(l => l.kind !== 'tiles' && l.kind !== 'quads');
    for (const l of layers) {
      if (l.kind !== 'speedup') this.drawTiles(l, this.entities, [1, 1, 1, alpha]);
      const [x0, y0, w, h] = this.view;
      if (this.arrow) for (const [x, y, angle] of l.arrows)
        if (x * 32 > x0 - 32 && x * 32 < x0 + w && y * 32 > y0 - 32 && y * 32 < y0 + h)
          this.sprite(this.arrow, [0, 0, 1, 1], x * 32 + 16, y * 32 + 16, 35.2, 35.2, angle * Math.PI / 180, [1, 1, 1, alpha]);
    }
  }

  solid(x, y) {
    const g = this.map?.game;
    if (!g) return false;
    const i = g.index(Math.min(g.h - 1, Math.max(0, Math.floor(y / 32))) * g.w + Math.min(g.w - 1, Math.max(0, Math.floor(x / 32))));
    return i === 1 || i === 3;
  }

  // Other players can be faded or hidden, with everything that belongs to them
  as(owner, draw) {
    const seen = owner === undefined || owner === this.cid ? 1 : this.others;
    if (!seen) return;
    this.fade = seen < 1 ? seen : undefined;
    draw();
    this.fade = undefined;
  }

  drawWorld(scene, t) {
    if (!this.game) return;
    for (const e of scene.trailsAt(t)) this.as(e.owner, () => this.drawParticles(e, t));
    for (const p of scene.pickups) this.drawPickup(p, t);
    const flag = (team, x, y) => this.sprite(this.game, game(team ? 12 : 16, 8, 4, 8), x, y - 31.5, 42, 84);
    for (const f of scene.flags) if (f.from <= t && t < f.to + 1) flag(f.team, f.x, f.y);
    for (const s of scene.shotsAt(t)) this.as(s.owner, () => s.laser ? this.drawLaser(s, t) : this.drawShot(s, t));
    const chars = scene.charactersAt(t), holder = scene.character(this.cid, t);
    if (holder && this.recordFlag) for (const f of scene.carried) if (f.from <= t && t < f.to + 1) flag(f.team, holder.x, holder.y);
    // The followed player in front
    chars.sort((a, b) => (a.cid === this.cid) - (b.cid === this.cid));
    for (const c of chars) if (c.hooking) this.as(c.cid, () => this.drawHook(c, chars));
    for (const c of chars) this.as(c.cid, () => this.drawPlayer(c, scene, t));
    this.flush();
  }

  // In front of everything, also of the map
  drawEffects(scene, t) {
    if (!this.particles) return;
    const list = scene.effectsAt(t), skids = this.map?.game ? scene.skidsAt(t, this.map, (x, y) => this.solid(x, y)) : [];
    for (const e of list) this.as(e.owner, () => this.drawParticles(e, t, true));
    for (const e of [...skids, ...list]) this.as(e.owner, () => this.drawParticles(e, t, false, e.type === 'death' ? this.skinOf({ info: scene.infoOf(e.owner, e.tick) })?.blood : undefined));
    for (const e of list) if (e.type === 'star') this.as(e.owner, () => this.drawStar(e, t));
    this.flush();
  }

  drawParticles(e, t, front, tint) {
    if (!this.particles) return;
    if (!e.parts) {
      e.parts = particlesOf(e, (x, y) => this.solid(x, y));
      // Forgets the oldest ones, they can be calculated again
      this.calculated.push(e);
      if (this.calculated.length > 600) for (const old of this.calculated.splice(0, 200)) old.parts = null;
    }
    const now = (t - e.tick) / TICKS;
    for (const p of e.parts) {
      const age = now - p.delay;
      if (age < 0 || age > p.life || (front !== undefined && front !== !!p.front)) continue;
      let { x, y } = p;
      if (p.path) {
        const k = age / STEP, i = Math.floor(k) * 2, f = k % 1;
        x = p.path[i] + (p.path[i + 2] - p.path[i]) * f; y = p.path[i + 1] + (p.path[i + 3] - p.path[i + 1]) * f;
      }
      const size = p.from + (p.to - p.from) * age / p.life, c = p.color;
      this.sprite(this.particles, p.uv, x, y, size, size, p.rot + p.spin * age, tint ? [c[0] * tint[0], c[1] * tint[1], c[2] * tint[2], p.alpha] : [...c, p.alpha]);
    }
  }

  // Shows damage, flies away from where the hit came from
  drawStar(e, t) {
    const left = .75 - (t - e.tick) / TICKS;
    if (left < 0 || !this.game) return;
    const far = 75 * (1 - Math.min(1, Math.max(0, (left - .6) / .15))), angle = e.angle / 256;
    this.sprite(this.game, game(15, 0, 2, 2), e.x - Math.cos(angle) * far, e.y - Math.sin(angle) * far, 33.94, 33.94, e.angle * 2.4 + left * 2, [1, 1, 1, Math.min(1, left / .1)]);
  }

  drawPickup({ type, subtype, x, y, gone }, t) {
    if (gone.some(([from, to]) => from <= t && t < to)) return;
    const w = type < 2 ? { uv: game(type ? 12 : 10, 2, 2, 2), size: sized(2, 2, 64) } : WEAPONS[type === 3 ? 5 : subtype];
    const swing = t / TICKS * 2 + (x + y) / 32;
    if (w) this.sprite(this.game, w.uv, x + Math.cos(swing) * 2.5, y + Math.sin(swing) * 2.5, ...w.size);
  }

  drawShot(s, t) {
    const w = WEAPONS[s.weapon];
    if (!w?.shot) return;
    const at = time => flight(s, time);
    const time = (t - s.start) / TICKS, [x, y] = at(time), [px, py] = at(time - .001);
    const angle = s.weapon === 3 ? time * Math.PI * 4 : Math.atan2(y - py, x - px);
    this.sprite(this.game, w.shot, x, y, 32, 32, time > 0 || s.weapon === 3 ? angle : Math.atan2(s.vy, s.vx));
  }

  drawLaser(s, t) {
    const left = 1 - Math.min(1, Math.max(0, (t - s.start) / TICKS / .15));
    const dx = s.x - s.fromX, dy = s.y - s.fromY, d = Math.hypot(dx, dy), angle = Math.atan2(dy, dx);
    for (const [size, head, color] of [[14, 24, [.074, .074, .247, 1]], [10, 20, [.498, .498, 1, 1]]]) {
      if (d > 0) this.sprite(this.white, [0, 0, 1, 1], (s.x + s.fromX) / 2, (s.y + s.fromY) / 2, d, size * left, angle, color);
      this.sprite(this.particles, particle(2, 0, 1, 1), s.x, s.y, head, head, Math.floor(t), color);
    }
  }

  drawHook(c, chars) {
    const target = chars.find(o => o.cid === c.hooked);
    const hx = target ? target.x : c.hookX, hy = target ? target.y : c.hookY;
    const d = Math.hypot(c.x - hx, c.y - hy) || 1, dx = (c.x - hx) / d, dy = (c.y - hy) / d, angle = Math.atan2(dy, dx) + Math.PI;
    this.sprite(this.game, HOOK, hx, hy, 24, 16, angle);
    for (let f = 24, n = 0; f < d && n < 1024; f += 24, n++) this.sprite(this.game, CHAIN, hx + dx * f, hy + dy * f, 24, 16, angle);
    this.drawHand(c, c.x, c.y, -dx, -dy, -Math.PI / 2, 20, 0);
  }

  drawHand(c, x, y, dx, dy, offset, px, py) {
    const side = dx < 0 ? -1 : 1, skin = this.skinOf(c);
    if (!skin) return;
    const hx = x + dx + dx * px - dy * side * py, hy = y + dy + dy * px + dx * side * py, angle = Math.atan2(dy, dx) + side * offset;
    this.sprite(skin.texture, TEE.handLine, hx, hy, 20, 20, angle, skin.body);
    this.sprite(skin.texture, TEE.hand, hx, hy, 20, 20, angle, skin.body);
  }

  skinOf(c) {
    const i = c.info || {}, skin = !this.plainSkins && this.skins.get(i.skin) || this.defaultSkin;
    if (!skin) return null;
    return i.custom
      ? { texture: skin.grey, blood: i.bodyColor ??= hsl(i.body), body: [...i.bodyColor, 1], feet: [...(i.feetColor ??= hsl(i.feet)), 1] }
      : { texture: skin.plain, blood: skin.blood, body: [1, 1, 1, 1], feet: [1, 1, 1, 1] };
  }

  drawPlayer(c, scene, t) {
    const { x, y } = c, skin = this.skinOf(c), len = Math.hypot(c.aimX, c.aimY) || 1;
    const dx = c.aimX || c.aimY ? c.aimX / len : 1, dy = c.aimY / len, aim = Math.atan2(dy, dx), left = dx < 0;
    const attack = t - c.attack;

    let anim = {}, at = 0;
    const other = c.dir === -1 && c.vx > 0 || c.dir === 1 && c.vx < 0;
    if (!this.solid(c.tickX, c.tickY + 16)) anim = AIR;
    else if (Math.abs(c.vx) * 256 <= 1) anim = IDLE;
    else if (!other) {
      const run = Math.abs(c.vx) * 256 >= 5000, length = run ? 200 : 100;
      anim = run ? c.vx < 0 ? RUN_LEFT : RUN_RIGHT : WALK;
      at = (x % length + length) % length / length;
    }
    const body = frame(anim.body, at, 0, -4), back = frame(anim.back, at, 0, 10), front = frame(anim.front, at, 0, 10);

    const w = WEAPONS[c.weapon];
    if (w) {
      const uv = left ? FLIP_Y(w.uv) : w.uv;
      if (c.weapon === 0 || c.weapon === 5) {
        const swing = frame(c.weapon ? NINJA_SWING : SWING, Math.min(1, Math.max(0, attack / TICKS * (c.weapon ? 2 : 5))))[2] * Math.PI * 2;
        this.sprite(this.game, uv, x - (left ? w.x : 0), y + w.y, ...w.size, -Math.PI / 2 + (left ? -swing : swing));
      } else {
        const recoil = attack >= 0 && attack < 5 ? Math.sin(attack / 5 * Math.PI) * 10 : 0;
        const wx = x + dx * (w.x - recoil), wy = y + dy * (w.x - recoil) + w.y;
        this.sprite(this.game, uv, wx, wy, ...w.size, aim);
        if (w.muzzle && attack >= 0 && attack < 5) {
          const oy = left ? w.muzzle[1] : -w.muzzle[1], uvm = w.muzzles[Math.floor(t) % 3], [sw, sh] = sized(96, 64, w.muzzle[2]);
          this.sprite(this.game, left ? FLIP_Y(uvm) : uvm, wx + dx * w.muzzle[0] - dy * oy, wy + dy * w.muzzle[0] + dx * oy, sw * 4 / 3, sh, aim, [1, 1, 1, Math.min(1, 2 - attack / 2.5)]);
        }
        if (w.hand) this.drawHand(c, wx, wy, dx, dy, ...w.hand);
      }
    }

    if (skin) for (const line of [true, false]) {
      this.foot(skin, line, x, y, back);
      this.sprite(skin.texture, line ? TEE.bodyLine : TEE.body, x + body[0], y + body[1], 64, 64, body[2] * Math.PI * 2, skin.body);
      if (!line) {
        const size = 25.6, high = c.emote === 5 ? 9.6 : size, gap = (.075 - .01 * Math.abs(dx)) * 64;
        const ex = x + body[0] + dx * 8, ey = y + body[1] + (-.05 + dy * .1) * 64;
        this.sprite(skin.texture, TEE.eyes[c.emote] || TEE.eyes[0], ex - gap, ey, size, high, 0, skin.body);
        this.sprite(skin.texture, TEE.eyes[c.emote] || TEE.eyes[0], ex + gap, ey, -size, high, 0, skin.body);
      }
      this.foot(skin, line, x, y, front);
    }

    const e = scene.emoticonOf(c.cid, t);
    if (e && this.emoticons) {
      const since = t - e.tick, end = 100 - since, h = Math.min(1, since / 5);
      const col = e.id % 4, row = e.id >> 2;
      this.sprite(this.emoticons, part(4, 4, col, row, 1, 1), x, y - 23 - 32 * h, 64, 64 * h, Math.PI / 6 * Math.sin(5 * (since < 10 ? since / 10 : 0)), [1, 1, 1, Math.min(1, end / 10)]);
    }
  }

  foot(skin, line, x, y, f) {
    this.sprite(skin.texture, line ? TEE.footLine : TEE.foot, x + f[0], y + f[1], 64, 32, f[2] * Math.PI * 2, skin.feet);
  }
}

/* ---------- demo contents ---------- */
export class Scene {
  constructor(buffer) {
    const size = new DataView(buffer).getUint32(0, true);
    const h = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, size)));
    this.rows = new Int32Array(buffer, 4 + size);
    this.fields = h.fields;
    this.start = h.start; this.end = h.end; this.local = h.local;
    this.tracks = h.tracks;
    this.byPlayer = new Map();
    for (const t of h.tracks) this.byPlayer.set(t.cid, [...(this.byPlayer.get(t.cid) || []), t]);
    this.infos = new Map();
    for (const { tick, info } of h.players) this.infos.set(info.cid, [...(this.infos.get(info.cid) || []), { ...info, tick }]);
    const tuning = h.tuning ? { 1: h.tuning[0], 2: h.tuning[1], 3: h.tuning[2] } : { 1: [125, 220000], 2: [125, 275000], 3: [700, 100000] };
    this.shots = h.shots.map(([from, to, [laser, start, x, y, a, b, weapon]]) => laser
      ? { from, to, start, x, y, fromX: a, fromY: b, laser: true }
      : { from, to, start, x, y, vx: a / 100, vy: b / 100, weapon, curve: tuning[weapon]?.[0] / 100, speed: tuning[weapon]?.[1] / 100 }).sort((a, b) => a.from - b.from);
    this.longest = this.shots.reduce((m, s) => Math.max(m, s.to - s.from), 0);
    this.effects = h.events.map(([tick, type, x, y, owner, angle]) => ({ tick, type, x, y, owner: owner ?? undefined, angle }));
    this.sounds = h.sounds.map(([tick, id, x, y]) => ({ tick, id, x, y }));
    this.pickups = h.pickups.map(([type, subtype, x, y, gone = []]) => ({ type, subtype, x, y, gone }));
    // Health, shields and ammo by player, only where the game shows them
    this.vitals = new Map();
    for (const [tick, cid, health, armor, ammo] of h.vitals || []) this.vitals.set(cid, [...(this.vitals.get(cid) || []), { tick, health, armor, ammo }]);
    this.carried = (h.carried || []).map(([team, from, to]) => ({ team, from, to }));
    this.flags = h.flags.map(([team, x, y, from, to]) => ({ team, x, y, from, to }));
    this.findOwners();
    this.trails = this.shots.filter(s => WEAPONS[s.weapon]?.shot && !s.laser).map(s => ({
      type: 'trail', tick: s.start, x: s.x, y: s.y, owner: s.owner, grenade: s.weapon === 3, from: s.from, to: s.to,
      first: 0, last: (s.to - s.start) / TICKS, at: time => flight(s, time),
    }));
    this.messages = h.messages.map(([tick, type, cid, value]) => ({ tick, type, cid, value }));
    this.emoticons = this.messages.filter(m => m.type === 'emoticon');
    this.teams = h.teams; this.timer = h.timer;
  }

  // Shots, explosions and sounds don't say whose they are, but where they were
  findOwners() {
    const nearest = (tick, x, y, limit) => {
      let best, distance = limit;
      for (const cid of this.byPlayer.keys()) {
        const at = this.place(cid, tick), d = at ? Math.hypot(at[0] - x, at[1] - y) : Infinity;
        if (d < distance) { distance = d; best = cid; }
      }
      return best;
    };
    for (const s of this.shots) s.owner = nearest(s.start, s.laser ? s.fromX : s.x, s.laser ? s.fromY : s.y, 80);
    const shots = this.shots.filter(s => WEAPONS[s.weapon]?.shot);
    // Whose grenade exploded or whose bullet hit
    const ended = (tick, x, y, grenade = true) => {
      let best, distance = 200;
      for (const s of this.between(shots, 'from', tick - 110, tick)) {
        if (Math.abs(s.to - tick) > 2 || (s.weapon === 3) !== grenade) continue;
        const at = flight(s, (tick - s.start) / TICKS), off = Math.hypot(at[0] - x, at[1] - y);
        if (off < distance) { distance = off; best = s.owner; }
      }
      return best ?? nearest(tick, x, y, 200);
    };
    for (const e of this.effects) e.owner ??= e.type === 'explosion' ? ended(e.tick, e.x, e.y) : nearest(e.tick, e.x, e.y, 100) ?? (e.type === 'star' ? ended(e.tick, e.x, e.y, false) : undefined);
    for (const s of this.sounds) s.owner = s.id === 6 ? ended(s.tick, s.x, s.y) : nearest(s.tick, s.x, s.y, 100);
  }

  // Position of a player at or right before a tick
  place(cid, tick) {
    const k = this.byPlayer.get(cid).findLast(k => k.from <= tick);
    if (!k || tick - k.to > 2) return null;
    const o = k.offset + (Math.min(tick, k.to) - k.from) * this.fields;
    return [this.rows[o], this.rows[o + 1]];
  }

  get skins() { return [...new Set([...this.infos.values()].flat().map(i => i.skin).filter(Boolean))]; }

  infoOf(cid, t) {
    const l = this.infos.get(cid) || [];
    return l.findLast(i => i.tick <= t) || l[0];
  }

  teamOf(cid, t) { return this.teams.findLast(x => x[0] <= t)?.[1][cid] || 0; }

  character(cid, t) {
    const i = Math.floor(t + 1e-6), track = this.byPlayer.get(cid)?.find(k => i >= k.from && i <= k.to);
    if (!track) return null;
    const r = this.rows, a = track.offset + (i - track.from) * this.fields, b = i < track.to ? a + this.fields : a, f = t - i;
    // Teleports aren't smoothed
    const jump = Math.hypot(r[b] - r[a], r[b + 1] - r[a + 1]) > 200, mix = k => jump ? r[a + k] : r[a + k] + (r[b + k] - r[a + k]) * f;
    const s = r[a + 4], hooking = !!(s >> 4 & 1), still = hooking && r[b + 4] >> 4 & 1;
    // Aim turns the short way round
    const from = Math.atan2(r[a + 10], r[a + 9]), turn = Math.atan2(r[b + 10], r[b + 9]) - from, aim = from + Math.atan2(Math.sin(turn), Math.cos(turn)) * f;
    return {
      cid, info: this.infoOf(cid, t), x: mix(0), y: mix(1), tickX: r[b], tickY: r[b + 1], vx: r[b + 2] / 256, vy: r[b + 3] / 256,
      dir: (s & 3) - 1, jump: !!(s >> 2 & 1), hooking, weapon: s >> 5 & 7, emote: s >> 8 & 7, hooked: r[a + 5],
      hookX: still ? mix(6) : r[a + 6], hookY: still ? mix(7) : r[a + 7], attack: r[a + 8], aimX: Math.cos(aim), aimY: Math.sin(aim), targetX: r[a + 9] + (r[b + 9] - r[a + 9]) * f, targetY: r[a + 10] + (r[b + 10] - r[a + 10]) * f,
    };
  }

  charactersAt(t) { return [...this.byPlayer.keys()].map(cid => this.character(cid, t)).filter(Boolean); }

  // Where the camera of a player is, also while they are dead
  position(cid, t) {
    const c = this.character(cid, t), list = this.byPlayer.get(cid);
    if (c || !list) return c;
    const before = list.findLast(k => k.to < t);
    return before ? this.character(cid, before.to) : this.character(cid, list[0].from);
  }

  // Index of the first entry at or after a tick, lists are sorted by it
  static first(list, key, tick) {
    let lo = 0, hi = list.length;
    while (lo < hi) { const m = lo + hi >> 1; if (list[m][key] < tick) lo = m + 1; else hi = m; }
    return lo;
  }

  between(list, key, from, to) {
    const out = [];
    for (let i = Scene.first(list, key, from); i < list.length && list[i][key] <= to; i++) out.push(list[i]);
    return out;
  }

  shotsAt(t) { return this.between(this.shots, 'from', t - this.longest - 1, t).filter(s => t < s.to + 1); }
  effectsAt(t) { return this.between(this.effects, 'tick', t - LONGEST_EFFECT, t); }
  trailsAt(t) { return this.between(this.trails, 'from', t - this.longest - TICKS - 1, t).filter(e => t < e.to + TICKS); }

  // Dust of players who turn around on the ground
  skidsAt(t, map, solid) {
    if (this.skidMap !== map) {
      this.skidMap = map;
      this.skids = [];
      const r = this.rows;
      for (const k of this.tracks) for (let tick = k.from, o = k.offset; tick <= k.to; tick++, o += this.fields) {
        const dir = (r[o + 4] & 3) - 1, vx = r[o + 2] / 256, vy = r[o + 3] / 256;
        if (dir * vx < 0 && Math.hypot(vx, vy) > 10 && solid(r[o], r[o + 1] + 16)) this.skids.push({ type: 'skid', tick, x: r[o], y: r[o + 1], dir, speed: Math.hypot(vx, vy), owner: k.cid });
      }
      this.skids.sort((a, b) => a.tick - b.tick);
    }
    return this.between(this.skids, 'tick', t - LONGEST_EFFECT, t);
  }
  emoticonOf(cid, t) { const e = this.between(this.emoticons, 'tick', t - 100, t).findLast(m => m.cid === cid); return e && t - e.tick < 100 ? { tick: e.tick, id: e.value } : null; }
}
