import demo from '../../backend/examples/comment-analysis-20.json'

export function createCommentAnalysisController({ apiPost, showToast, onStateUpdate }) {
  const $ = id => document.getElementById(id)
  const date = value => new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
  let enabledPending = false, demoPending = false, lastState = null

  function updateDemoButton() {
    const configured = lastState?.comment_analysis?.configured && lastState?.comment_analysis?.model
    const button = $('analysisDemoButton')
    button.disabled = demoPending || !configured
    button.textContent = demoPending ? '正在分析…' : '演示分析'
    button.title = configured ? '立即分析 20 条示例评论' : '请先在 Admin 后台配置评论分析密钥和模型'
    button.setAttribute('aria-busy', String(demoPending))
  }

  function update(state) {
    lastState = state
    const analysis = state.comment_analysis
    if (!analysis) return
    updateDemoButton()
    const toggle = $('chkCommentAnalysis')
    if (!enabledPending) toggle.checked = analysis.enabled
    toggle.disabled = enabledPending || !analysis.configured
    $('analysisStatus').textContent = !analysis.configured
      ? '请先在 Admin 后台配置评论分析 API，配置后即可自动汇总。'
      : analysis.error || (!analysis.enabled ? '自动分析已暂停，已完成的汇总会保留。'
        : !analysis.connected ? ''
          : analysis.analyzing ? '正在汇总上一个 20 分钟的评论，新评论会进入下一时段。'
            : '正在收集评论，每 20 分钟自动分析一次购买意向。')
    $('analysisStatus').hidden = !$('analysisStatus').textContent
    const report = analysis.report
    $('analysisSummaryCard').hidden = !report
    $('analysisSummaryPeriod').textContent = report
      ? `${date(report.start_at)} — ${date(report.end_at)}` : ''
    $('analysisSummaryText').textContent = report
      ? report.status === 'done' ? report.text : '这个时段的分析未能完成，暂时无法得出购买意向人数。后续时段会继续自动汇总。'
      : ''
    $('analysisNextRun').textContent = analysis.analyzing ? '汇总完成后自动更新，无需手动刷新。'
      : analysis.next_analysis_at ? `下次自动分析：${date(analysis.next_analysis_at)} · 当前已采集 ${analysis.pending_comments} 条评论。` : ''
    const badge = $('analysisTabBadge')
    badge.hidden = !report || report.status !== 'done'
    badge.className = 'analysis-tab-badge is-intent'
    badge.textContent = report?.status === 'done' ? `${report.purchase_viewers} 人有意向` : ''
  }

  function wire() {
    const switchView = analysis => {
      $('rawCommentsView').hidden = analysis
      $('analysisView').hidden = !analysis
      for (const [id, active] of [['analysisShowRaw', !analysis], ['analysisShowResults', analysis]]) {
        $(id).setAttribute('aria-pressed', String(active))
        $(id).className = `btn btn-sm ${active ? 'btn-primary-soft' : 'btn-ghost'}`
      }
    }
    $('analysisShowRaw').addEventListener('click', () => switchView(false))
    $('analysisShowResults').addEventListener('click', () => switchView(true))
    $('analysisDemoButton').addEventListener('click', async () => {
      if (demoPending || $('analysisDemoButton').disabled) return
      demoPending = true
      updateDemoButton()
      $('analysisDemoCard').hidden = false
      $('analysisDemoCard').setAttribute('aria-busy', 'true')
      $('analysisDemoSummary').hidden = true
      $('analysisDemoSummary').textContent = ''
      $('analysisDemoStatus').textContent = '正在调用模型分析 20 条示例评论，请稍候…'
      try {
        const result = await apiPost('/api/comment-analysis/analyze', { comments: demo.comments })
        $('analysisDemoSummary').textContent = result.summary
        $('analysisDemoSummary').hidden = false
        $('analysisDemoStatus').textContent = '演示分析完成 · 以下为本次模型分析结果。'
      } catch (error) {
        $('analysisDemoStatus').textContent = `演示分析失败：${error.message}。可点击「演示分析」重试。`
        showToast(error.message, 'error')
      } finally {
        demoPending = false
        $('analysisDemoCard').setAttribute('aria-busy', 'false')
        updateDemoButton()
      }
    })
    $('chkCommentAnalysis').addEventListener('change', async () => {
      const toggle = $('chkCommentAnalysis')
      enabledPending = true; toggle.disabled = true
      try {
        const result = await apiPost('/api/comment-analysis/toggle', { enabled: toggle.checked })
        onStateUpdate(result.state)
      } catch (error) {
        toggle.checked = !toggle.checked
        showToast(error.message, 'error')
      } finally {
        enabledPending = false
        if (lastState) update(lastState)
        else toggle.disabled = false
      }
    })
  }
  return { update, wire }
}
