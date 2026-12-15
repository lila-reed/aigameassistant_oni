/** 调查地图坐标。 */
export interface GridPoint {
  x: number;
  y: number;
}

/** survey 返回的紧凑地形，rows 按 y 从高到低排列，行首包含 y。 */
export interface SurveyGrid {
  world: number;
  leftX: number;
  rightX: number;
  rows: string[];
  origin: GridPoint;
  buildings: Record<string, string>;
}

type Cell = { glyph: string; known: boolean };
type QueueItem = { key: string; score: number };

const DIRECTIONS: GridPoint[] = [
  { x: 1, y: 0 },
  { x: -1, y: 0 },
  { x: 0, y: 1 },
  { x: 0, y: -1 },
];
const HARD = new Set(['#', 'R', 'C', '=']);
const ROCK = new Set(['#', 'R', 'C', '+']);
const BLOCKED = new Set(['?', '!', '~', 'S']);

/** 在已调查边界内按四邻域搜索低代价建议路径。结果仅供候选规划，不代表游戏原生寻路。 */
export function findRoute(
  grid: SurveyGrid,
  request: {
    from: GridPoint;
    to: GridPoint;
    kind: 'walk' | 'ladder' | 'wire' | 'liquid' | 'gas';
    allowDig?: boolean;
    avoid?: GridPoint[];
    existing?: GridPoint[];
  },
): {
  found: boolean;
  reason?: string;
  path: GridPoint[];
  dig: GridPoint[];
  build: GridPoint[];
  cost: number;
  warnings: string[];
} {
  const rows = new Map<number, string>();
  for (const row of grid.rows) {
    const match = /^(\-?\d+) (.*)$/.exec(row);
    if (match) rows.set(Number(match[1]), match[2]);
  }
  const minY = rows.size ? Math.min(...rows.keys()) : 0;
  const maxY = rows.size ? Math.max(...rows.keys()) : -1;
  const inBounds = (p: GridPoint) => p.x >= grid.leftX && p.x <= grid.rightX && p.y >= minY && p.y <= maxY;
  const key = (p: GridPoint) => `${p.x},${p.y}`;
  const point = (k: string): GridPoint => {
    const [x, y] = k.split(',').map(Number);
    return { x, y };
  };
  const cell = (p: GridPoint): Cell => {
    const line = rows.get(p.y);
    const glyph = line?.[p.x - grid.leftX];
    return { glyph: glyph ?? '?', known: glyph !== undefined && glyph !== '?' };
  };
  const fail = (reason: string) => ({ found: false, reason, path: [], dig: [], build: [], cost: 0, warnings: [] });
  if (!inBounds(request.from) || !inBounds(request.to)) return fail('起点或终点超出已调查边界');
  const avoid = new Set((request.avoid ?? []).map(key));
  const existing = new Set((request.existing ?? []).map(key));
  const buildingAt = (p: GridPoint) => grid.buildings[key(p)] ?? '';
  const traversable = (p: GridPoint): { ok: boolean; dig: boolean; build: boolean; cost: number } => {
    if (!inBounds(p) || avoid.has(key(p))) return { ok: false, dig: false, build: false, cost: 0 };
    const c = cell(p),
      k = key(p),
      prefab = buildingAt(p).replace(/\*$/, '');
    if (!c.known || BLOCKED.has(c.glyph)) return { ok: false, dig: false, build: false, cost: 0 };
    if (request.kind === 'walk') {
      // 角色占当前格和头顶格，地面必须支撑，或当前位于梯子上。
      if ((prefab && prefab !== 'Ladder') || c.glyph === 'B' || c.glyph === '=')
        return { ok: false, dig: false, build: false, cost: 0 };
      const head = { x: p.x, y: p.y + 1 },
        floor = { x: p.x, y: p.y - 1 };
      const hc = cell(head),
        fc = cell(floor),
        floorPrefab = buildingAt(floor).replace(/\*$/, '');
      const digging = ROCK.has(c.glyph) || ROCK.has(hc.glyph);
      if (
        !hc.known ||
        avoid.has(key(head)) ||
        BLOCKED.has(hc.glyph) ||
        hc.glyph === 'B' ||
        hc.glyph === '=' ||
        (digging && (!request.allowDig || cell({ x: p.x, y: p.y + 2 }).glyph === 'S'))
      )
        return { ok: false, dig: false, build: false, cost: 0 };
      const supported = HARD.has(fc.glyph) || floorPrefab === 'Ladder' || c.glyph === 'H';
      if (!supported) return { ok: false, dig: false, build: false, cost: 0 };
      return { ok: true, dig: digging, build: false, cost: digging ? 8 : 1 };
    }
    if (request.kind === 'ladder') {
      if (p.x !== request.from.x || p.x !== request.to.x) return { ok: false, dig: false, build: false, cost: 0 };
      if (prefab === 'Ladder' || c.glyph === 'H') return { ok: true, dig: false, build: false, cost: 0.2 };
      if (
        c.glyph === 'B' ||
        c.glyph === '=' ||
        (ROCK.has(c.glyph) && (!request.allowDig || cell({ x: p.x, y: p.y + 1 }).glyph === 'S'))
      )
        return { ok: false, dig: false, build: false, cost: 0 };
      const dig = ROCK.has(c.glyph);
      return { ok: true, dig, build: true, cost: dig ? 8 : 3 };
    }
    // 管线和电线按独立层处理，可穿过建筑及固体，此处不判断具体层连接是否合法。
    if (existing.has(k)) return { ok: true, dig: false, build: false, cost: 0.2 };
    if (c.glyph === 'B' || c.glyph === '=' || HARD.has(c.glyph))
      return { ok: true, dig: false, build: !existing.has(k), cost: existing.has(k) ? 0.2 : 2 };
    if (c.glyph === '+')
      return request.allowDig
        ? { ok: true, dig: true, build: !existing.has(k), cost: 6 }
        : { ok: false, dig: false, build: false, cost: 0 };
    return { ok: true, dig: false, build: !existing.has(k), cost: existing.has(k) ? 0.2 : 2 };
  };
  if (request.kind === 'ladder' && request.from.x !== request.to.x) return fail('保守梯路仅支持同一列的连续垂直梯');
  if (!traversable(request.from).ok) return fail('调查范围内不存在满足约束的起点');
  const start = key(request.from),
    goal = key(request.to);
  const dist = new Map<string, number>([[start, 0]]),
    prev = new Map<string, string>(),
    open: QueueItem[] = [{ key: start, score: 0 }];
  while (open.length) {
    open.sort((a, b) => a.score - b.score);
    const current = open.shift()!;
    if (current.score !== dist.get(current.key)) continue;
    if (current.key === goal) break;
    const p = point(current.key);
    for (const d of DIRECTIONS) {
      const n = { x: p.x + d.x, y: p.y + d.y };
      if (request.kind === 'ladder' && n.x !== p.x) continue;
      if (
        request.kind === 'walk' &&
        d.x === 0 &&
        d.y !== 0 &&
        buildingAt(p).replace(/\*$/, '') !== 'Ladder' &&
        buildingAt(n).replace(/\*$/, '') !== 'Ladder' &&
        cell(p).glyph !== 'H' &&
        cell(n).glyph !== 'H'
      )
        continue;
      const test = traversable(n);
      if (!test.ok) continue;
      // 终点与中途格使用相同约束。
      const next = key(n),
        alt = current.score + test.cost;
      if (alt < (dist.get(next) ?? Infinity)) {
        dist.set(next, alt);
        prev.set(next, current.key);
        open.push({ key: next, score: alt });
      }
    }
  }
  if (!dist.has(goal)) return fail('调查范围内不存在满足约束的路径');
  const path: GridPoint[] = [];
  let cursor = goal;
  while (cursor !== start) {
    path.push(point(cursor));
    const parent = prev.get(cursor);
    if (!parent) return fail('路径重建失败');
    cursor = parent;
  }
  path.push({ ...request.from });
  path.reverse();
  const dig: GridPoint[] = [],
    build: GridPoint[] = [];
  for (const [index, p] of path.entries()) {
    const t = traversable(p);
    if (t.dig && ROCK.has(cell(p).glyph)) dig.push(p);
    if (t.dig && request.kind === 'walk' && ROCK.has(cell({ x: p.x, y: p.y + 1 }).glyph))
      dig.push({ x: p.x, y: p.y + 1 });
    if (index > 0 && t.build) build.push(p);
  }
  return {
    found: true,
    path,
    dig,
    build,
    cost: dist.get(goal)!,
    warnings: ['静态四邻域建议，不等同于游戏原生寻路，建造前需核验层、可建性及实时地形。'],
  };
}
