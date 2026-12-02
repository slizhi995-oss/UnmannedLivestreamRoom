import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Card } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Table, TableHeader, TableBody, TableRow, TableCell, TableHead } from "@/components/ui/table"

type VoiceSettingsPanelProps = {
  scope: "product" | "live"
}

export function VoiceSettingsPanel({ scope }: VoiceSettingsPanelProps) {
  const isLive = scope === "live"
  const id = (productId: string, liveId: string) => (isLive ? liveId : productId)
  const Heading = isLive ? "h3" : "h2"
  const SubHeading = isLive ? "h4" : "h3"

  const selectId = id("selWorkspaceVoice", "liveSelWorkspaceVoice")
  const speedId = id("inpCloneSpeed", "liveInpCloneSpeed")
  const summaryId = id("selectedVoiceSummary", "liveSelectedVoiceSummary")
  const libraryId = id("workspaceVoiceLibrary", "liveWorkspaceVoiceLibrary")
  const presetCountId = id("presetVoiceCountBadge", "livePresetVoiceCountBadge")
  const pillsId = id("presetVoiceCategoryPills", "livePresetVoiceCategoryPills")
  const searchId = id("inpPresetVoiceSearch", "liveInpPresetVoiceSearch")
  const presetBodyId = id("presetVoicesBody", "livePresetVoicesBody")
  const dropZoneId = id("audioDropZone", "liveAudioDropZone")
  const fileUploadId = id("inpAudioFileUpload", "liveInpAudioFileUpload")
  const refAudioPathId = id("inpRefAudioPath", "liveInpRefAudioPath")
  const sampleInfoId = id("sampleInfoText", "liveSampleInfoText")
  const cloneNameId = id("inpCloneName", "liveInpCloneName")
  const createCloneId = id("btnCreateClone", "liveBtnCreateClone")
  const syncVoicesId = id("btnSyncVoices", "liveBtnSyncVoices")
  const cloneCountId = id("cloneVoiceCountBadge", "liveCloneVoiceCountBadge")
  const profilesBodyId = id("voiceProfilesBody", "liveVoiceProfilesBody")
  const refreshCloneId = id("btnRefreshClone", "liveBtnRefreshClone")
  const trySelectedId = id("btnTryCloneSpeech", "liveBtnTryCloneSpeech")
  const useSelectedId = id("btnUseCloneVoice", "liveBtnUseCloneVoice")
  const tryUploadedId = id("btnTryUploadedVoice", "liveBtnTryUploadedVoice")
  const useUploadedId = id("btnUseUploadedVoice", "liveBtnUseUploadedVoice")

  return (
    <section
      className={isLive ? "workspace-voice-settings live-voice-panel" : "workspace-voice-settings"}
      id={isLive ? "liveVoicePanel" : "workspaceVoicePanel"}
      aria-label={isLive ? "直播间音色设置与克隆" : "音色克隆与语音设置"}
      hidden={isLive ? true : undefined}
    >
      {isLive && (
        <div className="status-banner live-voice-running-hint" id="liveVoiceRunningHint" hidden={true}>
          {"当前正在直播运行中：可浏览音色库并试听「原声示例」；如需切换、试听合成或克隆音色，请先点击右上角「停止」。"}
        </div>
      )}

      <Card className={"card"} id={isLive ? "liveOfficialVoiceCard" : "officialVoiceCard"}>
        <div className={"card-header"}>
          <Heading>{"语音与音色"}</Heading>
        </div>
        <div className={"voice-footer-bar"}>
          <div className={"form-group inline-grow"}>
            <Label htmlFor={selectId}>{"直播音色"}</Label>
            <select id={selectId} aria-describedby={summaryId}>
              <option value={""}>{"请选择音色"}</option>
            </select>
          </div>
          <div className={"form-group inline-fixed"}>
            <Label htmlFor={speedId}>{"播放倍速（0.5～2 倍）"}</Label>
            <Input type={"number"} id={speedId} min={"0.5"} max={"2"} step={"0.1"} />
          </div>
          <div className={"btn-row"}>
            <Button className={"btn btn-outline"} id={trySelectedId} data-voice-action={"try"} data-voice-kind={"selected"} type={"button"}>
              {"试听选中音色"}
            </Button>
            <Button className={"btn btn-primary"} id={useSelectedId} data-voice-action={"use"} data-voice-kind={"selected"} type={"button"}>
              {"应用音色与倍速"}
            </Button>
          </div>
        </div>
        <p className={"hint-inline"} id={summaryId} role={"status"}>
          {"请先选择一个官方音色或克隆音色"}
        </p>
        <details className={"workspace-voice-details"} id={libraryId}>
          <summary>{"浏览官方音色库与原声示例"}</summary>
          <div className={"voice-section-block"} id={isLive ? "livePresetVoicesSection" : "presetVoicesSection"}>
            <div className={"voice-section-head"}>
              <Badge className={"badge badge-info"} id={presetCountId}>{"0 个"}</Badge>
            </div>
            <div className={"preset-toolbar"}>
              <div className={"filter-pills"} id={pillsId}></div>
              <Input type={"text"} id={searchId} className={"preset-search"} placeholder={"搜索音色名称、风格或语言…"} />
            </div>
            <div className={"table-wrap preset-table-wrap"}>
              <Table className={"data-table"}>
                <TableHeader>
                  <TableRow>
                    <TableHead style={{ width: "54px" }}>{"选择"}</TableHead>
                    <TableHead>{"音色名称与特质"}</TableHead>
                    <TableHead>{"适用场景"}</TableHead>
                    <TableHead>{"支持语言"}</TableHead>
                    <TableHead style={{ width: "104px" }}>{"官方示例"}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody id={presetBodyId}>
                  <TableRow>
                    <TableCell colSpan={5} className={"empty-cell"}>{"正在加载 CosyVoice 官方预置音色…"}</TableCell>
                  </TableRow>
                </TableBody>
              </Table>
            </div>
          </div>
        </details>
      </Card>

      <Card className={"card"} id={isLive ? "liveCloneVoiceCard" : "cloneVoiceCard"}>
        <div className={"card-header"}>
          <Heading>{"上传文件克隆音色"}</Heading>
        </div>
        <div className={"upload-zone"} id={dropZoneId}>
          <div className={"upload-zone-row"}>
            <Label className={"btn btn-ghost btn-sm upload-label"}>
              <span>{"选择音频文件"}</span>
              <Input type={"file"} id={fileUploadId} accept={".wav,.mp3,.m4a"} hidden={true} />
            </Label>
            <span className={"hint-inline"}>{"或将文件拖到这里"}</span>
            <Input type={"hidden"} id={refAudioPathId} />
          </div>
          <div className={"hint-line"} id={sampleInfoId}>
            {"支持 WAV / MP3 / M4A，≤10 MB；建议 10～20 秒，最长 60 秒，无背景音乐。"}
          </div>
        </div>

        <div className={"inline-action-bar"}>
          <div className={"form-group inline-grow"}>
            <Label htmlFor={cloneNameId}>{"新音色名称"}</Label>
            <Input type={"text"} id={cloneNameId} defaultValue={"我的直播音色"} maxLength={40} />
          </div>
          <Button className={"btn btn-primary"} id={createCloneId} type={"button"}>{"上传并创建音色"}</Button>
          <Button className={"btn btn-outline"} id={syncVoicesId} type={"button"}>{"同步已有音色"}</Button>
        </div>
        <div className={"divider"}></div>
        <div className={"voice-section-block"}>
          <div className={"voice-section-head"}>
            <SubHeading className={"sub-heading"}>{"我的克隆音色"}</SubHeading>
            <Badge className={"badge badge-neutral"} id={cloneCountId}>{"0 个"}</Badge>
          </div>
          <div className={"table-wrap"}>
            <Table className={"data-table"}>
              <TableHeader>
                <TableRow>
                  <TableHead style={{ width: "54px" }}>{"选择"}</TableHead>
                  <TableHead>{"音色名称"}</TableHead>
                  <TableHead>{"审核状态"}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody id={profilesBodyId}>
                <TableRow>
                  <TableCell colSpan={3} className={"empty-cell"}>{"暂无克隆音色，上传录音创建后会显示在这里。"}</TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </div>
        </div>

        <div className={"btn-row"}>
          <Button className={"btn btn-ghost btn-sm"} id={refreshCloneId} type={"button"}>{"刷新克隆状态"}</Button>
          <Button className={"btn btn-outline"} id={tryUploadedId} data-voice-action={"try"} data-voice-kind={"clone"} type={"button"}>
            {"试听克隆音色"}
          </Button>
          <Button className={"btn btn-primary"} id={useUploadedId} data-voice-action={"use"} data-voice-kind={"clone"} type={"button"}>
            {"使用克隆音色播报"}
          </Button>
        </div>
      </Card>
    </section>
  )
}
