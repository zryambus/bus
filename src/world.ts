import * as THREE from 'three';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { Footprints } from './footprints'
import { FAR_LAMP_X, NEAR_LAMP_X, LAMP_SPACING, ONCOMING_CARS, ONCOMING_LANE_X, carNoseZ, lampZ, streetBrightness, receiveStreetLight } from './street-light'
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

const TYRE_RADIUS = 0.375
const FRONT_AXLE = -1.38, REAR_AXLE = 1.29

/** Two-door fastback, from the low nose (-Z) to the high rear edge (+Z). */
function carGeometry() {
  const paint: Part[] = [], trim: Part[] = [], glazing: Part[] = [], headlights: Part[] = []
  type Point = [number, number, number]
  const panel = (parts: Part[], corners: Point[], color = 0xffffff) => {
    const g = new THREE.BufferGeometry()
    const vertices = corners.slice(2).flatMap((point, i) => [...corners[0], ...corners[i + 1], ...point])
    g.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3))
    g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(vertices.length / 3 * 2), 2))
    g.computeVertexNormals()
    parts.push({ g, color })
  }

  // Follow the tyre clearance along each sill, narrowing the bonnet and boot at the ends.
  const clearance = TYRE_RADIUS + 0.014
  const stations = [-1.84, -0.91, -0.35, 0.29, 0.79, 1.79, 1.96, 2.08]
  for (const axle of [FRONT_AXLE, REAR_AXLE]) {
    // Sample by angle so even the near-vertical ends of the arches follow the tyre.
    stations.push(axle - clearance - 0.012, axle + clearance + 0.012)
    for (let i = 0; i <= 16; i++) stations.push(axle + clearance * Math.cos(i * Math.PI / 16))
  }
  stations.sort((a, b) => a - b)
  const beltHeight = (z: number) => 0.94 + 0.035 * THREE.MathUtils.smoothstep(z, -0.9, 0.85)
    - 0.32 * THREE.MathUtils.smoothstep(-z, 1.30, 2.02) - 0.065 * THREE.MathUtils.smoothstep(z, 1.25, 2.08)
  const rings = stations.map((z): Point[] => {
    const wheel = Math.min(Math.abs(z - FRONT_AXLE), Math.abs(z - REAR_AXLE))
    const sill = wheel <= clearance + 1e-6 ? TYRE_RADIUS + Math.sqrt(Math.max(0, clearance ** 2 - wheel ** 2)) : 0.18
    const taper = THREE.MathUtils.smoothstep(Math.abs(z), 1.65, 2.12)
    const w = 0.89 - 0.13 * taper
    const belt = beltHeight(z)
    const arch = THREE.MathUtils.smoothstep(sill, 0.18, TYRE_RADIUS)
    const lipInset = THREE.MathUtils.lerp(0.065, 0.026, arch)
    const flank: Point[] = [[w - lipInset, sill, z], [w - 0.025, Math.min(belt - 0.10, sill + 0.085), z],
      [w, belt - 0.095, z], [w - 0.025, belt - 0.035, z], [w - 0.085, belt, z],
      [w * 0.58, belt + 0.021, z], [0, belt + 0.028, z]]
    return [...flank.slice(0, -1).map(([x, y, depth]): Point => [-x, y, depth]), ...flank.reverse()]
  })
  const closeRear = (ring: Point[]) => {
    const upper = ring.slice(3, -3)
    const lower = upper.map(([x, , z]): Point => [x * 0.96, ring[0][1], z])
    for (let i = 1; i < upper.length; i++) {
      const strip = [lower[i - 1], upper[i - 1], upper[i], lower[i]]
      panel(paint, strip.reverse())
    }
    const left = [ring[0], ring[1], ring[2], upper[0], lower[0]]
    const right = [lower[lower.length - 1], upper[upper.length - 1], ...ring.slice(-3)]
    for (const corner of [left, right]) panel(paint, corner.reverse())
  }
  // Sweep the front wing section around the nose. Lamps and intake occupy
  // faces of this shell, so their edges meet the bumper at every angle.
  const shoulder = rings[0].slice(0, 7)
  const reach = [0.095, 0.14, 0.16, 0.155, 0.14, 0.085, 0]
  const drop = [0, 0.015, 0.09, 0.10, 0.10, 0.055, 0]
  const noseSubdivisions = 4
  const section = (angle: number): Point[] => {
    const points = shoulder.map(([x, y, z], j): Point => [
      -x * Math.sin(angle), y - drop[j] * Math.cos(angle), z - reach[j] * Math.cos(angle),
    ])
    const fascia = (t: number): Point => points[1].map((v, k) => THREE.MathUtils.lerp(v, points[2][k], t)) as Point
    const controls = [points[0], points[1], fascia(0.18), fascia(0.48), ...points.slice(2)]
    const curve = new THREE.CatmullRomCurve3(controls.map(p => new THREE.Vector3(...p)))
    const count = (controls.length - 1) * noseSubdivisions
    // At the wing seam the adjoining body panels are straight between controls.
    const blend = Math.cos(angle) ** 2
    return Array.from({ length: count + 1 }, (_, i) => {
      const band = Math.min(Math.floor(i / noseSubdivisions), controls.length - 2)
      const t = i / noseSubdivisions - band
      return new THREE.Vector3(...controls[band]).lerp(new THREE.Vector3(...controls[band + 1]), t)
        .lerp(curve.getPoint(i / count), blend).toArray() as Point
    })
  }
  const segments = 32
  let left = section(-Math.PI / 2)
  for (let i = 0; i < segments; i++) {
    const right = section(((i + 1) / segments - 0.5) * Math.PI)
    const angle = Math.abs(((i + 0.5) / segments - 0.5) * Math.PI)
    for (let j = 0; j < left.length - 1; j++) {
      const band = Math.floor(j / noseSubdivisions)
      const lamp = band === 4 && angle > 0.53 && angle < 1.36
      const intake = band === 2 && angle < 0.53
      const dark = band === 0 || intake
      const face = [left[j], left[j + 1], right[j]]
      if (j < left.length - 2) face.splice(2, 0, right[j + 1])
      panel(lamp ? headlights : dark ? trim : paint, face, lamp ? 0xe7f4ff : dark ? 0x303235 : 0xffffff)
    }
    panel(trim, [[0, left[0][1], shoulder[0][2]], left[0], right[0]], 0x303235)
    left = right
  }
  for (let i = 1; i < rings.length; i++) {
    const a = rings[i - 1], b = rings[i]
    for (let j = 0; j < a.length - 1; j++) {
      const k = j + 1
      const rocker = (j === 0 || j === a.length - 2) && a[0][1] === 0.18 && b[0][1] === 0.18
      panel(rocker ? trim : paint, [a[j], b[j], b[k], a[k]], rocker ? 0x303235 : 0xffffff)
    }
    // Return the arch lip behind the tyre, then close the well against the floor.
    // Follow the same sampled arch on both faces so there is no slit at its ends.
    const innerX = 0.68, floor = 0.18, liner = 0x252629
    for (const side of [-1, 1]) {
      const edge = side > 0 ? a.length - 1 : 0
      const lipA = a[edge], lipB = b[edge]
      const innerA: Point = [side * innerX, lipA[1], lipA[2]]
      const innerB: Point = [side * innerX, lipB[1], lipB[2]]
      const shelf = [lipA, lipB, innerB, innerA]
      panel(trim, side > 0 ? shelf : shelf.reverse(), liner)
      if (lipA[1] > floor || lipB[1] > floor) {
        const wall: Point[] = [innerA, innerB, [side * innerX, floor, lipB[2]], [side * innerX, floor, lipA[2]]]
        panel(trim, side > 0 ? wall : wall.reverse(), liner)
      }
    }
    panel(trim, [[innerX, floor, a[0][2]], [innerX, floor, b[0][2]],
      [-innerX, floor, b[0][2]], [-innerX, floor, a[0][2]]], liner)
  }
  closeRear(rings[rings.length - 1])

  // A continuous roof arch in profile, with a crown across its width.
  // Samples at the window boundaries keep the glass flush with the pillars.
  const profile = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.805, beltHeight(-1.04), -1.04), new THREE.Vector3(0.72, 1.19, -0.68),
    new THREE.Vector3(0.635, 1.365, -0.29), new THREE.Vector3(0.625, 1.405, 0.06),
    new THREE.Vector3(0.64, 1.38, 0.43), new THREE.Vector3(0.675, 1.275, 0.91),
    new THREE.Vector3(0.71, 1.10, 1.51), new THREE.Vector3(0.68, beltHeight(2.08) + 0.016, 2.08),
  ])
  const steps = 28
  const crown = (section: THREE.Vector3, x: number): Point => {
    const arch = (1 - x * x) * THREE.MathUtils.smoothstep(section.y, 0.95, 1.35)
    return [section.x * x, section.y + 0.045 * arch, section.z]
  }
  const spans = [-1, -0.92, -0.65, -0.33, 0, 0.33, 0.65, 0.92, 1]
  for (let i = 0; i < steps; i++) {
    const a = profile.getPoint(i / steps), b = profile.getPoint((i + 1) / steps)
    for (let j = 1; j < spans.length; j++) {
      const l = spans[j - 1], r = spans[j]
      const glass = l >= -0.92 && r <= 0.92 && ((i >= 1 && i < 8) || (i >= 18 && i < 25))
      const face = [crown(a, l), crown(b, l), crown(b, r), crown(a, r)]
      panel(glass ? glazing : paint, face, glass ? 0x435969 : 0xffffff)
    }
    for (const side of [-1, 1]) {
      const point = (s: THREE.Vector3, h: number): Point => [
        side * THREE.MathUtils.lerp(0.805 - 0.13 * THREE.MathUtils.smoothstep(s.z, 1.65, 2.08), s.x, h),
        THREE.MathUtils.lerp(beltHeight(s.z), s.y, h), s.z,
      ]
      const bands = [0, 0.07, 0.92, 1]
      for (let k = 1; k < bands.length; k++) {
        const lo = bands[k - 1], hi = bands[k]
        const pane = [point(a, lo), point(a, hi), point(b, hi), point(b, lo)]
        const glass = k === 2 && i >= 2 && i < 21 && i !== 15
        panel(glass ? glazing : paint, side > 0 ? pane : pane.reverse(), glass ? 0x435969 : 0xffffff)
      }
    }
  }
  for (const side of [-1, 1]) {
    paint.push({ g: new THREE.SphereGeometry(1, 8, 6).scale(0.12, 0.067, 0.095).translate(side * 0.89, 0.98, -0.66) })
    paint.push({ g: box(0.035, 0.03, 0.14, side * 0.886, 0.88, 0.38) })

    trim.push({ g: box(0.36, 0.09, 0.035, side * 0.55, 0.685, 2.08), color: 0xb73530 })
  }
  trim.push({ g: box(0.42, 0.092, 0.024, 0, 0.5, 2.091), color: 0xd3dadb })
  const curveRear = (parts: Part[]) => {
    const g = merge(parts)
    const positions = g.getAttribute('position')
    for (let i = 0; i < positions.count; i++) {
      const x = positions.getX(i), z = positions.getZ(i)
      const end = THREE.MathUtils.smoothstep(z, 1.69, 2.08)
      positions.setZ(i, z + end * (0.09 - 0.32 * x * x))
    }
    g.computeVertexNormals()
    return g
  }
  return { body: toCreasedNormals(curveRear(paint), Math.PI / 4), trim: curveRear(trim), glass: curveRear(glazing), headlights: merge(headlights) }
}

/** One wheel, with its alloy face pointing along +X. */
function carWheelGeometry() {
  const rim = (radius: number, depth: number, x: number) => new THREE.CylinderGeometry(radius, radius, depth, 24)
    .rotateZ(Math.PI / 2).translate(x, 0, 0)
  const parts: Part[] = [
    { g: new THREE.TorusGeometry(TYRE_RADIUS - 0.065, 0.065, 8, 24).rotateY(Math.PI / 2), color: 0x23252a },
    { g: rim(0.295, 0.11, 0.006), color: 0xa59575 },
    { g: new THREE.TorusGeometry(0.283, 0.017, 6, 24).rotateY(Math.PI / 2).translate(0.067, 0, 0), color: 0xa2abb1 },
    { g: rim(0.057, 0.026, 0.081), color: 0xaab4b9 },
  ]
  for (let i = 0; i < 5; i++) {
    parts.push({ g: box(0.021, 0.23, 0.055, 0.072, 0.164, 0).rotateX(i * Math.PI * 2 / 5), color: 0xbac2c7 })
  }
  return merge(parts)
}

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
const L_N = 9
const CAR_SPACING = 38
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
  private lampFaces: THREE.InstancedMesh
  private carHeadlights: THREE.InstancedMesh
  private lampMaterial = new THREE.MeshLambertMaterial({ color: 0xfff0cc, emissive: 0xffdda1, emissiveIntensity: 0 })
  private headlightMaterial = new THREE.MeshLambertMaterial({ color: 0xe7f4ff, emissive: 0xfff2d5, emissiveIntensity: 0 })
  private carBody: THREE.InstancedMesh;
  private carTrim: THREE.InstancedMesh;
  private carGlass: THREE.InstancedMesh
  private carWheels: THREE.InstancedMesh
  // Route distance decreases as oncoming cars drive towards the bus.
  private cars = Array.from({ length: ONCOMING_CARS }, (_, slot) => ({
    slot, distance: -RANGE + slot * CAR_SPACING, speed: CAR_SPEED, wheelAngle: 0,
  }))
  private dummy = new THREE.Object3D();
  private walkers = this.createWalkers()
  private sidewalkRoots = this.walkers.flatMap(w => w.members.map(m => m.character.root))
  private footprints = new Footprints()

  updateFootprints(travel: number, others: THREE.Object3D[]) {
    this.footprints.update([...this.sidewalkRoots, ...others], travel)
  }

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
    this.group.add(this.footprints)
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
    ]), solid, 2 * L_N);

    this.lampFaces = pool(box(0.52, 0.045, 0.26, 1.7, 6.8, 0), this.lampMaterial, 2 * L_N)
    const car = carGeometry()
    this.carHeadlights = pool(car.headlights, this.headlightMaterial, ONCOMING_CARS)
    this.carBody = pool(car.body, new THREE.MeshStandardMaterial({ metalness: 0.32, roughness: 0.28 }), ONCOMING_CARS)
    this.carGlass = pool(car.glass, new THREE.MeshStandardMaterial({
      vertexColors: true, metalness: 0.48, roughness: 0.12,
    }), ONCOMING_CARS)
    this.carWheels = pool(carWheelGeometry(), solid, ONCOMING_CARS * 4)
    this.carTrim = pool(car.trim, solid, ONCOMING_CARS)

    for (let i = 0; i < T_N; i++) this.crowns.setColorAt(i, LEAF_COLORS[0]);
    for (let i = 0; i < ONCOMING_CARS; i++) this.carBody.setColorAt(i, CAR_COLORS[i % CAR_COLORS.length])
    this.setTravel(0);
  }

  setNight(darkness: number) {
    streetBrightness.value = THREE.MathUtils.smoothstep(darkness, 0.15, 0.88)
    this.lampMaterial.emissiveIntensity = streetBrightness.value * 3
    this.headlightMaterial.emissiveIntensity = streetBrightness.value * 4
  }

  private buildGround() {
    const lambert = (params: THREE.MeshLambertMaterialParameters) => {
      const material = new THREE.MeshLambertMaterial(params)
      receiveStreetLight(material)
      return material
    }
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
    if (!enabled) this.footprints.reset()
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
      const advance = Math.min(room, car.speed * dt)
      car.distance -= advance
      car.wheelAngle = (car.wheelAngle + advance / TYRE_RADIUS) % (2 * Math.PI)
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
    lampZ.value = mod(d - 4, LAMP_SPACING)
    first = Math.floor((d - RANGE) / LAMP_SPACING);
    for (let k = 0; k < L_N; k++) {
      const i = first + mod(k - first, L_N);
      const z = d - i * LAMP_SPACING - 4
      o.rotation.y = 0
      o.position.set(FAR_LAMP_X - 1.7, 0.1, z)
      o.updateMatrix();
      this.lamps.setMatrixAt(k, o.matrix);
      this.lampFaces.setMatrixAt(k, o.matrix)
      o.rotation.y = Math.PI
      o.position.set(NEAR_LAMP_X + 1.7, 0.1, z + LAMP_SPACING / 2)
      o.updateMatrix()
      this.lamps.setMatrixAt(k + L_N, o.matrix)
      this.lampFaces.setMatrixAt(k + L_N, o.matrix)
    }

    for (const car of this.cars) {
      o.rotation.set(0, Math.PI, 0)
      o.position.set(ONCOMING_LANE_X, 0, d - car.distance)
      carNoseZ.value[car.slot] = o.position.z + 2.0
      o.updateMatrix()
      this.carBody.setMatrixAt(car.slot, o.matrix)
      this.carTrim.setMatrixAt(car.slot, o.matrix)
      this.carHeadlights.setMatrixAt(car.slot, o.matrix)
      this.carGlass.setMatrixAt(car.slot, o.matrix)
      let wheel = car.slot * 4
      for (const side of [-1, 1]) {
        o.rotation.set(car.wheelAngle, side > 0 ? 0 : Math.PI, 0)
        for (const axle of [FRONT_AXLE, REAR_AXLE]) {
          o.position.set(ONCOMING_LANE_X + side * 0.81, TYRE_RADIUS, d - car.distance - axle)
          o.updateMatrix()
          this.carWheels.setMatrixAt(wheel++, o.matrix)
        }
      }
    }

    this.trunks.instanceMatrix.needsUpdate = true;
    this.crowns.instanceMatrix.needsUpdate = true;
    this.lamps.instanceMatrix.needsUpdate = true;
    this.lampFaces.instanceMatrix.needsUpdate = true
    this.carHeadlights.instanceMatrix.needsUpdate = true
    this.carBody.instanceMatrix.needsUpdate = true;
    this.carTrim.instanceMatrix.needsUpdate = true;
    this.carWheels.instanceMatrix.needsUpdate = true
    this.carGlass.instanceMatrix.needsUpdate = true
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
