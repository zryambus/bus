import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { cabinBrightness, receiveCabinLight } from './cabin-light'
import { Driver, type DriverSpec } from './driver'
import { Gear, type GearSpec } from './gear'
import { Pivot } from './pivot'
import { makeSign, type Sign } from './signs'

const UP = new THREE.Vector3(0, 1, 0)
const RIGHT = new THREE.Vector3(1, 0, 0)
const DOOR_TIME = 1.0

/** Adds code after the texture lookup, with the undeformed vertex position available as vRaw. */
function withRawPosition(mat: THREE.Material, code: string) {
  mat.onBeforeCompile = sh => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vRaw;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRaw = position;')
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vRaw;')
      .replace('#include <map_fragment>', '#include <map_fragment>\n' + code)
  }
  mat.customProgramCacheKey = () => code
}

export class Door {
  /** People walk through it and the big button works it; the others open only by a touch. */
  main = true
  /** 0 closed, 1 open */
  pos = 0
  wantOpen = false
  /** Somebody stands in the doorway: never close on them. */
  blocked = false
  constructor(readonly z: number, readonly pass: number, private leaves: ((open: number) => void)[], readonly hit: THREE.Mesh) {}
  get isOpen() { return this.wantOpen && this.pos > 0.92 }
  get isClosed() { return !this.wantOpen && this.pos === 0 }
  update(dt: number) {
    const target = this.wantOpen || this.blocked ? 1 : 0
    // While blocked during closing the leaves simply hold.
    if (this.blocked && !this.wantOpen) return
    const step = dt / DOOR_TIME
    this.pos = target > this.pos ? Math.min(1, this.pos + step) : Math.max(0, this.pos - step)
    const e = this.pos * this.pos * (3 - 2 * this.pos)
    for (const l of this.leaves) l(e)
  }
}

type Profile = [x: number, y: number][]

interface Spec {
  url: string
  route: string
  signs: Sign[]
  gear: GearSpec
  driver: DriverSpec
  ground: number // added to the height of the model
  z: [front: number, back: number]
  wheelRadius: number
  wheels: string[]
  /** Height of the floor and steps from the aisle to the edge of the bus. */
  floor: Profile
  /** Standing places in the aisle (z). */
  spots: number[]
  /** Where people walk along the bus (x). */
  aisle?: number
  /** Height along the centre of a sloped or stepped aisle. */
  aisleHeight?: (z: number) => number
  /** Middle of the view on a phone held upright. */
  portraitZ: number
  /** The same for a wide screen: width in metres, middle, and how far to look ahead at a crosswalk. */
  view?: { span: number; z: number; ahead: number }
  setup(model: THREE.Object3D, aniso: number): void
  /** `pass`: where people walk through, when a handrail stands in the middle. */
  doors: { z: number; width: number; pass?: number; extra?: boolean; rear?: boolean; leaves: ([node: string, angle: number] | Slide)[] }[]
}

/** A sliding door: first out of its opening, then along the side. */
interface Slide { slide: string; out: number; back: number }

const SWING = Math.PI * 0.49
/** Two pairs of folding leaves; the outer ones are hinged at the sides of the doorway. */
const fold = (n: number, sides = ['a', 'b']): [string, number][] =>
  sides.flatMap(s => {
    const k = s === 'a' ? -1 : 1
    return [[`door_${n}_${s}`, k * SWING], [`fold_${n}_${s}`, -2 * k * SWING]] as [string, number][]
  })
const WHEELS = ['wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR']

const meshes = (model: THREE.Object3D, aniso: number, each: (m: THREE.Mesh, mat: THREE.MeshStandardMaterial) => void) =>
  model.traverse(o => {
    const m = o as THREE.Mesh
    if (!m.isMesh) return
    m.castShadow = m.receiveShadow = true
    const mat = m.material as THREE.MeshStandardMaterial
    if (mat.map) mat.map.anisotropy = aniso
    each(m, mat)
  })
function makeGlass(m: THREE.Mesh, mat: THREE.MeshStandardMaterial) {
  mat.map = null
  mat.color.set(0x9cc4d6)
  mat.transparent = true
  mat.opacity = 0.24
  mat.roughness = 0.15
  mat.depthWrite = false
  m.renderOrder = 1
  m.castShadow = false
}

function setupRoaz(model: THREE.Object3D, aniso: number) {
  model.traverse(o => {
    if (o.name.startsWith('ShadowPlane')) o.visible = false
    const m = o as THREE.Mesh
    if (!m.isMesh) return
    m.castShadow = true
    m.receiveShadow = true
    m.frustumCulled = false
    const mat = m.material as THREE.MeshStandardMaterial
    // Refraction would draw the whole scene twice and put the body before the door panes.
    if (mat instanceof THREE.MeshPhysicalMaterial) mat.transmission = 0
    if (mat.name === 'Roaz5236_IntDoors') {
      // Door panes, opaque grey in the export. Denser than the windows, so shut doors never look open.
      mat.color.set(0x9cc4d6)
      mat.transparent = true
      mat.opacity = 0.5
      mat.roughness = 0.15
      mat.depthWrite = false
      m.renderOrder = 1
      m.castShadow = false
    }
    if (mat.map) mat.map.anisotropy = aniso
    if (mat.name === 'RoAZ_5236') {
      mat.color.set(0xffffff)
      mat.transparent = true
      mat.depthWrite = true
      m.renderOrder = 2 // glass is part of the body: draw it after everything inside
      // The painted wipers go away: on the paint below the windscreen and on the glass; real ones move there.
      withRawPosition(mat, `
        if (vRaw.z < -5.9 && vRaw.x > -0.97 && vRaw.x < 0.87) {
          if (vRaw.y > -0.49 && vRaw.y < -0.305) diffuseColor = vec4(0.6, 0.565, 0.49, 1.0);
          if (vRaw.y > -0.25 && vRaw.y < -0.05) diffuseColor.a = 0.0;
        }
        if (diffuseColor.a < 0.2) diffuseColor = vec4(0.05, 0.09, 0.11, 0.2);`)
    }
    if (mat.name === 'Roaz5236_Interior') {
      // The inner lining lost the transparency of its window panes in the export: cut the panes out.
      // The panes are the only dark brown area; a blurred sample keeps the edges clean.
      withRawPosition(mat, `
        vec3 pane = texture2D(map, vMapUv, 3.0).rgb;
        if ((abs(vRaw.x) > 1.17 || abs(vRaw.z) > 5.75) && vRaw.y > -0.25 && pane.r < 0.05 && pane.r > pane.b * 2.0) discard;`)
    }
  })
}

export type BusId = 'roaz' | 'ziu' | 'liaz' | 'crafter' | 'kamaz'
const SPECS: Record<BusId, Spec> = {
  roaz: {
    route: '45',
    driver: { seat: [-0.64, 1.21, -5.41], grip: [0.24, 1.61, -5.81], scale: 1.06 },
    signs: [ // over the displays painted on the model
      { at: [1.262, 2.75, -4.1], size: [1.56, 0.44], facing: 'side', look: 'led' },
      { at: [0, 2.78, -6.185], size: [2.2, 0.4], facing: 'front', tilt: 0.07, bend: 0.12, look: 'led' },
    ],
    gear: {
      wipers: [
        { at: [0.82, 1.33, -6.3], tip: [-0.08, 1.56, -6.27], sweep: 1.3, lean: 0.05 },
        { at: [-0.92, 1.33, -6.27], tip: [-0.02, 1.5, -6.29], sweep: -1.3, lean: 0.05 },
      ],
      head: [0.99, 0.84, -6.2], blinkers: [[1.1, 0.98, -6.12], [1.3, 1.05, -5], [1.28, 1.05, 5.9]], cabin: [1.29, 0.53, 2.85, -6.2, 6.0],
    },
    url: 'models/roaz.glb', ground: 1.71, z: [-6.3, 6.05], wheelRadius: 0.575,
    wheels: ['Wheel_FL', 'Wheel_FR', 'Wheel_RL', 'Wheel_RR'],
    floor: [[1.2, 0.64]],
    spots: [-4.4, -3.3, -1.3, -0.4, 1.7, 2.7, -2.3, 3.4],
    portraitZ: -4.3,
    setup: setupRoaz,
    doors: [
      { z: -5.51, width: 0.76, leaves: [['Bone_Door_1_06', SWING]] },
      { z: -2.33, width: 1.47, leaves: [['Bone_Door_2_05', SWING], ['Bone_Door_3_04', -SWING]] },
      { z: 0.83, width: 1.44, leaves: [['Bone_Door_4_03', SWING], ['Bone_Door_5_02', -SWING]] },
      { z: 4.0, width: 0.82, leaves: [['Bone_Door_6_01', -SWING]] },
    ],
  },
  ziu: {
    route: '62',
    driver: { seat: [-0.81, 1.72, -5.82], grip: [0.29, 2.04, -6.21], scale: 1 },
    signs: [
      { at: [1.432, 2.8, -3.75], size: [0.8, 0.52], facing: 'side', tilt: 0.04, look: 'plate' },
      { at: [0, 3.16, -6.835], size: [1.37, 0.28], facing: 'front', look: 'paper', ends: ['ТЦ «Мадагаскар»', 'магазин «Звёздный»'] },
    ],
    gear: {
      wipers: [
        { node: 'wiper_R', at: [0.74, 1.62, -6.83], tip: [0.17, 2.46, -6.83], sweep: 1, lean: 0 },
        { node: 'wiper_L', at: [-0.74, 1.62, -6.83], tip: [-0.17, 2.46, -6.83], sweep: -1, lean: 0 },
      ],
      head: [0.9, 1.15, -6.95], blinkers: [[1.2, 1.15, -6.9], [1.46, 1.3, -6.35], [1.4, 1.15, 6.9]], cabin: [1.48, 0.42, 3.22, -6.93, 7.0],
    },
    url: 'models/ziu.glb', ground: 0, z: [-6.9, 7.05], wheelRadius: 0.65, wheels: WHEELS,
    floor: [[0.6, 0.97], [0.75, 0.7], [0.95, 0.7], [1.1, 0.44], [1.35, 0.44]],
    spots: [-3.9, -2.9, -1.9, 0.6, 1.5, 2.4, 3.3, -0.7],
    portraitZ: -3.4,
    setup(model, aniso) {
      meshes(model, aniso, (m, mat) => {
        // Shadows of the many small interior parts are not worth their price on a phone.
        m.castShadow = /^(base_colour|tire_pattern_2|silver)$|^base_colour\./.test(mat.name)
        if (mat.name.startsWith('glass')) makeGlass(m, mat)
      })
      // The poles are modelled lying on the roof; in service they reach up to the wires.
      for (const n of ['pole_L', 'pole_R']) model.getObjectByName(n)!.rotation.x = -POLE_ANGLE
    },
    doors: [
      { z: -5.53, width: 0.95, leaves: fold(1, ['a']) },
      { z: -0.71, width: 1.66, leaves: fold(2) },
      { z: 4.97, width: 1.66, leaves: fold(3) },
    ],
  },
  liaz: {
    route: '52',
    driver: { seat: [-0.74, 1.41, -3.92], grip: [0.27, 1.82, -4.25], scale: 1.05 },
    signs: [
      { at: [1.24, 2.45, -2.85], size: [0.72, 0.46], facing: 'side', tilt: 0.03, look: 'plate' },
      { at: [0, 2.55, -4.655], size: [0.46, 0.27], facing: 'front', tilt: 0.24, look: 'plate' },
    ],
    gear: {
      wipers: [
        { node: 'wiper_R', at: [0.525, 1.57, -4.91], tip: [0.17, 2.24, -4.72], sweep: 1.05, lean: 0.25 },
        { node: 'wiper_L', at: [-0.525, 1.57, -4.91], tip: [-0.17, 2.24, -4.72], sweep: -1.05, lean: 0.25 },
      ],
      head: [0.945, 0.91, -5.05], blinkers: [[0.8, 1.25, -4.98], [1.26, 1.25, -4.55], [1.24, 1, 5.5]], cabin: [1.27, 0.45, 2.78, -5.05, 5.6],
    },
    url: 'models/liaz.glb', ground: 0, z: [-5.06, 5.62], wheelRadius: 0.485, wheels: WHEELS,
    floor: [[0.45, 1.02], [0.6, 0.71], [0.85, 0.71], [1, 0.45], [1.2, 0.45]],
    aisleHeight: z => 1.015 + 0.01 * z,
    spots: [0.3, 1.1, 1.9, 2.7, -0.5, -2.6, 3.4, -1.4],
    portraitZ: -2.2,
    setup(model, aniso) {
      meshes(model, aniso, (m, mat) => {
        m.castShadow = /Corpus|BodyDetals|Tires|Floor/.test(mat.name)
        if (/Glass/.test(mat.name)) makeGlass(m, mat)
        if (mat.name === 'MT_Grid') {
          mat.transparent = false
          mat.alphaTest = 0.5
        }
      })
    },
    doors: [
      { z: -1.41, width: 1.35, pass: -1.74, leaves: fold(1) },
      { z: 4.29, width: 1.35, pass: 3.96, leaves: fold(2) },
    ],
  },
  kamaz: {
    route: '101',
    driver: { seat: [-0.65, 1.11, -4.88], grip: [0.2, 1.43, -5.31], scale: 1.04 },
    signs: [ // over the displays painted on the model
      { at: [1.216, 2.58, -3.2], size: [1.5, 0.32], facing: 'side', look: 'led' },
      { at: [0, 2.56, -5.79], size: [1.7, 0.3], facing: 'front', tilt: 0.05, look: 'led' },
    ],
    gear: {
      wipers: [
        { node: 'wiper_R', at: [0.95, 1.18, -5.84], tip: [-0.3, 1.38, -5.87], sweep: 1.3, lean: 0.04 },
        { node: 'wiper_L', at: [-1, 1.18, -5.84], tip: [0.18, 1.48, -5.87], sweep: -1.2, lean: 0.04 },
      ],
      head: [1.03, 0.9, -5.84], blinkers: [[1.1, 1.05, -5.8], [1.25, 0.62, -3.97], [1.1, 1, 6.1]], cabin: [1.27, 0.38, 2.71, -5.9, 6.12],
    },
    url: 'models/kamaz.glb', ground: 0, z: [-5.9, 6.14], wheelRadius: 0.515, wheels: WHEELS,
    floor: [[1.05, 0.46], [1.2, 0.43]],
    spots: [-3.5, -2.6, 1.5, 2.4, -1.7, 3.2, -0.9],
    portraitZ: -3.9,
    setup(model, aniso) {
      meshes(model, aniso, (m, mat) => {
        m.castShadow = /Main_mat|wheel_mat/.test(mat.name)
        if (mat.name !== 'Main_mat') return
        // The windows are part of the painted sheet and far too dark to see the passengers.
        mat.transparent = true
        mat.depthWrite = true
        m.renderOrder = 2
        withRawPosition(mat, 'if (diffuseColor.a < 0.92) diffuseColor = vec4(0.05, 0.09, 0.11, 0.25);')
      })
    },
    doors: [[-5.49, -4.17], [-0.57, 0.75], [3.6, 4.92]].map(([a, b], i) => (
      { z: (a + b) / 2, width: b - a, leaves: [[`door_${i + 1}_a`, -SWING], [`door_${i + 1}_b`, SWING]] })),
  },
  crafter: {
    route: '54',
    driver: { seat: [-0.44, 1.02, -1.65], grip: [0.18, 1.46, -2.07], scale: 0.94, headScale: 0.84 },
    signs: [
      { at: [0.868, 2.23, -0.8], size: [0.72, 0.35], facing: 'side', tilt: 0.24, look: 'yellow' },
      { at: [0.45, 1.63, -2.595], size: [0.42, 0.28], facing: 'front', tilt: 0.85, look: 'yellow' },
    ],
    gear: {
      wipers: [
        { node: 'wiper_R', at: [0.035, 1.35, -2.94], tip: [0.86, 1.43, -2.72], sweep: -1.35, lean: 0.85 },
        { node: 'wiper_L', at: [-0.72, 1.35, -2.845], tip: [0.14, 1.42, -2.84], sweep: -1.35, lean: 0.85 },
      ],
      head: [0.74, 0.99, -3.45], blinkers: [[0.86, 1, -3.3], [1, 1.2, -2.7], [0.95, 1.1, 3.6]], cabin: [0.94, 0.45, 2.33, -2.96, 3.66],
    },
    url: 'models/crafter.glb', ground: 0, z: [-3.71, 3.7], wheelRadius: 0.343, wheels: WHEELS,
    floor: [[0.35, 0.77], [0.5, 0.57], [0.75, 0.57], [0.85, 0.43], [0.95, 0.43]],
    spots: [0.9, 0.2, 1.6, 2.3],
    aisle: 0.2,
    aisleHeight: z => 0.57 + 0.2 * THREE.MathUtils.smoothstep(z, 1.35, 1.6)
      + 0.11 * THREE.MathUtils.smoothstep(z, 2.05, 2.3),
    portraitZ: -1.5,
    view: { span: 14.4, z: -2.3, ahead: 3 },
    setup(model, aniso) {
      meshes(model, aniso, (m, mat) => {
        if (mat.name === 'e_headlight_orangeGlassShape') makeGlass(m, mat) // all the glass, whatever the name
        // The body and the tyres give the whole shadow; the many small parts would only cost time.
        else m.castShadow = /Car_Paint|mirror_12/.test(mat.name)
      })
    },
    doors: [
      // People keep clear of the handrail, which stands behind the middle of the opening.
      { z: -0.48, width: 1.55, pass: -0.87, leaves: [{ slide: 'slide_1', out: 0.142, back: 1.42 }] },
      { z: -1.95, width: 0.8, extra: true, leaves: [['door_front', 1.29]] },
      { z: 3.6, width: 0.5, extra: true, rear: true, leaves: [['door_back_R', 1.75], ['door_back_L', -1.75]] },
    ],
  },
}
export const routeOf = (id: BusId) => SPECS[id].route
const POLE_ANGLE = 0.2, WIRE_Y = 5.62

export class Bus {
  readonly root = new THREE.Group()
  readonly body = new THREE.Group()
  readonly hit: THREE.Mesh
  readonly doors: Door[] = []
  readonly spots: number[]
  readonly front: number
  readonly portraitZ: number
  readonly view: { span: number; z: number; ahead: number }
  readonly aisle: number
  readonly gear: Gear
  private doorLights = new THREE.Group()
  private doorBeams: { door: Door; light: THREE.SpotLight; angle: number }[] = []
  private driver: Driver
  private wheels: Pivot[]
  private roll = 0
  private pitch = 0
  private pitchV = 0
  private t = 0
  private spec: Spec

  static async load(id: BusId, aniso: number): Promise<Bus> {
    const gltf = await new GLTFLoader().loadAsync(import.meta.env.BASE_URL + SPECS[id].url)
    return new Bus(id, gltf.scene, aniso)
  }

  private constructor(readonly id: BusId, model: THREE.Object3D, aniso: number) {
    const spec = (this.spec = SPECS[id])
    this.spots = spec.spots
    this.front = spec.z[0]
    this.portraitZ = spec.portraitZ
    this.view = spec.view ?? { span: 16.8, z: -1, ahead: 4 }
    this.aisle = spec.aisle ?? 0
    this.root.add(this.body)
    this.body.add(model)
    model.position.y += spec.ground
    this.root.updateMatrixWorld(true)
    spec.setup(model, aniso)

    const node = (n: string) => {
      const o = model.getObjectByName(n)
      if (!o) throw new Error(`No node ${n}`)
      return o
    }
    const zone = new THREE.MeshBasicMaterial({ visible: false })
    const box = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), zone)
      m.position.set(x, y, z)
      this.root.add(m)
      return m
    }
    this.hit = box(2.5, 3, spec.z[1] - spec.z[0], 0, 1.6, (spec.z[0] + spec.z[1]) / 2)
    this.body.add(this.doorLights)
    this.doorLights.visible = false
    const [halfWidth, , ceiling] = spec.gear.cabin
    for (const d of spec.doors) {
      const leaves = d.leaves.map(l => {
        if (Array.isArray(l)) {
          const pivot = new Pivot(node(l[0]), UP)
          return (e: number) => pivot.set(l[1] * e)
        }
        const o = node(l.slide), rest = o.position.clone()
        return (e: number) => o.position.set(rest.x + l.out * Math.min(1, e * 5), rest.y, rest.z + l.back * Math.max(0, (e - 0.12) / 0.88))
      })
      const door = new Door(d.z, d.pass ?? d.z, leaves, box(0.5, 2.6, d.extra ? d.width : d.width + 0.3, 1.3, 1.5, d.z))
      door.main = !d.extra
      this.doors.push(door)

      // Aim from the upper threshold towards the pavement outside each opening.
      const light = new THREE.SpotLight(0xffdfab, 0, 5.5)
      const width = d.rear ? halfWidth * 2 : d.width
      const angle = Math.atan2(width / 2 + 0.85, 2.2)
      light.penumbra = 0.72
      light.position.set(d.rear ? 0 : halfWidth, ceiling - 0.5, d.z)
      light.target.position.set(d.rear ? 0 : halfWidth + 1.65, 0.15, d.z + (d.rear ? 1.65 : 0))
      this.doorLights.add(light, light.target)
      this.doorBeams.push({ door, light, angle })
    }
    this.gear = new Gear(this.body, spec.gear, node)
    this.driver = new Driver(spec.driver)
    this.body.add(this.driver)
    const wheels = new Set<THREE.Object3D>()
    for (const name of spec.wheels) node(name).traverse(part => wheels.add(part))
    const litMaterials = new Set<THREE.MeshStandardMaterial>()
    this.body.traverse(o => {
      if (!(o instanceof THREE.Mesh) || wheels.has(o)) return
      for (const mat of Array.isArray(o.material) ? o.material : [o.material]) {
        if (mat instanceof THREE.MeshStandardMaterial) litMaterials.add(mat)
      }
    })
    // Only split a wheel material if another part of the bus also uses it.
    const wheelMaterials = new Map<THREE.Material, THREE.Material>()
    const isolateWheel = (mat: THREE.Material) => {
      if (!(mat instanceof THREE.MeshStandardMaterial) || !litMaterials.has(mat)) return mat
      if (!wheelMaterials.has(mat)) wheelMaterials.set(mat, mat.clone())
      return wheelMaterials.get(mat)!
    }
    for (const part of wheels) {
      if (part instanceof THREE.Mesh) {
        part.material = Array.isArray(part.material) ? part.material.map(isolateWheel) : isolateWheel(part.material)
      }
    }
    for (const mat of litMaterials) receiveCabinLight(mat)
    for (const s of spec.signs) this.body.add(makeSign(spec.route, s, aniso))
    this.wheels = spec.wheels.map(n => new Pivot(node(n), RIGHT))
    if (id === 'ziu') {
      const wire = new THREE.CylinderGeometry(0.012, 0.012, 180, 5).rotateX(Math.PI / 2)
      const dark = new THREE.MeshBasicMaterial({ color: 0x33373b })
      for (const x of [-0.31, 0.31]) {
        const m = new THREE.Mesh(wire, dark)
        m.position.set(x, WIRE_Y, 0)
        this.root.add(m)
      }
    }
  }

  aisleHeight(z: number) {
    return this.spec.aisleHeight?.(z) ?? this.heightAt(this.aisle)
  }

  /** Height for somebody at this distance from the middle of the bus, down to the pavement. */
  heightAt(x: number): number {
    const p = this.spec.floor
    if (x <= p[0][0]) return p[0][1]
    for (let i = 1; i <= p.length; i++) {
      const [x0, y0] = p[i - 1], [x1, y1] = p[i] ?? [1.75, 0.15]
      if (x < x1) return THREE.MathUtils.lerp(y0, y1, THREE.MathUtils.smoothstep(x, x0, x1))
    }
    return 0.15
  }

  /** Frees the video memory: phones have little of it. */
  dispose() {
    this.root.removeFromParent()
    this.root.traverse(o => {
      const m = o as THREE.Mesh
      if (!m.isMesh) return
      m.geometry.dispose()
      if (m instanceof THREE.SkinnedMesh) m.skeleton.dispose()
      const mat = m.material as THREE.MeshStandardMaterial
      for (const v of Object.values(mat)) if (v instanceof THREE.Texture) v.dispose()
      mat.dispose()
    })
  }

  update(dt: number, speed: number, accel: number) {
    this.t += dt
    for (const d of this.doors) d.update(dt)
    this.gear.update(dt)
    this.doorLights.visible = cabinBrightness.value > 0 && this.doors.some(d => d.pos > 0)
    if (this.doorLights.visible) {
      for (const { door, light, angle } of this.doorBeams) {
        const open = THREE.MathUtils.smoothstep(door.pos, 0, 1)
        light.angle = angle * (0.32 + 0.68 * open)
        light.intensity = 30 * cabinBrightness.value * open
      }
    }
    this.driver.update(dt, this.doors.some(d => d.pos > 0))
    this.roll = (this.roll + (speed * dt) / this.spec.wheelRadius) % (Math.PI * 2)
    for (const w of this.wheels) w.set(-this.roll)
    // Suspension: the body nods when braking and trembles with the engine.
    this.pitchV += (accel * 0.045 - this.pitch * 30 - this.pitchV * 5) * dt
    this.pitch += this.pitchV * dt
    this.body.rotation.x = this.pitch
    this.body.position.y = Math.sin(this.t * 47) * 0.0015 + Math.sin(this.t * 5.3) * 0.004 * Math.min(1, speed / 5)
  }
}
