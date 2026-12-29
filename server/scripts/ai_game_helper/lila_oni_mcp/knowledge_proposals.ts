import { randomUUID } from 'node:crypto';
import type { Report } from './librarian.js';
import type { Scope } from './memory_store.js';

/** 玩家可从管理台或游戏聊天答复。只有宿主能消费编号，模型没有确认工具。 */
const REPLY = /^(确认理论入库|确认入库|修正|拒绝|取消入库)\s*([a-f0-9]{8})(?:[\s，,:：]+([\s\S]+?))?[。！!]?$/i;
const EXPIRES_MS = 30 * 60 * 1000;
const MAX_DRAFTS = 64;
// 只依据本轮玩家原话判断是否开放草稿工具。实际写入还须由本人另行确认。
const PROHIBIT = /(?:不(?:要|用|需|许|得|必|能|可|需要)|禁止|无需|(?<!区|识|特|分|级)别|暂缓|取消|避免|不打算|先不|暂不|不再|未经|不应).{0,14}(?:入库|记住|记下|记一下|记录|写入|收录|提交|保存|知识库|文档库|公共短文|送审|删除|忘记)|不(?:入库|送审|记录|保存|收录|记住|记一下)/;
const DISCUSSION = [
  /(?:是否|如何|怎样|为什么|怎么|有没有|已经|已被|能否查|查看).{0,12}(?:入库|记住|送审|知识库|文档库|公共短文)/,
  /(?:值得|适合|需要|应该|要不要|能否|该不该|可以|能不能).{0,8}(?:入库|送审|记住).{0,4}[吗么呢？?]/,
  /(?:入库|送审)(?:后|前|时|失败|成功|了[吗么没]|没有|过吗|过的|状态|流程|规则|标准|记录|情况|的(?:知识|内容|条目|条件|标准|规则|流程|方法|方式|原因))/,
  /(?:忘记|记住)(?:了|过|什么|吗|没|呢)|(?:知识库|文档库|条目|经验)里(?:有|是否)/,
];
const REQUESTS = [
  /(?:存入|存到|保存|记在|记录|写入|录入).{0,12}(?:偏好|个人风格|习惯|本档|存档知识|存档记忆)/,
  /记住|记下|记入|记到|记一下|入库|送审|(?:^|请|帮我|替我)忘记|删除记忆|修正记忆|更新记忆/,
  /(?:存|写|录|加|添加|保存|收录|收集|整理|放|记录|补充|合并|更新|提交)(?:入|到|进|至|为)?(?:基础|游戏|当前|共享|公共|本档|存档|当前存档)?(?:知识库|文档库|公共短文)/,
  /(?:更新|修改|修订|补充|保存|记录|提交|收录)(?:这条|该条|这个|为|到|进|为一条)?(?:知识|经验|记忆)/,
];

/** “只记在本档，不要写入公共知识库”只禁止公开。保留其他禁令和原话，公开授权仍按原文判断。 */
export function saveRequestText(prompt:string) {
  const local=prompt.replace(/(?:不要|禁止|别|不准|不得|不能|不)(?:提交|写入|保存到|存入|加入|放入|录入|发布到|进)(?:公共|通用|共享)(?:知识库|文档库|知识|文档|短文)/g,' ');
  return local!==prompt && /本档|存档|个人风格|我的偏好/.test(local) && requestsKnowledge(local) ? local : prompt;
}

/** 否定、临时讨论和草稿答复也不能触发本档自主记录。 */
export function blocksSaveNote(prompt:string) {
  return knowledgeReply(prompt) || PROHIBIT.test(prompt) ||
    /只(?:查|读|检索)(?:取)?(?:本档|存档|记忆|知识库)|(?:不要|禁止|不允许|别)(?:新增|写入|记下)/.test(prompt) ||
    /(?:不|禁止|别|无需|拒绝).{0,8}(?:存入|存到|入库|保存|写库|存库|记忆|留存|持久化)|只(?:在|限)本轮|仅(?:限|在)本轮|暂不落盘|不要落盘/.test(prompt);
}

/** 拒绝禁令、引用、查状态和讨论流程，避免这些消息触发资料检查。 */
export function requestsKnowledge(prompt: string) {
  const text = prompt.replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|\x60[^\x60]*\x60/g, ' ');
  return !knowledgeReply(prompt) && !/^\s*(?:确认(?:理论)?入库|取消入库)/.test(text) && !PROHIBIT.test(text) &&
    !DISCUSSION.some(rule => rule.test(text)) && REQUESTS.some(rule => rule.test(text));
}

/** 识别独立答复，普通文字或模型工具参数不能代替玩家确认。 */
export function knowledgeReply(prompt: string) {
  return REPLY.test(prompt.trim());
}

/** 草稿只在当前服务进程和原读档会话有效，确认不继承原任务操作权限。 */
interface Draft {
  /** 草稿签发时的存档边界。 */
  saveId: string;
  session: string;
  /** 原稿和证据的独立副本。 */
  report: Report;
  /** 到期后要求重新整理。 */
  expires: number;
}

/** 未确认的内容不进入数据库、检索索引或后台审核队列。 */
export class KnowledgeProposals {
  private readonly drafts = new Map<string, Draft>();

  /** 由宿主展示将要处理的确切文本，模型不能代为签发确认编号。 */
  present({saveId, session}: Scope, report: Report) {
    for (const [key, item] of this.drafts) if (item.expires <= Date.now()) this.drafts.delete(key);
    if (this.drafts.size >= MAX_DRAFTS) this.drafts.delete(this.drafts.keys().next().value!);
    let code: string;
    do { code = randomUUID().slice(0, 8); } while (this.drafts.has(code));
    this.drafts.set(code, {saveId, session, report: structuredClone(report), expires: Date.now() + EXPIRES_MS});
    const command = report.theory ? '确认理论入库' : '确认入库';
    return [
      report.theory ? '【玩家传授 · 确认后原文发布为公共短文档】' : '【入库草稿 · 确认后交图书馆管理员审核】',
      report.title, report.summary, report.tags && '关键词 · ' + report.tags.join('、'),
      report.engineering && JSON.stringify(report.engineering), report.script && JSON.stringify(report.script),
      report.supplement && '补证 · ' + (report.supplement.answer ?? report.supplement.unavailable),
      '请在本会话 30 分钟内回复「' + command + ' ' + code + '」。需改稿请回复「修正 ' + code + ' 具体意见」，或回复「取消入库 ' + code + '」。',
    ].filter(Boolean).join('\n');
  }

  /** 仅玩家在原会话内的独立答复有效。修正与确认都使旧编号立即失效。 */
  take(scope: Scope, prompt: string): {text: string} | {report: Report; correction?: string} {
    const match = REPLY.exec(prompt.trim());
    const code = match?.[2].toLowerCase();
    const draft = code && this.drafts.get(code);
    if (!match || !code || !draft || draft.expires <= Date.now() ||
        draft.session !== scope.session || draft.saveId !== scope.saveId)
      return {text: '此草稿已失效或不属于当前会话，没有入库。'};
    const [, action, , advice] = match;
    if (action === '确认入库' || action === '确认理论入库') {
      if (advice || !!draft.report.theory !== (action === '确认理论入库'))
        return {text: '请核对草稿类型并单独发送确认口令。有修改意见请使用「修正 ' + code + ' 具体意见」。'};
    } else if (action === '修正' && !advice?.trim()) return {text: '请在编号后写上具体的修正意见。'};
    this.drafts.delete(code);
    if (action === '取消入库' || (action === '拒绝' && !advice)) return {text: '已撤销该草稿，没有入库。'};
    return {report: draft.report, correction: advice?.trim()};
  }
}
