import { COMPANY_NAME } from './lib/brand'
import { browserAudioClientId } from './components/browser-audio-player'
import { createAdminController } from './admin-controller'
import { createKnowledgeController } from './knowledge-controller'
import { createCommentAnalysisController } from './comment-analysis-controller'
import { COSYVOICE_PRESET_CATEGORIES, COSYVOICE_PRESET_VOICES, findPresetVoice } from '../../shared/cosyvoice-voices.mjs'
import { HOST_PERSONAS, validatePersona } from '../../shared/host-personas.mjs'

// 工作台单点登录幂等标记(模块级)：ticket 一次性消费，重复初始化或组件重挂载都不会二次提交。
let workbenchSsoConsumed = false;

export function initializeConsole() {
  "use strict";

  let TOKEN = window.__ASSISTANT_TOKEN__ || new URLSearchParams(location.search).get("token") || sessionStorage.getItem("live-assistant-token") || "";
  if (TOKEN) sessionStorage.setItem("live-assistant-token", TOKEN);
  if (location.search.includes("token=")) {
    try {
      const cleanUrl = location.pathname + location.hash;
      history.replaceState(null, "", cleanUrl);
    } catch (_) {}
  }

  // ------------------------------------------------------------------
  // 工作台单点登录(2026-12-11)：门户点击「无人直播间」卡片跳转 /ai-living/?ticket=<48位hex>。
  // 应用启动最早期消费：已有本地会话(TOKEN)则仅抹参直进；否则先挂全屏过渡加载态(不闪欢迎
  // 登录页)，POST /api/auth/sso 换会话后按正常登录方式持久化；失败抹参落欢迎页，仍可手动登录。
  // ------------------------------------------------------------------
  const SSO_TICKET = (() => { try { return (new URLSearchParams(location.search).get("ticket") || "").trim(); } catch (_) { return ""; } })();
  let ssoFailed = false;
  const stripSsoTicket = () => {
    try {
      const clean = new URL(location.href);
      if (!clean.searchParams.has("ticket")) return;
      clean.searchParams.delete("ticket");
      history.replaceState(null, "", clean.pathname + clean.search + clean.hash);
    } catch (_) {}
  };
  const showSsoTransition = () => {
    const el = document.createElement("div");
    el.className = "sso-transition";
    el.setAttribute("role", "status");
    el.innerHTML = '<div class="sso-transition-card"><span class="sso-transition-spinner" aria-hidden="true"></span><strong>正在通过工作台进入无人直播间…</strong><p>单点登录校验中，请稍候。</p></div>';
    document.body.appendChild(el);
    return el;
  };
  async function bootstrapWorkbenchSso() {
    if (workbenchSsoConsumed || !SSO_TICKET) return;
    workbenchSsoConsumed = true;
    stripSsoTicket();
    if (TOKEN) return; // 已有本地会话(启动注入/历史标签页)，不再重复消费票据
    const overlay = showSsoTransition();
    let failureMessage = "";
    try {
      const res = await fetch("/api/auth/sso", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ticket: SSO_TICKET }),
        cache: "no-store",
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok && typeof data.token === "string" && data.token) {
        // 与正常登录同路持久化：控制台令牌存 sessionStorage(同一 "live-assistant-token" 键)；
        // workbench 管理员加发 Admin 会话(同一 "live-admin-token" 键)，打开 /admin 无需再输密码。
        sessionStorage.setItem("live-assistant-token", data.token);
        if (data.admin_token) sessionStorage.setItem("live-admin-token", data.admin_token);
        TOKEN = data.token;
      } else {
        failureMessage = data?.error || "单点登录票据无效或已过期，请从工作台重新进入。";
      }
    } catch (error) {
      failureMessage = error?.message || "单点登录票据无效或已过期，请从工作台重新进入。";
    } finally {
      overlay.remove();
    }
    if (failureMessage) {
      ssoFailed = true;
      showToast(failureMessage, "error", 0);
    }
  }

  let serverState = null;
  let dirty = false;
  let logFilter = "all";
  let sse = null;
  let scriptGenerating = false;
  let scriptResultReady = false;
  let welcomePhase = "idle";
  let loginRequestPending = false;
  let logoutRequestPending = false;
  let authOperation = 0;
  let adminReturnTarget = "workspace";
  let presetVoices = COSYVOICE_PRESET_VOICES;
  let presetCategories = COSYVOICE_PRESET_CATEGORIES;
  let presetServiceReady = false;
  let selectedVoiceId = null;
  let exampleVoiceId = "", cloneVoiceId = "", clonePreviewVoiceId = "";
  let voiceSelectionPending = false;
  let voiceDraftDirty = false;
  let presetFilterCategory = "all";
  let presetFilterQuery = "";
  let lastPresetRenderKey = "";
  let lastWorkspaceVoiceOptionsKey = "";
  let sampleAudio = null;
  let sampleAudioVoiceId = "";
  let runtimeSettingsPending = false;
  let broadcastTogglePending = false;
  let broadcastIntervalDirty = false;
  let liveScriptPending = false;
  let liveScriptUnapplied = false;
  let liveScriptEditRevision = 0;
  let liveScriptInvalidateQueued = false;
  let liveScriptInvalidateQueue = Promise.resolve();
  let wasRunning = false;
  let liveFullscreen = false;
  let enteredDocFullscreen = false;
  let selectedKnowledgeDocIds = new Set();
  let lastKnowledgeDocsKey = "";
  let knowledgeSelectionRevision = 0;
  let knowledgeSelectionPending = 0;
  let knowledgeSelectionQueue = Promise.resolve();
  let knowledgeSelectionError = null;
  let knowledgeSelectionKey = "[]";

  const $ = (id) => document.getElementById(id);
  const qsa = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const knowledgeController = createKnowledgeController({ apiPost, renderRuntimeState, encodeBufferToBase64 });
  const commentAnalysisController = createCommentAnalysisController({ apiPost, showToast, onStateUpdate: renderRuntimeState });

  const isAdminRoute = () =>
    location.pathname === "/admin" || location.pathname === "/admin/" || location.hash === "#admin";

  function enterWorkspace() {
    if (!serverState?.room?.account?.logged_in) {
      showWelcome();
      return false;
    }
    $("welcomePage").hidden = true;
    $("adminPage").hidden = true;
    $("workspacePage").hidden = false;
    document.title = `${COMPANY_NAME} · 网页控制台`;
    const heading = document.querySelector(".tab-panel.active h1");
    if (heading) { heading.setAttribute("tabindex", "-1"); heading.focus({ preventScroll: true }); }
    return true;
  }

  function showWelcome() {
    $("adminPage").hidden = true;
    $("workspacePage").hidden = true;
    $("welcomePage").hidden = false;
    document.title = `${COMPANY_NAME} · 欢迎`;
  }

  function renderSidebarAccount(account = {}) {
    const loggedIn = !!account.logged_in;
    const nickname = String(account.nickname || "").trim();
    const platformId = String(account.platform_id || "").trim();
    const userId = String(account.user_id || "").trim();
    const avatarUrl = String(account.avatar_url || "").trim();

    const nameEl = $("sidebarAccountNickname");
    const statusEl = $("sidebarAccountStatus");
    const statusTextEl = $("sidebarAccountStatusText");
    const metaEl = $("sidebarAccountMeta");
    const avatarImg = $("sidebarAccountAvatarImg");
    const avatarFallback = $("sidebarAccountAvatarFallback");
    const cardEl = $("sidebarAccountCard");

    if (nameEl) {
      nameEl.textContent = loggedIn ? (nickname || "抖音用户") : "未登录";
      nameEl.title = loggedIn ? (nickname || "抖音用户") : "未登录";
    }
    if (statusEl && statusTextEl) {
      statusEl.dataset.loggedIn = String(loggedIn);
      statusTextEl.textContent = loggedIn ? "已登录" : "未登录";
    }
    if (metaEl) {
      const metaText = !loggedIn
        ? "请先登录抖音账号"
        : platformId
          ? `抖音号：${platformId}`
          : userId
            ? `账号 ID：${userId}`
            : "抖音账号已绑定";
      metaEl.textContent = metaText;
      metaEl.title = metaText;
    }
    if (avatarFallback) {
      avatarFallback.textContent = loggedIn && nickname ? Array.from(nickname)[0] : "抖";
    }
    if (avatarImg && avatarFallback) {
      if (loggedIn && /^https?:\/\//i.test(avatarUrl)) {
        if (avatarImg.getAttribute("src") !== avatarUrl) {
          avatarImg.src = avatarUrl;
        }
        avatarImg.hidden = false;
        avatarFallback.hidden = true;
      } else {
        avatarImg.removeAttribute("src");
        avatarImg.hidden = true;
        avatarFallback.hidden = false;
      }
    }
    if (cardEl) {
      cardEl.dataset.loggedIn = String(loggedIn);
    }
  }

  function renderAccountEntries(account, busy) {
    const loggedIn = !!account.logged_in;
    const loggingOut = logoutRequestPending || serverState?.runtime?.logging_out;
    $("btnWelcomeLogin").disabled = loggingOut || !loggedIn && (busy || loginRequestPending);
    $("btnWelcomeLogin").setAttribute("aria-busy", String(loginRequestPending));
    $("btnWelcomeCheckLogin").disabled = busy || loginRequestPending;
    $("welcomeLoginLabel").textContent = loggedIn ? "继续进入工作台" : (loginRequestPending ? "正在打开登录网页…" : "抖音账号登录");
    if ($("mobileAccountNickname")) $("mobileAccountNickname").textContent = loggedIn ? account.nickname || "抖音用户" : "未登录";
    for (const id of ["btnDouyinLogout", "btnMobileDouyinLogout", "btnWelcomeLogout"]) {
      const button = $(id);
      if (!button) continue;
      button.hidden = !loggedIn && !loggingOut && !(id === "btnWelcomeLogout" && (loginRequestPending || welcomePhase === "waiting"));
      button.disabled = !!loggingOut;
      button.textContent = loggingOut ? "正在退出…" : loggedIn ? "退出登录" : "取消登录";
    }
    if (loggedIn) {
      $("welcomeAuthStatus").hidden = true;
      $("btnWelcomeCheckLogin").hidden = true;
      // Account confirmation can arrive from a restored session or another
      // tab, without this page having initiated the login request.
      if (!loggingOut && !isAdminRoute() && !$("welcomePage").hidden) {
        enterWorkspace();
      }
    } else {
      if (!$("workspacePage").hidden) {
        welcomePhase = "idle";
        showWelcome();
        $("welcomeAuthStatus").hidden = false;
        $("welcomeAuthStatus").textContent = account.message || "抖音登录已失效，请重新登录。";
        $("welcomeAuthStatus").removeAttribute("data-state");
        $("btnWelcomeCheckLogin").hidden = true;
      } else if (welcomePhase === "waiting") {
        $("welcomeAuthStatus").hidden = false;
        $("welcomeAuthStatus").textContent = account.message || "请在打开的浏览器窗口登录抖音。";
        $("btnWelcomeCheckLogin").hidden = false;
      }
    }
    renderSidebarAccount(account);
  }

  async function openDouyinLogin({ fromWelcome = false } = {}) {
    if (fromWelcome && serverState?.room?.account?.logged_in) { enterWorkspace(); return; }
    if (loginRequestPending) return;
    const operation = ++authOperation;
    if (fromWelcome) {
      welcomePhase = "opening";
      $("welcomeAuthStatus").hidden = false;
      $("welcomeAuthStatus").textContent = "正在打开抖音登录…";
      $("welcomeAuthStatus").removeAttribute("data-state");
    }
    loginRequestPending = true;
    if (serverState) renderRuntimeState(serverState);
    try {
      const res = await apiPost("/api/douyin/login", {}, null, AbortSignal.timeout(45000));
      if (operation !== authOperation) return;
      if (fromWelcome) welcomePhase = "waiting";
      renderRuntimeState(res.state);
      if (res.room.login_mode === 'embedded' && (!res.room.account.logged_in || ["login_required", "verification"].includes(res.room.status)))
        window.dispatchEvent(new CustomEvent("assistant-room-view", { detail: "login" }));
      if (!fromWelcome) showToast(res.room.account.message, res.room.account.logged_in ? "success" : "info", 6500);
    } catch (error) {
      if (operation !== authOperation) return;
      if (fromWelcome) {
        welcomePhase = "error";
        $("welcomeAuthStatus").hidden = false;
        $("welcomeAuthStatus").textContent = `登录未完成：${error.message}。请重试。`;
        $("welcomeAuthStatus").dataset.state = "error";
      } else showToast(error.message, "error");
    } finally {
      if (operation === authOperation) {
        loginRequestPending = false;
        if (serverState) renderRuntimeState(serverState);
      }
    }
  }

  async function logoutDouyin() {
    if (logoutRequestPending) return;
    ++authOperation;
    loginRequestPending = false;
    logoutRequestPending = true;
    welcomePhase = "idle";
    stopSampleAudio();
    if (serverState) renderRuntimeState(serverState);
    try {
      const res = await apiPost("/api/douyin/logout");
      renderRuntimeState(res.state);
      $("inpRoomUrl").value = "";
      setLiveFullscreen(false);
      showWelcome();
      $("welcomeAuthStatus").hidden = false;
      $("welcomeAuthStatus").textContent = "已退出登录，抖音会话已清除。";
      $("welcomeAuthStatus").removeAttribute("data-state");
      showToast("已退出抖音登录", "success");
    } catch (error) { showToast(`退出登录未完成：${error.message}`, "error"); }
    finally {
      logoutRequestPending = false;
      if (serverState) renderRuntimeState(serverState);
    }
  }

  // ------------------------------------------------------------------
  // Toast Notifications
  // ------------------------------------------------------------------
  function showToast(message, type = "info", duration = 4200) {
    const stack = $("toastStack");
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    const span = document.createElement("span");
    span.textContent = message;
    const close = document.createElement("button");
    close.className = "toast-close";
    close.type = "button";
    close.textContent = "×";
    close.onclick = () => el.remove();
    el.append(span, close);
    stack.appendChild(el);
    if (duration > 0) {
      setTimeout(() => el.remove(), duration);
    }
    return el;
  }

  // ------------------------------------------------------------------
  // HTTP Client
  // ------------------------------------------------------------------
  async function apiGet(path) {
    const res = await fetch(path, {
      headers: { "X-Assistant-Token": TOKEN },
      cache: "no-store",
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      throw new Error(data.error || `请求失败 (${res.status})`);
    }
    return data;
  }

  async function apiPost(path, body = {}, buttonEl = null, signal = undefined) {
    let prevText = "";
    if (buttonEl) {
      prevText = buttonEl.textContent;
      buttonEl.disabled = true;
    }
    try {
      // Route new playback to the page where the user starts or previews it.
      // Idle tabs and ordinary navigation must not steal an ongoing broadcast.
      const playsAudio = ["/api/start", "/api/broadcast/play", "/api/try-speech", "/api/test-tablet-audio", "/api/voice/try"].includes(path)
        || (path === "/api/runtime-settings" && body.comment_replies_enabled === true);
      if (playsAudio) await apiPost("/api/audio/claim", { client: browserAudioClientId }, null, signal);
      const res = await fetch(path, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Assistant-Token": TOKEN,
        },
        body: JSON.stringify(body),
        signal,
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `操作失败 (${res.status})`);
      }
      return data;
    } finally {
      if (buttonEl) {
        buttonEl.disabled = false;
        buttonEl.textContent = prevText;
        if (serverState) renderRuntimeState(serverState);
      }
    }
  }

  // ------------------------------------------------------------------
  // Navigation
  // ------------------------------------------------------------------
  function setLiveFullscreen(flag, { syncNative = true } = {}) {
    liveFullscreen = Boolean(flag);
    $("workspacePage")?.classList.toggle("is-live-fullscreen", liveFullscreen);
    const btn = $("btnLiveFullscreen");
    if (btn) {
      btn.textContent = liveFullscreen ? "退出全屏" : "全屏";
      btn.setAttribute("aria-pressed", String(liveFullscreen));
    }
    if (!syncNative) return;
    if (liveFullscreen) {
      if (document.fullscreenElement !== document.documentElement) {
        try {
          const req = document.documentElement.requestFullscreen?.();
          if (req && typeof req.then === "function") {
            req.then(() => { enteredDocFullscreen = true; }).catch(() => {});
          }
        } catch (_) {}
      } else {
        enteredDocFullscreen = true;
      }
    } else {
      enteredDocFullscreen = false;
      if (document.fullscreenElement === document.documentElement) {
        try {
          document.exitFullscreen?.()?.catch?.(() => {});
        } catch (_) {}
      }
    }
  }

  function switchTab(tabId, scrollTarget) {
    if (tabId === "product" && blockLiveVoiceSettings()) return;
    if (tabId !== "overview" && liveFullscreen) setLiveFullscreen(false);
    qsa(".nav-item").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === tabId);
    });
    qsa(".tab-panel").forEach((panel) => {
      panel.classList.toggle("active", panel.id === `tab-${tabId}`);
    });
    if (scrollTarget) $(scrollTarget)?.scrollIntoView({ block: "start" });
  }

  function blockLiveVoiceSettings() {
    if (!serverState?.runtime?.running && !serverState?.runtime?.starting) return false;
    showToast("现在已经开播了，请先停止直播后再设置音色。", "info");
    return true;
  }

  function closeLiveVoiceSettings() {
    if ($("liveVoicePanel")) $("liveVoicePanel").hidden = true;
    $("liveScriptPanel")?.classList.remove("is-voice-settings-open");
    $("btnToggleLiveVoice")?.setAttribute("aria-expanded", "false");
    $("btnToggleLiveVoice")?.classList.remove("active");
  }

  function switchWorkspaceStage(stage) {
    if (stage !== "live" && liveFullscreen) setLiveFullscreen(false);
    const overview = $("tab-overview");
    if (overview) overview.dataset.stage = stage;
    const isLive = stage === "live";
    const front = $("roomConnection");
    const back = $("liveRoomCard");
    if (front) {
      front.inert = isLive;
      front.setAttribute("aria-hidden", String(isLive));
    }
    if (back) {
      back.inert = !isLive;
      back.setAttribute("aria-hidden", String(!isLive));
    }
    window.dispatchEvent(new CustomEvent("assistant-workspace-stage", { detail: stage }));
  }

  // ------------------------------------------------------------------
  // Dirty Flag & Payload Collection
  // ------------------------------------------------------------------
  function setDirty(flag) {
    dirty = flag;
    $("workspacePage").dataset.dirty = String(dirty);
  }

  function syncScriptResultVisibility() {
    const visible = scriptResultReady && selectedKnowledgeDocIds.size === 1;
    $("scriptGenerationResult").hidden = !visible;
    $("segmentCountBadge").hidden = !visible;
  }

  function updateSegmentPreview() {
    syncScriptResultVisibility();
    const text = $("inpProdPoints").value || "";
    $("inpLiveScript").value = text;
    const segments = text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    $("liveScriptCount").textContent = `${segments.length} 段`;
    $("segmentCountBadge").textContent = `${segments.length} 段`;
    const list = $("segmentPreviewList");
    list.innerHTML = "";
    segments.forEach((seg, idx) => {
      const item = document.createElement("div");
      item.className = "segment-item";
      const num = document.createElement("span");
      num.className = "segment-index";
      num.textContent = `#${idx + 1}`;
      const body = document.createElement("span");
      body.textContent = seg;
      item.append(num, body);
      list.appendChild(item);
    });
  }

  function collectPayload(extra = {}) {
    const currentCloneId = selectedVoiceId ?? serverState?.settings?.clone_voice_id ?? "";
    const baseProduct = serverState?.product || {};

    const payload = {
      knowledge_doc_ids: [...selectedKnowledgeDocIds],
      product: {
        name: baseProduct.name || "直播商品",
        brand: baseProduct.brand || "",
        description: baseProduct.description || "",
        price: baseProduct.price || "以商品详情页为准",
        spec: baseProduct.spec || "",
        material: baseProduct.material || "",
        shipping: baseProduct.shipping || "",
        aftersales: baseProduct.aftersales || "",
        points: $("inpProdPoints").value.trim(),
        faq: baseProduct.faq || "",
      },
      settings: {
        ...collectPersona(),
        broadcast_enabled: true,
        reply_audio: true,
        comment_replies_enabled: $("chkCommentReplies").checked,
        speech_seconds: $("inpBroadcastInterval").value,
        text_replies_enabled: false,
        work_mode: serverState?.settings?.work_mode || "tablet",
        room_url: $("inpRoomUrl").value.trim(),
        speech_provider: serverState?.settings?.speech_provider || "system",
        voice: serverState?.settings?.voice || "",
        speech_rate: serverState?.settings?.speech_rate ?? 0,
        reference_audio: $("inpRefAudioPath").value.trim(),
        clone_voice_id: currentCloneId,
        clone_speed: Number($("inpCloneSpeed").value),
      },
      ...extra,
    };
    return payload;
  }

  // ------------------------------------------------------------------
  // State Hydration & Rendering
  // ------------------------------------------------------------------
  function hydrateForm(state) {
    const p = state.product;
    const s = state.settings;
    $("selHostPersona").value = s.host_persona || "general";
    $("inpHostPersonaPrompt").value = s.host_persona_prompt || "";
    renderPersonaFields();
    if (!knowledgeSelectionPending) {
      selectedKnowledgeDocIds = new Set(s.knowledge_doc_ids || []);
      knowledgeSelectionKey = JSON.stringify([...selectedKnowledgeDocIds].sort());
      syncKnowledgeDocSelection();
    }

    $("inpRoomUrl").value = s.room_url || "";
    if (!runtimeSettingsPending) $("chkCommentReplies").checked = Boolean(s.comment_replies_enabled);
    if (!broadcastIntervalDirty) $("inpBroadcastInterval").value = s.speech_seconds ?? 5;

    $("inpProdPoints").value = p.points || "";
    scriptResultReady = selectedKnowledgeDocIds.size === 1 && Boolean(p.points?.trim());
    updateSegmentPreview();

    syncVoiceField("refAudioPathId", s.reference_audio || "");
    syncVoiceField("speedId", s.clone_speed ?? 1.0);
    voiceDraftDirty = false;
    selectedVoiceId = s.clone_voice_id || "";
    syncVoiceTableSelection(selectedVoiceId);

    setDirty(false);
  }

  function collectPersona() {
    return { host_persona: $("selHostPersona").value, host_persona_prompt: $("inpHostPersonaPrompt").value.trim() };
  }

  function renderPersonaFields() {
    const id = $("selHostPersona").value;
    $("customPersonaFields").hidden = id !== "custom";
    $("hostPersonaDescription").textContent = HOST_PERSONAS.find(persona => persona.id === id)?.description || "自行编写提示词，设定主播的角色定位和表达风格。";
  }

  const KNOWLEDGE_DOC_TARGETS = [
    { listId: "scriptKnowledgeDocList", inputName: "script_knowledge_doc", selectionId: "scriptKnowledgeSelection", clearId: "btnClearSelectedDocs" },
    { listId: "liveScriptKnowledgeDocList", inputName: "live_script_knowledge_doc", selectionId: "liveScriptKnowledgeSelection", clearId: "btnLiveClearSelectedDocs" },
  ];

  const VOICE_TARGETS = [
    {
      selectId: "selWorkspaceVoice",
      cloneSelectId: "selCloneVoice",
      samplePlayId: "btnVoiceOriginal",
      clonePlayId: "btnCloneVoicePlay",
      speedId: "inpCloneSpeed",
      summaryId: "selectedVoiceSummary",
      categoryPillsId: "presetVoiceCategoryPills",
      searchId: "inpPresetVoiceSearch",
      presetBodyId: "presetVoicesBody",
      presetCountId: "presetVoiceCountBadge",
      radioName: "selected_clone_voice",
      dropZoneId: "audioDropZone",
      fileInputId: "inpAudioFileUpload",
      refAudioPathId: "inpRefAudioPath",
      sampleInfoId: "sampleInfoText",
      cloneNameId: "inpCloneName",
      createBtnId: "btnCreateClone",
      syncBtnId: "btnSyncVoices",
      refreshBtnId: "btnRefreshClone",
      trySelectedBtnId: "btnTryCloneSpeech",
      useSelectedBtnId: "btnUseCloneVoice",
      tryUploadedBtnId: "btnTryUploadedVoice",
      useUploadedBtnId: "btnUseUploadedVoice",
      uploadPanelId: "cloneVoiceUploadPanel",
      uploadStatusId: "cloneUploadStatus",
      uploadToggleId: "btnToggleCloneUpload",
      cloneCountId: "cloneVoiceCountBadge",
    },
    {
      selectId: "liveSelWorkspaceVoice",
      cloneSelectId: "liveSelCloneVoice",
      samplePlayId: "liveBtnVoiceOriginal",
      clonePlayId: "liveBtnCloneVoicePlay",
      speedId: "liveInpCloneSpeed",
      summaryId: "liveSelectedVoiceSummary",
      categoryPillsId: "livePresetVoiceCategoryPills",
      searchId: "liveInpPresetVoiceSearch",
      presetBodyId: "livePresetVoicesBody",
      presetCountId: "livePresetVoiceCountBadge",
      radioName: "live_selected_clone_voice",
      dropZoneId: "liveAudioDropZone",
      fileInputId: "liveInpAudioFileUpload",
      refAudioPathId: "liveInpRefAudioPath",
      sampleInfoId: "liveSampleInfoText",
      cloneNameId: "liveInpCloneName",
      createBtnId: "liveBtnCreateClone",
      syncBtnId: "liveBtnSyncVoices",
      refreshBtnId: "liveBtnRefreshClone",
      trySelectedBtnId: "liveBtnTryCloneSpeech",
      useSelectedBtnId: "liveBtnUseCloneVoice",
      tryUploadedBtnId: "liveBtnTryUploadedVoice",
      useUploadedBtnId: "liveBtnUseUploadedVoice",
      uploadPanelId: "liveCloneVoiceUploadPanel",
      uploadStatusId: "liveCloneUploadStatus",
      uploadToggleId: "liveBtnToggleCloneUpload",
      cloneCountId: "liveCloneVoiceCountBadge",
    },
  ];

  function syncVoiceField(key, value, sourceEl = null) {
    for (const target of VOICE_TARGETS) {
      const el = $(target[key]);
      if (el && el !== sourceEl) el.value = value;
    }
  }

  function syncKnowledgeDocSelection(hasDocs) {
    syncScriptResultVisibility();
    for (const target of KNOWLEDGE_DOC_TARGETS) {
      const container = $(target.listId);
      const clearBtn = $(target.clearId);
      if (clearBtn) clearBtn.disabled = (typeof hasDocs === "boolean" && !hasDocs) || !selectedKnowledgeDocIds.size;
      const names = (serverState?.knowledge?.documents || []).filter(doc => selectedKnowledgeDocIds.has(doc.id)).map(doc => doc.filename);
      if ($(target.selectionId)) $(target.selectionId).textContent = names.length === 1 ? `当前商品文档：${names[0]}。话术和评论回复仅使用此文档。` : names.length > 1 ? "旧版选择包含多份文档，请重新选择当前商品，避免混入其他商品。" : "当前未选择商品文档；每次只使用一份文档。";
      if (!container) continue;
      qsa(`input[name="${target.inputName}"]`, container).forEach((cb) => {
        cb.checked = selectedKnowledgeDocIds.has(cb.value);
        cb.closest(".script-knowledge-item")?.classList.toggle("selected", cb.checked);
      });
    }
  }

  function isLiveScriptApplied() {
    return Boolean(
      serverState?.runtime?.running &&
      serverState?.runtime?.broadcast_script_applied &&
      !liveScriptUnapplied &&
      $("inpLiveScript")?.value.trim()
    );
  }

  function invalidateLiveScript({ syncServer = true } = {}) {
    liveScriptEditRevision++;
    liveScriptUnapplied = true;
    const broadcastSwitch = $("chkBroadcastPlayback");
    if (broadcastSwitch && !broadcastTogglePending) {
      broadcastSwitch.checked = false;
    }
    if ($("liveScriptStatus") && !liveScriptPending) {
      $("liveScriptStatus").textContent = $("inpLiveScript")?.value.trim()
        ? "话术有未应用的修改，请点击“应用话术”后再开启播报。"
        : "请根据当前知识库生成并应用话术，再开启播报。";
    }
    const rt = serverState?.runtime;
    if (syncServer && rt?.running && (rt.broadcast_script_applied || !rt.broadcast_manual_paused) && !liveScriptInvalidateQueued) {
      liveScriptInvalidateQueued = true;
      liveScriptInvalidateQueue = liveScriptInvalidateQueue.then(async () => {
        liveScriptInvalidateQueued = false;
        if (!serverState?.runtime?.running || !liveScriptUnapplied) return;
        try {
          const res = await apiPost("/api/broadcast/invalidate-script", {});
          renderRuntimeState(res.state);
        } catch (_) {}
      });
    }
  }

  function knowledgeSelectionChanged() {
    const ids = [...selectedKnowledgeDocIds];
    const key = JSON.stringify([...ids].sort());
    if (key === knowledgeSelectionKey) return;
    knowledgeSelectionKey = key;
    knowledgeSelectionRevision++;
    // The old draft belongs to the previous product, including manually edited copies.
    scriptResultReady = false;
    $("inpProdPoints").value = "";
    updateSegmentPreview();
    if (serverState?.runtime?.running) invalidateLiveScript({ syncServer: false });
    setDirty(true);
    syncKnowledgeDocSelection();
    setScriptGenerationStatus(ids.length ? "知识库已切换，请点击“AI 生成话术”；评论将检索当前勾选文档。" : "尚未选择知识库，商品评论回复已暂停，请勾选文档。" );
    knowledgeSelectionPending++;
    knowledgeSelectionQueue = knowledgeSelectionQueue.then(async () => {
      try {
        const res = await apiPost("/api/knowledge/select", { knowledge_doc_ids: ids });
        knowledgeSelectionError = null;
        renderRuntimeState(res.state);
      } catch (error) {
        knowledgeSelectionError = error;
        setScriptGenerationStatus(`知识库切换未完成：${error.message}`);
        showToast(error.message, "error");
      } finally {
        knowledgeSelectionPending--;
        if (serverState) renderRuntimeState(serverState);
      }
    });
    if (serverState) renderRuntimeState(serverState);
  }

  async function ensureKnowledgeSelection() {
    await knowledgeSelectionQueue;
    if (knowledgeSelectionError) {
      const res = await apiPost("/api/knowledge/select", { knowledge_doc_ids: [...selectedKnowledgeDocIds] });
      knowledgeSelectionError = null;
      renderRuntimeState(res.state);
    }
  }

  function renderScriptKnowledgeDocs(docs = []) {
    const validIds = new Set(docs.map((d) => d.id));
    for (const id of [...selectedKnowledgeDocIds]) {
      if (!validIds.has(id)) selectedKnowledgeDocIds.delete(id);
    }
    const key = JSON.stringify(docs.map((d) => [d.id, d.filename, d.characters, d.chunks]));
    if (key === lastKnowledgeDocsKey) {
      syncKnowledgeDocSelection(docs.length > 0);
      return;
    }
    lastKnowledgeDocsKey = key;
    for (const target of KNOWLEDGE_DOC_TARGETS) {
      const container = $(target.listId);
      if (!container) continue;
      container.replaceChildren();
      if (!docs.length) {
        const empty = document.createElement("p");
        empty.className = "empty-state";
        empty.textContent = "暂无已上传文档，请先前往「商家知识库」上传文档。";
        container.appendChild(empty);
        continue;
      }
      for (const doc of docs) {
        const label = document.createElement("label");
        label.className = `script-knowledge-item${selectedKnowledgeDocIds.has(doc.id) ? " selected" : ""}`;
        const cb = document.createElement("input");
        cb.type = "radio";
        cb.name = target.inputName;
        cb.value = doc.id;
        cb.checked = selectedKnowledgeDocIds.has(doc.id);
        cb.addEventListener("change", () => {
          if (cb.checked) selectedKnowledgeDocIds = new Set([doc.id]);
          knowledgeSelectionChanged();
          syncKnowledgeDocSelection(docs.length > 0);
        });
        const info = document.createElement("span");
        info.className = "script-knowledge-meta";
        const title = document.createElement("strong");
        title.textContent = doc.filename;
        const sub = document.createElement("span");
        sub.className = "hint-inline";
        sub.textContent = `${doc.characters} 字 · ${doc.chunks} 个片段`;
        info.append(title, sub);
        label.append(cb, info);
        container.appendChild(label);
      }
    }
    syncKnowledgeDocSelection(docs.length > 0);
  }

  function renderRuntimeState(state) {
    // A Stop response can arrive after the job's newer SSE completion event.
    if (typeof state.revision === "number" && typeof serverState?.revision === "number" && state.revision < serverState.revision) return false;
    serverState = state;
    knowledgeController.render(state);
    renderScriptKnowledgeDocs(state.knowledge?.documents || []);
    const rt = state.runtime || {};
    const s = state.settings || {};
    $("liveHostPersonaSummary").textContent = `当前人设：${HOST_PERSONAS.find(persona => persona.id === (s.host_persona || "general"))?.name || "自定义人设"}。可停止运行后前往“音色与话术”设置。`;
    const c = state.counts || {};

    // Runtime actions
    const busy = !!(logoutRequestPending || rt.logging_out || rt.running || rt.starting || rt.jobs > 0 || rt.selecting || scriptGenerating || knowledgeSelectionPending || voiceSelectionPending);
    if (rt.running || rt.starting) {
      closeLiveVoiceSettings();
      if ($("tab-product")?.classList.contains("active")) switchTab("overview");
    }
    if (rt.running && !wasRunning) switchWorkspaceStage("live");
    else if (!rt.running && !rt.starting && wasRunning) switchWorkspaceStage("prepare");
    if (!rt.running) liveScriptUnapplied = false;
    wasRunning = !!rt.running;
    $("workspaceRunBadge").textContent = rt.running ? "助理运行中" : rt.starting ? "正在准备…" : "助理未运行";
    $("workspaceRunBadge").className = `badge ${rt.running ? "badge-success" : "badge-neutral"}`;
    $("btnApplyLiveScript").disabled = !!(liveScriptPending || rt.starting || rt.jobs > 0 || rt.selecting || scriptGenerating || knowledgeSelectionPending || voiceSelectionPending);
    if (!liveScriptPending) {
      const hasScript = Boolean($("inpLiveScript").value.trim());
      const scriptDirty = $("inpLiveScript").value.trim() !== (state.product.points || "").trim();
      $("liveScriptStatus").textContent = !hasScript
        ? "请根据当前知识库生成并应用话术，再开启播报。"
        : (scriptDirty || liveScriptUnapplied)
          ? "话术有未应用的修改，请点击“应用话术”后再开启播报。"
          : rt.running && !rt.broadcast_script_applied
            ? "当前话术尚未应用，请先点击“应用话术”，再开启播放播报。"
            : rt.broadcast_script_pending
              ? "话术已保存，等待下一轮播报时使用。"
              : rt.running
                ? (rt.broadcast_manual_paused ? "话术已保存并已应用，点击“播放播报”即可出声。" : "话术已保存，当前运行使用已应用的话术。")
                : "话术已保存，下次开始运行时使用。";
    }
    const scriptGenBusy = !!(rt.starting || rt.jobs > 0 || rt.selecting || scriptGenerating || knowledgeSelectionPending || voiceSelectionPending);
    $("btnStart").disabled = busy;
    $("btnOpenRoom").disabled = busy;
    $("btnSaveProduct").disabled = busy;
    for (const id of ["selHostPersona", "inpHostPersonaPrompt", "btnSavePersona"]) $(id).disabled = busy;
    $("btnGenerateScript").disabled = scriptGenBusy;
    if ($("btnLiveGenerateScript")) $("btnLiveGenerateScript").disabled = scriptGenBusy;
    for (const id of SCRIPT_COUNT_IDS) if ($(id)) $(id).disabled = scriptGenBusy;

    const room = state.room || {};
    window.dispatchEvent(new CustomEvent('assistant-room-state', { detail: state }));
    const account = room.account || {};
    renderAccountEntries(account, busy);

    if ($("broadcastState")) $("broadcastState").textContent = rt.broadcast_state || "播报：待机";
    if ($("commentState")) $("commentState").textContent = rt.comment_state || "评论：待机";
    // A running engine can pause immediately, even before the Start response finishes.
    const canControlBroadcast = !!(rt.running && rt.broadcast_enabled);
    const broadcastSwitch = $("chkBroadcastPlayback");
    broadcastSwitch.disabled = !canControlBroadcast || broadcastTogglePending;
    const scriptApplied = !!(rt.broadcast_script_applied && !liveScriptUnapplied);
    if (!broadcastTogglePending) broadcastSwitch.checked = canControlBroadcast && scriptApplied && !rt.broadcast_manual_paused;
    $("broadcastPlaybackLabel").textContent = rt.comment_priority && rt.broadcast_manual_paused && scriptApplied ? "播放播报（答评后从头）" : "播放播报";
    const settingsBusy = !!(rt.starting || rt.jobs > 0 || rt.selecting || runtimeSettingsPending);
    for (const id of ["chkCommentReplies", "inpBroadcastInterval", "btnApplyBroadcastInterval"]) $(id).disabled = settingsBusy;
    if (!runtimeSettingsPending) $("chkCommentReplies").checked = Boolean(s.comment_replies_enabled);
    if (!broadcastIntervalDirty) $("inpBroadcastInterval").value = s.speech_seconds ?? 5;

    // OCR output
    const lastReplyIssue = (state.logs || []).findLast(entry => /跳过未能依据资料回答的问题|本条语音回复失败|评论监测停止/.test(entry.text));
    $("commentReplyStatus").textContent = [rt.comment_state || (s.comment_replies_enabled ? "等待新评论" : "语音回复已关闭，继续读取评论。"), lastReplyIssue ? `最近处理（${lastReplyIssue.time}）：${lastReplyIssue.text}` : ""].filter(Boolean).join("；");
    const ocr = state.ocr || {};
    $("screenOcrStatus").textContent = ocr.status || "";
    renderParsedComments(ocr.comments || []);
    commentAnalysisController.update(state);

    // Counts
    const pairs = [
      ["logCountComment", c.comment || 0],
      ["logCountPreview", c.preview || 0],
      ["logCountSpoken", c.spoken_reply || 0],
      ["logCountSubmitted", c.submitted || 0],
      ["logCountDelivered", c.delivered || 0],
      ["logCountSpeech", c.speech || 0],
    ];
    for (const [id, val] of pairs) {
      $(id).textContent = String(val);
    }

    // Voice & Probe info
    const sampleInfo = state.voice?.sample_info || "支持 WAV / MP3 / M4A，≤10 MB；建议 10～20 秒，最长 60 秒，无背景音乐。";
    for (const target of VOICE_TARGETS) {
      const sampleEl = $(target.sampleInfoId);
      if (sampleEl) sampleEl.textContent = sampleInfo;
      if ($(target.uploadStatusId)) $(target.uploadStatusId).textContent = state.voice?.clone_state || "";
      for (const key of ["createBtnId", "syncBtnId", "refreshBtnId", "trySelectedBtnId", "useSelectedBtnId", "tryUploadedBtnId", "useUploadedBtnId", "fileInputId", "uploadToggleId", "cloneNameId"]) {
        const el = $(target[key]);
        if (el) el.disabled = busy;
      }
    }
    if ($("liveVoiceRunningHint")) $("liveVoiceRunningHint").hidden = !(rt.running || rt.starting);
    $("btnTrySpeech").disabled = busy;
    const effectiveSelectedVoice = (dirty || voiceDraftDirty || voiceSelectionPending) ? (selectedVoiceId ?? s.clone_voice_id ?? "") : (s.clone_voice_id || "");
    renderWorkspaceVoiceOptions(effectiveSelectedVoice, s);
    renderPresetVoices(effectiveSelectedVoice, s);
    renderVoiceProfileCounts(s.voice_profiles || []);

    if (!rt.jobs) clonePreviewVoiceId = "";
    for (const target of VOICE_TARGETS) {
      for (const key of ["selectId", "cloneSelectId"]) if ($(target[key])) $(target[key]).disabled = busy;
      if ($(target.speedId)) $(target.speedId).disabled = !!(rt.running || rt.starting || voiceSelectionPending);
      if ($(target.samplePlayId)) $(target.samplePlayId).disabled = !exampleVoiceId;
      const play = $(target.clonePlayId);
      if (play) play.disabled = !cloneVoiceId || (busy && !clonePreviewVoiceId);
    }
    updateVoicePlaybackIcons();
    // Logs
    renderLogs(state.logs || []);
  }

  function renderParsedComments(comments) {
    $("ovOcrCountBadge").textContent = `${comments.length} 条`;
    const container = $("screenParsedComments");
    container.innerHTML = "";
    if (!comments.length) {
      const empty = document.createElement("div");
      empty.className = "empty-state";
      empty.textContent = "暂无解析出的观众评论。";
      container.appendChild(empty);
      return;
    }
    for (const c of comments) {
      const bubble = document.createElement("div");
      bubble.className = "comment-bubble";
      const u = document.createElement("span");
      u.className = "comment-user";
      u.textContent = `${c.user}：`;
      const t = document.createElement("span");
      t.textContent = c.text;
      bubble.append(u, t);
      container.appendChild(bubble);
    }
  }

  function apiBaseRegionFrontend(base = "") {
    try {
      const host = new URL(String(base).trim()).hostname.toLowerCase();
      if (host === "dashscope-intl.aliyuncs.com" || host.endsWith(".ap-southeast-1.maas.aliyuncs.com")) return "ap-southeast-1";
      if (host === "dashscope.aliyuncs.com" || host.endsWith(".cn-beijing.maas.aliyuncs.com")) return "cn-beijing";
    } catch (_) {}
    return "";
  }

  function stopSampleAudio() {
    if (sampleAudio) {
      try { sampleAudio.pause(); } catch (_) {}
      sampleAudio = null;
    }
    sampleAudioVoiceId = "";
    updateVoicePlaybackIcons();
  }

  function toggleSampleAudio(voice, btnEl) {
    if (!voice?.sample_url) return;
    if (sampleAudioVoiceId === voice.voice_id) {
      stopSampleAudio();
      return;
    }
    stopSampleAudio();
    const audio = new Audio(voice.sample_url);
    sampleAudio = audio;
    sampleAudioVoiceId = voice.voice_id;
    updateVoicePlaybackIcons();
    audio.addEventListener("ended", () => {
      if (sampleAudioVoiceId === voice.voice_id) stopSampleAudio();
    });
    audio.addEventListener("error", () => {
      if (sampleAudioVoiceId === voice.voice_id) stopSampleAudio();
      showToast(`无法播放「${voice.name}」官方示例音频，请检查网络后重试。`, "error");
    });
    audio.play().catch((err) => {
      if (sampleAudioVoiceId === voice.voice_id) stopSampleAudio();
      showToast(`示例播放失败：${err?.message || "请检查网络"}`, "error");
    });
  }

  function renderPresetCategoryPills() {
    const categories = ["all", ...presetCategories];
    for (const target of VOICE_TARGETS) {
      const wrap = $(target.categoryPillsId);
      if (!wrap) continue;
      wrap.innerHTML = "";
      for (const cat of categories) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `filter-pill${presetFilterCategory === cat ? " active" : ""}`;
        btn.textContent = cat === "all" ? `全部 (${presetVoices.length})` : cat;
        btn.addEventListener("click", () => {
          presetFilterCategory = cat;
          renderPresetCategoryPills();
          const selectedVoice = selectedVoiceId ?? serverState?.settings?.clone_voice_id ?? "";
          renderPresetVoices(selectedVoice, serverState?.settings || {});
        });
        wrap.appendChild(btn);
      }
    }
  }

  function updateVoicePlaybackIcons() {
    for (const target of VOICE_TARGETS) {
      for (const [key, playing, label] of [["samplePlayId", !!sampleAudioVoiceId, "示例音色"], ["clonePlayId", !!clonePreviewVoiceId, "克隆音色"]]) {
        const button = $(target[key]);
        if (!button) continue;
        button.setAttribute("aria-pressed", String(playing));
        button.setAttribute("aria-label", `${playing ? "停止播放" : "播放"}${label}`);
        button.title = `${playing ? "停止播放" : "播放"}${label}`;
      }
    }
  }

  function syncVoiceTableSelection(selectedId) {
    const voice = findPresetVoice(selectedId) || serverState?.settings?.voice_profiles?.find(v => v.voice_id === selectedId);
    if (findPresetVoice(selectedId)) exampleVoiceId = selectedId;
    else if (voice) cloneVoiceId = selectedId;
    for (const target of VOICE_TARGETS) {
      if ($(target.selectId)) $(target.selectId).value = exampleVoiceId;
      if ($(target.cloneSelectId)) $(target.cloneSelectId).value = cloneVoiceId;
      for (const key of ["selectId", "cloneSelectId"]) {
        const select = $(target[key]);
        select?.closest(".voice-choice")?.classList.toggle("is-active", !!selectedId && select.value === selectedId);
      }
      qsa(`input[name="${target.radioName}"]`).forEach(radio => {
        radio.checked = radio.value === selectedId;
        radio.closest("tr")?.classList.toggle("selected-row", radio.checked);
      });
      const speed = Number($("inpCloneSpeed").value);
      const saved = serverState?.settings || {};
      const pending = selectedId !== saved.clone_voice_id || speed !== saved.clone_speed;
      if ($(target.summaryId)) $(target.summaryId).textContent = voice ? `${pending ? "待应用" : "当前播报"}：${voice.name} · ${speed} 倍速${pending ? "，点击“应用音色与倍速”生效。" : ""}` : "选择示例或克隆音色并调整倍速，点击“应用音色与倍速”生效。";
    }
  }

  function renderWorkspaceVoiceOptions(selectedId, settings) {
    const profiles = settings.voice_profiles || [];
    const examples = presetVoices.filter((voice, index, voices) => voice.sample_url && voices.findIndex(item => item.name === voice.name) === index).slice(0, 10);
    const key = JSON.stringify([examples, profiles]);
    if (key !== lastWorkspaceVoiceOptionsKey) {
      lastWorkspaceVoiceOptionsKey = key;
      for (const target of VOICE_TARGETS) {
        for (const [selectId, voices, placeholder] of [[target.selectId, examples, "请选择示例音色"], [target.cloneSelectId, profiles, profiles.length ? "请选择克隆音色" : "暂无克隆音色"]]) {
          const select = $(selectId);
          if (!select) continue;
          select.replaceChildren(new Option(placeholder, ""));
          for (const voice of voices) {
            const option = new Option(`${voice.name || voice.voice_id}${voice.trait ? " · " + voice.trait : ""}${voice.status && voice.status !== "OK" ? `（${({ DEPLOYING: "审核 / 处理中", UNDEPLOYED: "未通过审核" })[voice.status] || "待查询"}）` : ""}`, voice.voice_id);
            option.disabled = !!voice.status && voice.status !== "OK";
            select.appendChild(option);
          }
        }
      }
    }
    if (!profiles.some(voice => voice.voice_id === cloneVoiceId)) cloneVoiceId = "";
    // Keep a previously saved catalog voice accessible without discarding it.
    const saved = findPresetVoice(selectedId);
    if (saved) for (const target of VOICE_TARGETS) {
      const select = $(target.selectId);
      if (select && !Array.from(select.options).some(option => option.value === selectedId)) select.appendChild(new Option(`已保存音色：${saved.name}`, selectedId));
    }
    syncVoiceTableSelection(selectedId);
  }

  function selectBroadcastVoice(voiceId) {
    if (!voiceId || voiceSelectionPending) return;
    selectedVoiceId = voiceId;
    voiceDraftDirty = true;
    stopSampleAudio();
    syncVoiceTableSelection(voiceId);
    if (serverState) renderRuntimeState(serverState);
  }

  async function applyBroadcastVoice() {
    const voiceId = selectedVoiceId ?? serverState?.settings?.clone_voice_id;
    if (voiceSelectionPending) return;
    if (!voiceId) { showToast("请先选择一个示例音色或克隆音色。", "info"); return; }
    voiceSelectionPending = true;
    if (serverState) renderRuntimeState(serverState);
    try {
      assertPresetServiceReady();
      const res = await apiPost("/api/voice/select", { settings: { clone_voice_id: voiceId, clone_speed: Number($("inpCloneSpeed").value) } });
      voiceDraftDirty = false;
      const current = collectPayload(), saved = res.state;
      const matches = Object.entries(current.product).every(([key, value]) => value === saved.product[key])
        && Object.entries(current.settings).every(([key, value]) => String(value) === String(saved.settings[key]));
      if (matches) setDirty(false);
      renderRuntimeState(res.state);
      showToast("已应用选中的音色与倍速。", "success");
    } catch (error) {
      showToast(error.message, "error");
    } finally {
      voiceSelectionPending = false;
      if (serverState) renderRuntimeState(serverState);
    }
  }

  function assertPresetServiceReady() {
    if (!presetServiceReady && findPresetVoice(selectedVoiceId ?? serverState?.settings?.clone_voice_id)) {
      throw new Error("本地语音服务仍是旧版，请在当前直播结束后重新启动助理，再使用官方音色合成；现在可点击“原声示例”试听。");
    }
  }

  function renderPresetVoices(selectedId, settings = {}) {
    const currentModel = settings.voice_model || "cosyvoice-v3-flash";
    const currentRegion = apiBaseRegionFrontend(settings.voice_api_base || "");
    const q = presetFilterQuery.trim().toLowerCase();
    const filtered = presetVoices.filter((v) => {
      if (presetFilterCategory !== "all" && v.category !== presetFilterCategory) return false;
      if (!q) return true;
      return `${v.name} ${v.voice_id} ${v.trait} ${v.category} ${v.language}`.toLowerCase().includes(q);
    });

    const badgeText = filtered.length === presetVoices.length
      ? `${presetVoices.length} 个`
      : `${filtered.length} / ${presetVoices.length} 个`;
    for (const target of VOICE_TARGETS) {
      const badge = $(target.presetCountId);
      if (badge) badge.textContent = badgeText;
    }

    const renderKey = JSON.stringify([presetFilterCategory, q, currentModel, currentRegion, presetVoices.length]);
    if (renderKey === lastPresetRenderKey) {
      syncVoiceTableSelection(selectedId);
      return;
    }
    lastPresetRenderKey = renderKey;

    for (const target of VOICE_TARGETS) {
      const tbody = $(target.presetBodyId);
      if (!tbody) continue;
      tbody.innerHTML = "";

      if (!presetVoices.length) {
        tbody.innerHTML = '<tr><td colspan="5" class="empty-cell">暂无可用的 CosyVoice 预置音色列表。</td></tr>';
        continue;
      }
      if (!filtered.length) {
        tbody.innerHTML = '<tr><td colspan="5" class="empty-cell">没有匹配的预置音色，请更换筛选分类或搜索关键字。</td></tr>';
        continue;
      }

      const frag = document.createDocumentFragment();
      for (const v of filtered) {
        const tr = document.createElement("tr");
        const isSelected = v.voice_id === selectedId;
        if (isSelected) tr.classList.add("selected-row");

        const tdRadio = document.createElement("td");
        const radio = document.createElement("input");
        radio.type = "radio";
        radio.name = target.radioName;
        radio.value = v.voice_id;
        radio.setAttribute("aria-label", `选择官方音色：${v.name}`);
        radio.checked = isSelected;
        radio.addEventListener("change", () => {
          selectedVoiceId = v.voice_id;
          setDirty(true);
          syncVoiceTableSelection(v.voice_id);
        });
        tdRadio.appendChild(radio);

        const tdName = document.createElement("td");
        const nameRow = document.createElement("div");
        nameRow.className = "preset-name-row";
        const nameSpan = document.createElement("span");
        nameSpan.className = "preset-name";
        nameSpan.textContent = v.name;
        nameRow.appendChild(nameSpan);
        if (v.featured) {
          const featBadge = document.createElement("span");
          featBadge.className = "badge badge-info";
          featBadge.textContent = "标杆";
          nameRow.appendChild(featBadge);
        }
        if (currentRegion === "ap-southeast-1" && !v.regions.includes("ap-southeast-1")) {
          const regBadge = document.createElement("span");
          regBadge.className = "badge badge-warning";
          regBadge.textContent = "仅北京节点";
          nameRow.appendChild(regBadge);
        }
        const traitSub = document.createElement("div");
        traitSub.className = "preset-sub";
        traitSub.textContent = [v.trait, v.age].filter(Boolean).join(" · ");
        tdName.append(nameRow, traitSub);

        const tdCat = document.createElement("td");
        const catBadge = document.createElement("span");
        catBadge.className = "badge badge-neutral";
        catBadge.textContent = v.category;
        tdCat.appendChild(catBadge);

        const tdLang = document.createElement("td");
        tdLang.className = "preset-lang";
        tdLang.textContent = v.language;

        const tdSample = document.createElement("td");
        if (v.sample_url) {
          const sampleBtn = document.createElement("button");
          sampleBtn.type = "button";
          sampleBtn.className = "btn btn-ghost btn-sm btn-preset-sample";
          sampleBtn.textContent = sampleAudioVoiceId === v.voice_id ? "停止播放" : "原声示例";
          sampleBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            toggleSampleAudio(v, sampleBtn);
          });
          tdSample.appendChild(sampleBtn);
        } else {
          tdSample.textContent = "-";
        }

        tr.addEventListener("click", (e) => {
          if (e.target === radio || e.target.closest("button")) return;
          radio.checked = true;
          radio.dispatchEvent(new Event("change", { bubbles: true }));
        });

        tr.append(tdRadio, tdName, tdCat, tdLang, tdSample);
        frag.appendChild(tr);
      }
      tbody.appendChild(frag);
    }
  }

  function renderVoiceProfileCounts(profiles) {
    for (const target of VOICE_TARGETS) {
      const countBadge = $(target.cloneCountId);
      if (countBadge) countBadge.textContent = `${profiles.length} 个`;
    }
  }

  // ------------------------------------------------------------------
  // Logs Rendering & Filtering
  // ------------------------------------------------------------------
  function matchesFilter(entry) {
    if (logFilter === "comments") {
      if (!["comment", "preview", "submitted", "delivered", "spoken_reply"].includes(entry.kind)) return false;
    } else if (logFilter === "speech") {
      if (entry.kind !== "speech") return false;
    } else if (logFilter === "error") {
      if (entry.kind !== "error") return false;
    }
    const kw = ($("inpLogSearch").value || "").trim().toLowerCase();
    if (kw && !(`${entry.label} ${entry.text}`.toLowerCase().includes(kw))) {
      return false;
    }
    return true;
  }

  function makeLogRow(entry) {
    const row = document.createElement("div");
    row.className = `log-row${entry.kind === "error" ? " is-error" : ""}`;
    const t = document.createElement("span");
    t.className = "log-time";
    t.textContent = entry.time;
    const tag = document.createElement("span");
    tag.className = `log-tag kind-${entry.kind}`;
    tag.textContent = entry.label;
    const msg = document.createElement("span");
    msg.className = "log-msg";
    msg.textContent = entry.text;
    row.append(t, tag, msg);
    return row;
  }

  function renderLogs(logs) {
    const full = $("fullLogConsole");
    const mini = $("overviewLogFeed");
    full.innerHTML = "";
    if (mini) mini.innerHTML = "";

    const filtered = logs.filter(matchesFilter);
    if (!filtered.length) {
      full.innerHTML = '<div class="terminal-empty">当前筛选条件下暂无日志…</div>';
    } else {
      const frag = document.createDocumentFragment();
      filtered.forEach((e) => frag.appendChild(makeLogRow(e)));
      full.appendChild(frag);
      if ($("chkAutoScroll").checked) {
        full.scrollTop = full.scrollHeight;
      }
    }

    if (mini) {
      const recent = logs.filter(entry => ["speech", "spoken_reply", "broadcast_state", "error"].includes(entry.kind)).slice(-40);
      if (!recent.length) {
        mini.innerHTML = '<div class="empty-state">暂无播报记录，连接直播间后点击“开始”。</div>';
      } else {
        const frag2 = document.createDocumentFragment();
        recent.forEach((e) => frag2.appendChild(makeLogRow(e)));
        mini.appendChild(frag2);
        mini.scrollTop = mini.scrollHeight;
      }
    }
  }

  // ------------------------------------------------------------------
  // SSE Real-time Stream
  // ------------------------------------------------------------------
  function connectSSE() {
    if (sse) sse.close();
    sse = new EventSource(`/api/events?token=${encodeURIComponent(TOKEN)}&audio_client=${encodeURIComponent(browserAudioClientId)}`);
    sse.addEventListener("audio", (evt) => {
      window.dispatchEvent(new CustomEvent("assistant-audio-command", { detail: JSON.parse(evt.data) }));
    });
    sse.addEventListener("error", () => window.dispatchEvent(new Event("assistant-audio-disconnected")));
    sse.addEventListener("state", (evt) => {
      try {
        const state = JSON.parse(evt.data);
        const firstLoad = serverState === null;
        if (renderRuntimeState(state) === false) return;
        if (firstLoad || (!dirty && !voiceDraftDirty && !voiceSelectionPending)) {
          hydrateForm(state);
        }
      } catch (_) {}
    });
    sse.addEventListener("log", (evt) => {
      try {
        const entry = JSON.parse(evt.data);
        if (entry.kind === "error") {
          showToast(entry.text, "error", 5500);
        }
      } catch (_) {}
    });
  }

  // ------------------------------------------------------------------
  // Actions & Event Wiring
  // ------------------------------------------------------------------
  function setScriptGenerationStatus(message = "", { liveMessage = message, showLive = true } = {}) {
    if ($("scriptGenerationStatus")) $("scriptGenerationStatus").textContent = message;
    const liveStatus = $("liveScriptGenerationStatus");
    if (liveStatus) {
      liveStatus.textContent = liveMessage;
      liveStatus.hidden = !showLive || !liveMessage;
    }
  }

  const SCRIPT_COUNT_IDS = ["inpScriptCount", "liveInpScriptCount"];

  function syncScriptCount(value) {
    const normalized = ["1", "2", "3", "4", "5"].includes(String(value)) ? String(value) : "3";
    for (const id of SCRIPT_COUNT_IDS) {
      const el = $(id);
      if (el && el.value !== normalized) el.value = normalized;
    }
    return Number(normalized);
  }

  async function generateScriptAction(sourceCountEl = null) {
    if (scriptGenerating) throw new Error("话术正在生成，请稍候。");
    await ensureKnowledgeSelection();
    const selectionRevision = knowledgeSelectionRevision;
    const docIds = [...selectedKnowledgeDocIds];
    if (!docIds.length) {
      const msg = "请先勾选至少一份知识库文档，再生成话术。";
      setScriptGenerationStatus(msg);
      throw new Error(msg);
    }
    if (docIds.length !== 1) throw new Error("请重新选择一份当前商品文档，避免混入其他商品。");
    const sourceName = serverState?.knowledge?.documents?.find(doc => doc.id === docIds[0])?.filename || "当前商品文档";
    const scriptCount = syncScriptCount((sourceCountEl || $("inpScriptCount") || $("liveInpScriptCount"))?.value || 3);
    const payload = collectPayload({ knowledge_doc_ids: docIds, script_count: scriptCount });
    validatePersona(payload.settings);
    const modelReady = serverState ? !!(serverState.ai_connected ?? (serverState.settings?.base_url && serverState.settings?.model)) : false;
    if (!modelReady) {
      const msg = "请先前往 Admin 管理后台配置 AI 模型（千问 / DeepSeek / Kimi），再生成话术。";
      setScriptGenerationStatus(msg);
      throw new Error(msg);
    }
    const draftSnapshot = $("inpProdPoints").value;
    const buttons = [$("btnGenerateScript"), $("btnLiveGenerateScript")].filter(Boolean);
    scriptGenerating = true;
    if (serverState?.runtime?.running) invalidateLiveScript();
    // SSE must not hydrate over the working form while this draft is generated.
    setDirty(true);
    for (const button of buttons) {
      button.textContent = "正在生成…";
      button.setAttribute("aria-busy", "true");
    }
    setScriptGenerationStatus(`正在根据「${sourceName}」生成话术，可按 F8 或点击停止取消。`);
    if (serverState) renderRuntimeState(serverState);
    try {
      const res = await apiPost("/api/generate-script", payload);
      if (selectionRevision !== knowledgeSelectionRevision) throw new Error("知识库选择已改变，本次旧话术未填入，请按当前文档重新生成。");
      if (JSON.stringify(collectPersona()) !== JSON.stringify({ host_persona: payload.settings.host_persona, host_persona_prompt: payload.settings.host_persona_prompt })) throw new Error("主播人设已改变，本次旧话术未填入，请按当前人设重新生成。");
      if (JSON.stringify(res.knowledge_doc_ids) !== JSON.stringify(docIds)) throw new Error("生成来源与当前文档不一致，请重启助理后重新生成。");
      if ($("inpProdPoints").value !== draftSnapshot) throw new Error("播报稿已修改，本次结果未覆盖当前内容。请重新生成。");
      $("inpProdPoints").value = res.script;
      scriptResultReady = true;
      updateSegmentPreview();
      if (serverState?.runtime?.running) invalidateLiveScript();
      setDirty(true);
      setScriptGenerationStatus(
        `已根据所选文档「${sourceName}」生成 ${res.script_count || 1} 组、${res.segments.length} 段话术，已填入下方播报稿。可编辑、试听，保存后用于直播播报。`,
        { liveMessage: `已根据所选文档「${sourceName}」生成 ${res.script_count || 1} 组、${res.segments.length} 段话术，已填入下方话术框，点击“应用话术”后保存。` }
      );
      showToast("话术已生成并填入播报稿。", "success");
    } catch (error) {
      setScriptGenerationStatus(`生成未完成：${error.message}`);
      throw error;
    } finally {
      scriptGenerating = false;
      for (const button of buttons) {
        button.textContent = "AI 生成话术";
        button.removeAttribute("aria-busy");
      }
      if (serverState) renderRuntimeState(serverState);
    }
  }

  async function saveConfigAction(btn = null) {
    await ensureKnowledgeSelection();
    if (!$("inpProdPoints").value.trim()) {
      if (selectedKnowledgeDocIds.size > 0) await generateScriptAction();
      else throw new Error("请先勾选知识库文档生成话术，或填写播报稿后再保存。");
    }
    const payload = collectPayload();
    const res = await apiPost("/api/save", payload, btn);
    renderRuntimeState(res.state);
    hydrateForm(res.state);
    showToast("配置已保存。", "success");
    return res.state;
  }

  function encodeBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    const chunk = 0x8000;
    let binary = "";
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  async function handleAudioUploadFile(file) {
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      showToast("音频文件超过 10 MB 限制。", "error");
      return;
    }
    try {
      const buf = await file.arrayBuffer();
      const b64 = encodeBufferToBase64(buf);
      const res = await apiPost("/api/upload-audio", { filename: file.name, content_base64: b64 });
      syncVoiceField("refAudioPathId", res.sample.path);
      renderRuntimeState(res.state);
      showToast(`已载入参考音频：${file.name}`, "success");
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  function wireEvents() {
    commentAnalysisController.wire();
    switchWorkspaceStage($("tab-overview")?.dataset.stage || "prepare");
    knowledgeController.wire();
    const checkDouyinAccount = async () => {
      try {
        const res = await apiPost("/api/douyin/account");
        renderRuntimeState(res.state);
        if (res.room.status === 'login_required') {
          showToast('当前直播页仍需登录，请在直播页完成登录后再检测。', 'info');
        } else if (!res.room.account.logged_in) {
          $("welcomeAuthStatus").textContent = "尚未识别登录账号，请完成抖音登录后再检测。";
          showToast("尚未识别登录账号，请完成抖音登录后再检测。", "info");
        } else {
          showToast(`已登录抖音账号：${res.room.account.nickname}`, "success");
        }
      } catch (error) {
        $("welcomeAuthStatus").textContent = error.message;
        showToast(error.message, "error");
      }
    };
    $("welcomePage")?.addEventListener("click", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      if (target.closest("#btnWelcomeLogin")) {
        openDouyinLogin({ fromWelcome: true });
      } else if (target.closest("#btnWelcomeCheckLogin")) {
        checkDouyinAccount();
      } else if (target.closest("#btnWelcomeLogout")) {
        logoutDouyin();
      } else if (target.closest("[data-open-admin]")) {
        openAdminPortal();
      }
    });
    window.addEventListener("assistant-check-account", checkDouyinAccount);
    $("btnDouyinLogout")?.addEventListener("click", logoutDouyin);
    $("btnMobileDouyinLogout")?.addEventListener("click", logoutDouyin);
    window.addEventListener("welcome-hero-version-change", () => { if (serverState) renderRuntimeState(serverState); });
    const avatarImg = $("sidebarAccountAvatarImg");
    const avatarFallback = $("sidebarAccountAvatarFallback");
    if (avatarImg && avatarFallback) {
      avatarImg.addEventListener("error", () => {
        avatarImg.hidden = true;
        avatarFallback.hidden = false;
      });
    }
    // Nav & jump buttons
    qsa(".nav-item").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });
    qsa("[data-jump]").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.jump, btn.dataset.scroll));
    });
    $("btnToggleLiveVoice")?.addEventListener("click", () => {
      if (blockLiveVoiceSettings()) return;
      const panel = $("liveVoicePanel");
      const btn = $("btnToggleLiveVoice");
      if (!panel || !btn) return;
      const open = panel.hidden;
      panel.hidden = !open;
      $("liveScriptPanel").classList.toggle("is-voice-settings-open", open);
      btn.setAttribute("aria-expanded", String(open));
      btn.classList.toggle("active", open);
      if (open) panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
    qsa("[data-open-admin]").forEach((btn) => {
      if (!btn.closest("#welcomePage")) {
        btn.addEventListener("click", () => openAdminPortal());
      }
    });
    window.addEventListener("welcome-hero-version-change", () => {
      if (serverState?.room?.account) {
        const busy = Boolean(serverState.runtime?.running || serverState.room?.connecting);
        renderAccountEntries(serverState.room.account, busy);
      }
    });

    $("btnLiveFullscreen").addEventListener("click", () => {
      setLiveFullscreen(!liveFullscreen);
    });
    document.addEventListener("fullscreenchange", () => {
      if (document.fullscreenElement === document.documentElement) {
        enteredDocFullscreen = true;
      } else if (enteredDocFullscreen) {
        enteredDocFullscreen = false;
        if (liveFullscreen) setLiveFullscreen(false, { syncNative: false });
      }
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && liveFullscreen && !document.fullscreenElement) {
        setLiveFullscreen(false);
      }
    });
    window.addEventListener("assistant-goto-prepare", async () => {
      if (serverState?.runtime?.running || serverState?.runtime?.starting) {
        $("btnStop")?.click();
      } else {
        switchWorkspaceStage("prepare");
        $("inpRoomUrl")?.focus();
      }
    });

    for (const target of KNOWLEDGE_DOC_TARGETS) {
      $(target.clearId)?.addEventListener("click", () => {
        selectedKnowledgeDocIds.clear();
        knowledgeSelectionChanged();
        renderScriptKnowledgeDocs(serverState?.knowledge?.documents || []);
      });
    }

    // Track dirty edits across workspace inputs
    qsa("#workspacePage input, #workspacePage textarea, #workspacePage select").forEach((el) => {
      if (["inpScriptCount", "liveInpScriptCount", "selWorkspaceVoice", "liveSelWorkspaceVoice", "selCloneVoice", "liveSelCloneVoice", "inpLogSearch", "chkAutoScroll", "inpAudioFileUpload", "liveInpAudioFileUpload", "inpPresetVoiceSearch", "liveInpPresetVoiceSearch", "chkCommentReplies", "chkBroadcastPlayback", "inpBroadcastInterval"].includes(el.id) || ["script_knowledge_doc", "live_script_knowledge_doc"].includes(el.name)) {
        return;
      }
      const ev = el.type === "checkbox" || el.type === "radio" || el.tagName === "SELECT" ? "change" : "input";
      el.addEventListener(ev, () => {
        setDirty(true);
      });
    });

    $("inpProdPoints").addEventListener("input", () => {
      updateSegmentPreview();
      if (serverState?.runtime?.running) invalidateLiveScript();
    });
    $("inpLiveScript").addEventListener("input", () => {
      $("inpProdPoints").value = $("inpLiveScript").value;
      updateSegmentPreview();
      invalidateLiveScript();
    });
    $("btnApplyLiveScript").addEventListener("click", async () => {
      if (liveScriptPending) return;
      const points = $("inpLiveScript").value;
      const editRevisionAtClick = liveScriptEditRevision;
      liveScriptPending = true;
      $("liveScriptStatus").textContent = "正在保存话术…";
      if (serverState) renderRuntimeState(serverState);
      try {
        await liveScriptInvalidateQueue;
        await ensureKnowledgeSelection();
        const res = await apiPost("/api/broadcast/script", { points, knowledge_doc_ids: [...selectedKnowledgeDocIds] });
        // Keep newer typing and all unrelated drafts. Clear dirty only if every
        // submitted form value matches the returned saved configuration.
        if ($("inpLiveScript").value === points && liveScriptEditRevision === editRevisionAtClick) {
          liveScriptUnapplied = false;
          $("inpProdPoints").value = res.state.product.points;
          updateSegmentPreview();
          renderRuntimeState(res.state);
        } else {
          renderRuntimeState(res.state);
          invalidateLiveScript({ syncServer: true });
        }
        const current = collectPayload();
        const saved = res.state;
        const matches = Object.entries(current.product).every(([key, value]) => value === saved.product[key])
          && Object.entries(current.settings).every(([key, value]) => String(value) === String(saved.settings[key]));
        if (matches && !liveScriptUnapplied) setDirty(false);
        if ($("liveScriptGenerationStatus")) {
          $("liveScriptGenerationStatus").hidden = true;
          $("liveScriptGenerationStatus").textContent = "";
        }
        showToast(
          res.state.runtime.running
            ? (res.state.runtime.broadcast_manual_paused ? "话术已保存并已应用，现在可以开启“播放播报”。" : "话术已保存，将从下一轮播报开始使用。")
            : "话术已保存。",
          "success"
        );
      } catch (error) {
        $("liveScriptStatus").textContent = `应用失败：${error.message}，编辑内容已保留。`;
        showToast(error.message, "error");
      } finally {
        liveScriptPending = false;
        // Re-enable controls without replacing an application error with a status.
        const status = $("liveScriptStatus").textContent;
        if (serverState) renderRuntimeState(serverState);
        if (status.startsWith("应用失败")) $("liveScriptStatus").textContent = status;
      }
    });
    const applyRuntimeSettings = async (settings) => {
      runtimeSettingsPending = true;
      if (serverState) renderRuntimeState(serverState);
      try {
        const res = await apiPost("/api/runtime-settings", settings);
        if ("speech_seconds" in settings) broadcastIntervalDirty = false;
        renderRuntimeState(res.state);
        showToast("speech_seconds" in settings ? `整轮播报间隔已设为 ${res.state.settings.speech_seconds} 秒，已保存。` : settings.comment_replies_enabled ? "评论语音回复已开启，已保存。" : "评论语音回复已关闭，继续显示评论，已保存。", "success");
      } catch (error) { showToast(error.message, "error"); }
      finally { runtimeSettingsPending = false; if (serverState) renderRuntimeState(serverState); }
    };
    $("chkCommentReplies").addEventListener("change", () => applyRuntimeSettings({ comment_replies_enabled: $("chkCommentReplies").checked }));
    $("inpBroadcastInterval").addEventListener("input", () => { broadcastIntervalDirty = true; });
    $("btnApplyBroadcastInterval").addEventListener("click", () => {
      const input = $("inpBroadcastInterval");
      if (!input.value.trim() || !input.reportValidity()) { showToast("播报间隔请填写 0～3600 的整数秒。", "error"); return; }
      applyRuntimeSettings({ speech_seconds: input.value });
    });
    // Product and room actions
    const personaEdited = () => {
      $("hostPersonaStatus").textContent = "人设有未保存的修改，保存后用于评论回复。生成话术将使用当前选择的人设。已有播报稿需重新生成并应用。";
    };
    $("selHostPersona").addEventListener("change", () => { renderPersonaFields(); personaEdited(); });
    $("inpHostPersonaPrompt").addEventListener("input", personaEdited);
    $("btnSavePersona").addEventListener("click", async () => {
      try {
        const persona = collectPersona();
        validatePersona(persona);
        const res = await apiPost("/api/persona", persona, $("btnSavePersona"));
        renderRuntimeState(res.state);
        const current = collectPayload();
        const matches = Object.entries(current.product).every(([key, value]) => value === res.state.product[key])
          && Object.entries(current.settings).every(([key, value]) => String(value) === String(res.state.settings[key]));
        if (matches) setDirty(false);
        $("hostPersonaStatus").textContent = "人设已保存，用于后续生成话术和评论回复。已有播报稿需重新生成并应用。";
        showToast("主播人设已保存。", "success");
      } catch (error) { showToast(error.message, "error"); }
    });
    for (const id of SCRIPT_COUNT_IDS) {
      $(id)?.addEventListener("change", (e) => {
        syncScriptCount(e.target.value);
      });
    }
    $("btnGenerateScript").addEventListener("click", () => generateScriptAction($("inpScriptCount")).catch((e) => showToast(e.message, "error")));
    $("btnLiveGenerateScript")?.addEventListener("click", () => generateScriptAction($("liveInpScriptCount")).catch((e) => showToast(e.message, "error")));
    $("btnSaveProduct").addEventListener("click", () => saveConfigAction($("btnSaveProduct")).catch((e) => showToast(e.message, "error")));

    $("btnStart").addEventListener("click", async () => {
      try {
        await ensureKnowledgeSelection();
        if (!$("inpProdPoints").value.trim()) {
          if (selectedKnowledgeDocIds.size > 0) await generateScriptAction();
          else throw new Error("请先在「音色与话术」选择知识库文档生成话术，或填写直播话术。");
        }
        const payload = collectPayload();
        payload.settings.comment_replies_enabled = false;
        payload.broadcast_paused = true;
        const res = await apiPost("/api/start", payload, $("btnStart"));
        liveScriptUnapplied = false;
        renderRuntimeState(res.state);
        hydrateForm(res.state);
        switchWorkspaceStage("live");
        showToast("已进入直播间，请先点击“应用话术”后再开启播放播报；评论语音回复可按需开启。", "success");
      } catch (err) {
        showToast(err.message, "error", 6000);
      }
    });

    $("btnStop").addEventListener("click", async () => {
      try {
        const res = await apiPost("/api/stop", {}, $("btnStop"));
        renderRuntimeState(res.state);
        switchWorkspaceStage("prepare");
        showToast("已请求停止运行。", "info");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    $("chkBroadcastPlayback").addEventListener("change", async () => {
      const el = $("chkBroadcastPlayback");
      if (el.checked && !isLiveScriptApplied()) {
        el.checked = false;
        const msg = !$("inpLiveScript").value.trim()
          ? "请先生成或填写直播话术，并点击“应用话术”后再开启播放播报。"
          : "请先点击“应用话术”后再开启播放播报。";
        $("liveScriptStatus").textContent = msg;
        showToast(msg, "error");
        return;
      }
      const action = el.checked ? "play" : "pause";
      broadcastTogglePending = true;
      if (serverState) renderRuntimeState(serverState);
      try {
        await liveScriptInvalidateQueue;
        const res = await apiPost(`/api/broadcast/${action}`, {});
        renderRuntimeState(res.state);
        showToast(action === "pause" ? "本轮播报已取消，再次开启将从头开始。" : res.state.runtime.comment_priority ? "评论回复完成后，将从头播报话术。" : "已开始从头播报话术。", "info");
      } catch (error) {
        el.checked = false;
        showToast(error.message, "error");
      } finally {
        broadcastTogglePending = false;
        if (serverState) renderRuntimeState(serverState);
      }
    });

    $("btnOpenRoom").addEventListener("click", async () => {
      const value = $("inpRoomUrl").value.trim();
      try {
        const res = await apiPost("/api/open-room", { room_url: value }, $("btnOpenRoom"));
        if ($("inpRoomUrl").value.trim() === value) $("inpRoomUrl").value = res.url;
        renderRuntimeState(res.state); showToast(res.room.message, res.room.status === "ready" ? "success" : "info", 6500);
      } catch (error) { showToast(error.message, "error"); }
    });

    // Product speech preview
    const tryProductSpeech = async (btn) => {
      try {
        const res = await apiPost("/api/try-speech", collectPayload(), btn);
        renderRuntimeState(res.state);
        showToast("正在试听第一段讲解稿…", "info");
      } catch (err) {
        showToast(err.message, "error");
      }
    };
    $("btnTrySpeech").addEventListener("click", () => tryProductSpeech($("btnTrySpeech")));
    // Voice Clone & Audio Picker
    for (const target of VOICE_TARGETS) {
      $(target.uploadToggleId)?.addEventListener("click", () => {
        const panel = $(target.uploadPanelId);
        if (!panel) return;
        panel.hidden = !panel.hidden;
        $(target.uploadToggleId).setAttribute("aria-expanded", String(!panel.hidden));
      });
      const fileInput = $(target.fileInputId);
      fileInput?.addEventListener("change", (e) => {
        const file = e.target.files?.[0];
        if (file) handleAudioUploadFile(file);
        e.target.value = "";
      });

      const dropZone = $(target.dropZoneId);
      if (dropZone) {
        ["dragenter", "dragover"].forEach((evtName) => {
          dropZone.addEventListener(evtName, (e) => {
            e.preventDefault();
            dropZone.classList.add("drag-over");
          });
        });
        ["dragleave", "drop"].forEach((evtName) => {
          dropZone.addEventListener(evtName, (e) => {
            e.preventDefault();
            dropZone.classList.remove("drag-over");
          });
        });
        dropZone.addEventListener("drop", (e) => {
          const file = e.dataTransfer?.files?.[0];
          if (file) handleAudioUploadFile(file);
        });
      }

      const cloneNameInput = $(target.cloneNameId);
      cloneNameInput?.addEventListener("input", () => {
        syncVoiceField("cloneNameId", cloneNameInput.value, cloneNameInput);
      });

      const createBtn = $(target.createBtnId);
      createBtn?.addEventListener("click", async () => {
        try {
          const cloneName = ($(target.cloneNameId)?.value || "").trim();
          const payload = collectPayload({ clone_name: cloneName });
          const res = await apiPost("/api/voice/create", payload, createBtn);
          renderRuntimeState(res.state);
          showToast("已提交音色创建任务，正在等待百炼就绪…", "info");
        } catch (err) {
          showToast(err.message, "error");
        }
      });

      const syncBtn = $(target.syncBtnId);
      syncBtn?.addEventListener("click", async () => {
        try {
          const res = await apiPost("/api/voice/sync", collectPayload(), syncBtn);
          renderRuntimeState(res.state);
          showToast("正在同步账号已有音色…", "info");
        } catch (err) {
          showToast(err.message, "error");
        }
      });

      const refreshBtn = $(target.refreshBtnId);
      refreshBtn?.addEventListener("click", async () => {
        try {
          const res = await apiPost("/api/voice/refresh", collectPayload(), refreshBtn);
          renderRuntimeState(res.state);
          const msg = res.state?.voice?.clone_state?.includes("无需审核") ? res.state.voice.clone_state : "正在刷新音色审核状态…";
          showToast(msg, "info");
        } catch (err) {
          showToast(err.message, "error");
        }
      });

      const searchInput = $(target.searchId);
      searchInput?.addEventListener("input", () => {
        presetFilterQuery = searchInput.value || "";
        syncVoiceField("searchId", presetFilterQuery, searchInput);
        const selectedVoice = selectedVoiceId ?? serverState?.settings?.clone_voice_id ?? "";
        renderPresetVoices(selectedVoice, serverState?.settings || {});
      });

      const speedInput = $(target.speedId);
      speedInput?.addEventListener("input", () => {
        voiceDraftDirty = true;
        syncVoiceField("speedId", speedInput.value, speedInput);
        syncVoiceTableSelection(selectedVoiceId ?? serverState?.settings?.clone_voice_id);
      });

      $(target.useSelectedBtnId)?.addEventListener("click", applyBroadcastVoice);
      for (const key of ["selectId", "cloneSelectId"]) {
        const select = $(target[key]);
        select?.addEventListener("change", () => selectBroadcastVoice(select.value));
      }
      $(target.samplePlayId)?.addEventListener("click", async () => {
        try {
          if (clonePreviewVoiceId) await apiPost("/api/stop");
          toggleSampleAudio(findPresetVoice(exampleVoiceId), $(target.samplePlayId));
        } catch (error) { showToast(error.message, "error"); }
      });
      $(target.clonePlayId)?.addEventListener("click", async () => {
        try {
          if (clonePreviewVoiceId) { const res = await apiPost("/api/stop"); clonePreviewVoiceId = ""; renderRuntimeState(res.state); return; }
          if (!cloneVoiceId) throw new Error("请先选择一个已就绪的克隆音色。");
          stopSampleAudio();
          clonePreviewVoiceId = cloneVoiceId;
          updateVoicePlaybackIcons();
          const res = await apiPost("/api/voice/try", { sync_profile_binding: true, settings: { clone_voice_id: cloneVoiceId, clone_speed: Number($("inpCloneSpeed").value) } });
          renderRuntimeState(res.state);
        } catch (error) { clonePreviewVoiceId = ""; updateVoicePlaybackIcons(); showToast(error.message, "error"); }
      });
    }

    qsa("[data-voice-action]").forEach((button) => {
      button.addEventListener("click", async () => {
        try {
          const voiceId = selectedVoiceId ?? serverState?.settings?.clone_voice_id;
          const isPreset = !!findPresetVoice(voiceId);
          const isClone = serverState?.settings?.voice_profiles?.some(v => v.voice_id === voiceId);
          if ((!isPreset && !isClone) || (button.dataset.voiceKind === "preset" && !isPreset) || (button.dataset.voiceKind === "clone" && !isClone)) {
            throw new Error(button.dataset.voiceKind === "clone" ? "请先在我的克隆音色中选择一个音色。" : "请先选择一个官方音色或克隆音色。");
          }
          assertPresetServiceReady();
          const using = button.dataset.voiceAction === "use";
          const res = await apiPost(using ? "/api/voice/use" : "/api/voice/try", collectPayload({ sync_profile_binding: true }), button);
          renderRuntimeState(res.state);
          if (using) hydrateForm(res.state);
          showToast(using ? "已将选中音色设为直播播报音色。" : "正在合成并试听选中音色…", using ? "success" : "info");
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });

    // Logs filtering & export
    qsa("#logFilterPills .filter-pill").forEach((pill) => {
      pill.addEventListener("click", () => {
        qsa("#logFilterPills .filter-pill").forEach((x) => x.classList.remove("active"));
        pill.classList.add("active");
        logFilter = pill.dataset.filter;
        if (serverState) renderLogs(serverState.logs || []);
      });
    });
    $("inpLogSearch").addEventListener("input", () => {
      if (serverState) renderLogs(serverState.logs || []);
    });
    $("btnClearLogs").addEventListener("click", async () => {
      const res = await apiPost("/api/logs/clear", {});
      renderRuntimeState(res.state);
    });
    $("btnExportLogs").addEventListener("click", () => {
      const logs = serverState?.logs || [];
      const text = logs.map((e) => `${e.time} [${e.label}] ${e.text}`).join("\n");
      const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `live-assistant-logs-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.txt`;
      a.click();
      URL.revokeObjectURL(a.href);
    });

  }

  // Admin 控制器在工作台单点登录换取完成后创建，确保拿到换取后的最新会话令牌。
  let admin = null;

  function openAdminPortal() {
    if (!admin) return;
    adminReturnTarget = !$("welcomePage").hidden ? "welcome" : "workspace";
    if (!isAdminRoute()) {
      try { history.pushState(null, "", location.pathname + "#admin"); } catch (_) {}
    }
    return admin.open();
  }

  function exitAdminPortal({ toWorkspace = true } = {}) {
    admin?.close();
    if (location.hash === "#admin") {
      try { history.replaceState(null, "", location.pathname); } catch (_) {}
    } else if (location.pathname === "/admin" || location.pathname === "/admin/") {
      try { history.replaceState(null, "", "/"); } catch (_) {}
    }
    if ((toWorkspace || adminReturnTarget === "workspace") && serverState?.room?.account?.logged_in) enterWorkspace();
    else showWelcome();
  }

  async function init() {
    document.title = `${COMPANY_NAME} · 欢迎`;
    wireEvents();
    window.addEventListener("hashchange", () => {
      if (isAdminRoute()) admin.open();
      else if (!$("adminPage").hidden) exitAdminPortal({ toWorkspace: adminReturnTarget === "workspace" });
    });
    if (isAdminRoute()) {
      admin.open();
    }
    let res;
    try {
      res = await apiGet("/api/state");
    } catch (err) {
      // 单点登录失败时已给出明确原因(票据无效/工作台不可达)，不再叠加“无法连接”误导提示。
      if (!ssoFailed) showToast(`无法连接到本地服务：${err.message}`, "error", 0);
      return;
    }
    try {
      presetServiceReady = Array.isArray(res.preset_voices) && res.preset_voices.length > 0;
      if (presetServiceReady) {
        presetVoices = res.preset_voices;
        presetCategories = res.preset_categories || [...new Set(presetVoices.map(v => v.category))];
      }
      renderPresetCategoryPills();
      renderRuntimeState(res.state);
      hydrateForm(res.state);
      connectSSE();
    } catch (err) {
      showToast(`页面初始化失败：${err.message}`, "error", 0);
    }
  }

  async function start() {
    // 启动最早期先消费工作台单点登录票据(无票据时立即返回)，再创建控制器并拉取初始状态；
    // 换取期间过渡加载态已同步挂载，用户不会先看到欢迎登录页。
    await bootstrapWorkbenchSso();
    admin = createAdminController({
      TOKEN,
      showToast,
      onStateUpdate: (state) => {
        renderRuntimeState(state);
        if (!dirty && !voiceDraftDirty && !voiceSelectionPending) hydrateForm(state);
      },
      onExitAdmin: ({ toWorkspace = true } = {}) => exitAdminPortal({ toWorkspace }),
    });
    return init();
  }

  return start();
}
