export function CommentAnalysisPanel() {
  return <section className="comment-analysis-panel" id="analysisView" hidden aria-labelledby="analysisHeading">
    <div className="analysis-title-row">
      <h3 id="analysisHeading">购买意向汇总</h3>
      <label className="analysis-toggle">
        <input type="checkbox" id="chkCommentAnalysis" />
        每 20 分钟自动分析
      </label>
    </div>
    <p className="hint-line" id="analysisStatus" role="status" hidden />
    <div className="analysis-summary-card" id="analysisSummaryCard" hidden>
      <p className="analysis-summary-period" id="analysisSummaryPeriod" />
      <p className="analysis-summary-text" id="analysisSummaryText" aria-live="polite" />
    </div>
    <p className="hint-line" id="analysisNextRun" />
    <p className="hint-line analysis-count-note">按观众账号去重；无法获取账号时按昵称去重。仅统计已采集的评论。</p>
  </section>
}
