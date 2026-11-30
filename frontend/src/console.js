import { createAdminController } from './admin-controller'
import { COSYVOICE_PRESET_CATEGORIES, COSYVOICE_PRESET_VOICES, findPresetVoice } from '../../shared/cosyvoice-voices.mjs'

export function initializeConsole() {
  "use strict";

  const TOKEN = window.__ASSISTANT_TOKEN__ || new URLSearchParams(location.search).get("token") || sessionStorage.getItem("live-assistant-token") || "";
  if (TOKEN) sessionStorage.setItem("live-assistant-token", TOKEN);
  if (location.search.includes("token=")) {
    try {
      const cleanUrl = location.pathname + location.hash;
      history.replaceState(null, "", cleanUrl);
    } catch (_) {}
  }

  let serverState = null;
  let dirty = false;
  let logFilter = "all";
  let sse = null;
  let scriptGenerating = false;
  let welcomeIntent = "initial";
  let welcomePhase = "idle";
  let loginRequestPending = false;
  let adminReturnTarget = "workspace";
  let presetVoices = COSYVOICE_PRESET_VOICES;
  let presetCategories = COSYVOICE_PRESET_CATEGORIES;
  let presetServiceReady = false;
  let selectedVoiceId = null;
  let presetFilterCategory = "all";
  let presetFilterQuery = "";
  let lastPresetRenderKey = "";
  let sampleAudio = null;
  let sampleAudioVoiceId = "";

  const $ = (id) => document.getElementById(id);
  const qsa = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const isAdminRoute = () =>
    location.pathname === "/admin" || location.pathname === "/admin/" || location.hash === "#admin";

  function enterWorkspace() {
    welcomeIntent = "entered";
    $("welcomePage").hidden = true;
    $("adminPage").hidden = true;
    $("workspacePage").hidden = false;
    document.title = "直播助理 · 网页控制台";
    const heading = document.querySelector(".tab-panel.active h1");
    if (heading) { heading.setAttribute("tabindex", "-1"); heading.focus({ preventScroll: true }); }
  }

  function showWelcome() {
    $("adminPage").hidden = true;
    $("workspacePage").hidden = true;
    $("welcomePage").hidden = false;
    document.title = "直播助理 · 欢迎";
  }

  function renderAccountEntries(account, busy) {
    $("btnWelcomeLogin").disabled = !account.logged_in && (busy || loginRequestPending);
    $("btnWelcomeLogin").setAttribute("aria-busy", String(loginRequestPending));
    $("btnWelcomeCheckLogin").disabled = busy || loginRequestPending;
    $("welcomeLoginLabel").textContent = account.logged_in ? "继续进入工作台" : (loginRequestPending ? "正在打开抖音…" : "抖音账号登录");
    if (account.logged_in) {
      $("welcomeAuthStatus").hidden = true;
      $("btnWelcomeCheckLogin").hidden = true;
      if (welcomeIntent === "login" && !$("welcomePage").hidden) {
        enterWorkspace();
      }
    } else if (welcomePhase === "waiting") {
      $("welcomeAuthStatus").hidden = false;
      $("welcomeAuthStatus").textContent = account.message || "请在抖音页面完成登录。";
      $("btnWelcomeCheckLogin").hidden = false;
    }
    $("btnSidebarLogin").disabled = busy || loginRequestPending;
    $("btnSidebarLogin").textContent = account.logged_in ? "抖音账号已登录" : "登录抖音";
    $("btnSidebarLogin").title = account.logged_in ? account.nickname : "登录抖音";
  }

  async function openDouyinLogin({ fromWelcome = false } = {}) {
    if (fromWelcome && serverState?.room?.account?.logged_in) { enterWorkspace(); return; }
    if (loginRequestPending) return;
    if (fromWelcome) {
      welcomeIntent = "login";
      welcomePhase = "opening";
      $("welcomeAuthStatus").hidden = false;
      $("welcomeAuthStatus").textContent = "正在打开抖音登录…";
      $("welcomeAuthStatus").removeAttribute("data-state");
    }
    loginRequestPending = true;
    if (serverState) renderRuntimeState(serverState);
    try {
      const res = await apiPost("/api/douyin/login");
      if (fromWelcome) welcomePhase = "waiting";
      renderRuntimeState(res.state);
      if (!fromWelcome) showToast(res.room.account.message, res.room.account.logged_in ? "success" : "info", 6500);
    } catch (error) {
      if (fromWelcome) {
        welcomePhase = "error";
        $("welcomeAuthStatus").hidden = false;
        $("welcomeAuthStatus").textContent = `登录未完成：${error.message}。请重试。`;
        $("welcomeAuthStatus").dataset.state = "error";
      } else showToast(error.message, "error");
    } finally {
      loginRequestPending = false;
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

  async function apiPost(path, body = {}, buttonEl = null) {
    let prevText = "";
    if (buttonEl) {
      prevText = buttonEl.textContent;
      buttonEl.disabled = true;
    }
    try {
      const res = await fetch(path, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Assistant-Token": TOKEN,
        },
        body: JSON.stringify(body),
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
  function switchTab(tabId, scrollTarget) {
    qsa(".nav-item").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === tabId);
    });
    qsa(".tab-panel").forEach((panel) => {
      panel.classList.toggle("active", panel.id === `tab-${tabId}`);
    });
    if (scrollTarget) $(scrollTarget)?.scrollIntoView({ block: "start" });
  }

  // ------------------------------------------------------------------
  // Dirty Flag & Payload Collection
  // ------------------------------------------------------------------
  function setDirty(flag) {
    dirty = flag;
    $("workspacePage").dataset.dirty = String(dirty);
  }

  function updateSegmentPreview() {
    const text = $("inpProdPoints").value || "";
    const segments = text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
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

    const payload = {
      product: {
        name: $("inpProdName").value.trim(),
        brand: $("inpProdBrand").value.trim(),
        description: $("inpProdDescription").value.trim(),
        price: $("inpProdPrice").value.trim(),
        spec: $("inpProdSpec").value.trim(),
        material: $("inpProdMaterial").value.trim(),
        shipping: $("inpProdShipping").value.trim(),
        aftersales: $("inpProdAftersales").value.trim(),
        points: $("inpProdPoints").value.trim(),
        faq: serverState?.product?.faq || "",
      },
      settings: {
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

    $("inpRoomUrl").value = s.room_url || "";

    $("inpProdName").value = p.name || "";
    $("inpProdBrand").value = p.brand || "";
    $("inpProdDescription").value = p.description || "";
    $("inpProdPrice").value = p.price || "";
    $("inpProdSpec").value = p.spec || "";
    $("inpProdMaterial").value = p.material || "";
    $("inpProdShipping").value = p.shipping || "";
    $("inpProdAftersales").value = p.aftersales || "";
    $("inpProdPoints").value = p.points || "";
    updateSegmentPreview();

    $("inpRefAudioPath").value = s.reference_audio || "";
    $("inpCloneSpeed").value = s.clone_speed ?? 1.0;
    selectedVoiceId = s.clone_voice_id || "";
    syncVoiceTableSelection(selectedVoiceId);

    setDirty(false);
  }

  function renderRuntimeState(state) {
    // A Stop response can arrive after the job's newer SSE completion event.
    if (typeof state.revision === "number" && typeof serverState?.revision === "number" && state.revision < serverState.revision) return false;
    serverState = state;
    const rt = state.runtime || {};
    const s = state.settings || {};
    const c = state.counts || {};

    $("appVersion").textContent = state.version || "0.5.2";

    // Runtime actions
    const busy = !!(rt.running || rt.jobs > 0 || rt.selecting || scriptGenerating);
    $("btnStart").disabled = busy;
    $("btnSaveProduct").disabled = busy;
    $("btnGenerateScript").disabled = busy;

    const room = state.room || {};
    window.dispatchEvent(new CustomEvent('assistant-room-state', { detail: state }));
    const account = room.account || {};
    renderAccountEntries(account, busy);
    const hasRegion = !!(room.connected && room.chat_found && room.status === "ready");
    const hasTarget = !!(hasRegion && room.input_found && account.logged_in);
    const accountBadge = $("douyinAccountBadge");
    accountBadge.textContent = account.logged_in ? "已登录抖音" : "待登录 / 检测";
    accountBadge.className = `badge ${account.logged_in ? "badge-success" : "badge-warning"}`;
    $("douyinAccountText").textContent = account.logged_in
      ? `当前账号：${account.nickname}${account.platform_id ? " · 抖音号 " + account.platform_id : ""}。连接房间和发言均使用这个抖音账号。`
      : (account.message || "请先在抖音窗口登录抖音，再连接直播间。");
    for (const id of ["btnDouyinLogin", "btnRefreshDouyinAccount", "btnOpenRoom", "btnShowRoom", "btnTryOcr", "btnClearRegion"]) $(id).disabled = busy;
    $("btnShowRoom").disabled = !room.url;

    $("broadcastState").textContent = rt.broadcast_state || "播报：待机";

    $("screenRegionText").textContent = room.url ? `${room.url} · ${room.message}` : (room.message || "请先连接房间。");
    const connectionLabels = { connecting: "正在连接", waiting: "等待评论区", verification: "需要安全验证", login_required: "需要抖音登录", session_conflict: "账号在其他标签看播", ended: "未开播 / 已结束", error: "连接失败", disconnected: "未连接" };
    $("screenRegionBadge").textContent = hasRegion ? "自动读取中" : (connectionLabels[room.status] || "等待连接");
    $("screenRegionBadge").className = `badge ${hasRegion ? "badge-success" : "badge-neutral"}`;
    $("screenTargetText").textContent = account.logged_in
      ? `当前抖音账号：${account.nickname}。${room.input_found ? "评论输入框已自动找到。" : "等待页面加载或发言权限。"}`
      : "请在工作台登录抖音，发言使用实际登录账号。";
    $("screenTargetBadge").textContent = hasTarget ? "已就绪" : (!account.logged_in ? "等待抖音登录" : hasRegion ? "等待发言权限" : "等待直播间连接");
    $("screenTargetBadge").className = `badge ${hasTarget ? "badge-success" : "badge-neutral"}`;

    // OCR output
    const ocr = state.ocr || {};
    $("screenOcrStatus").textContent = ocr.status || "";
    renderParsedComments(ocr.comments || []);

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
    $("sampleInfoText").textContent = state.voice?.sample_info || "支持 WAV / MP3 / M4A，≤10 MB；建议 10～20 秒，最长 60 秒，无背景音乐。";
    $("voiceOperationHint").hidden = !busy;
    $("voiceOperationHint").textContent = rt.running ? "正在直播运行。创建、试听或切换音色前，请先点击开播工作台的“停止”。" : "语音任务正在处理中，请等待完成；可点击开播工作台的“停止”取消。";
    for (const id of ["btnCreateClone", "btnSyncVoices", "btnRefreshClone", "btnTryCloneSpeech", "btnUseCloneVoice", "btnTryUploadedVoice", "btnUseUploadedVoice", "btnTrySpeech", "inpAudioFileUpload"]) $(id).disabled = busy;
    const effectiveSelectedVoice = dirty ? (selectedVoiceId ?? s.clone_voice_id ?? "") : (s.clone_voice_id || "");
    renderPresetVoices(effectiveSelectedVoice, s);
    renderVoiceProfiles(s.voice_profiles || [], effectiveSelectedVoice);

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
    qsa(".btn-preset-sample").forEach((btn) => { btn.textContent = "原声示例"; });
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
    btnEl.textContent = "停止播放";
    audio.addEventListener("ended", () => {
      if (sampleAudioVoiceId === voice.voice_id) stopSampleAudio();
    });
    audio.addEventListener("error", () => {
      if (sampleAudioVoiceId === voice.voice_id) stopSampleAudio();
      showToast(`无法播放「${voice.name}」官方示例音频，请检查网络后使用“试听选中音色”。`, "error");
    });
    audio.play().catch((err) => {
      if (sampleAudioVoiceId === voice.voice_id) stopSampleAudio();
      showToast(`示例播放失败：${err?.message || "请检查网络"}`, "error");
    });
  }

  function renderPresetCategoryPills() {
    const wrap = $("presetVoiceCategoryPills");
    if (!wrap) return;
    wrap.innerHTML = "";
    const categories = ["all", ...presetCategories];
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

  function syncVoiceTableSelection(selectedId) {
    qsa('input[name="selected_clone_voice"]').forEach((radio) => {
      const checked = radio.value === selectedId;
      radio.checked = checked;
      radio.closest("tr")?.classList.toggle("selected-row", checked);
    });
    const voice = findPresetVoice(selectedId) || serverState?.settings?.voice_profiles?.find(v => v.voice_id === selectedId);
    $("selectedVoiceSummary").textContent = voice ? `当前选择：${voice.name}` : "请先选择一个官方音色或克隆音色";
  }

  function assertPresetServiceReady() {
    if (!presetServiceReady && findPresetVoice(selectedVoiceId ?? serverState?.settings?.clone_voice_id)) {
      throw new Error("本地语音服务仍是旧版，请在当前直播结束后重新启动助理，再使用官方音色合成；现在可点击“原声示例”试听。");
    }
  }

  function renderPresetVoices(selectedId, settings = {}) {
    const tbody = $("presetVoicesBody");
    const badge = $("presetVoiceCountBadge");
    if (!tbody) return;

    const currentModel = settings.voice_model || "cosyvoice-v3-flash";
    const currentRegion = apiBaseRegionFrontend(settings.voice_api_base || "");
    const q = presetFilterQuery.trim().toLowerCase();
    const filtered = presetVoices.filter((v) => {
      if (presetFilterCategory !== "all" && v.category !== presetFilterCategory) return false;
      if (!q) return true;
      return `${v.name} ${v.voice_id} ${v.trait} ${v.category} ${v.language}`.toLowerCase().includes(q);
    });

    if (badge) {
      badge.textContent = filtered.length === presetVoices.length
        ? `${presetVoices.length} 个`
        : `${filtered.length} / ${presetVoices.length} 个`;
    }

    const renderKey = JSON.stringify([presetFilterCategory, q, currentModel, currentRegion, presetVoices.length]);
    if (renderKey === lastPresetRenderKey) {
      syncVoiceTableSelection(selectedId);
      return;
    }
    lastPresetRenderKey = renderKey;
    tbody.innerHTML = "";

    if (!presetVoices.length) {
      tbody.innerHTML = '<tr><td colspan="5" class="empty-cell">暂无可用的 CosyVoice 预置音色列表。</td></tr>';
      return;
    }
    if (!filtered.length) {
      tbody.innerHTML = '<tr><td colspan="5" class="empty-cell">没有匹配的预置音色，请更换筛选分类或搜索关键字。</td></tr>';
      return;
    }

    const frag = document.createDocumentFragment();
    for (const v of filtered) {
      const tr = document.createElement("tr");
      const isSelected = v.voice_id === selectedId;
      if (isSelected) tr.classList.add("selected-row");

      const tdRadio = document.createElement("td");
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = "selected_clone_voice";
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

  function renderVoiceProfiles(profiles, selectedId) {
    const tbody = $("voiceProfilesBody");
    const countBadge = $("cloneVoiceCountBadge");
    if (countBadge) countBadge.textContent = `${profiles.length} 个`;
    tbody.innerHTML = "";
    if (!profiles.length) {
      tbody.innerHTML = '<tr><td colspan="3" class="empty-cell">暂无克隆音色，上传录音创建后会显示在这里。</td></tr>';
      return;
    }
    const statusMap = {
      OK: ["就绪可用", "badge-success"],
      DEPLOYING: ["审核 / 处理中", "badge-warning"],
      UNDEPLOYED: ["未通过审核", "badge-danger"],
    };
    for (const p of profiles) {
      const tr = document.createElement("tr");
      if (p.voice_id === selectedId) tr.classList.add("selected-row");
      const [statusLabel, statusCls] = statusMap[p.status] || ["待查询", "badge-neutral"];

      const tdRadio = document.createElement("td");
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = "selected_clone_voice";
      radio.value = p.voice_id;
      radio.setAttribute("aria-label", `选择克隆音色：${p.name || "未命名音色"}`);
      radio.checked = p.voice_id === selectedId;
      radio.addEventListener("change", () => {
        selectedVoiceId = p.voice_id;
        setDirty(true);
        syncVoiceTableSelection(p.voice_id);
      });
      tdRadio.appendChild(radio);

      const tdName = document.createElement("td");
      tdName.textContent = p.name || "未命名音色";
      tdName.style.fontWeight = "600";

      const tdStatus = document.createElement("td");
      const badge = document.createElement("span");
      badge.className = `badge ${statusCls}`;
      badge.textContent = statusLabel;
      tdStatus.appendChild(badge);

      tr.append(tdRadio, tdName, tdStatus);
      tbody.appendChild(tr);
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
    mini.innerHTML = "";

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

  // ------------------------------------------------------------------
  // SSE Real-time Stream
  // ------------------------------------------------------------------
  function connectSSE() {
    if (sse) sse.close();
    sse = new EventSource(`/api/events?token=${encodeURIComponent(TOKEN)}`);
    sse.addEventListener("state", (evt) => {
      try {
        const state = JSON.parse(evt.data);
        const firstLoad = serverState === null;
        if (renderRuntimeState(state) === false) return;
        if (firstLoad || !dirty) {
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
  async function generateScriptAction() {
    if (scriptGenerating) throw new Error("话术正在生成，请稍候。");
    const payload = collectPayload();
    if (!payload.product.name || !payload.product.price) throw new Error("请先填写商品名称和直播售价。");
    const modelReady = serverState ? !!(serverState.ai_connected ?? (serverState.settings?.base_url && serverState.settings?.model)) : false;
    if (!modelReady) {
      const msg = "请先前往 Admin 管理后台配置 AI 模型（千问 / DeepSeek / Kimi），再生成话术。";
      $("scriptGenerationStatus").textContent = msg;
      throw new Error(msg);
    }
    const snapshot = JSON.stringify(payload.product);
    const button = $("btnGenerateScript");
    scriptGenerating = true;
    // SSE must not hydrate over the working form while this draft is generated.
    setDirty(true);
    button.textContent = "正在生成…";
    button.setAttribute("aria-busy", "true");
    $("scriptGenerationStatus").textContent = "正在根据商品资料生成话术，可在开播工作台点击停止或按 F8 取消。";
    if (serverState) renderRuntimeState(serverState);
    try {
      const res = await apiPost("/api/generate-script", payload);
      if (JSON.stringify(collectPayload().product) !== snapshot) throw new Error("商品资料或播报稿已修改，本次结果未覆盖当前内容。请重新生成。");
      $("inpProdPoints").value = res.script;
      updateSegmentPreview();
      setDirty(true);
      $("scriptGenerationStatus").textContent = `已生成 ${res.segments.length} 段话术，已填入下方播报稿。可编辑、试听，保存后用于直播播报。`;
      showToast("话术已生成并填入播报稿。", "success");
    } catch (error) {
      $("scriptGenerationStatus").textContent = `生成未完成：${error.message}`;
      throw error;
    } finally {
      scriptGenerating = false;
      button.textContent = "AI 生成话术";
      button.removeAttribute("aria-busy");
      if (serverState) renderRuntimeState(serverState);
    }
  }

  async function saveConfigAction(btn = null) {
    if (!$("inpProdPoints").value.trim()) await generateScriptAction();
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
      $("inpRefAudioPath").value = res.sample.path;
      renderRuntimeState(res.state);
      showToast(`已载入参考音频：${file.name}`, "success");
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  function wireEvents() {
    $("btnWelcomeSkip").addEventListener("click", enterWorkspace);
    $("btnWelcomeLogin").addEventListener("click", () => openDouyinLogin({ fromWelcome: true }));
    $("btnWelcomeCheckLogin").addEventListener("click", async () => {
      try {
        const res = await apiPost("/api/douyin/account");
        renderRuntimeState(res.state);
        if (!res.room.account.logged_in) $("welcomeAuthStatus").textContent = "尚未识别登录账号，请完成抖音登录后再检测。";
      } catch (error) { $("welcomeAuthStatus").textContent = error.message; }
    });
    const loginFromWorkspace = () => {
      if (serverState?.room?.account?.logged_in) { switchTab("overview"); $("btnDouyinLogin").focus(); }
      else openDouyinLogin();
    };
    $("btnSidebarLogin").addEventListener("click", loginFromWorkspace);
    // Nav & jump buttons
    qsa(".nav-item").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });
    qsa("[data-jump]").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.jump, btn.dataset.scroll));
    });
    qsa("[data-open-admin]").forEach((btn) => {
      btn.addEventListener("click", () => openAdminPortal());
    });

    // Track dirty edits across workspace inputs
    qsa("#workspacePage input, #workspacePage textarea, #workspacePage select").forEach((el) => {
      if (["inpLogSearch", "chkAutoScroll", "inpAudioFileUpload", "inpPresetVoiceSearch"].includes(el.id)) {
        return;
      }
      const ev = el.type === "checkbox" || el.type === "radio" || el.tagName === "SELECT" ? "change" : "input";
      el.addEventListener(ev, () => {
        setDirty(true);
      });
    });

    $("inpProdPoints").addEventListener("input", updateSegmentPreview);
    // Product and room actions
    $("btnGenerateScript").addEventListener("click", () => generateScriptAction().catch((e) => showToast(e.message, "error")));
    $("btnSaveProduct").addEventListener("click", () => saveConfigAction($("btnSaveProduct")).catch((e) => showToast(e.message, "error")));

    $("btnStart").addEventListener("click", async () => {
      try {
        if (!$("inpProdPoints").value.trim()) await generateScriptAction();
        const res = await apiPost("/api/start", collectPayload(), $("btnStart"));
        renderRuntimeState(res.state);
        hydrateForm(res.state);
        showToast("已开始运行！可随时点击停止或按 F8。", "success");
      } catch (err) {
        showToast(err.message, "error", 6000);
      }
    });

    $("btnStop").addEventListener("click", async () => {
      try {
        const res = await apiPost("/api/stop", {}, $("btnStop"));
        renderRuntimeState(res.state);
        showToast("已请求停止运行。", "info");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    // All room actions use the same dedicated Douyin browser session.
    $("btnDouyinLogin").addEventListener("click", () => openDouyinLogin());
    $("btnRefreshDouyinAccount").addEventListener("click", async () => {
      try {
        const res = await apiPost("/api/douyin/account", {}, $("btnRefreshDouyinAccount"));
        renderRuntimeState(res.state); showToast(res.summary, "info");
      } catch (error) { showToast(error.message, "error"); }
    });
    $("btnOpenRoom").addEventListener("click", async () => {
      const value = $("inpRoomUrl").value.trim();
      try {
        const res = await apiPost("/api/open-room", { room_url: value }, $("btnOpenRoom"));
        if ($("inpRoomUrl").value.trim() === value) $("inpRoomUrl").value = res.url;
        renderRuntimeState(res.state); showToast(res.room.message, res.room.status === "ready" ? "success" : "info", 6500);
      } catch (error) { showToast(error.message, "error"); }
    });

    $("btnShowRoom").addEventListener("click", async () => {
      try {
        const res = await apiPost("/api/room/show", {}, $("btnShowRoom"));
        renderRuntimeState(res.state);
        showToast("已打开外部直播窗口，可直接扫码、登录或完成验证。", "info");
      } catch (error) { showToast(error.message, "error"); }
    });

    $("btnClearRegion").addEventListener("click", async () => {
      try { const res = await apiPost("/api/room/disconnect", {}); renderRuntimeState(res.state); showToast("直播连接已断开。", "info"); }
      catch (error) { showToast(error.message, "error"); }
    });
    const inspectRoom = async button => {
      try {
        const res = await apiPost("/api/room/inspect", {}, button);
        renderRuntimeState(res.state); showToast(res.summary, res.room.status === "ready" ? "success" : "info");
      } catch (error) { showToast(error.message, "error"); }
    };
    $("btnTryOcr").addEventListener("click", () => inspectRoom($("btnTryOcr")));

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
    $("inpAudioFileUpload").addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (file) handleAudioUploadFile(file);
      e.target.value = "";
    });

    const dropZone = $("audioDropZone");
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

    $("btnCreateClone").addEventListener("click", async () => {
      try {
        const payload = collectPayload({ clone_name: $("inpCloneName").value.trim() });
        const res = await apiPost("/api/voice/create", payload, $("btnCreateClone"));
        renderRuntimeState(res.state);
        showToast("已提交音色创建任务，正在等待百炼就绪…", "info");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    $("btnSyncVoices").addEventListener("click", async () => {
      try {
        const res = await apiPost("/api/voice/sync", collectPayload(), $("btnSyncVoices"));
        renderRuntimeState(res.state);
        showToast("正在同步账号已有音色…", "info");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    $("btnRefreshClone").addEventListener("click", async () => {
      try {
        const res = await apiPost("/api/voice/refresh", collectPayload(), $("btnRefreshClone"));
        renderRuntimeState(res.state);
        const msg = res.state?.voice?.clone_state?.includes("无需审核") ? res.state.voice.clone_state : "正在刷新音色审核状态…";
        showToast(msg, "info");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    $("inpPresetVoiceSearch").addEventListener("input", () => {
      presetFilterQuery = $("inpPresetVoiceSearch").value || "";
      const selectedVoice = selectedVoiceId ?? serverState?.settings?.clone_voice_id ?? "";
      renderPresetVoices(selectedVoice, serverState?.settings || {});
    });

    qsa("[data-voice-action]").forEach((button) => {
      button.addEventListener("click", async () => {
        try {
          const voiceId = selectedVoiceId ?? serverState?.settings?.clone_voice_id;
          const isPreset = !!findPresetVoice(voiceId);
          if (button.dataset.voiceKind === "preset" ? !isPreset : !serverState?.settings?.voice_profiles?.some(v => v.voice_id === voiceId)) {
            throw new Error(button.dataset.voiceKind === "preset" ? "请先在官方音色库选择一个音色。" : "请先在我的克隆音色中选择一个音色。");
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

    // Sidebar System Utilities
    $("btnOpenData").addEventListener("click", () => {
      apiPost("/api/open-data", {}).catch((e) => showToast(e.message, "error"));
    });
    $("btnShutdown").addEventListener("click", async () => {
      try {
        await apiPost("/api/shutdown", {}, $("btnShutdown"));
        showToast("正在关闭直播助理服务…", "info");
        $("btnStart").disabled = true;
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  }

  const admin = createAdminController({
    TOKEN,
    showToast,
    onStateUpdate: (state) => {
      renderRuntimeState(state);
      if (!dirty) hydrateForm(state);
    },
    onExitAdmin: ({ toWorkspace = true } = {}) => exitAdminPortal({ toWorkspace }),
  });

  function openAdminPortal() {
    adminReturnTarget = !$("welcomePage").hidden ? "welcome" : "workspace";
    if (!isAdminRoute()) {
      try { history.pushState(null, "", location.pathname + "#admin"); } catch (_) {}
    }
    return admin.open();
  }

  function exitAdminPortal({ toWorkspace = true } = {}) {
    admin.close();
    if (location.hash === "#admin") {
      try { history.replaceState(null, "", location.pathname); } catch (_) {}
    } else if (location.pathname === "/admin" || location.pathname === "/admin/") {
      try { history.replaceState(null, "", "/"); } catch (_) {}
    }
    if (toWorkspace || adminReturnTarget === "workspace") enterWorkspace();
    else showWelcome();
  }

  async function init() {
    document.title = "直播助理 · 欢迎";
    wireEvents();
    window.addEventListener("hashchange", () => {
      if (isAdminRoute()) admin.open();
      else if (!$("adminPage").hidden) exitAdminPortal({ toWorkspace: adminReturnTarget === "workspace" });
    });
    if (isAdminRoute()) {
      admin.open();
    }
    try {
      const res = await apiGet("/api/state");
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
      showToast(`无法连接到本地服务：${err.message}`, "error", 0);
    }
  }

  return init();
}
