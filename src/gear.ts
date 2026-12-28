import * as THREE from 'three'
import { Pivot } from './pivot'

type V3 = [x: number, y: number, z: number]

export interface Wiper {
  /** Node of the model; without it a wiper is built from scratch. */
  node?: string
  /** The hub, and the far end of the blade at rest. */
  at: V3
  tip: V3
  /** Angle of the whole stroke, counter-clockwise for somebody standing before the bus. */
  sweep: number
  /** How far the windscreen leans back. */
  lean: number
}
export interface GearSpec {
  wipers: Wiper[]
  /** The lamps on the door side (x > 0); the other side mirrors them. */
  head: V3
  blinkers: V3[]
  /** The room inside, which glows in the windows: half of the width, then from-to in height and along the bus. */
  cabin: [half: number, y0: number, y1: number, z0: number, z1: number]
}

const STROKE = 1.25, STROKES = 4, DROPS = 26
const BLINK = 0.42, BLINK_FOR = 11

/** A small picture filled with a gradient from white to black. */
function fade(make: (g: CanvasRenderingContext2D) => CanvasGradient, ...stops: [number, string][]) {
  const c = document.createElement('canvas')
  c.width = c.height = 64
  const g = c.getContext('2d')!, r = make(g)
  for (const s of stops) r.addColorStop(...s)
  g.fillStyle = r
  g.fillRect(0, 0, 64, 64)
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  return t
}
const glow = fade(g => g.createRadialGradient(32, 32, 0, 32, 32, 32), [0, '#fff'], [0.25, '#bbb'], [1, '#000'])
/** Along the beam of a headlight: bright at the lamp. */
const ray = () => fade(g => g.createLinearGradient(0, 0, 0, 64), [0, '#fff'], [0.4, '#888'], [1, '#000'])
const ADD = { blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, fog: false, toneMapped: false }
// Shared by all buses and never freed.
const white = new THREE.SpriteMaterial({ map: glow, color: 0xfff0c0, ...ADD })
const amber = new THREE.SpriteMaterial({ map: glow, color: 0xff8a00, ...ADD })
const amberCore = new THREE.SpriteMaterial({ map: glow, color: 0xff7a00, transparent: true, depthWrite: false, fog: false, toneMapped: false, alphaMap: glow })

/** What the driver switches on: wipers, headlights, turn signals and the light in the cabin. */
export class Gear {
  head = false
  cabin = false
  private blinkLeft = 0
  private wipe = -1 // time since the wipers were started, -1: at rest
  private headlights = new THREE.Group()
  private blinkers = new THREE.Group()
  private room: THREE.Mesh<THREE.BoxGeometry, THREE.MeshBasicMaterial>
  private roomLit = 0
  private wipers: { pivot: Pivot; sweep: number }[] = []
  private drops: THREE.InstancedMesh
  private dropAt: { pos: THREE.Vector3; at: number; size: number; born: number }[] = []
  /** The next pass of the wipers over the glass begins. */
  onSwish?: (up: boolean) => void
  onBlink?: (lit: boolean) => void
  private m = new THREE.Matrix4()

  constructor(body: THREE.Object3D, spec: GearSpec, node: (n: string) => THREE.Object3D) {
    const beam = new THREE.CylinderGeometry(0.1, 0.85, 6, 20, 1, true).translate(0, -3, 0).rotateX(Math.PI / 2 - 0.09)
    const beamMat = new THREE.MeshBasicMaterial({ map: ray(), color: 0x665a38, side: THREE.DoubleSide, ...ADD })
    for (const side of [1, -1]) {
      const [x, y, z] = spec.head
      const cone = new THREE.Mesh(beam, beamMat)
      cone.position.set(x * side, y, z)
      cone.renderOrder = 4
      this.headlights.add(cone, sprite(white, x * side, y, z - 0.07, 0.95))
      for (const b of spec.blinkers) this.blinkers.add(sprite(amberCore, b[0] * side, b[1], b[2], 0.34), sprite(amber, b[0] * side, b[1], b[2], 0.8))
    }
    const pool = new THREE.Mesh(new THREE.PlaneGeometry(4.4, 8).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0x5a4c26, map: glow.clone(), ...ADD }))
    pool.position.set(0, 0.02, spec.head[2] - 4)
    pool.renderOrder = 4
    this.headlights.add(pool)
    body.add(this.headlights, this.blinkers)

    // A veil of warm light just behind the windows: real lamps would cost a phone far more.
    const [half, y0, y1, z0, z1] = spec.cabin
    this.room = new THREE.Mesh(new THREE.BoxGeometry(half * 2, y1 - y0, z1 - z0), new THREE.MeshBasicMaterial(ADD))
    this.room.position.set(0, (y0 + y1) / 2, (z0 + z1) / 2)
    body.add(this.room)

    for (const w of spec.wipers) {
      const hub = new THREE.Vector3(...w.at), arm = new THREE.Vector3(...w.tip).sub(hub)
      const axis = new THREE.Vector3(0, Math.sin(w.lean), -Math.cos(w.lean))
      const o = w.node ? node(w.node) : makeWiper(arm)
      if (!w.node) {
        o.position.copy(hub)
        body.add(o)
      }
      this.wipers.push({ pivot: new Pivot(o, axis), sweep: w.sweep })
      for (let i = 0; i < DROPS; i++) {
        const at = 0.06 + 0.9 * Math.random()
        this.dropAt.push({
          pos: arm.clone().multiplyScalar(0.35 + 0.63 * Math.sqrt(Math.random())).applyAxisAngle(axis, w.sweep * at).add(hub).addScaledVector(axis, 0.02),
          at, size: 0.6 + Math.random() * 0.8, born: Math.random() * 0.45,
        })
      }
    }
    this.drops = new THREE.InstancedMesh(new THREE.SphereGeometry(0.032, 8, 6), new THREE.MeshStandardMaterial({ color: 0xbfe6ff, roughness: 0.1 }), this.dropAt.length)
    this.drops.frustumCulled = false
    this.drops.renderOrder = 3
    this.drops.visible = false
    body.add(this.drops)
    this.update(0)
  }

  get wiping() { return this.wipe >= 0 }
  get blinking() { return this.blinkLeft > 0 }
  /** The lamps of the turn signals are lit right now. */
  get blinkLit() { return this.blinkLeft > 0 && (BLINK_FOR - this.blinkLeft) % (2 * BLINK) < BLINK }

  /** Splashes water on the windscreen and wipes it off. */
  startWipers() {
    // Pressed again halfway: more water, the blades go on without a jump.
    this.wipe = this.wiping ? this.wipe % STROKE : 0
  }
  toggleBlinkers() { this.blinkLeft = this.blinking ? 0 : BLINK_FOR }

  update(dt: number) {
    const lit = this.blinkLit
    this.blinkLeft = Math.max(0, this.blinkLeft - dt)
    if (lit !== this.blinkLit) this.onBlink?.(!lit)
    this.headlights.visible = this.head
    this.blinkers.visible = this.blinkLit
    this.roomLit = THREE.MathUtils.clamp(this.roomLit + (this.cabin ? dt : -dt) * 5, 0, 1)
    this.room.visible = this.roomLit > 0
    this.room.material.color.set(0x9c6a20).multiplyScalar(this.roomLit)

    if (!this.wiping) return
    const pass = Math.ceil(this.wipe / (STROKE / 2))
    this.wipe += dt
    if (Math.ceil(this.wipe / (STROKE / 2)) !== pass && this.wipe < STROKE * STROKES) this.onSwish?.(pass % 2 === 0)
    if (this.wipe >= STROKE * STROKES) this.wipe = -1
    const t = Math.max(0, this.wipe)
    const k = 0.5 - 0.5 * Math.cos((t / STROKE) * Math.PI * 2)
    for (const w of this.wipers) w.pivot.set(w.sweep * k)
    this.drops.visible = this.wiping
    // The first stroke only spreads the water, the second one takes it away.
    this.dropAt.forEach((d, i) => {
      const gone = t > STROKE * 1.5 || (t > STROKE && k > d.at)
      const s = gone ? 0 : d.size * THREE.MathUtils.smoothstep(t, d.born, d.born + 0.12)
      this.drops.setMatrixAt(i, this.m.makeScale(s, s, s).setPosition(d.pos))
    })
    this.drops.instanceMatrix.needsUpdate = true
  }
}

function sprite(mat: THREE.SpriteMaterial, x: number, y: number, z: number, size: number) {
  const s = new THREE.Sprite(mat)
  s.position.set(x, y, z)
  s.scale.setScalar(size)
  s.renderOrder = 5
  return s
}

function makeWiper(arm: THREE.Vector3) {
  const o = new THREE.Group(), len = arm.length()
  const black = new THREE.MeshStandardMaterial({ color: 0x17181a, roughness: 0.6 })
  const part = (from: number, to: number, w: number, off: number) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, (to - from) * len, 0.022).translate(off, ((from + to) / 2) * len, 0), black)
    o.add(m)
  }
  part(-0.03, 0.62, 0.032, 0)
  part(0.3, 1, 0.022, 0.03)
  o.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), arm.clone().normalize())
  return o
}
