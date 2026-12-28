import * as THREE from 'three'

export interface Sign {
  /** Middle of the sign in bus space. */
  at: [x: number, y: number, z: number]
  size: [w: number, h: number]
  facing: 'side' | 'front'
  /** Leans back from the vertical, radians. */
  tilt?: number
  /** Follows a rounded front: how far it falls back at one metre from the middle. */
  bend?: number
  look: 'led' | 'plate' | 'yellow' | 'paper'
  /** Both ends of the route, written to the right of the number. */
  ends?: [string, string]
}

const FONT = '"Arial Black", "Roboto Black", Arial, Roboto, sans-serif'

function write(g: CanvasRenderingContext2D, text: string, w: number, h: number, height: number) {
  g.textAlign = 'center'
  g.textBaseline = 'alphabetic'
  g.font = `900 100px ${FONT}`
  const m = g.measureText(text)
  const digits = m.actualBoundingBoxAscent
  const size = Math.min((h * height) / digits, (w * 0.86) / m.width) * 100
  g.font = `900 ${size}px ${FONT}`
  g.fillText(text, w / 2, h / 2 + (digits * size) / 200)
}

function draw(route: string, { look, ends }: Sign, ratio: number): HTMLCanvasElement {
  const c = document.createElement('canvas')
  const h = (c.height = 256), w = (c.width = Math.round(256 * ratio))
  const g = c.getContext('2d')!
  if (look === 'led') {
    // The number is drawn very small first; every pixel of it becomes a lamp.
    const cell = 12, cols = Math.floor(w / cell), rows = Math.floor(h / cell)
    const s = document.createElement('canvas')
    s.width = cols
    s.height = rows
    const sg = s.getContext('2d', { willReadFrequently: true })!
    write(sg, route, cols, rows, 0.78)
    const lamps = sg.getImageData(0, 0, cols, rows).data
    g.fillStyle = '#080a0f'
    g.fillRect(0, 0, w, h)
    g.fillStyle = '#ff8a1c'
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
      if (lamps[(y * cols + x) * 4 + 3] < 110) continue
      g.beginPath()
      g.arc((x + 0.5) * cell, (y + 0.5) * cell, cell * 0.47, 0, 7)
      g.fill()
    }
    return c
  }
  g.fillStyle = look === 'yellow' ? '#ffd21f' : look === 'paper' ? '#c9ced0' : '#ffffff'
  g.fillRect(0, 0, w, h)
  if (look !== 'paper') {
    g.strokeStyle = '#15181c'
    g.lineWidth = 12
    g.strokeRect(6, 6, w - 12, h - 12)
  }
  g.fillStyle = '#15181c'
  if (!ends) write(g, route, w, h, 0.66)
  else {
    const left = h * 1.25
    write(g, route, left, h, 0.62)
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    g.font = 'bold 100px Arial, Roboto, sans-serif'
    const widest = Math.max(...ends.map(t => g.measureText(t).width))
    g.font = `bold ${Math.min(h * 0.38, ((w - left) * 0.94 / widest) * 100)}px Arial, Roboto, sans-serif`
    ends.forEach((t, i) => g.fillText(t, left + (w - left) * 0.49, h * (0.29 + 0.44 * i)))
  }
  return c
}

/** The route number on the bus; `sign` belongs to the body, so it nods together with it. */
export function makeSign(route: string, sign: Sign, aniso: number): THREE.Mesh {
  const [w, h] = sign.size
  const map = new THREE.CanvasTexture(draw(route, sign, w / h))
  map.colorSpace = THREE.SRGBColorSpace
  map.anisotropy = aniso
  const geo = new THREE.PlaneGeometry(w, h, sign.bend ? 12 : 1, 1)
  if (sign.bend) {
    const p = geo.attributes.position
    for (let i = 0; i < p.count; i++) p.setZ(i, -sign.bend * p.getX(i) ** 2)
  }
  const mat = sign.look === 'led'
    ? new THREE.MeshBasicMaterial({ map, toneMapped: false })
    : new THREE.MeshLambertMaterial({ map })
  const m = new THREE.Mesh(geo, mat)
  m.position.set(...sign.at)
  m.rotation.set(-(sign.tilt ?? 0), sign.facing === 'side' ? Math.PI / 2 : Math.PI, 0, 'YXZ')
  m.renderOrder = 3 // after the glass, which it covers
  return m
}
