import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { cabinNight } from './cabin-light'
import { Bus, routeOf, type BusId, type Door } from './bus'
import { CrossingView } from './crossing'
import { Passengers } from './passengers'
import { Sound } from './sound'
import { CROSSWALK_AT, STOP_GAP, StopView, THEMES, World } from './world'

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const canvas = $<HTMLCanvasElement>('view')
const ui = { controls: $('controls'), doors: $('doors'), go: $('go'), horn: $('horn'), mute: $('mute'), home: $('home'), start: $('start'),
  dash: $('dash'), wipers: $('wipers'), head: $('head'), blink: $('blink'), cabin: $('cabin'), winter: $('winter') }

// ---------- scene ----------
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' })
renderer.shadowMap.enabled = true
renderer.toneMapping = THREE.ACESFilmicToneMapping
renderer.toneMappingExposure = 1.1
const scene = new THREE.Scene()
const SKY = 0xbfe3f7
scene.background = new THREE.Color(SKY)
scene.fog = new THREE.Fog(SKY, 45, 95)
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture
scene.environmentIntensity = 0.45
const ambient = new THREE.HemisphereLight(0xdcefff, 0x8a8272, 1.1)
scene.add(ambient)
const sun = new THREE.DirectionalLight(0xfff1d8, 2.6)
sun.position.set(14, 18, -9)
sun.castShadow = true
sun.shadow.mapSize.set(2048, 2048)
Object.assign(sun.shadow.camera, { left: -13, right: 13, top: 10, bottom: -10, near: 5, far: 45 })
sun.shadow.normalBias = 0.03
sun.shadow.bias = -0.0004
scene.add(sun)

const camera = new THREE.PerspectiveCamera(30, 1, 0.5, 160)
let pixelRatio = Math.min(devicePixelRatio, 2)
let bus: Bus | undefined
let people: Passengers
let face = 0 // 1: the camera stands before the bus and shows the windscreen
let faceFor = 0 // and stays there for so many seconds
let look = 0 // 0: the doors are in view, 1: moved forward to show the crosswalk
function resize() {
  const w = innerWidth, h = innerHeight
  renderer.setPixelRatio(pixelRatio)
  renderer.setSize(w, h, false)
  camera.aspect = w / h
  aim()
}
function aim() {
  const w = innerWidth, h = innerHeight
  const portrait = w < h
  // Landscape shows the whole bus; portrait shows its front half with two doors.
  const view = bus?.view ?? { span: 16.8, z: -1, ahead: 4 }
  const span = portrait ? 7.4 : view.span
  const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))
  const dist = Math.max(span / 2 / (tan * camera.aspect), portrait ? 0 : 6.2 / 2 / tan) + 1.3
  const z = (portrait ? bus?.portraitZ ?? -4.3 : view.z) - (portrait ? 4 : view.ahead) * THREE.MathUtils.smoothstep(look, 0, 1)
  camera.position.set(dist * 0.95, 2.2 + dist * 0.11, z - dist * 0.2)
  const target = new THREE.Vector3(0, portrait ? 1.1 : 1.0, z)
  if (face > 0 && bus) {
    const k = THREE.MathUtils.smoothstep(face, 0, 1), far = portrait ? 1.75 : 1
    camera.position.lerp(new THREE.Vector3(0.9 * far, 2.2, bus.front - 7.4 * far), k)
    target.lerp(new THREE.Vector3(0, portrait ? 1.2 : 1.45, bus.front), k)
  }
  camera.lookAt(target)
  camera.updateProjectionMatrix()
}
addEventListener('resize', resize)
resize()

// ---------- game ----------
const sound = new Sound()
const world = new World()
scene.add(world.group)
const stops = [new StopView(), new StopView()]
for (const s of stops) scene.add(s.group)
const crossing = new CrossingView()
scene.add(crossing.group)

const ACCEL = 1.9, BRAKE = 2.1, VMAX = 10.5
// 'crossing': waiting at the crosswalk
let phase: 'driving' | 'crossing' | 'stopped' | 'leaving' = 'driving'
/** The front of the bus stops this far before the middle of the crosswalk. */
const CROSSWALK_GAP = 3.9
let crosswalk = -1000 // out of sight: position of the crosswalk
let crossed = true        // no crosswalk left before the next stop
let kind: 'light' | 'zebra' = 'light'
let wait = 0              // time at the crosswalk, then time since it became clear
let free = false          // the crosswalk is clear and the bus may go
let tick = 0
let stopIndex = 0
let travel = -28
let speed = 7
let started = false
let announced = false
const themeOrder = [...THEMES].sort(() => Math.random() - 0.5)
const theme = (i: number) => themeOrder[i % themeOrder.length]
const view = (i: number) => stops[i % 2]

function prepareStop(i: number) {
  view(i).setTheme(theme(i))
  view(i).group.userData.index = i
  people.populate(view(i).group)
}

function prepareCrossing(afterStop: number) {
  crosswalk = afterStop * STOP_GAP + CROSSWALK_AT
  crossed = free = false
  kind = afterStop % 2 ? 'zebra' : 'light'
  crossing.setup(kind, afterStop)
}

const anyOpen = () => !!bus && bus.doors.some(d => d.wantOpen)
const mainDoors = () => bus!.doors.filter(d => d.main)

function setDoors(doors: Door[], open: boolean) {
  if (!doors.some(d => d.wantOpen !== open)) return
  for (const d of doors) d.wantOpen = open
  if (open) sound.doorOpen()
  else {
    sound.doorChime()
    sound.doorClose()
  }
}

function shake(b: HTMLElement) {
  b.classList.remove('shake')
  void b.offsetWidth
  b.classList.add('shake')
  setTimeout(() => b.classList.remove('shake'), 360)
}

function pressDoors(doors: Door[], open = !doors.some(d => d.wantOpen)) {
  faceFor = 0 // back to the doors
  if (phase === 'driving' || phase === 'crossing') {
    sound.nope()
    return shake(ui.doors)
  }
  phase = 'stopped' // reaching for the doors cancels the departure
  setDoors(doors, open)
  if (!open && !anyOpen()) sound.say('Осторожно, двери закрываются')
}

function pressGo() {
  faceFor = 0
  if (phase === 'driving') {
    sound.nope()
    return shake(ui.go)
  }
  if (phase === 'crossing') {
    if (!free) return pressHorn() // too early: a cheerful toot, nobody is ever run over
    crossed = true
    phase = 'driving'
    return sound.brakeHiss()
  }
  if (phase === 'leaving') return
  phase = 'leaving'
  if (anyOpen()) {
    setDoors(bus!.doors, false)
    sound.say('Осторожно, двери закрываются')
  }
}

function pressHorn() {
  sound.horn()
  if (phase === 'crossing') crossing.waveAll()
}

function pressWipers() {
  bus!.gear.startWipers()
  sound.click()
  sound.splash()
  faceFor = 4.2
}

const crosswalkStop = () => crosswalk - CROSSWALK_GAP + bus!.front

function updateCrossing(dt: number) {
  const left = crosswalkStop() - travel
  if (!crossed && phase === 'driving' && kind === 'light') crossing.setLight(left < 5 ? 'red' : left < 16 ? 'yellow' : 'green')
  if (phase === 'crossing') {
    wait += dt
    if (!crossing.clear) {
      if (wait > 0.7) crossing.start()
      if (crossing.walking && (tick -= dt) < 0) {
        tick = 0.55
        if (kind === 'light') sound.tick()
        else sound.step()
      }
      if (!crossing.clear) wait = Math.min(wait, 1)
    } else if (!free) {
      if (kind === 'light' && wait < 2) crossing.setLight('redyellow')
      else {
        if (kind === 'light') crossing.setLight('green')
        free = true
        sound.allClear()
      }
    }
  }
  crossing.update(dt, world.winter)
  crossing.group.position.z = travel - crosswalk
  crossing.group.visible = Math.abs(travel - crosswalk) < 90
  // Look ahead while the crosswalk matters, return once the bus is past it.
  const want = !crossed && left < 14 ? 1 : 0
  if (look !== want) {
    look = want ? Math.min(1, look + dt / 1.8) : Math.max(0, look - dt / 2.5)
    aim()
  }
}

const HALF_CYCLE = 300, TWILIGHT = 50
const daySky = new THREE.Color(SKY), duskSky = new THREE.Color(0xcc8d86), nightSky = new THREE.Color(0x101c35)
const daylight = sun.color.clone(), sunset = new THREE.Color(0xffaa72), moonlight = new THREE.Color(0x9bb7ed)
let playTime = 0, night = 0

function updateDaylight(elapsed: number) {
  playTime += elapsed
  if (playTime < HALF_CYCLE) return
  const sinceDusk = (playTime - HALF_CYCLE) % (2 * HALF_CYCLE)
  const transition = THREE.MathUtils.smoothstep(sinceDusk % HALF_CYCLE, 0, TWILIGHT)
  const darkness = sinceDusk < HALF_CYCLE ? transition : 1 - transition
  if (night === darkness) return
  night = darkness
  cabinNight.value = night
  const sky = scene.background as THREE.Color
  if (night < 0.5) {
    sky.lerpColors(daySky, duskSky, night * 2)
    sun.color.lerpColors(daylight, sunset, night * 2)
  } else {
    sky.lerpColors(duskSky, nightSky, night * 2 - 1)
    sun.color.lerpColors(sunset, moonlight, night * 2 - 1)
  }
  scene.fog!.color.copy(sky)
  sun.intensity = THREE.MathUtils.lerp(2.6, 0.11, night)
  ambient.intensity = THREE.MathUtils.lerp(1.1, 0.09, night)
  scene.environmentIntensity = THREE.MathUtils.lerp(0.45, 0.018, night)
  world.setNight(night)
}

function step(dt: number, elapsed = dt) {
  if (!bus) return
  updateDaylight(elapsed)
  let accel = 0
  if (phase === 'leaving' && bus.doors.every(d => d.isClosed)) {
    people.onDepart(view(stopIndex).group)
    prepareCrossing(stopIndex)
    stopIndex++
    prepareStop(stopIndex)
    phase = 'driving'
    announced = false
    sound.brakeHiss()
  }
  if (phase === 'driving' && started) {
    const target = crossed ? stopIndex * STOP_GAP : crosswalkStop()
    const left = target - travel
    const next = Math.min(speed + ACCEL * dt, VMAX, Math.max(0.12, Math.sqrt(2 * BRAKE * Math.max(0, left))))
    accel = (next - speed) / dt
    speed = next
    if (crossed && left < 24 && !announced) {
      announced = true
      sound.stopChime()
      sound.say(`Остановка. ${theme(stopIndex).name}`)
    }
    if (left <= speed * dt || left < 0.01) {
      travel = target
      speed = 0
      sound.brakeHiss()
      if (crossed) {
        phase = 'stopped'
        people.onArrive()
      } else {
        phase = 'crossing'
        wait = tick = 0
      }
    } else travel += speed * dt
  }
  for (const s of stops) s.group.position.z = travel - (s.group.userData.index ?? 0) * STOP_GAP
  updateCrossing(dt)
  const yieldAtZebra = kind === 'zebra' && crosswalkStop() - travel < 16
  const stopTraffic = !crossed && !free && (crossing.stopsTraffic || yieldAtZebra)
  world.update(dt, travel, camera.position, stopTraffic ? crosswalk : undefined)
  bus.update(dt, speed, accel)
  people.update(dt, phase === 'stopped' || phase === 'leaving', view(stopIndex).group, world.winter)
  if (world.winter) world.updateFootprints(travel, [...crossing.roots, ...people.roots])
  sound.setEngine(speed / VMAX)
  faceFor = Math.max(0, faceFor - dt)
  if (face !== (faceFor > 0 ? 1 : 0)) {
    face = THREE.MathUtils.clamp(face + (faceFor > 0 ? dt / 0.9 : -dt / 1.1), 0, 1)
    aim()
  }
}

function updateUi() {
  if (!bus) return
  const stopped = phase === 'stopped', open = mainDoors().some(d => d.wantOpen), settled = people.settled
  const gear = bus.gear
  ui.wipers.classList.toggle('on', gear.wiping)
  ui.head.classList.toggle('on', gear.head)
  ui.blink.classList.toggle('on', gear.blinking)
  ui.blink.classList.toggle('lit', gear.blinkLit)
  ui.cabin.classList.toggle('on', gear.cabin)
  ui.doors.classList.toggle('open', open)
  ui.doors.classList.toggle('dim', phase === 'driving' || phase === 'crossing')
  ui.go.classList.toggle('dim', phase !== 'stopped' && !(phase === 'crossing' && free))
  ui.doors.classList.toggle('pulse', stopped && (open ? settled : !settled))
  ui.go.classList.toggle('pulse', (stopped && !open && settled) || (phase === 'crossing' && free))
}

// ---------- input ----------
function button(b: HTMLElement, act: () => void) {
  b.addEventListener('pointerdown', e => {
    e.preventDefault()
    sound.unlock()
    b.classList.add('down')
    act()
  })
  for (const n of ['pointerup', 'pointercancel', 'pointerleave']) b.addEventListener(n, () => b.classList.remove('down'))
  // Keyboard and assistive activation; pointer clicks have detail > 0.
  b.addEventListener('click', e => { if (e.detail === 0) { sound.unlock(); act() } })
}
button(ui.doors, () => pressDoors(mainDoors()))
button(ui.go, pressGo)
button(ui.horn, pressHorn)
button(ui.home, showPicker)
button(ui.winter, () => {
  world.setWinter(!world.winter)
  ui.winter.setAttribute('aria-pressed', String(world.winter))
  sound.click()
})
button(ui.wipers, pressWipers)
button(ui.head, () => { bus!.gear.head = !bus!.gear.head; sound.click() })
button(ui.blink, () => { bus!.gear.toggleBlinkers(); sound.click() })
button(ui.cabin, () => { bus!.gear.cabin = !bus!.gear.cabin; sound.click() })

const ray = new THREE.Raycaster()
canvas.addEventListener('pointerdown', e => {
  if (!started || !bus) return
  sound.unlock()
  ray.setFromCamera(new THREE.Vector2((e.clientX / innerWidth) * 2 - 1, 1 - (e.clientY / innerHeight) * 2), camera)
  const walker = ray.intersectObjects(crossing.roots, true)[0]
  if (walker && crossing.greet(walker.object)) return sound.hello()
  const who = ray.intersectObjects(people.roots, true)[0]
  // People outside are in front of the doors; people inside are reached through the glass only away from doors.
  const door = bus.doors.map(d => ({ d, hit: ray.intersectObject(d.hit)[0] })).filter(o => o.hit).sort((a, b) => a.hit.distance - b.hit.distance)[0]
  if (who && (!door || who.distance < door.hit.distance)) people.greet(who.object)
  else if (door) pressDoors([door.d])
  else if (ray.intersectObject(bus.hit)[0]) pressHorn()
})

let muted = false, hold = 0
ui.mute.addEventListener('pointerdown', () => {
  hold = window.setTimeout(() => {
    muted = !muted
    sound.setMuted(muted)
    ui.mute.textContent = muted ? '🔇' : '🔊'
  }, 700)
})
for (const n of ['pointerup', 'pointercancel', 'pointerleave']) ui.mute.addEventListener(n, () => clearTimeout(hold))
for (const n of ['contextmenu', 'gesturestart', 'dblclick']) document.addEventListener(n, e => e.preventDefault())

async function keepAwake() {
  try { await navigator.wakeLock?.request('screen') } catch { /* not supported or not allowed */ }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && started) void keepAwake() })

// ---------- choosing a bus ----------
function showPicker() {
  started = false // the game stands still behind the picker
  speed = 0
  sound.setEngine(0)
  ui.start.hidden = false
  ui.controls.hidden = ui.dash.hidden = ui.mute.hidden = ui.home.hidden = ui.winter.hidden = true
}

function play() {
  last = performance.now()
  started = true
  ui.start.hidden = true
  ui.controls.hidden = ui.dash.hidden = ui.mute.hidden = ui.home.hidden = ui.winter.hidden = false
  void keepAwake()
}

/** Puts another bus on the road, a little before the next stop. */
function replaceBus(next: Bus) {
  people?.clear()
  bus?.dispose()
  bus = next
  scene.add(bus.root)
  people = new Passengers(bus, sound)
  phase = 'driving'
  crossed = true
  announced = false
  crosswalk = -1000
  look = face = faceFor = 0
  bus.gear.onBlink = lit => sound.blink(lit)
  bus.gear.onSwish = up => sound.swish(up)
  travel = stopIndex * STOP_GAP - 28
  prepareStop(stopIndex)
  resize()
}

let loading = false
async function choose(card: HTMLElement) {
  if (loading) return
  const id = card.dataset.bus as BusId
  sound.unlock()
  sound.setVehicle(id)
  if (bus?.id !== id) {
    loading = true
    card.classList.add('loading')
    try {
      replaceBus(await Bus.load(id, Math.min(8, renderer.capabilities.getMaxAnisotropy())))
      speed = 7
    } catch (e) {
      console.error(e) // the cards stay: touching one again is another try
      return
    } finally {
      loading = false
      card.classList.remove('loading')
    }
  }
  play()
}
const fullscreen = $('fullscreen')
const fullscreenHint = $('fullscreen-hint')
const touchInput = matchMedia('(any-pointer: coarse)')
const standalone = matchMedia('(display-mode: standalone)')
const installedFullscreen = matchMedia('(display-mode: fullscreen)')
const root = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => void }
const fullscreenDocument = document as Document & {
  webkitFullscreenElement?: Element
  webkitExitFullscreen?: () => void
}

function fullscreenActive() {
  return Boolean(document.fullscreenElement || fullscreenDocument.webkitFullscreenElement)
}

function updateFullscreen() {
  const active = fullscreenActive()
  fullscreen.hidden = !touchInput.matches || (!active && (standalone.matches || installedFullscreen.matches))
  fullscreen.classList.toggle('active', active)
  fullscreen.title = active ? 'Выйти из полного экрана' : 'На весь экран'
  fullscreen.setAttribute('aria-label', fullscreen.title)
  fullscreenHint.hidden = true
}

fullscreen.addEventListener('click', async () => {
  if (!fullscreenHint.hidden) {
    fullscreenHint.hidden = true
    return
  }
  try {
    if (fullscreenActive()) {
      if (document.exitFullscreen) await document.exitFullscreen()
      else fullscreenDocument.webkitExitFullscreen?.()
    } else {
      if (document.fullscreenEnabled) await root.requestFullscreen({ navigationUI: 'hide' })
      else if (root.webkitRequestFullscreen) await root.webkitRequestFullscreen()
      else {
        fullscreenHint.textContent = 'Для игры без вкладок добавьте игру на экран «Домой» через меню браузера и откройте её с иконки.'
        fullscreenHint.hidden = false
        return
      }
      try {
        await (screen.orientation as unknown as { lock(o: string): Promise<void> }).lock('landscape')
      } catch { /* orientation lock is optional */ }
    }
  } catch {
    fullscreenHint.textContent = 'Браузер заблокировал переключение полного экрана.'
    fullscreenHint.hidden = false
  }
})
document.addEventListener('pointerdown', e => {
  if (!fullscreen.contains(e.target as Node)) fullscreenHint.hidden = true
})
for (const event of ['fullscreenchange', 'webkitfullscreenchange']) document.addEventListener(event, updateFullscreen)
for (const query of [touchInput, standalone, installedFullscreen]) query.addEventListener('change', updateFullscreen)
updateFullscreen()

for (const card of ui.start.querySelectorAll<HTMLElement>('[data-bus]')) {
  card.querySelector('.route')!.textContent = routeOf(card.dataset.bus as BusId)
  card.addEventListener('click', () => void choose(card))
}

// ---------- loop ----------
let last = 0, slow = 0
document.addEventListener('visibilitychange', () => { last = performance.now() })
function frame(now: number) {
  const raw = (now - last) / 1000
  last = now
  const dt = Math.min(raw, 0.05)
  if (dt > 0 && started && !document.hidden) step(dt, raw)
  updateUi()
  renderer.render(scene, camera)
  // Too slow for this phone: lower the resolution, not the frame rate.
  if (raw < 0.2) slow = raw > 1 / 40 ? slow + 1 : Math.max(0, slow - 1)
  if (slow > 50 && pixelRatio > 1) {
    pixelRatio = Math.max(1, pixelRatio - 0.35)
    slow = 0
    resize()
  }
}

stops[1].group.userData.index = -9
stops[0].group.position.z = travel
stops[1].group.position.z = crossing.group.position.z = -500
world.setTravel(travel)
renderer.setAnimationLoop(frame)
if (import.meta.env.DEV) Object.assign(window, { game: { crossing, scene, camera, renderer, step, pressGo, pressDoors, get bus() { return bus }, get people() { return people }, get free() { return free }, get speed() { return speed }, get phase() { return phase }, get travel() { return travel }, get pixelRatio() { return pixelRatio } } })
