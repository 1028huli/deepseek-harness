import {
  DirectionalLight, HemisphereLight, NeutralToneMapping, PerspectiveCamera,
  Scene, Vector3, WebGLRenderer,
} from 'three'
import { buildEngine } from './engine.js'
import { engineCanvasRenderer } from './canvas-renderer.js'

async function showEngine(stage, canvas, software = false) {
  const handlers = new AbortController()
  const on = { signal: handlers.signal }
  const renderer = software ? engineCanvasRenderer(canvas) :
    new WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'low-power' })
  if (!software) {
    renderer.localClippingEnabled = true
    renderer.toneMapping = NeutralToneMapping
  }
  const scene = new Scene()
  const camera = new PerspectiveCamera(38, 1, .025, 15)
  const target = new Vector3(0, .07, 0)
  const engine = buildEngine({ plain: true, lo: software })
  engine.setRefract(false)
  engine.M.black.color.set('#43545b')
  engine.M.blackMatte.color.set('#617278')
  for (const material of [engine.M.black, engine.M.blackMatte]) {
    material.roughness = .58
    material.clearcoat = .18
  }
  for (const material of [engine.M.steel, engine.M.alu, engine.M.bronze]) {
    material.metalness = .36
    material.roughness = .5
  }
  const key = new DirectionalLight('#f5fffb', 2.45)
  key.position.set(-2, 3, 2.2)
  const rim = new DirectionalLight('#cdebe8', 1.2)
  rim.position.set(2, 1.2, -3)
  const fill = new DirectionalLight('#fff9ee', .82)
  fill.position.set(2, 1.2, 3)
  scene.add(key, rim, fill, new HemisphereLight('#ffffff', '#80928e', 2.05), engine.root)
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)')
  let playing = !reduceMotion.matches
  let mode = 'glass'
  let azimuth = .72
  let elevation = .38
  let zoom = 1
  let crank = 28
  let exploded = 0
  let angleTime = null
  let lastDraw = -Infinity
  let scheduled = 0
  let onScreen = true
  let pointer
  let contextLost = false
  const play = stage.querySelector('[data-v8-play]')
  const modes = [...stage.querySelectorAll('[data-v8-mode]')]

  function visible() { return onScreen && !document.hidden && !contextLost }
  function schedule() {
    if (visible() && !scheduled) scheduled = requestAnimationFrame(frame)
  }
  function redraw() {
    lastDraw = -Infinity
    schedule()
  }
  function resize() {
    const { width, height } = canvas.getBoundingClientRect()
    if (!width || !height) return
    if (!software) renderer.setPixelRatio(Math.min(1.35, devicePixelRatio || 1))
    renderer.setSize(width, height, false)
    camera.aspect = width / height
    camera.updateProjectionMatrix()
    redraw()
  }
  function frame(time) {
    scheduled = 0
    if (!visible()) { angleTime = null; return }
    if (time - lastDraw < (software ? 75 : 32)) { schedule(); return }
    const dt = angleTime === null ? 0 : Math.min(.12, (time - angleTime) / 1000)
    angleTime = time
    lastDraw = time
    if (playing) crank = (crank + dt * 121) % 720
    const goal = mode === 'explode' ? 1 : 0
    exploded = reduceMotion.matches || Math.abs(goal - exploded) < .005
      ? goal : exploded + (goal - exploded) * Math.min(1, dt * 5)
    target.y = .07 + exploded * .26
    const fit = Math.max(1, .88 / camera.aspect)
    const distance = (1.13 + exploded * .98) * zoom * fit
    camera.position.set(distance * Math.sin(azimuth) * Math.cos(elevation),
      target.y + distance * Math.sin(elevation), distance * Math.cos(azimuth) * Math.cos(elevation))
    camera.lookAt(target)
    engine.update(crank, { explode: exploded, arrows: 0, charge: mode === 'section' ? .66 : .23 })
    if (software) renderer.render(engine.root, camera, mode === 'section')
    else renderer.render(scene, camera)
    if (playing || exploded !== goal) schedule()
    else angleTime = null
  }
  function drawStatus() {
    play.textContent = playing ? play.dataset.pause : play.dataset.resume
    play.setAttribute('aria-label', play.textContent)
    for (const control of modes) control.setAttribute('aria-pressed', String(control.dataset.v8Mode === mode))
  }
  function orbit(x, y) {
    azimuth += x
    elevation = Math.min(1.18, Math.max(-.42, elevation + y))
    redraw()
  }

  if (!software) {
    let timeout
    try {
      await Promise.race([renderer.compileAsync(scene, camera), new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error('WebGL setup timed out')), 3500)
      })])
    } catch (error) { renderer.dispose(); throw error }
    finally { clearTimeout(timeout) }
  }
  stage.dataset.v8State = 'ready'
  stage.querySelector('[data-v8-status]').textContent = software ? stage.dataset.v8Software : stage.dataset.v8Ready
  drawStatus()
  resize()
  const sizeObserver = new ResizeObserver(resize)
  sizeObserver.observe(canvas)
  const visibility = new IntersectionObserver(([entry]) => {
    onScreen = entry.isIntersecting
    angleTime = null
    schedule()
  })
  visibility.observe(stage)
  document.addEventListener('visibilitychange', () => { angleTime = null; schedule() }, on)
  reduceMotion.addEventListener('change', () => {
    playing = !reduceMotion.matches
    drawStatus()
    redraw()
  }, on)
  for (const control of modes) control.addEventListener('click', () => {
    mode = control.dataset.v8Mode
    engine.setCut(mode === 'section' ? 'section' : 'glass', .073)
    drawStatus()
    // On a paused first frame, the transition needs one completed interval.
    angleTime = performance.now()
    redraw()
  }, on)
  play.addEventListener('click', () => { playing = !playing; drawStatus(); redraw() }, on)
  canvas.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.button !== 0) return
    canvas.setPointerCapture(event.pointerId)
    pointer = [event.clientX, event.clientY]
    stage.classList.add('dragging')
  }, on)
  canvas.addEventListener('pointermove', (event) => {
    if (!pointer || !event.isPrimary) return
    orbit((pointer[0] - event.clientX) * .012, (event.clientY - pointer[1]) * .01)
    pointer = [event.clientX, event.clientY]
  }, on)
  canvas.addEventListener('lostpointercapture', () => { pointer = null; stage.classList.remove('dragging') }, on)
  canvas.addEventListener('keydown', (event) => {
    switch (event.key) {
      case 'ArrowLeft': orbit(.16, 0); break
      case 'ArrowRight': orbit(-.16, 0); break
      case 'ArrowUp': orbit(0, .12); break
      case 'ArrowDown': orbit(0, -.12); break
      case '+':
      case '=': zoom = Math.max(.77, zoom - .11); redraw(); break
      case '-': zoom = Math.min(1.8, zoom + .11); redraw(); break
      default: return
    }
    event.preventDefault()
  }, on)
  function stop() {
    contextLost = true
    handlers.abort()
    cancelAnimationFrame(scheduled)
    sizeObserver.disconnect()
    visibility.disconnect()
    renderer.dispose()
  }
  if (!software) canvas.addEventListener('webglcontextlost', () => {
    stop()
    void compatibleEngine(stage, canvas)
  }, on)
  addEventListener('pagehide', stop, { ...on, once: true })
}

async function compatibleEngine(stage, oldCanvas) {
  const canvas = oldCanvas.cloneNode(false)
  oldCanvas.replaceWith(canvas)
  try { await showEngine(stage, canvas, true) }
  catch {
    stage.dataset.v8State = 'fallback'
    stage.querySelector('[data-v8-status]').textContent = stage.dataset.v8Unavailable
  }
}

const stage = document.querySelector('[data-v8-stage]')
if (stage) {
  const canvas = stage.querySelector('canvas')
  void showEngine(stage, canvas).catch(() => compatibleEngine(stage, canvas))
}
