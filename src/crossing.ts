import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { receiveStreetLight } from './street-light'
import { Character, type Kind } from './characters'

export type CrossingKind = 'light' | 'zebra'
export type LightState = 'green' | 'yellow' | 'red' | 'redyellow'

// ---------- shared caches (never disposed) ----------
const cache = new Map<string, unknown>()
const once = <T>(key: string, make: () => T): T => {
  if (!cache.has(key)) cache.set(key, make())
  return cache.get(key) as T
}
const mat = (color: number, side: THREE.Side = THREE.FrontSide) =>
  once(`mat${color},${side}`, () => {
    const material = new THREE.MeshStandardMaterial({ color, roughness: 0.7, side })
    receiveStreetLight(material)
    return material
  })
const merge = (parts: THREE.BufferGeometry[]) => mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)))
const mesh = (parent: THREE.Object3D, g: THREE.BufferGeometry, m: THREE.Material, x = 0, y = 0, z = 0) => {
  const o = new THREE.Mesh(g, m)
  o.position.set(x, y, z)
  o.castShadow = true
  parent.add(o)
  return o
}
const canvasTex = (size: number, draw: (g: CanvasRenderingContext2D) => void) => {
  const c = document.createElement('canvas')
  c.width = c.height = size
  draw(c.getContext('2d')!)
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 8
  return t
}

// ---------- road marking ----------
function makeMarking(): THREE.Mesh {
  const g = once('marking', () => {
    const flat = (w: number, d: number, x: number, z: number) =>
      new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2).translate(x, 0.012, z)
    const parts = [flat(4, 0.3, -0.4, 2.9)] // stop line, near lane
    for (let i = 0; i < 11; i++) parts.push(flat(0.5, 4, -8.65 + i, 0))
    return merge(parts)
  })
  const m = new THREE.Mesh(g, mat(0xe9e7df))
  m.receiveShadow = true
  return m
}

// ---------- traffic light and road sign ----------
const POST_X = 2.4, POST_Z = 2.6
const FACING = THREE.MathUtils.degToRad(70) // local +Z -> world +X turned 20 degrees toward +Z
const LAMPS = [
  { color: 0xff2a1f, dark: 0x3d100e, y: 3.35 },
  { color: 0xffc400, dark: 0x3d3008, y: 2.85 },
  { color: 0x22ee66, dark: 0x0c3318, y: 2.35 },
]
const LIT: Record<LightState, boolean[]> = {
  red: [true, false, false],
  redyellow: [true, true, false],
  yellow: [false, true, false],
  green: [false, false, true],
}

const pole = (top: number) =>
  once(`pole${top}`, () => merge([
    new THREE.CylinderGeometry(0.065, 0.075, top - 0.15, 12).translate(0, (top + 0.15) / 2, 0),
    new THREE.CylinderGeometry(0.14, 0.17, 0.16, 12).translate(0, 0.23, 0),
  ]))

const housing = () =>
  once('housing', () => {
    const w = 0.5, h = 1.54, r = 0.14
    const s = new THREE.Shape()
    s.moveTo(-w / 2 + r, -h / 2)
    s.lineTo(w / 2 - r, -h / 2).quadraticCurveTo(w / 2, -h / 2, w / 2, -h / 2 + r)
    s.lineTo(w / 2, h / 2 - r).quadraticCurveTo(w / 2, h / 2, w / 2 - r, h / 2)
    s.lineTo(-w / 2 + r, h / 2).quadraticCurveTo(-w / 2, h / 2, -w / 2, h / 2 - r)
    s.lineTo(-w / 2, -h / 2 + r).quadraticCurveTo(-w / 2, -h / 2, -w / 2 + r, -h / 2)
    const body = new THREE.ExtrudeGeometry(s, { depth: 0.26, bevelThickness: 0.03, bevelSize: 0.03, bevelSegments: 3 })
      .translate(0, 2.85, -0.13)
    const visors = LAMPS.map((l) =>
      new THREE.CylinderGeometry(0.225, 0.225, 0.2, 20, 1, true, Math.PI / 2, Math.PI)
        .rotateX(Math.PI / 2).translate(0, l.y, 0.26))
    return merge([body, ...visors])
  })

const haloTex = () =>
  once('halo', () => canvasTex(128, (g) => {
    const gr = g.createRadialGradient(64, 64, 10, 64, 64, 64)
    gr.addColorStop(0, 'rgba(255,255,255,0.9)')
    gr.addColorStop(0.45, 'rgba(255,255,255,0.35)')
    gr.addColorStop(1, 'rgba(255,255,255,0)')
    g.fillStyle = gr
    g.fillRect(0, 0, 128, 128)
  }))

const signMat = () =>
  once('sign', () => {
    const map = canvasTex(512, (g) => {
      g.fillStyle = '#ccf20a' // fluorescent border
      g.fillRect(0, 0, 512, 512)
      g.fillStyle = '#fff'
      g.fillRect(28, 28, 456, 456)
      g.fillStyle = '#1259c3'
      g.fillRect(38, 38, 436, 436)
      g.lineJoin = g.lineCap = 'round'
      g.fillStyle = g.strokeStyle = '#fff'
      g.lineWidth = 16
      g.beginPath()
      g.moveTo(256, 68)
      g.lineTo(456, 440)
      g.lineTo(56, 440)
      g.closePath()
      g.fill()
      g.stroke()
      const line = (width: number, ...p: number[]) => {
        g.lineWidth = width
        g.beginPath()
        g.moveTo(p[0], p[1])
        for (let i = 2; i < p.length; i += 2) g.lineTo(p[i], p[i + 1])
        g.stroke()
      }
      g.fillStyle = g.strokeStyle = '#111'
      g.beginPath()
      g.arc(274, 188, 25, 0, Math.PI * 2)
      g.fill()
      line(42, 264, 235, 243, 305) // torso
      line(27, 243, 305, 291, 345, 303, 394) // front leg
      line(27, 243, 305, 222, 355, 184, 390) // back leg
      line(18, 260, 238, 222, 270, 210, 310) // arms
      line(18, 263, 240, 291, 281, 324, 292)
      g.lineCap = 'butt'
      for (let i = 0; i < 5; i++) line(17, 143 + i * 52, 432, 165 + i * 52, 405)
    })
    return new THREE.MeshStandardMaterial({ map, emissiveMap: map, emissive: 0xffffff, emissiveIntensity: 0.3, roughness: 0.6 })
  })

// ---------- walkers ----------
interface Member { kind: Kind; scale?: number; back: number; z: number; endZ: number; prop?: 'granny' | 'balloon' }
interface Cast { dir: -1 | 1; speed: number; members: Member[] } // dir -1: near side -> far side
const CASTS: Cast[] = [
  { dir: 1, speed: 1.6, members: [
    { kind: 'duck', back: 0, z: 0, endZ: 1.6 },
    { kind: 'duck', scale: 0.42, back: 0.7, z: 0, endZ: 0.95 },
    { kind: 'duck', scale: 0.42, back: 1.4, z: 0, endZ: 0.5 },
    { kind: 'duck', scale: 0.42, back: 2.1, z: 0, endZ: 0.05 },
  ] },
  { dir: 1, speed: 1.3, members: [{ kind: 'bunny', back: 0, z: 0, endZ: 1.1, prop: 'granny' }] },
  { dir: -1, speed: 1.6, members: [{ kind: 'cat', back: 0, z: 0, endZ: 0, prop: 'balloon' }] },
  { dir: 1, speed: 1.4, members: [
    { kind: 'bear', back: 0, z: 0.4, endZ: 1.5 },
    { kind: 'bear', scale: 0.6, back: 0.6, z: -0.5, endZ: 0.6 },
  ] },
  { dir: -1, speed: 1.35, members: [
    { kind: 'elephant', back: 0, z: -0.4, endZ: -0.7 },
    { kind: 'frog', scale: 0.85, back: 0.5, z: 0.5, endZ: 0.6 },
  ] },
]

/** Smaller companions keep their crossing formation when walking along the pavement. */
export function walkingCompanions(kind: Kind) {
  const cast = CASTS.find(({ members }) => members.length > 1 && members[0].kind === kind)
  if (!cast) return []
  return cast.members.slice(1).map(member => ({
    kind: member.kind, scale: member.scale ?? 1, back: member.back,
    side: Math.abs(member.z - cast.members[0].z),
  }))
}

/** Headscarf on the head, cane in the hand that does not wave. */
function dressGranny(c: Character) {
  const red = mat(0xc9405a, THREE.DoubleSide)
  const cap = mesh(c.head, once('scarf', () => new THREE.SphereGeometry(1, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.55)), red)
  cap.scale.set(0.268, 0.255, 0.242)
  cap.rotation.x = -0.6
  mesh(c.head, once('knot', () => merge([-1, 1].map((k) =>
    new THREE.ConeGeometry(0.04, 0.11, 8).rotateZ(-k * 1.1).translate(k * 0.045, -0.235, 0.13)))), red)
  mesh(c.root, once('cane', () => merge([
    new THREE.CylinderGeometry(0.022, 0.022, 0.43, 8).translate(0, 0.215, 0),
    new THREE.TorusGeometry(0.055, 0.022, 8, 12, Math.PI).rotateY(Math.PI / 2).translate(0, 0.43, -0.055),
  ])), mat(0x6b4226), -0.3, 0, 0.1)
}

function makeBalloon(c: Character): THREE.Group {
  const g = new THREE.Group()
  g.position.set(-0.26, 0.4, 0.02)
  c.root.add(g)
  mesh(g, once('string', () => new THREE.CylinderGeometry(0.006, 0.006, 1.2, 5).translate(0, 0.6, 0)), mat(0xf4f4f4))
  mesh(g, once('balloon', () => merge([
    new THREE.SphereGeometry(0.25, 20, 14).scale(1, 1.2, 1).translate(0, 1.5, 0),
    new THREE.ConeGeometry(0.05, 0.07, 10).translate(0, 1.19, 0),
  ])), mat(0xff3355))
  return g
}

interface Walker {
  c: Character
  x: number
  z: number
  endX: number
  endZ: number
  reach: number // half length along the walking direction
  balloon?: THREE.Group
  waved: boolean
}

const NEAR_KERB = 1.95, FAR_KERB = -9.2, KERB_W = 0.2, KERB_H = 0.15
const AT_CHILD = 0.9 // facing half the bus, half the camera
const heightAt = (x: number) =>
  KERB_H * Math.max(
    THREE.MathUtils.smoothstep(x, NEAR_KERB - KERB_W, NEAR_KERB),
    1 - THREE.MathUtils.smoothstep(x, FAR_KERB, FAR_KERB + KERB_W),
  )

export class CrossingView {
  readonly group = new THREE.Group() // origin = crosswalk centre line (z), road level; x is world x
  private walkers: Walker[] = []
  private cast = CASTS[0]
  private started = false
  private time = 0
  private lightPost = new THREE.Group()
  private signPost = new THREE.Group()
  private lamps: THREE.Mesh[] = []
  private halos: THREE.Sprite[] = []
  private state: LightState = 'green'

  constructor() {
    this.group.add(makeMarking())
    for (const post of [this.lightPost, this.signPost]) {
      post.position.set(POST_X, 0, POST_Z)
      post.rotation.y = FACING
      this.group.add(post)
    }

    mesh(this.lightPost, pole(2.05), mat(0x8d949c))
    mesh(this.lightPost, housing(), mat(0x17191c, THREE.DoubleSide))
    const disc = once('lamp', () => new THREE.CircleGeometry(0.2, 28))
    for (const l of LAMPS) {
      this.lamps.push(mesh(this.lightPost, disc, mat(l.dark), 0, l.y, 0.168))
      const halo = new THREE.Sprite(once(`halo${l.color}`, () => new THREE.SpriteMaterial({
        map: haloTex(), color: l.color, transparent: true, opacity: 0.7,
        blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
      })))
      halo.position.set(0, l.y, 0.3)
      halo.scale.setScalar(0.85)
      this.halos.push(halo)
      this.lightPost.add(halo)
    }

    mesh(this.signPost, pole(2.9), mat(0x8d949c))
    mesh(this.signPost, once('plateBack', () => new THREE.BoxGeometry(0.95, 0.95, 0.03)), mat(0x9aa0a6), 0, 2.9, 0.09)
    mesh(this.signPost, once('plate', () => new THREE.PlaneGeometry(0.95, 0.95)), signMat(), 0, 2.9, 0.107)

    this.setLight('green')
    this.signPost.visible = false
  }

  setup(kind: CrossingKind, n: number): void {
    for (const w of this.walkers) w.c.dispose()
    this.cast = CASTS[((n % CASTS.length) + CASTS.length) % CASTS.length]
    const { dir, members } = this.cast
    // dir -1: leader waits at x=2.9 and ends far away; dir 1: the mirror of that
    const startX = dir < 0 ? 2.9 : -9.9
    this.walkers = members.map((m, i) => {
      const c = new Character(m.kind)
      const scale = m.scale ?? 1
      c.root.scale.setScalar(scale)
      if (m.prop === 'granny') dressGranny(c)
      const w: Walker = {
        c,
        x: startX - dir * m.back,
        z: m.z,
        endX: dir < 0 ? -12 + i : 3.3, // on the near side stay clear of the screen buttons
        endZ: m.endZ,
        reach: 0.5 * scale,
        balloon: m.prop === 'balloon' ? makeBalloon(c) : undefined,
        waved: false,
      }
      c.root.position.set(w.x, heightAt(w.x), w.z)
      c.root.rotation.y = (dir * Math.PI) / 2
      this.group.add(c.root)
      return w
    })
    this.started = false
    this.lightPost.visible = kind === 'light'
    this.signPost.visible = kind === 'zebra'
    this.setLight('green')
  }

  setLight(s: LightState): void {
    this.state = s
    LAMPS.forEach((l, i) => {
      const on = LIT[this.state][i]
      this.lamps[i].material = on
        ? once(`lit${l.color}`, () => new THREE.MeshBasicMaterial({ color: l.color, toneMapped: false }))
        : mat(l.dark)
      this.halos[i].visible = on
    })
  }

  get stopsTraffic(): boolean {
    return this.state !== 'green'
  }

  start(): void {
    this.started = true
  }

  get clear(): boolean {
    const dir = this.cast.dir
    return this.started && this.walkers.every((w) =>
      dir < 0 ? w.x + w.reach <= FAR_KERB : w.x - w.reach >= NEAR_KERB)
  }

  get walking(): boolean {
    return this.started && !this.clear
  }

  update(dt: number, winter: boolean): void {
    this.time += dt
    const { dir, speed } = this.cast
    for (const w of this.walkers) {
      const root = w.c.root
      const moving = this.started && (w.endX - w.x) * dir > 0
      if (moving) {
        w.x += dir * Math.min(speed * dt, Math.abs(w.endX - w.x))
        // turn aside to the final spot, only once off the road
        const kerb = dir < 0 ? FAR_KERB : NEAR_KERB
        const aside = THREE.MathUtils.clamp((w.x - kerb) / (w.endX - kerb), 0, 1)
        root.position.set(w.x, heightAt(w.x), THREE.MathUtils.lerp(w.z, w.endZ, aside))
      } else if (this.started) {
        root.rotation.y = THREE.MathUtils.damp(root.rotation.y, AT_CHILD, 5, dt)
        if (!w.waved && Math.abs(root.rotation.y - AT_CHILD) < 0.15) {
          w.waved = true
          w.c.wave()
        }
      }
      w.c.update(dt, moving, winter)
      if (w.balloon) w.balloon.rotation.z = 0.12 + Math.sin(this.time * 1.7) * 0.07
    }
  }

  get roots(): THREE.Object3D[] {
    return this.walkers.map((w) => w.c.root)
  }

  greet(o: THREE.Object3D): boolean {
    for (let p: THREE.Object3D | null = o; p; p = p.parent) {
      const w = this.walkers.find((w) => w.c.root === p)
      if (w) {
        w.c.wave()
        return true
      }
    }
    return false
  }

  waveAll(): void {
    for (const w of this.walkers) w.c.wave()
  }
}
