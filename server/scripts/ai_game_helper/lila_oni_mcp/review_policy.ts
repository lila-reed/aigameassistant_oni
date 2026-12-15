import { engineeringTerms } from './engineering.js';
import type { Card, Scope } from './memory_store.js';
import { terms } from './knowledge_terms.js';

/** 核对卡片指标中有证据支持的取值；历史迁移补值不视为实测。 */
type EvidenceMetric = { values?: string[]; evidenceCount?: number; provenance?: string };
/** 根据明确冲突和经验使用频次给出轻量复核结论，不会停用知识。 */
export function reviewStatus(
  card: Card,
  scope: Scope,
  hits = 0,
): { state: 'current' | 'review' | 'disputed' | 'unverified'; priority: number; reasons: string[] } {
  const metrics = card.metrics;
  const stats = card.stats;
  const acceptance = card.acceptance;
  const observedFailures = (stats?.failure ?? 0) + (acceptance?.failure ?? 0);
  const successes = (stats?.success ?? 0) + (acceptance?.success ?? 0);
  const reasons: string[] = [];

  if (observedFailures > 0 && successes > 0) reasons.push('已有成功与反例，结论存在分歧');
  else if (observedFailures) reasons.push('存在尚未解决的反例');

  const observed = (metric?: EvidenceMetric) => metric?.provenance === 'observed' && (metric.evidenceCount ?? 0) > 0;
  if (
    scope.build &&
    (metrics?.lastVersion?.build
      ? metrics.lastVersion.build !== scope.build
      : observed(metrics?.builds) && metrics?.builds.values.length && !metrics.builds.values.includes(scope.build))
  )
    reasons.push('实测游戏构建与当前构建不同');
  if (scope.modVersion && metrics?.lastVersion?.modVersion && scope.modVersion !== metrics.lastVersion.modVersion)
    reasons.push('MOD 版本与记录版本不同');
  if (scope.dlc && metrics?.lastVersion?.dlc && scope.dlc !== metrics.lastVersion.dlc)
    reasons.push('DLC 环境与记录不同');
  // 人工稿在原始资料中明确标有构建号，单独看待，不能把历史迁移的版本当成已实测。
  const manualBuild =
    card.source.startsWith('oni_knowledge.json#') && card.environment.find((s) => /^U[0-9]+-[0-9]+$/.test(s));
  if (manualBuild && scope.build && manualBuild !== scope.build && !observed(metrics?.builds))
    reasons.push('人工资料标注的构建不同');
  const observedEnvironments = metrics?.environments;
  const currentEnvironment = scope.sandbox ? 'sandbox' : 'normal';
  if (
    scope.saveId &&
    observed(observedEnvironments) &&
    observedEnvironments?.values?.length &&
    !observedEnvironments.values.includes(currentEnvironment)
  )
    reasons.push('实测环境与当前沙盒状态不同');
  for (const [dimension, level] of Object.entries(scope.levels)) {
    const evidence = metrics?.difficulty.byDimension[dimension] as EvidenceMetric | undefined;
    if (observed(evidence) && evidence?.values?.length && !evidence.values.includes(level)) {
      reasons.push(`难度项 ${dimension} 与实测条件不同`);
    }
  }

  let state: 'current' | 'review' | 'disputed' | 'unverified';
  if (observedFailures > 0 && successes > 0) state = 'disputed';
  else if (reasons.length) state = 'review';
  else if (card.layer === 'practice' && !observed(metrics?.builds) && observedFailures === 0) {
    state = 'unverified';
    reasons.push('尚无可核验的实测结果');
  } else state = 'current';

  const riskText = `${card.title} ${card.text} ${card.tags.join(' ')}`;
  const risk = /死亡|窒息|过热|爆炸|伤害|危险|致命/.test(riskText) ? 20 : 0;
  const priority = Math.min(
    100,
    (state === 'disputed' ? 60 : state === 'review' ? 40 : 0) + risk + Math.min(40, Math.max(0, Math.floor(hits))),
  );
  return { state, priority, reasons };
}

/** 返回命中位置的精简中文理由，不回显查询全文或卡片之外的信息。 */
export function matchReasons(card: Card, query: string): string[] {
  const normalized = query.trim().toLocaleLowerCase();
  if (!normalized) return [];
  const reasons: string[] = [];
  if (normalized.includes(card.id.toLowerCase())) reasons.push('编号匹配');
  if (normalized === '列表') return ['按记忆范围列出'];
  const keys = terms(normalized);
  for (const [name, value] of [
    ['标题', card.title],
    ['标签', card.tags.join(' ')],
    ['正文', card.text],
    ['工程信息', engineeringTerms(card.engineering).join(' ')],
  ]) {
    const indexed = terms(value);
    if ([...keys].some((key) => indexed.has(key))) reasons.push(name + '匹配');
  }
  return reasons;
}
