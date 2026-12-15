/** Normal game actions emitted by one planned route. */
export type RouteAction = { action: 'build' | 'connect'; args: Record<string, unknown> };

/** One cell from the native layers query. */
export interface RouteCell {
  x: number;
  y: number;
  world: number;
  visible: boolean;
  layers: Record<string, { prefab: string; id: number; connections?: number; plannedConnections?: number }>;
}

/** Input format used by colony_shift before world is attached to each action. */
export interface RouteInput {
  op: 'build' | 'connect';
  prefab: string;
  points: number[][];
  materials?: string[];
  /** 沿展开路径从 0 计数，仅保留此格到下一格的断口。 */
  cutAfter?: number;
}

/** A single-cell layers query; layers queries intentionally omit world. */
export interface RouteLayerQuery {
  group: 'layers';
  x: number;
  y: number;
}

/** Deduplicated cell reads plus each ordered neighboring pair's query indexes. */
export interface RouteQueryPlan {
  queries: RouteLayerQuery[];
  segments: Array<{ from: number; to: number }>;
  batches: RouteLayerQuery[][];
}

const MAX_ROUTE_CELLS = 64;
const MAX_QUERY_CELLS = 256;
const QUERY_BATCH_SIZE = 16;
const DIRECTIONS = { left: 1, right: 2, up: 4, down: 8 } as const;

/** Prefabs that use ordinary single-cell utility layers. Bridges and special endpoints are excluded. */
const PREFAB_LAYER: Readonly<Record<string, string>> = {
  Wire: 'Wire',
  WireRefined: 'Wire',
  HighWattageWire: 'Wire',
  WireRefinedHighWattage: 'Wire',
  GasConduit: 'GasConduit',
  InsulatedGasConduit: 'GasConduit',
  GasConduitRadiant: 'GasConduit',
  LiquidConduit: 'LiquidConduit',
  InsulatedLiquidConduit: 'LiquidConduit',
  LiquidConduitRadiant: 'LiquidConduit',
  LogicWire: 'LogicWire',
  LogicRibbon: 'LogicWire',
  SolidConduit: 'SolidConduit',
};

/** 单格管线需要显式指定拓扑，不按距离吸附旁路。 */
export function isUtility(prefab: unknown): prefab is string {
  return typeof prefab === 'string' && Object.hasOwn(PREFAB_LAYER, prefab);
}

type Point = { x: number; y: number };
type ParsedRoute = { points: Point[]; cells: Point[]; pairs: Array<[Point, Point]> };

/** Expand normal build or connect operations along a bounded orthogonal polyline. */
export function expandRoute(input: RouteInput, world: number, layers: RouteCell[]): RouteAction[] {
  const route = parseRoute(input.points);
  const layerName = PREFAB_LAYER[input.prefab];
  if (!isUtility(input.prefab)) throw new Error(`Unsupported utility prefab: ${input.prefab}`);
  if (!Number.isInteger(world) || world < 0) throw new Error('world must be a nonnegative integer');
  if (!Array.isArray(layers)) throw new Error('layers must be an array of native map cells');

  const byPosition = new Map<string, RouteCell>();
  for (const cell of layers) {
    if (!isPoint(cell) || !Number.isInteger(cell.world) || typeof cell.visible !== 'boolean' || !cell.layers || typeof cell.layers !== 'object')
      throw new Error('Malformed layers cell');
    const key = keyOf(cell);
    if (byPosition.has(key)) throw new Error(`Duplicate layers result at ${key}`);
    for (const [layer, value] of Object.entries(cell.layers)) {
      if (!layer || !value || typeof value.prefab !== 'string' || !value.prefab || !Number.isInteger(value.id) ||
          [value.connections,value.plannedConnections].some(mask=>mask!==undefined &&
            (!Number.isInteger(mask)||mask<0||mask>15)))
        throw new Error(`Malformed native layer entry at ${key}`);
    }
    byPosition.set(key, cell);
  }

  const observed = new Map<string, RouteCell>();
  for (const point of route.cells) {
    const key = keyOf(point);
    if (observed.has(key)) continue;
    const cell = byPosition.get(key);
    if (!cell) throw new Error(`Missing layers result at ${key}`);
    if (!cell.visible) throw new Error(`Route crosses a hidden or unknown cell at ${key}`);
    if (cell.world !== world) throw new Error(`Route crosses another world at ${key}`);
    observed.set(key, cell);
  }

  const actions: RouteAction[] = [];
  const cut = input.cutAfter;
  if (cut !== undefined && (input.op !== 'build' || !Number.isInteger(cut) || cut < 0 ||
      cut >= route.pairs.length || new Set(route.cells.map(keyOf)).size !== route.cells.length))
    throw Error('cutAfter 必须指向无重复格路径中的一条边，首边为 0。');
  if (input.op === 'build') {
    const materials = validateMaterials(input.materials);
    const seenCells = new Set<string>();
    for (const point of route.cells) {
      const pointKey = keyOf(point);
      if (seenCells.has(pointKey)) continue;
      seenCells.add(pointKey);
      const existing = observed.get(pointKey)!.layers[layerName];
      if (existing && [input.prefab, `${input.prefab}UnderConstruction`].includes(existing.prefab)) continue;
      if (existing) throw new Error(`Layer conflict at ${pointKey}: ${existing.prefab} occupies ${layerName}`);
      const args: Record<string, unknown> = { world, x: point.x, y: point.y, prefab: input.prefab };
      if (materials !== undefined) args.materials = materials;
      actions.push({ action: 'build', args });
    }
    // 只由后建的一端设置双向连接。已有管段不会被整段覆写。
    const index = new Map(actions.map((a,i)=>[a.args.x+','+a.args.y,i]));
    for (const action of actions) action.args.connections = 0;
    for (const [i,[a,b]] of route.pairs.entries()) {
      const left = index.get(keyOf(a)) ?? -1;
      const right = index.get(keyOf(b)) ?? -1;
      const [ab,ba] = connectionMasks(a,b);
      if (left < 0 && right < 0) {
        const from = plannedMask(observed.get(keyOf(a))!.layers[layerName]!) ?? 0;
        const to = plannedMask(observed.get(keyOf(b))!.layers[layerName]!) ?? 0;
        // 两端均为已有段时保留原来的隔离；有意串联用 connect。
        if (i === cut && ((from & ab) || (to & ba))) throw Error('断口已接通，请先明确剪断既有边。');
        continue;
      }
      if (i === cut) continue;
      const args = actions[Math.max(left,right)].args;
      args.connections = Number(args.connections) | (left > right ? ab : ba);
    }
  } else if (input.op === 'connect') {
    if (input.materials !== undefined) throw new Error('materials is only valid for build routes');
    const seenPairs = new Set<string>();
    for (const [a, b] of route.pairs) {
      const ak = keyOf(a), bk = keyOf(b);
      const pairKey = ak < bk ? `${ak}|${bk}` : `${bk}|${ak}`;
      if (seenPairs.has(pairKey)) continue;
      seenPairs.add(pairKey);
      const first = observed.get(ak)!.layers[layerName];
      const second = observed.get(bk)!.layers[layerName];
      if (!first || !second || ![first,second].every(s=>s.prefab===input.prefab || s.prefab===input.prefab+'UnderConstruction'))
        throw new Error(`Connect requires planned or completed ${input.prefab} on both cells ${ak} and ${bk}`);
      const [aMask, bMask] = connectionMasks(a, b);
      if (((plannedMask(first) ?? 0) & aMask) !== 0 && ((plannedMask(second) ?? 0) & bMask) !== 0) continue;
      actions.push({
        action: 'connect',
        args: { world, x: a.x, y: a.y, x2: b.x, y2: b.y, layer: layerName, connected: true },
      });
    }
  } else {
    throw new Error(`Unsupported route operation: ${String((input as RouteInput).op)}`);
  }
  return actions;
}

/** Return deduplicated layers reads and retain the mapping of each neighboring route pair. */
export function routeQueries(points: number[][]): RouteQueryPlan {
  const route = parseRoute(points);
  const queries: RouteLayerQuery[] = [];
  const indexByCell = new Map<string, number>();
  for (const point of route.cells) {
    const key = keyOf(point);
    if (indexByCell.has(key)) continue;
    indexByCell.set(key, queries.length);
    queries.push({ group: 'layers', x: point.x, y: point.y });
  }
  const segments = route.pairs.map(([from, to]) => ({ from: indexByCell.get(keyOf(from))!, to: indexByCell.get(keyOf(to))! }));
  if (queries.length > MAX_QUERY_CELLS) throw new Error(`Route queries exceed ${MAX_QUERY_CELLS} cells`);
  const batches: RouteLayerQuery[][] = [];
  for (let offset = 0; offset < queries.length; offset += QUERY_BATCH_SIZE)
    batches.push(queries.slice(offset, offset + QUERY_BATCH_SIZE));
  return { queries, segments, batches };
}

/** Validate points and expand each straight segment into inclusive cells and adjacent pairs. */
function parseRoute(rawPoints: number[][]): ParsedRoute {
  if (!Array.isArray(rawPoints) || rawPoints.length < 2) throw new Error('A route needs at least two points');
  const points = rawPoints.map((raw, index) => {
    if (!Array.isArray(raw) || raw.length !== 2 || !raw.every((value) => Number.isInteger(value) && value >= 0))
      throw new Error(`Invalid route point at index ${index}`);
    return { x: raw[0], y: raw[1] };
  });
  const cells: Point[] = [];
  const pairs: Array<[Point, Point]> = [];
  for (let index = 0; index < points.length - 1; index++) {
    const from = points[index];
    const to = points[index + 1];
    const dx = to.x - from.x, dy = to.y - from.y;
    if ((dx !== 0 && dy !== 0) || (dx === 0 && dy === 0))
      throw new Error('Each route segment must be a nonempty horizontal or vertical line');
    const distance = Math.abs(dx) + Math.abs(dy);
    if (index === 0) cells.push(from);
    const sx = Math.sign(dx), sy = Math.sign(dy);
    for (let offset = 1; offset <= distance; offset++) {
      const next = { x: from.x + sx * offset, y: from.y + sy * offset };
      pairs.push([cells[cells.length - 1], next]);
      cells.push(next);
      if (cells.length > MAX_ROUTE_CELLS) throw new Error(`Route exceeds ${MAX_ROUTE_CELLS} cells`);
    }
  }
  return { points, cells, pairs };
}

/** Validate explicit construction material choices without editing them. */
function validateMaterials(materials: string[] | undefined): string[] | undefined {
  if (materials === undefined) return undefined;
  if (!Array.isArray(materials) || materials.length === 0 || materials.some((item) => typeof item !== 'string' || !item.trim()))
    throw new Error('materials must be a nonempty array of material IDs');
  if (new Set(materials).size !== materials.length) throw new Error('materials cannot contain duplicates');
  return [...materials];
}

/** Select the opposing native connection bits for an adjacent cell pair. */
export function connectionMasks(a: Point, b: Point): [number, number] {
  if (b.x === a.x + 1 && b.y === a.y) return [DIRECTIONS.right, DIRECTIONS.left];
  if (b.x === a.x - 1 && b.y === a.y) return [DIRECTIONS.left, DIRECTIONS.right];
  if (b.y === a.y + 1 && b.x === a.x) return [DIRECTIONS.up, DIRECTIONS.down];
  if (b.y === a.y - 1 && b.x === a.x) return [DIRECTIONS.down, DIRECTIONS.up];
  throw new Error('Route segment contains nonadjacent cells');
}

/** Check a layers cell's coordinate pair. */
function isPoint(value: RouteCell): value is RouteCell {
  return !!value && Number.isInteger(value.x) && value.x >= 0 && Number.isInteger(value.y) && value.y >= 0;
}

/** Stable key for an integer cell coordinate. */
function keyOf(point: Point): string {
  return `${point.x},${point.y}`;
}

/* 成品邻接在建段时，物理通路要等竣工；施工验收读取包含工地的掩码。 */
function plannedMask(part: RouteCell['layers'][string]) {
  return part.plannedConnections ?? part.connections;
}

/** 核对路径中每一对相向连接位，含有意保留的断口。不假设原有线段已连通。 */
export function verifyRoute(route: Omit<RouteInput,'op'> & {world:number}, plan:RouteQueryPlan, cells:RouteCell[]) {
  const masks=plan.queries.map(({x,y},i)=>{
    const item=cells[i];
    if (!item?.visible || item.world!==route.world || item.x!==x || item.y!==y) return null;
    const part=item.layers?.[PREFAB_LAYER[route.prefab]];
    if (!part || ![route.prefab,route.prefab+'UnderConstruction'].includes(part.prefab)) return null;
    return plannedMask(part) ?? null;
  });
  const mismatches:number[]=[];
  for(const [i,{from,to}] of plan.segments.entries()){
    const [a,b]=connectionMasks(plan.queries[from],plan.queries[to]);
    const u=masks[from],v=masks[to], expected=i!==route.cutAfter;
    if(u===null || v===null || Boolean(u&a)!==expected || Boolean(v&b)!==expected) mismatches.push(i);
  }
  return {masks,cutAfter:route.cutAfter,mismatches,verified:!mismatches.length};
}
