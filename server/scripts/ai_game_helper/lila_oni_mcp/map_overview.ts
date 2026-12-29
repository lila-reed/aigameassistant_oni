import type { OniTransport } from './transport.js';
import type { MapRangeScope, ParsedRange } from './map_range.js';

type Obj = Record<string, unknown>;
type Reader = Pick<OniTransport, 'call'>;
type Layer = {
  name: string;
  prefab: string;
  id: number;
  complete?: boolean;
  orientation?: string;
  connections?: number;
  planned?: number;
};
type Cell = {
  x: number;
  y: number;
  visible: boolean;
  element?: string;
  kg?: number;
  kelvin?: number;
  exposed?: boolean;
  layers: Layer[];
  pipes: unknown[][];
};
type Device = { at: number; id: number; prefab: string; state: unknown[] };
// Leave headroom within agent.ts MAX_RESULT for the response wrapper.
const BUDGET = 10400;
const MACHINES = new Set(['Electrolyzer', 'GasPump', 'LiquidPump']);
const SETTING_DEVICES = new Set([
  'GasValve',
  'LiquidValve',
  'LogicTemperatureSensor',
  'LogicPressureSensorGas',
  'LogicPressureSensorLiquid',
  'LogicCritterCountSensor',
  'LogicSwitch',
]);
const STOCK_DEVICES = new Set(['SolidConduitInbox', 'CreatureFeeder', 'StorageLockerSmart', 'Refrigerator']);
// Only these fixed internal names may enter the model-facing summary.
const SAFE_STOCK_TAGS = new Set([
  'Sucrose', 'Sugar', 'Grain', 'MealLice', 'Mushroom', 'Meat', 'FishMeat',
  'Egg', 'Seeds', 'Organic', 'RawMineral', 'MetalOre', 'RefinedMetal',
  'Creature', 'Baby', 'Ice', 'Water', 'Sand', 'Coal', 'Dirt', 'Snow', 'CrushedIce',
  'FriesCarrot', 'CookedEgg', 'HardSkinBerry', 'Carrot', 'Nori', 'FishFeeder', 'Phosphorite',
]);
function stockState(r: Obj): unknown[] {
  if (!Array.isArray(r.acceptedTags)) throw Error('储存筛选数据无效');
  const tags = [...new Set(r.acceptedTags.filter((v): v is string => typeof v === 'string'))];
  const known = tags.filter((v) => SAFE_STOCK_TAGS.has(v)).sort();
  return [
    optional(r.amountStoredKg, number),
    optional(r.capacityKg, number),
    r.acceptedTags.length,
    known.slice(0, 4),
    r.acceptedTags.length - Math.min(known.length, 4),
  ];
}
const DEVICE_LAYERS = new Set(['Building', 'AttachableBuilding', 'FoundationTile', 'LogicGate']);
function object(v: unknown): Obj {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw Error('区域数据格式无效');
  return v as Obj;
}
function identifier(v: unknown): string {
  if (typeof v !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(v)) throw Error('区域标识无效');
  return v;
}
function integer(v: unknown): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v)) throw Error('区域整数无效');
  return v;
}
function number(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw Error('区域数值无效');
  return Number(v.toPrecision(6));
}
function bool(v: unknown): boolean {
  if (typeof v !== 'boolean') throw Error('区域状态无效');
  return v;
}
function optional(v: unknown, fn: (v: unknown) => unknown): unknown {
  return v == null ? null : fn(v);
}
function deviceState(prefab: string, r: Obj): unknown[] {
  if (prefab === 'GasValve' || prefab === 'LiquidValve') {
    return [optional(r.desiredFlowKgPerSecond, number), optional(r.currentFlowKgPerSecond, number)];
  }
  if (prefab === 'LogicSwitch') return [optional(r.signalGreen, bool)];
  const above = optional(r.activateAboveThreshold, bool);
  const green = optional(r.outputGreen, bool);
  if (prefab === 'LogicCritterCountSensor') {
    return [
      optional(r.currentCount, integer),
      optional(r.thresholdCount, integer),
      above,
      optional(r.countCritters, bool),
      optional(r.countEggs, bool),
      optional(r.inRoom, bool),
      green,
    ];
  }
  if (prefab === 'LogicTemperatureSensor') {
    return [optional(r.sampleMeanKelvin, number), optional(r.thresholdKelvin, number), above, green];
  }
  return [optional(r.sampleMeanKg, number), optional(r.thresholdKg, number), above, green];
}
async function query(t: Reader, queries: Obj[], signal?: AbortSignal): Promise<Obj[]> {
  signal?.throwIfAborted();
  const reply = await t.call('oni_query', { queries }, signal);
  signal?.throwIfAborted();
  if (!reply.ok) throw Error('区域只读查询失败');
  const rows = object(reply.data).results;
  if (!Array.isArray(rows) || rows.length !== queries.length) throw Error('区域查询结果不完整');
  return rows.map((row, i) => {
    const r = object(row);
    if (r.group !== queries[i]!.group || r.error) throw Error('区域查询分组不匹配');
    return object(r.data);
  });
}
async function verify(t: Reader, scope: MapRangeScope, range: ParsedRange, signal?: AbortSignal) {
  const [d, s] = await query(t, [{ group: 'difficulty' }, { group: 'status' }], signal);
  if (
    !d ||
    !s ||
    d.saveId !== scope.saveId ||
    d.session !== scope.session ||
    s.activeWorld !== range.world ||
    (scope.timeline && scope.timeline.world !== range.world) ||
    s.paused !== true ||
    s.pauseLocked !== false
  )
    throw Error('存档、世界或暂停状态不匹配');
  const width = integer(s.width),
    height = integer(s.height);
  number(s.timeSeconds);
  if (width <= 0 || height <= 0 || range.x + range.width > width || range.y + range.height > height)
    throw Error('区域超出地图边界');
  // Compare the original clock without rounding.
  return { width, height, timeSeconds: s.timeSeconds as number };
}
function nativeItems(data: Obj, x: number, y: number, w: number, h: number, world: number): Obj[] {
  if (!Array.isArray(data.items) || data.items.length !== w * h) throw Error('区域网格不完整');
  return data.items.map((value, i) => {
    const c = object(value);
    if (c.x !== x + (i % w) || c.y !== y + Math.floor(i / w) || c.world !== world || typeof c.visible !== 'boolean')
      throw Error('区域网格坐标不匹配');
    return c;
  });
}
function parseLayers(value: unknown): Layer[] {
  return Object.entries(object(value))
    .filter(([key]) => !['Pickupables', 'Minion', 'Mover'].includes(key))
    .map(([key, v]) => {
      const a = object(v);
      return {
        name: identifier(key),
        prefab: identifier(a.prefab),
        id: integer(a.id),
        ...(a.complete === undefined ? {} : { complete: bool(a.complete) }),
        ...(a.orientation === undefined ? {} : { orientation: identifier(a.orientation) }),
        ...(a.connections === undefined ? {} : { connections: integer(a.connections) }),
        ...(a.plannedConnections === undefined ? {} : { planned: integer(a.plannedConnections) }),
      };
    });
}
function parsePipes(value: unknown): unknown[][] {
  const pipes = object(value),
    out: unknown[][] = [];
  for (const medium of ['gas', 'liquid', 'solid']) {
    if (pipes[medium] == null) continue;
    const p = object(pipes[medium]);
    const flow = p.flow == null ? null : object(p.flow);
    out.push([
      medium,
      optional(p.element, identifier),
      optional(p.massKg, number),
      optional(p.temperatureK, number),
      ...(flow
        ? [
            optional(flow.permittedOutputs, integer),
            flow.lastTransfer == null
              ? null
              : (() => {
                  const t = object(flow.lastTransfer);
                  return [
                    optional(t.direction, integer),
                    optional(t.element, identifier),
                    optional(t.massKg, number),
                  ];
                })(),
          ]
        : []),
    ]);
  }
  if (pipes.logic != null) {
    const p = object(pipes.logic);
    out.push(['logic', optional(p.prefab, identifier), optional(p.signal, integer), optional(p.initialized, bool)]);
  }
  return out;
}
type OverviewGroup = {
  prefab: string;
  layer: string;
  complete: boolean | null;
  orientation?: string;
  at: number[][];
};
const aliasOf: Readonly<Record<string, string>> = {
  FoundationTile: 'Building',
  LadderTile: 'Building',
  GasConduitTile: 'GasConduit',
  LiquidConduitTile: 'LiquidConduit',
  SolidConduitTile: 'SolidConduit',
  WireTile: 'Wire',
  LogicWireTile: 'LogicWire',
};

function encode(
  cells: Cell[],
  devices: Device[],
  range: ParsedRange,
  start: number,
  end: number,
  timeSeconds: number,
) {
  const layers = new Map<string, OverviewGroup>(),
    ids = new Map<number, number>();
  const matter = new Map<string, { element: string; at: number[][] }>(),
    pipes: unknown[][] = [],
    hidden: number[][] = [];
  const signals: unknown[][] = [],
    openToSpace: number[][] = [];
  const ref = (id: number) => {
    if (!ids.has(id)) ids.set(id, ids.size + 1);
    return ids.get(id)!;
  };
  // Assign references in row-major order across the full selection. An instance that
  // straddles the page boundary must retain its number on the continuation page.
  for (let i = 0; i < start; i++) for (const layer of cells[i]!.layers) ref(layer.id);
  for (let i = start; i < end; i++) {
    const c = cells[i]!,
      x = c.x - range.x,
      y = c.y - range.y;
    if (!c.visible) {
      hidden.push([x, y]);
      continue;
    }
    if (c.exposed) openToSpace.push([x, y]);
    if (c.element !== 'Vacuum') {
      const element = c.element!;
      let group = matter.get(element);
      if (!group) {
        group = { element, at: [] };
        matter.set(element, group);
      }
      group.at.push([x, y, c.kg!, c.kelvin!]);
    }
    for (const a of c.layers) {
      const alias = aliasOf[a.name];
      if (
        alias &&
        c.layers.some(
          (b) =>
            b.name === alias &&
            b.id === a.id &&
            b.prefab === a.prefab &&
            b.complete === a.complete &&
            b.connections === a.connections &&
            b.planned === a.planned &&
            b.orientation === a.orientation,
        )
      )
        continue;
      const key = [a.prefab, a.name, a.complete, a.orientation].join('/');
      let g = layers.get(key);
      if (!g) {
        g = { prefab: a.prefab, layer: a.name, complete: a.complete ?? null, at: [] };
        if (a.orientation) g.orientation = a.orientation;
        layers.set(key, g);
      }
      const pos = [x, y, ref(a.id)];
      if (a.connections !== undefined || a.planned !== undefined) pos.push(a.connections ?? -1);
      if (a.planned !== undefined) pos.push(a.planned);
      g.at.push(pos);
    }
    for (const p of c.pipes) {
      if (p[0] === 'logic') signals.push([x, y, p[2], p[3] === null ? null : Number(p[3])]);
      else pipes.push([x, y, ...p]);
    }
  }
  return {
    origin: [range.x, range.y],
    size: [range.width, range.height],
    world: range.world,
    timeSeconds,
    page: [start, end, cells.length],
    nextOffset: end < cells.length ? end : null,
    legend:
      '相对 origin 右上为正。matter.at=[x,y,kg,K]，省略真空。openToSpace 为暴露格。layers.at=[x,y,区内实例号,连接位?,计划位?]，重复辅助层折叠。位左1右2上4下8。pipes=[x,y,介质,元素,kg,K,流出位?,上次转移?]，无时间戳。signals=[x,y,信号,初始化0/1]。devices=[x,y,区内实例号,类型,状态]，机器=[active,operational]，压力探头=[均值kg,阈值kg,高于触发,输出绿]，反向含等号。温度探头同序用K。普通气液阀=[目标,当前限流]kg/s，需操作后生效，非实测流量。小动物计数=[当前数,阈值,高于触发,数动物,数蛋,在房间内,输出绿]，手动信号开关=[开]。储存=[已存kg,可调上限kg或null,接受标签总数,最多4个已知标签,未列出数]。空值或连接位 -1 为未知。page=[起格,止格不含,总格数]。按行从左下向右，设备状态只列于首格。续页重读，时钟或布局改变须重查。单帧不能证明流量。',
    matter: [...matter.values()],
    hidden,
    layers: [...layers.values()],
    pipes,
    signals,
    openToSpace,
    devices: devices
      .filter((d) => d.at >= start && d.at < end)
      .map((d) => [cells[d.at]!.x - range.x, cells[d.at]!.y - range.y, ref(d.id), d.prefab, d.state]),
  };
}

/** Read a paused, task-bound region using only native read-only queries. Offset is a row-major cell index. */
export async function readMapOverview(
  range: ParsedRange,
  scope: MapRangeScope,
  transport: Reader,
  signal?: AbortSignal,
  offset = 0,
) {
  const { x, y, width, height, world } = range;
  if (
    !/^[0-9a-f]{32}$/.test(scope.saveId) ||
    !scope.session ||
    range.saveId !== scope.saveId ||
    ![x, y, width, height, world, offset].every(Number.isSafeInteger) ||
    x < 0 ||
    y < 0 ||
    width < 1 ||
    height < 1 ||
    world < 0 ||
    world > 65535 ||
    width * height > 256 ||
    offset < 0 ||
    offset >= width * height
  )
    throw Error('区域或任务范围无效');
  const stamp = await verify(transport, scope, range, signal);
  const check = async () => {
    const now = await verify(transport, scope, range, signal);
    if (now.timeSeconds !== stamp.timeSeconds || now.width !== stamp.width || now.height !== stamp.height)
      throw Error('采样时钟或地图已变化');
  };
  const cells: Cell[] = Array(width * height);
  for (let dy = 0; dy < height; dy += 16)
    for (let dx = 0; dx < width; dx += 16) {
      await check();
      const w = Math.min(16, width - dx),
        h = Math.min(16, height - dy);
      const rect = { x: x + dx, y: y + dy, width: w, height: h };
      const data = await query(
        transport,
        ['cells', 'layers', 'pipes'].map((group) => ({
          group,
          ...rect,
          ...(group === 'pipes' ? { flow: true } : group === 'cells' ? { backwall: true } : {}),
        })),
        signal,
      );
      const lists = data.map((d) => nativeItems(d, rect.x, rect.y, w, h, world));
      for (let i = 0; i < w * h; i++) {
        const [m, l, p] = lists.map((list) => list[i]!);
        if (m!.visible !== l!.visible || m!.visible !== p!.visible) throw Error('区域可见性不一致');
        const c: Cell = { x: integer(m!.x), y: integer(m!.y), visible: bool(m!.visible), layers: [], pipes: [] };
        if (c.visible) {
          c.exposed = bool(m!.openToSpace);
          c.element = identifier(m!.element);
          c.kg = number(m!.massKg);
          c.kelvin = number(m!.temperatureK);
          c.layers = parseLayers(l!.layers);
          c.pipes = parsePipes(p!.pipes);
        }
        cells[(dy + Math.floor(i / w)) * width + dx + (i % w)] = c;
      }
    }
  await check();
  const candidates = new Map<number, { at: number; layer: Layer }>();
  cells.forEach((c, at) => {
    for (const layer of c.layers)
      if (
        DEVICE_LAYERS.has(layer.name) &&
        layer.complete !== false &&
      (MACHINES.has(layer.prefab) || SETTING_DEVICES.has(layer.prefab) || STOCK_DEVICES.has(layer.prefab)) &&
        !candidates.has(layer.id)
      )
        candidates.set(layer.id, { at, layer });
  });
  const devices: Device[] = [];
  const entries = [...candidates.values()];
  for (let n = 0; n < entries.length; n += 16) {
    await check();
    const batch = entries.slice(n, n + 16);
    const rows = await query(
      transport,
      batch.map(({ at, layer }) => ({
        group: STOCK_DEVICES.has(layer.prefab) ? 'stock_settings' : SETTING_DEVICES.has(layer.prefab) ? 'device_settings' : 'machine',
        world,
        x: cells[at]!.x,
        y: cells[at]!.y,
        layer: layer.name,
      })),
      signal,
    );
    rows.forEach((r, i) => {
      const { at, layer } = batch[i]!,
        c = cells[at]!;
      if (r.world !== world || r.x !== c.x || r.y !== c.y) throw Error('设备坐标不匹配');
      if (STOCK_DEVICES.has(layer.prefab)) {
        if (r.id !== layer.id || r.prefab !== layer.prefab || r.layer !== layer.name)
          throw Error('储存设备实例不匹配');
        devices.push({ at, id: layer.id, prefab: layer.prefab, state: stockState(r) });
      } else if (SETTING_DEVICES.has(layer.prefab)) {
        if (r.id !== layer.id || r.prefab !== layer.prefab) throw Error('设置设备实例不匹配');
        devices.push({ at, id: layer.id, prefab: layer.prefab, state: deviceState(layer.prefab, r) });
      } else {
        if (r.found !== true || r.prefabId !== layer.prefab) throw Error('机器实例不匹配');
        devices.push({
          at,
          id: layer.id,
          prefab: layer.prefab,
          state: [optional(r.active, bool), optional(r.operational, bool)],
        });
      }
    });
  }
  await check();
  const pack = (end: number) => encode(cells, devices, range, offset, end, stamp.timeSeconds);
  const result = pack(cells.length);
  if (JSON.stringify(result).length <= BUDGET) return result;
  let low = offset,
    high = cells.length;
  while (high - low > 1) {
    const mid = (high + low) >>> 1;
    if (JSON.stringify(pack(mid)).length <= BUDGET) low = mid;
    else high = mid;
  }
  if (low === offset) throw Error('单格摘要超过长度限制');
  return pack(low);
}

