import * as THREE from 'three'

const COUNT = 2400
const HEIGHT = 12, DEPTH = 48

function flakeTexture() {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 32
  const ctx = canvas.getContext('2d')!
  const gradient = ctx.createRadialGradient(16, 16, 0, 16, 16, 16)
  gradient.addColorStop(0, 'white')
  gradient.addColorStop(0.55, '#ffffffe6')
  gradient.addColorStop(1, '#ffffff00')
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, 32, 32)
  return new THREE.CanvasTexture(canvas)
}

/** Recycle a single cloud of flakes as the street moves past the bus. */
export class Snowfall extends THREE.Points {
  private positions = new THREE.BufferAttribute(new Float32Array(COUNT * 3), 3).setUsage(THREE.DynamicDrawUsage)
  private flakes = Array.from({ length: COUNT }, () => ({
    x: Math.random() * 36 - 19,
    y: Math.random() * HEIGHT,
    z: Math.random() * DEPTH,
    speed: 0.8 + Math.random() * 0.9,
  }))
  private time = 0

  constructor() {
    super(new THREE.BufferGeometry(), new THREE.PointsMaterial({
      map: flakeTexture(), size: 0.17, transparent: true, depthWrite: false, toneMapped: false,
    }))
    this.geometry.setAttribute('position', this.positions)
    this.frustumCulled = false
  }

  update(dt: number, travel: number, camera: THREE.Vector3) {
    this.time += dt
    const offset = THREE.MathUtils.euclideanModulo(travel, DEPTH)
    let count = 0
    for (const f of this.flakes) {
      f.y -= dt * f.speed
      if (f.y < 0) f.y += HEIGHT
      const x = f.x + 0.4 * Math.sin(this.time * f.speed + f.z)
      const z = (f.z + offset) % DEPTH - DEPTH / 2
      // Leave the cabin and the space immediately in front of the lens clear.
      if (Math.abs(x) < 1.35 && Math.abs(z) < 6.2 && f.y < 3.4) continue
      if ((x - camera.x) ** 2 + (f.y - camera.y) ** 2 + (z - camera.z) ** 2 < 4) continue
      this.positions.setXYZ(count++, x, f.y, z)
    }
    this.geometry.setDrawRange(0, count)
    this.positions.needsUpdate = true
  }
}
