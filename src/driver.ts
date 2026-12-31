import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'

type V3 = [number, number, number]

export interface DriverSpec {
  seat: V3 // centre of the cushion, in bus coordinates
  grip: [halfWidth: number, y: number, z: number] // paws on the steering wheel
  scale: number
  headScale?: number // clearance under a low cab roof
}

const FUR = 0xffb534, CREAM = 0xffe6ac, INK = 0x271817
const BLUE = 0x2266bb, NAVY = 0x142a50, GOLD = 0xffc634
const DRIVER_SCALE = 0.9

/** A seated lion facing -Z. Only the head and eyes move independently. */
export class Driver extends THREE.Group {
  private head: THREE.Mesh
  private eyes: THREE.Mesh
  private time = 0
  private blink = 2.4

  constructor({ seat, grip, scale: cabScale, headScale = 1 }: DriverSpec) {
    super()
    const scale = cabScale * DRIVER_SCALE
    this.position.set(...seat)
    this.scale.setScalar(scale)

    // Bake colours and transforms so the entire driver takes three draw calls.
    const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 })
    const parts: THREE.BufferGeometry[] = []
    const ball = (color: number, at: V3, size: V3, tilt = 0) => {
      const g = new THREE.SphereGeometry(1, 12, 10).scale(...size).rotateZ(tilt).translate(...at)
      const tint = new THREE.Color(color)
      const colors = new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 3), 3)
      for (let i = 0; i < colors.count; i++) colors.setXYZ(i, tint.r, tint.g, tint.b)
      g.setAttribute('color', colors)
      parts.push(g)
      return g
    }
    const finish = () => new THREE.Mesh(mergeGeometries(parts.splice(0)), material)
    const limb = (color: number, a: V3, b: V3, radius: number) => {
      const axis = new THREE.Vector3(...b).sub(new THREE.Vector3(...a))
      const length = axis.length() / 2 + radius * 0.65
      const mid = new THREE.Vector3(...a).addScaledVector(axis, 0.5)
      const rotation = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis.normalize())
      ball(color, [0, 0, 0], [radius, length, radius]).applyQuaternion(rotation).translate(...mid.toArray())
    }

    ball(BLUE, [0, 0.27, 0], [0.219, 0.26, 0.162])
    ball(NAVY, [0, 0.11, 0], [0.2, 0.11, 0.16])
    const [width, y, z] = grip
    for (const k of [-1, 1]) {
      const knee: V3 = [k * 0.115, 0.08, -0.29]
      limb(NAVY, [k * 0.1, 0.11, 0], knee, 0.09)
      limb(NAVY, knee, [k * 0.115, -0.23, -0.36], 0.074)
      ball(INK, [k * 0.115, -0.25, -0.39], [0.083, 0.063, 0.125])
      const elbow: V3 = [k * 0.25, 0.23, -0.13]
      const paw: V3 = [k * width / scale, (y - seat[1]) / scale, (z - seat[2]) / scale]
      limb(BLUE, [k * 0.15, 0.37, 0], elbow, 0.09)
      limb(BLUE, elbow, paw, 0.073)
      ball(FUR, paw, [0.077, 0.073, 0.083])
    }
    this.add(finish())

    // Scalloped mane, ears, cheeks and muzzle.
    for (let i = 0; i < 12; i++) {
      const a = i * Math.PI / 6
      ball(i % 2 ? 0xb54717 : 0xca5819, [0.24 * Math.sin(a), 0.23 * Math.cos(a), 0.01], [0.113, 0.116, 0.146])
    }
    ball(FUR, [0, 0, -0.045], [0.255, 0.247, 0.218])
    ball(INK, [0, -0.131, -0.252], [0.056, 0.04, 0.018])
    ball(0xf97877, [0, -0.151, -0.264], [0.033, 0.016, 0.01])
    for (const k of [-1, 1]) {
      ball(FUR, [k * 0.222, 0.174, -0.094], [0.078, 0.082, 0.053])
      ball(0xac471f, [k * 0.222, 0.174, -0.135], [0.047, 0.05, 0.022])
      ball(CREAM, [k * 0.054, -0.087, -0.24], [0.086, 0.062, 0.051])
      ball(0x753518, [k * 0.102, 0.116, -0.22], [0.044, 0.012, 0.013], -k * 0.18)
    }
    ball(INK, [0, -0.046, -0.286], [0.046, 0.032, 0.027])

    // Peaked cap with a gold band and badge.
    ball(BLUE, [0, 0.255, 0], [0.238, 0.113, 0.213])
    ball(NAVY, [0, 0.204, -0.04], [0.206, 0.06, 0.195])
    ball(GOLD, [0, 0.211, -0.047], [0.205, 0.017, 0.194])
    ball(NAVY, [0, 0.169, -0.156], [0.211, 0.021, 0.15])
    ball(GOLD, [0, 0.27, -0.21], [0.044, 0.044, 0.012])
    this.head = finish()
    this.head.scale.setScalar(headScale)
    // Keep the face above the wheel even when the driver is scaled down.
    const headHeight = 0.65 + (1 - headScale) * 0.35
    this.head.position.set(0, headHeight / DRIVER_SCALE, -0.045)
    this.add(this.head)

    for (const k of [-1, 1]) {
      ball(0xffffff, [k * 0.093, 0, -0.238], [0.061, 0.069, 0.033])
      ball(INK, [k * 0.086, -0.005, -0.265], [0.036, 0.045, 0.016])
      ball(0xffffff, [k * 0.086 + 0.01, 0.014, -0.28], [0.012, 0.012, 0.006])
    }
    this.eyes = finish()
    this.eyes.position.y = 0.034
    this.head.add(this.eyes)
  }

  update(dt: number, doorsOpen: boolean) {
    this.time += dt
    this.blink -= dt
    if (this.blink < -0.14) this.blink = 2 + Math.random() * 3
    this.eyes.scale.y = this.blink < 0 ? 0.1 : 1
    this.head.rotation.x = Math.sin(this.time * 2.3) * 0.024
    this.head.rotation.y = THREE.MathUtils.damp(this.head.rotation.y, doorsOpen ? -0.95 : 0, 5, dt)
  }
}
