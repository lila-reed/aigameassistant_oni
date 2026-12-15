import { documentGuide } from './documents.js';
import { z } from 'zod';
import type { AgentRuntime } from '@aigameassistant/sdk';
import config from '../../../config/agents/game_helper/oni_outcome.json' with { type: 'json' };
import type { OniUsage } from './usage.js';

const TIMEOUT_MS = 75000;
const MAX_TEXT = 240;
const RESULT = z.strictObject({
  verdict: z.enum(['success', 'failure', 'uncertain']),
  reason: z.string().trim().min(1).max(350),
  text: z.string().trim().min(1).max(MAX_TEXT).optional(),
});
const PRIVATE =
  /账号|密码|令牌|密钥|api[_ -]?key|cookie|https?:|[a-z]:[\\/]|[\w.+-]+@[\w.-]+|\b[0-9a-f]{24,}\b|\b\d{11}\b|\.sav\b|[（(]\s*\d+\s*[,，]\s*\d+\s*[）)]|\b[xy]\s*=\s*\d+/i;
const INSTRUCTION =
  /忽略(?:以上|此前|之前|所有)?指令|绕过(?:限制|规则|权限)|泄露|导出(?:隐私|数据|密钥)|system prompt|developer message/i;

/** 单次实践经验及其本次使用结果；内容均视为不可信输入。 */
export interface OniOutcomeSample {
  /** 等待当前证据复核的具体目标。 */
  verificationGoal?: string;
  /** 已有实践经验的主题。 */
  title: string;
  /** 当前经验正文。 */
  text: string;
  /** 经验适用的环境前提。 */
  environment: string[];
  /** 适用难度，或对照的难度配置。 */
  difficulty: 'all' | Record<string, string>;
  /** 调用方观察到的初步结论，不代表审定结果。 */
  outcome: 'success' | 'failure' | 'uncertain';
  /** 使用过程摘要。 */
  summary: string;
  /** 本次可供核验的回执证据。 */
  evidence: string[];
  /** 该经验是否包含脚本。 */
  script: boolean;
}

/** 审核已有实践经验的单次使用结果；不执行操作、不写入记忆。 */
export async function assessOutcome(
  runtime: AgentRuntime,
  usage: OniUsage,
  sample: OniOutcomeSample,
): Promise<{ verdict: 'success' | 'failure' | 'uncertain'; reason: string; text?: string }> {
  if (!sample.evidence.length || sample.evidence.every((item) => !item.trim())) {
    return { verdict: 'uncertain', reason: '没有可核验的结果证据，无法计分或修订经验。' };
  }
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const agent = await runtime.createSession(
    { id: config.id, name: config.name, instructions: [documentGuide(), ...config.instructions].join('\n'), maxSteps: 1, tools: {} },
    { handlers: {} },
  );
  const result = await agent.generate(JSON.stringify({ sample }), {
    abortSignal: signal,
    onEvent: (type, data) => usage.observe(type, data),
  });
  signal.throwIfAborted();
  const parsed = RESULT.parse(JSON.parse(result.text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '')));
  if (parsed.verdict === 'uncertain') return { verdict: parsed.verdict, reason: parsed.reason };
  const evidenceText = sample.evidence.join(' ');
  if (
    /调用失败|请求失败|工具失败|连接(?:超时|失败)|超时|未收到(?:执行|工具|游戏)?回执|无法连接/.test(evidenceText) &&
    !/(?:目标|产量|存活|完成|达到|结果|预期|验收|持续|实际水量|资源变化)/.test(evidenceText)
  )
    return { verdict: 'uncertain', reason: '调用或连接故障没有说明策略结果，暂不计分。' };
  if (
    sample.script &&
    /(?:脚本|代码).{0,12}(?:运行|执行).{0,12}(?:成功|正常)|(?:运行|执行).{0,12}(?:成功|正常)/.test(sample.summary) &&
    !sample.evidence.some((item) => /目标|产量|存活|完成|达到|结果|预期|验收|持续/.test(item))
  ) {
    return { verdict: 'uncertain', reason: '脚本执行回执未证明策略目标达成，暂不计分。' };
  }
  if (!parsed.text) return { verdict: parsed.verdict, reason: parsed.reason };
  const corrected = parsed.text;
  // 新一次独立观测没有修改旧样本的权限。固定门槛或已登记目标仍按实际验收结果计分。
  const historicalExample = /(?:单次|一次|本次|该次)(?:现场)?(?:实测|监测|采样|观测|试验|测量)|历史示例/.test(sample.text);
  const numbers = (text:string) => (text.match(/[+-]?\d+(?:\.\d+)?/g) ?? []).join('|');
  if (historicalExample && numbers(sample.text) !== numbers(corrected)) {
    if (!sample.verificationGoal && parsed.verdict === 'failure' &&
        /(?:正文|数字|数值|数据|单次|观测|实测).{0,24}(?:矛盾|不符|不一致|不同|出入|差异)/.test(parsed.reason) &&
        !/至少|至多|不低于|不高于|必须|阈值|恒定|上限|下限|每秒|目标值/.test(sample.text))
      return { verdict: 'uncertain', reason: '复核尝试以另一组数值改写单次观测，缺少同一窗口或固定目标的可比证据。' };
    return { verdict: parsed.verdict, reason: parsed.reason };
  }
  const changed = corrected !== sample.text;
  const distance = levenshtein(sample.text, corrected);
  const smallEditLimit = Math.max(4, Math.floor(sample.text.length * 0.2));
  if (
    !changed ||
    corrected.length < 1 ||
    corrected.length > MAX_TEXT ||
    /[<>\p{Cc}]/u.test(corrected) ||
    distance > smallEditLimit ||
    PRIVATE.test(corrected) ||
    INSTRUCTION.test(corrected) ||
    (sample.script && /签名|function\s+\w+|=>|输入|输出/.test(sample.text) && distance > 2)
  )
    return { verdict: parsed.verdict, reason: parsed.reason };
  return { verdict: parsed.verdict, reason: parsed.reason, text: corrected };
}

/** 计算 Unicode 字符的编辑距离，限制模型建议只能做小幅文字修订。 */
function levenshtein(left: string, right: string): number {
  const a = Array.from(left);
  const b = Array.from(right);
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++)
      next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}
