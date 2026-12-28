// Builds public/models/{ziu,liaz,crafter,kamaz}.glb from the originals in models/.
// Without arguments builds all of them, or only the named ones: node tools/build-models.mjs crafter
// Result: front at -Z, door side at +X, road at y = 0. Doors are nodes door_<n>_<side> (hinged at the
// jamb) with a child fold_<n>_<side>; wheels are wheel_*; trolley poles are pole_*; the rest is static.
import { Document, NodeIO } from '@gltf-transform/core'
import { ALL_EXTENSIONS } from '@gltf-transform/extensions'
import { dedup, join, prune, quantize, simplifyPrimitive, textureCompress, weldPrimitive } from '@gltf-transform/functions'
import { MeshoptSimplifier } from 'meshoptimizer'
import sharp from 'sharp'

await MeshoptSimplifier.ready
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS)

/** Triangle -> connected component id, vertices at the same place count as one. */
function components(pos, index) {
  const ids = new Map(), weld = new Int32Array(pos.length / 3)
  for (let i = 0; i < weld.length; i++) {
    const k = [0, 1, 2].map(a => Math.round(pos[i * 3 + a] * 1e4)).join()
    if (!ids.has(k)) ids.set(k, ids.size)
    weld[i] = ids.get(k)
  }
  const up = Int32Array.from({ length: ids.size }, (_, i) => i)
  const find = a => { while (up[a] !== a) a = up[a] = up[up[a]]; return a }
  for (let i = 0; i < index.length; i += 3) for (const j of [1, 2]) up[find(weld[index[i + j]])] = find(weld[index[i]])
  return i => find(weld[index[i * 3]])
}

/** Cuts the triangles `take` agrees to along the planes [axis, value]; new vertices go to the end. */
function slice({ pos, nor, uv, index }, planes, take) {
  const P = [...pos], N = [...nor], U = [...uv], out = []
  const mix = (i, j, t) => {
    for (const [A, size] of [[P, 3], [N, 3], [U, 2]]) for (let a = 0; a < size; a++) A.push(A[i * size + a] * (1 - t) + A[j * size + a] * t)
    return P.length / 3 - 1
  }
  for (let t = 0; t < index.length; t += 3) {
    let polys = [[index[t], index[t + 1], index[t + 2]]]
    if (take(polys[0].map(i => P.slice(i * 3, i * 3 + 3))))
      for (const [axis, value] of planes) polys = polys.flatMap(poly => {
        const d = poly.map(i => P[i * 3 + axis] - value)
        if (d.every(v => v < 1e-5) || d.every(v => v > -1e-5)) return [poly]
        const lo = [], hi = []
        poly.forEach((i, k) => {
          const n = (k + 1) % poly.length
          if (d[k] <= 0) lo.push(i)
          if (d[k] >= 0) hi.push(i)
          if (d[k] * d[n] < 0) { const m = mix(i, poly[n], d[k] / (d[k] - d[n])); lo.push(m); hi.push(m) }
        })
        return [lo, hi]
      })
    for (const p of polys) for (let k = 2; k < p.length; k++) out.push(p[0], p[k - 1], p[k])
  }
  return { pos: Float32Array.from(P), nor: Float32Array.from(N), uv: Float32Array.from(U), index: Uint32Array.from(out) }
}

const inside = (lo, hi, a, b) => [0, 1, 2].every(i => lo[i] > a[i] && hi[i] < b[i])

const only = process.argv.slice(2)
async function build(spec) {
  if (only.length && !only.some(n => spec.out.includes(n))) return
  const doc = await io.read(spec.src)
  const root = doc.getRoot(), scene = root.listScenes()[0], buffer = root.listBuffers()[0]
  for (const a of root.listAnimations()) a.dispose()
  for (const m of root.listMaterials()) spec.material(m)
  // Plain colours move into the vertices, so that all such parts become one draw call.
  const plain = spec.bake && doc.createMaterial('plain').setMetallicFactor(0).setRoughnessFactor(0.6)

  const parts = new Map() // node name -> [{ prim }]
  const add = (name, prim) => parts.set(name, [...(parts.get(name) ?? []), prim])
  const pivotOf = Object.fromEntries(spec.nodes.map(n => [n.name, n.at]))

  scene.traverse(node => {
    const mesh = node.getMesh()
    if (!mesh) return
    const path = []
    for (let n = node; n; n = n.getParentNode()) path.push(n.getName())
    const m = node.getWorldMatrix(), s = Math.hypot(m[0], m[1], m[2]), f = spec.flip ? -1 : 1, K = spec.scale ?? 1
    for (const src of mesh.listPrimitives()) {
      const P = src.getAttribute('POSITION'), N = src.getAttribute('NORMAL'), uv = src.getAttribute('TEXCOORD_0')
      let n = P.getCount(), pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), v = [0, 0, 0]
      for (let i = 0; i < n; i++) {
        P.getElement(i, v)
        for (let a = 0; a < 3; a++) pos[i * 3 + a] = m[a] * v[0] + m[4 + a] * v[1] + m[8 + a] * v[2] + m[12 + a]
        N.getElement(i, v)
        for (let a = 0; a < 3; a++) nor[i * 3 + a] = (m[a] * v[0] + m[4 + a] * v[1] + m[8 + a] * v[2]) / s
        for (const a of [0, 2]) { pos[i * 3 + a] *= f; nor[i * 3 + a] *= f }
        for (let a = 0; a < 3; a++) pos[i * 3 + a] *= K
        pos[i * 3 + 1] -= spec.ground
      }
      let index = src.getIndices().getArray(), UV = new Float32Array(n * 2)
      if (uv) for (let i = 0; i < n; i++) UV.set(uv.getElement(i, []), i * 2)
      const cut = spec.slice?.(src.getMaterial().getName())
      if (cut) {
        ({ pos, nor, uv: UV, index } = slice({ pos, nor, uv: UV, index }, spec.planes, cut))
        n = pos.length / 3
      }
      // A sliced sheet is shared out triangle by triangle, everything else in whole pieces.
      const comp = cut ? t => t : components(pos, index), groups = new Map()
      for (let t = 0; t < index.length / 3; t++) {
        const c = comp(t)
        const g = groups.get(c) ?? groups.set(c, { tris: [], lo: [9, 9, 9], hi: [-9, -9, -9] }).get(c)
        for (let k = 0; k < 3; k++) {
          const i = index[t * 3 + k]
          g.tris.push(i)
          for (let a = 0; a < 3; a++) {
            g.lo[a] = Math.min(g.lo[a], pos[i * 3 + a])
            g.hi[a] = Math.max(g.hi[a], pos[i * 3 + a])
          }
        }
      }
      const byNode = new Map()
      for (const g of groups.values()) {
        const target = spec.assign(path, g.lo, g.hi)
        if (target) byNode.set(target, (byNode.get(target) ?? []).concat(g.tris))
      }
      for (const [target, tris] of byNode) {
        const at = pivotOf[target] ?? [0, 0, 0], map = new Map(), idx = tris.map(i => map.get(i) ?? (map.set(i, map.size), map.size - 1))
        const take = (from, size, sub) => {
          const out = new Float32Array(map.size * size)
          for (const [i, j] of map) for (let a = 0; a < size; a++) out[j * size + a] = from[i * size + a] - (sub?.[a] ?? 0)
          return out
        }
        const acc = (type, arr) => doc.createAccessor().setType(type).setArray(arr).setBuffer(buffer)
        const mat = src.getMaterial(), baked = plain && spec.bake(mat)
        const prim = doc.createPrimitive().setMaterial(baked ? plain : mat).setIndices(acc('SCALAR', Uint32Array.from(idx)))
          .setAttribute('POSITION', acc('VEC3', take(pos, 3, at))).setAttribute('NORMAL', acc('VEC3', take(nor, 3)))
          .setAttribute('TEXCOORD_0', acc('VEC2', take(UV, 2)))
        if (baked) {
          const rgba = mat.getBaseColorFactor().map((v, i) => (i < 3 ? Math.round(v * 255) : 255))
          prim.setAttribute('COLOR_0', acc('VEC4', Uint8Array.from({ length: map.size * 4 }, (_, i) => rgba[i % 4])).setNormalized(true))
          prim.setAttribute('TEXCOORD_0', null)
        }
        const ratio = spec.ratio(mat.getName(), spec.byPath ? path.join('/') : node.getName())
        if (ratio < 1 && idx.length > 300) {
          weldPrimitive(prim)
          simplifyPrimitive(prim, { simplifier: MeshoptSimplifier, ratio, error: spec.error?.(mat.getName(), path.join('/')) ?? 0.004 })
        }
        add(target, prim)
      }
    }
  })
  for (const n of scene.listChildren()) n.dispose()

  const made = {}
  for (const { name, at, parent } of [{ name: 'static', at: [0, 0, 0] }, ...spec.nodes]) {
    if (!parts.has(name)) throw new Error(`Nothing went to ${name}`)
    const from = parent ? pivotOf[parent] : [0, 0, 0]
    const node = (made[name] = doc.createNode(name).setTranslation(at.map((v, a) => v - from[a])))
    // The mesh sits in a child node: quantisation moves that one and keeps the pivot.
    const mesh = doc.createMesh(name)
    for (const p of parts.get(name)) mesh.addPrimitive(p)
    node.addChild(doc.createNode(name + '_mesh').setMesh(mesh))
    ;(parent ? made[parent] : scene).addChild(node)
  }
  for (const mesh of root.listMeshes()) if (!mesh.listParents().some(p => p.propertyType === 'Node')) mesh.dispose()

  await doc.transform(dedup(), prune(), join({ keepNamed: true }), prune())
  for (const t of root.listTextures()) {
    const big = spec.big.test(root.listMaterials().filter(m => m.getBaseColorTexture() === t).map(m => m.getName()).join())
    const size = big ? 1024 : 512
    t.setImage(await sharp(t.getImage()).resize(size, size, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 82 }).toBuffer()).setMimeType('image/webp')
  }
  const { EXTTextureWebP } = await import('@gltf-transform/extensions')
  doc.createExtension(EXTTextureWebP).setRequired(true)
  await doc.transform(quantize())
  await io.write(spec.out, doc)
  let tris = 0, prims = 0
  for (const m of root.listMeshes()) for (const p of m.listPrimitives()) { prims++; tris += p.getIndices().getCount() / 3 }
  console.log(spec.out, { tris, prims, materials: root.listMaterials().length, textures: root.listTextures().length })
}

// ---------- ZiU-9 ----------
const X = 1.39, Y = 1.69
const pair = (n, a, foldA, foldB, b) => [
  { name: `door_${n}_a`, at: [X, Y, a] }, { name: `fold_${n}_a`, at: [X, Y, foldA], parent: `door_${n}_a` },
  { name: `door_${n}_b`, at: [X, Y, b] }, { name: `fold_${n}_b`, at: [X, Y, foldB], parent: `door_${n}_b` },
]
const ZIU_DOORS = {
  front_door_1: 'door_1_a', front_door_2: 'fold_1_a',
  middle_door_1: 'door_2_a', middle_door_3: 'fold_2_a', middle_door_4: 'fold_2_b', middle_door_2: 'door_2_b',
  rear_door_1: 'door_3_a', rear_door_3: 'fold_3_a', rear_door_4: 'fold_3_b', rear_door_2: 'door_3_b',
}
const ZIU_SKIP = /^(navigator|heating|speedometer|barometer|ampermeter|voltmeter|kilovolt|turn_signal|power_switch|swi|tumbler|.*_pedal|casheer|tickets|chips|radio|parking|interior_(red|green)_lamps|interior_\w*voltmeter|interior_ampermeter|interior_barometers|interior_speedometer|interior_mirror)/
await build({
  src: 'models/ziu_9.glb', out: 'public/models/ziu.glb', ground: 0.43, flip: false, big: /base_colour\.002/,
  nodes: [
    { name: 'door_1_a', at: [X, Y, -6.01] }, { name: 'fold_1_a', at: [X, Y, -5.55], parent: 'door_1_a' },
    ...pair(2, -1.54, -1.14, -0.29, 0.12), ...pair(3, 4.14, 4.54, 5.4, 5.8),
    { name: 'wheel_FR', at: [1.23, 0.65, -4.17] }, { name: 'wheel_FL', at: [-1.23, 0.65, -4.17] },
    { name: 'wheel_RR', at: [1.23, 0.65, 2.83] }, { name: 'wheel_RL', at: [-1.23, 0.65, 2.83] },
    { name: 'wiper_R', at: [0.74, 1.62, -6.83] }, { name: 'wiper_L', at: [-0.74, 1.62, -6.83] },
    { name: 'pole_R', at: [0.31, 3.71, -0.1] }, { name: 'pole_L', at: [-0.31, 3.71, -0.1] },
  ],
  assign(path, lo, hi) {
    if (path.some(n => ZIU_SKIP.test(n))) return null
    if (inside(lo, hi, [0.1, 1.55, -6.9], [0.8, 2.52, -6.78])) return 'wiper_R'
    if (inside(lo, hi, [-0.8, 1.55, -6.9], [-0.1, 2.52, -6.78])) return 'wiper_L'
    for (const n of path) {
      if (ZIU_DOORS[n]) return ZIU_DOORS[n]
      const w = /^(right|left)_(front|rear)_wheel/.exec(n)
      if (w) return `wheel_${w[2] === 'front' ? 'F' : 'R'}${w[1] === 'right' ? 'R' : 'L'}`
      if (/_trolley$/.test(n)) return n[0] === 'r' ? 'pole_R' : 'pole_L'
    }
    return 'static'
  },
  ratio: (_, node) => /_rims_0/.test(node) ? 0.18 : /interior_(silver|grey_metal|black_metal)|steering/.test(node) ? 0.4 : /leather|convertor/.test(node) ? 0.5 : 1,
  material(m) { m.setMetallicFactor(0) },
})

// ---------- LiAZ-677 (modelled with the front at +Z) ----------
const LX = 1.214, LY = 1.46
const lpair = (n, z) => pair(n, z[0], z[1], z[2], z[3]).map(o => ({ ...o, at: [LX, LY, o.at[2]] }))
const LIAZ_DOORS = [[-2.084, -1.794, -1.029, -0.739], [3.617, 3.908, 4.672, 4.963]]
await build({
  src: 'models/liaz_-_677.glb', out: 'public/models/liaz.glb', ground: 0, flip: true, big: /Corpus|BodyDetals/,
  nodes: [
    ...lpair(1, LIAZ_DOORS[0]), ...lpair(2, LIAZ_DOORS[1]),
    { name: 'wheel_FR', at: [1.1, 0.485, -2.785] }, { name: 'wheel_FL', at: [-1.1, 0.485, -2.785] },
    { name: 'wiper_R', at: [0.525, 1.57, -4.91] }, { name: 'wiper_L', at: [-0.525, 1.57, -4.91] },
    { name: 'wheel_RR', at: [1.1, 0.485, 2.485] }, { name: 'wheel_RL', at: [-1.1, 0.485, 2.485] },
  ],
  assign(path, lo, hi) {
    const z = (lo[2] + hi[2]) / 2, x = (lo[0] + hi[0]) / 2
    if (/Wipers/.test(path[0])) return x > 0 ? 'wiper_R' : 'wiper_L'
    if (/Tires|Disk/.test(path[0])) return `wheel_${z < 0 ? 'F' : 'R'}${x > 0 ? 'R' : 'L'}`
    if (/Corpus|BodyDetals|_Glass/.test(path[0]) && lo[0] > 1.17 && hi[0] < 1.245 && lo[1] > 0.41 && hi[1] < 2.52)
      for (const [i, d] of LIAZ_DOORS.entries()) {
        if (lo[2] < d[0] - 0.01 || hi[2] > d[3] + 0.01) continue
        const mid = (d[1] + d[2]) / 2
        // The wide rubber edge in the middle overlaps the centre line a little.
        return z < d[1] ? `door_${i + 1}_a` : z < mid ? `fold_${i + 1}_a` : z < d[2] ? `fold_${i + 1}_b` : `door_${i + 1}_b`
      }
    return 'static'
  },
  ratio: m => /Seats|SWheels|DriverSeat/.test(m) ? 0.3 : /Disk|Under|Engine|Wipers|Pipes/.test(m) ? 0.4 : /BodyDetals/.test(m) ? 0.6 : 1,
  material(m) {
    const keepNormal = /Corpus|BodyDetals|Tires/.test(m.getName())
    if (!keepNormal) m.setNormalTexture(null)
    m.setOcclusionTexture(null).setMetallicRoughnessTexture(null).setMetallicFactor(0).setRoughnessFactor(0.6)
    for (const e of m.listExtensions()) m.setExtension(e.extensionName, null)
  },
})

// ---------- Volkswagen Crafter (front at +Z, about 1M triangles, every door is a node) ----------
const C = 1.32 // to the real length of 7.4 m
const at = (x, y, z) => [-x * C, y * C, -z * C]
const CRAFTER_DROP = new RegExp([
  // cabin details nobody can see from the pavement
  'Speedometer', 'Multimedia', 'Condik', 'WhiteButtons', 'Buttons', 'Regul', 'Voxd', 'Kpp1', 'alarm', 'airbag_83', 'rearview_mirror_112', 'ShifterButtons',
  'doorPanel', 'Door_(chromeShape_5|chromeShape_7)', '_lock_', 'glassPlastic', 'floor_leather', 'Chrome_', 'HeatExchanger', 'hammer', 'i_lights',
  // under the floor, inside the wheels, duplicates of the outer glass
  'bracketBrake', 'brakeDisk', 'suspension', 'Towbar', 'metaltBlackShape_132', 'glassClear', 'parktronic', 'the_hatch', 'hinges', 'amplifier',
  // the variant for 12 seats lies in the same place as the one for 18; the door curtains would slide through the wall
  'seat12', 'sideDoor_curtains', 'sideDoor_lock', 'i_driveDoor', 'i_passengerDoor_(?!black)', 'frontLight_glass1', 'CamShape',
].join('|'))
await build({
  src: 'models/volkswagen_crafter.glb', out: 'public/models/crafter.glb', ground: 0, flip: true, scale: C, big: /none/, byPath: true,
  nodes: [
    { name: 'slide_1', at: at(-0.7, 1.03, 0.36) },
    { name: 'door_front', at: at(-0.75, 1, 1.85) },
    { name: 'door_back_R', at: at(-0.67, 1, -2.63) }, { name: 'door_back_L', at: at(0.67, 1, -2.63) },
    { name: 'wiper_R', at: [0.035, 1.35, -2.94] }, { name: 'wiper_L', at: [-0.72, 1.35, -2.845] },
    { name: 'wheel_FR', at: at(-0.69, 0.26, 2.05) }, { name: 'wheel_FL', at: at(0.69, 0.26, 2.05) },
    { name: 'wheel_RR', at: at(-0.69, 0.26, -1.3) }, { name: 'wheel_RL', at: at(0.69, 0.26, -1.3) },
  ],
  assign(path, lo, hi) {
    const p = path.join('/')
    if (CRAFTER_DROP.test(p)) return null
    if (/SideRightDoorAction/.test(p)) return 'slide_1'
    if (/frontRightDoorAction/.test(p)) return 'door_front'
    if (/backRightDoorAction/.test(p)) return 'door_back_R'
    if (/backLeftDoorAction/.test(p)) return 'door_back_L'
    if (/wheel(Logo)?[_\d]/.test(p)) return `wheel_${lo[2] + hi[2] < 0 ? 'F' : 'R'}${lo[0] + hi[0] > 0 ? 'R' : 'L'}`
    if (inside(lo, hi, [0, 1.3, -3], [0.88, 1.46, -2.68])) return 'wiper_R'
    if (inside(lo, hi, [-0.76, 1.3, -2.92], [0.16, 1.46, -2.8])) return 'wiper_L'
    // No seats on the door side: passengers stand there, in full view.
    if (/Salon_seats/.test(p) && lo[0] > 0.12) return null
    if (Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) < 0.035) return null
    return 'static'
  },
  ratio: (m, path) => m === 'Car_Paint' ? 0.5 : /SideRight/.test(path) ? 0.5 : /plastic_?Black_matteShape_41/i.test(path) ? 0.25 : /Glass|glass/.test(m) ? 0.6 : /tyre|wheel/.test(path) ? 0.12 : 0.1,
  error: (m, path) => m === 'Car_Paint' ? 0.0006 : /SideRight/.test(path) ? 0.001 : /blackplasticShape|wheel/.test(path) ? 0.025 : 0.01,
  bake: m => m.getAlphaMode() === 'OPAQUE' && !m.getBaseColorTexture() && m.getName() !== 'Car_Paint',
  material(m) {
    m.setNormalTexture(null).setOcclusionTexture(null).setMetallicRoughnessTexture(null).setEmissiveTexture(null).setMetallicFactor(0)
    for (const e of m.listExtensions()) m.setExtension(e.extensionName, null)
    m.setRoughnessFactor(m.getName() === 'Car_Paint' ? 0.35 : 0.7)
  },
})

// ---------- KamAZ-6282 (front at +Z; the door leaves are painted on the sheet of the side) ----------
const KX = 1.17, KAMAZ_DOORS = [[-5.49, -4.17], [-0.57, 0.75], [3.6, 4.92]]
const kamazLeaf = (lo, hi) => {
  if (lo[0] < 1.1 || lo[1] < 0.36 || hi[1] > 2.44) return null
  const z = (lo[2] + hi[2]) / 2, n = KAMAZ_DOORS.findIndex(d => z > d[0] && z < d[1])
  return n < 0 ? null : `door_${n + 1}_${z < (KAMAZ_DOORS[n][0] + KAMAZ_DOORS[n][1]) / 2 ? 'a' : 'b'}`
}
await build({
  src: 'models/electrobus.glb', out: 'public/models/kamaz.glb', ground: 0, flip: true, big: /Main_mat|Kamaz6282/,
  nodes: [
    ...KAMAZ_DOORS.flatMap(([a, b], i) => [{ name: `door_${i + 1}_a`, at: [KX, 1.4, a] }, { name: `door_${i + 1}_b`, at: [KX, 1.4, b] }]),
    { name: 'wheel_FR', at: [1, 0.515, -3.16] }, { name: 'wheel_FL', at: [-1, 0.515, -3.16] },
    { name: 'wheel_RR', at: [1, 0.515, 2.61] }, { name: 'wheel_RL', at: [-1, 0.515, 2.61] },
    { name: 'wiper_R', at: [0.95, 1.18, -5.84] }, { name: 'wiper_L', at: [-1, 1.18, -5.84] },
  ],
  planes: [[1, 0.43], [1, 2.38], ...KAMAZ_DOORS.flatMap(([a, b]) => [[2, a], [2, (a + b) / 2], [2, b]])],
  slice: m => /^(Main_mat|white_mat|circles_mat)$/.test(m) && (tri => tri.every(v => v[0] > 1.1)),
  assign(path, lo, hi) {
    const p = path.join('/'), x = (lo[0] + hi[0]) / 2
    if (/wheel_/.test(p)) return `wheel_${lo[2] < 0 ? 'F' : 'R'}${x > 0 ? 'R' : 'L'}`
    if (inside(lo, hi, [-1.1, 1.1, -5.95], [1.1, 1.55, -5.8]) && /details_88/.test(p)) return x > 0 ? 'wiper_R' : 'wiper_L'
    // The sill below the leaves stays.
    if (/main_glass|electrobus|text|circles|logo/.test(p)) return lo[1] > 0.42 && hi[1] < 2.39 ? kamazLeaf(lo, hi) ?? 'static' : 'static'
    if (/int_3/.test(p) && hi[1] - lo[1] > 0.5) return kamazLeaf(lo, hi) ?? 'static'
    return 'static'
  },
  ratio: () => 1,
  material(m) {
    m.setOcclusionTexture(null).setMetallicRoughnessTexture(null).setNormalTexture(null).setMetallicFactor(0).setRoughnessFactor(0.5).setDoubleSided(true)
  },
})
