import { CompanyBrand } from "@/components/company-brand"
import { ArrowLeft, CheckCircle2, KeyRound, Lock, LogOut, ShieldCheck, Sparkles } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

export function AdminPortal() {
  return (
    <div className="admin-page" id="adminPage" hidden>
      {/* Admin Login View */}
      <div className="admin-login-shell" id="adminLoginView">
        <Card className="admin-login-card">
          <div className="admin-login-head">
            <div className="admin-login-icon" aria-hidden="true">
              <ShieldCheck size={26} />
            </div>
            <div>
              <h1>Admin 管理后台登录</h1>
              <p>登录后可配置千问、DeepSeek、Kimi 等 AI 模型接口与密钥，配置完成后直播工作台将自动连接。</p>
            </div>
          </div>

          <form id="adminLoginForm" className="admin-login-form">
            <div className="form-group">
              <Label htmlFor="inpAdminUsername">管理员账号</Label>
              <Input
                type="text"
                id="inpAdminUsername"
                defaultValue="admin"
                placeholder="请输入管理员账号"
                autoComplete="username"
              />
            </div>
            <div className="form-group">
              <Label htmlFor="inpAdminPassword">管理员密码</Label>
              <Input
                type="password"
                id="inpAdminPassword"
                placeholder="请输入管理员密码"
                autoComplete="current-password"
              />
              <span className="field-help">默认账号：admin，初始密码：admin123（可在登录后修改）</span>
            </div>

            <div className="admin-login-error" id="adminLoginError" role="alert" hidden />

            <div className="admin-login-actions">
              <Button className="btn btn-primary" id="btnAdminLogin" type="submit">
                <Lock size={15} aria-hidden="true" />
                <span>登录 Admin 后台</span>
              </Button>
              <Button className="btn btn-outline" id="btnAdminLoginBack" type="button">
                <ArrowLeft size={15} aria-hidden="true" />
                <span>返回直播工作台</span>
              </Button>
            </div>
          </form>
        </Card>
      </div>

      {/* Admin Console View */}
      <div className="admin-console-shell" id="adminConsoleView" hidden>
        <header className="admin-topbar">
          <div className="admin-topbar-left">
            <div className="admin-company-brand"><CompanyBrand variant="compact" /></div>
            <div>
              <div className="admin-topbar-title">
                <span>Admin 模型与系统管理后台</span>
                <Badge className="badge badge-info" id="adminUserBadge">管理员：admin</Badge>
              </div>
              <div className="admin-topbar-sub" id="adminActiveModelSummary">
                当前工作台连接状态：未配置外部模型（仅使用本地商品资料）
              </div>
            </div>
          </div>

          <div className="admin-topbar-actions">
            <div className="admin-conn-pill" id="adminConnPill">
              <CheckCircle2 size={14} aria-hidden="true" />
              <span id="adminConnPillText">未连接模型</span>
            </div>
            <Button className="btn btn-primary-soft" id="btnAdminBackToWorkspace" type="button">
              <ArrowLeft size={15} aria-hidden="true" />
              <span>返回直播工作台</span>
            </Button>
            <Button className="btn btn-outline" id="btnAdminLogout" type="button">
              <LogOut size={15} aria-hidden="true" />
              <span>退出登录</span>
            </Button>
          </div>
        </header>

        <main className="admin-main">
          <Card className="card">
            <div className="card-header">
              <div>
                <h2>1. 选择 AI 模型服务商</h2>
                <p className="hint-line">支持阿里云通义千问、DeepSeek、月之暗面 Kimi 以及本机或自定义 OpenAI 兼容接口；各服务商独立保留密钥与模型设置。</p>
              </div>
              <Badge className="badge badge-neutral" id="adminProviderCountBadge">4 种接入方式</Badge>
            </div>
            <div className="admin-provider-grid" id="adminProviderGrid" />
          </Card>

          <Card className="card" id="adminCommentAnalysisConfig">
            <div className="card-header"><div><h2>评论分析专用模型 · DeepSeek</h2><p className="hint-line">每 20 分钟汇总一次观众购买意向，独立于直播问答和话术模型。仅将评论正文和内部编号发送至 DeepSeek 分析。</p></div><Badge className="badge badge-neutral" id="adminAnalysisKeyBadge">未设置密钥</Badge></div>
            <div className="form-grid-2">
              <div className="form-group"><Label htmlFor="adminAnalysisBase">API 基础地址</Label><Input id="adminAnalysisBase" value="https://api.deepseek.com" readOnly /></div>
              <div className="form-group">
                <Label htmlFor="adminAnalysisModel">分析模型名称</Label>
                <Input id="adminAnalysisModel" defaultValue="deepseek-flash" maxLength={128} placeholder="填写 DeepSeek 模型 ID" />
                <div className="preset-row admin-model-chips" id="adminAnalysisModelChips" />
              </div>
            </div>
            <div className="form-group">
              <Label htmlFor="adminAnalysisKey">DeepSeek API Key（在服务端本机加密保存）</Label>
              <div className="input-with-action">
                <Input type="password" id="adminAnalysisKey" autoComplete="off" placeholder="输入评论分析专用 API Key；留空保留已保存密钥" />
                <Button type="button" className="btn btn-primary-soft btn-sm" id="adminAnalysisReuseKey" hidden>复用 DeepSeek 已存密钥</Button>
                <Button type="button" className="btn btn-ghost btn-sm" id="adminAnalysisClearKey">清除密钥</Button>
              </div>
            </div>
            <div className="status-banner" id="adminAnalysisStatus" role="status">首次保存密钥后自动开启汇总，可在开播工作台的“观众评论 → 评论分析”中暂停。</div>
            <div className="btn-row"><Button type="button" className="btn btn-primary" id="adminAnalysisSave">保存评论分析配置</Button><Button type="button" className="btn btn-primary-soft" id="adminAnalysisTest">测试评论分析连接</Button></div>
          </Card>

          <div className="grid-12">
            <Card className="card col-6">
              <div className="card-header">
                <h2 id="adminConfigTitle">2. 模型接口配置</h2>
                <Badge className="badge badge-neutral" id="adminKeyStatusBadge">未设置密钥</Badge>
              </div>

              <div className="form-group">
                <Label htmlFor="adminInpBaseUrl">API 基础地址</Label>
                <Input
                  type="text"
                  id="adminInpBaseUrl"
                  placeholder="例如：https://dashscope.aliyuncs.com/compatible-mode/v1"
                />
                <span className="field-help">远程地址须使用 HTTPS，本机模型允许 HTTP；系统自动补全 /chat/completions。</span>
              </div>

              <div className="form-group">
                <Label htmlFor="adminInpModelName">模型名称</Label>
                <Input
                  type="text"
                  id="adminInpModelName"
                  placeholder="选择下方推荐模型或手动输入模型 ID"
                />
                <div className="preset-row admin-model-chips" id="adminModelChips" />
              </div>

              <div className="form-group">
                <Label htmlFor="adminInpApiKey">API Key（在服务端本机加密保存）</Label>
                <div className="input-with-action">
                  <Input
                    type="password"
                    id="adminInpApiKey"
                    placeholder="输入对应模型的 API Key（留空则保持当前已保存密钥）"
                    autoComplete="off"
                  />
                  <Button className="btn btn-ghost btn-sm" id="adminBtnClearKey" type="button">清除密钥</Button>
                </div>
              </div>

              <div className="status-banner" id="adminModelStatusText">
                请选择模型服务商，填写 API Key 后点击“保存并连接到当前页面”。
              </div>

              <div className="btn-row">
                <Button className="btn btn-primary" id="adminBtnSaveModel" type="button">
                  <Sparkles size={15} aria-hidden="true" />
                  <span>保存并连接到当前页面</span>
                </Button>
                <Button className="btn btn-primary-soft" id="adminBtnTryModel" type="button">测试模型连接</Button>
                <Button className="btn btn-ghost" id="adminBtnDisableModel" type="button">停用外部模型</Button>
              </div>
            </Card>

            <Card className="card col-6">
              <div className="card-header">
                <h2>3. 模型试运行与问答实验室</h2>
                <Badge className="badge badge-neutral" id="adminLabModelBadge">按当前配置测试</Badge>
              </div>
              <p className="hint-line">使用当前商品档案与上方所选模型进行离线问答测试，不向直播间发送消息。</p>
              <div className="preset-row">
                <span className="hint-inline">常见提问示例：</span>
                <Button className="chip-btn admin-sample-q" data-q="这款纸多少钱一包？" type="button">多少钱</Button>
                <Button className="chip-btn admin-sample-q" data-q="一包多少抽几层？" type="button">规格抽数</Button>
                <Button className="chip-btn admin-sample-q" data-q="支持七天无理由退货吗？" type="button">售后退货</Button>
                <Button className="chip-btn admin-sample-q" data-q="发什么快递包邮吗？" type="button">物流运费</Button>
                <Button className="chip-btn admin-sample-q" data-q="你是真人还是AI？" type="button">身份提问</Button>
              </div>
              <div className="form-group">
                <Label htmlFor="adminInpLabQuestion">输入测试评论</Label>
                <div className="input-with-action">
                  <Input
                    type="text"
                    id="adminInpLabQuestion"
                    defaultValue="这款纸多少钱一包？"
                    placeholder="输入观众评论内容…"
                  />
                  <Button className="btn btn-primary" id="adminBtnPreviewQuestion" type="button">生成回复预览</Button>
                </div>
              </div>
              <div className="lab-result-card" id="adminLabResultCard">
                <div className="lab-result-head">
                  <span>回复预览结果</span>
                  <Badge className="badge badge-neutral" id="adminLabSourceBadge">等待测试</Badge>
                </div>
                <div className="lab-result-body" id="adminLabAnswerText">
                  输入问题并点击“生成回复预览”，可验证本地商品资料与所配置的千问 / DeepSeek / Kimi 模型是否正常回答。
                </div>
              </div>
            </Card>
          </div>

          <Card className="card">
            <div className="card-header">
              <div>
                <h2>4. 千问 CosyVoice 语音克隆服务配置</h2>
                <p className="hint-line">配置阿里云百炼 CosyVoice 服务地址、语音模型和 API Key；保存后工作台“语音与音色”可直接创建、同步并播报克隆音色。</p>
              </div>
              <Badge className="badge badge-neutral" id="adminVoiceKeyStatusBadge">未设置密钥</Badge>
            </div>
            <div className="form-grid-2">
              <div className="form-group">
                <Label htmlFor="adminInpVoiceApiBase">语音服务基础地址</Label>
                <Input
                  type="text"
                  id="adminInpVoiceApiBase"
                  placeholder="https://dashscope.aliyuncs.com/api/v1"
                />
                <span className="field-help">须使用以 /api/v1 结尾的百炼官方 HTTPS 地址。</span>
              </div>
              <div className="form-group">
                <Label htmlFor="adminSelVoiceModel">CosyVoice 语音模型</Label>
                <select id="adminSelVoiceModel" />
              </div>
            </div>
            <div className="form-group">
              <Label htmlFor="adminInpVoiceApiKey">百炼语音 API Key（在服务端本机加密保存）</Label>
              <div className="input-with-action">
                <Input
                  type="password"
                  id="adminInpVoiceApiKey"
                  placeholder="输入百炼 DashScope API Key（留空则保持当前已保存密钥）"
                  autoComplete="off"
                />
                <Button className="btn btn-primary-soft btn-sm" id="adminBtnReuseQwenKey" type="button" hidden>复用千问已存密钥</Button>
                <Button className="btn btn-ghost btn-sm" id="adminBtnClearVoiceKey" type="button">清除密钥</Button>
              </div>
            </div>
            <div className="status-banner" id="adminVoiceStatusText">
              未配置百炼语音密钥；可在上方配置千问密钥后直接复用，或单独填写百炼 API Key。
            </div>
            <div className="btn-row">
              <Button className="btn btn-primary" id="adminBtnSaveVoice" type="button">保存 CosyVoice 服务配置</Button>
            </div>
          </Card>

          <div className="grid-12">
            <Card className="card col-6">
              <div className="card-header">
                <h2>5. 全局回复与频率策略</h2>
              </div>
              <div className="form-grid-2">
                <div className="form-group">
                  <Label htmlFor="adminInpPollSec">识别间隔 (2~60 秒)</Label>
                  <Input type="number" id="adminInpPollSec" min="2" max="60" />
                </div>
                <div className="form-group">
                  <Label htmlFor="adminInpReplySec">最短回复间隔 (5~600 秒)</Label>
                  <Input type="number" id="adminInpReplySec" min="5" max="600" />
                </div>
                <div className="form-group">
                  <Label htmlFor="adminInpSpeechSec">整轮播完后间隔 (0~3600 秒)</Label>
                  <Input type="number" id="adminInpSpeechSec" min="0" max="3600" />
                </div>
                <div className="form-group">
                  <Label htmlFor="adminInpMaxReply">回复最大字数 (20~200 字)</Label>
                  <Input type="number" id="adminInpMaxReply" min="20" max="200" />
                </div>
              </div>
              <div className="btn-row">
                <Button className="btn btn-outline" id="adminBtnSavePolicy" type="button">保存策略参数</Button>
              </div>
            </Card>

            <Card className="card col-6">
              <div className="card-header">
                <h2>6. 管理员安全设置</h2>
                <KeyRound size={18} className="hint-inline" aria-hidden="true" />
              </div>
              <div className="form-group">
                <Label htmlFor="adminInpOldPass">当前密码</Label>
                <Input type="password" id="adminInpOldPass" placeholder="输入当前管理员密码" autoComplete="current-password" />
              </div>
              <div className="form-grid-2">
                <div className="form-group">
                  <Label htmlFor="adminInpNewPass">新密码（至少 6 位）</Label>
                  <Input type="password" id="adminInpNewPass" placeholder="输入新密码" autoComplete="new-password" />
                </div>
                <div className="form-group">
                  <Label htmlFor="adminInpConfirmPass">确认新密码</Label>
                  <Input type="password" id="adminInpConfirmPass" placeholder="再次输入新密码" autoComplete="new-password" />
                </div>
              </div>
              <div className="btn-row">
                <Button className="btn btn-outline" id="adminBtnChangePassword" type="button">更新管理员密码</Button>
              </div>
            </Card>
          </div>
        </main>
      </div>
    </div>
  )
}
