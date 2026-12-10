import { Play, Square, Upload } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Card } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"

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
  const dropZoneId = id("audioDropZone", "liveAudioDropZone")
  const fileUploadId = id("inpAudioFileUpload", "liveInpAudioFileUpload")
  const refAudioPathId = id("inpRefAudioPath", "liveInpRefAudioPath")
  const sampleInfoId = id("sampleInfoText", "liveSampleInfoText")
  const cloneNameId = id("inpCloneName", "liveInpCloneName")
  const createCloneId = id("btnCreateClone", "liveBtnCreateClone")
  const syncVoicesId = id("btnSyncVoices", "liveBtnSyncVoices")
  const cloneCountId = id("cloneVoiceCountBadge", "liveCloneVoiceCountBadge")
  const uploadPanelId = id("cloneVoiceUploadPanel", "liveCloneVoiceUploadPanel")
  const uploadToggleId = id("btnToggleCloneUpload", "liveBtnToggleCloneUpload")
  const refreshCloneId = id("btnRefreshClone", "liveBtnRefreshClone")

  return (
    <section
      className={isLive ? "workspace-voice-settings live-voice-panel" : "workspace-voice-settings"}
      id={isLive ? "liveVoicePanel" : "workspaceVoicePanel"}
      aria-label={isLive ? "直播间音色设置与克隆" : "音色克隆与语音设置"}
      hidden={isLive ? true : undefined}
    >
      {isLive && (
        <div className="status-banner live-voice-running-hint" id="liveVoiceRunningHint" hidden={true}>
          {"现在已经开播了，请先停止直播后再设置音色。"}
        </div>
      )}

      <Card className={"card"} id={isLive ? "liveOfficialVoiceCard" : "officialVoiceCard"}>
        <div className={"card-header"}>
          <Heading>{"语音与音色"}</Heading>
        </div>
        <div className="voice-choice-pair">
          <div className="form-group voice-choice">
            <div className="voice-choice-label"><Label htmlFor={selectId}>示例音色</Label></div>
            <div className="voice-select-player">
              <select id={selectId} aria-describedby={summaryId}><option value="">请选择示例音色</option></select>
              <Button className="btn btn-outline voice-play-icon btn-preset-sample" id={id("btnVoiceOriginal", "liveBtnVoiceOriginal")} type="button" aria-label="播放示例音色" title="播放示例音色" aria-pressed={false}>
                <Play className="voice-play-symbol" size={17} /><Square className="voice-stop-symbol" size={16} />
              </Button>
            </div>
          </div>
          <div className="form-group voice-choice">
            <div className="voice-choice-label">
              <div className="voice-choice-title">
                <Label htmlFor={id("selCloneVoice", "liveSelCloneVoice")}>克隆音色</Label>
                <Badge className="badge badge-neutral" id={cloneCountId}>0 个</Badge>
              </div>
              <Button className="btn btn-ghost btn-sm voice-upload-toggle" id={uploadToggleId} type="button" aria-expanded={false} aria-controls={uploadPanelId}>
                <Upload size={13} />上传克隆
              </Button>
            </div>
            <div className="voice-select-player">
              <select id={id("selCloneVoice", "liveSelCloneVoice")} aria-describedby={summaryId}><option value="">请选择克隆音色</option></select>
              <Button className="btn btn-outline voice-play-icon" id={id("btnCloneVoicePlay", "liveBtnCloneVoicePlay")} type="button" aria-label="播放克隆音色" title="播放克隆音色" aria-pressed={false}>
                <Play className="voice-play-symbol" size={17} /><Square className="voice-stop-symbol" size={16} />
              </Button>
            </div>
          </div>
        </div>
        <div className="voice-upload-panel" id={uploadPanelId} role="region" aria-labelledby={uploadToggleId} hidden={true}>
          <div className={"card-header"}>
            <SubHeading className="sub-heading">上传克隆音色</SubHeading>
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
          </div>
          <p className="hint-inline" id={id("cloneUploadStatus", "liveCloneUploadStatus")} role="status"></p>
          <p className="hint-inline">创建后的音色会显示在上方“克隆音色”下拉框中，就绪后即可选择试听和应用。</p>
          <div className={"btn-row"}>
            <Button className="btn btn-outline btn-sm" id={syncVoicesId} type="button">同步已有音色</Button>
            <Button className={"btn btn-ghost btn-sm"} id={refreshCloneId} type={"button"}>{"刷新克隆状态"}</Button>
          </div>
        </div>
        <div className="voice-apply-row">
          <div className="form-group voice-speed-setting">
            <Label htmlFor={speedId}>播放倍速（0.5～2 倍）</Label>
            <Input type="number" id={speedId} min="0.5" max="2" step="0.1" />
          </div>
          <Button className="btn btn-primary" id={id("btnUseCloneVoice", "liveBtnUseCloneVoice")} type="button">应用音色与倍速</Button>
        </div>
        <p className={"hint-inline"} id={summaryId} role={"status"}>
          {"请先选择一个示例音色或我的克隆音色"}
        </p>
      </Card>
    </section>
  )
}
