import { ANALYSIS_SENTIMENTS, ANALYSIS_INTENTS, ANALYSIS_TAGS, NEGATIVE_TAGS, OPPORTUNITY_TAGS } from '../../shared/comment-analysis.mjs'

export function createCommentAnalysisController({ apiPost, showToast, onStateUpdate }) {
  const $ = id => document.getElementById(id)
  let page = 0, revision = -1, lastQuery = '', lastData = null, editId = '', busy = false, rerun = false, enabledPending = false, expanded = false
  let rollingTimer = null
  const toastedAlerts = new Set()

  const make = (tag, className, text) => { const el = document.createElement(tag); if (className) el.className = className; if (text !== undefined) el.textContent = String(text); return el }
  const date = value => new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
  const query = () => ({ page, session_id: $('analysisSession').value, window: $('analysisWindow').value, filter: $('analysisFilter').value, tag: $('analysisTag').value })

  const actionButton = (label, className, action) => {
    const el = make('button', className, label); el.type = 'button'
    el.addEventListener('click', async () => {
      el.disabled = true
      try { const result = await action(); if (result?.state) onStateUpdate(result.state); await refresh(true) }
      catch (error) { showToast(error.message, 'error') }
      finally { el.disabled = false }
    })
    return el
  }

  function applyFilter({ window: win, filter, tag, scrollToComments = false } = {}) {
    if (win !== undefined) $('analysisWindow').value = win
    if (filter !== undefined) $('analysisFilter').value = filter
    if (tag !== undefined) $('analysisTag').value = tag
    page = 0
    syncFilterControls()
    void refresh(true).then(() => {
      if (scrollToComments) $('analysisComments')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    })
  }

  function syncFilterControls() {
    const currentWindow = $('analysisWindow').value
    const currentFilter = $('analysisFilter').value
    const currentTag = $('analysisTag').value
    for (const btn of document.querySelectorAll('#analysisWindowPills [data-window]')) {
      const active = btn.dataset.window === currentWindow
      btn.classList.toggle('active', active)
      btn.setAttribute('aria-pressed', String(active))
    }
    for (const btn of document.querySelectorAll('#analysisFilterPills [data-filter]')) {
      const active = btn.dataset.filter === currentFilter || (btn.dataset.filter === 'negative' && currentFilter === 'negative_or_mixed') || (btn.dataset.filter === 'purchase' && ['high_intent', 'unviewed_high'].includes(currentFilter))
      btn.classList.toggle('active', active)
    }
    if ($('analysisClearFilters')) $('analysisClearFilters').hidden = currentFilter === 'all' && !currentTag
  }

  function renderSubFilters(summary) {
    const wrap = $('analysisSubFilters')
    if (!wrap) return
    const currentFilter = $('analysisFilter').value
    const currentTag = $('analysisTag').value
    const tagCountMap = new Map((summary.tags || []).map(item => [item.tag, item.count]))
    const negCountMap = new Map((summary.negative_issues || []).map(item => [item.tag, item.count]))

    if (['negative', 'mixed', 'negative_or_mixed'].includes(currentFilter)) {
      wrap.hidden = false
      const items = [make('span', 'analysis-sub-label', '负面问题细分：')]
      const allBtn = make('button', `chip-btn${!currentTag ? ' active' : ''}`, '全部负面')
      allBtn.type = 'button'
      allBtn.addEventListener('click', () => applyFilter({ tag: '' }))
      items.push(allBtn)
      for (const tag of NEGATIVE_TAGS) {
        const count = negCountMap.get(tag) || 0
        const btn = make('button', `chip-btn${currentTag === tag ? ' active' : ''}`, count ? `${ANALYSIS_TAGS[tag]} ${count}` : ANALYSIS_TAGS[tag])
        btn.type = 'button'
        btn.dataset.subTag = tag
        btn.addEventListener('click', () => applyFilter({ tag: currentTag === tag ? '' : tag }))
        items.push(btn)
      }
      wrap.replaceChildren(...items)
      return
    }

    if (['purchase', 'high_intent', 'unviewed_high'].includes(currentFilter)) {
      wrap.hidden = false
      const c = summary.counts || {}
      const items = [make('span', 'analysis-sub-label', '购买机会细分：')]
      const levels = [
        ['purchase', '全部意向', c.purchase_total || 0],
        ['high_intent', '高购买意向', c.high || 0],
        ['unviewed_high', '未查看高意向', c.unviewed_high || 0],
      ]
      for (const [f, label, count] of levels) {
        const btn = make('button', `chip-btn${currentFilter === f && !currentTag ? ' active' : ''}`, count ? `${label} ${count}` : label)
        btn.type = 'button'
        btn.addEventListener('click', () => applyFilter({ filter: f, tag: '' }))
        items.push(btn)
      }
      for (const tag of OPPORTUNITY_TAGS) {
        const count = tagCountMap.get(tag) || 0
        const btn = make('button', `chip-btn${currentTag === tag ? ' active' : ''}`, count ? `${ANALYSIS_TAGS[tag]} ${count}` : ANALYSIS_TAGS[tag])
        btn.type = 'button'
        btn.dataset.subTag = tag
        btn.addEventListener('click', () => applyFilter({ tag: currentTag === tag ? '' : tag }))
        items.push(btn)
      }
      wrap.replaceChildren(...items)
      return
    }

    wrap.hidden = true
    wrap.replaceChildren()
  }

  function renderTabBadge(analysis) {
    const badge = $('analysisTabBadge')
    if (!badge) return
    const alertCount = analysis?.alerts?.length || 0
    const unviewedHigh = analysis?.summary?.counts?.unviewed_high || 0
    if (alertCount > 0) {
      badge.hidden = false
      badge.className = 'analysis-tab-badge is-danger'
      badge.textContent = `${alertCount} 告警`
    } else if (unviewedHigh > 0) {
      badge.hidden = false
      badge.className = 'analysis-tab-badge is-intent'
      badge.textContent = `${unviewedHigh} 高意向`
    } else {
      badge.hidden = true
      badge.textContent = ''
    }
  }

  function updateTagEditCount() {
    const count = document.querySelectorAll('[name="analysisEditTag"]:checked').length
    if ($('analysisEditTagCount')) $('analysisEditTagCount').textContent = `已选 ${count} / 8`
  }

  function setExpanded(flag) {
    expanded = Boolean(flag)
    $('analysisView')?.classList.toggle('is-expanded', expanded)
    const btn = $('analysisExpandBtn')
    if (btn) {
      btn.textContent = expanded ? '收起' : '展开'
      btn.setAttribute('aria-pressed', String(expanded))
    }
  }

  function render(data) {
    lastData = data
    const { summary, comments } = data, c = summary.counts, percent = summary.percentages
    const currentFilter = $('analysisFilter').value, currentTag = $('analysisTag').value

    const sessions = $('analysisSession'), selected = sessions.value
    sessions.replaceChildren(new Option('当前场次', ''))
    for (const session of data.sessions) sessions.add(new Option(`${date(session.started_at)} · 房间 ${session.room}`, session.id))
    sessions.value = selected

    $('analysisSessionInfo').textContent = summary.session
      ? `场次开始：${date(summary.session.started_at)} · 房间 ${summary.session.room} · 统计仅覆盖系统实际采集到的评论。`
      : '尚无分析场次，连接房间并开启分析后自动创建。'

    const topNeg = summary.top_negative_issue
    const cards = [
      {
        label: '已分析',
        value: String(c.done),
        sub: c.analyzing ? `分析中 ${c.analyzing} · 待分析 ${c.pending}` : `待分析 ${c.pending}`,
        tone: '',
        active: currentFilter === 'all' && !currentTag,
        onClick: () => applyFilter({ filter: 'all', tag: '' }),
      },
      {
        label: '正面',
        value: `${c.positive} (${percent.positive}%)`,
        sub: '正向评价',
        tone: 'is-positive',
        active: currentFilter === 'positive',
        onClick: () => applyFilter({ filter: 'positive', tag: '' }),
      },
      {
        label: '负面',
        value: `${c.negative} (${percent.negative}%)`,
        sub: c.negative ? '点击细分问题' : '暂无负面',
        tone: 'is-negative',
        active: currentFilter === 'negative',
        onClick: () => applyFilter({ filter: 'negative', tag: '' }),
      },
      {
        label: '正负混合',
        value: `${c.mixed} (${percent.mixed}%)`,
        sub: '含赞赏与吐槽',
        tone: 'is-mixed',
        active: currentFilter === 'mixed',
        onClick: () => applyFilter({ filter: 'mixed', tag: '' }),
      },
      {
        label: '高购买意向',
        value: String(c.high),
        sub: c.unviewed_high ? `${c.unviewed_high} 条待查看` : `共 ${c.purchase_total || 0} 条意向`,
        tone: 'is-intent',
        active: ['high_intent', 'unviewed_high'].includes(currentFilter),
        onClick: () => applyFilter({ filter: c.unviewed_high ? 'unviewed_high' : 'high_intent', tag: '' }),
      },
      {
        label: '最多负面问题',
        value: topNeg ? `${ANALYSIS_TAGS[topNeg.tag]} ${topNeg.count} 条` : '暂无',
        sub: topNeg ? `涉及 ${topNeg.nicknames} 个不同昵称` : '当前无集中负面',
        tone: topNeg ? 'is-warning' : '',
        active: !!(topNeg && currentTag === topNeg.tag),
        onClick: () => topNeg ? applyFilter({ filter: 'negative_or_mixed', tag: topNeg.tag, scrollToComments: true }) : applyFilter({ filter: 'negative', tag: '' }),
      },
    ]

    $('analysisMetrics').replaceChildren(...cards.map(card => {
      const item = make('button', `analysis-metric ${card.tone}${card.active ? ' active' : ''}`)
      item.type = 'button'
      item.append(make('span', 'analysis-metric-label', card.label), make('strong', 'analysis-metric-value', card.value), make('small', 'analysis-metric-sub', card.sub))
      item.addEventListener('click', card.onClick)
      return item
    }))

    const secondary = $('analysisSecondaryStats')
    if (secondary) {
      const items = [
        { label: `中性 ${c.neutral} (${percent.neutral}%)`, filter: 'neutral' },
        { label: `无法判断 ${c.unknown}`, filter: 'unknown' },
        { label: c.retrying ? `待分析 ${c.pending}（含 ${c.retrying} 待重试）` : `待分析 ${c.pending}`, filter: 'pending' },
        { label: `分析失败 ${c.failed}`, filter: 'failed' },
      ].map(item => {
        const btn = make('button', `analysis-mini-stat${currentFilter === item.filter ? ' active' : ''}`, item.label)
        btn.type = 'button'
        btn.addEventListener('click', () => applyFilter({ filter: item.filter, tag: '' }))
        return btn
      })
      if (c.failed > 0) {
        items.push(actionButton('重试全部失败', 'btn btn-ghost btn-sm analysis-retry-all', () => apiPost('/api/comment-analysis/retry-failed', { session_id: $('analysisSession').value || undefined })))
      }
      secondary.replaceChildren(...items)
    }

    const alerts = []
    if (summary.session?.gaps) {
      const gap = make('div', 'analysis-alert is-gap')
      gap.append(make('span', '', `采集缺口（本场 ${summary.session.gaps} 次）：${summary.session.last_gap}`))
      alerts.push(gap)
    }
    for (const alert of data.alerts) {
      const box = make('div', 'analysis-alert is-danger')
      const ratioText = typeof alert.percent === 'number' && alert.total_5m ? `（占比 ${alert.percent}%）` : ''
      box.append(make('span', 'analysis-alert-text', `最近 5 分钟出现 ${alert.count} 条${ANALYSIS_TAGS[alert.tag]}${ratioText}，涉及 ${alert.nicknames} 个不同昵称。`))
      const btns = make('div', 'analysis-alert-actions')
      const viewBtn = make('button', 'btn btn-ghost btn-sm', '查看原评论')
      viewBtn.type = 'button'
      viewBtn.addEventListener('click', () => applyFilter({ window: '5m', filter: 'negative_or_mixed', tag: alert.tag, scrollToComments: true }))
      const snoozeBtn = actionButton('5分钟内不提醒', 'btn btn-ghost btn-sm', () => apiPost('/api/comment-analysis/ack-alert', { tag: alert.tag, session_id: summary.session?.id }))
      btns.append(viewBtn, snoozeBtn)
      box.append(btns)
      alerts.push(box)
    }
    if (c.unviewed_high) {
      const box = make('div', 'analysis-alert is-intent')
      box.append(make('span', 'analysis-alert-text', `有 ${c.unviewed_high} 条高购买意向评论尚未查看。`))
      const btns = make('div', 'analysis-alert-actions')
      const viewBtn = make('button', 'btn btn-ghost btn-sm', '查看评论')
      viewBtn.type = 'button'
      viewBtn.addEventListener('click', () => applyFilter({ filter: 'unviewed_high', tag: '', scrollToComments: true }))
      const markAllBtn = actionButton('全部标为已查看', 'btn btn-ghost btn-sm', () => apiPost('/api/comment-analysis/viewed-all', { session_id: summary.session?.id }))
      btns.append(viewBtn, markAllBtn)
      box.append(btns)
      alerts.push(box)
    }
    $('analysisAlerts').replaceChildren(...alerts)

    $('analysisTopTags').replaceChildren(...summary.tags.slice(0, 10).map(({ tag, count }) => {
      const active = currentTag === tag
      const isNegative = NEGATIVE_TAGS.includes(tag)
      const btn = make('button', `chip-btn${active ? ' active' : ''}${isNegative ? ' is-negative-tag' : ''}`, `${ANALYSIS_TAGS[tag]} ${count}`)
      btn.type = 'button'
      btn.addEventListener('click', () => applyFilter({ tag: active ? '' : tag, scrollToComments: true }))
      return btn
    }))

    renderSubFilters(summary)
    syncFilterControls()

    const rows = comments.map(comment => {
      const row = make('article', 'analysis-comment'); row.dataset.commentId = comment.id
      const header = make('div', 'analysis-comment-head'); header.append(make('strong', '', comment.user), make('time', '', date(comment.at)))
      const tags = make('div', 'analysis-tags')
      if (comment.status === 'done') {
        const sentBtn = make('button', `analysis-label sentiment-${comment.sentiment}`, ANALYSIS_SENTIMENTS[comment.sentiment])
        sentBtn.type = 'button'; sentBtn.title = '按该情绪筛选'
        sentBtn.addEventListener('click', () => applyFilter({ filter: comment.sentiment }))
        const intentBtn = make('button', `analysis-label intent-${comment.purchase_intent}`, ANALYSIS_INTENTS[comment.purchase_intent])
        intentBtn.type = 'button'; intentBtn.title = '按购买意向筛选'
        intentBtn.addEventListener('click', () => applyFilter({ filter: comment.purchase_intent === 'high' ? 'high_intent' : comment.purchase_intent === 'none' ? 'all' : 'purchase' }))
        tags.append(sentBtn, intentBtn)
        for (const tag of comment.tags) {
          const isNeg = NEGATIVE_TAGS.includes(tag)
          const tagBtn = make('button', `analysis-label is-clickable${isNeg ? ' is-negative-tag' : ''}${currentTag === tag ? ' is-active-tag' : ''}`, ANALYSIS_TAGS[tag])
          tagBtn.type = 'button'; tagBtn.title = '点击查看该标签的全部原评论'
          tagBtn.addEventListener('click', () => applyFilter({ tag: currentTag === tag ? '' : tag }))
          tags.append(tagBtn)
        }
        if (comment.manual) tags.append(make('span', 'analysis-label is-manual', '人工纠正'))
      } else {
        const statusText = comment.status === 'failed'
          ? '分析失败'
          : comment.status === 'analyzing'
            ? '分析中'
            : comment.attempts > 0
              ? `待重试 (${comment.attempts}/3)`
              : '待分析'
        tags.append(make('span', `analysis-label status-${comment.status}${comment.status === 'pending' && comment.attempts > 0 ? ' is-retrying' : ''}`, statusText))
      }
      row.append(header, make('p', 'analysis-comment-text', comment.text), tags)
      if (comment.reason) row.append(make('p', 'hint-line', `依据：${comment.reason}`))
      if (comment.error) row.append(make('p', 'hint-line analysis-error-line', comment.error))
      const actions = make('div', 'btn-row')
      const editBtn = make('button', 'btn btn-ghost btn-sm', '纠正分析')
      editBtn.type = 'button'
      editBtn.addEventListener('click', () => openEditor(comment))
      actions.append(editBtn)
      if (comment.status === 'failed') actions.append(actionButton('重试分析', 'btn btn-ghost btn-sm', () => apiPost('/api/comment-analysis/retry', { id: comment.id })))
      if (comment.purchase_intent === 'high') actions.append(comment.viewed ? make('span', 'hint-line', '已查看') : actionButton('标记已查看', 'btn btn-ghost btn-sm', () => apiPost('/api/comment-analysis/viewed', { id: comment.id })))
      row.append(actions)
      return row
    })
    $('analysisComments').replaceChildren(...(rows.length ? rows : [make('div', 'empty-state', '当前条件下暂无评论。')]))
    $('analysisPageInfo').textContent = `${data.total} 条 · 第 ${data.page + 1} / ${Math.max(1, Math.ceil(data.total / 50))} 页`
    $('analysisPrev').disabled = page === 0; $('analysisNext').disabled = (page + 1) * 50 >= data.total
    ensureRollingRefresh(data)
  }

  function ensureRollingRefresh(data) {
    const needsRolling = !$('analysisView').hidden && ($('analysisWindow').value === '5m' || (data?.alerts?.length || 0) > 0)
    if (needsRolling && !rollingTimer) {
      rollingTimer = setInterval(() => {
        if ($('analysisView').hidden) { clearInterval(rollingTimer); rollingTimer = null; return }
        void refresh(true)
      }, 15000)
    } else if (!needsRolling && rollingTimer) {
      clearInterval(rollingTimer); rollingTimer = null
    }
  }

  async function refresh(force = false) {
    if (busy) { rerun = true; return }
    const args = query(), key = JSON.stringify(args)
    if (!force && key === lastQuery) return
    busy = true
    try {
      const data = await apiPost('/api/comment-analysis/list', args)
      if (JSON.stringify(query()) === key) {
        // A moving five-minute window or changed filter may make the last page empty.
        if (page && page * 50 >= data.total) { page = Math.max(0, Math.ceil(data.total / 50) - 1); rerun = true }
        else { render(data); lastQuery = key }
      } else rerun = true
    } catch (error) { $('analysisStatus').textContent = `评论分析记录读取失败：${error.message}` }
    finally { busy = false; if (rerun) { rerun = false; void refresh(true) } }
  }

  function openEditor(comment) {
    editId = comment.id
    $('analysisCorrectionComment').textContent = `${comment.user}：${comment.text}`
    $('analysisEditSentiment').value = comment.sentiment || 'unknown'
    $('analysisEditIntent').value = comment.purchase_intent || 'none'
    $('analysisEditReason').value = comment.reason || ''
    for (const input of document.querySelectorAll('[name="analysisEditTag"]')) input.checked = comment.tags.includes(input.value)
    updateTagEditCount()
    $('analysisCorrection').hidden = false
    $('analysisCorrection').scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    $('analysisEditReason').focus()
  }

  function closeEditor() {
    $('analysisCorrection').hidden = true
    editId = ''
  }

  function update(state) {
    const analysis = state.comment_analysis
    if (!analysis) return
    if (!enabledPending) $('chkCommentAnalysis').checked = analysis.enabled
    $('analysisNewSession').disabled = !state.room?.connected
    $('analysisStatus').textContent = !analysis.configured
      ? '请先在 Admin 后台填写独立的 DeepSeek 评论分析 API Key。'
      : analysis.error
        ? `分析提示：${analysis.error}`
        : analysis.enabled
          ? `DeepSeek · ${analysis.model} · 分析已开启；评论语音回复关闭时仍继续分析。`
          : `DeepSeek · ${analysis.model} · 分析已关闭，历史结果已保留。`
    renderTabBadge(analysis)

    const sessionId = analysis.summary?.session?.id || ''
    const activeKeys = new Set()
    for (const alert of analysis.alerts || []) {
      const key = `${sessionId}:${alert.tag}`
      activeKeys.add(key)
      if (!toastedAlerts.has(key)) {
        toastedAlerts.add(key)
        showToast(`舆情提醒：最近 5 分钟出现 ${alert.count} 条${ANALYSIS_TAGS[alert.tag]}（涉及 ${alert.nicknames} 个不同昵称）`, 'warning', 6000)
      }
    }
    for (const key of toastedAlerts) if (!activeKeys.has(key)) toastedAlerts.delete(key)

    if (analysis.revision !== revision || !lastData) { revision = analysis.revision; void refresh(true) }
  }

  function wire() {
    const switchView = analysis => {
      if (!analysis && expanded) setExpanded(false)
      $('rawCommentsView').hidden = analysis; $('analysisView').hidden = !analysis
      $('analysisShowRaw').setAttribute('aria-pressed', String(!analysis)); $('analysisShowResults').setAttribute('aria-pressed', String(analysis))
      $('analysisShowRaw').className = `btn btn-sm ${analysis ? 'btn-ghost' : 'btn-primary-soft'}`
      $('analysisShowResults').className = `btn btn-sm ${analysis ? 'btn-primary-soft' : 'btn-ghost'}`
      if (analysis) void refresh(true)
      else if (rollingTimer) { clearInterval(rollingTimer); rollingTimer = null }
    }
    $('analysisShowRaw').addEventListener('click', () => switchView(false))
    $('analysisShowResults').addEventListener('click', () => switchView(true))
    $('analysisExpandBtn')?.addEventListener('click', () => setExpanded(!expanded))

    for (const btn of document.querySelectorAll('#analysisWindowPills [data-window]')) {
      btn.addEventListener('click', () => applyFilter({ window: btn.dataset.window }))
    }
    for (const btn of document.querySelectorAll('#analysisFilterPills [data-filter]')) {
      btn.addEventListener('click', () => applyFilter({ filter: btn.dataset.filter, tag: '' }))
    }
    $('analysisClearFilters')?.addEventListener('click', () => applyFilter({ filter: 'all', tag: '' }))

    for (const id of ['analysisSession', 'analysisWindow', 'analysisFilter', 'analysisTag']) {
      $(id).addEventListener('change', () => { page = 0; syncFilterControls(); void refresh(true) })
    }
    $('analysisPrev').addEventListener('click', () => { page = Math.max(0, page - 1); void refresh(true) })
    $('analysisNext').addEventListener('click', () => { page++; void refresh(true) })
    $('chkCommentAnalysis').addEventListener('change', async () => {
      enabledPending = true; $('chkCommentAnalysis').disabled = true
      try { const result = await apiPost('/api/comment-analysis/toggle', { enabled: $('chkCommentAnalysis').checked }); onStateUpdate(result.state) }
      catch (error) { $('chkCommentAnalysis').checked = !$('chkCommentAnalysis').checked; showToast(error.message, 'error') }
      finally { enabledPending = false; $('chkCommentAnalysis').disabled = false }
    })
    $('analysisNewSession').addEventListener('click', async () => {
      try { const result = await apiPost('/api/comment-analysis/new-session', {}, $('analysisNewSession')); $('analysisSession').value = ''; page = 0; onStateUpdate(result.state); await refresh(true) }
      catch (error) { showToast(error.message, 'error') }
    })
    $('analysisCancelCorrection').addEventListener('click', closeEditor)
    for (const input of document.querySelectorAll('[name="analysisEditTag"]')) {
      input.addEventListener('change', updateTagEditCount)
    }
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return
      if (!$('analysisCorrection').hidden) closeEditor()
      else if (expanded) setExpanded(false)
    })
    $('analysisCorrection').addEventListener('submit', async event => {
      event.preventDefault()
      const tags = Array.from(document.querySelectorAll('[name="analysisEditTag"]:checked'), input => input.value)
      if (tags.length > 8) { showToast('最多选择 8 个业务标签。', 'error'); return }
      try {
        const result = await apiPost('/api/comment-analysis/correct', { id: editId, sentiment: $('analysisEditSentiment').value, purchase_intent: $('analysisEditIntent').value, tags, reason: $('analysisEditReason').value }, $('analysisSaveCorrection'))
        closeEditor(); onStateUpdate(result.state); await refresh(true); showToast('分析结果已纠正，统计已同步更新。', 'success')
      } catch (error) { showToast(error.message, 'error') }
    })
  }
  return { update, wire }
}
