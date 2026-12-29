import type { OniTransport } from './transport.js';
import type { Timeline } from './timeline.js';
import { readMapOverview } from './map_overview.js';

import { parseRange } from '../../../resources/scripts/common/oni_helper/oni_range.js';
export { parseRange };

const MAX_COORDINATE = 65535;
const PAGE_EDGE = 16;
const OUTPUT_BUDGET = 5800;
const SAMPLE_LIMIT = 12;

/** A normalized, inclusive rectangular range on one ONI world. */
export interface ParsedRange {
  /** Save UUID encoded in the range string. */
  saveId: string;
  /** World number encoded in the range string. */
  world: number;
  /** Left edge, inclusive. */
  x: number;
  /** Bottom edge, inclusive. */
  y: number;
  /** Inclusive horizontal size. */
  width: number;
  /** Inclusive vertical size. */
  height: number;
}

/** Current task identity used to bind map reads to the active save and session. */
export interface MapRangeScope {
  /** Save UUID observed when the task began. */
  saveId: string;
  /** MOD session observed when the task began. */
  session: string;
  /** Optional task timeline, used to reject a world change. */
  timeline?: Timeline;
}

interface QueryRow {
  group?: string;
  data?: unknown;
}

interface MapCell {
  x: number;
  y: number;
  world: number;
  visible: boolean;
  layers: Record<string, { prefab?: string; id?: number; connections?: number }>;
}

interface FactGroup {
  layer: string;
  prefab: string;
  tiles: number;
  entities: number;
  at: string[];
  ids: Set<string>;
}

/** One material observation from a visible map cell. */
interface CellMatter {
  x: number;
  y: number;
  element: string;
  massKg?: number;
}

/** Material aggregate with visible coordinate samples. */
interface MatterGroup {
  element: string;
  cells: number;
  massKg: number;
  at: string[];
}

/** Active world details needed to reject out-of-bounds map coordinates. */
interface ActiveMap {
  world: number;
  width: number;
  height: number;
}

/** Return the query rows from a standard oni_query reply or reject malformed data. */
function queryRows(data: unknown): QueryRow[] {
  if (!data || typeof data !== 'object' || !Array.isArray((data as { results?: unknown }).results))
    throw new Error('oni_query 返回格式无效');
  return (data as { results: QueryRow[] }).results;
}

/** Find one required query group and require its payload to be an object. */
function groupData(rows: QueryRow[], group: string): Record<string, unknown> {
  const data = rows.find((row) => row.group === group)?.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(`oni_query 缺少 ${group} 数据`);
  return data as Record<string, unknown>;
}

/** Read and verify the current game identity before or after reading map cells. */
async function verifyScope(
  transport: Pick<OniTransport, 'call'>,
  signal: AbortSignal,
  scope: MapRangeScope,
  world?: number,
): Promise<ActiveMap> {
  signal.throwIfAborted();
  const reply = await transport.call('oni_query', { queries: [{ group: 'difficulty' }, { group: 'status' }] }, signal);
  if (!reply.ok) throw new Error('无法核对当前存档');
  const rows = queryRows(reply.data);
  const difficulty = groupData(rows, 'difficulty');
  const status = groupData(rows, 'status');
  if (difficulty.saveId !== scope.saveId || difficulty.session !== scope.session)
    throw new Error('当前存档或会话已变化');
  if (!Number.isInteger(status.activeWorld) || (world !== undefined && status.activeWorld !== world) ||
      (scope.timeline && scope.timeline.world !== status.activeWorld))
    throw new Error('范围不在当前活动世界');
  if (!Number.isInteger(status.width) || !Number.isInteger(status.height) || (status.width as number) <= 0 || (status.height as number) <= 0)
    throw new Error('无法取得当前世界地图边界');
  return { world: status.activeWorld as number, width: status.width as number, height: status.height as number };
}

/** Validate a native layers cell and retain only its visible observations. */
function parseCell(value: unknown): MapCell {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('layers 格数据无效');
  const cell = value as Record<string, unknown>;
  if (!Number.isInteger(cell.x) || !Number.isInteger(cell.y) || !Number.isInteger(cell.world) || typeof cell.visible !== 'boolean' ||
      !cell.layers || typeof cell.layers !== 'object' || Array.isArray(cell.layers)) throw new Error('layers 格数据无效');
  const layers: MapCell['layers'] = {};
  if (cell.visible) {
    for (const [name, entry] of Object.entries(cell.layers as Record<string, unknown>)) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('图层项目格式无效');
      const layer = entry as Record<string, unknown>;
      if (typeof layer.prefab !== 'string' || (layer.connections !== undefined && !Number.isInteger(layer.connections)))
        throw new Error('图层项目格式无效');
      layers[name] = {
        prefab: layer.prefab,
        ...(typeof layer.id === 'number' ? { id: layer.id } : {}),
        ...(typeof layer.connections === 'number' ? { connections: layer.connections } : {}),
      };
    }
  }
  return { x: cell.x as number, y: cell.y as number, world: cell.world as number, visible: cell.visible, layers };
}

/** Create a compact fact summary that stays within the model-facing character budget. */
function compactFacts(range: ParsedRange, cells: MapCell[], matter: CellMatter[]) {
  const facts = new Map<string, FactGroup>();
  const elementGroups = new Map<string, MatterGroup>();
  const hidden: string[] = [];
  const empty: string[] = [];
  let visibleCount = 0;
  let hiddenCount = 0;
  let emptyCount = 0;
  for (const cell of cells) {
    const at = `${cell.x},${cell.y}`;
    if (!cell.visible) {
      hiddenCount++;
      if (hidden.length < SAMPLE_LIMIT) hidden.push(at);
      continue;
    }
    visibleCount++;
    if (!Object.keys(cell.layers).length) {
      emptyCount++;
      if (empty.length < SAMPLE_LIMIT) empty.push(at);
      continue;
    }
    for (const [layer, item] of Object.entries(cell.layers)) {
      const prefab = item.prefab ?? '(unknown)';
      const key = `${layer}\u0000${prefab}`;
      let fact = facts.get(key);
      if (!fact) {
        fact = { layer, prefab, tiles: 0, entities: 0, at: [], ids: new Set() };
        facts.set(key, fact);
      }
      fact.tiles++;
      const entityId = item.id === undefined ? at : String(item.id);
      if (!fact.ids.has(entityId)) {
        fact.ids.add(entityId);
        fact.entities++;
      }
      const point = `${entityId}@${at}${item.connections === undefined ? '' : `:${item.connections}`}`;
      if (fact.at.length < 12) fact.at.push(point);
    }
  }
  const visibleCoordinates = new Set(cells.filter((cell) => cell.visible).map((cell) => `${cell.x},${cell.y}`));
  for (const item of matter) {
    const at = `${item.x},${item.y}`;
    if (!visibleCoordinates.has(at)) continue;
    let group = elementGroups.get(item.element);
    if (!group) {
      group = { element: item.element, cells: 0, massKg: 0, at: [] };
      elementGroups.set(item.element, group);
    }
    group.cells++;
    if (item.massKg !== undefined) group.massKg += item.massKg;
    if (group.at.length < 12) group.at.push(item.massKg === undefined ? at : `${at}@${Number(item.massKg.toPrecision(5))}`);
  }
  const ordered = [...facts.values()].map(({ ids: _ids, ...fact }) => fact)
    .sort((a, b) => a.layer.localeCompare(b.layer) || a.prefab.localeCompare(b.prefab));
  const orderedElements = [...elementGroups.values()].sort((a, b) => a.element.localeCompare(b.element));
  const data: {
    range: { world: number; x: number; y: number; width: number; height: number };
    legend: string;
    cells: number;
    visible: number;
    invisible: { count: number; sample: string[] };
    emptyVisible: { count: number; sample: string[] };
    facts: Omit<FactGroup, 'ids'>[];
    elements: MatterGroup[];
    omittedFacts: number;
    omittedLocations: number;
    omittedInvisibleCoordinates: number;
    omittedEmptyCoordinates: number;
    omittedElements: number;
    omittedMatterLocations: number;
  } = {
    range: { world: range.world, x: range.x, y: range.y, width: range.width, height: range.height },
    legend: '坐标为 x,y。facts.tiles 是图层占格数，entities 按 id 去重，at 为 id@坐标[:管线连接位] 采样，不同层同一 id 不重复计数。elements.massKg 为可见格该元素质量合计，at 为坐标@kg。仅含区域内可见事实，不推断区域用途。',
    cells: cells.length,
    visible: visibleCount,
    invisible: { count: hiddenCount, sample: hidden },
    emptyVisible: { count: emptyCount, sample: empty },
    facts: ordered,
    elements: orderedElements,
    omittedFacts: 0,
    omittedLocations: ordered.reduce((sum, item) => sum + item.tiles - item.at.length, 0),
    omittedInvisibleCoordinates: hiddenCount - hidden.length,
    omittedEmptyCoordinates: emptyCount - empty.length,
    omittedElements: 0,
    omittedMatterLocations: orderedElements.reduce((sum, item) => sum + item.cells - item.at.length, 0),
  };
  // 优先保留主体建筑的实际位置。线路密集时先缩减采样点，再省略尾部类别。
  const fit = () => JSON.stringify(data).length <= OUTPUT_BUDGET;
  const trim = (points:string[], limit:number) => points.splice(limit).length;
  for (const limit of [3,1,0]) {
    if (fit()) break;
    for (const fact of data.facts)
      data.omittedLocations += trim(fact.at, fact.layer==='Building' ? Math.max(1,limit) : limit);
    for (const element of data.elements) data.omittedMatterLocations += trim(element.at,limit);
    data.omittedInvisibleCoordinates += trim(data.invisible.sample,limit);
    data.omittedEmptyCoordinates += trim(data.emptyVisible.sample,limit);
  }
  if (!fit()) {
    let available = OUTPUT_BUDGET - JSON.stringify({...data,facts:[],elements:[]}).length - 24;
    data.facts = data.facts.filter(row=>{
      const size=JSON.stringify(row).length+1;
      if(size<=available){ available-=size; return true; }
      data.omittedFacts++;
      data.omittedLocations+=row.at.length;
      return false;
    });
    data.elements = data.elements.filter(row=>{
      const size=JSON.stringify(row).length+1;
      if(size<=available){ available-=size; return true; }
      data.omittedElements++;
      data.omittedMatterLocations+=row.at.length;
      return false;
    });
  }
  return data;
}

/** Create an absolute range string for integer coordinates in the active world. */
function makeRange(args: Record<string, unknown>, scope: MapRangeScope, world: number): string {
  const coordinates = [args.x1, args.y1, args.x2, args.y2];
  if (coordinates.some((value) => !Number.isInteger(value) || (value as number) < 0 || (value as number) > MAX_COORDINATE))
    throw new Error('坐标必须是 0 到 65535 的整数');
  const [x1, y1, x2, y2] = coordinates as number[];
  const parsed = parseRange(`ONI1[${scope.saveId}/${world}/${x1},${y1}:${x2},${y2}]`);
  return `ONI1[${parsed.saveId}/${parsed.world}/${x1},${y1}:${x2},${y2}]`;
}

/** Inspect actual visible layers in a validated range, or generate a range string. */
export async function rangeResult(
  args: Record<string, unknown>,
  transport: Pick<OniTransport, 'call'>,
  signal: AbortSignal,
  scope: MapRangeScope,
): Promise<{ ok: boolean; data: unknown }> {
  try {
    if (args.op !== 'inspect' && args.op !== 'make' && args.op !== 'overview')
      throw new Error('op 必须是 inspect、overview 或 make');
    const allowed = args.op === 'overview' ? ['op','range','offset']
      : args.op === 'inspect' ? ['op','range'] : ['op','x1','y1','x2','y2'];
    if (Object.keys(args).some(key=>!allowed.includes(key))) throw new Error('区域参数含有未知字段。');
    const range = args.op === 'make' ? undefined : parseRange(args.range as string);
    if (typeof scope.saveId !== 'string' || !/^[0-9a-f]{32}$/.test(scope.saveId) || typeof scope.session !== 'string' || !scope.session)
      throw new Error('任务存档范围无效');
    if (range && range.saveId !== scope.saveId) throw new Error('范围不属于当前存档');
    if (args.op === 'overview' && range) {
      if (range.width * range.height > 256) throw new Error('诊断最多 256 格，请缩小选区或先用 inspect 查占地');
      if (args.offset !== undefined && !Number.isSafeInteger(args.offset)) throw new Error('offset 必须是整数');
      return { ok: true, data: await readMapOverview(range, scope, transport, signal, args.offset as number | undefined) };
    }
    const activeMap = await verifyScope(transport, signal, scope, range?.world);
    const code = args.op==='make' ? makeRange(args,scope,activeMap.world) : undefined;
    const area = range ?? parseRange(code!);
    if (area.x + area.width > activeMap.width || area.y + area.height > activeMap.height)
      throw new Error('范围超出当前世界地图边界');
    const all: MapCell[] = [];
    const matter: CellMatter[] = [];
    for (let y = area.y; y < area.y + area.height; y += PAGE_EDGE) {
      const height = Math.min(PAGE_EDGE, area.y + area.height - y);
      for (let x = area.x; x < area.x + area.width; x += PAGE_EDGE) {
        signal.throwIfAborted();
        const width = Math.min(PAGE_EDGE, area.x + area.width - x);
        const reply = await transport.call('oni_query', {
          queries: [{ group: 'layers', x, y, width, height }, { group: 'cells', x, y, width, height }],
        }, signal);
        if (!reply.ok) throw new Error('无法读取区域图层');
        const rows = queryRows(reply.data);
        const result = groupData(rows, 'layers');
        const cellResult = groupData(rows, 'cells');
        if (!Array.isArray(result.items) || result.items.length !== width * height ||
            !Array.isArray(cellResult.items) || cellResult.items.length !== width * height)
          throw new Error('网格分页数据不完整');
        for (let index = 0; index < result.items.length; index++) {
          const rawCell = result.items[index];
          const cell = parseCell(rawCell);
          if (cell.world !== area.world || cell.x < x || cell.x >= x + width || cell.y < y || cell.y >= y + height)
            throw new Error('图层分页包含范围外坐标');
          const rawMatter = cellResult.items[index];
          if (!rawMatter || typeof rawMatter !== 'object' || Array.isArray(rawMatter)) throw new Error('物质分页格式无效');
          const sample = rawMatter as Record<string, unknown>;
          if (sample.x !== cell.x || sample.y !== cell.y || sample.world !== cell.world || sample.visible !== cell.visible)
            throw new Error('图层与物质分页不匹配');
          if (cell.visible) {
            if (typeof sample.element !== 'string' ||
                (sample.massKg !== undefined && (typeof sample.massKg !== 'number' || !Number.isFinite(sample.massKg))))
              throw new Error('可见格物质数据无效');
            matter.push({ x: cell.x, y: cell.y, element: sample.element,
              ...(typeof sample.massKg === 'number' ? { massKg: sample.massKg } : {}) });
          }
          all.push(cell);
        }
      }
    }
    const positions = new Set(all.map((cell) => `${cell.x},${cell.y}`));
    if (positions.size !== area.width * area.height) throw new Error('图层分页存在重复或缺失坐标');
    await verifyScope(transport, signal, scope, area.world);
    if (code) {
      if (all.some(cell=>!cell.visible)) throw new Error('区域中有尚未揭示的格子，无法在游戏中定位。');
      return {ok:true,data:code};
    }
    const data = compactFacts(area, all, matter);
    if (JSON.stringify(data).length > OUTPUT_BUDGET) throw new Error('区域摘要超过输出长度限制');
    return { ok: true, data };
  } catch (error) {
    signal.throwIfAborted();
    return { ok: false, data: error instanceof Error ? error.message : 'Map range request failed' };
  }
}
