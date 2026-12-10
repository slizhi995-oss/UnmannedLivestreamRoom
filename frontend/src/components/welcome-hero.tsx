import { CompanyBrand } from "@/components/company-brand"
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import {
  AudioLines,
  BookOpenText,
  Check,
  ChevronUp,
  MessageSquareText,
  ShieldCheck,
  Sparkles,
} from "lucide-react"
import * as THREE from "three"
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js"
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js"
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js"
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js"
import { buildMorphStudioScene, type MorphStudioController } from "./hero/morph-studio-builder"
import { buildLiveStudioScene, type LiveStudioController } from "./hero/live-studio-scene"

export type HeroVersionId = "v1" | "v2"

const HERO_VERSION_STORAGE_KEY = "live_assistant_hero_version"
const HERO_VERSIONS: HeroVersionId[] = ["v1", "v2"]

// v1 camera constants
const V1_CAM_POS = new THREE.Vector3(0.08, 1.48, 3.25)
const V1_CAM_TARGET = new THREE.Vector3(0.78, 1.08, -0.15)

// v2 camera constants
const V2_CAM_POS = new THREE.Vector3(0, 1.62, 6.3)
const V2_CAM_TARGET = new THREE.Vector3(0, 1.22, 0)

const FLOW_STEPS = [
  { icon: MessageSquareText, title: "读取评论", desc: "实时抓取公屏提问" },
  { icon: BookOpenText, title: "检索知识库", desc: "匹配商家商品资料" },
  { icon: Sparkles, title: "AI 生成回复", desc: "贴合人设自然作答" },
  { icon: AudioLines, title: "克隆音色播报", desc: "主播声音循环讲解" },
]

interface WelcomeDomSnapshot {
  loginDisabled: boolean
  loginBusy: string | null
  loginLabel: string
  statusHidden: boolean
  statusText: string
  statusState: string | undefined
  checkHidden: boolean
  checkDisabled: boolean
}

function readInitialHeroVersion(): HeroVersionId {
  try {
    const saved = window.localStorage.getItem(HERO_VERSION_STORAGE_KEY)
    if (saved === "v1" || saved === "v2") return saved
  } catch {
    // ignore storage access issues
  }
  return "v2"
}

export function WelcomeHero() {
  const pageRef = useRef<HTMLElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const pickerRef = useRef<HTMLDivElement | null>(null)
  const domSnapshotRef = useRef<WelcomeDomSnapshot | null>(null)

  const [version, setVersion] = useState<HeroVersionId>(readInitialHeroVersion)
  const [menuOpen, setMenuOpen] = useState(false)
  const [webglReady, setWebglReady] = useState(false)

  const captureWelcomeDomSnapshot = () => {
    const pageEl = pageRef.current
    if (!pageEl) return
    const loginBtn = pageEl.querySelector<HTMLButtonElement>("#btnWelcomeLogin")
    const loginLabel = pageEl.querySelector<HTMLElement>("#welcomeLoginLabel")
    const authStatus = pageEl.querySelector<HTMLElement>("#welcomeAuthStatus")
    const checkBtn = pageEl.querySelector<HTMLButtonElement>("#btnWelcomeCheckLogin")

    if (!loginBtn || !loginLabel || !authStatus || !checkBtn) return
    domSnapshotRef.current = {
      loginDisabled: loginBtn.disabled,
      loginBusy: loginBtn.getAttribute("aria-busy"),
      loginLabel: loginLabel.textContent || "抖音账号登录",
      statusHidden: authStatus.hidden,
      statusText: authStatus.textContent || "",
      statusState: authStatus.dataset.state,
      checkHidden: checkBtn.hidden,
      checkDisabled: checkBtn.disabled,
    }
  }

  const handleSelectVersion = (nextVersion: HeroVersionId) => {
    setMenuOpen(false)
    if (nextVersion === version) return
    captureWelcomeDomSnapshot()
    setWebglReady(false)
    setVersion(nextVersion)
    try {
      window.localStorage.setItem(HERO_VERSION_STORAGE_KEY, nextVersion)
    } catch {
      // ignore storage write issues
    }
  }

  // Restore console-managed DOM states seamlessly across v1/v2 layout transitions
  useLayoutEffect(() => {
    const snap = domSnapshotRef.current
    const pageEl = pageRef.current
    if (snap && pageEl) {
      const loginBtn = pageEl.querySelector<HTMLButtonElement>("#btnWelcomeLogin")
      const loginLabel = pageEl.querySelector<HTMLElement>("#welcomeLoginLabel")
      const authStatus = pageEl.querySelector<HTMLElement>("#welcomeAuthStatus")
      const checkBtn = pageEl.querySelector<HTMLButtonElement>("#btnWelcomeCheckLogin")

      if (loginBtn) {
        loginBtn.disabled = snap.loginDisabled
        if (snap.loginBusy !== null) loginBtn.setAttribute("aria-busy", snap.loginBusy)
      }
      if (loginLabel) loginLabel.textContent = snap.loginLabel
      if (authStatus) {
        authStatus.hidden = snap.statusHidden
        authStatus.textContent = snap.statusText
        if (snap.statusState) authStatus.dataset.state = snap.statusState
        else authStatus.removeAttribute("data-state")
      }
      if (checkBtn) {
        checkBtn.hidden = snap.checkHidden
        checkBtn.disabled = snap.checkDisabled
      }
    }
    window.dispatchEvent(new CustomEvent("welcome-hero-version-change", { detail: { version } }))
  }, [version])

  // Close drop-up menu on outside pointerdown or Escape
  useEffect(() => {
    if (!menuOpen) return
    const handlePointerDown = (e: PointerEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) {
        setMenuOpen(false)
      }
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false)
    }
    document.addEventListener("pointerdown", handlePointerDown)
    document.addEventListener("keydown", handleKeyDown)
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown)
      document.removeEventListener("keydown", handleKeyDown)
    }
  }, [menuOpen])

  // Mount version-specific 3D WebGL scene
  useEffect(() => {
    const pageEl = pageRef.current
    const canvas = canvasRef.current
    if (!pageEl || !canvas) return

    let renderer: THREE.WebGLRenderer | null = null
    let composer: EffectComposer | null = null
    let morphStudio: MorphStudioController | null = null
    let liveStudio: LiveStudioController | null = null
    let rafId = 0
    let disposed = false

    try {
      renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: true,
        powerPreference: "high-performance",
      })
      const gl = renderer.getContext()
      const debugInfo = gl.getExtension("WEBGL_debug_renderer_info")
      const rendererName = String(
        (debugInfo ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)) || ""
      )
      const lowPower = /swiftshader|llvmpipe|software|basic render/i.test(rendererName)
      const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false

      renderer.setPixelRatio(lowPower ? 1 : Math.min(window.devicePixelRatio || 1, 2))
      renderer.setSize(window.innerWidth, window.innerHeight)
      renderer.toneMapping = THREE.ACESFilmicToneMapping

      if (version === "v1") {
        renderer.toneMappingExposure = 1.15
        renderer.shadowMap.enabled = !lowPower
        renderer.shadowMap.type = THREE.PCFSoftShadowMap

        const scene = new THREE.Scene()
        scene.background = new THREE.Color("#160808")
        scene.fog = new THREE.FogExp2("#160808", 0.048)

        const camera = new THREE.PerspectiveCamera(
          window.innerWidth < 780 ? 48 : 40,
          window.innerWidth / Math.max(window.innerHeight, 1),
          0.1,
          60
        )
        camera.position.copy(V1_CAM_POS)
        camera.lookAt(V1_CAM_TARGET)

        let bloomPass: UnrealBloomPass | null = null
        if (!lowPower) {
          composer = new EffectComposer(renderer)
          composer.addPass(new RenderPass(scene, camera))
          bloomPass = new UnrealBloomPass(
            new THREE.Vector2(window.innerWidth, window.innerHeight),
            0.34,
            0.46,
            0.78
          )
          composer.addPass(bloomPass)
          composer.addPass(new OutputPass())
        }

        morphStudio = buildMorphStudioScene(scene)

        let targetProgress = 0
        let currentProgress = 0
        const mouseNdc = { x: -0.6, y: 0 }
        const mouseSmooth = { x: -0.6, y: 0 }
        const lookTarget = new THREE.Vector3()
        const clock = new THREE.Clock()

        const handlePointerMove = (e: PointerEvent) => {
          const normX = e.clientX / Math.max(window.innerWidth, 1)
          const normY = e.clientY / Math.max(window.innerHeight, 1)
          mouseNdc.x = normX * 2 - 1
          mouseNdc.y = normY * 2 - 1
          targetProgress = THREE.MathUtils.clamp((normX - 0.2) / 0.6, 0, 1)
        }

        const handleResize = () => {
          if (!renderer) return
          const w = window.innerWidth
          const h = Math.max(window.innerHeight, 1)
          camera.fov = w < 780 ? 48 : 40
          camera.aspect = w / h
          camera.updateProjectionMatrix()
          renderer.setSize(w, h)
          composer?.setSize(w, h)
          bloomPass?.setSize(w, h)
        }

        window.addEventListener("pointermove", handlePointerMove, { passive: true })
        window.addEventListener("resize", handleResize)

        const isActive = () => !disposed && !pageEl.hidden && !document.hidden && !pageEl.querySelector('#embeddedDouyinLogin:not([hidden])')
        let prevElapsed = 0
        let lastLowPowerFrame = -1

        const tick = () => {
          if (!isActive()) {
            rafId = 0
            return
          }
          rafId = window.requestAnimationFrame(tick)
          const elapsed = clock.getElapsedTime()
          if (lowPower && lastLowPowerFrame >= 0 && elapsed - lastLowPowerFrame < 0.1) {
            return
          }
          lastLowPowerFrame = elapsed

          const dt = Math.min(0.1, Math.max(0.001, elapsed - prevElapsed))
          prevElapsed = elapsed

          const lerpFactor = 1 - Math.exp(-7.5 * dt)
          currentProgress += (targetProgress - currentProgress) * lerpFactor
          if (Math.abs(targetProgress - currentProgress) < 0.002) {
            currentProgress = targetProgress
          }

          const camLerp = 1 - Math.exp(-5.0 * dt)
          mouseSmooth.x += (mouseNdc.x - mouseSmooth.x) * camLerp
          mouseSmooth.y += (mouseNdc.y - mouseSmooth.y) * camLerp

          const isNarrow = window.innerWidth < 780
          const targetX = isNarrow ? V1_CAM_TARGET.x + 0.08 : V1_CAM_TARGET.x

          camera.position.set(
            V1_CAM_POS.x + mouseSmooth.x * 0.14,
            V1_CAM_POS.y - mouseSmooth.y * 0.07,
            isNarrow ? V1_CAM_POS.z + 0.35 : V1_CAM_POS.z
          )
          lookTarget.set(
            targetX + mouseSmooth.x * 0.05,
            V1_CAM_TARGET.y - mouseSmooth.y * 0.03,
            V1_CAM_TARGET.z
          )
          camera.lookAt(lookTarget)

          morphStudio?.update(elapsed, currentProgress)

          if (composer) composer.render()
          else renderer?.render(scene, camera)
        }

        const syncPlayback = () => {
          if (isActive()) {
            if (!rafId) {
              clock.getDelta()
              rafId = window.requestAnimationFrame(tick)
            }
          } else if (rafId) {
            window.cancelAnimationFrame(rafId)
            rafId = 0
          }
        }

        const observer = new MutationObserver(syncPlayback)
        observer.observe(pageEl, { attributes: true, attributeFilter: ["hidden"], childList: true, subtree: true })
        document.addEventListener("visibilitychange", syncPlayback)

        setWebglReady(true)
        syncPlayback()

        return () => {
          disposed = true
          if (rafId) window.cancelAnimationFrame(rafId)
          observer.disconnect()
          document.removeEventListener("visibilitychange", syncPlayback)
          window.removeEventListener("pointermove", handlePointerMove)
          window.removeEventListener("resize", handleResize)
          morphStudio?.dispose()
          composer?.dispose()
          renderer?.dispose()
        }
      } else {
        renderer.toneMappingExposure = 1.05

        const scene = new THREE.Scene()
        scene.background = new THREE.Color("#05060b")
        scene.fog = new THREE.FogExp2("#05060b", 0.045)

        const camera = new THREE.PerspectiveCamera(34, window.innerWidth / Math.max(window.innerHeight, 1), 0.1, 80)
        camera.position.copy(V2_CAM_POS)
        camera.lookAt(V2_CAM_TARGET)

        let bloomPass: UnrealBloomPass | null = null
        if (!lowPower) {
          composer = new EffectComposer(renderer)
          composer.addPass(new RenderPass(scene, camera))
          bloomPass = new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), 0.62, 0.5, 1.05)
          composer.addPass(bloomPass)
          composer.addPass(new OutputPass())
        }

        liveStudio = buildLiveStudioScene(scene, renderer, { lowPower, reducedMotion })
        liveStudio.layout(camera, window.innerWidth)

        const pointer = { x: 0, y: 0 }
        const pointerSmooth = { x: 0, y: 0 }
        const lookTarget = new THREE.Vector3()
        const clock = new THREE.Clock()

        const handlePointerMove = (e: PointerEvent) => {
          pointer.x = (e.clientX / Math.max(window.innerWidth, 1)) * 2 - 1
          pointer.y = (e.clientY / Math.max(window.innerHeight, 1)) * 2 - 1
        }
        const handleResize = () => {
          if (!renderer) return
          const w = window.innerWidth
          const h = Math.max(window.innerHeight, 1)
          camera.aspect = w / h
          camera.fov = w / h < 1 ? 42 : 34
          camera.updateProjectionMatrix()
          renderer.setSize(w, h)
          composer?.setSize(w, h)
          bloomPass?.setSize(w, h)
          liveStudio?.layout(camera, w)
        }
        handleResize()

        window.addEventListener("pointermove", handlePointerMove, { passive: true })
        window.addEventListener("resize", handleResize)

        const isActive = () => !disposed && !pageEl.hidden && !document.hidden && !pageEl.querySelector('#embeddedDouyinLogin:not([hidden])')
        let prevElapsed = 0
        let lastLowPowerFrame = -1

        const tick = () => {
          if (!isActive()) {
            rafId = 0
            return
          }
          rafId = window.requestAnimationFrame(tick)
          const elapsed = clock.getElapsedTime()
          if (lowPower && lastLowPowerFrame >= 0 && elapsed - lastLowPowerFrame < 0.1) return
          lastLowPowerFrame = elapsed
          const dt = Math.min(0.1, Math.max(0.001, elapsed - prevElapsed))
          prevElapsed = elapsed

          const k = 1 - Math.exp(-4 * dt)
          pointerSmooth.x += (pointer.x - pointerSmooth.x) * k
          pointerSmooth.y += (pointer.y - pointerSmooth.y) * k

          const drift = Math.sin(elapsed * 0.12) * 0.18
          camera.position.set(
            V2_CAM_POS.x + pointerSmooth.x * 0.35 + drift,
            V2_CAM_POS.y - pointerSmooth.y * 0.18,
            V2_CAM_POS.z + Math.cos(elapsed * 0.1) * 0.1
          )
          lookTarget.set(V2_CAM_TARGET.x + pointerSmooth.x * 0.08, V2_CAM_TARGET.y - pointerSmooth.y * 0.05, V2_CAM_TARGET.z)
          camera.lookAt(lookTarget)

          liveStudio?.update(elapsed, dt, pointerSmooth)

          if (composer) composer.render()
          else renderer?.render(scene, camera)
        }

        const syncPlayback = () => {
          if (isActive()) {
            if (!rafId) rafId = window.requestAnimationFrame(tick)
          } else if (rafId) {
            window.cancelAnimationFrame(rafId)
            rafId = 0
          }
        }

        const observer = new MutationObserver(syncPlayback)
        observer.observe(pageEl, { attributes: true, attributeFilter: ["hidden"], childList: true, subtree: true })
        document.addEventListener("visibilitychange", syncPlayback)

        setWebglReady(true)
        syncPlayback()

        return () => {
          disposed = true
          if (rafId) window.cancelAnimationFrame(rafId)
          observer.disconnect()
          document.removeEventListener("visibilitychange", syncPlayback)
          window.removeEventListener("pointermove", handlePointerMove)
          window.removeEventListener("resize", handleResize)
          liveStudio?.dispose()
          composer?.dispose()
          renderer?.dispose()
        }
      }
    } catch {
      setWebglReady(false)
      return undefined
    }
  }, [version])

  return (
    <main
      ref={pageRef}
      className={`welcome-page welcome-page--${version}${webglReady ? " has-webgl" : ""}`}
      data-hero-version={version}
      id="welcomePage"
      aria-labelledby="welcomeTitle"
    >
      <div className="welcome-canvas-stage" aria-hidden="true">
        <canvas key={version} ref={canvasRef} className="welcome-canvas" />
      </div>
      <div className="welcome-vignette" aria-hidden="true" />
      {version === "v2" && <div className="welcome-grain" aria-hidden="true" />}

      {version === "v1" ? (
        <>
          <div className="welcome-v1-brand"><CompanyBrand variant="product" /></div>
          <div className="welcome-content">
            <h1 className="welcome-title" id="welcomeTitle">
              <span>让每一场直播，</span>
              <span>从容开始。</span>
            </h1>
          </div>

          <aside className="welcome-login-card" aria-label="账号登录">
            <div className="welcome-login-header">
              <span className="welcome-login-eyebrow">工作台登录</span>
              <span className="welcome-login-dot" aria-hidden="true" />
            </div>

            <button className="welcome-login" id="btnWelcomeLogin" type="button">
              <span className="welcome-login-icon" aria-hidden="true">
                <svg width="20" height="24" viewBox="0 0 24 28" fill="currentColor">
                  <path
                    d="M16.6 0h4.1c.4 3.3 2 5.5 5.3 6.4v4.2a13.7 13.7 0 0 1-5.3-2.1v10.1a9 9 0 1 1-7.7-8.9v4.3a4.7 4.7 0 1 0 3.6 4.6V0Z"
                    transform="translate(-2 1) scale(.92)"
                  />
                </svg>
              </span>
              <span id="welcomeLoginLabel">抖音账号登录</span>
              <svg
                className="welcome-login-arrow"
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                aria-hidden="true"
              >
                <path d="M5 12h14m-6-6 6 6-6 6" />
              </svg>
            </button>
            <div id="welcomeLoginMount" />
            <button className="welcome-check" id="btnWelcomeLogout" type="button" hidden>退出登录</button>
            <p className="welcome-status" id="welcomeAuthStatus" role="status" aria-live="polite" hidden />
            <button className="welcome-check" id="btnWelcomeCheckLogin" type="button" hidden>
              已完成登录，检测账号
            </button>

            <div className="welcome-login-footer">
              <button className="welcome-admin-btn" id="btnWelcomeAdmin" data-open-admin="true" type="button">
                <ShieldCheck size={13} aria-hidden="true" />
                <span>Admin 登录</span>
              </button>
            </div>
          </aside>
        </>
      ) : (
        <>
          <header className="welcome-nav">
            <div className="welcome-brand">
              <CompanyBrand variant="product" />
            </div>
            <button className="welcome-admin-btn" id="btnWelcomeAdmin" data-open-admin="true" type="button">
              <ShieldCheck size={13} aria-hidden="true" />
              <span>Admin 登录</span>
            </button>
          </header>

          <section className="welcome-content">
            <h1 className="welcome-title" id="welcomeTitle">
              <span>直播间不打烊，</span>
              <span className="welcome-title-accent">AI 替你开口。</span>
            </h1>

            <div className="welcome-cta">
              <button className="welcome-login" id="btnWelcomeLogin" type="button">
                <span className="welcome-login-icon" aria-hidden="true">
                  <svg width="20" height="22" viewBox="0 0 24 28">
                    <path
                      className="dy-cyan"
                      d="M16.6 0h4.1c.4 3.3 2 5.5 5.3 6.4v4.2a13.7 13.7 0 0 1-5.3-2.1v10.1a9 9 0 1 1-7.7-8.9v4.3a4.7 4.7 0 1 0 3.6 4.6V0Z"
                      transform="translate(-3.2 0) scale(.92)"
                    />
                    <path
                      className="dy-pink"
                      d="M16.6 0h4.1c.4 3.3 2 5.5 5.3 6.4v4.2a13.7 13.7 0 0 1-5.3-2.1v10.1a9 9 0 1 1-7.7-8.9v4.3a4.7 4.7 0 1 0 3.6 4.6V0Z"
                      transform="translate(-1.6 2) scale(.92)"
                    />
                    <path
                      className="dy-white"
                      d="M16.6 0h4.1c.4 3.3 2 5.5 5.3 6.4v4.2a13.7 13.7 0 0 1-5.3-2.1v10.1a9 9 0 1 1-7.7-8.9v4.3a4.7 4.7 0 1 0 3.6 4.6V0Z"
                      transform="translate(-2.4 1) scale(.92)"
                    />
                  </svg>
                </span>
                <span id="welcomeLoginLabel">抖音账号登录</span>
                <svg
                  className="welcome-login-arrow"
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  aria-hidden="true"
                >
                  <path d="M5 12h14m-6-6 6 6-6 6" />
                </svg>
              </button>
              <div id="welcomeLoginMount" />
              <button className="welcome-check" id="btnWelcomeLogout" type="button" hidden>退出登录</button>
              <p className="welcome-status" id="welcomeAuthStatus" role="status" aria-live="polite" hidden />
              <button className="welcome-check" id="btnWelcomeCheckLogin" type="button" hidden>
                已完成登录，检测账号
              </button>
            </div>

            <ol className="welcome-flow" aria-label="AI 直播工作流程">
              {FLOW_STEPS.map(({ icon: Icon, title, desc }, i) => (
                <li key={title} className="welcome-flow-step" style={{ ["--i" as string]: i }}>
                  <span className="welcome-flow-icon" aria-hidden="true">
                    <Icon size={16} strokeWidth={1.8} />
                  </span>
                  <span className="welcome-flow-text">
                    <strong>{title}</strong>
                    <small>{desc}</small>
                  </span>
                </li>
              ))}
            </ol>
          </section>
        </>
      )}

      {/* Bottom-right drop-up hero version switcher */}
      <div
        ref={pickerRef}
        className={`welcome-version-picker${menuOpen ? " is-open" : ""}`}
      >
        <div
          className="welcome-version-menu"
          id="welcomeVersionMenu"
          role="listbox"
          aria-label="版本选择"
          aria-hidden={!menuOpen}
        >
          {HERO_VERSIONS.map((id) => {
            const active = id === version
            return (
              <button
                key={id}
                type="button"
                role="option"
                aria-selected={active}
                className={`welcome-version-option${active ? " is-active" : ""}`}
                onClick={() => handleSelectVersion(id)}
              >
                <span className="welcome-version-label">{id}</span>
                <span className="welcome-version-check" aria-hidden="true">
                  {active && <Check size={13} strokeWidth={2.5} />}
                </span>
              </button>
            )
          })}
        </div>

        <button
          type="button"
          className="welcome-version-trigger"
          id="btnWelcomeVersionTrigger"
          aria-haspopup="listbox"
          aria-expanded={menuOpen}
          aria-controls="welcomeVersionMenu"
          onClick={() => setMenuOpen((prev) => !prev)}
        >
          <span className="welcome-version-trigger-code">{version}</span>
          <ChevronUp size={14} className="welcome-version-trigger-chevron" aria-hidden="true" />
        </button>
      </div>
    </main>
  )
}
