import { previewManagement } from './crew_plan.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { budgetFor, type BudgetItem } from './plan_budget.js';
import { connectionMasks, isUtility } from './shift_routes.js';
import { findRoute, type GridPoint, type SurveyGrid } from './grid_route.js';
import type { GameAction } from './duty_protocol.js';
import { modulePlan, moduleIndex } from './modules.js';

const MAX_STEPS = 16,
  MAX_TICKETS = 48,
  MAX_SITE_CHECKS = 16,
  MAX_ROUTE = 38;
const SCAN_PENDING = '读档后的库存统计尚未就绪，暂不能判断缺料或施工。等待玩家推进少量模拟时间后再核对。';
const id = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,79}$/);
const point = z.strictObject({ x: z.int().nonnegative(), y: z.int().nonnegative() });

const materials = z.array(id).min(1).max(8).optional();
const step = point
  .extend({
    id: id.optional(),
    connections: z.int().min(0).max(15).optional(),
    after: z.array(id).max(MAX_STEPS).optional(),
    prefab: id.optional(),
    materials,
    action: z.enum(['build', 'dig']).default('build'),
  })
  .superRefine((s, c) => {
    if (s.connections !== undefined && !isUtility(s.prefab)) c.addIssue({ code:'custom',message:'只有单格线管支持连接位' });
    if ((s.action === 'build' && !s.prefab) || (s.action === 'dig' && (s.prefab || s.materials)))
      c.addIssue({ code: 'custom', message: '建造须有 prefab，挖掘不带 prefab 和 materials' });
  });
const constraints = z.strictObject({
  world: z.int().min(0).max(254),
  avoid: z.array(point).max(128).optional(),
  allowDig: z.boolean().default(false),
  reserve: z.record(id, z.number().nonnegative()).optional(),
  exclude: z.array(id).max(32).optional(),
  maxWatts: z.number().nonnegative().optional(),
  requireReachable: z.boolean().optional(),
});
const steps = z.array(step).min(1).max(MAX_STEPS);
const validate = constraints.extend({ op: z.literal('validate'), steps });
const request = z.discriminatedUnion('op', [
  validate,
  constraints.extend({
    op: z.literal('sites'),
    ...point.shape,
    prefab: id,
    materials,
    radius: z.int().min(1).max(18).default(8),
  }),
  constraints.extend({
    op: z.literal('budget'),
    items: z
      .array(z.strictObject({ prefab: id, materials, count: z.int().min(1).max(32).default(1) }))
      .min(1)
      .max(12),
  }),
  constraints.extend({
    op: z.literal('compare'),
    options: z
      .array(z.strictObject({ name: z.string().min(1).max(60), steps }))
      .min(2)
      .max(3),
  }),
  constraints.extend({
    op: z.literal('route'),
    from: point,
    to: point,
    kind: z.enum(['walk', 'ladder', 'wire', 'liquid', 'gas']),
    materials,
  }),
  z.strictObject({ op: z.literal('modules') }),
  constraints.extend({
    op: z.literal('module'),
    ...point.shape,
    name: id,
    mirror: z.boolean().default(false),
    count: z.int().min(1).max(8).optional(),
    materials,
  }),
]);
const blueprint = z.object({
  world: z.int(),
  prefab: id,
  inventoryReady: z.boolean().optional(),
  ready: z.boolean(),
  rule: z.string(),
  layer: z.string(),
  offsets: z.array(point.extend({ x: z.int(), y: z.int() })).min(1),
  powerIn: z.object({ x: z.int(), y: z.int() }).optional(),
  powerOut: z.object({ x: z.int(), y: z.int() }).optional(),
  utilityIn: z.object({ x: z.int(), y: z.int() }).optional(),
  utilityOut: z.object({ x: z.int(), y: z.int() }).optional(),
  massKg: z.array(z.number()),
  consumeW: z.number(),
  produceW: z.number(),
  choices: z.array(z.array(z.string())),
  available: z.array(z.array(z.object({ tag: z.string(), amount: z.number() }))),
});
type Blueprint = z.infer<typeof blueprint>;
type Validation = z.infer<typeof validate>;
type Step = z.infer<typeof step>;
type Requirements = z.infer<typeof constraints>;
type Data = Record<string, unknown>;
type Layer = { prefab: string; id: number; connections?: number };
type Cell = GridPoint & { world: number; visible: boolean; layers: Record<string, Layer> };
/** 挖掘校验同时读取目标格和正上方一格。 */
type DigCell = { visible: boolean; solid: boolean; foundation: boolean; element: string; world: number };

/** 只接受楼板上的单格孤立沙块。未知格、邻接液体、悬沙、残缺地板和跨世界读取均不放行。 */
function isolatedSand(cells: (DigCell & GridPoint)[], world: number, x: number, y: number) {
  if (cells.length !== 9) return false;
  const at = (dx: number, dy: number) => cells.find(c => c.x === x + dx && c.y === y + dy);
  if (cells.some(c => !c.visible || c.world !== world)) return false;
  for (const dx of [-1, 0, 1]) {
    const support = at(dx, -1);
    if (!support?.solid || !support.foundation) return false;
    for (const dy of [0, 1]) {
      const c = at(dx, dy);
      if (!c || c.foundation) return false;
      if (dx === 0 && dy === 0) {
        if (!c.solid || c.element !== 'Sand') return false;
      } else if (c.solid || !['Oxygen', 'ContaminatedOxygen', 'CarbonDioxide'].includes(c.element)) return false;
    }
  }
  return true;
}
type Check = {
  inventoryReady?: boolean;
  ready: boolean;
  allowed: boolean;
  wouldDig?: boolean;
  pendingDig?: boolean;
  reason?: string;
  reachable: boolean;
};
/** 由宿主核验的当前计划。模型只拿到本任务有效的引用。 */
interface Ticket {
  /** 全部原始约束。 */
  request: Validation;
  /** 只允许提交与预览完全一致的一批命令。 */
  orders: GameAction[];
  /** 预计出现的建筑层。 */
  layers: string[];
}

/** 只读与执行复用助手入口，继承身份、取消、权限、日志、原生回执。 */
export type PlanCall = (method: string, args: Data) => Promise<any>;
const at = (p: GridPoint) => p.x + ',' + p.y;
const distance = (p: GridPoint, q: GridPoint) => Math.abs(p.x - q.x) + Math.abs(p.y - q.y);
const ROUTES = { wire: 'Wire', liquid: 'LiquidConduit', gas: 'GasConduit', ladder: 'Ladder' } as const;
const labels = (grid: SurveyGrid) => {
  const rows = new Map<number, string>();
  for (const text of grid.rows) {
    const [y, row] = text.split(' ');
    rows.set(Number(y), row);
  }
  return (p: GridPoint) => rows.get(p.y)?.[p.x - grid.leftX] ?? '?';
};

/** 只在单个候选内部拦截的错误，取消、换档和传输异常继续上抛。 */
class OptionError extends Error {}

/** 校验依赖图，不能把等待前一工序完工简化为同一批订单。 */
function sequence(steps: Step[]) {
  const ids = steps.map((s, i) => s.id ?? 'step' + i);
  if (new Set(ids).size !== ids.length || ids.some((v) => Object.hasOwn(Object.prototype, v)))
    throw new OptionError('步骤编号重复或不可用');
  const done = new Set<string>();
  const order: number[] = [];
  while (order.length < steps.length) {
    const index = steps.findIndex((s, i) => !done.has(ids[i]) && (s.after ?? []).every((key) => done.has(key)));
    if (index < 0) throw new OptionError('依赖循环或缺少前置步骤');
    order.push(index);
    done.add(ids[index]);
  }
  return { ids, order };
}

/** 单次委托内可组合的规划器。候选只是提案，订单在提交前重新计算。 */
export class OniPlanner {
  private readonly tickets = new Map<string, Ticket>();
  constructor(
    private readonly call: PlanCall,
    private readonly preview?: (plan: Data) => void,
  ) {}

  /** 只发批量、定长、高层查询。 */
  private async query<T>(queries: Data[]): Promise<T[]> {
    const rows: T[] = [];
    for (let index = 0; index < queries.length; index += MAX_STEPS) {
      const batch = queries.slice(index, index + MAX_STEPS);
      const page = await this.call('oni_query', { queries: batch });
      if (!page?.ok || page.results?.length !== batch.length || page.results.some((r: Data) => r.error || !r.data))
        throw new OptionError('无法核实 ' + batch[0].group + '，请检查坐标、可见性、MOD 版本和建筑 ID。');
      rows.push(...page.results.map((r: { data: T }) => r.data));
    }
    return rows;
  }
  /** 从原生默认朝向的占地和本星球库存取得基础数据。 */
  private async definitions(world: number, prefabs: string[]) {
    const names = [...new Set(prefabs)];
    const rows = await this.query<unknown>(names.map((prefab) => ({ group: 'blueprint', prefab })));
    const defs = new Map<string, Blueprint>();
    rows.forEach((row, i) => {
      const def = blueprint.parse(row);
      if (def.world !== world || def.prefab !== names[i]) throw new Error('建筑定义或当前星球已变化');
      defs.set(def.prefab, def);
    });
    return defs;
  }
  private async terrain(world: number, center: GridPoint, width: number, height: number) {
    const [grid] = await this.query<SurveyGrid>([{ group: 'survey', x: center.x, y: center.y, width, height }]);
    if (grid.world !== world) throw new Error('请先切换到目标星球');
    return grid;
  }
  private issue(ticket: Ticket) {
    if (this.tickets.size >= MAX_TICKETS) this.tickets.delete(this.tickets.keys().next().value!);
    const key = randomUUID();
    this.tickets.set(key, ticket);
    return key;
  }
  /** 已完成与在建建筑分开，不能把计划蓝图当成竣工。 */
  private async layers(world: number, points: GridPoint[]) {
    const result = await this.query<{ items: Cell[] }>(points.map((p) => ({ group: 'layers', x: p.x, y: p.y })));
    return result.map((r, i) => {
      const tile = r.items[0];
      if (!tile?.visible || tile.world !== world || at(tile) !== at(points[i]))
        throw new OptionError('存在未知格、越界或跨星球坐标');
      return tile.layers;
    });
  }
  private async check(req: Validation, issue = true, defs?: Map<string, Blueprint>) {
    const { world, steps } = req;
    const { ids, order } = sequence(steps);
    const definitions =
      defs ??
      (await this.definitions(
        world,
        steps.flatMap((s) => (s.prefab ? [s.prefab] : [])),
      ));
    const layerNames = steps.map((s) => (s.prefab ? definitions.get(s.prefab)!.layer : 'DigPlacer'));
    const cells = new Set<string>(),
      blocked = new Set((req.avoid ?? []).map(at));
    const reasons: string[] = [],
      warnings: string[] = [];
    const orders: GameAction[] = [];
    const budget: BudgetItem[] = [];
    const existing = await this.layers(world, steps);
    const completed = new Set<string>(),
      planned = new Set<string>();
    const digs = steps.flatMap((step, index) => (step.action === 'dig' && !existing[index].DigPlacer ? [index] : []));
    const digCells = await this.query<{ items: DigCell[] }>(
      digs.map((i) => ({ group: 'cells', x: steps[i].x, y: steps[i].y, width: 1, height: 2 })),
    );
    const digByStep = new Map(digs.map((step, i) => [step, digCells[i].items]));
    // 占地内任意格都能查到同一栋建筑。用完整占地和实例号排除把邻格误作目标的情况。
    const footprint: { index: number; point: GridPoint; instance: number }[] = [];
    for (const [i, s] of steps.entries()) {
      const def = s.prefab ? definitions.get(s.prefab) : undefined;
      const layer = layerNames[i];
      const occupied = existing[i][layer];
      for (const offset of def?.offsets ?? [{ x: 0, y: 0 }]) {
        const p = at({ x: s.x + offset.x, y: s.y + offset.y });
        if (blocked.has(p)) reasons.push(ids[i] + ' 占用保留格 ' + p);
        const key = layer + '/' + p;
        if (cells.has(key)) reasons.push(ids[i] + ' 同层占地冲突 ' + p);
        cells.add(key);
      }
      if (occupied && s.prefab && def && [s.prefab, s.prefab + 'UnderConstruction'].includes(occupied.prefab)) {
        for (const offset of def.offsets)
          if (offset.x || offset.y)
            footprint.push({ index: i, point: { x: s.x + offset.x, y: s.y + offset.y }, instance: occupied.id });
        if (occupied.prefab === s.prefab) completed.add(ids[i]);
        else planned.add(ids[i]);
      } else if (occupied && s.action === 'dig') planned.add(ids[i]);
      else if (occupied) reasons.push(ids[i] + ' 该层已有 ' + occupied.prefab);
      else if (def) {
        if (def.inventoryReady === false) throw new OptionError(SCAN_PENDING);
        budget.push({ ...def, id: ids[i], materials: s.materials });
      } else {
        const cell = digByStep.get(i)?.[0];
        if (cell?.visible && cell.world === world && cell.solid === false && cell.foundation === false)
          completed.add(ids[i]);
      }
    }
    const actual = await this.layers(
      world,
      footprint.map((row) => row.point),
    );
    for (const [pos, { index, instance }] of footprint.entries()) {
      if (actual[pos][layerNames[index]]?.id === instance) continue;
      const key = ids[index];
      if (completed.delete(key) || planned.delete(key)) reasons.push(key + ' 已有建筑的占地与目标不符');
    }
    const costs = budgetFor(budget, req);
    reasons.push(...costs.reasons);
    if (costs.consumeW > 0) warnings.push('用电按设备额定值求和，实际供电和各回路余量未验证。');
    const todo = order.filter((i) => !completed.has(ids[i]) && !planned.has(ids[i]));
    const ready = todo.filter((i) => (steps[i].after ?? []).every((id) => completed.has(id)));
    const checks = await this.query<Check>(
      ready.flatMap((i) => {
        const { x, y, prefab } = steps[i];
        return prefab ? [{ group: 'build_check', x, y, prefab, world }] : [];
      }),
    );
    let buildIndex = 0;
    for (const i of ready) {
      const { x, y, prefab } = steps[i];
      if (prefab) {
        const check = checks[buildIndex++];
        if (check.inventoryReady === false) throw new OptionError(SCAN_PENDING);
        if (check.pendingDig || (check.wouldDig && !req.allowDig)) reasons.push(ids[i] + ' 有挖掘订单或需要先挖掘');
        if (!check.ready || !check.allowed) reasons.push(ids[i] + ' ' + (check.reason || '科技、建材或位置不可用'));
        if (!check.reachable) (req.requireReachable ? reasons : warnings).push(ids[i] + ' 未确认复制人能直接到达该格');
        const connections = steps[i].connections;
        if (isUtility(prefab) && connections === undefined)
          reasons.push(ids[i]+' 线管请用 route，或逐格给 connections 指向已存在的端点。');
        orders.push({ action: 'build', args: { world, x, y, prefab, materials: costs.materials[ids[i]],
          ...(connections === undefined ? {} : { connections }) } });
      } else {
        const [cell, above] = digByStep.get(i) ?? [];
        if (
          !req.allowDig ||
          !cell?.visible ||
          !cell.solid ||
          cell.foundation ||
          cell.world !== world ||
          !above?.visible ||
          above.world !== world ||
          ['Unobtanium', 'Regolith'].includes(cell.element) ||
          ['Sand', 'Regolith', 'Water', 'DirtyWater', 'SaltWater', 'Brine', 'Magma'].includes(above.element)
        )
          reasons.push(ids[i] + ' 禁止开挖或存在落沙、液体、地基或未知风险');
        else if (cell.element === 'Sand') {
          const isolated = steps.length === 1 && x > 0 && y > 0 &&
            isolatedSand((await this.query<{ items: (DigCell & GridPoint)[] }>([
              { group: 'cells', x: x - 1, y: y - 1, width: 3, height: 3 },
            ]))[0]?.items ?? [], world, x, y);
          if (!isolated) reasons.push(ids[i] + ' 沙块必须单独预检，三格底面均需实心地板，上方和两侧需为已知的氧气、污染氧或二氧化碳');
          else warnings.push(ids[i] + ' 孤立沙块下方有实心地板。挖开后核查落物，埋藏标记不代表种子或物资。');
        }
        orders.push({ action: 'dig', args: { world, x, y } });
      }
    }
    const deferred = todo.filter((i) => !ready.includes(i)).map((i) => ids[i]);
    if (deferred.length) warnings.push('依赖项须先竣工，后续阶段重新校验。');
    const id =
      issue && !reasons.length && orders.length
        ? this.issue({ request: req, orders, layers: ready.map((i) => layerNames[i]) })
        : undefined;
    return {
      ok: !reasons.length,
      id,
      orders: reasons.length ? [] : orders,
      reasons,
      warnings,
      completed: [...completed],
      planned: [...planned],
      deferred,
      costs,
    };
  }
  /** 返回多处可选锚点和淘汰原因，保留模型或玩家自主选择的空间。 */
  private async sites(input: Extract<z.infer<typeof request>, { op: 'sites' }>) {
    const { world, radius, prefab, materials } = input;
    const defs = await this.definitions(world, [prefab]);
    const def = defs.get(prefab)!;
    if (def.inventoryReady === false) throw new OptionError(SCAN_PENDING);
    const costs = budgetFor([{ ...def, id: 'site', materials }], input);
    const grid = await this.terrain(world, input, 2 * radius + 9, 2 * radius + 9);
    const glyph = labels(grid);
    const avoid = new Set((input.avoid ?? []).map(at));
    const points: GridPoint[] = [];
    for (let y = Math.max(input.y - radius, 0); y <= input.y + radius; y++) {
      for (let x = Math.max(input.x - radius, 0); x <= input.x + radius; x++) {
        const p = { x, y };
        if (distance(p, input) > radius) continue;
        const fits = def.offsets.every((o) => {
          const cell = { x: x + o.x, y: y + o.y };
          if (avoid.has(at(cell)) || glyph(cell) !== '.') return false;
          if (def.rule === 'OnFloor' && o.y === 0 && !['=', 'R', '#', 'C'].includes(glyph({ ...cell, y: y - 1 })))
            return false;
          return true;
        });
        if (fits) points.push(p);
      }
    }
    points.sort((a, b) => distance(input, a) - distance(input, b) || a.y - b.y || a.x - b.x);
    const samples = points.slice(0, MAX_SITE_CHECKS);
    const checks = await this.query<Check>(samples.map((p) => ({ group: 'build_check', ...p, world, prefab })));
    const candidates: Data[] = [],
      rejected = new Set<string>(costs.reasons);
    for (const [i, p] of samples.entries()) {
      const check = checks[i];
      if (check.inventoryReady === false) throw new OptionError(SCAN_PENDING);
      if (
        !check.allowed ||
        !check.ready ||
        check.pendingDig ||
        (check.wouldDig && !input.allowDig) ||
        (input.requireReachable && !check.reachable)
      ) {
        rejected.add(check.reason || (!check.ready ? '科技、菜单或材料尚不可用' : '无法直接到达'));
        continue;
      }
      let ticket: string | undefined;
      if (costs.ok) {
        const proposed = validate.parse({
          ...constraints.parse(pickConstraints(input)),
          op: 'validate',
          steps: [{ ...p, id: 'site', prefab, materials }],
        });
        ticket = this.issue({
          request: proposed,
          orders: [{ action: 'build', args: { world, ...p, prefab, materials: costs.materials.site } }],
          layers: [def.layer],
        });
      }
      candidates.push({ ...p, id: ticket, distance: distance(input, p), reachable: check.reachable });
    }
    if (!samples.length) rejected.add('已探索的空地或支撑面不足，可另选区域或安排前置工程');
    candidates.sort((a, b) => Number(b.reachable) - Number(a.reachable));
    const choices = candidates.slice(0, 5);
    choices.forEach((site, index) => {
      site.index = index;
    });
    if (def.consumeW > 0 && def.powerIn && choices.length) {
      const ports = choices.map((c) => ({ x: Number(c.x) + def.powerIn!.x, y: Number(c.y) + def.powerIn!.y }));
      const powers = await this.query<{ connected: boolean; safeW?: number; requiredW?: number; circuit?: number }>(
        ports.map((p) => ({ group: 'power', ...p })),
      );
      choices.forEach((c, i) => {
        const p = powers[i];
        const load = p.requiredW === undefined ? undefined : p.requiredW + def.consumeW;
        c.power = {
          port: ports[i],
          wirePresent: p.connected,
          circuit: p.circuit,
          estimatedLoadAfterW: load,
          wireLimitW: p.safeW,
          remainingAfterW: load !== undefined && p.safeW !== undefined ? p.safeW - load : undefined,
        };
      });
    }
    return {
      prefab,
      world,
      rule: def.rule,
      offsets: def.offsets,
      candidates: choices,
      checked: samples.length,
      rejected: [...rejected],
      costs,
      ...(def.consumeW
        ? {
            powerNote:
              '候选均已通过位置检查。未要求现成电线时，wirePresent=false 仍是可选空地，建好后需要布线。estimatedLoadAfterW 是接入一台后的预计总负载，remainingAfterW 才是剩余余量。实际供电需竣工后验收。',
          }
        : {}),
    };
  }
  /** 实际管线分层读取。既有段不重复建设，混接风险另行标注。 */
  private async route(input: Extract<z.infer<typeof request>, { op: 'route' }>) {
    const { from, to, world, kind } = input;
    const dx = Math.abs(from.x - to.x),
      dy = Math.abs(from.y - to.y);
    if (dx > MAX_ROUTE || dy > MAX_ROUTE) throw new Error('分段规划时每轴不超过 38 格');
    const width = dx + 9,
      height = dy + 9;
    const center = { x: Math.floor((from.x + to.x) / 2), y: Math.floor((from.y + to.y) / 2) };
    const grid = await this.terrain(world, center, width, height);
    const glyph = labels(grid);
    const avoid = [...(input.avoid ?? [])];
    const existing: GridPoint[] = [];
    const prefab = kind === 'walk' ? undefined : ROUTES[kind];
    const defs = await this.definitions(world, prefab ? [prefab] : []);
    if (prefab && kind !== 'ladder') {
      const reads: Data[] = [];
      const left = grid.leftX,
        bottom = Number(grid.rows.at(-1)!.split(' ')[0]);
      for (let y = bottom; y < bottom + grid.rows.length; y += 16)
        for (let x = left; x <= grid.rightX; x += 16)
          reads.push({
            group: 'layers',
            x,
            y,
            width: Math.min(16, grid.rightX - x + 1),
            height: Math.min(16, grid.rows.length + bottom - y),
          });
      const pages = await this.query<{ items: Cell[] }>(reads);
      for (const row of pages.flatMap((p) => p.items)) {
        if (!row.visible || row.world !== world) continue;
        const p = { x: row.x, y: row.y };
        const segment: Layer | undefined = row.layers[defs.get(prefab)!.layer];
        if (segment?.prefab === prefab) existing.push(p);
        else if (segment || (!input.allowDig && ['R', '#', 'C'].includes(glyph(p)))) avoid.push(p);
      }
    }
    const path = findRoute(grid, { ...input, avoid, existing });
    if (!path.found) return path;
    // 搜索起点可为已有线段或新设备端口。裸露端口不能漏建第一段。
    if (prefab && !existing.some((p) => at(p) === at(from)) && !(kind === 'ladder' && glyph(from) === 'H'))
      path.build.unshift(from);
    if (prefab && kind !== 'ladder')
      path.warnings.push(
        '既有段仅核对图层和预制体，接入前检查端口方向、流体种类、相邻网络与电路负载，下单即查双端连接位，竣工后复核实流。',
      );
    const first = path.dig.length
      ? path.dig.map((p) => ({ ...p, action: 'dig' }))
      : path.build.map((p) => {
          if (!isUtility(prefab)) return { ...p, prefab, materials: input.materials };
          // 只沿寻得路径连接，已知的下一格也可作为终点。分批时下批首格接回上批。
          const i = path.path.findIndex(q => at(q) === at(p));
          const before = path.path[i-1], after = path.path[i+1];
          let connections = before ? connectionMasks(p,before)[0] : 0;
          if (after && existing.some(q => at(q) === at(after))) connections |= connectionMasks(p,after)[0];
          return { ...p, prefab, materials: input.materials, connections };
        });
    if (!first.length) return path;
    if (first.length > MAX_STEPS) path.warnings.push('仅核验前 16 项，完成后重新规划下一段。');
    if (path.dig.length) path.warnings.push('先清理通路，完工后重新核对建筑位置。');
    const proposal = validate.parse({ ...pickConstraints(input), op: 'validate', steps: first.slice(0, MAX_STEPS) });
    return { ...path, proposal: await this.check(proposal, true, defs) };
  }
  /** 提交只消费本次委托已验证的订单。第一次失败也不会复用旧票重试。 */
  private async commit(args: Data) {
    const { id } = z.strictObject({ id: z.uuid() }).parse(args);
    const ticket = this.tickets.get(id);
    if (!ticket) throw new Error('计划已过期或不属于本次任务，重新核实现场。');
    this.tickets.delete(id);
    const current = await this.check(ticket.request, false);
    if (!current.ok || JSON.stringify(current.orders) !== JSON.stringify(ticket.orders))
      return { ok: false, data: { reason: '前置条件、库存、材料选择或工地已变化，未执行。', current } };
    const response = await this.call('oni_execute', { actions: ticket.orders });
    if (response.preview) {
      this.preview?.(structuredClone(ticket.request));
      return { ok: true, data: response };
    }
    const world = ticket.request.world;
    const positions = ticket.orders.map((order) => point.parse({ x: order.args!.x, y: order.args!.y }));
    const actual = await this.layers(world, positions);
    const readback = ticket.orders.map((order, i) => {
      const layer = actual[i][ticket.layers[i]];
      const expected = order.args?.prefab;
      const state =
        order.action === 'dig'
          ? layer
            ? 'planned'
            : 'unconfirmed'
          : layer?.prefab === expected
            ? 'complete'
            : layer?.prefab === expected + 'UnderConstruction'
              ? 'planned'
              : 'unconfirmed';
      return { ...positions[i], expected, layer: ticket.layers[i], found: layer?.prefab, state };
    });
    return {
      ok: response.ok === true && readback.every((row) => row.state !== 'unconfirmed'),
      data: {
        submitted: response.ok === true,
        readback,
        ...(response.ok ? {} : { results: response.results }),
        complete:
          response.ok === true &&
          !current.deferred.length &&
          !current.planned.length &&
          readback.every((row) => row.state === 'complete'),
        deferred: current.deferred,
        reminder: 'planned 仅表示施工或挖掘订单。未确认时先复查，不得重下整批。',
      },
    };
  }
  /** 公开单一入口，模式由参数选择，写操作独立授权。 */
  async invoke(method: 'oni_plan' | 'oni_commit', args: Data): Promise<{ ok: boolean; data: any }> {
    try {
      if (method === 'oni_commit') return await this.commit(args);
      if('actions' in args && (args.op===undefined||args.op==='validate'))
        return {ok:true,data:await previewManagement(args,this.call)};
      const input = request.parse(args);
      switch (input.op) {
        case 'modules':
          return { ok: true, data: moduleIndex() };
        case 'module': {
          const module = modulePlan(input);
          const plan = validate.parse({ ...pickConstraints(input), op: 'validate', steps: module.steps });
          return { ok: true, data: { ...module, check: await this.check(plan) } };
        }
        case 'validate':
          return { ok: true, data: await this.check(input) };
        case 'compare': {
          const options = [];
          for (const option of input.options) {
            try {
              const result = await this.check(
                validate.parse({ ...pickConstraints(input), op: 'validate', steps: option.steps }),
              );
              options.push({ name: option.name, ...result });
            } catch (error) {
              if (!(error instanceof OptionError)) throw error;
              options.push({ name: option.name, ok: false, reasons: [error.message], orders: [] });
            }
          }
          return { ok: true, data: { options } };
        }
        case 'budget': {
          const defs = await this.definitions(
            input.world,
            input.items.map((i) => i.prefab),
          );
          if ([...defs.values()].some((def) => def.inventoryReady === false)) throw new OptionError(SCAN_PENDING);
          const parts = input.items.flatMap((item, index) =>
            Array.from({ length: item.count }, (_, i) => ({
              ...defs.get(item.prefab)!,
              id: 'b' + index + '_' + i,
              materials: item.materials,
            })),
          );
          if (parts.length > 64) throw new Error('请将预算拆分为至多 64 项');
          const locked = [...defs.values()].filter((d) => !d.ready).map((d) => d.prefab);
          const costs = budgetFor(parts, input);
          return {
            ok: true,
            data: {
              ...costs,
              locked,
              buildable: costs.ok && !locked.length,
              powerNote: '只计算峰值功率，无电网承诺。',
            },
          };
        }
        case 'sites':
          return { ok: true, data: await this.sites(input) };
        case 'route':
          return { ok: true, data: await this.route(input) };
      }
    } catch (error) {
      return {
        ok: false,
        data: {
          reason:
            error instanceof z.ZodError
              ? '参数或 MOD 读数不合规 ' +
                error.issues
                  .map((i) => i.path.join('.') + ' ' + i.message)
                  .join(' ')
                  .slice(0, 350)
              : error instanceof Error
                ? error.message.slice(0, 420)
                : '未能核实现场，停止提交',
        },
      };
    }
  }
}
/** 显式复制限制，模板不能越权或带入额外动作。 */
function pickConstraints({ world, avoid, allowDig, reserve, exclude, maxWatts, requireReachable }: Requirements) {
  return { world, avoid, allowDig, reserve, exclude, maxWatts, requireReachable };
}
