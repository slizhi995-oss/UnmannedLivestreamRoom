import { ShieldCheck } from "lucide-react"

export function WelcomeHero() {
  return (
    <main className="welcome-page" id="welcomePage" aria-labelledby="welcomeTitle">
      <div className="welcome-content">
        <h1 className="welcome-title" id="welcomeTitle">
          <span>让每一场直播，</span>
          <span>从容开始。</span>
        </h1>
        <div className="welcome-login-card">
          <button className="welcome-login" id="btnWelcomeLogin" type="button">
            <span className="welcome-login-icon" aria-hidden="true">
              <svg width="24" height="28" viewBox="0 0 24 28" fill="currentColor"><path d="M16.6 0h4.1c.4 3.3 2 5.5 5.3 6.4v4.2a13.7 13.7 0 0 1-5.3-2.1v10.1a9 9 0 1 1-7.7-8.9v4.3a4.7 4.7 0 1 0 3.6 4.6V0Z" transform="translate(-2 1) scale(.92)" /></svg>
            </span>
            <span id="welcomeLoginLabel">抖音账号登录</span>
            <svg className="welcome-login-arrow" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M5 12h14m-6-6 6 6-6 6" /></svg>
          </button>
          <p className="welcome-status" id="welcomeAuthStatus" role="status" aria-live="polite" hidden></p>
          <button className="welcome-check" id="btnWelcomeCheckLogin" type="button" hidden>已完成登录，检测账号</button>
        </div>
        <button className="welcome-admin-btn" id="btnWelcomeAdmin" data-open-admin="true" type="button">
          <ShieldCheck size={14} aria-hidden="true" />
          <span>Admin 登录</span>
        </button>
      </div>
    </main>
  )
}
