import demo from '../../../backend/examples/comment-analysis-20.json'

export function CommentAnalysisPanel() {
  return <section className="comment-analysis-panel" id="analysisView" hidden aria-labelledby="analysisHeading">
    <div className="analysis-title-row">
      <h3 id="analysisHeading">购买意向汇总</h3>
      <div className="analysis-title-actions">
        <button type="button" className="btn btn-sm btn-primary-soft" id="analysisDemoButton" disabled>演示分析</button>
        <label className="analysis-toggle">
          <input type="checkbox" id="chkCommentAnalysis" />
          每 20 分钟自动分析
        </label>
      </div>
    </div>
    <div className="analysis-demo-card" id="analysisDemoCard" hidden aria-labelledby="analysisDemoHeading">
      <h4 id="analysisDemoHeading">演示数据 · {demo.comments.length} 条示例评论</h4>
      <p className="hint-line">使用示例评论调用真实模型，无需等待 20 分钟。演示结果不计入直播汇总。</p>
      <details open>
        <summary>查看示例评论</summary>
        <ol className="analysis-demo-comments">
          {demo.comments.map(comment => <li key={comment.id}><strong>{comment.user}：</strong>{comment.text}</li>)}
        </ol>
      </details>
      <p className="hint-line" id="analysisDemoStatus" role="status" />
      <p className="analysis-summary-text" id="analysisDemoSummary" aria-live="polite" hidden />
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
