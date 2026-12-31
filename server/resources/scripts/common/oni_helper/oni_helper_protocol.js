/** 缺氧辅助页面与服务器共用的路由及任务上限。 */
export const ONI_API = Object.freeze({
  root: '/api/oni-helper',
  models: '/models',
  context: '/context',
  library: '/library',
  documents: '/documents',
  tools: '/tools',
  team: '/team',
  speech: '/speech',
  audio: '/audio',
  state: '/state',
  dashboard: '/dashboard',
  stockMonitor: '/dashboard/monitor',
  journal: '/journal',
  messages: '/messages',
  platform: '/platform',
  setup: '/setup',
  assessment: '/assessment',
  draftUsage: '/draft-usage',
  attachment: '/attachment',
  training: '/training',
  duty: '/duty',
  maxMessage: 1000,
  run: '/run',
  cancel: '/cancel',
  maxPrompt: 2000,
  maxHistory: 12,
});

/** 任务状态及其显示名称。 */
export const ONI_PHASE = Object.freeze({
  running: '执行中',
  done: '已完成',
  blocked: '已中止',
  failed: '执行失败',
  cancelled: '已停止',
});
