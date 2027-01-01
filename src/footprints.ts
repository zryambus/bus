import * as THREE from 'three'

const LIMIT = 10
type Print = { x: number; z: number; angle: number }
type Trail = { x: number; z: number; side: number; size: number; prints: Print[] }

/** Positions along the route stay fixed as the scenery moves past the bus. */
export class Footprints extends THREE.Group {
  private trails = new Map<THREE.Object3D, Trail>()
  private geometry = new THREE.CircleGeometry(1, 12).rotateX(-Math.PI / 2)
  private material = new THREE.MeshBasicMaterial({ color: 0xa0b5c5, polygonOffset: true, polygonOffsetFactor: -1 })
  private batch?: THREE.InstancedMesh
  private foot = new THREE.Object3D()
  private positionScratch = new THREE.Vector3()

  reset() {
    this.trails.clear()
    if (this.batch) this.batch.count = 0
  }

  update(roots: THREE.Object3D[], travel: number) {
    const active = new Set(roots)
    for (const root of this.trails.keys()) {
      if (!active.has(root)) this.trails.delete(root)
    }
    const capacity = roots.length * LIMIT
    if (!capacity) {
      this.reset()
      return
    }
    if (!this.batch || this.batch.instanceMatrix.count < capacity) {
      this.batch?.removeFromParent()
      this.batch?.dispose()
      this.batch = new THREE.InstancedMesh(this.geometry, this.material, capacity)
      this.batch.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
      this.batch.frustumCulled = false
      this.add(this.batch)
    }

    let count = 0
    for (const root of roots) {
      const pos = root.getWorldPosition(this.positionScratch)
      const x = pos.x, z = pos.z - travel
      let trail = this.trails.get(root)
      if (!trail) {
        const size = root.getWorldScale(this.positionScratch).x
        trail = { x, z, side: 1, size, prints: [] }
        this.trails.set(root, trail)
      }
      const dx = x - trail.x, dz = z - trail.z
      const distance = Math.hypot(dx, dz)
      const step = 0.39 * trail.size
      if (distance > 2) {
        // The endless street recycled this pedestrian beyond the opposite horizon.
        trail.prints.length = 0
        trail.x = x
        trail.z = z
      } else if (distance >= step) {
        const ux = dx / distance, uz = dz / distance
        for (let walked = step; walked <= distance; walked += step) {
          trail.x += ux * step
          trail.z += uz * step
          const offset = trail.side * 0.09 * trail.size
          const footX = trail.x + uz * offset
          trail.side *= -1
          if ((footX > 2.03 && footX < 8.92) || (footX > -12.92 && footX < -9.28)) {
            if (trail.prints.length === LIMIT) trail.prints.shift()
            trail.prints.push({ x: footX, z: trail.z - ux * offset, angle: Math.atan2(ux, uz) })
          }
        }
      }
      this.foot.scale.set(0.062 * trail.size, 1, 0.12 * trail.size)
      for (const print of trail.prints) {
        this.foot.position.set(print.x, 0.155, print.z + travel)
        this.foot.rotation.y = print.angle
        this.foot.updateMatrix()
        this.batch.setMatrixAt(count++, this.foot.matrix)
      }
    }
    this.batch.count = count
    this.batch.instanceMatrix.needsUpdate = true
  }
}
