import { Button } from '@/components/ui/button'
import { ANALYSIS_SENTIMENTS, ANALYSIS_INTENTS, ANALYSIS_TAGS, ANALYSIS_TAG_GROUPS } from '../../../shared/comment-analysis.mjs'

const tagLabel = (key: string) => ANALYSIS_TAGS[key as keyof typeof ANALYSIS_TAGS]

export function CommentAnalysisPanel() {
  return <section className="comment-analysis-panel" id="analysisView" hidden aria-labelledby="analysisHeading">
    <div className="analysis-panel-shell">
      <div className="card-header analysis-panel-header">
        <div className="analysis-title-row">
          <h3 id="analysisHeading">实时评论分析</h3>
          <div className="analysis-header-actions">
            <label className="analysis-toggle"><input type="checkbox" id="chkCommentAnalysis" />开启分析</label>
            <Button type="button" className="btn btn-ghost btn-sm" id="analysisExpandBtn" aria-pressed="false">展开</Button>
          </div>
        </div>
        <p className="hint-line analysis-status-line" id="analysisStatus" role="status">请先在 Admin 后台配置评论分析 API。</p>
      </div>

      <div className="analysis-toolbar analysis-session-bar">
        <div className="analysis-window-pills" id="analysisWindowPills" role="group" aria-label="统计时间窗口">
          <button type="button" className="chip-btn active" data-window="session" aria-pressed="true">本场累计</button>
          <button type="button" className="chip-btn" data-window="5m" aria-pressed="false">最近 5 分钟</button>
        </div>
        <Button type="button" className="btn btn-ghost btn-sm" id="analysisNewSession">新场次</Button>
        <label className="analysis-select-inline">
          <span>场次</span>
          <select id="analysisSession" aria-label="分析场次"><option value="">当前场次</option></select>
        </label>
        <label className="analysis-select-compact analysis-window-select-wrap">
          <span>统计范围</span>
          <select id="analysisWindow" aria-label="统计范围"><option value="session">本场累计</option><option value="5m">最近 5 分钟</option></select>
        </label>
      </div>
      <p className="hint-line analysis-session-info" id="analysisSessionInfo" />

      <div className="analysis-metrics" id="analysisMetrics" aria-label="实时概览统计" />
      <div className="analysis-secondary-stats" id="analysisSecondaryStats" />
      <p className="hint-line analysis-footnote">情绪占比以已完成且可判断情绪的评论为分母；购买意向为评论信号，不代表成交概率；多标签可重复计数。</p>

      <div id="analysisAlerts" className="analysis-alerts" role="status" aria-live="polite" />

      <div className="analysis-tags-section">
        <div id="analysisTopTags" className="analysis-tags" aria-label="问题与机会标签统计" />
      </div>

      <div className="analysis-filter-pills" id="analysisFilterPills" role="group" aria-label="快捷筛选">
        <button type="button" className="filter-pill active" data-filter="all">全部</button>
        <button type="button" className="filter-pill" data-filter="purchase">购买意向</button>
        <button type="button" className="filter-pill" data-filter="positive">正面</button>
        <button type="button" className="filter-pill" data-filter="negative">负面</button>
        <button type="button" className="filter-pill" data-filter="pending">待分析</button>
        <button type="button" className="filter-pill" data-filter="failed">分析失败</button>
      </div>

      <div id="analysisSubFilters" className="analysis-sub-filters" hidden aria-label="细分问题与机会筛选" />

      <div className="analysis-toolbar analysis-filter-bar">
        <label>评论筛选
          <select id="analysisFilter" aria-label="分析评论筛选">
            <option value="all">全部评论</option>
            <option value="purchase">购买意向</option>
            <option value="high_intent">高购买意向</option>
            <option value="unviewed_high">未查看的高购买意向</option>
            <option value="negative_or_mixed">负面及正负混合</option>
            {Object.entries(ANALYSIS_SENTIMENTS).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
            <option value="pending">待分析</option>
            <option value="failed">分析失败</option>
          </select>
        </label>
        <label>业务标签
          <select id="analysisTag" aria-label="业务标签筛选">
            <option value="">全部标签</option>
            {ANALYSIS_TAG_GROUPS.map(group => (
              <optgroup key={group.id} label={group.label}>
                {group.tags.map(key => <option value={key} key={key}>{tagLabel(key)}</option>)}
              </optgroup>
            ))}
          </select>
        </label>
        <Button type="button" className="btn btn-ghost btn-sm" id="analysisClearFilters" hidden>清除筛选</Button>
      </div>

      <div id="analysisComments" className="analysis-comments">
        <div className="empty-state">开启分析后，采集到的评论会在这里显示。</div>
      </div>

      <div className="analysis-pagination">
        <Button type="button" className="btn btn-ghost btn-sm" id="analysisPrev">上一页</Button>
        <span id="analysisPageInfo">0 条</span>
        <Button type="button" className="btn btn-ghost btn-sm" id="analysisNext">下一页</Button>
      </div>

      <form id="analysisCorrection" className="analysis-correction" hidden>
        <div className="analysis-correction-head">
          <h3>纠正分析结果</h3>
          <span className="hint-inline" id="analysisEditTagCount">已选 0 / 8</span>
        </div>
        <p id="analysisCorrectionComment" />
        <div className="analysis-toolbar">
          <label>情绪
            <select id="analysisEditSentiment">{Object.entries(ANALYSIS_SENTIMENTS).map(([key, label]) => <option value={key} key={key}>{label}</option>)}</select>
          </label>
          <label>购买意向
            <select id="analysisEditIntent">{Object.entries(ANALYSIS_INTENTS).map(([key, label]) => <option value={key} key={key}>{label}</option>)}</select>
          </label>
        </div>
        <fieldset>
          <legend>业务标签（最多 8 个）</legend>
          <div className="analysis-edit-tag-groups">
            {ANALYSIS_TAG_GROUPS.map(group => (
              <div className="analysis-edit-tag-group" key={group.id}>
                <span className="analysis-edit-group-label">{group.label}</span>
                <div className="analysis-edit-tags">
                  {group.tags.map(key => <label key={key}><input type="checkbox" name="analysisEditTag" value={key} />{tagLabel(key)}</label>)}
                </div>
              </div>
            ))}
          </div>
        </fieldset>
        <label htmlFor="analysisEditReason">判断依据</label>
        <textarea id="analysisEditReason" required maxLength={200} rows={2} placeholder="简述人工判断的原评论依据" />
        <div className="btn-row">
          <Button type="submit" className="btn btn-primary btn-sm" id="analysisSaveCorrection">保存纠正</Button>
          <Button type="button" className="btn btn-ghost btn-sm" id="analysisCancelCorrection">取消</Button>
        </div>
      </form>
    </div>
  </section>
}
