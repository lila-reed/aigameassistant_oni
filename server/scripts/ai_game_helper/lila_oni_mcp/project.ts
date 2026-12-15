import { z } from 'zod';

/** 主线程返回的可见地形剖面，行首为全局 y。 */
interface Terrain {
  /** 活动星球编号。 */
  world: number;
  /** 打印舱或首位复制人的位置。 */
  origin: { x: number; y: number };
  /** 每行第一列坐标。 */
  leftX: number;
  /** 顶行在前。 */
  rows: string[];
  /** 锚点对应建筑，星号表示在建。 */
  buildings: Record<string, string>;
  /** 最近自然资源。 */
  nearest?: { x: number; y: number; massKg: number };
}

/** 只读的施工备选。每个坐标均来自真实已探索地形。 */
interface Option {
  /** 建筑锚点。 */
  x: number;
  /** 建筑底部高度。 */
  y: number;
  /** 竖梯所在列。 */
  shaft?: number;
  /** 需开采的矩形，按左、下、宽、高排列。 */
  excavation?: number[];
  /** 从基地到施工点的横向距离。 */
  distance: number;
}

const STATION = 'ResearchCenter';
const PUMP = 'LiquidPumpingStation';
const CHOICE = z.object({ choice: z.number().int(), reason: z.string().max(260) });
const MAX_CANDIDATES = 5;
const MAX_TUNNEL = 12;
const EMPTY = '.';
const CLEARABLE = '.R#CS';

/** 保守枚举同层站址、相邻浅矿与地下水面。没有清晰路径时不下单。 */
export function candidates(map: Terrain, pump: boolean, mine: boolean): Option[] {
  const rows = new Map(map.rows.map(row => {
    const [y, cells] = row.split(' ');
    return [Number(y), cells];
  }));
  const at = (x: number, y: number) => rows.get(y)?.[x - map.leftX] ?? '?';
  const { x: base, y } = map.origin;
  const sites: Option[] = [];
  const ores: number[][] = [];
  for (const sign of [-1, 1]) {
    let edge: number | undefined;
    for (let i = 1; i <= MAX_TUNNEL; i++) {
      const x = base + sign * i;
      const open = at(x, y) === EMPTY && at(x, y + 1) === EMPTY;
      if (!open && edge === undefined && at(x, y) === 'B') continue;
      if (!('R#C='.includes(at(x, y - 1)))) break;
      if (open && edge === undefined) {
        if (!pump && at(x+1,y) === EMPTY && at(x+1,y+1) === EMPTY && 'R#C='.includes(at(x+1,y-1))) {
          sites.push({ x, y, distance: i });
        }
        if (pump && map.nearest && at(x,y-1) !== '=' && sign * (map.nearest.x - x) > 0) {
          // 不挖穿池底。留一格进水口，泵底自带可行走的假地板。
          const water = map.nearest;
          const floor = water.y + 2;
          const intake = sign > 0 ? water.x : water.x - 1;
          const start = sign > 0 ? x + 1 : intake;
          const width = sign > 0 ? intake + 2 - start : x - start;
          if (floor >= y || y-floor > 24 || width < 2 || width > MAX_TUNNEL) continue;
          if (![intake,intake+1].every(k => at(k,water.y) === '~' && at(k,floor-1) === '.')) continue;
          let safe = true;
          for (let j=floor; j<y; j++) if (!'.R#CH'.includes(at(x,j))) safe = false;
          for (let k=start; k<start+width; k++) {
            if (k !== intake && k !== intake+1 && !'R#CS='.includes(at(k,floor-1))) safe = false;
            for (let j=floor; j<floor+4; j++) if (!CLEARABLE.includes(at(k,j))) safe = false;
          }
          if (safe) sites.push({ x: intake, y: floor, shaft: x, excavation: [start,floor,width,4], distance: width });
        }
        continue;
      }
      if (pump) break;
      edge ??= x;
      if (![0,1,2].every(dy => CLEARABLE.includes(at(x, y+dy)))) break;
      if ([0,1,2].some(dy => at(x, y+dy) === 'C')) {
        ores.push([Math.min(edge,x), y, Math.abs(edge-x)+1, 3]);
        break;
      }
    }
  }
  if (mine && !pump) {
    if (!ores.length) return [];
    for (const site of sites) site.excavation = ores.sort((a,b) => a[2]-b[2])[0];
  }
  return sites.sort((a,b) => a.distance-b.distance).slice(0, MAX_CANDIDATES);
}

/** 模型选址，宿主依次检查建材、下单并等待真实进度。 */
export async function buildProject(prompt: string, pump: boolean, decide: (instructions: string, evidence: unknown) => Promise<unknown>,
  call: (method: string, args: Record<string, unknown>) => Promise<any>) {
  const prefab = pump ? PUMP : STATION;
  const material = pump ? 'SandStone' : 'Cuprite';
  const name = pump ? '手压泵' : '研究站';
  /** 小批查询保留原始日志。 */
  async function query(...queries: object[]) {
    const result = await call('oni_query', { queries });
    return result.results.map((row: { data: unknown }) => row.data);
  }
  const [terrain, stock] = await query({ group:'survey', width:45, height:45, element:pump?'Water':material },
    { group:'world_resources', tag:material });
  const map = terrain as Terrain;
  const world = map.world;
  const existing = Object.entries(map.buildings).find(([,type]) => type.replace('*','') === prefab);
  const resume = existing && /继续|收尾/.test(prompt);
  if(!existing && stock.inventoryReady===false)return '库存统计尚未就绪。请在游戏中推进少量时间后再核查，未下单。';
  const options = candidates(map,pump,stock.amount < 400);
  const checks = existing || !options.length ? [] : await query(...options.map(({x,y}) => ({group:'build_check',world,x,y,prefab})));
  const choices = options.filter((_,i) => checks[i]?.allowed && checks[i]?.choices[0].includes(material));
  const progress = /允许.{0,24}(推进|运行|开动)|推进模拟|运行至完工/.test(prompt)
    && !/(禁止|不|无需|别).{0,6}(推进|开动|运行|解除暂停|取消暂停)/.test(prompt);
  if (!existing && /不增建|不新建|只核查|只检查/.test(prompt)) return '未能找到对应工地，没有新增规划。';
  if (resume && existing) {
    const [x,y] = existing[0].split(',').map(Number);
    const shafts: number[] = [];
    if (pump) {
      for (let k=x-MAX_TUNNEL; k<=x+MAX_TUNNEL; k++) {
        if (map.origin.y <= y || map.origin.y-y > 24) continue;
        if (Array.from({length: map.origin.y-y}, (_,i) => map.buildings[k + ',' + (y+i)]).every(item => item?.replace('*','') === 'Ladder')) shafts.push(k);
      }
    }
    const decision = CHOICE.parse(await decide(
      '从 shafts 选择与工地相连的梯子列，choice 是数组索引，从0开始，并非横坐标。Ladder* 表示尚未完工！无论是否需要推进均要选择需核查的梯列。仅输出 {"choice":编号,"reason":"简短选址理由"}。仅在没有相关梯子时返回 -1。',
      { name, existing, shafts: shafts.map((column,index) => ({ index, column,
        pending: Object.keys(map.buildings).filter(key => key.startsWith(column + ',') && map.buildings[key] === 'Ladder*') })),
        origin:map.origin }));
    const shaft = shafts[decision.choice];
    if (pump && shaft === undefined) return '未能确定梯子列，未推进模拟。' + decision.reason;
    if (progress && existing[1].endsWith('*')) await call('oni_work',{world,x,y,prefab,seconds:180});
    return verify(x,y,shaft,'');
  }
  const answer = CHOICE.parse(await decide(
    '你负责殖民地选址。仅从给出的真实地形候选选择一项，返回纯JSON {"choice":从0开始的编号,"reason":"简短理由"}。优先少挖、可达、靠近基地、保留通道。excavation 是左下角x,y和宽高，shaft是梯子列。若已有同类建筑、用户只想咨询或没有合适候选，返回choice=-1并说明。不要杜撰完成情况。',
    { name, origin:map.origin, nearest:map.nearest, material, stockKg:stock.amount, existing, choices }));
  const option = choices[answer.choice];
  if (!option || existing) return '未新增' + name + '。' + answer.reason;
  const {x,y,shaft,excavation} = option;
  const location = { x,y,world };
  const target = { ...location,prefab };
  const actions = [];
  if (shaft !== undefined) {
    const required = 400 + (map.origin.y-y)*100;
    if (stock.amount < required) return '可用砂岩不足，预估需要 ' + required + ' kg，尚未施工。';
    actions.push({ action:'build_line',args:{world,x:shaft,y:map.origin.y-1,x2:shaft,y2:y,prefab:'Ladder',materials:[material]} });
  }
  if (excavation) {
    const [left,bottom,width,height] = excavation;
    actions.push({action:'dig_area',args:{world,x:left,y:bottom,width,height}});
  }
  if (actions.length) await call('oni_execute', {actions});
  if (stock.amount < 400) {
    if (!progress) return '已安排采矿，需推进模拟取得建材。' + answer.reason;
    await call('oni_work',{material,kg:400,seconds:120});
  }
  const [check] = await query({group:'build_check',...target});
  if (!check.allowed || !check.ready) return '工地尚不满足施工条件。' + (check.reason || check.requirements);
  await call('oni_execute',{actions:[{action:'build',args:{...target,materials:[material]}}]});
  if (progress) await call('oni_work',{...target,seconds:180});
  return verify(x,y,shaft,answer.reason);

  /** 泵可能早于通道完工。逐次以现场仍未完成的梯子作为等待目标。 */
  async function verify(x: number, y: number, shaft: number | undefined, reason: string) {
    let route = '';
    if (shaft !== undefined) {
      const read = async () => {
        const [area] = await query({group:'survey', x:shaft, y:Math.floor((y+map.origin.y)/2), width:3, height:map.origin.y-y+2});
        return Array.from({length:map.origin.y-y}, (_,i) => ({level:y+i, type:area.buildings[shaft+','+(y+i)]}))
          .filter(item => item.type !== 'Ladder');
      };
      let pending = await read();
      for (let attempts=0; progress && pending.length && attempts<3; attempts++) {
        const next = pending.find(item => item.type === 'Ladder*');
        if (!next) break;
        await call('oni_work',{world,x:shaft,y:next.level,prefab:'Ladder',seconds:60});
        pending = await read();
      }
      route = pending.length ? '，梯子未完工或缺失 ' + pending.length + ' 格' : '，整列梯子已完工';
    }
    const [actual] = await query({group:'facility',world,x,y});
    if (actual.prefab !== prefab) throw Error('未读到匹配的工地');
    const note = pump ? '，可取水 ' + (actual.waterKg ?? 0) + ' kg，可达性' + (actual.reachable?'已确认':'待核实') :
    actual.operational ? '，可运行' : '，尚未运行，需检查供电';
    return name + ' (' + x + ', ' + y + ')' + (actual.complete ? ' 已完工' + note : ' 已下单，等待施工') + route + '。' + reason;
  }
}
