import { useEffect, useRef, useState } from "react"
import { ShieldCheck } from "lucide-react"
import * as THREE from "three"
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js"
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js"
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js"
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js"
import { buildMorphStudioScene, type MorphStudioController } from "./hero/morph-studio-builder"

const HERO_CAM_POS = new THREE.Vector3(0.08, 1.48, 3.25)
const HERO_CAM_TARGET = new THREE.Vector3(0.78, 1.08, -0.15)

export function WelcomeHero() {
  const pageRef = useRef<HTMLElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const [webglReady, setWebglReady] = useState(false)

  useEffect(() => {
    const pageEl = pageRef.current
    const canvas = canvasRef.current
    if (!pageEl || !canvas) return

    let renderer: THREE.WebGLRenderer | null = null
    let composer: EffectComposer | null = null
    let studio: MorphStudioController | null = null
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
      const isSoftwareWebgl = /swiftshader|llvmpipe|software|basic render/i.test(rendererName)

      renderer.setPixelRatio(isSoftwareWebgl ? 1 : Math.min(window.devicePixelRatio || 1, 2))
      renderer.setSize(window.innerWidth, window.innerHeight)
      renderer.toneMapping = THREE.ACESFilmicToneMapping
      renderer.toneMappingExposure = 1.15
      renderer.shadowMap.enabled = !isSoftwareWebgl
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
      camera.position.copy(HERO_CAM_POS)
      camera.lookAt(HERO_CAM_TARGET)

      let bloomPass: UnrealBloomPass | null = null
      if (!isSoftwareWebgl) {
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

      studio = buildMorphStudioScene(scene)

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

      const isActive = () => !disposed && !pageEl.hidden && !document.hidden
      let prevElapsed = 0
      let lastSoftwareFrame = -1

      const tick = () => {
        if (!isActive()) {
          rafId = 0
          return
        }
        rafId = window.requestAnimationFrame(tick)
        const elapsed = clock.getElapsedTime()
        if (isSoftwareWebgl && lastSoftwareFrame >= 0 && elapsed - lastSoftwareFrame < 0.1) {
          return
        }
        lastSoftwareFrame = elapsed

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
        const targetX = isNarrow ? HERO_CAM_TARGET.x + 0.08 : HERO_CAM_TARGET.x

        camera.position.set(
          HERO_CAM_POS.x + mouseSmooth.x * 0.14,
          HERO_CAM_POS.y - mouseSmooth.y * 0.07,
          isNarrow ? HERO_CAM_POS.z + 0.35 : HERO_CAM_POS.z
        )
        lookTarget.set(
          targetX + mouseSmooth.x * 0.05,
          HERO_CAM_TARGET.y - mouseSmooth.y * 0.03,
          HERO_CAM_TARGET.z
        )
        camera.lookAt(lookTarget)

        studio?.update(elapsed, currentProgress)

        if (composer) {
          composer.render()
        } else {
          renderer?.render(scene, camera)
        }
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
      observer.observe(pageEl, { attributes: true, attributeFilter: ["hidden"] })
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
        studio?.dispose()
        composer?.dispose()
        renderer?.dispose()
      }
    } catch {
      setWebglReady(false)
      return undefined
    }
  }, [])

  return (
    <main
      ref={pageRef}
      className={`welcome-page${webglReady ? " has-webgl" : ""}`}
      id="welcomePage"
      aria-labelledby="welcomeTitle"
    >
      <div className="welcome-canvas-stage" aria-hidden="true">
        <canvas ref={canvasRef} className="welcome-canvas" />
      </div>
      <div className="welcome-vignette" aria-hidden="true" />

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
    </main>
  )
}
