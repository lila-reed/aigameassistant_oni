import { sentenceMatch } from './oni_reference_queries.js';
import { packName } from './oni_content_packs.js';
import { handbookEstimate } from './oni_handbook_estimates.js';
import { mechanisms } from './oni_reference_notes.js';
import { calculators } from './oni_reference_models.js';
import { shortDescription } from './oni_reference_values.js';

export const kinds = Object.freeze({
  element:'元素', building:'建筑', recipe:'配方', plant:'植物', critter:'动物', food:'食物',
  geyser:'间歇泉与火山', rocket:'火箭', room:'房间', tech:'科技', item:'物品与装备',
  skill:'技能', trait:'特质', effect:'状态效果', disease:'病菌', sickness:'疾病',
  cluster:'星群', world:'星体', biome:'生态', worldTrait:'世界特质',
  mechanic:'游戏机制', calc:'计算器', guide:'攻略',
});
export const tables = Object.freeze({
  cluster:'clusters', world:'worlds', biome:'biomes', worldTrait:'worldTraits',
  element:'elements', building:'buildings', plant:'plants', critter:'critters', food:'foods',
  geyser:'geysers', rocket:'rockets', room:'rooms', tech:'techs', skill:'skills',
  trait:'traits', effect:'effects', disease:'diseases', sickness:'sicknesses', item:'items', recipe:'recipes',
});

export const tagNames = Object.freeze({
  Metal:'金属矿石', RefinedMetal:'精炼金属', BuildableRaw:'矿物原料', Plastic:'塑料类',
  BuildableAny:'可建造材料', Plumbable:'管材', BuildingWood:'木材类', Farmable:'可耕种固体',
  BuildingFiber:'纤维类', BuildingGasket:'密封材料', PreciousRock:'珍贵矿物', Fossils:'化石类',
  Glasses:'玻璃类', Insulator:'隔热材料', Rubber:'橡胶类', Filter:'过滤介质',
  Compostable:'可堆肥物', CombustibleLiquid:'可燃液体', PlastifiableLiquid:'可制塑液体',
  AnyWater:'水类', Solid:'固体', Liquid:'液体', Gas:'气体', Special:'特殊', Organic:'有机物',
  Organics:'有机物', Edible:'可食用', Seed:'种子', Egg:'蛋', Suit:'防护服', Outfit:'服装',
  Shoes:'鞋', Toy:'玩具', BionicMinion:'仿生复制人', Minion:'普通复制人',
  HighEnergyParticle:'辐射粒子', calories:'可食热量', BasicFabric:'芦苇纤维',
  basic:'基础研究', advanced:'高级研究', orbital:'数据分析研究', nuclear:'材料科学研究',
});
const aliases = {
  GeoActive:'地质活跃 活跃地质 多泉',GeoDormant:'地质休眠 少泉',MetalRich:'富金属 金属富饶',MetalPoor:'贫金属',
  'SNDST-A':'类地星 经典泰拉 Terra', 'CER-C':'小谷神星群', 'AQU-C':'小汪洋星群 水生星球',
  'PRE-C':'小古迹星群 史前星球', 'M-FLIP-C':'倒置星体 翻转小行星', IceCaves:'冰洞生态',
  IceBelly:'绒玛兔 绒毛兔 绒犸象 猛犸兔 猛犸 Bammoth 保温 兔子', GoldBelly:'皇玛兔 皇家兔 Regal Bammoth',
  CarrotPlant:'羽叶果薯 果薯植株 胡萝卜 羽叶薯 Plume Squash', Carrot:'果薯', BasicSingleHarvestPlant:'米虱树 mealwood 虱子树',
  Drecko:'壁虎 芦苇纤维 毛鳞', DreckoPlastic:'塑料壁虎 滑鳞壁虎', Hatch:'哈奇 哈奇兽', Pacu:'帕库 鲳鱼',
  Algae:'绿藻 藻类', ToxicSand:'污土', DirtyWater:'污水 脏水 pwater', ContaminatedOxygen:'污氧 污染氧气 PO2',
  Hydrogen:'氢 H2', Oxygen:'氧 O2', CarbonDioxide:'二氧化碳 CO2', Methane:'甲烷 天然气 CH4',
  LiquidOxygen:'液氧 LOX', LiquidHydrogen:'液氢 LH2', Brine:'浓盐水 卤水', OxyRock:'氧石 氧化剂',
  SuperCoolant:'超冷剂 超级冷却液 supercoolant', TempConductorSolid:'导热质 thermium', Polypropylene:'塑料 plastic 聚丙烯',
  Carbon:'煤 煤炭', BleachStone:'漂白石', Lime:'石灰 石灰粉', Steel:'钢铁 炼钢', CrudeOil:'石油原油',
  Electrolyzer:'电解水 制氧 SPOM 罗德里格斯 高压制氧', MineralDeoxidizer:'藻类制氧 氧气扩散器',
  HydrogenGenerator:'氢发电机 氢电', MetalRefinery:'精炼金属 金属精炼 炼钢 炼钢炉 精炼器',
  LiquidConditioner:'液冷机 液冷器 液调 AT aquatuner', AirConditioner:'气冷机 气调', SteamTurbine2:'汽轮机 蒸汽机 蒸汽涡轮 ST',
  OilWellCap:'储油石 油井 加压', Polymerizer:'压塑机 塑料机', OilRefinery:'炼油厂 炼油机 原油精炼器',
  GasPump:'气泵 抽气机', LiquidPump:'液泵 水泵', CreaturePen:'牧场 养殖场 动物房', Barracks:'初始宿舍 睡房',
  steam:'低温蒸汽喷孔 冷蒸汽泉', hot_water:'水泉 清水泉', slush_water:'冰污水泉 冷污水', molten_niobium:'铌火山',
  hot_steam:'热蒸汽 500度蒸汽 高温蒸汽', GeoTuner:'调谐器 地质调谐 增幅', WaterPurifier:'净水机 净水器 污水净化', Desalinator:'脱盐机 脱盐器',
};

export const normalize = value => String(value).toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]/gu,'');
const uniq = values => [...new Set(values.filter(Boolean))];
const unquote = s => s.replace(/\s+/g, ' ').trim();
const entryId = (kind,id) => kind === 'guide' ? id : kind + ':' + id;
function titleOf(kind, item, name) {
  if (kind === 'recipe') {
    const from = item.inputs.map(i => name(i.id)).join(' + ');
    const to = item.outputs.map(i => name(i.id)).join(' + ');
    return from && to ? from + ' → ' + to : item.name;
  }
  if (kind === 'plant' && item.id.endsWith('Branch')) return item.name + ' · 枝条';
  return item.title ?? item.name;
}

/** 静态索引同时供浏览器、stdio MCP 与宿主调用。没有任何游戏、网络、路径或数据库依赖。 */
export function createReference(data) {
  if (data?.schema !== 1 || data?.cycleSeconds !== 600) throw new Error('缺氧资料库格式不匹配，请重新安装完整插件。');
  const entries = [], byId = new Map(), native = new Map(), raw = {}, counts = {};
  for (const [kind, table] of Object.entries(tables)) {
    raw[kind] = new Map(data[table].map(row => [row.id, row]));
    if (['element','plant','food','critter','item','building'].includes(kind))
      for (const row of data[table]) if (!native.has(row.id)) native.set(row.id, entryId(kind, row.id));
  }
  const process = new Map(data.processes.map(row => [row.id,row]));
  const name = id => byId.get(native.get(id))?.title ?? (Object.hasOwn(tagNames,id) ? tagNames[id] :
    String(id).includes('&') ? String(id).split('&').map(name).join(' / ') : id);
  const countable = new Set([...data.items.filter(t=>t.countable).map(t=>t.id),
    ...data.recipes.flatMap(t=>[...t.inputs,...t.outputs].filter(x=>x.unit==='unit').map(x=>x.id)),
    ...data.plants.flatMap(t=>(t.crop?.products ?? []).filter(x=>x.unit==='unit').map(x=>x.id))]);
  const ref = { data, entries, byId, raw, name, native, counts, process, countable };
  const add = (kind, row) => {
    const id = entryId(kind, row.id);
    if (byId.has(id)) throw new Error('词条编号重复 ' + id);
    const title = unquote(titleOf(kind,row,name));
    const editions = uniq([...(row.dlc ?? row.editions ?? []),...(row.relatedPacks ?? []),...(row.materialPacks ?? [])]);
    const item = { id, kind, title, key:row.id, row, editions:editions.length ? editions : ['COMMON'], links:[] };
    byId.set(id,item);
    entries.push(item);
    counts[kind] = (counts[kind] ?? 0) + 1;
    return item;
  };
  for (const [kind, table] of Object.entries(tables)) for (const row of data[table]) add(kind,row);
  for (const g of data.guides) add('guide',g);
  for (const note of mechanisms) add('mechanic',note);
  for (const spec of calculators(ref)) add('calc',spec);
  // 章节中已有的估算沿用原函数。只存索引，公式和参数不再抄一份。
  for (const g of data.guides) {
    const estimate = handbookEstimate(g.id);
    if (estimate) add('calc',{id:g.id, title:estimate.title, editions:g.editions, keywords:g.keywords,
      fields:estimate.fields.map((f,i) => ({...f,key:'v'+(i+1),type:'number'})),
      formula:'按照《' + g.title + '》的章节估算。', links:[g.id],
      run: input => {
        const answer = estimate.evaluate(estimate.fields.map((_,i) => input['v'+(i+1)]));
        if (!answer.ok) throw new Error(answer.text);
        return {text:answer.text};
      },
    });
  }
  const link = (source, dest, label, inverse) => {
    const other = byId.get(dest);
    if (!source || !other || source === other) return;
    if (!source.links.some(x => x.id === dest && x.label === label)) source.links.push({id:dest,label});
    if (inverse && !other.links.some(x => x.id === source.id && x.label === inverse))
      other.links.push({id:source.id,label:inverse});
  };
  const machine = id => 'building:' + id;
  const material = (item, id, label, back) => link(item, native.get(id), label, back);
  for (const item of entries) {
    const {row:r, key, kind} = item;
    const p = kind === 'building' ? process.get(key) : r;
    if (kind === 'building' || kind === 'recipe') {
      for (const x of p?.inputs ?? []) material(item,x.id,'消耗','用于');
      for (const x of p?.outputs ?? []) material(item,x.id,'产出','来自');
      for (const id of r.machines ?? []) link(item,machine(id),'设备','可加工');
      link(item,'tech:' + r.requiredTech,'需要科技','解锁');
    }
    if (kind === 'element') {
      material(item,r.lowTarget,'冷却为','升温来源');
      material(item,r.highTarget,'升温为','冷却来源');
      material(item,r.highByproduct,'升温副产物','来自');
      material(item,r.lowByproduct,'降温副产物','来自');
      for (const x of [r.sublimate]) material(item,x,'释放','来自');
    } else if (kind === 'plant') {
      for (const seed of r.site?.seeds ?? []) material(item,seed.id,'种子','可种成');
      for (const i of r.inputs ?? []) material(item,i.id,i.kind === 'fertilizer' ? '施肥' : '灌溉','供养');
      for (const i of r.crop?.products ?? []) material(item,i.id,'收获','来自');
      for (const i of r.conversion?.outputs ?? []) material(item,i.element,'转化产物','来自');
      for (const e of r.pressure?.elements ?? []) material(item,e,'允许介质','适合种植');
    } else if (kind === 'critter') {
      for (const i of r.diet ?? []) {
        for (const food of i.consumed) material(item,food,'食谱','可喂');
        material(item,i.produced,'排出','来自');
      }
      material(item,r.shear?.id ?? r.scales?.id,'剪毛','来自');
      material(item,r.egg,'产蛋','来自');
      if (key.endsWith('Baby')) link(item,'critter:' + key.slice(0,-4),'成体','幼体');
    } else if (kind === 'geyser') {
      material(item,r.element,'喷出','来自');
      material(item,r.tuning?.material,'调谐材料','调谐');
      if (r.tuning) link(item,machine('GeoTuner'),'调谐设备','适用泉口');
    } else if (kind === 'cluster') {
      link(item,'world:'+r.startWorld,'起始星体','起始星群');
      link(item,'biome:'+r.start.id,'起始生态','起始星群');
      for (const p of r.placements) if (!p.start) link(item,'world:'+p.id,'默认星体','默认星群');
    } else if (kind === 'world') {
      for (const z of r.zones) link(item,'biome:'+z.id,r.start?.id===z.id?'起始生态':'候选生态','星体');
      for (const rule of r.rules ?? []) {
        for (const id of rule.fixed ?? []) link(item,'worldTrait:'+id,'指定特质','指定星体');
        for (const id of rule.forbidden ?? []) link(item,'worldTrait:'+id,'排除特质','排除此特质');
      }
    } else if (kind === 'biome') {
      for (const zone of r.bands) {
        for (const id of zone.species ?? []) material(item,id,'生物候选','关联生态');
        for (const id of zone.elements ?? []) material(item,id,'矿带候选','关联生态');
      }
    } else if (kind === 'worldTrait') {
      for (const id of r.excludes ?? []) link(item,'worldTrait:'+id,'排除','被排除');
      for (const id of r.zones ?? []) link(item,'biome:'+id,'附加生态','地形特质');
      for (const v of r.bands ?? []) material(item,v.id,'影响矿物','地形特质');
    } else if (kind === 'rocket') {
      link(item,machine(key),'建筑参数','火箭参数');
      material(item,r.engine?.fuelTag,'推进剂','推动');
    } else if (kind === 'tech') {
      for (const id of r.requiredTechIds ?? []) link(item,'tech:' + id,'前置科技','后继科技');
      for (const id of r.unlockedItemIds ?? []) material(item,id,'解锁','需要科技');
    } else if (kind === 'trait') {
      for (const id of r.exclusive ?? []) link(item,'trait:' + id,'互斥','互斥');
    } else if (kind === 'skill') {
      for (const id of r.requires ?? []) link(item,'skill:' + id,'前置技能','后续技能');
    } else if (kind === 'food' || kind === 'item') {
      material(item,r.plant,'可种成','种子');
      material(item,r.hatches,'孵化为','来自');
      for (const id of r.effects ?? []) link(item,'effect:' + id,'效果','来自');
      for (const id of r.immune ?? []) link(item,'effect:' + id,'免疫','由装备免疫');
    }
    for (const id of r.links ?? []) link(item,id,'相关资料',kind === 'calc' ? '计算' : '机制');
    if (kind === 'calc' && r.applies) {
      for (const topic of entries) if (r.applies(topic)) link(topic,item.id,'计算');
    }
  }
  const priority = ['计算','机制','来自','需要科技','消耗','产出','收获','设备','食谱','可加工'];
  const rank = x => priority.includes(x.label) ? priority.indexOf(x.label) : priority.length;
  for (const item of entries) {
    const specific = new Set(item.links.filter(l => l.label !== '相关资料').map(l => l.id));
    item.links = item.links.filter(l => l.label !== '相关资料' || !specific.has(l.id));
    item.links.sort((a,b) => rank(a) - rank(b));
    const {title,row,key,kind} = item;
    const words = [title,key,item.id,row.en,...(row.keywords ?? []),
      ...(Object.hasOwn(aliases,key) ? aliases[key].split(' ') : [])];
    if (kind === 'cluster') words.push(raw.world.get(row.startWorld)?.name);
    if (kind === 'recipe') words.push(...row.outputs.map(v => name(v.id)),...row.machines.map(name));
    if (kind === 'element') words.push(({liquid:'液体',gas:'气体',solid:'固体'})[row.state]);
    if (kind === 'plant' || kind === 'critter') words.push(kind === 'plant' ? '种植' : '养殖');
    const detail = [];
    if (kind === 'cluster' || kind === 'world') detail.push('开局温度 起始温度 初始温度 起点温度 开局生态 起始生态 起始星体 星球 地图尺寸 星群 生成温区 世界特质',
      kind==='cluster' && raw.world.get(row.startWorld)?.name,
      row.start && raw.biome.get(row.start.id)?.name,...(row.starts ?? []),...(row.zones ?? []).map(z=>raw.biome.get(z.id)?.name));
    if (kind === 'worldTrait') detail.push('地图特质 世界特征 互斥 排除 生成 特性',...(row.bands??[]).map(m=>name(m.id)));
    if (kind === 'biome') detail.push('生物群系 温区 环境 资源',...row.bands.flatMap(b=>[...(b.elements??[]),...(b.species??[])].map(name)));
    if (kind === 'plant') {
      const site=row.site,s=site?.support;
      detail.push('支撑 浸水 萎蔫 种植位置',site?.aquaticTag&&'水生 水下',
        s?.kind==='backwall' && '需要背墙 背景墙',
        s?.cells?.some(v=>v.y>0) && '倒挂 吊种 天花板',row.lightThresholdLux!=null && '光照要求 亮度',
        row.requiresDarkness && '黑暗 无光',row.maxRadiation!=null && '辐射上限');
      detail.push('生长条件 生长温度 种植条件 种植温度 温度 气压 低气压 杂气 大气 生长周期 施肥 灌溉 枯萎 停长',
        ...(row.inputs ?? []).map(x=>name(x.id)),...(row.pressure?.elements ?? []).map(name));
    }
    if (kind === 'critter') {
      detail.push('饲料 食谱 代谢 寿命 体温 舒适温度 生存温度 养殖 温度 空间',
        row.insulation && '隔热 保温 厚度 产热',...(row.diet ?? []).flatMap(d=>d.consumed.map(name)));
    }
    if (kind === 'element') detail.push('比热 导热率 相变 熔点 沸点 凝固点 冰点 物性');
    if (kind === 'building') detail.push('材料 尺寸 过热 功耗 发热 耗电',
      ...(process.get(key)?.inputs ?? []).flatMap(v=>[name(v.id),'耗'+name(v.id)]));
    if (kind === 'geyser') detail.push('调谐 喷发 休眠 产量');
    if (kind === 'mechanic') detail.push(...(row.links ?? []).map(k=>byId.get(k)?.title));
    item.terms = uniq(words.map(s => s && normalize(s)));
    item.normalized = normalize(title);
    item.summary = shortDescription(ref,item);
    item.matchText = normalize([kinds[kind],...item.editions.map(packName),item.summary,...detail.filter(Boolean),
      ...(kind === 'recipe' ? row.inputs.map(v => name(v.id)) : []),
      ...(kind === 'calc' ? row.fields.map(f => f.label) : [])].join(' '));
  }
  return ref;
}

// 中文常把对象与属性连写。仅在两段都命中同一条目时加分，保留精确名称和原生编号的优先级。
function compoundScore(item, terms) {
  let best = 0;
  for (const [a,b] of terms) {
    if ((!item.terms.some(s=>s.includes(a)) && !item.matchText.includes(a)) ||
        (!item.terms.some(s=>s.includes(b)) && !item.matchText.includes(b))) continue;
    if ((a.length===1 && !item.terms.includes(a)) || (b.length===1 && !item.terms.includes(b))) continue;
    if (!item.terms.some(s=>s.includes(a)||s.includes(b))) continue;
    const named = [a,b].some(s=>item.normalized===s || item.terms.includes(s));
    const pair = item.terms.includes(a) && item.terms.includes(b);
    best = Math.max(best,a===item.normalized ? 81 : pair ? 78 : named ? 69 : 48);
  }
  return best;
}

function score(item, q) {
  if (item.normalized === q) return 120;
  if (normalize(item.id) === q || normalize(item.key) === q) return 116;
  if (item.terms.includes(q)) return item.kind === 'recipe' ? 72 : item.kind === 'guide' ? 80 : 103;
  if (item.normalized.startsWith(q)) return 95;
  if (item.normalized.includes(q)) return 82;
  if (item.terms.some(s => s.includes(q))) return 65;
  if (item.matchText.includes(q)) return 42;
  return 0;
}

export function matchesPack(item, edition) {
  return !edition || item.editions.includes(edition);
}

export function findEntries(ref, query = '', {kind,edition} = {}) {
  const text = query.trim();
  const q = normalize(text);
  const eligible = ref.entries.filter(item => (!kind || item.kind === kind) && matchesPack(item,edition));
  if (!text) return eligible;
  if (!q) return [];
  const words = text.split(/[\s，,、/]+/u).map(normalize).filter(Boolean);
  const parts = [];
  const combined = q.replace(/^(?:请问|查一下|查询|怎样|怎么)/u,'').replace(/(?:是多少|是什么|多少|怎么算|是多少度|如何计算|怎么计算)$/u,'');
  if (combined.length <= 32 && /[\p{Script=Han}]/u.test(combined)) {
    for (let n=1;n<combined.length-1;n++) {
      const a=combined.slice(0,n), b=combined.slice(n).replace(/^(?:的|如何|怎么|为什么)/u,'');
      if ((a.length>1 || ['水','钢','铁','冰','氧','油','盐','氢'].includes(a)) && b.length>1) parts.push([a,b]);
    }
  }
  const fallback=sentenceMatch(q,kind);
  const results = [];
  for (const item of eligible) {
    let value = score(item,q);
    if (!value && words.length > 1) value = Math.min(...words.map(w => score(item,w))) * 0.8;
    if (combined && combined !== q) value = Math.max(value,score(item,combined)*0.84);
    if (value < 78) value = Math.max(value,compoundScore(item,parts));
    if (value<100) value=Math.max(value,fallback(item));
    if (value) results.push({item,value});
  }
  return results.sort((a,b) => b.value-a.value || a.item.title.length-b.item.title.length).map(x => x.item);
}

export function entryBrief(item) {
  return {id:item.id,title:item.title,kind:item.kind,summary:item.summary,editions:item.editions};
}
