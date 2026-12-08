import { HOST_PERSONAS, PERSONA_PROMPT_LIMIT } from '../../../shared/host-personas.mjs'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'

export function PersonaSettingsPanel() {
  return <Card className="card" id="personaSettingsCard">
    <div className="card-header"><h2>主播人设</h2></div>
    <div className="form-group">
      <Label htmlFor="selHostPersona">角色定位</Label>
      <select id="selHostPersona" defaultValue="general" aria-describedby="hostPersonaDescription">
        {HOST_PERSONAS.map(persona => <option key={persona.id} value={persona.id}>{persona.name}</option>)}
        <option value="custom">自定义人设</option>
      </select>
      <p className="hint-line" id="hostPersonaDescription">{HOST_PERSONAS[0].description}</p>
    </div>
    <div className="form-group" id="customPersonaFields" hidden>
      <Label htmlFor="inpHostPersonaPrompt">人设提示词</Label>
      <Textarea id="inpHostPersonaPrompt" rows={6} maxLength={PERSONA_PROMPT_LIMIT} placeholder="例如：你是一位耐心的钢笔选购顾问，面向刚开始练字的成年人，用轻松、清晰的短句介绍商品，重点关注握持和日常练字场景。" />
      <p className="hint-line">设定角色身份、说话风格、目标观众和讲解重点，最多 {PERSONA_PROMPT_LIMIT} 字。商品信息以当前资料为准。</p>
    </div>
    <div className="btn-row"><Button className="btn btn-primary-soft" id="btnSavePersona" type="button">保存人设</Button></div>
    <p className="hint-line" id="hostPersonaStatus" role="status">用于 AI 生成话术和评论回复；已有播报稿需重新生成并应用。运行中请先停止再修改。</p>
  </Card>
}
