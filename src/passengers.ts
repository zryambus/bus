import * as THREE from 'three'
import { Character, KINDS, type Kind } from './characters'
import { Conductor } from './conductor'
import type { Bus, Door } from './bus'
import type { Sound } from './sound'

const WALK = 1.35
const PAVEMENT_Y = 0.15
const FACE_CAMERA = Math.PI / 2

interface Point { x: number; z: number; on?: 'gate' | 'passed' | 'gone' | 'arrived' }
type Mode = 'waiting' | 'riding' | 'leaving'

class Passenger {
  readonly char: Character
  mode: Mode = 'waiting'
  route: Point[] = []
  door: Door | null = null
  committed = false
  spot = -1
  stops = 0
  wantsOut = false
  yaw = FACE_CAMERA
  stepDist = 0
  constructor(kind: Kind) {
    this.char = new Character(kind)
    this.char.root.userData.character = this.char
  }
  get pos() { return this.char.root.position }
}

const pick = <T>(a: T[]) => a[Math.floor(Math.random() * a.length)]

export class Passengers {
  private all: Passenger[] = []
  private claims = new Map<Door, Passenger>()
  private readonly conductor?: Conductor

  constructor(private bus: Bus, private sound: Sound) {
    this.conductor = Conductor.create(bus)
  }

  private get capacity() { return this.bus.spots.length - (this.conductor ? 1 : 0) }

  /** Puts new people at a stop, before it comes into view. */
  populate(stop: THREE.Group) {
    for (const p of this.all.filter(p => p.char.root.parent === stop)) this.remove(p)
    const used = new Set(this.all.map(p => p.char.kind))
    const n = 2 + Math.floor(Math.random() * 3)
    for (let i = 0; i < n; i++) {
      const free = KINDS.filter(k => !used.has(k))
      const kind = pick(free.length ? free : KINDS)
      used.add(kind)
      const p = new Passenger(kind)
      p.pos.set(2.9 + Math.random() * 0.7, PAVEMENT_Y, -4.2 + i * 2.1 + Math.random() * 0.6)
      p.yaw = FACE_CAMERA + (Math.random() - 0.5) * 0.8
      p.char.root.rotation.y = p.yaw
      stop.add(p.char.root)
      this.all.push(p)
    }
  }

  onArrive() {
    const riders = this.all.filter(p => p.mode === 'riding')
    for (const p of riders) p.stops++
    const old = riders.filter(p => p.stops > 0).sort((a, b) => b.stops - a.stops)
    const n = Math.min(old.length, Math.max(riders.length - (this.capacity - 3), 1 + Math.floor(Math.random() * 3)))
    for (let i = 0; i < n; i++) old[i].wantsOut = true
  }

  onDepart(stop: THREE.Group) {
    for (const p of this.all) if (p.char.root.parent === stop && p.mode !== 'riding') p.char.wave()
  }

  /** Nobody left who wants in or out. */
  get settled() {
    const full = this.all.filter(p => p.mode === 'riding').length >= this.capacity
    return !this.all.some(p => p.wantsOut || p.route.length > 0 && p.mode !== 'leaving' || p.mode === 'waiting' && !full && p.char.root.parent!.position.z === 0)
  }

  update(dt: number, stopped: boolean, stop: THREE.Group, winter: boolean) {
    const taken = new Set<number>()
    for (const p of this.all) if (p.spot >= 0) taken.add(p.spot)
    if (stopped) {
      for (const p of this.all) if (p.wantsOut && !p.door) this.sendOut(p)
      for (const p of this.all) if (p.mode === 'waiting' && !p.door && p.char.root.parent === stop) this.sendIn(p, taken)
    }
    let boarding = this.bus.doors.some(d => d.main && (d.wantOpen || d.pos > 0))
    let passing = false
    for (const p of [...this.all]) {
      this.move(p, dt, stop, winter)
      if (this.conductor && p.mode === 'riding' && p.route.length) {
        boarding = true
        if (Math.abs(p.pos.z - this.conductor.cat.root.position.z) < 0.68) passing = true
      }
    }
    this.conductor?.update(dt, winter, taken, boarding, passing)
    for (const d of this.bus.doors) d.blocked = this.claims.get(d)?.committed ?? false
  }

  private freeDoor(z: number): Door | null {
    let best: Door | null = null
    for (const d of this.bus.doors)
      if (d.main && d.isOpen && !this.claims.has(d) && (!best || Math.abs(d.z - z) < Math.abs(best.z - z))) best = d
    return best
  }

  private sendOut(p: Passenger) {
    const d = this.freeDoor(p.pos.z)
    if (!d) return
    this.claim(p, d)
    const away = p.pos.z + (Math.random() - 0.5) * 4 < 0 ? -1 : 1
    p.route = [
      { x: this.bus.aisle, z: d.pass }, { x: 0.45, z: d.pass, on: 'gate' }, { x: 2.35, z: d.pass, on: 'passed' },
      { x: 4.2 + Math.random(), z: d.z + away * 1.5 }, { x: 5 + Math.random(), z: away * 24, on: 'gone' },
    ]
  }

  private sendIn(p: Passenger, taken: Set<number>) {
    const d = this.freeDoor(p.pos.z)
    if (!d) return
    const spot = this.conductor?.passengerSpot(taken) ?? this.bus.spots.findIndex((_, i) => !taken.has(i))
    if (spot < 0) return
    taken.add(spot)
    this.claim(p, d)
    p.spot = spot
    p.route = [
      { x: 2.35, z: d.pass, on: 'gate' }, { x: 0.45, z: d.pass, on: 'passed' },
      { x: this.bus.aisle, z: d.pass }, { x: this.bus.aisle, z: this.bus.spots[spot], on: 'arrived' },
    ]
  }

  private claim(p: Passenger, d: Door) {
    p.door = d
    this.claims.set(d, p)
  }

  private release(p: Passenger) {
    if (p.door) this.claims.delete(p.door)
    p.door = null
    p.committed = false
  }

  private move(p: Passenger, dt: number, stop: THREE.Group, winter: boolean) {
    // The door was shut before this one reached it: step back and wait.
    if (p.door && !p.committed && !p.door.wantOpen) {
      this.release(p)
      if (p.mode === 'waiting') {
        p.route = []
        p.spot = -1
        p.yaw = FACE_CAMERA
      } else p.route = [{ x: this.bus.aisle, z: this.bus.spots[p.spot], on: 'arrived' }]
    }
    const to = p.route[0]
    let moving = false
    if (to) {
      const dx = to.x - p.pos.x, dz = to.z - p.pos.z, dist = Math.hypot(dx, dz), step = WALK * dt
      if (dist > 1e-3) p.yaw = Math.atan2(dx, dz)
      if (dist <= step) {
        p.pos.x = to.x
        p.pos.z = to.z
        p.route.shift()
        this.reached(p, to, stop)
      } else {
        p.pos.x += (dx / dist) * step
        p.pos.z += (dz / dist) * step
      }
      moving = true
      p.stepDist += step
      if (p.stepDist > 0.55) {
        p.stepDist = 0
        if (p.door) this.sound.step()
      }
    }
    p.pos.y = this.bus.heightAt(p.pos.x)
    const r = p.char.root.rotation
    const diff = Math.atan2(Math.sin(p.yaw - r.y), Math.cos(p.yaw - r.y))
    r.y += diff * Math.min(1, dt * 9)
    p.char.update(dt, moving, winter)
  }

  private reached(p: Passenger, at: Point, stop: THREE.Group) {
    if (at.on === 'gate') p.committed = true
    else if (at.on === 'passed') {
      this.release(p)
      // Both parents are at the origin while the bus stands, so local coordinates stay the same.
      if (p.mode === 'waiting') {
        p.mode = 'riding'
        p.stops = 0
        this.bus.body.add(p.char.root)
      } else {
        p.mode = 'leaving'
        p.wantsOut = false
        p.spot = -1
        stop.add(p.char.root)
        p.char.wave()
        this.sound.hello()
      }
    } else if (at.on === 'arrived') p.yaw = FACE_CAMERA + (Math.random() - 0.5) * 0.6
    else if (at.on === 'gone') this.remove(p)
  }

  private remove(p: Passenger) {
    this.release(p)
    p.char.root.removeFromParent()
    p.char.dispose()
    this.all = this.all.filter(o => o !== p)
  }

  /** Everybody goes: the bus is being changed. */
  clear() {
    this.conductor?.cat.dispose()
    for (const p of [...this.all]) this.remove(p)
  }

  get roots() {
    const roots = this.all.map(p => p.char.root)
    if (this.conductor) roots.push(this.conductor.cat.root)
    return roots
  }

  greet(o: THREE.Object3D | null) {
    while (o && !o.userData.character) o = o.parent
    if (!o) return
    ;(o.userData.character as Character).wave()
    this.sound.hello()
  }
}
