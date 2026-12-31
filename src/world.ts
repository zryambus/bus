import * as THREE from 'three';
import { Snowfall } from './snowfall'
import { Character, KINDS, type Kind } from './characters'
import { walkingCompanions } from './crossing'

export const STOP_GAP = 75;
/** Metres from a stop to the crosswalk after it. */
export const CROSSWALK_AT = 45;
export interface StopTheme { name: string; emoji: string }
export const THEMES: StopTheme[] = [
  { name: 'Зоопарк', emoji: '🦁' },
  { name: 'Детский сад', emoji: '🧸' },
  { name: 'Парк', emoji: '🌳' },
  { name: 'Больница', emoji: '🏥' },
  { name: 'Пожарная часть', emoji: '🚒' },
  { name: 'Вокзал', emoji: '🚂' },
  { name: 'Цирк', emoji: '🎪' },
  { name: 'Магазин', emoji: '🛒' },
  { name: 'Пляж', emoji: '🏖️' },
  { name: 'Стадион', emoji: '⚽' },
];

/** Deterministic pseudo-random 0..1 for an (index, salt) pair. */
function hash(i: number, salt: number): number {
  let h = Math.imul(i | 0, 374761393) + Math.imul(salt | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
const mod = (a: number, n: number) => ((a % n) + n) % n;

type Draw = (g: CanvasRenderingContext2D, w: number, h: number) => void;
function canvasTexture(w: number, h: number, draw: Draw): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d')!, w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  return t;
}
function speckle(g: CanvasRenderingContext2D, w: number, h: number, n: number, colors: string[], size: number) {
  for (let i = 0; i < n; i++) {
    g.fillStyle = colors[i % colors.length];
    g.fillRect(hash(i, 1) * w, hash(i, 2) * h, size, size);
  }
}

interface Part { g: THREE.BufferGeometry; color?: number; uv?: [number, number, number, number] }
/** Merges parts into one geometry; `uv` is a canvas-space rectangle (fractions, top-left origin). */
function merge(parts: Part[]): THREE.BufferGeometry {
  const pos: number[] = [], nor: number[] = [], uvs: number[] = [], col: number[] = [];
  const c = new THREE.Color();
  for (const p of parts) {
    const g = p.g.index ? p.g.toNonIndexed() : p.g;
    const P = g.getAttribute('position'), N = g.getAttribute('normal'), U = g.getAttribute('uv');
    c.set(p.color ?? 0xffffff);
    for (let i = 0; i < P.count; i++) {
      pos.push(P.getX(i), P.getY(i), P.getZ(i));
      nor.push(N.getX(i), N.getY(i), N.getZ(i));
      if (p.uv) {
        const [x, y, w, h] = p.uv;
        uvs.push(x + U.getX(i) * w, 1 - y - h + U.getY(i) * h);
      } else uvs.push(U.getX(i), U.getY(i));
      col.push(c.r, c.g, c.b);
    }
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  out.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  out.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return out;
}
const box = (w: number, h: number, d: number, x: number, y: number, z: number) =>
  new THREE.BoxGeometry(w, h, d).translate(x, y, z);
const cyl = (r1: number, r2: number, h: number, x: number, y: number, z: number, seg = 8) =>
  new THREE.CylinderGeometry(r1, r2, h, seg).translate(x, y, z);

/** Flat strip covering x0..x1, z -90..90; texture tile is tileX by tileZ metres. */
function strip(x0: number, x1: number, y: number, mat: THREE.Material, tileX = 1, tileZ = 1): THREE.Mesh {
  const g = new THREE.PlaneGeometry(x1 - x0, 180);
  const uv = g.getAttribute('uv');
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * ((x1 - x0) / tileX), uv.getY(i) * (180 / tileZ));
  g.rotateX(-Math.PI / 2).translate((x0 + x1) / 2, y, 0);
  const m = new THREE.Mesh(g, mat);
  m.receiveShadow = true;
  return m;
}

/* ---------- buildings ---------- */

interface BuildingSpec { floors: number; width: number; brick: boolean; wall: string; trim: string; awning: string; signs: string[] }
const BUILDINGS: BuildingSpec[] = [
  { floors: 5, width: 22, brick: true, wall: '#a9624a', trim: '#e8dcc8', awning: '#2f6b4f', signs: ['ПРОДУКТЫ', 'АПТЕКА'] },
  { floors: 9, width: 19, brick: false, wall: '#c9c5ba', trim: '#8fa6b4', awning: '#9c3b36', signs: ['ПОЧТА', 'ЦВЕТЫ'] },
  { floors: 6, width: 23, brick: false, wall: '#d8c29a', trim: '#f2ead8', awning: '#345a86', signs: ['БУЛОЧНАЯ', 'КНИГИ'] },
  { floors: 7, width: 18, brick: true, wall: '#c59a6c', trim: '#f0e6d2', awning: '#7a3f5c', signs: ['КАФЕ', 'ОПТИКА'] },
  { floors: 5, width: 21, brick: false, wall: '#aebfae', trim: '#e9ece4', awning: '#b5762f', signs: ['ИГРУШКИ', 'ОБУВЬ'] },
  { floors: 8, width: 20, brick: false, wall: '#cfae9f', trim: '#efe3dc', awning: '#40606a', signs: ['МОЛОКО', 'ОВОЩИ'] },
];
const FLOOR = 3, GROUND = 3.6, DEPTH = 10;

/** One building = one draw call: facade, side wall, balconies, awnings share a canvas atlas. */
function makeBuilding(s: BuildingSpec, seed: number): THREE.Mesh {
  const H = GROUND + (s.floors - 1) * FLOOR + 0.6;
  const cols = Math.round(s.width / 2.8);
  const tex = canvasTexture(512, 768, (g) => {
    // atlas: facade 0..512 x 0..640; bottom band: wall, balcony, awning, roof swatches
    const wall = (x: number, y: number, w: number, h: number) => {
      g.fillStyle = s.wall;
      g.fillRect(x, y, w, h);
      if (s.brick) {
        g.fillStyle = 'rgba(255,240,220,0.18)';
        for (let yy = y; yy < y + h; yy += 5) g.fillRect(x, yy, w, 1);
      }
      for (let i = 0; i < (w * h) / 90; i++) {
        g.fillStyle = i & 1 ? 'rgba(0,0,0,0.07)' : 'rgba(255,255,255,0.07)';
        g.fillRect(x + hash(i, seed) * (w - 3), y + hash(i, seed + 1) * (h - 3), 3, 2);
      }
    };
    wall(0, 0, 512, 640);
    wall(0, 640, 128, 128);
    const ky = 640 / H, cw = 512 / cols;
    g.fillStyle = s.trim;
    g.fillRect(0, 0, 512, 0.45 * ky);
    for (let f = 1; f < s.floors; f++) {
      const top = 640 - (GROUND + f * FLOOR) * ky;
      if (!s.brick) {
        g.fillStyle = 'rgba(60,55,50,0.3)';
        g.fillRect(0, top + FLOOR * ky - 1, 512, 2);
      }
      for (let c = 0; c < cols; c++) {
        const x = c * cw + cw * 0.22, y = top + 0.6 * ky, w = cw * 0.56, h = 1.6 * ky, r = hash(f * 31 + c, seed + 2);
        g.fillStyle = s.trim;
        g.fillRect(x - 3, y - 3, w + 6, h + 6);
        const glass = g.createLinearGradient(x, y, x + w, y + h);
        glass.addColorStop(0, '#8fb0c8');
        glass.addColorStop(0.5, '#4a6276');
        glass.addColorStop(1, '#2c3a48');
        g.fillStyle = glass;
        g.fillRect(x, y, w, h);
        if (r < 0.35) {
          g.fillStyle = r < 0.15 ? 'rgba(235,225,200,0.8)' : 'rgba(190,110,90,0.6)';
          g.fillRect(x, y, w * 0.4, h);
        }
        g.fillStyle = '#e9e6de';
        g.fillRect(x + w / 2 - 1, y, 2, h);
        g.fillRect(x, y + h * 0.32, w, 2);
        if (!s.brick) {
          g.fillStyle = 'rgba(60,55,50,0.25)';
          g.fillRect(c * cw, top, 2, FLOOR * ky);
        }
      }
    }
    // ground floor shops
    const gy = 640 - GROUND * ky;
    g.fillStyle = '#6d6760';
    g.fillRect(0, gy, 512, GROUND * ky);
    s.signs.forEach((label, i) => {
      const x = i * 256 + 18;
      g.fillStyle = '#efe9dc';
      g.fillRect(x, gy + 3, 220, 0.75 * ky);
      g.fillStyle = s.awning;
      g.font = `bold ${Math.round(0.6 * ky)}px sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(label, x + 110, gy + 3 + 0.4 * ky, 210);
      g.fillStyle = '#35495a';
      g.fillRect(x, gy + 1.15 * ky, 220, 2.2 * ky);
      g.fillStyle = 'rgba(200,225,240,0.25)';
      g.fillRect(x + 20, gy + 1.15 * ky, 40, 2.2 * ky);
      g.fillStyle = '#d9d4c8';
      for (let k = 0; k <= 4; k++) g.fillRect(x + k * 54, gy + 1.15 * ky, 4, 2.2 * ky);
    });
    // balcony swatch
    g.fillStyle = s.trim;
    g.fillRect(128, 640, 128, 128);
    g.fillStyle = 'rgba(0,0,0,0.25)';
    for (let x = 132; x < 256; x += 12) g.fillRect(x, 658, 4, 100);
    // awning stripes
    for (let i = 0; i < 8; i++) {
      g.fillStyle = i & 1 ? '#ece6d8' : s.awning;
      g.fillRect(256 + i * 16, 640, 16, 128);
    }
    g.fillStyle = '#565350';
    g.fillRect(384, 640, 128, 128);
  });

  const u = (px: number, py: number, pw: number, ph: number): [number, number, number, number] =>
    [px / 512, py / 768, pw / 512, ph / 768];
  const W = s.width;
  const body = new THREE.BoxGeometry(DEPTH, H, W).translate(-DEPTH / 2, H / 2, 0);
  const uv = body.getAttribute('uv');
  // BoxGeometry face order: +x, -x, +y, -y, +z, -z (4 vertices each)
  for (let i = 0; i < uv.count; i++) {
    const face = Math.floor(i / 4);
    const [x, y, w, h] = face === 0 ? u(0, 0, 512, 640) : face === 2 ? u(400, 660, 90, 90) : u(4, 644, 120, 120);
    uv.setXY(i, x + uv.getX(i) * w, 1 - y - h + uv.getY(i) * h);
  }
  const parts: Part[] = [{ g: body, uv: [0, 0, 1, 1] }];
  parts.push({ g: box(1, 1.2, 3, -DEPTH / 2, H + 0.6, W * 0.2), uv: u(4, 644, 120, 120) });
  const step = W / cols;
  for (let c = 1; c < cols; c += 3) {
    for (let f = 1; f < s.floors; f++) {
      // +x face u runs from +z to -z
      const z = W / 2 - (c + 0.5) * step, y = GROUND + (f - 1) * FLOOR;
      parts.push({ g: box(0.8, 1.05, step * 0.85, 0.4, y + 0.55, z), uv: u(130, 642, 124, 124) });
    }
  }
  for (let i = 0; i < s.signs.length; i++) {
    const a = new THREE.BoxGeometry(1.3, 0.1, W * 0.36).rotateZ(-0.3).translate(0.6, 2.65, W / 4 - (i * W) / 2);
    parts.push({ g: a, uv: u(258, 642, 124, 124) });
  }
  const mesh = new THREE.Mesh(merge(parts), new THREE.MeshLambertMaterial({ map: tex }));
  return mesh;
}

/* ---------- world ---------- */

const RANGE = 96;
const SIDEWALK_KINDS: Kind[] = [...KINDS, 'squirrel', 'hedgehog']
const WALKING_SPEEDS = [0.85, 1.03, 1.15, 0.76]
const B_STEP = 24, B_N = 9;
const T_STEP = 8, T_N = 25;
const L_STEP = 24, L_N = 9;
const CAR_SPACING = 38, C_N = 7
const CAR_SPEED = 4, CAR_ACCEL = 2.5, CAR_BRAKE = 4
const QUEUE_SPACING = 6.5, CAR_STOP_OFFSET = 5
const CAR_COLORS = [0xda423a, 0x397cca, 0xf2bd43, 0x359a80, 0xf1ede4, 0x9156ad, 0xe78139].map((c) => new THREE.Color(c));
const LEAF_COLORS = [0xffffff, 0xd8ecc0, 0xc0d8b8, 0xf0e8b0].map((c) => new THREE.Color(c));

export class World {
  readonly group = new THREE.Group();
  private snow?: Snowfall
  private seasonal: { mesh: THREE.Mesh; summer: THREE.Material; winter: THREE.Material }[] = []
  private scroll: { t: THREE.Texture; tile: number }[] = [];
  private buildings: { root: THREE.Group; meshes: THREE.Mesh[]; index: number }[] = [];
  private trunks: THREE.InstancedMesh;
  private crowns: THREE.InstancedMesh;
  private lamps: THREE.InstancedMesh;
  private carBody: THREE.InstancedMesh;
  private carTrim: THREE.InstancedMesh;
  // Route distance decreases as oncoming cars drive towards the bus.
  private cars = Array.from({ length: C_N }, (_, slot) => ({
    slot, distance: -RANGE + slot * CAR_SPACING, speed: CAR_SPEED,
  }))
  private dummy = new THREE.Object3D();
  private walkers = this.createWalkers()

  private createWalkers() {
    const kinds = [...SIDEWALK_KINDS]
    return SIDEWALK_KINDS.map((_, i) => {
      const index = Math.floor(Math.random() * kinds.length)
      const character = new Character(kinds.splice(index, 1)[0])
      const size = 0.78 + Math.random() * 0.32
      const group = new THREE.Group()
      group.scale.setScalar(size)
      group.add(character.root)
      const members = [{ character, scale: 1 }]
      const near = i % 2 === 0
      const direction = i % 4 < 2 ? 1 : -1
      const x = near ? (direction > 0 ? 6.7 : 7.7) : (direction > 0 ? -10.2 : -11.4)
      for (const companion of walkingCompanions(character.kind)) {
        const child = new Character(companion.kind)
        child.root.scale.setScalar(companion.scale)
        child.root.position.set(companion.side * 0.6, 0, -companion.back)
        group.add(child.root)
        members.push({ character: child, scale: companion.scale })
      }
      group.position.set(x, 0.15, 0)
      group.rotation.y = direction > 0 ? Math.PI : 0
      this.group.add(group)
      const pace = WALKING_SPEEDS[i % WALKING_SPEEDS.length]
      return { group, members, distance: i * (2 * RANGE / SIDEWALK_KINDS.length) + 8, speed: direction * pace, strideRate: pace / size }
    })
  }

  constructor() {
    this.buildGround();

    const variants = BUILDINGS.map((s, i) => makeBuilding(s, 100 + i * 7));
    for (let k = 0; k < B_N; k++) {
      const root = new THREE.Group();
      const meshes = variants.map((v) => v.clone()); // shares geometry and material
      for (const m of meshes) { m.visible = false; root.add(m); }
      this.group.add(root);
      this.buildings.push({ root, meshes, index: NaN });
    }

    const solid = new THREE.MeshLambertMaterial({ vertexColors: true });
    const pool = (g: THREE.BufferGeometry, m: THREE.Material, n: number) => {
      const mesh = new THREE.InstancedMesh(g, m, n);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      this.group.add(mesh);
      return mesh;
    };

    this.trunks = pool(merge([{ g: cyl(0.12, 0.2, 3, 0, 1.5, 0, 6), color: 0x6b5140 }]), solid, T_N);
    const leaves = canvasTexture(128, 128, (g, w, h) => {
      g.fillStyle = '#5d8a3c';
      g.fillRect(0, 0, w, h);
      speckle(g, w, h, 900, ['#76a648', '#467230', '#8cb655', '#3d662c'], 5);
    });
    const blobs: [number, number, number, number][] = [[0, 4, 0, 1.6], [0.8, 3.5, 0.7, 1.1], [-0.6, 3.6, -0.9, 1.2], [0, 5.1, 0.2, 1.1]];
    const foliage = new THREE.MeshLambertMaterial({ map: leaves })
    this.crowns = pool(
      merge(blobs.map(([x, y, z, r]) => ({ g: new THREE.IcosahedronGeometry(r, 1).translate(x, y, z) }))),
      foliage, T_N)
    // Keep the undersides of the snowy crowns in cool shade.
    const { color, normal } = this.crowns.geometry.attributes
    const shade = new THREE.Color(0x93afce), white = new THREE.Color(0xffffff)
    const tint = new THREE.Color()
    for (let i = 0; i < color.count; i++) {
      tint.lerpColors(shade, white, THREE.MathUtils.smoothstep(normal.getY(i), -1, 0.4))
      color.setXYZ(i, tint.r, tint.g, tint.b)
    }
    this.seasonal.push({ mesh: this.crowns, summer: foliage,
      winter: new THREE.MeshLambertMaterial({ vertexColors: true }) })

    this.lamps = pool(merge([
      { g: cyl(0.08, 0.14, 7, 0, 3.5, 0), color: 0x5b6166 },
      { g: box(1.6, 0.1, 0.1, 0.8, 6.95, 0), color: 0x5b6166 },
      { g: box(0.6, 0.18, 0.3, 1.7, 6.9, 0), color: 0xd9dcd6 },
    ]), solid, L_N);

    this.carBody = pool(merge([
      { g: box(1.8, 0.6, 4.2, 0, 0.65, 0) },
      { g: box(1.66, 0.08, 1.9, 0, 1.55, 0.25) },
      { g: box(1.7, 0.6, 0.12, 0, 1.22, 0.25) },
    ]), new THREE.MeshLambertMaterial({ vertexColors: true }), C_N);
    const trim: Part[] = [{ g: box(1.62, 0.56, 2.1, 0, 1.23, 0.25), color: 0x31404c }];
    for (const x of [-0.82, 0.82]) for (const z of [-1.35, 1.35]) {
      trim.push({ g: new THREE.CylinderGeometry(0.34, 0.34, 0.24, 12).rotateZ(Math.PI / 2).translate(x, 0.34, z), color: 0x1c1c1e });
      trim.push({ g: box(0.02, 0.26, 0.26, x * 1.16, 0.34, z), color: 0xa9adb0 });
    }
    for (const x of [-0.6, 0.6]) {
      trim.push({ g: box(0.35, 0.14, 0.04, x, 0.75, -2.11), color: 0xf4f1dd });
      trim.push({ g: box(0.35, 0.14, 0.04, x, 0.75, 2.11), color: 0xa82a22 });
    }
    this.carTrim = pool(merge(trim), solid, C_N);

    for (let i = 0; i < T_N; i++) this.crowns.setColorAt(i, LEAF_COLORS[0]);
    for (let i = 0; i < C_N; i++) this.carBody.setColorAt(i, CAR_COLORS[i % CAR_COLORS.length])
    this.setTravel(0);
  }

  private buildGround() {
    const lambert = (p: THREE.MeshLambertMaterialParameters) => new THREE.MeshLambertMaterial(p);
    const tiled = (tile: number, draw: Draw, extra: THREE.MeshLambertMaterialParameters = {}) => {
      const t = canvasTexture(256, 256, draw);
      this.scroll.push({ t, tile });
      return lambert({ map: t, ...extra });
    };
    const asphalt = tiled(6, (g, w, h) => {
      g.fillStyle = '#55575a';
      g.fillRect(0, 0, w, h);
      speckle(g, w, h, 3500, ['#64666a', '#484a4d', '#5c5e60', '#707274'], 2);
    });
    const paving = tiled(2, (g, w, h) => {
      g.fillStyle = '#8d8981';
      g.fillRect(0, 0, w, h);
      for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
        g.fillStyle = ['#b7b2a8', '#aea99f', '#bcb6aa', '#a9a59d'][Math.floor(hash(x + y * 4, 9) * 4)];
        g.fillRect(x * 64 + 2, y * 64 + 2, 60, 60);
      }
      speckle(g, w, h, 900, ['#9b978f', '#c6c1b6'], 2);
    });
    const grass = tiled(5, (g, w, h) => {
      g.fillStyle = '#6f9345';
      g.fillRect(0, 0, w, h);
      speckle(g, w, h, 2800, ['#83a852', '#5c7f39', '#90ac5c', '#64883f'], 3);
    });
    const kerb = tiled(1, (g, w, h) => {
      g.fillStyle = '#cbc8c0';
      g.fillRect(0, 0, w, h);
      speckle(g, w, h, 600, ['#b9b6ae', '#dad7cf'], 3);
      g.fillStyle = '#77746e';
      g.fillRect(0, 0, w, 6);
    });
    const dash = tiled(6, (g, w, h) => {
      g.fillStyle = '#e4e2da';
      g.fillRect(0, 0, w, h / 2);
    }, { alphaTest: 0.5, transparent: false });
    const white = lambert({ color: 0xdedcd4 });
    const face = lambert({ color: 0x9a978f });
    const faceGeo = new THREE.PlaneGeometry(180, 0.16).rotateY(Math.PI / 2).translate(-9, 0.08, 0);

    const snow = (tile: number, base: string) => tiled(tile, (g, w, h) => {
      g.fillStyle = base
      g.fillRect(0, 0, w, h)
      speckle(g, w, h, 1200, ['#ffffff88', '#b1c9e333', '#c4daef55'], 3)
      speckle(g, w, h, 3200, ['#ffffff', '#b6d2e8'], 1)
    })
    const powder = snow(2, '#edf6ff'), banks = snow(5, '#d6e8fa'), edge = snow(1, '#ffffff')
    const covered = (x0: number, x1: number, y: number, summer: THREE.Material, winter: THREE.Material, tileX: number, tileZ: number) => {
      const mesh = strip(x0, x1, y, summer, tileX, tileZ)
      this.seasonal.push({ mesh, summer, winter })
      return mesh
    }
    this.group.add(
      strip(-9, 1.75, 0, asphalt, 6, 6),
      strip(-2.67, -2.53, 0.006, dash, 0.14, 6),
      strip(-5.66, -5.54, 0.006, white),
      strip(-5.36, -5.24, 0.006, white),
      covered(1.75, 1.95, 0.165, kerb, edge, 0.2, 1),
      covered(1.95, 9, 0.15, paving, powder, 2, 2),
      covered(8.7, 30, 0.12, grass, banks, 5, 5),
      covered(-9.2, -9, 0.165, kerb, edge, 0.2, 1),
      covered(-13, -9.2, 0.15, paving, powder, 2, 2),
      covered(-60, -13, 0.12, grass, banks, 5, 5),
      new THREE.Mesh(faceGeo, face),
    );
  }

  get winter() { return this.snow?.visible ?? false }

  setWinter(enabled: boolean) {
    if (enabled && !this.snow) {
      this.snow = new Snowfall()
      this.group.add(this.snow)
    }
    if (this.snow) this.snow.visible = enabled
    for (const { mesh, summer, winter } of this.seasonal) mesh.material = enabled ? winter : summer
  }

  update(dt: number, travel: number, camera: THREE.Vector3, blockedCrosswalk?: number) {
    this.moveCars(dt, travel, blockedCrosswalk)
    for (const walker of this.walkers) {
      walker.distance += walker.speed * dt
      for (const { character, scale } of walker.members) {
        character.update(dt, true, this.winter, walker.strideRate / Math.sqrt(scale))
      }
    }
    this.setTravel(travel)
    if (this.snow?.visible) this.snow.update(dt, travel, camera)
  }

  private moveCars(dt: number, travel: number, blockedCrosswalk?: number) {
    // Reuse cars beyond the rear horizon at the far end of the lane.
    while (this.cars[0].distance < travel - RANGE) {
      const car = this.cars.shift()!
      car.distance = Math.max(travel + RANGE, this.cars[this.cars.length - 1].distance + CAR_SPACING)
      car.speed = CAR_SPEED
      this.cars.push(car)
    }

    let limit = -Infinity
    for (const car of this.cars) {
      if (blockedCrosswalk !== undefined && car.distance >= blockedCrosswalk + CAR_STOP_OFFSET) {
        limit = Math.max(limit, blockedCrosswalk + CAR_STOP_OFFSET)
      }
      const room = Math.max(0, car.distance - limit)
      car.speed = Math.min(CAR_SPEED, car.speed + CAR_ACCEL * dt, Math.sqrt(2 * CAR_BRAKE * room))
      car.distance -= Math.min(room, car.speed * dt)
      limit = car.distance + QUEUE_SPACING
    }
  }

  setTravel(d: number): void {
    for (const { group, distance } of this.walkers) {
      group.position.z = mod(d - distance + RANGE, 2 * RANGE) - RANGE
    }
    for (const s of this.scroll) s.t.offset.y = mod(d / s.tile, 1);
    const o = this.dummy;

    let first = Math.floor((d - RANGE) / B_STEP);
    for (let k = 0; k < B_N; k++) {
      const i = first + mod(k - first, B_N), b = this.buildings[k];
      if (b.index !== i) {
        b.index = i;
        const v = mod(i * 2 + (hash(i, 3) > 0.5 ? 1 : 0), BUILDINGS.length);
        for (let j = 0; j < b.meshes.length; j++) b.meshes[j].visible = j === v;
        b.root.position.x = -18 - hash(i, 4) * 2.5;
      }
      b.root.position.z = d - i * B_STEP;
    }

    first = Math.floor((d - RANGE) / T_STEP);
    for (let k = 0; k < T_N; k++) {
      const i = first + mod(k - first, T_N);
      o.position.set(-14.6 - hash(i, 5) * 1.2, 0.1, d - i * T_STEP - hash(i, 6) * 2);
      o.rotation.set(0, hash(i, 7) * 6.28, 0);
      o.scale.setScalar(0.75 + hash(i, 8) * 0.4);
      o.updateMatrix();
      this.trunks.setMatrixAt(k, o.matrix);
      this.crowns.setMatrixAt(k, o.matrix);
      this.crowns.setColorAt(k, LEAF_COLORS[this.winter ? 0 : Math.floor(hash(i, 10) * LEAF_COLORS.length)])
    }

    o.rotation.set(0, 0, 0);
    o.scale.setScalar(1);
    first = Math.floor((d - RANGE) / L_STEP);
    for (let k = 0; k < L_N; k++) {
      const i = first + mod(k - first, L_N);
      o.position.set(-12.4, 0.1, d - i * L_STEP - 4);
      o.updateMatrix();
      this.lamps.setMatrixAt(k, o.matrix);
    }

    o.rotation.y = Math.PI
    for (const car of this.cars) {
      o.position.set(-7.3, 0, d - car.distance)
      o.updateMatrix()
      this.carBody.setMatrixAt(car.slot, o.matrix)
      this.carTrim.setMatrixAt(car.slot, o.matrix)
    }

    this.trunks.instanceMatrix.needsUpdate = true;
    this.crowns.instanceMatrix.needsUpdate = true;
    this.lamps.instanceMatrix.needsUpdate = true;
    this.carBody.instanceMatrix.needsUpdate = true;
    this.carTrim.instanceMatrix.needsUpdate = true;
    this.crowns.instanceColor!.needsUpdate = true;
  }
}

/* ---------- bus stop ---------- */

const SIGN_W = 1.1, SIGN_H = 1.45;

let stopShared: { furniture: THREE.BufferGeometry; solid: THREE.Material; sign: THREE.BufferGeometry; zig: THREE.BufferGeometry; paint: THREE.Material } | undefined;
function stopAssets() {
  if (stopShared) return stopShared;
  const metal = 0x565d63, wood = 0xa9743f, bin = 0x2f5d46;
  const parts: Part[] = [
    { g: cyl(0.05, 0.05, 2.4, 2.3, 1.35, -7.6), color: metal },
    { g: box(0.05, SIGN_H + 0.06, SIGN_W + 0.06, 2.3, 3, -7.6), color: 0x1d5fb4 },
    { g: cyl(0.25, 0.2, 0.75, 3, 0.53, 9.6, 12), color: bin },
    { g: cyl(0.27, 0.27, 0.07, 3, 0.93, 9.6, 12), color: metal },
  ];
  for (const x of [2.82, 3, 3.18]) parts.push({ g: box(0.15, 0.06, 1.8, x, 0.62, 8), color: wood });
  for (const y of [0.85, 1.05]) parts.push({ g: box(0.06, 0.15, 1.8, 3.32, y, 8), color: wood });
  for (const z of [7.25, 8.75]) {
    parts.push({ g: box(0.55, 0.08, 0.08, 3.03, 0.55, z), color: metal });
    parts.push({ g: box(0.08, 0.44, 0.08, 2.82, 0.37, z), color: metal });
    parts.push({ g: box(0.08, 1, 0.08, 3.27, 0.65, z), color: metal });
  }
  const pts: number[] = [];
  const W = 0.12; // line width along x
  for (let i = 0; i < 16; i++) {
    const z0 = -8 + i, z1 = z0 + 1;
    const x0 = i & 1 ? 1.55 : 1, x1 = i & 1 ? 1 : 1.55;
    pts.push(x0, 0, z0, x1, 0, z1, x1 + W, 0, z1, x0, 0, z0, x1 + W, 0, z1, x0 + W, 0, z0);
  }
  const zig = new THREE.BufferGeometry();
  zig.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  zig.computeVertexNormals();
  zig.translate(0, 0.01, 0);
  stopShared = {
    furniture: merge(parts),
    solid: new THREE.MeshLambertMaterial({ vertexColors: true }),
    sign: new THREE.PlaneGeometry(SIGN_W, SIGN_H).rotateY(Math.PI / 2).translate(2.44, 3, -7.6),
    zig,
    paint: new THREE.MeshLambertMaterial({ color: 0xf2c218, side: THREE.DoubleSide }),
  };
  return stopShared;
}

function signTexture(t: StopTheme): THREE.CanvasTexture {
  return canvasTexture(384, 506, (g, w, h) => {
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, w, h);
    g.strokeStyle = '#1d5fb4';
    g.lineWidth = 16;
    g.strokeRect(8, 8, w - 16, h - 16);
    g.fillStyle = '#1d5fb4';
    g.fillRect(16, 16, w - 32, 140);
    // bus pictogram (white on blue)
    g.fillStyle = '#ffffff';
    g.beginPath();
    g.roundRect(100, 34, 184, 92, 18);
    g.fill();
    g.fillStyle = '#1d5fb4';
    for (let i = 0; i < 3; i++) g.fillRect(114 + i * 54, 50, 44, 34);
    for (const x of [140, 244]) {
      g.beginPath();
      g.arc(x, 126, 21, 0, 7);
      g.fillStyle = '#ffffff';
      g.fill();
      g.beginPath();
      g.arc(x, 126, 9, 0, 7);
      g.fillStyle = '#1d5fb4';
      g.fill();
    }
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = '#000000';
    g.font = '230px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';
    g.fillText(t.emoji, w / 2, 305);
    g.fillStyle = '#163f75';
    g.font = 'bold 46px sans-serif';
    g.fillText(t.name, w / 2, 455, w - 50);
  });
}

export class StopView {
  readonly group = new THREE.Group();
  private face = new THREE.MeshLambertMaterial({ emissive: 0x333333 });

  constructor() {
    const a = stopAssets();
    const furniture = new THREE.Mesh(a.furniture, a.solid);
    furniture.castShadow = true;
    const sign = new THREE.Mesh(a.sign, this.face);
    sign.castShadow = true;
    const zig = new THREE.Mesh(a.zig, a.paint);
    zig.receiveShadow = true;
    this.group.add(furniture, sign, zig);
    this.setTheme(THEMES[0]);
  }

  setTheme(t: StopTheme): void {
    this.face.map?.dispose();
    const first = !this.face.map;
    this.face.map = signTexture(t);
    if (first) this.face.needsUpdate = true;
  }
}
