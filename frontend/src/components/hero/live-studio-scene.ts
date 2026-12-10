import * as THREE from "three"
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js"
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js"

/**
 * 3D hero scene: a floating flagship phone running an AI live room, orbit rings,
 * a voice waveform on a holographic floor and comment → AI → voice-reply cards
 * connected by data-flow lines. Everything is procedural (no external assets).
 */

const FONT = '"PingFang SC","Microsoft YaHei","Noto Sans SC","Source Han Sans SC",sans-serif'
const CYAN = new THREE.Color("#25f4ee")
const PINK = new THREE.Color("#fe2c55")

const PHONE_W = 1.0
const PHONE_H = 2.1
const PHONE_D = 0.1
const PHONE_Y = 1.32

const QA_PAIRS = [
  { user: "小鹿不吃草", q: "这款适合油皮吗？", a: "适合哦，控油配方，油皮放心冲～" },
  { user: "Momo", q: "今天直播间有优惠吗？", a: "专享立减 30 元，再送同款小样" },
  { user: "阿杰同学", q: "下单后多久发货？", a: "48 小时内发货，支持七天无理由" },
  { user: "橙子味的夏天", q: "敏感肌能用吗？", a: "无香精无酒精，敏感肌也能用" },
  { user: "Lily", q: "和上次那款有什么区别？", a: "新版加了修护成分，更温和" },
  { user: "今天也要早睡", q: "一套能用多久？", a: "早晚使用，一瓶大约两个月" },
]

const CAPTIONS = [
  "这款精华主打修护屏障，敏感肌也能放心用。",
  "今天直播间下单，额外再送同款旅行装。",
  "有任何问题直接打在公屏上，AI 助理马上回复～",
]

const CARD_CYCLE = 9

type CardKind = "user" | "ai"

interface CardSlot {
  kind: CardKind
  pos: [number, number, number]
  rotY: number
  scale: number
  delay: number
  pairOffset: number
  anchorY: number
}

const CARD_SLOTS: CardSlot[] = [
  { kind: "user", pos: [-1.52, 2.2, 0.1], rotY: 0.3, scale: 0.88, delay: 0, pairOffset: 0, anchorY: 0.45 },
  { kind: "ai", pos: [1.55, 1.9, 0.15], rotY: -0.3, scale: 0.98, delay: 0, pairOffset: 0, anchorY: 0.3 },
  { kind: "user", pos: [-1.42, 0.7, 0.55], rotY: 0.34, scale: 0.92, delay: CARD_CYCLE / 2, pairOffset: 1, anchorY: -0.35 },
  { kind: "ai", pos: [1.48, 0.6, 0.6], rotY: -0.34, scale: 0.9, delay: CARD_CYCLE / 2, pairOffset: 1, anchorY: -0.5 },
]

export interface LiveStudioController {
  update(elapsed: number, dt: number, pointer: { x: number; y: number }): void
  layout(camera: THREE.PerspectiveCamera, viewportWidth: number): void
  dispose(): void
}

/* ---------------------------------------------------------------- helpers */

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + rr, y)
  ctx.arcTo(x + w, y, x + w, y + h, rr)
  ctx.arcTo(x + w, y + h, x, y + h, rr)
  ctx.arcTo(x, y + h, x, y, rr)
  ctx.arcTo(x, y, x + w, y, rr)
  ctx.closePath()
}

function smoothstep(e0: number, e1: number, x: number) {
  const t = THREE.MathUtils.clamp((x - e0) / (e1 - e0), 0, 1)
  return t * t * (3 - 2 * t)
}

function easeOutCubic(t: number) {
  return 1 - Math.pow(1 - THREE.MathUtils.clamp(t, 0, 1), 3)
}

function makeCanvas(w: number, h: number) {
  const canvas = document.createElement("canvas")
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext("2d")
  if (!ctx) throw new Error("2D canvas unavailable")
  return { canvas, ctx }
}

function radialSpriteTexture(inner: string, outer: string) {
  const { canvas, ctx } = makeCanvas(256, 256)
  const g = ctx.createRadialGradient(128, 128, 0, 128, 128, 128)
  g.addColorStop(0, inner)
  g.addColorStop(1, outer)
  ctx.fillStyle = g
  ctx.fillRect(0, 0, 256, 256)
  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

function roundedRectShape(w: number, h: number, r: number) {
  const s = new THREE.Shape()
  const x = -w / 2
  const y = -h / 2
  s.moveTo(x + r, y)
  s.lineTo(x + w - r, y)
  s.quadraticCurveTo(x + w, y, x + w, y + r)
  s.lineTo(x + w, y + h - r)
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h)
  s.lineTo(x + r, y + h)
  s.quadraticCurveTo(x, y + h, x, y + h - r)
  s.lineTo(x, y + r)
  s.quadraticCurveTo(x, y, x + r, y)
  return s
}

/* ---------------------------------------------------------- phone screen */

function createPhoneScreen() {
  const W = 540
  const H = 1186
  const { canvas, ctx } = makeCanvas(W, H)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.anisotropy = 8

  const feed = QA_PAIRS.flatMap((p) => [
    { name: p.user, text: p.q, ai: false },
    { name: "AI 助理", text: p.a, ai: true },
  ])

  const draw = (t: number, power: number) => {
    ctx.save()
    ctx.clearRect(0, 0, W, H)
    roundRect(ctx, 0, 0, W, H, 62)
    ctx.clip()

    // stream background
    const bg = ctx.createLinearGradient(0, 0, 0, H)
    bg.addColorStop(0, "#1a0b16")
    bg.addColorStop(0.55, "#0b0a16")
    bg.addColorStop(1, "#04060c")
    ctx.fillStyle = bg
    ctx.fillRect(0, 0, W, H)

    const blob = (x: number, y: number, r: number, color: string) => {
      const g = ctx.createRadialGradient(x, y, 0, x, y, r)
      g.addColorStop(0, color)
      g.addColorStop(1, "rgba(0,0,0,0)")
      ctx.fillStyle = g
      ctx.fillRect(0, 0, W, H)
    }
    blob(W * 0.22 + Math.sin(t * 0.5) * 50, H * 0.3 + Math.cos(t * 0.4) * 40, 360, "rgba(254,44,85,0.38)")
    blob(W * 0.82 + Math.cos(t * 0.45) * 40, H * 0.5 + Math.sin(t * 0.35) * 60, 340, "rgba(37,244,238,0.26)")

    // AI host orb + speaking waveform
    const cx = W / 2
    const cy = H * 0.37
    const speak = 0.55 + 0.45 * Math.sin(t * 2.1) * Math.sin(t * 0.7 + 1)
    blob(cx, cy, 250, "rgba(255,255,255,0.08)")
    ctx.save()
    ctx.translate(cx, cy)
    const bars = 72
    for (let i = 0; i < bars; i++) {
      const a = (i / bars) * Math.PI * 2
      const n =
        Math.abs(Math.sin(a * 3 + t * 3.1)) * 0.5 +
        Math.abs(Math.sin(a * 7 - t * 4.3)) * 0.35 +
        Math.abs(Math.sin(a * 11 + t * 6.0)) * 0.15
      const len = 10 + n * 46 * speak
      const r0 = 128
      ctx.strokeStyle = i % 2 ? "rgba(37,244,238,0.85)" : "rgba(254,44,85,0.85)"
      ctx.lineWidth = 4
      ctx.lineCap = "round"
      ctx.beginPath()
      ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0)
      ctx.lineTo(Math.cos(a) * (r0 + len), Math.sin(a) * (r0 + len))
      ctx.stroke()
    }
    const orb = ctx.createLinearGradient(-100, -100, 100, 100)
    orb.addColorStop(0, "#ff5577")
    orb.addColorStop(0.5, "#8a5cff")
    orb.addColorStop(1, "#25f4ee")
    ctx.fillStyle = orb
    ctx.beginPath()
    ctx.arc(0, 0, 104, 0, Math.PI * 2)
    ctx.fill()
    const gloss = ctx.createRadialGradient(-34, -44, 4, 0, 0, 110)
    gloss.addColorStop(0, "rgba(255,255,255,0.65)")
    gloss.addColorStop(0.35, "rgba(255,255,255,0.08)")
    gloss.addColorStop(1, "rgba(0,0,0,0.25)")
    ctx.fillStyle = gloss
    ctx.beginPath()
    ctx.arc(0, 0, 104, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = "#ffffff"
    ctx.font = `700 64px ${FONT}`
    ctx.textAlign = "center"
    ctx.textBaseline = "middle"
    ctx.fillText("AI", 0, 4)
    ctx.restore()

    ctx.textAlign = "center"
    ctx.textBaseline = "alphabetic"
    ctx.fillStyle = "rgba(255,255,255,0.92)"
    ctx.font = `600 28px ${FONT}`
    ctx.fillText("AI 主播 · 正在讲解", cx, cy + 232)

    // caption with typewriter effect
    const capIdx = Math.floor(t / 6) % CAPTIONS.length
    const cap = CAPTIONS[capIdx]
    const chars = Math.min(cap.length, Math.floor(((t % 6) / 3.6) * cap.length))
    const capText = cap.slice(0, Math.max(1, chars))
    ctx.font = `500 23px ${FONT}`
    const capW = Math.min(W - 60, ctx.measureText(cap).width + 44)
    ctx.fillStyle = "rgba(0,0,0,0.42)"
    roundRect(ctx, cx - capW / 2, cy + 262, capW, 52, 26)
    ctx.fill()
    ctx.fillStyle = "rgba(255,255,255,0.86)"
    ctx.textAlign = "left"
    ctx.fillText(capText, cx - capW / 2 + 22, cy + 296)

    // top bar
    ctx.textAlign = "left"
    ctx.fillStyle = "rgba(0,0,0,0.38)"
    roundRect(ctx, 24, 70, 300, 76, 38)
    ctx.fill()
    const av = ctx.createLinearGradient(30, 76, 94, 140)
    av.addColorStop(0, "#fe2c55")
    av.addColorStop(1, "#25f4ee")
    ctx.fillStyle = av
    ctx.beginPath()
    ctx.arc(62, 108, 30, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = "#fff"
    ctx.font = `700 24px ${FONT}`
    ctx.fillText("智播旗舰店", 102, 102)
    ctx.fillStyle = "rgba(255,255,255,0.6)"
    ctx.font = `500 18px ${FONT}`
    ctx.fillText(`本场点赞 ${(12.8 + (t % 60) * 0.01).toFixed(1)}w`, 102, 130)
    ctx.fillStyle = "#fe2c55"
    roundRect(ctx, 238, 86, 74, 44, 22)
    ctx.fill()
    ctx.fillStyle = "#fff"
    ctx.font = `700 20px ${FONT}`
    ctx.textAlign = "center"
    ctx.fillText("关注", 275, 115)

    ctx.fillStyle = "rgba(0,0,0,0.38)"
    roundRect(ctx, W - 176, 82, 152, 52, 26)
    ctx.fill()
    ctx.fillStyle = "#fff"
    ctx.font = `600 20px ${FONT}`
    ctx.fillText(`${(2.3 + Math.sin(t * 0.2) * 0.05).toFixed(1)}w 在看`, W - 100, 115)

    // LIVE badge
    const livePulse = 0.75 + 0.25 * Math.sin(t * 4)
    ctx.fillStyle = `rgba(254,44,85,${0.9 * livePulse + 0.1})`
    roundRect(ctx, 24, 166, 118, 40, 20)
    ctx.fill()
    ctx.fillStyle = "#fff"
    ctx.beginPath()
    ctx.arc(48, 186, 6, 0, Math.PI * 2)
    ctx.fill()
    ctx.font = `800 20px ${FONT}`
    ctx.textAlign = "left"
    ctx.fillText("LIVE", 64, 194)
    ctx.fillStyle = "rgba(0,0,0,0.38)"
    roundRect(ctx, 154, 166, 176, 40, 20)
    ctx.fill()
    ctx.fillStyle = "rgba(37,244,238,0.95)"
    ctx.font = `600 18px ${FONT}`
    ctx.fillText("AI 托管中 · 7×24", 170, 193)

    // comment feed (scrolls one row every 1.8s)
    const step = 1.8
    const base = Math.floor(t / step)
    const frac = easeOutCubic((t % step) / 0.5)
    const rowH = 66
    const feedBottom = H * 0.9
    ctx.font = `500 23px ${FONT}`
    for (let k = 0; k < 6; k++) {
      const msg = feed[(base - k + feed.length * 1000) % feed.length]
      const y = feedBottom - (k + 1) * rowH + (1 - frac) * rowH
      const alpha = k === 0 ? frac : Math.max(0, 1 - (k - 1) * 0.2)
      if (y < H * 0.62) continue
      ctx.globalAlpha = alpha * smoothstep(H * 0.62, H * 0.68, y)
      const nameText = `${msg.name}：`
      ctx.font = `600 22px ${FONT}`
      const nameW = ctx.measureText(nameText).width
      ctx.font = `500 22px ${FONT}`
      const textW = ctx.measureText(msg.text).width
      const tagW = msg.ai ? 50 : 0
      const pillW = Math.min(W - 48, 28 + tagW + nameW + textW + 10)
      ctx.fillStyle = msg.ai ? "rgba(37,244,238,0.16)" : "rgba(0,0,0,0.36)"
      roundRect(ctx, 24, y, pillW, 52, 26)
      ctx.fill()
      let x = 40
      if (msg.ai) {
        ctx.fillStyle = "#25f4ee"
        roundRect(ctx, x, y + 12, 40, 28, 8)
        ctx.fill()
        ctx.fillStyle = "#04121a"
        ctx.font = `800 17px ${FONT}`
        ctx.fillText("AI", x + 9, y + 33)
        x += tagW
      }
      ctx.font = `600 22px ${FONT}`
      ctx.fillStyle = msg.ai ? "rgba(140,250,246,0.95)" : "rgba(255,214,140,0.92)"
      ctx.fillText(nameText, x, y + 34)
      ctx.font = `500 22px ${FONT}`
      ctx.fillStyle = "rgba(255,255,255,0.94)"
      ctx.fillText(msg.text, x + nameW, y + 34)
    }
    ctx.globalAlpha = 1

    // bottom input bar
    ctx.fillStyle = "rgba(255,255,255,0.1)"
    roundRect(ctx, 24, H - 96, W - 190, 60, 30)
    ctx.fill()
    ctx.fillStyle = "rgba(255,255,255,0.5)"
    ctx.font = `500 22px ${FONT}`
    ctx.fillText("说点什么…", 50, H - 58)
    const icons = ["#ffffff22", "#ffffff22", "#fe2c55"]
    icons.forEach((c, i) => {
      ctx.fillStyle = c
      ctx.beginPath()
      ctx.arc(W - 140 + i * 50, H - 66, 22, 0, Math.PI * 2)
      ctx.fill()
    })

    // power-on fade
    if (power < 1) {
      ctx.fillStyle = `rgba(0,0,0,${1 - power})`
      ctx.fillRect(0, 0, W, H)
    }
    ctx.restore()
    texture.needsUpdate = true
  }

  return { texture, draw, aspect: W / H }
}

/* ------------------------------------------------------------- QA cards */

function drawCard(ctx: CanvasRenderingContext2D, kind: CardKind, name: string, text: string) {
  const W = ctx.canvas.width
  const H = ctx.canvas.height
  ctx.clearRect(0, 0, W, H)

  roundRect(ctx, 6, 6, W - 12, H - 12, 44)
  ctx.fillStyle = kind === "ai" ? "rgba(8,22,30,0.82)" : "rgba(16,16,26,0.8)"
  ctx.fill()

  ctx.save()
  ctx.clip()
  const sheen = ctx.createLinearGradient(0, 0, 0, H)
  sheen.addColorStop(0, "rgba(255,255,255,0.1)")
  sheen.addColorStop(0.45, "rgba(255,255,255,0)")
  ctx.fillStyle = sheen
  ctx.fillRect(0, 0, W, H)
  if (kind === "ai") {
    const g = ctx.createRadialGradient(W * 0.1, H * 0.2, 0, W * 0.1, H * 0.2, W * 0.6)
    g.addColorStop(0, "rgba(37,244,238,0.18)")
    g.addColorStop(1, "rgba(37,244,238,0)")
    ctx.fillStyle = g
    ctx.fillRect(0, 0, W, H)
  }
  ctx.restore()

  roundRect(ctx, 6, 6, W - 12, H - 12, 44)
  if (kind === "ai") {
    const border = ctx.createLinearGradient(0, 0, W, H)
    border.addColorStop(0, "rgba(37,244,238,0.95)")
    border.addColorStop(1, "rgba(254,44,85,0.75)")
    ctx.strokeStyle = border
    ctx.lineWidth = 3
  } else {
    ctx.strokeStyle = "rgba(255,255,255,0.18)"
    ctx.lineWidth = 2
  }
  ctx.stroke()

  // avatar
  const ax = 70
  const ay = H / 2
  if (kind === "ai") {
    const g = ctx.createLinearGradient(ax - 36, ay - 36, ax + 36, ay + 36)
    g.addColorStop(0, "#fe2c55")
    g.addColorStop(1, "#25f4ee")
    ctx.fillStyle = g
  } else {
    ctx.fillStyle = "rgba(255,255,255,0.12)"
  }
  ctx.beginPath()
  ctx.arc(ax, ay, 36, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = "#fff"
  ctx.font = `700 ${kind === "ai" ? 28 : 30}px ${FONT}`
  ctx.textAlign = "center"
  ctx.textBaseline = "middle"
  ctx.fillText(kind === "ai" ? "AI" : name.slice(0, 1), ax, ay + 2)

  ctx.textAlign = "left"
  ctx.textBaseline = "alphabetic"
  const tx = 128
  if (kind === "ai") {
    ctx.fillStyle = "rgba(37,244,238,0.95)"
    ctx.font = `600 24px ${FONT}`
    const label = "AI 语音回复 · 已播报"
    ctx.fillText(label, tx, 78)
    const lw = ctx.measureText(label).width
    for (let i = 0; i < 5; i++) {
      const h = [10, 20, 14, 24, 12][i]
      ctx.fillRect(tx + lw + 16 + i * 9, 70 - h / 2, 4, h)
    }
  } else {
    ctx.fillStyle = "rgba(255,255,255,0.55)"
    ctx.font = `500 24px ${FONT}`
    ctx.fillText(`${name} · 观众评论`, tx, 78)
  }
  ctx.fillStyle = "rgba(255,255,255,0.96)"
  ctx.font = `600 34px ${FONT}`
  let line = text
  while (ctx.measureText(line).width > W - tx - 30 && line.length > 1) line = line.slice(0, -1)
  if (line !== text) line = `${line.slice(0, -1)}…`
  ctx.fillText(line, tx, 134)
}

/* ---------------------------------------------------------------- shaders */

const flowVertex = /* glsl */ `
  attribute float aT;
  varying float vT;
  void main() {
    vT = aT;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`
const flowFragment = /* glsl */ `
  uniform vec3 uColor;
  uniform float uHead;
  uniform float uOpacity;
  uniform float uTime;
  varying float vT;
  void main() {
    float edge = smoothstep(0.0, 0.06, vT) * smoothstep(1.0, 0.94, vT);
    float d = vT - uHead;
    float pulse = exp(-d * d * 260.0) * step(-0.5, uHead);
    float tail = smoothstep(-0.35, 0.0, d) * (1.0 - step(0.0, d)) * step(-0.5, uHead) * 0.5;
    float dash = 0.5 + 0.5 * sin(vT * 80.0 - uTime * 6.0);
    float base = 0.10 + 0.08 * dash;
    float a = (base + pulse * 1.4 + tail * 0.6) * edge * uOpacity;
    gl_FragColor = vec4(uColor * (0.8 + pulse * 3.0 + tail), a);
  }
`

const haloVertex = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`
const haloFragment = /* glsl */ `
  uniform vec3 uA;
  uniform vec3 uB;
  uniform float uTime;
  uniform float uIntro;
  varying vec2 vUv;
  void main() {
    float ang = vUv.x * 6.28318;
    vec3 col = mix(uA, uB, 0.5 + 0.5 * sin(ang + 1.2));
    float arc = pow(0.5 + 0.5 * cos(ang - uTime * 0.7), 18.0);
    float arc2 = pow(0.5 + 0.5 * cos(ang + 3.14159 - uTime * 0.7), 18.0);
    float k = (0.55 + (arc + arc2) * 3.2) * uIntro;
    gl_FragColor = vec4(col * k, 1.0);
  }
`

const floorVertex = /* glsl */ `
  varying vec2 vPos;
  void main() {
    vPos = position.xy;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`
const floorFragment = /* glsl */ `
  uniform float uTime;
  uniform float uIntro;
  uniform vec3 uA;
  uniform vec3 uB;
  varying vec2 vPos;
  void main() {
    float r = length(vPos);
    float ang = atan(vPos.y, vPos.x);
    float rr = r * 2.2 - uTime * 0.25;
    float ringLine = 1.0 - min(abs(fract(rr) - 0.5) / fwidth(rr) , 1.0);
    float sp = ang / 6.28318 * 64.0;
    float spoke = 1.0 - min(abs(fract(sp) - 0.5) / max(fwidth(sp), 0.0001), 1.0);
    float fade = exp(-r * 0.55);
    float sweep = pow(0.5 + 0.5 * cos(ang - uTime * 0.6), 6.0);
    vec3 col = mix(uA, uB, 0.5 + 0.5 * sin(ang * 1.0 + uTime * 0.2));
    float glow = exp(-r * r * 1.4) * 0.55;
    float lines = ringLine * 0.32 + spoke * 0.09 * smoothstep(0.9, 1.6, r);
    float k = (lines * (0.45 + sweep * 0.9) * fade + glow) * uIntro;
    gl_FragColor = vec4(col * k, k);
  }
`

const particleVertex = /* glsl */ `
  attribute float aSeed;
  uniform float uTime;
  uniform float uPixelRatio;
  varying float vAlpha;
  varying float vSeed;
  void main() {
    vec3 p = position;
    p.y = mod(p.y + uTime * (0.06 + aSeed * 0.12), 6.5) - 0.3;
    p.x += sin(uTime * 0.3 + aSeed * 40.0) * 0.12;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    float size = (aSeed > 0.94 ? 7.0 : 2.6 + aSeed * 2.4) * uPixelRatio;
    gl_PointSize = size * (6.0 / -mv.z);
    vAlpha = (0.35 + 0.65 * (0.5 + 0.5 * sin(uTime * (1.0 + aSeed * 2.0) + aSeed * 30.0)));
    vAlpha *= smoothstep(-0.3, 0.6, p.y) * smoothstep(6.2, 4.8, p.y);
    vSeed = aSeed;
  }
`
const particleFragment = /* glsl */ `
  uniform vec3 uA;
  uniform vec3 uB;
  varying float vAlpha;
  varying float vSeed;
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d = length(c);
    float a = smoothstep(0.5, 0.0, d);
    vec3 col = vSeed < 0.33 ? uA : (vSeed < 0.66 ? uB : vec3(1.0));
    float boost = vSeed > 0.94 ? 1.8 : 0.9;
    gl_FragColor = vec4(col * boost, a * vAlpha * 0.75);
  }
`

/* ---------------------------------------------------------------- builder */

export function buildLiveStudioScene(
  scene: THREE.Scene,
  renderer: THREE.WebGLRenderer,
  options: { lowPower?: boolean; reducedMotion?: boolean } = {}
): LiveStudioController {
  const disposables: { dispose(): void }[] = []
  const track = <T extends { dispose(): void }>(d: T) => {
    disposables.push(d)
    return d
  }

  // environment for premium metal / glass reflections
  const pmrem = new THREE.PMREMGenerator(renderer)
  const envRT = pmrem.fromScene(new RoomEnvironment(), 0.04)
  scene.environment = envRT.texture
  scene.environmentIntensity = 0.55
  pmrem.dispose()
  track(envRT)

  const root = new THREE.Group()
  scene.add(root)

  /* lights */
  const ambient = new THREE.AmbientLight("#ffffff", 0.25)
  scene.add(ambient)
  const key = new THREE.DirectionalLight("#ffffff", 1.4)
  key.position.set(3, 5, 5)
  scene.add(key)
  const rimPink = new THREE.PointLight(PINK, 14, 10, 2)
  rimPink.position.set(-2.4, 2.2, -1.2)
  root.add(rimPink)
  const rimCyan = new THREE.PointLight(CYAN, 10, 10, 2)
  rimCyan.position.set(2.4, 0.8, -1.0)
  root.add(rimCyan)

  /* back glows */
  const glowPinkTex = track(radialSpriteTexture("rgba(254,44,85,0.55)", "rgba(254,44,85,0)"))
  const glowCyanTex = track(radialSpriteTexture("rgba(37,244,238,0.4)", "rgba(37,244,238,0)"))
  const makeGlow = (tex: THREE.Texture, x: number, y: number, z: number, s: number) => {
    const mat = track(
      new THREE.SpriteMaterial({ map: tex, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true })
    )
    const sp = new THREE.Sprite(mat)
    sp.position.set(x, y, z)
    sp.scale.setScalar(s)
    root.add(sp)
    return sp
  }
  const glowA = makeGlow(glowPinkTex, -0.7, 1.9, -2.4, 4.4)
  const glowB = makeGlow(glowCyanTex, 0.9, 0.9, -2.2, 4)

  /* holographic floor */
  const floorUniforms = {
    uTime: { value: 0 },
    uIntro: { value: 0 },
    uA: { value: CYAN.clone() },
    uB: { value: PINK.clone() },
  }
  const floorMat = track(
    new THREE.ShaderMaterial({
      uniforms: floorUniforms,
      vertexShader: floorVertex,
      fragmentShader: floorFragment,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
  )
  const floor = new THREE.Mesh(track(new THREE.PlaneGeometry(16, 16)), floorMat)
  floor.rotation.x = -Math.PI / 2
  root.add(floor)

  /* circular voice waveform on the floor */
  const BAR_COUNT = options.lowPower ? 96 : 160
  const barGeo = track(new THREE.BoxGeometry(0.016, 1, 0.016))
  barGeo.translate(0, 0.5, 0)
  const barMat = track(new THREE.MeshBasicMaterial({ color: "#ffffff", transparent: true, opacity: 0.95 }))
  const bars = new THREE.InstancedMesh(barGeo, barMat, BAR_COUNT)
  const barDummy = new THREE.Object3D()
  const barColor = new THREE.Color()
  for (let i = 0; i < BAR_COUNT; i++) {
    const t = i / BAR_COUNT
    barColor.copy(CYAN).lerp(PINK, 0.5 + 0.5 * Math.sin(t * Math.PI * 2)).multiplyScalar(1.05)
    bars.setColorAt(i, barColor)
  }
  root.add(bars)
  const BAR_R = 1.12

  /* ---------------- phone ---------------- */
  const phone = new THREE.Group()
  root.add(phone)

  const titanium = track(
    new THREE.MeshPhysicalMaterial({
      color: "#2a2b31",
      metalness: 1,
      roughness: 0.26,
      clearcoat: 1,
      clearcoatRoughness: 0.18,
      envMapIntensity: 1.4,
    })
  )
  const body = new THREE.Mesh(track(new RoundedBoxGeometry(PHONE_W, PHONE_H, PHONE_D, 8, 0.13)), titanium)
  phone.add(body)

  const glassBlack = track(
    new THREE.MeshPhysicalMaterial({ color: "#020203", metalness: 0, roughness: 0.08, clearcoat: 1 })
  )
  const front = new THREE.Mesh(track(new THREE.ShapeGeometry(roundedRectShape(PHONE_W - 0.03, PHONE_H - 0.03, 0.115), 8)), glassBlack)
  front.position.z = PHONE_D / 2 + 0.0008
  phone.add(front)

  const screen = createPhoneScreen()
  track(screen.texture)
  const screenH = PHONE_H - 0.08
  const screenW = screenH * screen.aspect
  const screenMat = track(new THREE.MeshBasicMaterial({ map: screen.texture, transparent: true, toneMapped: false }))
  const screenMesh = new THREE.Mesh(track(new THREE.PlaneGeometry(screenW, screenH)), screenMat)
  screenMesh.position.z = PHONE_D / 2 + 0.0016
  phone.add(screenMesh)

  const glassSheen = track(
    new THREE.MeshStandardMaterial({
      color: "#ffffff",
      metalness: 1,
      roughness: 0.12,
      transparent: true,
      opacity: 1,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      envMapIntensity: 0.05,
    })
  )
  const sheen = new THREE.Mesh(front.geometry, glassSheen)
  sheen.position.z = PHONE_D / 2 + 0.0024
  sheen.visible = false
  phone.add(sheen)

  const islandMat = track(new THREE.MeshBasicMaterial({ color: "#000000" }))
  const island = new THREE.Mesh(track(new THREE.ShapeGeometry(roundedRectShape(0.25, 0.066, 0.033), 8)), islandMat)
  island.position.set(0, screenH / 2 - 0.07, PHONE_D / 2 + 0.003)
  phone.add(island)

  const btnGeo = track(new RoundedBoxGeometry(0.02, 0.2, 0.04, 3, 0.008))
  ;[
    [PHONE_W / 2 + 0.004, 0.42],
    [-PHONE_W / 2 - 0.004, 0.5],
    [-PHONE_W / 2 - 0.004, 0.24],
  ].forEach(([x, y]) => {
    const b = new THREE.Mesh(btnGeo, titanium)
    b.position.set(x, y, 0)
    phone.add(b)
  })
  const camBump = new THREE.Mesh(track(new RoundedBoxGeometry(0.4, 0.4, 0.04, 6, 0.09)), titanium)
  camBump.position.set(-0.24, PHONE_H / 2 - 0.27, -PHONE_D / 2 - 0.012)
  phone.add(camBump)
  const lensMat = track(new THREE.MeshPhysicalMaterial({ color: "#050507", metalness: 0.4, roughness: 0.05, clearcoat: 1 }))
  const lensGeo = track(new THREE.CylinderGeometry(0.065, 0.065, 0.03, 32))
  ;[
    [-0.32, PHONE_H / 2 - 0.19],
    [-0.16, PHONE_H / 2 - 0.35],
    [-0.32, PHONE_H / 2 - 0.35],
  ].forEach(([x, y]) => {
    const l = new THREE.Mesh(lensGeo, lensMat)
    l.rotation.x = Math.PI / 2
    l.position.set(x, y, -PHONE_D / 2 - 0.036)
    phone.add(l)
  })

  /* ---------------- halo + orbit rings ---------------- */
  const haloUniforms = {
    uA: { value: CYAN.clone() },
    uB: { value: PINK.clone() },
    uTime: { value: 0 },
    uIntro: { value: 0 },
  }
  const haloMat = track(
    new THREE.ShaderMaterial({ uniforms: haloUniforms, vertexShader: haloVertex, fragmentShader: haloFragment })
  )
  const halo = new THREE.Mesh(track(new THREE.TorusGeometry(1.42, 0.011, 16, 260)), haloMat)
  halo.position.set(0, PHONE_Y, -0.75)
  root.add(halo)

  const haloInnerMat = track(
    new THREE.MeshBasicMaterial({ color: new THREE.Color("#ffffff").multiplyScalar(0.35), transparent: true, opacity: 0.5 })
  )
  const haloInner = new THREE.Mesh(track(new THREE.TorusGeometry(1.22, 0.003, 8, 220)), haloInnerMat)
  haloInner.position.copy(halo.position)
  root.add(haloInner)

  const makeOrbit = (radius: number, color: THREE.Color, tiltX: number, tiltZ: number, intensity: number) => {
    const g = new THREE.Group()
    g.position.set(0, PHONE_Y - 0.1, 0)
    g.rotation.set(tiltX, 0, tiltZ)
    const mat = track(new THREE.MeshBasicMaterial({ color: color.clone().multiplyScalar(intensity), transparent: true, opacity: 0.85 }))
    const ring = new THREE.Mesh(track(new THREE.TorusGeometry(radius, 0.0042, 8, 320)), mat)
    g.add(ring)
    const satMat = track(new THREE.MeshBasicMaterial({ color: color.clone().multiplyScalar(4) }))
    const sat = new THREE.Mesh(track(new THREE.SphereGeometry(0.032, 16, 16)), satMat)
    g.add(sat)
    const satGlow = new THREE.Sprite(
      track(
        new THREE.SpriteMaterial({
          map: color.equals(PINK) ? glowPinkTex : glowCyanTex,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          transparent: true,
        })
      )
    )
    satGlow.scale.setScalar(0.5)
    sat.add(satGlow)
    root.add(g)
    return { g, sat, radius, mat }
  }
  const orbitA = makeOrbit(1.72, CYAN, Math.PI / 2 - 0.2, 0.08, 1.8)
  const orbitB = makeOrbit(2.0, PINK, Math.PI / 2 + 0.32, -0.22, 1.3)

  /* ---------------- particles ---------------- */
  const P_COUNT = options.lowPower ? 260 : 720
  const pPos = new Float32Array(P_COUNT * 3)
  const pSeed = new Float32Array(P_COUNT)
  for (let i = 0; i < P_COUNT; i++) {
    pPos[i * 3] = (Math.random() - 0.5) * 16
    pPos[i * 3 + 1] = Math.random() * 6.5
    pPos[i * 3 + 2] = -6 + Math.random() * 8.5
    pSeed[i] = Math.random()
  }
  const pGeo = track(new THREE.BufferGeometry())
  pGeo.setAttribute("position", new THREE.BufferAttribute(pPos, 3))
  pGeo.setAttribute("aSeed", new THREE.BufferAttribute(pSeed, 1))
  const particleUniforms = {
    uTime: { value: 0 },
    uPixelRatio: { value: renderer.getPixelRatio() },
    uA: { value: CYAN.clone() },
    uB: { value: PINK.clone() },
  }
  const pMat = track(
    new THREE.ShaderMaterial({
      uniforms: particleUniforms,
      vertexShader: particleVertex,
      fragmentShader: particleFragment,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
  )
  const particles = new THREE.Points(pGeo, pMat)
  particles.frustumCulled = false
  scene.add(particles)

  /* ---------------- QA cards + flow lines ---------------- */
  const CARD_W = 1.26
  const CARD_H = CARD_W * (200 / 720)
  const cardGeo = track(new THREE.PlaneGeometry(CARD_W, CARD_H))
  const SEG = 48

  const cards = CARD_SLOTS.map((slot) => {
    const { canvas, ctx } = makeCanvas(720, 200)
    const tex = track(new THREE.CanvasTexture(canvas))
    tex.colorSpace = THREE.SRGBColorSpace
    tex.anisotropy = 8
    const mat = track(
      new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
        opacity: 0,
      })
    )
    const mesh = new THREE.Mesh(cardGeo, mat)
    mesh.renderOrder = 5
    root.add(mesh)

    const positions = new Float32Array((SEG + 1) * 3)
    const ts = new Float32Array(SEG + 1)
    for (let i = 0; i <= SEG; i++) ts[i] = i / SEG
    const lineGeo = track(new THREE.BufferGeometry())
    lineGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3))
    lineGeo.setAttribute("aT", new THREE.BufferAttribute(ts, 1))
    const lineUniforms = {
      uColor: { value: (slot.kind === "ai" ? CYAN : PINK).clone() },
      uHead: { value: -1 },
      uOpacity: { value: 0 },
      uTime: { value: 0 },
    }
    const lineMat = track(
      new THREE.ShaderMaterial({
        uniforms: lineUniforms,
        vertexShader: flowVertex,
        fragmentShader: flowFragment,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    )
    const line = new THREE.Line(lineGeo, lineMat)
    line.frustumCulled = false
    root.add(line)

    return { slot, ctx, tex, mat, mesh, lineGeo, lineUniforms, cycle: -1 }
  })

  const curve = new THREE.QuadraticBezierCurve3(new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3())
  const tmpA = new THREE.Vector3()
  const tmpB = new THREE.Vector3()
  const tmpP = new THREE.Vector3()

  /* ---------------- layout ---------------- */
  const layout = (camera: THREE.PerspectiveCamera, viewportWidth: number) => {
    const dist = camera.position.distanceTo(new THREE.Vector3(0, PHONE_Y, 0))
    const visH = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * dist
    const visW = visH * camera.aspect
    narrow = viewportWidth < 900 || camera.aspect < 1.05
    if (narrow) {
      const s = THREE.MathUtils.clamp(visW / 3.2, 0.5, 0.85)
      root.scale.setScalar(s)
      root.position.set(visW * 0.16, -1.2, -0.6)
    } else {
      const s = THREE.MathUtils.clamp(visW / 7.2, 0.78, 0.96)
      root.scale.setScalar(s)
      root.position.set(THREE.MathUtils.clamp(visW * 0.2, 0.9, 1.7), 0.04, 0)
    }
  }
  let narrow = false

  /* ---------------- update ---------------- */
  const timeScale = options.reducedMotion ? 0.35 : 1
  let screenAccum = 1
  const screenInterval = options.lowPower ? 1 / 6 : 1 / 30

  const update = (elapsedRaw: number, dt: number, pointer: { x: number; y: number }) => {
    const t = elapsedRaw * timeScale
    const intro = easeOutCubic(elapsedRaw / 2.4)
    const introSlow = easeOutCubic((elapsedRaw - 0.4) / 2.6)

    // root interactive tilt
    root.rotation.y = THREE.MathUtils.lerp(root.rotation.y, pointer.x * 0.16, 0.08)
    root.rotation.x = THREE.MathUtils.lerp(root.rotation.x, pointer.y * 0.05, 0.08)

    // phone float
    phone.position.set(0, PHONE_Y + Math.sin(t * 0.9) * 0.045 - (1 - intro) * 0.6, 0)
    phone.rotation.set(
      0.04 + Math.sin(t * 0.6) * 0.02 - pointer.y * 0.06,
      -0.32 + Math.sin(t * 0.4) * 0.05 + (1 - intro) * 0.9 + pointer.x * 0.18,
      0.03 + Math.sin(t * 0.5) * 0.012
    )

    screenAccum += dt
    if (screenAccum >= screenInterval) {
      screenAccum = 0
      screen.draw(t, smoothstep(0.5, 1.6, elapsedRaw))
    }

    // halo + rings
    haloUniforms.uTime.value = t
    haloUniforms.uIntro.value = introSlow
    halo.rotation.z = t * 0.05
    halo.scale.setScalar(0.8 + 0.2 * introSlow)
    haloInner.scale.copy(halo.scale)
    haloInnerMat.opacity = 0.5 * introSlow

    const oa = t * 0.45
    orbitA.sat.position.set(Math.cos(oa) * orbitA.radius, Math.sin(oa) * orbitA.radius, 0)
    const ob = -t * 0.32 + 2
    orbitB.sat.position.set(Math.cos(ob) * orbitB.radius, Math.sin(ob) * orbitB.radius, 0)
    orbitA.g.scale.setScalar(0.6 + 0.4 * introSlow)
    orbitB.g.scale.setScalar(0.6 + 0.4 * introSlow)
    orbitA.mat.opacity = 0.85 * introSlow
    orbitB.mat.opacity = 0.85 * introSlow

    glowA.material.opacity = 0.5 + 0.08 * Math.sin(t * 0.7)
    glowB.material.opacity = 0.45 + 0.08 * Math.sin(t * 0.9 + 1)

    // floor + waveform
    floorUniforms.uTime.value = t
    floorUniforms.uIntro.value = intro
    const speak = 0.45 + 0.55 * Math.abs(Math.sin(t * 1.3) * Math.sin(t * 0.47 + 0.6))
    for (let i = 0; i < BAR_COUNT; i++) {
      const a = (i / BAR_COUNT) * Math.PI * 2
      const n =
        Math.abs(Math.sin(a * 4 + t * 2.6)) * 0.45 +
        Math.abs(Math.sin(a * 9 - t * 3.7)) * 0.35 +
        Math.abs(Math.sin(a * 15 + t * 5.3)) * 0.2
      const h = (0.03 + n * n * 0.3 * speak) * intro
      barDummy.position.set(Math.cos(a) * BAR_R, 0, Math.sin(a) * BAR_R)
      barDummy.rotation.set(0, -a, 0)
      barDummy.scale.set(1, Math.max(0.001, h), 1)
      barDummy.updateMatrix()
      bars.setMatrixAt(i, barDummy.matrix)
    }
    bars.instanceMatrix.needsUpdate = true

    particleUniforms.uTime.value = t

    // QA cards & flow lines
    phone.updateMatrixWorld(true)
    root.updateMatrixWorld(true)
    for (const c of cards) {
      const local = t - c.slot.delay - 1.2
      const cycle = Math.floor(local / CARD_CYCLE)
      const lt = local - cycle * CARD_CYCLE
      if (cycle !== c.cycle) {
        c.cycle = cycle
        const pair = QA_PAIRS[(((cycle * 2 + c.slot.pairOffset) % QA_PAIRS.length) + QA_PAIRS.length) % QA_PAIRS.length]
        if (c.slot.kind === "ai") drawCard(c.ctx, "ai", "AI", pair.a)
        else drawCard(c.ctx, "user", pair.user, pair.q)
        c.tex.needsUpdate = true
      }

      let vis: number
      let head = -1
      if (local < 0) {
        vis = 0
      } else if (c.slot.kind === "user") {
        vis = smoothstep(0, 0.6, lt) * (1 - smoothstep(CARD_CYCLE - 1.2, CARD_CYCLE - 0.5, lt))
        if (lt > 0.35 && lt < 1.6) head = (lt - 0.35) / 1.1
      } else {
        vis = smoothstep(1.7, 2.3, lt) * (1 - smoothstep(CARD_CYCLE - 0.9, CARD_CYCLE - 0.2, lt))
        if (lt > 1.1 && lt < 2.4) head = (lt - 1.1) / 1.1
      }

      const [px, py, pz] = c.slot.pos
      const bob = Math.sin(t * 0.8 + px * 2) * 0.05
      const pop = 0.9 + 0.1 * easeOutCubic(vis)
      c.mesh.position.set(px, py + bob + (1 - vis) * -0.08, pz)
      c.mesh.rotation.set(Math.sin(t * 0.5 + px) * 0.03, c.slot.rotY + Math.sin(t * 0.4 + py) * 0.04, 0)
      c.mesh.scale.setScalar(c.slot.scale * pop)
      if (narrow) vis = 0
      c.mat.opacity = vis
      c.mesh.visible = vis > 0.002

      // flow line endpoints (in root space)
      c.mesh.updateMatrix()
      const edgeX = (c.slot.kind === "user" ? CARD_W / 2 : -CARD_W / 2) * 0.96
      tmpA.set(edgeX, 0, 0).applyMatrix4(c.mesh.matrix)
      tmpB.set((c.slot.kind === "user" ? -1 : 1) * (PHONE_W / 2 + 0.01), c.slot.anchorY, 0.02)
      phone.localToWorld(tmpB)
      root.worldToLocal(tmpB)
      const from = c.slot.kind === "user" ? tmpA : tmpB
      const to = c.slot.kind === "user" ? tmpB : tmpA
      curve.v0.copy(from)
      curve.v2.copy(to)
      curve.v1.copy(from).lerp(to, 0.5)
      curve.v1.z += 0.45
      curve.v1.y += 0.12
      const attr = c.lineGeo.getAttribute("position") as THREE.BufferAttribute
      for (let i = 0; i <= SEG; i++) {
        curve.getPoint(i / SEG, tmpP)
        attr.setXYZ(i, tmpP.x, tmpP.y, tmpP.z)
      }
      attr.needsUpdate = true
      c.lineUniforms.uHead.value = head
      c.lineUniforms.uTime.value = t
      const lineVis = c.slot.kind === "user" ? vis : Math.max(vis, head >= 0 ? 1 : 0)
      c.lineUniforms.uOpacity.value = narrow ? 0 : lineVis * intro
    }
  }

  return {
    update,
    layout,
    dispose() {
      scene.remove(root)
      scene.remove(particles, ambient, key)
      scene.environment = null
      disposables.forEach((d) => d.dispose())
    },
  }
}
