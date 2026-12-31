import * as THREE from 'three'
import { Character } from './characters'
import type { Bus, BusId } from './bus'

const SCALE: Record<BusId, number | null> = { roaz: 1.27, ziu: 1.24, liaz: 1.13, kamaz: 1.36, crafter: null }

export class Conductor {
  readonly cat = new Character('cat', 'conductor')
  // Passenger places are listed in boarding priority, not in walking order.
  private readonly order: number[]
  private index = 0
  private direction = 1
  private pause = 1.5

  static create(bus: Bus) {
    const scale = SCALE[bus.id]
    return scale === null ? undefined : new Conductor(bus, scale)
  }

  private constructor(private bus: Bus, scale: number) {
    this.order = bus.spots.map((_, i) => i).sort((a, b) => bus.spots[a] - bus.spots[b])
    const root = this.cat.root
    root.userData.character = this.cat
    root.scale.setScalar(scale)
    const z = bus.spots[this.spot]
    root.position.set(bus.aisle, bus.aisleHeight(z), z)
    root.rotation.y = Math.PI / 2
    bus.body.add(root)
  }

  private get spot() { return this.order[this.index] }

  private neighbor(taken: Set<number>, direction: number) {
    const spot = this.order[this.index + direction]
    return taken.has(spot) ? undefined : spot
  }

  /** Keep a pair of adjacent places free when possible, without reducing capacity. */
  passengerSpot(taken: Set<number>) {
    const next = this.neighbor(taken, this.direction) ?? this.neighbor(taken, -this.direction)
    const free = this.bus.spots.findIndex((_, i) => !taken.has(i) && i !== this.spot && i !== next)
    if (free >= 0) return free
    return next ?? (taken.has(this.spot) ? -1 : this.spot)
  }

  update(dt: number, winter: boolean, taken: Set<number>, boarding: boolean, passing = false) {
    const { position, rotation } = this.cat.root
    const { spots, aisle } = this.bus
    const occupied = taken.has(this.spot)
    // Opening the doors alone must not push the conductor into the seats.
    const lane = passing || occupied ? aisle - 0.55 : aisle
    position.x = THREE.MathUtils.damp(position.x, lane, 9, dt)

    const atSpot = Math.abs(position.z - spots[this.spot]) < 0.001
    if (!boarding && (atSpot || occupied)) {
      this.pause = Math.max(0, this.pause - dt)
      if (!this.pause && this.neighbor(taken, this.direction) !== undefined) {
        this.index += this.direction
      } else if (!this.pause && this.neighbor(taken, -this.direction) !== undefined) {
        this.direction *= -1
        this.pause = 3 + Math.random() * 4
      }
    }

    const delta = spots[this.spot] - position.z
    const moving = !taken.has(this.spot) && Math.abs(delta) > 0.001
    const yaw = moving ? (delta > 0 ? 0 : Math.PI) : Math.PI / 2
    rotation.y = THREE.MathUtils.damp(rotation.y, yaw, 8, dt)
    this.cat.head.rotation.y = THREE.MathUtils.damp(this.cat.head.rotation.y, moving ? Math.sign(delta) * 0.45 : 0, 6, dt)
    if (moving) {
      const step = (boarding ? 1.4 : 0.93) * dt
      position.z += THREE.MathUtils.clamp(delta, -step, step)
    }
    position.y = this.bus.aisleHeight(position.z)
    this.cat.update(dt, moving, winter)
  }
}
