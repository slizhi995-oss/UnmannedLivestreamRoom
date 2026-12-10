import { COMPANY_NAME } from './lib/brand'
import { ANALYSIS_MODEL_PRESETS } from '../../shared/comment-analysis.mjs'

export function createAdminController({ TOKEN, showToast, onStateUpdate, onExitAdmin }) {
  let adminToken = sessionStorage.getItem("live-admin-token") || "";
  let adminState = null;
  let selectedProviderId = "";
  let adminKeyAction = "keep";
  let adminVoiceKeyAction = "keep";
  let initialized = false;
  let analysisKeyAction = 'keep';

  const $ = (id) => document.getElementById(id);
  const qsa = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  function setAdminToken(value) {
    adminToken = value || "";
    if (adminToken) sessionStorage.setItem("live-admin-token", adminToken);
    else sessionStorage.removeItem("live-admin-token");
  }

  function showLoginView(message = "") {
    $("adminLoginView").hidden = false;
    $("adminConsoleView").hidden = true;
    const err = $("adminLoginError");
    if (message) {
      err.textContent = message;
      err.hidden = false;
    } else {
      err.textContent = "";
      err.hidden = true;
    }
  }

  function showConsoleView() {
    $("adminLoginView").hidden = true;
    $("adminConsoleView").hidden = false;
    $("adminLoginError").hidden = true;
  }

  async function adminFetch(path, options = {}, buttonEl = null) {
    let prevText = "";
    if (buttonEl) {
      prevText = buttonEl.textContent;
      buttonEl.disabled = true;
    }
    try {
      const headers = {
        "X-Assistant-Token": TOKEN,
        ...(adminToken ? { "X-Admin-Token": adminToken } : {}),
        ...(options.body ? { "Content-Type": "application/json" } : {}),
      };
      const res = await fetch(path, {
        ...options,
        headers,
        cache: "no-store",
      });
      const data = await res.json();
      if (res.status === 401 && path !== "/api/admin/login") {
        setAdminToken("");
        showLoginView(data.error || "管理员会话已过期，请重新登录。");
        throw new Error(data.error || "请先登录 Admin 管理后台。");
      }
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `请求失败 (${res.status})`);
      }
      return data;
    } finally {
      if (buttonEl) {
        buttonEl.disabled = false;
        buttonEl.textContent = prevText;
      }
    }
  }

  function updateLabBadge() {
    const p = adminState?.providers?.find((x) => x.id === selectedProviderId);
    const modelName = $("adminInpModelName")?.value.trim() || p?.default_model || "";
    $("adminLabModelBadge").textContent = p ? `测试模型：${p.shortName}${modelName ? " · " + modelName : ""}` : "按当前配置测试";
  }

  function updateKeyBadge(provider) {
    const badge = $("adminKeyStatusBadge");
    if (adminKeyAction === "clear") {
      badge.className = "badge badge-warning";
      badge.textContent = "保存后清除";
    } else if (adminKeyAction === "set" && $("adminInpApiKey").value.trim()) {
      badge.className = "badge badge-info";
      badge.textContent = "待保存新密钥";
    } else if (provider?.has_api_key) {
      badge.className = "badge badge-success";
      badge.textContent = `已加密保存 (${provider.api_key_hint})`;
    } else {
      badge.className = "badge badge-neutral";
      badge.textContent = "未设置密钥";
    }
  }

  function renderModelChips(provider) {
    const wrap = $("adminModelChips");
    wrap.innerHTML = "";
    const current = $("adminInpModelName").value.trim();
    const label = document.createElement("span");
    label.className = "hint-inline";
    label.textContent = "推荐模型：";
    wrap.appendChild(label);
    for (const modelName of provider.models || []) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = `chip-btn${current === modelName ? " active" : ""}`;
      chip.textContent = modelName;
      chip.addEventListener("click", () => {
        $("adminInpModelName").value = modelName;
        renderModelChips(provider);
        updateLabBadge();
      });
      wrap.appendChild(chip);
    }
  }

  function hydrateProviderEditor() {
    if (!adminState?.providers?.length) return;
    const p = adminState.providers.find((x) => x.id === selectedProviderId) || adminState.providers[0];
    selectedProviderId = p.id;
    $("adminConfigTitle").textContent = `2. ${p.name} 接口配置`;
    $("adminInpBaseUrl").value = p.saved_base_url || p.base_url || "";
    $("adminInpModelName").value = p.saved_model || p.default_model || "";
    $("adminInpApiKey").placeholder = p.has_api_key ? "已保存密钥（留空则保持当前密钥）" : p.key_placeholder;
    renderModelChips(p);
    updateKeyBadge(p);
    updateLabBadge();

    if (p.is_active) {
      $("adminModelStatusText").textContent = `当前主页面正在连接 ${p.name} (${adminState.active_model})。修改后点击“保存并连接到当前页面”立即生效。`;
    } else if (p.has_api_key) {
      $("adminModelStatusText").textContent = `已为 ${p.name} 保存密钥 (${p.api_key_hint})，点击“保存并连接到当前页面”即可切换到该模型。`;
    } else {
      $("adminModelStatusText").textContent = `请填写 ${p.name} 的 API Key 后点击“保存并连接到当前页面”。`;
    }
  }

  function renderProviderCards() {
    const grid = $("adminProviderGrid");
    grid.innerHTML = "";
    for (const p of adminState.providers || []) {
      const card = document.createElement("button");
      card.type = "button";
      card.className = `admin-provider-card${p.id === selectedProviderId ? " selected" : ""}`;
      card.dataset.provider = p.id;

      const top = document.createElement("div");
      top.className = "admin-provider-card-top";
      const name = document.createElement("span");
      name.className = "admin-provider-name";
      name.textContent = p.name;

      const status = document.createElement("span");
      if (p.is_active) {
        status.className = "badge badge-success";
        status.textContent = "当前启用";
      } else if (p.has_api_key) {
        status.className = "badge badge-info";
        status.textContent = "已存密钥";
      } else {
        status.className = "badge badge-neutral";
        status.textContent = p.badge;
      }
      top.append(name, status);

      const desc = document.createElement("p");
      desc.className = "admin-provider-desc";
      desc.textContent = p.description;

      const meta = document.createElement("div");
      meta.className = "admin-provider-meta";
      const modelSpan = document.createElement("span");
      modelSpan.textContent = `模型：${p.saved_model || p.default_model}`;
      const keySpan = document.createElement("span");
      keySpan.textContent = p.has_api_key ? p.api_key_hint : (p.requires_key ? "待填 Key" : "可选 Key");
      meta.append(modelSpan, keySpan);

      card.append(top, desc, meta);
      card.addEventListener("click", () => {
        selectedProviderId = p.id;
        adminKeyAction = "keep";
        $("adminInpApiKey").value = "";
        renderProviderCards();
        hydrateProviderEditor();
      });
      grid.appendChild(card);
    }
  }

  function renderAdminLabAnswer(answer, source) {
    const badge = $("adminLabSourceBadge");
    $("adminLabAnswerText").textContent = answer;
    if (source === "local") {
      badge.className = "badge badge-success";
      badge.textContent = "命中本地商品资料";
    } else if (source === "model" || source === "knowledge") {
      badge.className = "badge badge-info";
      badge.textContent = source === "knowledge" ? "知识库辅助回答" : "AI 模型生成";
    } else if (source === "warning") {
      badge.className = "badge badge-warning";
      badge.textContent = "未通过校验";
    } else {
      badge.className = "badge badge-neutral";
      badge.textContent = "资料不足跳过";
    }
  }

  function renderAdminState(data) {
    adminState = data;
    const analysis = data.comment_analysis || {};
    $('adminAnalysisModel').value = analysis.model || 'deepseek-flash';
    renderAnalysisModelChips();
    if ($('adminAnalysisReuseKey')) $('adminAnalysisReuseKey').hidden = !analysis.deepseek_has_key;
    updateAnalysisKeyBadge();
    $('adminAnalysisStatus').textContent = analysis.has_api_key ? `DeepSeek 评论分析配置已保存（${analysis.model}），可在工作台独立开启。` : '请填写 DeepSeek 评论分析 API Key，保存后在工作台开启分析。';
    $("adminUserBadge").textContent = `管理员：${data.username || "admin"}`;
    const pill = $("adminConnPill");
    if (data.ai_connected) {
      pill.classList.add("connected");
      $("adminConnPillText").textContent = `已连接 ${data.active_provider_label} · ${data.active_model}`;
      $("adminActiveModelSummary").textContent = `当前主页面连接状态：已连接 ${data.active_provider_label} (${data.active_model})，商品话术与评论问答将使用该模型。`;
    } else {
      pill.classList.remove("connected");
      $("adminConnPillText").textContent = "未连接模型";
      $("adminActiveModelSummary").textContent = "当前主页面连接状态：未配置外部模型（仅使用本地商品资料）。";
    }

    const validIds = new Set((data.providers || []).map((p) => p.id));
    if (!selectedProviderId || !validIds.has(selectedProviderId)) {
      selectedProviderId = validIds.has(data.active_provider) ? data.active_provider : (data.providers?.[0]?.id || "qwen");
    }

    renderProviderCards();
    hydrateProviderEditor();

    const pol = data.policy || {};
    $("adminInpPollSec").value = pol.poll_seconds ?? 4;
    $("adminInpReplySec").value = pol.reply_seconds ?? 12;
    $("adminInpSpeechSec").value = pol.speech_seconds ?? 5;
    $("adminInpMaxReply").value = pol.max_reply ?? 80;

    if (data.preview?.answer) {
      renderAdminLabAnswer(data.preview.answer, data.preview.source);
    }

    const v = data.voice || {};
    $("adminInpVoiceApiBase").value = v.voice_api_base || "https://dashscope.aliyuncs.com/api/v1";
    const vSel = $("adminSelVoiceModel");
    if (!vSel.options.length && Array.isArray(v.voice_models)) {
      v.voice_models.forEach((m) => {
        const opt = document.createElement("option");
        opt.value = m;
        opt.textContent = m;
        vSel.appendChild(opt);
      });
    }
    if (v.voice_model) vSel.value = v.voice_model;
    $("adminBtnReuseQwenKey").hidden = !v.qwen_has_key;
    updateVoiceKeyBadge(v);
  }

  function renderAnalysisModelChips() {
    const wrap = $('adminAnalysisModelChips');
    if (!wrap) return;
    wrap.innerHTML = '';
    const current = $('adminAnalysisModel').value.trim();
    const label = document.createElement('span');
    label.className = 'hint-inline';
    label.textContent = '常用模型：';
    wrap.appendChild(label);
    for (const modelName of ANALYSIS_MODEL_PRESETS) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = `chip-btn${current === modelName ? ' active' : ''}`;
      chip.textContent = modelName;
      chip.addEventListener('click', () => {
        $('adminAnalysisModel').value = modelName;
        renderAnalysisModelChips();
      });
      wrap.appendChild(chip);
    }
  }

  function updateAnalysisKeyBadge() {
    const badge = $('adminAnalysisKeyBadge'), saved = adminState?.comment_analysis;
    badge.className = analysisKeyAction === 'clear' ? 'badge badge-warning' : analysisKeyAction === 'set' ? 'badge badge-info' : saved?.has_api_key ? 'badge badge-success' : 'badge badge-neutral';
    badge.textContent = analysisKeyAction === 'clear' ? '保存后清除' : analysisKeyAction === 'set' ? '新密钥待保存' : saved?.has_api_key ? `已加密保存 (${saved.api_key_hint})` : '未设置密钥';
  }

  function updateVoiceKeyBadge(voiceInfo) {
    const v = voiceInfo || adminState?.voice || {};
    const badge = $("adminVoiceKeyStatusBadge");
    if (adminVoiceKeyAction === "clear") {
      badge.className = "badge badge-warning";
      badge.textContent = "保存后清除";
    } else if (adminVoiceKeyAction === "set" && $("adminInpVoiceApiKey").value.trim()) {
      badge.className = "badge badge-info";
      badge.textContent = "待保存新密钥";
    } else if (v.has_voice_key) {
      badge.className = "badge badge-success";
      badge.textContent = `已加密保存 (${v.voice_key_hint})`;
    } else {
      badge.className = "badge badge-neutral";
      badge.textContent = "未设置密钥";
    }
    $("adminVoiceStatusText").textContent = v.has_voice_key
      ? `百炼 CosyVoice 服务已就绪（模型：${$("adminSelVoiceModel").value || v.voice_model}），工作台可直接创建、同步并播报克隆音色。`
      : (v.qwen_has_key
        ? "未配置百炼语音密钥；可点击“复用千问已存密钥”一键同步，或手动输入百炼 API Key。"
        : "未配置百炼语音密钥；请填写百炼 API Key 后点击“保存 CosyVoice 服务配置”。");
  }

  function collectModelForm() {
    return {
      provider: selectedProviderId,
      base_url: $("adminInpBaseUrl").value.trim(),
      model: $("adminInpModelName").value.trim(),
      api_key_action: adminKeyAction,
      api_key: $("adminInpApiKey").value.trim(),
      activate: true,
    };
  }

  function wireAdminEvents() {
    if (initialized) return;
    initialized = true;
    $('adminAnalysisModel').addEventListener('input', () => renderAnalysisModelChips());
    $('adminAnalysisKey').addEventListener('input', () => { analysisKeyAction = $('adminAnalysisKey').value.trim() ? 'set' : 'keep'; updateAnalysisKeyBadge(); });
    $('adminAnalysisClearKey').addEventListener('click', () => { $('adminAnalysisKey').value = ''; analysisKeyAction = 'clear'; updateAnalysisKeyBadge(); });
    $('adminAnalysisReuseKey')?.addEventListener('click', async () => {
      try {
        const result = await adminFetch('/api/admin/comment-analysis/save', {
          method: 'POST',
          body: JSON.stringify({ model: $('adminAnalysisModel').value.trim(), use_deepseek_key: true }),
        }, $('adminAnalysisReuseKey'));
        analysisKeyAction = 'keep'; $('adminAnalysisKey').value = ''; renderAdminState(result.admin_state);
        if (result.state) onStateUpdate?.(result.state);
        showToast('已复用 DeepSeek 主模型密钥并保存评论分析配置。', 'success');
      } catch (error) { $('adminAnalysisStatus').textContent = `操作失败：${error.message}`; showToast(error.message, 'error'); }
    });
    for (const [id, action] of [['adminAnalysisSave', 'save'], ['adminAnalysisTest', 'test']]) {
      $(id).addEventListener('click', async () => {
        const model = $('adminAnalysisModel').value.trim(), key = $('adminAnalysisKey').value.trim();
        try {
          const result = await adminFetch(`/api/admin/comment-analysis/${action}`, { method: 'POST', body: JSON.stringify({ model, api_key: key, api_key_action: analysisKeyAction }) }, $(id));
          if (action === 'save') {
            analysisKeyAction = 'keep'; $('adminAnalysisKey').value = ''; renderAdminState(result.admin_state);
            if (result.state) onStateUpdate?.(result.state);
            showToast('DeepSeek 评论分析配置已独立保存。', 'success');
          } else {
            $('adminAnalysisStatus').textContent = `连接成功 · ${result.tested_model}。示例“太贵了，便宜点我就买”：${result.result.has_purchase_intent ? '有购买意向' : '未识别到购买意向'}。配置后每 20 分钟汇总一次`;
            showToast('DeepSeek 评论分析接口返回正常。', 'success');
          }
        } catch (error) { $('adminAnalysisStatus').textContent = `操作失败：${error.message}`; showToast(error.message, 'error'); }
      });
    }

    $("adminLoginForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      $("adminLoginError").hidden = true;
      const username = $("inpAdminUsername").value.trim();
      const password = $("inpAdminPassword").value;
      try {
        const res = await adminFetch("/api/admin/login", {
          method: "POST",
          body: JSON.stringify({ username, password }),
        }, $("btnAdminLogin"));
        setAdminToken(res.admin_token);
        $("inpAdminPassword").value = "";
        showConsoleView();
        renderAdminState(res.admin_state);
        if (res.state) onStateUpdate?.(res.state);
        showToast("已登录 Admin 管理后台。", "success");
      } catch (err) {
        showLoginView(err.message);
      }
    });

    $("btnAdminLoginBack").addEventListener("click", () => onExitAdmin?.({ toWorkspace: false }));
    $("btnAdminBackToWorkspace").addEventListener("click", () => onExitAdmin?.({ toWorkspace: true }));

    $("btnAdminLogout").addEventListener("click", async () => {
      try {
        await adminFetch("/api/admin/logout", { method: "POST", body: "{}" }, $("btnAdminLogout"));
      } catch (_) {}
      setAdminToken("");
      showLoginView("");
      showToast("已退出 Admin 登录。", "info");
    });

    $("adminInpModelName").addEventListener("input", () => {
      const p = adminState?.providers?.find((x) => x.id === selectedProviderId);
      if (p) renderModelChips(p);
      updateLabBadge();
    });

    $("adminInpApiKey").addEventListener("input", () => {
      adminKeyAction = $("adminInpApiKey").value.trim() ? "set" : "keep";
      const p = adminState?.providers?.find((x) => x.id === selectedProviderId);
      updateKeyBadge(p);
    });

    $("adminBtnClearKey").addEventListener("click", () => {
      $("adminInpApiKey").value = "";
      adminKeyAction = "clear";
      const p = adminState?.providers?.find((x) => x.id === selectedProviderId);
      updateKeyBadge(p);
    });

    $("adminBtnSaveModel").addEventListener("click", async () => {
      try {
        const res = await adminFetch("/api/admin/model/save", {
          method: "POST",
          body: JSON.stringify(collectModelForm()),
        }, $("adminBtnSaveModel"));
        adminKeyAction = "keep";
        $("adminInpApiKey").value = "";
        renderAdminState(res.admin_state);
        if (res.state) onStateUpdate?.(res.state);
        showToast(`已保存并连接 ${res.admin_state.active_provider_label} (${res.admin_state.active_model})，当前工作台已同步连接。`, "success", 5000);
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    $("adminBtnDisableModel").addEventListener("click", async () => {
      try {
        const res = await adminFetch("/api/admin/model/disable", {
          method: "POST",
          body: "{}",
        }, $("adminBtnDisableModel"));
        renderAdminState(res.admin_state);
        if (res.state) onStateUpdate?.(res.state);
        showToast("已停用外部 AI 模型，工作台将仅使用本地商品资料。", "info");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    $("adminBtnTryModel").addEventListener("click", async () => {
      try {
        const res = await adminFetch("/api/admin/try-model", {
          method: "POST",
          body: JSON.stringify(collectModelForm()),
        }, $("adminBtnTryModel"));
        renderAdminLabAnswer(res.answer, res.source);
        if (res.state) onStateUpdate?.(res.state);
        showToast(res.passed ? "模型连接正常，返回通过校验。" : "接口已返回，但回答未通过校验。", res.passed ? "success" : "warning");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    const runAdminPreview = async (question, btn) => {
      try {
        const res = await adminFetch("/api/admin/preview-question", {
          method: "POST",
          body: JSON.stringify({ ...collectModelForm(), question }),
        }, btn);
        renderAdminLabAnswer(res.answer, res.source);
        if (res.state) onStateUpdate?.(res.state);
      } catch (err) {
        showToast(err.message, "error");
      }
    };

    $("adminBtnPreviewQuestion").addEventListener("click", () => {
      runAdminPreview($("adminInpLabQuestion").value, $("adminBtnPreviewQuestion"));
    });

    qsa(".admin-sample-q").forEach((chip) => {
      chip.addEventListener("click", () => {
        $("adminInpLabQuestion").value = chip.dataset.q;
        runAdminPreview(chip.dataset.q, $("adminBtnPreviewQuestion"));
      });
    });

    $("adminInpVoiceApiKey").addEventListener("input", () => {
      adminVoiceKeyAction = $("adminInpVoiceApiKey").value.trim() ? "set" : "keep";
      updateVoiceKeyBadge();
    });

    $("adminBtnClearVoiceKey").addEventListener("click", () => {
      $("adminInpVoiceApiKey").value = "";
      adminVoiceKeyAction = "clear";
      updateVoiceKeyBadge();
    });

    $("adminBtnReuseQwenKey").addEventListener("click", async () => {
      try {
        const res = await adminFetch("/api/admin/voice/save", {
          method: "POST",
          body: JSON.stringify({
            voice_api_base: $("adminInpVoiceApiBase").value.trim(),
            voice_model: $("adminSelVoiceModel").value,
            use_qwen_key: true,
          }),
        }, $("adminBtnReuseQwenKey"));
        adminVoiceKeyAction = "keep";
        $("adminInpVoiceApiKey").value = "";
        renderAdminState(res.admin_state);
        if (res.state) onStateUpdate?.(res.state);
        showToast("已复用千问 API Key 并保存 CosyVoice 配置。", "success");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    $("adminBtnSaveVoice").addEventListener("click", async () => {
      try {
        const res = await adminFetch("/api/admin/voice/save", {
          method: "POST",
          body: JSON.stringify({
            voice_api_base: $("adminInpVoiceApiBase").value.trim(),
            voice_model: $("adminSelVoiceModel").value,
            voice_api_key_action: adminVoiceKeyAction,
            voice_api_key: $("adminInpVoiceApiKey").value.trim(),
          }),
        }, $("adminBtnSaveVoice"));
        adminVoiceKeyAction = "keep";
        $("adminInpVoiceApiKey").value = "";
        renderAdminState(res.admin_state);
        if (res.state) onStateUpdate?.(res.state);
        showToast("CosyVoice 语音服务配置已保存，工作台已同步连接。", "success");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    $("adminBtnSavePolicy").addEventListener("click", async () => {
      try {
        const policy = {
          poll_seconds: Number($("adminInpPollSec").value),
          reply_seconds: Number($("adminInpReplySec").value),
          speech_seconds: Number($("adminInpSpeechSec").value),
          max_reply: Number($("adminInpMaxReply").value),
        };
        const res = await adminFetch("/api/admin/policy/save", {
          method: "POST",
          body: JSON.stringify({ policy }),
        }, $("adminBtnSavePolicy"));
        renderAdminState(res.admin_state);
        if (res.state) onStateUpdate?.(res.state);
        showToast("全局回复与频率策略已保存。", "success");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    $("adminBtnChangePassword").addEventListener("click", async () => {
      const oldPassword = $("adminInpOldPass").value;
      const newPassword = $("adminInpNewPass").value;
      const confirmPassword = $("adminInpConfirmPass").value;
      if (newPassword !== confirmPassword) {
        showToast("两次输入的新密码不一致。", "error");
        return;
      }
      try {
        await adminFetch("/api/admin/password", {
          method: "POST",
          body: JSON.stringify({ old_password: oldPassword, new_password: newPassword }),
        }, $("adminBtnChangePassword"));
        $("adminInpOldPass").value = "";
        $("adminInpNewPass").value = "";
        $("adminInpConfirmPass").value = "";
        showToast("管理员密码已更新。", "success");
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  }

  async function open() {
    wireAdminEvents();
    $("welcomePage").hidden = true;
    $("workspacePage").hidden = true;
    $("adminPage").hidden = false;
    document.title = `${COMPANY_NAME} · Admin 管理后台`;

    try {
      const session = await adminFetch("/api/admin/session");
      if (session.username && $("inpAdminUsername") && !$("inpAdminUsername").value) {
        $("inpAdminUsername").value = session.username;
      }
      if (session.authenticated) {
        const res = await adminFetch("/api/admin/state");
        showConsoleView();
        renderAdminState(res.admin_state);
      } else {
        showLoginView("");
        $("inpAdminPassword")?.focus();
      }
    } catch (err) {
      showLoginView(err.message);
    }
  }

  function close() {
    $("adminPage").hidden = true;
  }

  return { open, close };
}
