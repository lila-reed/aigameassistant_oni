import type { AgentTool } from '@aigameassistant/sdk';

const MAX_INPUT_LENGTH = 8192;
const MAX_PROJECTS = 32;
const MAX_AMOUNT = 1_000_000_000;
const SCALE = 1_000_000n;
const TEXT_LIMITS = { unit: 40, scope: 120, period: 120, condition: 180, source: 240 } as const;
const textSchema = (maxLength: number) => ({ type: 'string', minLength: 1, maxLength });

/** 子 Agent 共用资源口径核算。只计算给定数字，不读取游戏，也不持久预留资源。 */
export const TEAM_BUDGET_TOOL: AgentTool = {
  handler: 'oni_budget',
  description: '只读核算多个具名子项目的共享资源申请。所有数量必须使用相同单位、范围、周期、工况和来源。未知数量传 null，切勿推测。逐项口径若与共享口径不同，该申请会标为不可比较且不计入合计。本工具不读取存档、不执行游戏操作，也不持久预留资源。',
  inputSchema: {
    type: 'object', additionalProperties: false,
    required: ['unit', 'scope', 'period', 'condition', 'source', 'supply', 'committed', 'reserve', 'projects'],
    properties: {
      unit: textSchema(40), scope: textSchema(120), period: textSchema(120),
      condition: textSchema(180), source: textSchema(240),
      supply: { type: ['number', 'null'], minimum: 0, maximum: MAX_AMOUNT },
      committed: { type: ['number', 'null'], minimum: 0, maximum: MAX_AMOUNT },
      reserve: { type: ['number', 'null'], minimum: 0, maximum: MAX_AMOUNT },
      projects: {
        type: 'array', minItems: 1, maxItems: MAX_PROJECTS,
        items: { type: 'object', additionalProperties: false, required: ['name', 'amount'], properties: {
          name: textSchema(100), amount: { type: ['number', 'null'], minimum: 0, maximum: MAX_AMOUNT },
          unit: textSchema(40), scope: textSchema(120), period: textSchema(120),
          condition: textSchema(180), source: textSchema(240),
        } },
      },
    },
  },
  outputSchema: { type: 'object', properties: { ok: { type: 'boolean' }, data: {} }, required: ['ok', 'data'] },
};

type Basis = { unit: string; scope: string; period: string; condition: string; source: string };
type Project = { name: string; amount: number | null; unit?: string; scope?: string; period?: string; condition?: string; source?: string };
type Request = Basis & { supply: number | null; committed: number | null; reserve: number | null; projects: Project[] };

/** 校验输入并按百万分之一单位进行精确加减。 */
export function teamBudget(input: unknown): { ok: boolean; data: Record<string, unknown> | string } {
  try {
    const request = validate(input);
    if (JSON.stringify(request).length > MAX_INPUT_LENGTH) throw new Error('参数总长不能超过 8192 字符。');
    const folded = new Set<string>();
    for (const project of request.projects) {
      const key = project.name.trim().toLocaleLowerCase('en-US');
      if (folded.has(key)) throw new Error('项目名称不能重复。');
      folded.add(key);
    }

    const incomparable: string[] = [];
    const projects = request.projects.map(project => {
      const mismatches = (['unit', 'scope', 'period', 'condition', 'source'] as const)
        .filter(key => project[key] !== undefined && project[key] !== request[key]);
      const comparable = mismatches.length === 0;
      if (!comparable) incomparable.push(`${project.name}（口径不一致：${mismatches.join('、')}）`);
      return { name: project.name.trim(), requested: project.amount, comparable,
        ...(mismatches.length ? { mismatches } : {}) };
    });
    const comparableAmounts = request.projects.filter(p => p.amount !== null &&
      (['unit', 'scope', 'period', 'condition', 'source'] as const).every(key => p[key] === undefined || p[key] === request[key]))
      .map(p => micros(p.amount!));
    const projectTotal = comparableAmounts.reduce((sum, amount) => sum + amount, 0n);
    const unknown: string[] = [];
    for (const key of ['supply', 'committed', 'reserve'] as const) if (request[key] === null) unknown.push(key);
    for (const project of request.projects) if (project.amount === null) unknown.push(`项目申请：${project.name}`);
    unknown.push(...incomparable);
    const knownProjects = request.projects.every(p => p.amount !== null &&
      (['unit', 'scope', 'period', 'condition', 'source'] as const).every(key => p[key] === undefined || p[key] === request[key]));
    const totalsKnown = request.supply !== null && request.committed !== null && request.reserve !== null && knownProjects;
    const available = request.supply !== null && request.committed !== null && request.reserve !== null
      ? micros(request.supply) - micros(request.committed) - micros(request.reserve) : null;
    const remaining = available !== null && knownProjects ? available - projectTotal : null;
    const totalDemand = request.committed !== null && request.reserve !== null && knownProjects
      ? micros(request.committed) + micros(request.reserve) + projectTotal : null;
    const shortfall = remaining === null ? null : remaining < 0n ? -remaining : 0n;
    return { ok: true, data: {
      basis: { unit: request.unit, scope: request.scope, period: request.period, condition: request.condition, source: request.source },
      totals: {
        supply: request.supply, committed: request.committed, reserve: request.reserve,
        projectRequests: decimal(projectTotal),
        totalDemand: totalDemand === null ? null : decimal(totalDemand),
        availableBeforeProjects: available === null ? null : decimal(available),
        remainingAfterProjects: remaining === null ? null : decimal(remaining),
        shortfall: shortfall === null ? null : decimal(shortfall),
        overage: shortfall === null ? null : decimal(shortfall),
        status: !totalsKnown ? 'unknown' : shortfall! > 0n ? 'over' : 'within',
      },
      projects, unknown, incomparable,
      notice: '仅按输入数据核算，未读取存档、未提交申请，也未建立持久预留。',
    } };
  } catch (error) {
    return { ok: false, data: error instanceof Error ? error.message : '参数无效。' };
  }
}

function validate(input: unknown): Request {
  if (!isRecord(input) || Object.keys(input).some(key => !['unit','scope','period','condition','source','supply','committed','reserve','projects'].includes(key)))
    throw new Error('参数须为规定字段组成的对象。');
  for (const key of ['unit','scope','period','condition','source'] as const) {
    const value = input[key];
    if (typeof value !== 'string' || !value.trim() || value.trim().length > TEXT_LIMITS[key]) throw new Error(`${key} 须为 1–${TEXT_LIMITS[key]} 字符的说明。`);
  }
  const amount = (value: unknown, path: string): number | null => {
    if (value === null) return null;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > MAX_AMOUNT ||
        !/^\d+(?:\.\d{1,6})?$/.test(String(value))) throw new Error(`${path} 须为 0–${MAX_AMOUNT} 且最多六位小数的非负数，未知时传 null。`);
    return value;
  };
  const rows = input.projects;
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > MAX_PROJECTS) throw new Error(`projects 须含 1–${MAX_PROJECTS} 项。`);
  const projects = rows.map((row, index): Project => {
    const path = `projects[${index}]`;
    if (!isRecord(row) || Object.keys(row).some(key => !['name','amount','unit','scope','period','condition','source'].includes(key))) throw new Error(`${path} 字段无效。`);
    if (typeof row.name !== 'string' || !row.name.trim() || row.name.trim().length > 100) throw new Error(`${path}.name 须为 1–100 字符。`);
    if (!Object.hasOwn(row, 'amount')) throw new Error(`${path}.amount 必填，未知时传 null。`);
    const result: Project = { name: row.name.trim(), amount: amount(row.amount, `${path}.amount`) };
    for (const key of ['unit','scope','period','condition','source'] as const) if (Object.hasOwn(row, key)) {
      if (typeof row[key] !== 'string' || !row[key].trim() || row[key].trim().length > TEXT_LIMITS[key]) throw new Error(`${path}.${key} 无效。`);
      result[key] = row[key].trim();
    }
    return result;
  });
  return {
    unit: (input.unit as string).trim(), scope: (input.scope as string).trim(), period: (input.period as string).trim(),
    condition: (input.condition as string).trim(), source: (input.source as string).trim(),
    supply: amount(input.supply, 'supply'), committed: amount(input.committed, 'committed'), reserve: amount(input.reserve, 'reserve'), projects,
  };
}

function micros(value: number): bigint { return BigInt(Math.round(value * Number(SCALE))); }
function decimal(value: bigint): number { return Number(value) / Number(SCALE); }
function isRecord(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value); }
