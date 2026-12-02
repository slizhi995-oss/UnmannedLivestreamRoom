import { EventEmitter } from 'node:events'

export class FakeRoom extends EventEmitter {
  constructor(comments = []) {
    super(); this.comments = comments
    this.account = { logged_in: true, nickname: '主播', user_id: 'test-self', platform_id: 'test-id', message: '已登录测试账号。' }
    this.info = { connected: true, status: 'ready', message: '已自动定位评论区。', chat_found: true, input_found: true, send_found: true, url: 'https://live.douyin.com/12345' }
  }
  state() { return { ...this.info, comments: this.comments, account: this.account } }
  async connect(url, signal) { signal?.throwIfAborted(); this.info.url = url; this.info.connected = true; this.emit('state', this.state()); return this.state() }
  async inspect(signal) { signal?.throwIfAborted(); this.emit('state', this.state()); return this.state() }
  async login(signal) { return this.inspect(signal) }
  async inspectAccount(signal) { return this.inspect(signal) }
  resetReading() {}
  async read() { return { ready: true, comments: this.comments, message: this.info.message } }
  async sendText() { return true }
  async close() { this.info.connected = false; this.emit('state', this.state()) }
}
