import { createHash } from 'node:crypto';
import { z } from 'zod';

/** 当前知识库与 MOD 源码共同核对的《缺氧》游戏构建。 */
export const GAME_BUILD = 'U60-766861';
const DEFAULT_LEVELS: Record<string, string> = {
  ImmuneSystem: 'Strong',
  CalorieBurn: 'Default',
  Morale: 'Default',
  Durability: 'Default',
  Stress: 'Default',
  StressBreaks: 'Default',
};
const BLOCKED_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

const EVIDENCE_KIND = z.enum(['legacy', 'observed']);
const EVIDENCE_METRIC = z.strictObject({
  /** 去重后的观测值。 */
  values: z.array(z.string().min(1)),
  /** 产生这些观测值的不同存档数。 */
  evidenceCount: z.number().int().nonnegative(),
  /** legacy 表示迁移补值，observed 表示存档实测证据。 */
  provenance: EVIDENCE_KIND,
});

/** 每个维度分别保留难度观测和来源，避免用一个总等级掩盖差异。 */
const DIFFICULTY_METRIC = z.strictObject({
  values: z.array(z.string().min(1)),
  evidenceCount: z.number().int().nonnegative(),
  provenance: EVIDENCE_KIND,
});

/** 只保存存档 ID 的单向摘要，不保存可直接识别存档的 ID。 */
export const METRICS = z.strictObject({
  saves: z.strictObject({
    count: z.number().int().nonnegative(),
    digests: z.array(z.string().regex(/^[a-f0-9]{64}$/)),
  }),
  difficulty: z.strictObject({
    byDimension: z.record(z.string(), DIFFICULTY_METRIC),
  }),
  environments: EVIDENCE_METRIC,
  builds: EVIDENCE_METRIC,
  /** 最近实测通过时的版本组合，历史迁移值不视为实测。 */
  lastVersion: z
    .strictObject({ build: z.string().optional(), modVersion: z.string().optional(), dlc: z.string().optional() })
    .optional(),
  recentValidAt: z.string().datetime().nullable(),
});

/** 单条知识的存档覆盖、难度、环境、版本及最近有效时间统计。 */
export type Metrics = z.infer<typeof METRICS>;

/** 对存档编号做稳定单向摘要，便于去重且不泄露原编号。 */
function digestSaveId(saveId: string): string {
  return createHash('sha256').update(saveId).digest('hex');
}

/** 创建空统计，或为旧记录建立明确标注的历史补值。 */
export function createMetrics(legacy: boolean): Metrics {
  if (!legacy)
    return {
      saves: { count: 0, digests: [] },
      difficulty: { byDimension: {} },
      environments: { values: [], evidenceCount: 0, provenance: 'observed' },
      builds: { values: [], evidenceCount: 0, provenance: 'observed' },
      recentValidAt: null,
    };
  return {
    saves: { count: 1, digests: [] },
    difficulty: {
      byDimension: Object.fromEntries(
        Object.entries(DEFAULT_LEVELS).map(([dimension, level]) => [
          dimension,
          { values: [level], evidenceCount: 0, provenance: 'legacy' as const },
        ]),
      ),
    },
    environments: { values: [], evidenceCount: 0, provenance: 'legacy' },
    builds: { values: [GAME_BUILD], evidenceCount: 0, provenance: 'legacy' },
    recentValidAt: new Date().toISOString(),
  };
}

/** 将一次有效验证并入统计；同一存档重复验证只更新取值，不重复计数。 */
export function verifiedMetrics(
  previous: Metrics,
  scope: {
    saveId: string;
    levels: Record<string, string>;
    sandbox: boolean;
    build?: string;
    modVersion?: string;
    dlc?: string;
  },
  environment: string[],
): Metrics {
  const digest = digestSaveId(scope.saveId);
  const hasSaveId = scope.saveId.length > 0;
  const isNewSave = hasSaveId && !previous.saves.digests.includes(digest);
  const now = new Date().toISOString();
  const next = structuredClone(previous);
  const historicalSaveCount = Math.max(0, previous.saves.count - previous.saves.digests.length);
  if (isNewSave) next.saves.digests.push(digest);
  next.saves.count = historicalSaveCount + next.saves.digests.length;

  for (const [dimension, level] of Object.entries(scope.levels)) {
    if (BLOCKED_KEYS.has(dimension) || Object.hasOwn(Object.prototype, dimension)) continue;
    const metric = next.difficulty.byDimension[dimension] ?? {
      values: [],
      evidenceCount: 0,
      provenance: 'observed' as const,
    };
    if (!metric.values.includes(level)) metric.values.push(level);
    if (isNewSave) metric.evidenceCount++;
    metric.provenance = 'observed';
    next.difficulty.byDimension[dimension] = metric;
  }
  const env = [scope.sandbox ? 'sandbox' : 'normal', ...environment];
  for (const value of env) if (!next.environments.values.includes(value)) next.environments.values.push(value);
  if (isNewSave) next.environments.evidenceCount++;
  next.environments.provenance = 'observed';

  const build = scope.build;
  if (build) {
    next.builds.values = next.builds.values.filter((value) => value !== build);
    next.builds.values.push(build);
    if (isNewSave || (hasSaveId && !next.builds.evidenceCount)) next.builds.evidenceCount++;
    next.builds.provenance = 'observed';
  }
  next.lastVersion = { build: scope.build, modVersion: scope.modVersion, dlc: scope.dlc };
  next.recentValidAt = now;
  return METRICS.parse(next);
}
