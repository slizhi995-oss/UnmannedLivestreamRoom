(() => {
  "use strict";

  const TOKEN = window.__ASSISTANT_TOKEN__ || new URLSearchParams(location.search).get("token") || "";
  if (location.search.includes("token=")) {
    try {
      const cleanUrl = location.pathname + location.hash;
      history.replaceState(null, "", cleanUrl);
    } catch (_) {}
  }

  let serverState = null;
  let dirty = false;
  let faqRawMode = false;
  let apiKeyAction = "keep";
  let voiceApiKeyAction = "keep";
  let logFilter = "all";
  let errorCount = 0;
  let sse = null;

  const $ = (id) => document.getElementById(id);
  const qsa = (sel, root = document) => Array.from(root.querySelectorAll(sel));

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
      }
    }
  }

  // ------------------------------------------------------------------
  // Navigation
  // ------------------------------------------------------------------
  function switchTab(tabId) {
    qsa(".nav-item").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === tabId);
    });
    qsa(".tab-panel").forEach((panel) => {
      panel.classList.toggle("active", panel.id === `tab-${tabId}`);
    });
    if (tabId === "logs") {
      errorCount = 0;
      updateErrorBadge();
    }
  }

  function updateErrorBadge() {
    const badge = $("navErrorBadge");
    if (errorCount > 0) {
      badge.textContent = String(errorCount);
      badge.hidden = false;
    } else {
      badge.hidden = true;
    }
  }

  // ------------------------------------------------------------------
  // Dirty Flag & Payload Collection
  // ------------------------------------------------------------------
  function setDirty(flag) {
    dirty = flag;
    $("unsavedBadge").hidden = !dirty;
  }

  function getFaqText() {
    if (faqRawMode) {
      return $("inpProdFaqRaw").value;
    }
    const rows = qsa(".faq-row", $("faqVisualEditor"));
    const lines = [];
    for (const row of rows) {
      const kw = row.querySelector(".faq-kw").value.trim();
      const ans = row.querySelector(".faq-ans").value.trim();
      if (kw || ans) {
        lines.push(`${kw}|${ans}`);
      }
    }
    return lines.join("\n");
  }

  function renderFaqRows(faqText) {
    const container = $("faqVisualEditor");
    container.innerHTML = "";
    const lines = (faqText || "").split(/\r?\n/).filter((l) => l.trim());
    if (!lines.length) {
      addFaqRow("", "");
      return;
    }
    for (const line of lines) {
      const idx = line.indexOf("|");
      if (idx === -1) {
        addFaqRow(line.trim(), "");
      } else {
        addFaqRow(line.slice(0, idx).trim(), line.slice(idx + 1).trim());
      }
    }
  }

  function addFaqRow(kw = "", ans = "") {
    const container = $("faqVisualEditor");
    const row = document.createElement("div");
    row.className = "faq-row";

    const kwInp = document.createElement("input");
    kwInp.type = "text";
    kwInp.className = "faq-kw";
    kwInp.placeholder = "关键词（如：多少钱）";
    kwInp.value = kw;

    const ansInp = document.createElement("input");
    ansInp.type = "text";
    ansInp.className = "faq-ans";
    ansInp.placeholder = "回复内容";
    ansInp.value = ans;

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn btn-ghost btn-sm danger-text";
    delBtn.textContent = "删除";
    delBtn.onclick = () => {
      row.remove();
      if (!container.children.length) addFaqRow("", "");
      $("inpProdFaqRaw").value = getFaqText();
      setDirty(true);
    };

    [kwInp, ansInp].forEach((inp) => {
      inp.addEventListener("input", () => {
        $("inpProdFaqRaw").value = getFaqText();
        setDirty(true);
      });
    });

    row.append(kwInp, ansInp, delBtn);
    container.appendChild(row);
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
    const workModeEl = document.querySelector('input[name="work_mode"]:checked');
    const providerEl = document.querySelector('input[name="speech_provider"]:checked');
    const selectedVoiceRadio = document.querySelector('input[name="selected_clone_voice"]:checked');
    const currentCloneId = selectedVoiceRadio
      ? selectedVoiceRadio.value
      : (serverState?.settings?.clone_voice_id || "");

    const payload = {
      product: {
        name: $("inpProdName").value.trim(),
        price: $("inpProdPrice").value.trim(),
        spec: $("inpProdSpec").value.trim(),
        material: $("inpProdMaterial").value.trim(),
        shipping: $("inpProdShipping").value.trim(),
        aftersales: $("inpProdAftersales").value.trim(),
        points: $("inpProdPoints").value.trim(),
        faq: getFaqText().trim(),
      },
      settings: {
        work_mode: workModeEl ? workModeEl.value : "tablet",
        room_url: $("inpRoomUrl").value.trim(),
        text_replies_enabled: $("swTextReplies").checked,
        broadcast_enabled: $("swBroadcast").checked,
        reply_audio: $("swReplyAudio").checked,
        own_names_input: $("inpOwnNames").value.trim(),
        reply_existing: $("chkReplyExisting").checked,
        reply_mention: $("chkReplyMention").checked,
        poll_seconds: Number($("inpPollSec").value),
        reply_seconds: Number($("inpReplySec").value),
        speech_seconds: Number($("inpSpeechSec").value),
        max_reply: Number($("inpMaxReply").value),
        speech_provider: providerEl ? providerEl.value : "system",
        voice: $("inpSysVoice").value.trim(),
        speech_rate: Number($("inpSpeechRate").value),
        voice_api_base: $("inpVoiceApiBase").value.trim(),
        voice_model: $("selVoiceModel").value,
        reference_audio: $("inpRefAudioPath").value.trim(),
        clone_voice_id: currentCloneId,
        clone_speed: Number($("inpCloneSpeed").value),
        base_url: $("inpBaseUrl").value.trim(),
        model: $("inpModelName").value.trim(),
      },
      api_key_action: apiKeyAction,
      api_key: $("inpApiKey").value.trim(),
      voice_api_key_action: voiceApiKeyAction,
      voice_api_key: $("inpVoiceApiKey").value.trim(),
      ...extra,
    };
    return payload;
  }

  function updateModeSummaryTag() {
    const textOn = $("swTextReplies").checked;
    const broadcastOn = $("swBroadcast").checked;
    const replyAudioOn = $("swReplyAudio").checked;
    const parts = [];
    if (broadcastOn) parts.push("循环播报");
    if (textOn) parts.push("发文字");
    if (replyAudioOn) parts.push("语音答评");
    $("modeSummaryTag").textContent = parts.length ? parts.join(" + ") : "仅回复预览";
  }

  // ------------------------------------------------------------------
  // State Hydration & Rendering
  // ------------------------------------------------------------------
  function hydrateForm(state) {
    const p = state.product;
    const s = state.settings;

    $("swTextReplies").checked = !!s.text_replies_enabled;
    $("swBroadcast").checked = !!s.broadcast_enabled;
    $("swReplyAudio").checked = !!s.reply_audio;
    updateModeSummaryTag();

    const modeRadio = document.querySelector(`input[name="work_mode"][value="${s.work_mode || "tablet"}"]`);
    if (modeRadio) modeRadio.checked = true;
    $("inpRoomUrl").value = s.room_url || "";

    $("inpProdName").value = p.name || "";
    $("inpProdPrice").value = p.price || "";
    $("inpProdSpec").value = p.spec || "";
    $("inpProdMaterial").value = p.material || "";
    $("inpProdShipping").value = p.shipping || "";
    $("inpProdAftersales").value = p.aftersales || "";
    $("inpProdPoints").value = p.points || "";
    $("inpProdFaqRaw").value = p.faq || "";
    renderFaqRows(p.faq || "");
    updateSegmentPreview();

    $("inpOwnNames").value = s.own_names_input || "";
    $("chkReplyExisting").checked = !!s.reply_existing;
    $("chkReplyMention").checked = !!s.reply_mention;
    $("inpPollSec").value = s.poll_seconds ?? 4;
    $("inpReplySec").value = s.reply_seconds ?? 12;
    $("inpSpeechSec").value = s.speech_seconds ?? 0;
    $("inpMaxReply").value = s.max_reply ?? 80;

    const provRadio = document.querySelector(`input[name="speech_provider"][value="${s.speech_provider || "system"}"]`);
    if (provRadio) provRadio.checked = true;
    $("inpSysVoice").value = s.voice || "";
    $("inpSpeechRate").value = s.speech_rate ?? 0;
    $("speechRateValue").textContent = String(s.speech_rate ?? 0);

    $("inpVoiceApiBase").value = s.voice_api_base || "";
    const modelSel = $("selVoiceModel");
    if (!modelSel.options.length && Array.isArray(state.models)) {
      state.models.forEach((m) => {
        const opt = document.createElement("option");
        opt.value = m;
        opt.textContent = m;
        modelSel.appendChild(opt);
      });
    }
    if (s.voice_model) modelSel.value = s.voice_model;
    $("inpRefAudioPath").value = s.reference_audio || "";
    $("inpCloneSpeed").value = s.clone_speed ?? 1.0;

    $("inpBaseUrl").value = s.base_url || "";
    $("inpModelName").value = s.model || "";

    setDirty(false);
  }

  function renderRuntimeState(state) {
    serverState = state;
    const rt = state.runtime || {};
    const s = state.settings || {};
    const p = state.product || {};
    const c = state.counts || {};

    $("appVersion").textContent = state.version || "0.5.2";

    // Global status pill & buttons
    const pill = $("globalStatusPill");
    pill.classList.remove("running", "busy");
    if (rt.running) {
      pill.classList.add("running");
    } else if (rt.jobs > 0 || rt.selecting) {
      pill.classList.add("busy");
    }
    $("globalStatusText").textContent = rt.status_text || "待机中";
    $("btnStart").disabled = !!(rt.running || rt.jobs > 0 || rt.selecting);
    $("btnSave").disabled = !!rt.running;

    // Work mode badge
    $("workModeBadge").textContent = s.work_mode === "desktop" ? "电脑伴侣 / OBS" : "平板开播";

    // Key badges
    const aiBadge = $("aiKeyStatusBadge");
    if (apiKeyAction === "clear") {
      aiBadge.className = "badge badge-warning";
      aiBadge.textContent = "保存后清除";
    } else if (state.has_api_key) {
      aiBadge.className = "badge badge-success";
      aiBadge.textContent = `已加密保存 (${state.api_key_hint})`;
    } else {
      aiBadge.className = "badge badge-neutral";
      aiBadge.textContent = "未设置密钥";
    }

    const vBadge = $("voiceKeyStatusBadge");
    if (voiceApiKeyAction === "clear") {
      vBadge.className = "badge badge-warning";
      vBadge.textContent = "保存后清除";
    } else if (state.has_voice_key) {
      vBadge.className = "badge badge-success";
      vBadge.textContent = `已加密保存 (${state.voice_key_hint})`;
    } else {
      vBadge.className = "badge badge-neutral";
      vBadge.textContent = "未设置密钥";
    }

    // Sidebar dock status
    const hasRegion = !!s.region;
    const hasTarget = !!s.target;
    const dockReg = $("dockRegionPill");
    dockReg.textContent = hasRegion ? "已框选" : "待框选";
    dockReg.className = `pill-mini ${hasRegion ? "ok" : "warn"}`;

    const dockTgt = $("dockTargetPill");
    if (hasTarget) {
      dockTgt.textContent = "已记录";
      dockTgt.className = "pill-mini ok";
    } else if (s.text_replies_enabled) {
      dockTgt.textContent = "发文字需记录";
      dockTgt.className = "pill-mini warn";
    } else {
      dockTgt.textContent = "可跳过";
      dockTgt.className = "pill-mini";
    }

    const dockVoice = $("dockVoicePill");
    if (s.speech_provider === "cosyvoice") {
      const prof = (s.voice_profiles || []).find((x) => x.voice_id === s.clone_voice_id);
      dockVoice.textContent = prof?.status === "OK" ? "克隆就绪" : "克隆待就绪";
      dockVoice.className = `pill-mini ${prof?.status === "OK" ? "ok" : "warn"}`;
    } else {
      dockVoice.textContent = "系统音色";
      dockVoice.className = "pill-mini ok";
    }

    $("dockBroadcastState").textContent = rt.broadcast_state || "播报：待机";
    $("dockCommentState").textContent = rt.comment_state || "评论：待机";

    // Readiness Checklist on Overview
    $("readyProductMeta").textContent = `${p.name || "未填商品"} · ${p.price || "未填售价"} · ${rt.segment_count || 0} 段播报稿`;
    $("readyRegionBadge").textContent = hasRegion ? "已框选" : "待框选";
    $("readyRegionBadge").className = `badge ${hasRegion ? "badge-success" : "badge-warning"}`;
    $("readyRegionMeta").textContent = rt.region_text || "尚未框选";

    const tgtBadge = $("readyTargetBadge");
    if (hasTarget) {
      tgtBadge.textContent = "已定位";
      tgtBadge.className = "badge badge-success";
    } else if (s.text_replies_enabled) {
      tgtBadge.textContent = "需记录";
      tgtBadge.className = "badge badge-warning";
    } else {
      tgtBadge.textContent = "语音免标定";
      tgtBadge.className = "badge badge-neutral";
    }
    $("readyTargetMeta").textContent = rt.target_text || "尚未记录";

    const aiLabel = s.base_url && s.model ? `模型 ${s.model}` : "仅本地商品资料";
    const voiceLabel = s.speech_provider === "cosyvoice" ? "百炼克隆音色" : (s.voice || "系统音色");
    $("readyVoiceMeta").textContent = `${voiceLabel} · ${aiLabel}`;

    // Screen calibration fields
    $("screenRegionText").textContent = rt.region_text || "尚未框选";
    $("screenRegionBadge").textContent = hasRegion ? "已框选" : "未框选";
    $("screenRegionBadge").className = `badge ${hasRegion ? "badge-success" : "badge-neutral"}`;

    $("screenTargetText").textContent = rt.target_text || "尚未记录（每次打开需重新记录）";
    $("screenTargetBadge").textContent = hasTarget ? "已记录" : "未记录";
    $("screenTargetBadge").className = `badge ${hasTarget ? "badge-success" : "badge-neutral"}`;

    // OCR output
    const ocr = state.ocr || {};
    $("screenOcrStatus").textContent = ocr.status || "";
    $("ovOcrStatus").textContent = ocr.status || "尚未识别评论。";
    $("screenOcrRaw").textContent = ocr.text ? ocr.text : "（暂无识别原文）";
    renderParsedComments(ocr.comments || []);

    // Counts
    const pairs = [
      ["ovCountComment", "logCountComment", c.comment || 0],
      ["ovCountPreview", "logCountPreview", c.preview || 0],
      ["ovCountSpoken", "logCountSpoken", c.spoken_reply || 0],
      ["ovCountSubmitted", "logCountSubmitted", c.submitted || 0],
      ["ovCountDelivered", "logCountDelivered", c.delivered || 0],
      ["ovCountSpeech", "logCountSpeech", c.speech || 0],
    ];
    for (const [a, b, val] of pairs) {
      $(a).textContent = String(val);
      $(b).textContent = String(val);
    }

    // Voice & Probe info
    $("sampleInfoText").textContent = state.voice?.sample_info || "";
    $("cloneStateText").textContent = state.voice?.clone_state || "";
    renderVoiceProfiles(s.voice_profiles || [], s.clone_voice_id || "");

    const detected = state.probe?.voices || [];
    const wrap = $("detectedVoicesWrap");
    const sel = $("selDetectedVoices");
    if (detected.length) {
      wrap.hidden = false;
      sel.innerHTML = "";
      detected.forEach((v) => {
        const opt = document.createElement("option");
        opt.value = v;
        opt.textContent = v;
        if (v === $("inpSysVoice").value) opt.selected = true;
        sel.appendChild(opt);
      });
    }

    // Lab / Preview answer
    if (state.preview?.answer) {
      renderLabAnswer(state.preview.answer, state.preview.source);
    }

    // Logs
    renderLogs(state.logs || []);
  }

  function renderParsedComments(comments) {
    $("ovOcrCountBadge").textContent = `${comments.length} 条`;
    [$("overviewCommentsList"), $("screenParsedComments")].forEach((container) => {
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
    });
  }

  function renderVoiceProfiles(profiles, selectedId) {
    const tbody = $("voiceProfilesBody");
    tbody.innerHTML = "";
    if (!profiles.length) {
      tbody.innerHTML = '<tr><td colspan="5" class="empty-cell">暂无克隆音色，可在上方创建或同步账号已有音色。</td></tr>';
      return;
    }
    const statusMap = {
      OK: ["就绪可用", "badge-success"],
      DEPLOYING: ["审核 / 处理中", "badge-warning"],
      UNDEPLOYED: ["未通过审核", "badge-danger"],
    };
    for (const p of profiles) {
      const tr = document.createElement("tr");
      const [statusLabel, statusCls] = statusMap[p.status] || ["待查询", "badge-neutral"];

      const tdRadio = document.createElement("td");
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = "selected_clone_voice";
      radio.value = p.voice_id;
      radio.checked = p.voice_id === selectedId;
      radio.addEventListener("change", () => {
        $("selVoiceModel").value = p.model;
        $("inpVoiceApiBase").value = p.api_base;
        setDirty(true);
      });
      tdRadio.appendChild(radio);

      const tdName = document.createElement("td");
      tdName.textContent = p.name || "未命名音色";
      tdName.style.fontWeight = "600";

      const tdModel = document.createElement("td");
      tdModel.textContent = p.model;

      const tdId = document.createElement("td");
      tdId.style.fontFamily = "var(--font-mono)";
      tdId.textContent = `…${p.voice_id.slice(-10)}`;
      tdId.title = p.voice_id;

      const tdStatus = document.createElement("td");
      const badge = document.createElement("span");
      badge.className = `badge ${statusCls}`;
      badge.textContent = statusLabel;
      tdStatus.appendChild(badge);

      tr.append(tdRadio, tdName, tdModel, tdId, tdStatus);
      tbody.appendChild(tr);
    }
  }

  function renderLabAnswer(answer, source) {
    const badge = $("labSourceBadge");
    const box = $("labAnswerText");
    const quickBox = $("quickTestAnswerBox");
    box.textContent = answer;
    quickBox.textContent = answer;

    if (source === "local") {
      badge.className = "badge badge-success";
      badge.textContent = "命中本地商品资料";
    } else if (source === "model") {
      badge.className = "badge badge-info";
      badge.textContent = "AI 模型生成";
    } else if (source === "warning") {
      badge.className = "badge badge-warning";
      badge.textContent = "未通过校验";
    } else {
      badge.className = "badge badge-neutral";
      badge.textContent = "资料不足跳过";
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

    const recent = logs.slice(-40);
    if (!recent.length) {
      mini.innerHTML = '<div class="empty-state">暂无运行事件，点击顶部“开始运行”或执行测试。</div>';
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
        renderRuntimeState(state);
        if (firstLoad || !dirty) {
          hydrateForm(state);
        }
      } catch (_) {}
    });
    sse.addEventListener("log", (evt) => {
      try {
        const entry = JSON.parse(evt.data);
        if (entry.kind === "error") {
          const logTabActive = $("tab-logs").classList.contains("active");
          if (!logTabActive) {
            errorCount += 1;
            updateErrorBadge();
          }
          showToast(entry.text, "error", 5500);
        }
      } catch (_) {}
    });
  }

  // ------------------------------------------------------------------
  // Actions & Event Wiring
  // ------------------------------------------------------------------
  async function saveConfigAction(btn = null) {
    const payload = collectPayload();
    const res = await apiPost("/api/save", payload, btn);
    apiKeyAction = "keep";
    voiceApiKeyAction = "keep";
    $("inpApiKey").value = "";
    $("inpVoiceApiKey").value = "";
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

  async function triggerCalibration(mode, delaySeconds = 0, btn = null) {
    try {
      await apiPost("/api/select-region", { mode, delay_seconds: delaySeconds }, btn);
      if (delaySeconds > 0) {
        let left = delaySeconds;
        const toast = showToast(`请在 ${left} 秒内切换到直播间窗口…`, "info", 0);
        const timer = setInterval(() => {
          left -= 1;
          if (left <= 0) {
            clearInterval(timer);
            toast.remove();
          } else {
            toast.querySelector("span").textContent = `请在 ${left} 秒内切换到直播间窗口…`;
          }
        }, 1000);
      } else {
        const label = mode === "region" ? "请在屏幕上拖动框选评论列表（Esc/右键取消）" : "请在屏幕上单击目标位置（Esc/右键取消）";
        showToast(label, "info");
      }
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  function wireEvents() {
    // Nav & jump buttons
    qsa(".nav-item").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });
    qsa("[data-jump]").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.jump));
    });

    // Track dirty edits across inputs
    qsa("input, textarea, select").forEach((el) => {
      if (["inpLogSearch", "chkAutoScroll", "inpLabQuestion", "inpQuickTestQ", "inpAudioFileUpload", "selDetectedVoices"].includes(el.id)) {
        return;
      }
      const ev = el.type === "checkbox" || el.type === "radio" || el.tagName === "SELECT" ? "change" : "input";
      el.addEventListener(ev, () => {
        setDirty(true);
        if (["swTextReplies", "swBroadcast", "swReplyAudio"].includes(el.id)) {
          updateModeSummaryTag();
        }
      });
    });

    $("inpProdPoints").addEventListener("input", updateSegmentPreview);
    $("inpSpeechRate").addEventListener("input", () => {
      $("speechRateValue").textContent = $("inpSpeechRate").value;
    });
    $("selDetectedVoices").addEventListener("change", () => {
      $("inpSysVoice").value = $("selDetectedVoices").value;
      setDirty(true);
    });

    // Secret key actions
    $("inpApiKey").addEventListener("input", () => {
      apiKeyAction = $("inpApiKey").value.trim() ? "set" : "keep";
    });
    $("btnClearApiKey").addEventListener("click", () => {
      $("inpApiKey").value = "";
      apiKeyAction = "clear";
      setDirty(true);
      if (serverState) renderRuntimeState(serverState);
    });
    $("inpVoiceApiKey").addEventListener("input", () => {
      voiceApiKeyAction = $("inpVoiceApiKey").value.trim() ? "set" : "keep";
    });
    $("btnClearVoiceKey").addEventListener("click", () => {
      $("inpVoiceApiKey").value = "";
      voiceApiKeyAction = "clear";
      setDirty(true);
      if (serverState) renderRuntimeState(serverState);
    });

    // FAQ editor controls
    $("btnAddFaqRow").addEventListener("click", () => {
      if (faqRawMode) {
        $("inpProdFaqRaw").value += ($("inpProdFaqRaw").value.trim() ? "\n" : "") + "关键词|回复内容";
      } else {
        addFaqRow("", "");
      }
      setDirty(true);
    });
    $("btnToggleFaqMode").addEventListener("click", () => {
      if (!faqRawMode) {
        $("inpProdFaqRaw").value = getFaqText();
        faqRawMode = true;
        $("faqVisualEditor").hidden = true;
        $("faqRawEditor").hidden = false;
        $("btnToggleFaqMode").textContent = "切换可视化表格";
      } else {
        renderFaqRows($("inpProdFaqRaw").value);
        faqRawMode = false;
        $("faqVisualEditor").hidden = false;
        $("faqRawEditor").hidden = true;
        $("btnToggleFaqMode").textContent = "切换纯文本模式";
      }
    });

    // Topbar actions
    $("btnSave").addEventListener("click", () => saveConfigAction($("btnSave")).catch((e) => showToast(e.message, "error")));
    $("btnSaveProduct").addEventListener("click", () => saveConfigAction($("btnSaveProduct")).catch((e) => showToast(e.message, "error")));

    $("btnStart").addEventListener("click", async () => {
      try {
        const res = await apiPost("/api/start", collectPayload(), $("btnStart"));
        apiKeyAction = "keep";
        voiceApiKeyAction = "keep";
        $("inpApiKey").value = "";
        $("inpVoiceApiKey").value = "";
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

    $("btnProbe").addEventListener("click", async () => {
      try {
        const res = await apiPost("/api/probe", {}, $("btnProbe"));
        renderRuntimeState(res.state);
        showToast(`环境检查完成：发现 ${res.probe.voices.length} 个系统语音。`, "success");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    $("btnRefreshSysVoices").addEventListener("click", async () => {
      try {
        const res = await apiPost("/api/probe", {}, $("btnRefreshSysVoices"));
        renderRuntimeState(res.state);
        showToast(`已检测到 ${res.probe.voices.length} 个可用系统语音。`, "success");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    // Overview Room & Tablet Audio
    $("btnOpenRoom").addEventListener("click", async () => {
      try {
        await apiPost("/api/open-room", { room_url: $("inpRoomUrl").value }, $("btnOpenRoom"));
        showToast("已打开直播间，请登录并将播放器静音后框选评论区。", "success");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    $("btnTestTabletAudio").addEventListener("click", async () => {
      try {
        const res = await apiPost("/api/test-tablet-audio", collectPayload(), $("btnTestTabletAudio"));
        renderRuntimeState(res.state);
        showToast("正在播放收音测试语音，请在平板端核对音量。", "info");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    // Calibration & OCR
    qsa("[data-select]").forEach((btn) => {
      btn.addEventListener("click", () => {
        triggerCalibration(btn.dataset.select, Number(btn.dataset.delay || 0), btn);
      });
    });

    $("btnClearRegion").addEventListener("click", async () => {
      const res = await apiPost("/api/clear-calibration", { kind: "region" });
      renderRuntimeState(res.state);
      showToast("已清除评论框选区域。", "info");
    });

    $("btnClearTarget").addEventListener("click", async () => {
      const res = await apiPost("/api/clear-calibration", { kind: "target" });
      renderRuntimeState(res.state);
      showToast("已清除输入框定位。", "info");
    });

    const runOcr = async (btn) => {
      try {
        const res = await apiPost("/api/try-ocr", collectPayload(), btn);
        renderRuntimeState(res.state);
        showToast(res.summary, "success");
      } catch (err) {
        showToast(err.message, "error");
      }
    };
    $("btnTryOcr").addEventListener("click", () => runOcr($("btnTryOcr")));
    $("btnQuickOcr").addEventListener("click", () => runOcr($("btnQuickOcr")));

    // Product Speech & Quick Test
    const trySysSpeech = async (btn) => {
      try {
        const res = await apiPost("/api/try-speech", collectPayload(), btn);
        renderRuntimeState(res.state);
        showToast("正在试听第一段讲解稿…", "info");
      } catch (err) {
        showToast(err.message, "error");
      }
    };
    $("btnTrySpeech").addEventListener("click", () => trySysSpeech($("btnTrySpeech")));
    $("btnTestSysVoice").addEventListener("click", () => {
      const payload = collectPayload();
      payload.settings.speech_provider = "system";
      apiPost("/api/try-speech", payload, $("btnTestSysVoice"))
        .then((res) => {
          renderRuntimeState(res.state);
          showToast("正在试听 Windows 系统语音…", "info");
        })
        .catch((err) => showToast(err.message, "error"));
    });

    // Voice Clone & Audio Picker
    $("btnPickAudioNative").addEventListener("click", async () => {
      try {
        const res = await apiPost("/api/pick-audio", {}, $("btnPickAudioNative"));
        if (!res.cancelled) {
          $("inpRefAudioPath").value = res.sample.path;
          renderRuntimeState(res.state);
          showToast("已选择参考音频。", "success");
        }
      } catch (err) {
        showToast(err.message, "error");
      }
    });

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
        voiceApiKeyAction = "keep";
        $("inpVoiceApiKey").value = "";
        renderRuntimeState(res.state);
        showToast("已提交音色创建任务，正在等待百炼就绪…", "info");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    $("btnSyncVoices").addEventListener("click", async () => {
      try {
        const res = await apiPost("/api/voice/sync", collectPayload(), $("btnSyncVoices"));
        voiceApiKeyAction = "keep";
        $("inpVoiceApiKey").value = "";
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
        showToast("正在刷新音色审核状态…", "info");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    $("btnTryCloneSpeech").addEventListener("click", async () => {
      try {
        const res = await apiPost("/api/voice/try", collectPayload({ sync_profile_binding: true }), $("btnTryCloneSpeech"));
        renderRuntimeState(res.state);
        showToast("正在合成并试听克隆音色…", "info");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    $("btnUseCloneVoice").addEventListener("click", async () => {
      try {
        const res = await apiPost("/api/voice/use", collectPayload({ sync_profile_binding: true }), $("btnUseCloneVoice"));
        renderRuntimeState(res.state);
        hydrateForm(res.state);
        showToast("已将选中克隆音色设为直播播报音色。", "success");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    // AI Model Presets & Lab
    $("presetDeepseek").addEventListener("click", () => {
      $("inpBaseUrl").value = "https://api.deepseek.com";
      $("inpModelName").value = "deepseek-chat";
      setDirty(true);
      showToast("已填入 DeepSeek 官方接口地址，请填写 API Key。", "info");
    });
    $("presetLocal").addEventListener("click", () => {
      $("inpBaseUrl").value = "http://localhost:1234/v1";
      if (!$("inpModelName").value.trim()) $("inpModelName").value = "local-model";
      setDirty(true);
    });
    $("presetClearAi").addEventListener("click", () => {
      $("inpBaseUrl").value = "";
      $("inpModelName").value = "";
      $("inpApiKey").value = "";
      apiKeyAction = "clear";
      setDirty(true);
      if (serverState) renderRuntimeState(serverState);
    });

    $("btnTryModel").addEventListener("click", async () => {
      try {
        const res = await apiPost("/api/try-model", collectPayload(), $("btnTryModel"));
        renderRuntimeState(res.state);
        showToast(res.passed ? "模型连接正常，返回通过校验。" : "接口已返回，但回答未通过校验。", res.passed ? "success" : "warning");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    const runPreview = async (question, btn) => {
      try {
        const res = await apiPost("/api/preview-question", collectPayload({ question }), btn);
        renderRuntimeState(res.state);
        renderLabAnswer(res.answer, res.source);
      } catch (err) {
        showToast(err.message, "error");
      }
    };
    $("btnPreviewQuestion").addEventListener("click", () => runPreview($("inpLabQuestion").value, $("btnPreviewQuestion")));
    $("btnQuickTestQ").addEventListener("click", () => runPreview($("inpQuickTestQ").value, $("btnQuickTestQ")));
    qsa(".sample-q").forEach((chip) => {
      chip.addEventListener("click", () => {
        $("inpLabQuestion").value = chip.dataset.q;
        runPreview(chip.dataset.q, $("btnPreviewQuestion"));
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
        $("globalStatusText").textContent = "已关闭";
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  }

  async function init() {
    wireEvents();
    try {
      const res = await apiGet("/api/state");
      renderRuntimeState(res.state);
      hydrateForm(res.state);
      connectSSE();
    } catch (err) {
      showToast(`无法连接到本地服务：${err.message}`, "error", 0);
    }
  }

  init();
})();
