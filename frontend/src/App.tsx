import { CompanyBrand } from "@/components/company-brand"
import { Tabs } from "radix-ui"
import { BrowserAudioPlayer } from "@/components/browser-audio-player"
import { CommentAnalysisPanel } from "@/components/comment-analysis-panel"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Label } from "@/components/ui/label"
import { Card } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { SwitchField } from "@/components/ui/switch"
import { WelcomeHero } from "@/components/welcome-hero"
import { AdminPortal } from "@/components/admin-portal"
import { KnowledgePanel } from "@/components/knowledge-panel"
import { LiveRoomPreview } from "@/components/live-room-preview"
import { RoomView } from "@/components/room-view"
import { VoiceSettingsPanel } from "@/components/voice-settings-panel"
import { PersonaSettingsPanel } from "@/components/persona-settings-panel"

export default function App() { return (<>

  <WelcomeHero />
  <div className={"app-shell"} id={"workspacePage"} hidden={true}>

    <aside className={"sidebar"}>
      <div className="brand">
        <CompanyBrand variant="product" />
      </div>

      <nav className={"nav-menu"} aria-label={"主导航"}>
        <div className={"nav-group-label"}>{"直播流程"}</div>
        <Button className={"nav-item active"} data-tab={"overview"}>
          <svg viewBox={"0 0 24 24"} fill={"none"} stroke={"currentColor"} strokeWidth={"2"}><rect x={"3"} y={"3"} width={"7"} height={"9"} rx={"1"}></rect><rect x={"14"} y={"3"} width={"7"} height={"5"} rx={"1"}></rect><rect x={"14"} y={"12"} width={"7"} height={"9"} rx={"1"}></rect><rect x={"3"} y={"16"} width={"7"} height={"5"} rx={"1"}></rect></svg>
          <span>{"开播工作台"}</span>
        </Button>
        <Button className={"nav-item"} data-tab={"product"}>
          <svg viewBox={"0 0 24 24"} fill={"none"} stroke={"currentColor"} strokeWidth={"2"}><path d={"M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z"}></path><path d={"M3 6h18"}></path><path d={"M16 10a4 4 0 0 1-8 0"}></path></svg>
          <span>{"音色与话术"}</span>
        </Button>



        <Button className="nav-item" data-tab="knowledge">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M4 3h6a3 3 0 0 1 3 3v15a4 4 0 0 0-4-2H4z"/><path d="M13 6a3 3 0 0 1 3-3h5v16h-4a4 4 0 0 0-4 2"/></svg>
          <span>商家知识库</span>
        </Button>
      </nav>

      <div className={"sidebar-dock"} id={"sidebarAccountDock"}>
        <div className={"sidebar-account-card"} id={"sidebarAccountCard"}>
          <div className={"sidebar-account-avatar"} aria-hidden={"true"}>
            <img id={"sidebarAccountAvatarImg"} alt={""} hidden={true} />
            <span id={"sidebarAccountAvatarFallback"}>{"抖"}</span>
          </div>
          <div className={"sidebar-account-info"}>
            <div className={"sidebar-account-head"}>
              <span className={"sidebar-account-name"} id={"sidebarAccountNickname"}>{"未登录"}</span>
              <span className={"sidebar-account-status"} id={"sidebarAccountStatus"}>
                <span className={"sidebar-account-dot"} aria-hidden={"true"}></span>
                <span id={"sidebarAccountStatusText"}>{"未登录"}</span>
              </span>
            </div>
            <div className={"sidebar-account-meta"} id={"sidebarAccountMeta"}>{"请先登录抖音账号"}</div>
          </div>
        </div>
        <Button className="btn btn-ghost btn-sm" id="btnDouyinLogout" type="button" hidden={true}>退出登录</Button>
      </div>
    </aside>


    <main className={"main-content"}>
      <div className="workspace-mobile-account">
        <span id="mobileAccountNickname">未登录</span>
        <Button className="btn btn-ghost btn-sm" id="btnMobileDouyinLogout" type="button" hidden={true}>退出登录</Button>
      </div>
      <div id="workspaceLoginMount" />

      <section className={"tab-panel active"} id={"tab-overview"} data-stage="prepare">
        <div className={"overview-flip-scene"}>
          <div className={"overview-flip-card"} id={"overviewFlipCard"}>
            <Card className={"card overview-flip-face overview-flip-front prepare-room-card"} id={"roomConnection"} data-workspace-stage="prepare">
              <div className={"prepare-card-inner"}>
                <div className={"form-group prepare-room-group"}>
                  <Label htmlFor={"inpRoomUrl"} className={"prepare-room-label"}>{"直播间链接"}</Label>
                  <div className={"input-with-action"}>
                    <Input type={"text"} id={"inpRoomUrl"} placeholder={"粘贴抖音分享文字、https://live.douyin.com/... 或数字房间号"} />
                    <Button className={"btn btn-primary-soft"} id={"btnOpenRoom"} type={"button"}>{"连接直播间"}</Button>
                  </div>
                </div>
                <div className={"prepare-start-row"}>
                  <Button className={"btn btn-primary prepare-start-btn"} id={"btnStart"} type={"button"}>{"开始运行"}</Button>
                </div>
              </div>
            </Card>

            <section className={"card overview-flip-face overview-flip-back live-room-card"} id={"liveRoomCard"} data-workspace-stage="live" aria-label={"直播间工作台"} aria-hidden={true}>
              <div className="live-workspace-topbar">
                <div className="live-workspace-title">
                  <h1>{"开播工作台"}</h1>
                  <Badge className="badge badge-neutral" id="workspaceRunBadge">{"助理未运行"}</Badge>
                </div>
                <div className="room-run-actions" id="roomRunActions" aria-label="直播运行控制">
                  <Button className="btn btn-outline" id="btnLiveFullscreen" type="button" aria-pressed={false}>{"全屏"}</Button>
                  <Button className="btn btn-danger" id="btnStop" type="button" title="停止（F8）">{"停止"}</Button>
                </div>
              </div>

              <div className="live-workspace-grid">
                <LiveRoomPreview />

                <Tabs.Root defaultValue="script" asChild>
                <Card className="card live-script-card" id="liveScriptPanel">
                  <Tabs.List className="live-workspace-tabs" aria-label="工作台内容">
                    <Tabs.Trigger value="script" id="liveScriptTab" aria-controls="liveScriptContent" asChild>
                      <Button type="button" className="live-workspace-tab">直播话术</Button>
                    </Tabs.Trigger>
                    <Tabs.Trigger value="comments" id="liveCommentsTab" aria-controls="audienceComments" asChild>
                      <Button type="button" className="live-workspace-tab">观众评论</Button>
                    </Tabs.Trigger>
                  </Tabs.List>
                  <Tabs.Content value="script" forceMount className="live-script-section" id="liveScriptContent" aria-labelledby="liveScriptTab">
                    <div className="card-header">
                      <div className="live-card-title-group">
                        <h2>直播话术</h2>
                        <Badge className="badge badge-info" id="liveScriptCount">0 段</Badge>
                      </div>
                      <SwitchField
                        id={"chkBroadcastPlayback"}
                        label={"播放播报"}
                        labelId={"broadcastPlaybackLabel"}
                        reverse={true}
                        defaultChecked={false}
                        disabled={true}
                      />
                    </div>
                    <div className="script-knowledge-box live-knowledge-box" id="liveScriptKnowledgeSection">
                      <p className="hint-line" id="liveHostPersonaSummary">当前人设：通用带货主播。可停止运行后前往“音色与话术”设置。</p>
                      <div className="script-knowledge-head">
                        <span className="sub-label">{"选择当前商品文档"}</span>
                        <div className="btn-row">
                          <Button className="btn btn-ghost btn-sm" id="btnLiveClearSelectedDocs" type="button">{"清空"}</Button>
                          <Button className="btn btn-ghost btn-sm" data-jump="knowledge" type="button">{"前往知识库"}</Button>
                        </div>
                      </div>
                      <div className="script-knowledge-list" id="liveScriptKnowledgeDocList">
                        <p className="empty-state">{"暂无已上传文档，请先前往「商家知识库」上传文档。"}</p>
                      </div>
                      <p className="hint-line" id="liveScriptKnowledgeSelection" role="status">当前未选择商品文档；每次只使用一份文档。</p>
                      <div className="btn-row live-knowledge-actions">
                        <Label htmlFor="liveInpScriptCount">{"生成话术数量"}</Label>
                        <select id="liveInpScriptCount" defaultValue="3" aria-label="生成话术数量">
                          {[1, 2, 3, 4, 5].map(count => <option key={count} value={count}>{count} 组不同话术</option>)}
                        </select>
                        <Button className="btn btn-primary-soft btn-sm" id="btnLiveGenerateScript" type="button">{"AI 生成话术"}</Button>
                      </div>
                    </div>
                    <p className="hint-line" id="liveScriptGenerationStatus" role="status" aria-live="polite" hidden={true}></p>
                    <div className="form-group">
                      <Textarea id="inpLiveScript" aria-label="循环播报稿 · 每行一段" rows={7} placeholder="选择知识库文档并点击“AI 生成话术”，也可以在这里直接编辑。" />
                    </div>
                    <div className="btn-row">
                      <Button className="btn btn-primary" id="btnApplyLiveScript" type="button">应用话术</Button>
                      <Button className="btn btn-ghost" id="btnToggleLiveVoice" type="button" aria-expanded={false} aria-controls="liveVoicePanel">音色设置与克隆</Button>
                    </div>
                    <p className="hint-line" id="liveScriptStatus" role="status" aria-live="polite">请先点击“应用话术”，应用后点击“播放播报”才会有声音。</p>
                    <VoiceSettingsPanel scope="live" />
                    <div className={"form-group"} id="broadcastIntervalSettings">
                      <Label htmlFor={"inpBroadcastInterval"}>{"整轮播完后间隔（秒）"}</Label>
                      <div className={"input-with-action"}>
                        <Input type={"number"} id={"inpBroadcastInterval"} min={0} max={3600} step={1} defaultValue={5} aria-describedby={"broadcastIntervalHint"} />
                        <Button className={"btn btn-primary-soft"} id={"btnApplyBroadcastInterval"} type={"button"}>{"应用间隔"}</Button>
                      </div>
                      <p className={"hint-line"} id={"broadcastIntervalHint"}>{"可填写 0～3600 秒；0 表示连续循环。应用后立即生效并自动保存，当前话术不会重播。"}</p>
                    </div>
                  </Tabs.Content>

                  <Tabs.Content value="comments" forceMount className="live-comments-section" id="audienceComments" aria-labelledby="liveCommentsTab">
                    <div className={"card-header"}>
                      <h2>{"可解析观众评论"}</h2>
                      <Badge className={"badge badge-neutral"} id={"ovOcrCountBadge"}>{"0 条"}</Badge>
                    </div>
                    <div className="btn-row analysis-view-tabs" role="group" aria-label="评论视图">
                      <Button type="button" className="btn btn-primary-soft btn-sm" id="analysisShowRaw" aria-pressed="true">实时评论</Button>
                      <Button type="button" className="btn btn-ghost btn-sm" id="analysisShowResults" aria-pressed="false">
                        <span>评论分析</span>
                        <span className="analysis-tab-badge" id="analysisTabBadge" hidden />
                      </Button>
                    </div>
                    <div id="rawCommentsView">
                    <SwitchField id={"chkCommentReplies"} label={"评论语音回复"} defaultChecked={false} />
                    <p className="hint-line" id="commentReplyStatus" role="status" aria-live="polite">语音回复已关闭，继续读取评论。</p>
                    <div className={"status-banner"} id={"screenOcrStatus"}>{"等待登录抖音并连接房间。"}</div>
                    <div className={"parsed-comments-box tall"} id={"screenParsedComments"}>
                      <div className={"empty-state"}>{"连接房间后自动展示评论。"}</div>
                    </div>
                    </div>
                    <CommentAnalysisPanel />
                  </Tabs.Content>
                </Card>
                </Tabs.Root>
              </div>
            </section>
          </div>
        </div>
      </section>


      <section className={"tab-panel"} id={"tab-product"}>
        <div className={"page-head"}>
          <div>
            <h1>{"音色与话术"}</h1>
          </div>
          <div className={"page-head-meta"}>
            <Button className="btn btn-ghost" data-jump="overview" type="button">返回开播工作台</Button>{" "}
            <Button className={"btn btn-outline"} id={"btnSaveProduct"} type={"button"}>{"保存配置"}</Button>
          </div>
        </div>

        <div className={"grid-12"}>
          <div className={"col-6 stack-col"}>
            <PersonaSettingsPanel />
            <VoiceSettingsPanel scope="product" />
          </div>

          <div className={"col-6 stack-col"}>
            <Card className={"card"} id={"scriptGenerationCard"}>
              <div className={"card-header"}>
                <h2>{"话术生成"}</h2>
                <Badge className={"badge badge-info"} id={"segmentCountBadge"} hidden={true}>{"0 段"}</Badge>
              </div>
              <div className={"script-knowledge-box"} id={"scriptKnowledgeSection"}>
                <div className={"script-knowledge-head"}>
                  <span className={"sub-label"}>{"选择当前商品文档"}</span>
                  <div className={"btn-row"}>
                    <Button className={"btn btn-ghost btn-sm"} id={"btnClearSelectedDocs"} type={"button"}>{"清空"}</Button>
                    <Button className={"btn btn-ghost btn-sm"} data-jump="knowledge" type="button">{"前往知识库"}</Button>
                  </div>
                </div>
                <div className={"script-knowledge-list"} id={"scriptKnowledgeDocList"}>
                  <p className={"empty-state"}>{"暂无已上传文档，请先前往「商家知识库」上传文档。"}</p>
                </div>
                <p className="hint-line" id="scriptKnowledgeSelection" role="status">当前未选择商品文档；每次只使用一份文档。</p>
              </div>
              <div className={"btn-row"}>
                <Label htmlFor="inpScriptCount">生成话术数量</Label>
                <select id="inpScriptCount" defaultValue="3" aria-label="生成话术数量">
                  {[1, 2, 3, 4, 5].map(count => <option key={count} value={count}>{count} 组不同话术</option>)}
                </select>
                <Button className={"btn btn-primary"} id={"btnGenerateScript"} type={"button"}>{"AI 生成话术"}</Button>
              </div>
              <p className={"hint-line"} id={"scriptGenerationStatus"} role={"status"} aria-live={"polite"}>{"选择当前商品文档后，AI 生成多组不同表达的产品介绍，依次播放完后循环；具体问题在评论提问时检索文档回答。"}</p>
              <div id="scriptGenerationResult" hidden={true}>
                <div className={"form-group"}>
                  <Label htmlFor={"inpProdPoints"}>{"循环语音播报稿 · 每行一段，末段播完后自动从第一段循环 "}<span className={"req"}>{"*"}</span></Label>
                  <Textarea id={"inpProdPoints"} rows={8} placeholder={"选择知识库文档并点击“AI 生成话术”自动填写，也可以自行编辑；每行一段…"}></Textarea>
                </div>
                <div className={"btn-row"}>
                  <Button className={"btn btn-primary-soft"} id={"btnTrySpeech"} type={"button"}>{"试听第一段"}</Button>
                  <span className={"hint-inline"}>{"使用当前直播播报音色朗读"}</span>
                </div>
                <div className={"segment-preview-list"} id={"segmentPreviewList"}></div>
              </div>
            </Card>
          </div>
        </div>
      </section>







      <section className={"tab-panel"} id={"tab-logs"}>
        <div className={"page-head"}>
          <div>
            <h1>{"运行日志与实时监控"}</h1>
            <p className={"page-desc"}>{"区分回复预览、语音已播放、已尝试发送与列表已确认；仅“列表已确认”表示在评论区找到了匹配回复。"}</p>
          </div>
          <div className={"page-head-meta"}>
            <Button className={"btn btn-outline btn-sm"} id={"btnExportLogs"} type={"button"}>{"导出日志 (.txt)"}</Button>{" "}
            <Button className={"btn btn-ghost btn-sm"} id={"btnClearLogs"} type={"button"}>{"清空显示"}</Button>
          </div>
        </div>

        <div className={"kpi-grid-6"}>
          <div className={"kpi-card"}><span>{"新评论"}</span><strong id={"logCountComment"}>{"0"}</strong></div>
          <div className={"kpi-card"}><span>{"回复预览"}</span><strong id={"logCountPreview"}>{"0"}</strong></div>
          <div className={"kpi-card"}><span>{"语音回复"}</span><strong id={"logCountSpoken"}>{"0"}</strong></div>
          <div className={"kpi-card"}><span>{"尝试发送"}</span><strong id={"logCountSubmitted"}>{"0"}</strong></div>
          <div className={"kpi-card success"}><span>{"列表确认"}</span><strong id={"logCountDelivered"}>{"0"}</strong></div>
          <div className={"kpi-card"}><span>{"播报段落"}</span><strong id={"logCountSpeech"}>{"0"}</strong></div>
        </div>

        <Card className={"card log-card"}>
          <div className={"log-toolbar"}>
            <div className={"filter-pills"} id={"logFilterPills"}>
              <Button className={"filter-pill active"} data-filter={"all"} type={"button"}>{"全部"}</Button>
              <Button className={"filter-pill"} data-filter={"comments"} type={"button"}>{"评论与回复"}</Button>
              <Button className={"filter-pill"} data-filter={"speech"} type={"button"}>{"语音播报"}</Button>
              <Button className={"filter-pill"} data-filter={"error"} type={"button"}>{"异常告警"}</Button>
            </div>
            <div className={"log-toolbar-right"}>
              <Input type={"text"} id={"inpLogSearch"} className={"log-search"} placeholder={"搜索日志关键字…"} />
              <Label className={"checkbox-item compact"}>
                <Input type={"checkbox"} id={"chkAutoScroll"} defaultChecked={true} />
                <span>{"自动滚动"}</span>
              </Label>
            </div>
          </div>
          <div className={"terminal-console"} id={"fullLogConsole"}>
            <div className={"terminal-empty"}>{"等待运行日志…"}</div>
          </div>
        </Card>
      </section>
      <KnowledgePanel />
    </main>
  </div>

  <BrowserAudioPlayer />
  <AdminPortal />
  <RoomView target="login" />
  <div className={"toast-stack"} id={"toastStack"} aria-live={"polite"}></div>



</>) }
