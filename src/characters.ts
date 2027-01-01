import * as THREE from 'three'
import { receiveStreetLight } from './street-light'
import { receiveCabinLight } from './cabin-light'

export type Kind = 'bear' | 'bunny' | 'cat' | 'fox' | 'elephant' | 'duck' | 'dog' | 'frog' | 'squirrel' | 'hedgehog'
export const KINDS: Kind[] = ['bear', 'bunny', 'cat', 'fox', 'elephant', 'duck', 'dog', 'frog']

type V3 = [number, number, number]

// ---------- shared caches (never disposed) ----------
const geos = new Map<string, THREE.BufferGeometry>()
const geo = (key: string, make: () => THREE.BufferGeometry) => {
  let g = geos.get(key)
  if (!g) geos.set(key, (g = make()))
  return g
}
const mats = new Map<number, THREE.MeshStandardMaterial>()
const mat = (color: number) => {
  let m = mats.get(color)
  if (!m) {
    m = new THREE.MeshStandardMaterial({ color, roughness: 0.85 })
    receiveCabinLight(m)
    receiveStreetLight(m, true)
    mats.set(color, m)
  }
  return m
}

const ball = () => geo('ball', () => new THREE.SphereGeometry(1, 16, 12))
const capsule = (r: number, len: number) => geo(`cap${r},${len}`, () => new THREE.CapsuleGeometry(r, len, 4, 12))
const cone = () => geo('cone', () => new THREE.ConeGeometry(1, 1, 12))
const cyl = (top: number, bot: number) => geo(`cyl${top},${bot}`, () => new THREE.CylinderGeometry(top, bot, 1, 14))

// Radius and height along the seams and padded bands of the jacket.
const quilted = (key: string, profile: [number, number][]) =>
  geo(key, () => new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), 16))
const jacket = () => quilted('jacket', [
  [0, 0.3], [0.2, 0.3], [0.23, 0.32], [0.24, 0.36], [0.22, 0.4],
  [0.235, 0.44], [0.23, 0.48], [0.205, 0.5], [0.222, 0.54], [0.21, 0.58],
  [0.19, 0.6], [0.2, 0.63], [0.16, 0.67], [0, 0.67],
])
const sleeve = () => quilted('sleeve', [
  [0, -0.12], [0.059, -0.12], [0.06, -0.09], [0.078, -0.08], [0.079, -0.04],
  [0.067, -0.02], [0.085, 0.01], [0.085, 0.04], [0.07, 0.06], [0.085, 0.09],
  [0.08, 0.125], [0.055, 0.155], [0, 0.17],
])

/** Several transformed copies of a geometry merged into one, so that pairs (eyes, cheeks) cost one mesh. */
const merged = (key: string, src: () => THREE.BufferGeometry, parts: { p: V3; s: V3; r?: V3 }[]) =>
  geo(key, () => {
    const pos: number[] = [], nor: number[] = []
    const o = new THREE.Object3D()
    for (const part of parts) {
      o.position.set(...part.p)
      o.scale.set(...part.s)
      o.rotation.set(...(part.r ?? [0, 0, 0]))
      o.updateMatrix()
      const g = src().clone().toNonIndexed().applyMatrix4(o.matrix)
      pos.push(...g.attributes.position.array)
      nor.push(...g.attributes.normal.array)
      g.dispose()
    }
    const out = new THREE.BufferGeometry()
    out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3))
    return out
  })
const pair = (x: number, y: number, z: number, s: V3, r: V3 = [0, 0, 0]) =>
  [-1, 1].map((k) => ({ p: [k * x, y, z] as V3, s, r: [r[0], k * r[1], k * r[2]] as V3 }))

interface Spec { fur: number; light: number; height: number; muzzle?: number }
// height: total standing height including ears (metres)
const SPECS: Record<Kind, Spec> = {
  bear: { fur: 0xa8704a, light: 0xe6c29a, height: 1.65 },
  bunny: { fur: 0xd9d4d6, light: 0xffffff, height: 1.55 },
  cat: { fur: 0x8f95a3, light: 0xf1efea, height: 1.3 },
  fox: { fur: 0xe8742c, light: 0xfff3e4, height: 1.4 },
  elephant: { fur: 0x9fb2c8, light: 0xf0b6bd, height: 1.65 },
  duck: { fur: 0xffd93d, light: 0xf5901e, height: 1.15 },
  dog: { fur: 0xd9a55c, light: 0xf7e6c6, height: 1.35 },
  frog: { fur: 0x72c14b, light: 0xd6ec9c, height: 1.15 },
  squirrel: { fur: 0xc36a31, light: 0xffdbac, height: 1.3 },
  hedgehog: { fur: 0xc69b78, light: 0xf1d1ac, height: 1.18 },
}
const SHIRTS = [0xe4483f, 0x3f7fd6, 0x37a86b, 0xf2a93b, 0x9a62c4, 0xef7fa6, 0x2bb3b8]
const PANTS = [0x3d4a6b, 0x6b4f3a, 0x4a4f57, 0x2f6f8f]
const DARK = 0x231a18, WHITE = 0xffffff, PINK = 0xf29aa6
const pick = <T>(a: T[]) => a[Math.floor(Math.random() * a.length)]

// Model units: hips at 0.34, head centre at 0.90, head radius ~0.24.
export class Character {
  readonly kind: Kind
  readonly root = new THREE.Group()
  private body = new THREE.Group()   // bob, waddle, hop, height scale
  private upper = new THREE.Group()  // torso + head, breathing
  readonly head = new THREE.Group()
  private legs: THREE.Group[] = []
  private arms: THREE.Group[] = []
  private sleeves: THREE.Mesh[] = []
  private readonly shirt: number
  private coat?: THREE.Group
  private eyes = new THREE.Group()
  private tail?: THREE.Group
  private scale = 1
  private phase = Math.random() * 6
  private time = Math.random() * 6
  private walk = 0
  private blink = 1 + Math.random() * 4
  private waveT = -1

  constructor(kind: Kind, role?: 'conductor') {
    this.kind = kind
    const { fur, light, height } = SPECS[kind]
    this.shirt = role === 'conductor' ? 0x2266bb : pick(SHIRTS)
    const shirt = this.shirt, pants = role === 'conductor' ? 0x142a50 : pick(PANTS)
    const bird = kind === 'duck'
    this.root.add(this.body)
    this.body.add(this.upper)

    for (const k of [-1, 1]) {
      const leg = this.group(this.body, k * 0.1, 0.34, 0)
      this.mesh(leg, capsule(0.065, 0.14), bird ? light : pants, [0, -0.13, 0])
      this.mesh(leg, ball(), bird || kind === 'frog' ? (bird ? light : fur) : DARK, [0, -0.285, 0.045], [0.09, 0.055, bird ? 0.14 : 0.125])
      this.legs.push(leg)
      const arm = this.group(this.upper, k * 0.185, 0.61, 0)
      arm.rotation.z = k * 0.22
      this.sleeves.push(this.mesh(arm, capsule(0.052, 0.16), shirt, [0, -0.1, 0]))
      this.mesh(arm, ball(), fur, [0, -0.245, 0], [0.058, 0.065, 0.058])
      this.arms.push(arm)
    }
    this.mesh(this.upper, cyl(0.16, 0.21), shirt, [0, 0.49, 0], [1, 0.3, 0.85]).castShadow = true
    this.mesh(this.upper, ball(), shirt, [0, 0.63, 0], [0.165, 0.09, 0.14])
    this.mesh(this.upper, ball(), pants, [0, 0.35, 0], [0.205, 0.09, 0.172])

    const h = this.head
    h.position.set(0, 0.9, 0)
    this.upper.add(h)
    const wide = kind === 'frog' ? 1.12 : 1
    this.mesh(h, ball(), fur, [0, 0, 0], [0.25 * wide, kind === 'frog' ? 0.2 : 0.235, 0.22]).castShadow = true

    // eyes: whites + pupils + glints, squashed together for blinking
    const frog = kind === 'frog'
    const ex = frog ? 0.135 : 0.09, ey = frog ? 0.215 : 0.045, ez = frog ? 0.13 : 0.198
    if (frog) this.mesh(h, merged('frogBumps', ball, pair(ex, 0.19, 0.06, [0.095, 0.095, 0.095])), fur, [0, 0, 0])
    this.eyes.position.set(0, ey, ez)
    h.add(this.eyes)
    this.mesh(this.eyes, merged(`white${kind}`, ball, pair(ex, 0, 0, [0.058, 0.066, 0.03])), WHITE, [0, 0, 0])
    this.mesh(this.eyes, merged(`pupil${kind}`, ball, pair(ex - 0.006, -0.004, 0.026, [0.034, 0.042, 0.015])), DARK, [0, 0, 0])
    this.mesh(this.eyes, merged(`glint${kind}`, ball, pair(ex + 0.006, 0.014, 0.041, [0.011, 0.011, 0.005])), WHITE, [0, 0, 0])
    if (kind !== 'elephant' && !bird)
      this.mesh(h, merged(`cheek${kind}`, ball, pair(frog ? 0.17 : 0.15, -0.055, frog ? 0.165 : 0.168, [0.038, 0.025, 0.015], [0, 0.7, 0])), PINK, [0, 0, 0])

    const muzzle = (w: number, ht: number, d: number, nose: number) => {
      this.mesh(h, ball(), light, [0, -0.075, 0.18], [w, ht, d])
      this.mesh(h, ball(), nose, [0, -0.045, 0.18 + d], [0.035, 0.026, 0.022])
    }
    const roundEars = (x: number, y: number, r: number) => {
      this.mesh(h, merged(`ear${kind}`, ball, pair(x, y, 0, [r, r, r * 0.55])), fur, [0, 0, 0])
      this.mesh(h, merged(`earIn${kind}`, ball, pair(x, y, r * 0.42, [r * 0.6, r * 0.6, r * 0.25])), light, [0, 0, 0])
    }
    const pointEars = (x: number, y: number, r: number, len: number, inner: number) => {
      this.mesh(h, merged(`ear${kind}`, cone, pair(x, y, 0, [r, len, r * 0.6], [0, 0, -0.35])), fur, [0, 0, 0])
      this.mesh(h, merged(`earIn${kind}`, cone, pair(x, y - 0.01, r * 0.35, [r * 0.55, len * 0.7, r * 0.35], [0, 0, -0.35])), inner, [0, 0, 0])
    }
    const tail = () => (this.tail = this.group(this.upper, 0, 0.37, -0.15))
    const mouth = () => this.mesh(h, ball(), DARK, [0, -0.125, 0.232], [0.035, 0.012, 0.012])

    switch (kind) {
      case 'squirrel': {
        pointEars(0.135, 0.255, 0.065, 0.22, light)
        this.mesh(h, merged('squirrelTufts', cone, pair(0.16, 0.36, -0.015, [0.035, 0.13, 0.035], [-0.2, 0, -0.25])), 0x814326, [0, 0, 0])
        muzzle(0.09, 0.065, 0.06, DARK)
        const t = tail()
        this.mesh(t, ball(), fur, [0, 0.22, -0.23], [0.17, 0.34, 0.17], [-0.45, 0, 0])
        this.mesh(t, ball(), 0xdf8848, [0, 0.48, -0.29], [0.14, 0.18, 0.16], [0.5, 0, 0])
        break
      }
      case 'hedgehog': {
        const quills = 0x664334
        this.mesh(h, ball(), quills, [0, 0.025, -0.085], [0.27, 0.25, 0.22])
        const spikes = [0.45, 0.95, 1.45, 1.95].flatMap((angle, row) =>
          Array.from({ length: 9 }, (_, i) => {
            const azimuth = (i - 4 + row % 2 * 0.25) * 0.42
            const x = Math.sin(angle) * Math.sin(azimuth)
            const y = Math.cos(angle)
            const z = -Math.sin(angle) * Math.cos(azimuth)
            return { p: [0.27 * x, 0.025 + 0.25 * y, -0.085 + 0.22 * z] as V3,
              s: [0.054, 0.135, 0.054] as V3, r: [Math.atan2(z, y), 0, -Math.asin(x)] as V3 }
          }))
        this.mesh(h, merged('hedgehogQuills', cone, spikes), 0x875b43, [0, 0, 0])
        this.mesh(h, cone(), light, [0, -0.07, 0.245], [0.105, 0.19, 0.09], [Math.PI / 2, 0, 0])
        this.mesh(h, ball(), DARK, [0, -0.07, 0.338], [0.032, 0.028, 0.03])
        break
      }
      case 'bear':
        roundEars(0.18, 0.19, 0.092)
        muzzle(0.11, 0.08, 0.07, DARK)
        mouth()
        this.mesh(tail(), ball(), fur, [0, 0, -0.03], [0.07, 0.07, 0.07])
        break
      case 'bunny':
        this.mesh(h, merged('bunEar', ball, pair(0.1, 0.38, -0.02, [0.065, 0.22, 0.04], [0, 0, -0.16])), fur, [0, 0, 0])
        this.mesh(h, merged('bunEarIn', ball, pair(0.1, 0.38, 0.012, [0.035, 0.17, 0.018], [0, 0, -0.16])), PINK, [0, 0, 0])
        muzzle(0.09, 0.06, 0.045, PINK)
        this.mesh(h, ball(), WHITE, [0, -0.13, 0.218], [0.03, 0.035, 0.012]) // teeth
        this.mesh(tail(), ball(), light, [0, 0, -0.05], [0.09, 0.09, 0.09])
        break
      case 'cat':
        pointEars(0.15, 0.23, 0.095, 0.17, PINK)
        muzzle(0.085, 0.055, 0.045, PINK)
        this.mesh(h, merged('whiskers', ball, [0.02, -0.025].flatMap((dy) => pair(0.17, -0.07 + dy, 0.18, [0.08, 0.005, 0.005], [0, 0.5, dy * 6]))), DARK, [0, 0, 0])
        this.mesh(tail(), capsule(0.038, 0.34), fur, [0, 0.14, -0.11], [1, 1, 1], [-0.65, 0, 0])
        break
      case 'fox': {
        pointEars(0.15, 0.27, 0.105, 0.26, DARK)
        this.mesh(h, merged('foxCheek', ball, pair(0.09, -0.08, 0.13, [0.12, 0.085, 0.09])), light, [0, 0, 0])
        this.mesh(h, cone(), light, [0, -0.07, 0.25], [0.08, 0.15, 0.065], [Math.PI / 2, 0, 0])
        this.mesh(h, ball(), DARK, [0, -0.065, 0.325], [0.033, 0.03, 0.028])
        const t = tail()
        this.mesh(t, ball(), fur, [0, 0.05, -0.17], [0.11, 0.12, 0.22], [0.5, 0, 0])
        this.mesh(t, cone(), light, [0, 0.19, -0.39], [0.085, 0.19, 0.085], [-1.07, 0, 0])
        break
      }
      case 'elephant': {
        this.mesh(h, merged('eleEar', ball, pair(0.215, 0.02, -0.06, [0.095, 0.21, 0.035], [0, -0.25, 0])), fur, [0, 0, 0])
        this.mesh(h, merged('eleEarIn', ball, pair(0.225, 0.015, -0.03, [0.06, 0.16, 0.015], [0, -0.25, 0])), light, [0, 0, 0])
        const curve = () => new THREE.CatmullRomCurve3([[0, -0.03, 0.19], [0, -0.14, 0.29], [0, -0.27, 0.3], [0, -0.31, 0.37]].map((p) => new THREE.Vector3(...p)))
        this.mesh(h, geo('trunk', () => new THREE.TubeGeometry(curve(), 12, 0.052, 12)), fur, [0, 0, 0])
        this.mesh(h, ball(), fur, [0, -0.31, 0.37], [0.055, 0.055, 0.055])
        this.mesh(h, merged('tusk', cone, pair(0.085, -0.13, 0.2, [0.025, 0.1, 0.025], [2.4, 0, 0])), WHITE, [0, 0, 0])
        break
      }
      case 'duck':
        this.mesh(h, ball(), light, [0, -0.055, 0.235], [0.12, 0.035, 0.11])
        this.mesh(h, ball(), 0xd9731a, [0, -0.09, 0.215], [0.095, 0.028, 0.085])
        this.mesh(h, cone(), fur, [0, 0.27, 0], [0.045, 0.13, 0.045], [-0.35, 0, 0])
        this.mesh(tail(), cone(), fur, [0, 0.04, -0.07], [0.09, 0.19, 0.06], [-1.1, 0, 0])
        break
      case 'dog':
        this.mesh(h, merged('dogEar', ball, pair(0.245, -0.01, 0, [0.07, 0.17, 0.085], [0, 0, 0.28])), 0x8a5a32, [0, 0, 0])
        muzzle(0.12, 0.085, 0.085, DARK)
        this.mesh(h, ball(), PINK, [0, -0.155, 0.225], [0.035, 0.045, 0.014]) // tongue
        this.mesh(tail(), capsule(0.035, 0.16), fur, [0, 0.08, -0.08], [1, 1, 1], [-0.8, 0, 0])
        break
      case 'frog':
        this.mesh(h, geo('smile', () => new THREE.TorusGeometry(0.13, 0.012, 6, 16, Math.PI * 0.7).rotateZ(Math.PI * 1.15)), DARK, [0, 0.03, 0.214])
        this.mesh(this.upper, ball(), light, [0, 0.7, 0.085], [0.12, 0.045, 0.08]) // pale chin
        break
    }

    // fit the standing height exactly to the spec
    const top = new THREE.Box3().setFromObject(this.body).max.y
    this.scale = height / top
    this.body.scale.setScalar(this.scale)
    // keep the widest characters within the bus door (0.62 m, arms included)
    const size = new THREE.Box3().setFromObject(this.body).getSize(new THREE.Vector3())
    if (size.x > 0.61) this.body.scale.x *= 0.61 / size.x
    if (role === 'conductor') this.uniform()
  }

  private uniform() {
    const navy = 0x142a50, gold = 0xffc634
    this.mesh(this.head, ball(), this.shirt, [0, 0.24, 0], [0.163, 0.089, 0.169])
    this.mesh(this.head, ball(), navy, [0, 0.181, 0.121], [0.174, 0.022, 0.143])
    this.mesh(this.head, ball(), gold, [0, 0.246, 0.167], [0.038, 0.038, 0.011])

    // Keep the strap and ticket pouch outside the padded winter coat.
    const leather = 0x753a22
    this.mesh(this.upper, capsule(0.018, 0.36), leather, [0, 0.52, 0.19], [1, 1, 1.6], [-0.13, 0, 0.75])
    const bag = this.group(this.upper, 0.09, 0.392, 0.201)
    const box = geo('box', () => new THREE.BoxGeometry())
    this.mesh(bag, box, leather, [0, 0, 0], [0.218, 0.166, 0.086])
    this.mesh(bag, box, 0xbb6132, [0, 0.04, 0.048], [0.222, 0.087, 0.018])
    this.mesh(bag, ball(), gold, [0, 0, 0.059], [0.024, 0.024, 0.009])
    this.mesh(bag, box, 0xffecad, [0.04, 0.106, 0.02], [0.09, 0.075, 0.012], [0, 0, -0.18])
  }

  private group(parent: THREE.Object3D, x: number, y: number, z: number) {
    const g = new THREE.Group()
    g.position.set(x, y, z)
    parent.add(g)
    return g
  }

  private mesh(parent: THREE.Object3D, g: THREE.BufferGeometry, color: number, p: V3, s: V3 = [1, 1, 1], r: V3 = [0, 0, 0]) {
    const m = new THREE.Mesh(g, mat(color))
    m.position.set(...p)
    m.scale.set(...s)
    m.rotation.set(...r)
    parent.add(m)
    return m
  }

  private dress(winter: boolean) {
    for (const arm of this.sleeves) arm.geometry = winter ? sleeve() : capsule(0.052, 0.16)
    if (!winter) {
      this.coat?.removeFromParent()
      return
    }
    if (!this.coat) {
      const coat = this.coat = new THREE.Group()
      this.mesh(coat, jacket(), this.shirt, [0, 0, 0], [1, 1, 0.85]).castShadow = true
      const fleece = 0xfff0cc
      this.mesh(coat, geo('collar', () => new THREE.TorusGeometry(0.168, 0.052, 8, 24)),
        fleece, [0, 0.662, 0], [1, 0.92, 1], [Math.PI / 2, 0, 0])
      this.mesh(coat, capsule(0.013, 0.29), fleece, [0, 0.47, 0.19], [1, 1, 1.6], [-0.12, 0, 0])
      this.mesh(coat, ball(), 0x253751, [0, 0.56, 0.205], [0.025, 0.036, 0.015])
    }
    this.upper.add(this.coat)
  }

  update(dt: number, moving: boolean, winter: boolean, strideRate = 1): void {
    if (winter !== !!this.coat?.parent) this.dress(winter)
    this.time += dt
    this.walk += ((moving ? 1 : 0) - this.walk) * Math.min(1, dt * 8)
    const w = this.walk
    if (w > 0.001) this.phase += dt * 8.5 * strideRate
    const s = Math.sin(this.phase)

    this.legs.forEach((leg, i) => {
      const side = i ? 1 : -1
      leg.rotation.x = s * side * 0.55 * w
      leg.position.y = 0.34 + Math.max(0, -Math.cos(this.phase) * side) * 0.035 * w
    })
    let hop = 0, raise = 0
    if (this.waveT >= 0) {
      this.waveT += dt
      const t = this.waveT / 1.2
      if (t >= 1) this.waveT = -1
      else {
        raise = THREE.MathUtils.smoothstep(Math.min(t, 1 - t), 0, 0.2)
        hop = t < 0.35 ? Math.sin((t / 0.35) * Math.PI) * 0.08 : 0
      }
    }
    this.arms.forEach((arm, i) => {
      const side = i ? 1 : -1
      arm.rotation.x = -s * side * 0.5 * w
      arm.rotation.z = side * 0.22
      if (i === 1) {
        arm.rotation.x *= 1 - raise
        arm.rotation.z = THREE.MathUtils.lerp(arm.rotation.z, 2.45 + Math.sin(this.time * 14) * 0.35, raise)
      }
    })

    this.body.position.y = Math.abs(Math.cos(this.phase)) * 0.035 * w + hop
    this.body.rotation.z = s * 0.06 * w
    const breath = Math.sin(this.time * 2.2) * (1 - w)
    this.upper.position.y = breath * 0.006
    this.upper.scale.set(1 + breath * 0.008, 1 + breath * 0.006, 1 + breath * 0.012)
    this.head.rotation.z = -s * 0.035 * w + Math.sin(this.time * 0.9) * 0.025 * (1 - w) + raise * 0.1
    if (this.tail) this.tail.rotation.y = Math.sin(this.time * 3) * 0.2 + s * 0.3 * w

    this.blink -= dt
    if (this.blink < -0.14) this.blink = 2 + Math.random() * 3.5
    this.eyes.scale.y = this.blink < 0 ? 0.12 : 1
  }

  wave(): void {
    if (this.waveT < 0) this.waveT = 0
  }

  dispose(): void {
    // geometries and materials are shared module caches, so only detach
    this.root.removeFromParent()
    this.root.clear()
  }
}
