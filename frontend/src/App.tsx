import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Label } from "@/components/ui/label"
import { Card } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Table, TableHeader, TableBody, TableRow, TableCell, TableHead } from "@/components/ui/table"
import { WelcomeHero } from "@/components/welcome-hero"
import { AdminPortal } from "@/components/admin-portal"

export default function App() { return (<>

  <WelcomeHero />
  <div className={"app-shell"} id={"workspacePage"} hidden={true}>
    
    <aside className={"sidebar"}>
      <div className={"brand"}>
        <div className={"brand-mark"} aria-hidden={"true"}>
          <svg viewBox={"0 0 24 24"} fill={"none"} stroke={"currentColor"} strokeWidth={"2"}>
            <path d={"M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"}></path>
            <path d={"M19 10v2a7 7 0 0 1-14 0v-2"}></path>
            <line x1={"12"} y1={"19"} x2={"12"} y2={"22"}></line>
          </svg>
        </div>
        <div className={"brand-text"}>
          <div className={"brand-title"}>{"直播助理 "}<span className={"version-tag"} id={"appVersion"}>{"0.5.2"}</span></div>
          <div className={"brand-sub"}>{"网页端控制台"}</div>
        </div>
      </div>

      <nav className={"nav-menu"} aria-label={"主导航"}>
        <div className={"nav-group-label"}>{"直播流程"}</div>
        <Button className={"nav-item active"} data-tab={"overview"}>
          <svg viewBox={"0 0 24 24"} fill={"none"} stroke={"currentColor"} strokeWidth={"2"}><rect x={"3"} y={"3"} width={"7"} height={"9"} rx={"1"}></rect><rect x={"14"} y={"3"} width={"7"} height={"5"} rx={"1"}></rect><rect x={"14"} y={"12"} width={"7"} height={"9"} rx={"1"}></rect><rect x={"3"} y={"16"} width={"7"} height={"5"} rx={"1"}></rect></svg>
          <span>{"开播工作台"}</span>
        </Button>
        <Button className={"nav-item"} data-tab={"product"}>
          <svg viewBox={"0 0 24 24"} fill={"none"} stroke={"currentColor"} strokeWidth={"2"}><path d={"M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z"}></path><path d={"M3 6h18"}></path><path d={"M16 10a4 4 0 0 1-8 0"}></path></svg>
          <span>{"商品与播报"}</span>
        </Button>

        <div className={"nav-group-label"}>{"声音与智能"}</div>
        <Button className={"nav-item"} data-tab={"voice"}>
          <svg viewBox={"0 0 24 24"} fill={"none"} stroke={"currentColor"} strokeWidth={"2"}><path d={"M9 18V5l12-2v13"}></path><circle cx={"6"} cy={"18"} r={"3"}></circle><circle cx={"18"} cy={"16"} r={"3"}></circle></svg>
          <span>{"语音与音色"}</span>
        </Button>

      </nav>

      <div className={"sidebar-dock"}>
        <div className={"dock-actions"}>
          <Button className={"btn btn-primary-soft btn-sm"} id={"btnSidebarLogin"} type={"button"}>{"登录抖音"}</Button>
          <Button className={"btn btn-ghost btn-sm"} id={"btnOpenData"} type={"button"}>{"打开数据目录"}</Button>
          <Button className={"btn btn-ghost btn-sm danger-text"} id={"btnShutdown"} type={"button"}>{"退出软件"}</Button>
        </div>
      </div>
    </aside>

    
    <main className={"main-content"}>
      
      <section className={"tab-panel active"} id={"tab-overview"}>
        <div className={"page-head"}>
          <div>
            <h1>{"开播工作台"}</h1>
            <p className={"page-desc"}>{"连接直播间，查看可解析观众评论和实时播报过程。"}</p>
          </div>
          <div className={"page-head-meta"}>
            <span className={"kbd-hint"}>{"全局快捷键 "}<kbd>{"F8"}</kbd>{" 可随时紧急停止"}</span>
          </div>
        </div>

        
        <Card className={"card"} id={"roomConnection"}>
          <div className={"card-header"}>
            <h2>{"直播间连接"}</h2>
            <Badge className={"badge badge-neutral"} id={"screenRegionBadge"}>{"未连接"}</Badge>
          </div>
          <div id={"accountConnection"} className={"connection-account"}>
            <div className={"btn-row"}>
              <Badge className={"badge badge-neutral"} id={"douyinAccountBadge"}>{"未登录"}</Badge>
              <Button className={"btn btn-outline btn-sm"} id={"btnDouyinLogin"} type={"button"}>{"登录抖音 / 切换账号"}</Button>
              <Button className={"btn btn-ghost btn-sm"} id={"btnRefreshDouyinAccount"} type={"button"}>{"检测账号"}</Button>
            </div>
            <p id={"douyinAccountText"} className={"hint-line"}>{"请先登录抖音，再连接直播间。"}</p>
          </div>
          <div className={"form-group"}>
            <Label htmlFor={"inpRoomUrl"}>{"直播间链接 / 分享文字 / 数字房间号"}</Label>
            <div className={"input-with-action"}>
              <Input type={"text"} id={"inpRoomUrl"} placeholder={"粘贴抖音分享文字、https://live.douyin.com/... 或数字房间号"} />
              <Button className={"btn btn-primary-soft"} id={"btnOpenRoom"} type={"button"}>{"连接直播间"}</Button>
            </div>
          </div>
          <div id={"screenConnectionStatus"} className={"connection-status"}>
            <p className={"hint-line"} id={"screenRegionText"}>{"尚未连接房间"}</p>
            <div className={"btn-row"}>
              <Badge className={"badge badge-neutral"} id={"screenTargetBadge"}>{"等待抖音登录"}</Badge>
              <span className={"hint-inline"} id={"screenTargetText"}>{"登录后自动检测评论输入框"}</span>
            </div>
            <div className={"btn-row"}>
              <Button className={"btn btn-outline btn-sm"} id={"btnTryOcr"} type={"button"}>{"重新检测评论区"}</Button>
              <Button className={"btn btn-outline btn-sm"} id={"btnShowRoom"} type={"button"}>{"打开外部直播窗口"}</Button>
              <Button className={"btn btn-ghost btn-sm"} id={"btnClearRegion"} type={"button"}>{"断开连接"}</Button>
            </div>
          </div>
          <div className={"room-run-actions"} id={"roomRunActions"} aria-label={"直播运行控制"}>
            <Button className={"btn btn-primary"} id={"btnStart"} type={"button"}>{"开始"}</Button>
            <Button className={"btn btn-danger"} id={"btnStop"} type={"button"} title={"停止（F8）"}>{"停止"}</Button>
          </div>
          <p className={"hint-line"}>{"登录和扫码在独立浏览器窗口完成；请保持该窗口打开，软件会使用同一账号读取和回复评论。"}</p>
        </Card>

        <Card className={"card"} id={"audienceComments"}>
          <div className={"card-header"}>
            <h2>{"可解析观众评论"}</h2>
            <Badge className={"badge badge-neutral"} id={"ovOcrCountBadge"}>{"0 条"}</Badge>
          </div>
          <p className={"hint-line"}>{"自动过滤系统提示和当前账号的消息，解析后的观众评论将触发回复。"}</p>
          <div className={"status-banner"} id={"screenOcrStatus"}>{"等待登录抖音并连接房间。"}</div>
          <div className={"parsed-comments-box tall"} id={"screenParsedComments"}>
            <div className={"empty-state"}>{"连接房间后自动展示评论。"}</div>
          </div>
        </Card>

        <Card className={"card"} id={"broadcastProcess"}>
          <div className={"card-header"}>
            <h2>{"播报过程"}</h2>
          </div>
          <div className={"status-banner"} id={"broadcastState"} role={"status"}>{"播报：待机"}</div>
          <div className={"mini-log-list"} id={"overviewLogFeed"} role={"log"} aria-label={"播报记录"}>
            <div className={"empty-state"}>{"暂无播报记录，连接直播间后点击“开始”。"}</div>
          </div>
        </Card>
      </section>

      
      <section className={"tab-panel"} id={"tab-product"}>
        <div className={"page-head"}>
          <div>
            <h1>{"商品资料与讲解稿"}</h1>
            <p className={"page-desc"}>{"助理会严格基于此处录入的商品信息回答观众问题，不编造未录入的价格、材质或承诺。"}</p>
          </div>
          <div className={"page-head-meta"}>
            <Button className={"btn btn-outline"} id={"btnSaveProduct"} type={"button"}>{"保存商品资料"}</Button>
          </div>
        </div>

        <div className={"grid-12"}>
          <div className={"col-7 stack-col"}>
            <Card className={"card"}>
              <div className={"card-header"}>
                <h2>{"商品基础档案"}</h2>
              </div>
              <div className={"form-grid-2"}>
                <div className={"form-group"}>
                  <Label htmlFor={"inpProdName"}>{"商品名称 "}<span className={"req"}>{"*"}</span></Label>
                  <Input type={"text"} id={"inpProdName"} placeholder={"例如：洁柔 Face 艺术油画抽纸"} />
                </div>
                <div className={"form-group"}>
                  <Label htmlFor={"inpProdPrice"}>{"直播售价 "}<span className={"req"}>{"*"}</span></Label>
                  <Input type={"text"} id={"inpProdPrice"} placeholder={"例如：5元/包"} />
                </div>
              </div>
              <div className={"form-group"}>
                <Label htmlFor={"inpProdBrand"}>{"商品品牌"}</Label>
                <Input type={"text"} id={"inpProdBrand"} placeholder={"例如：洁柔；无品牌可留空"} />
              </div>
              <div className={"form-group"}>
                <Label htmlFor={"inpProdDescription"}>{"商品描述 / 卖点"}</Label>
                <Textarea id={"inpProdDescription"} rows={3} placeholder={"填写商品用途、特点和已确认的卖点，AI 会据此生成讲解话术"}></Textarea>
              </div>
              <div className={"form-group"}>
                <Label htmlFor={"inpProdSpec"}>{"规格说明"}</Label>
                <Textarea id={"inpProdSpec"} rows={2} placeholder={"例如：4层，80抽/包，购买前请核对商品详情。"}></Textarea>
              </div>
              <div className={"form-group"}>
                <Label htmlFor={"inpProdMaterial"}>{"材质 / 适用范围"}</Label>
                <Input type={"text"} id={"inpProdMaterial"} placeholder={"未核实可留空，软件不会自动编造"} />
              </div>
              <div className={"form-group"}>
                <Label htmlFor={"inpProdShipping"}>{"发货与运费"}</Label>
                <Textarea id={"inpProdShipping"} rows={2} placeholder={"例如：运费及发货时间请查看商品详情页及结算页"}></Textarea>
              </div>
              <div className={"form-group"}>
                <Label htmlFor={"inpProdAftersales"}>{"售后说明"}</Label>
                <Textarea id={"inpProdAftersales"} rows={3} placeholder={"填写退换货与售后引导说明"}></Textarea>
              </div>
            </Card>

          </div>

          <div className={"col-5 stack-col"}>
            <Card className={"card"}>
              <div className={"card-header"}>
                <h2>{"循环语音播报稿"}</h2>
                <Badge className={"badge badge-info"} id={"segmentCountBadge"}>{"0 段"}</Badge>
              </div>
              <div className={"btn-row"}>
                <Button className={"btn btn-primary"} id={"btnGenerateScript"} type={"button"}>{"AI 生成话术"}</Button>
              </div>
              <p className={"hint-line"} id={"scriptGenerationStatus"} role={"status"} aria-live={"polite"}>{"填写商品名称、品牌、描述和售价后，点击生成即可自动填入话术；可继续编辑和试听。"}</p>
              <div className={"form-group"}>
                <Label htmlFor={"inpProdPoints"}>{"每行一段，末段播完后自动从第一段循环 "}<span className={"req"}>{"*"}</span></Label>
                <Textarea id={"inpProdPoints"} rows={7} placeholder={"点击上方“AI 生成话术”自动填写，也可以自行编辑；每行一段…"}></Textarea>
              </div>
              <div className={"btn-row"}>
                <Button className={"btn btn-primary-soft"} id={"btnTrySpeech"} type={"button"}>{"试听第一段"}</Button>
                <span className={"hint-inline"}>{"使用当前直播播报音色朗读"}</span>
              </div>
              <div className={"segment-preview-list"} id={"segmentPreviewList"}></div>
            </Card>

          </div>
        </div>
      </section>

      


      
      <section className={"tab-panel"} id={"tab-voice"}>
        <div className={"page-head"}>
          <div>
            <h1>{"音色与克隆"}</h1>
          </div>
        </div>
        <p className={"status-banner"} id={"voiceOperationHint"} role={"status"} hidden={true}></p>
        <Card className={"card"} id={"officialVoiceCard"}>
          <div className={"card-header"}><h2>{"音色库"}</h2></div>
          <div className={"voice-section-block"} id={"presetVoicesSection"}>
            <div className={"voice-section-head"}>
              <Badge className={"badge badge-info"} id={"presetVoiceCountBadge"}>{"0 个"}</Badge>
            </div>
            <div className={"preset-toolbar"}>
              <div className={"filter-pills"} id={"presetVoiceCategoryPills"}></div>
              <Input type={"text"} id={"inpPresetVoiceSearch"} className={"preset-search"} placeholder={"搜索音色名称、风格或语言…"} />
            </div>
            <div className={"table-wrap preset-table-wrap"}>
              <Table className={"data-table"}>
                <TableHeader>
                  <TableRow>
                    <TableHead style={{"width": "54px"}}>{"选择"}</TableHead>
                    <TableHead>{"音色名称与特质"}</TableHead>
                    <TableHead>{"适用场景"}</TableHead>
                    <TableHead>{"支持语言"}</TableHead>
                    <TableHead style={{"width": "104px"}}>{"官方示例"}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody id={"presetVoicesBody"}>
                  <TableRow><TableCell colSpan={5} className={"empty-cell"}>{"正在加载 CosyVoice 官方预置音色…"}</TableCell></TableRow>
                </TableBody>
              </Table>
            </div>
          </div>

          <div className={"voice-footer-bar"}>
            <p className={"hint-inline"} id={"selectedVoiceSummary"} role={"status"}>{"请先选择一个官方音色或克隆音色"}</p>
            <div className={"form-group inline-fixed"}>
              <Label htmlFor={"inpCloneSpeed"}>{"播报语速 (0.5 ~ 2.0)"}</Label>
              <Input type={"number"} id={"inpCloneSpeed"} min={"0.5"} max={"2"} step={"0.1"} />
            </div>
            <div className={"btn-row"}>
              <Button className={"btn btn-outline"} id={"btnTryCloneSpeech"} data-voice-action={"try"} data-voice-kind={"preset"} type={"button"}>{"试听选中音色"}</Button>
              <Button className={"btn btn-primary"} id={"btnUseCloneVoice"} data-voice-action={"use"} data-voice-kind={"preset"} type={"button"}>{"设为直播播报音色"}</Button>
            </div>
          </div>
        </Card>
        <Card className={"card"} id={"cloneVoiceCard"}>
          <div className={"card-header"}><h2>{"上传文件克隆音色"}</h2></div>
          <p className={"hint-line"}>{"上传一段清晰的人声录音，填写名称，即可创建自己的专属音色。"}</p>
            <div className={"upload-zone"} id={"audioDropZone"}>
              <div className={"upload-zone-row"}>
                <Label className={"btn btn-ghost btn-sm upload-label"}>
                  <span>{"选择音频文件"}</span>
                  <Input type={"file"} id={"inpAudioFileUpload"} accept={".wav,.mp3,.m4a"} hidden={true} />
                </Label>
                <span className={"hint-inline"}>{"或将文件拖到这里"}</span>
                <Input type={"hidden"} id={"inpRefAudioPath"} />
              </div>
              <div className={"hint-line"} id={"sampleInfoText"}>{"支持 WAV / MP3 / M4A，≤10 MB；建议 10～20 秒，最长 60 秒，无背景音乐。"}</div>
            </div>

            <div className={"inline-action-bar"}>
              <div className={"form-group inline-grow"}>
                <Label htmlFor={"inpCloneName"}>{"新音色名称"}</Label>
                <Input type={"text"} id={"inpCloneName"} defaultValue={"我的直播音色"} maxLength={40} />
              </div>
              <Button className={"btn btn-primary"} id={"btnCreateClone"} type={"button"}>{"上传并创建音色"}</Button>
              <Button className={"btn btn-outline"} id={"btnSyncVoices"} type={"button"}>{"同步已有音色"}</Button>
            </div>
          <div className={"divider"}></div>
          <div className={"voice-section-block"}>
            <div className={"voice-section-head"}>
              <h3 className={"sub-heading"}>{"我的克隆音色"}</h3>
              <Badge className={"badge badge-neutral"} id={"cloneVoiceCountBadge"}>{"0 个"}</Badge>
            </div>
            <div className={"table-wrap"}>
              <Table className={"data-table"}>
                <TableHeader>
                  <TableRow>
                    <TableHead style={{"width": "54px"}}>{"选择"}</TableHead>
                    <TableHead>{"音色名称"}</TableHead>
                    <TableHead>{"审核状态"}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody id={"voiceProfilesBody"}>
                  <TableRow><TableCell colSpan={3} className={"empty-cell"}>{"暂无克隆音色，上传录音创建后会显示在这里。"}</TableCell></TableRow>
                </TableBody>
              </Table>
            </div>
          </div>

          <div className={"btn-row"}>
            <Button className={"btn btn-ghost btn-sm"} id={"btnRefreshClone"} type={"button"}>{"刷新克隆状态"}</Button>
            <Button className={"btn btn-outline"} id={"btnTryUploadedVoice"} data-voice-action={"try"} data-voice-kind={"clone"} type={"button"}>{"试听克隆音色"}</Button>
            <Button className={"btn btn-primary"} id={"btnUseUploadedVoice"} data-voice-action={"use"} data-voice-kind={"clone"} type={"button"}>{"使用克隆音色播报"}</Button>
          </div>
        </Card>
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
    </main>
  </div>

  <AdminPortal />
  <div className={"toast-stack"} id={"toastStack"} aria-live={"polite"}></div>

  

</>) }
