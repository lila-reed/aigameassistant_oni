// 生成配置给出可能的起点、候选生态和温区。它没有执行地形生成，也没有读取当前地图。
import { packName } from './oni_content_packs.js';

const layouts = {Vanilla:'本体式',SpacedOutVanillaStyle:'眼冒金星 · 经典',SpacedOutStyle:'眼冒金星 · 小星群',Special:'特殊星群'};
const role = {StartWorld:'起点',InnerCluster:'内圈',OuterCluster:'外圈',Cluster:'星群'};
const template = {generic:'通用泉位',volcanohole:'火山口'};
const list = ids => (ids ?? []).join('、');
const join = parts => parts.filter(Boolean).join(' · ');
const lookup = (ref,kind,id) => ref.raw[kind].get(id)?.name ?? id;
const span = (a,b) => a===b || b==null ? String(a) : a+' 至 '+b;
const eco = (ref,r,range) => r && lookup(ref,'biome',r.id)+' '+range(r.lowK,r.highK);
const limit = '生成温区是地形配置。模板、局部物质、混入规则及后续换热都能改变温度，种植前要看植株所在格。';
const bands = row => row.bands.map(v=>v.lowK);
const describeTrait = (ref,r)=>{
  if (r.bands?.length) return r.bands.length+' 种矿物 · 质量 ×'+r.bands[0].mass+' · 矿带 ×'+r.bands[0].band;
  if (r.extra?.length) {
    const t=r.extra[0];
    return join([r.removed?.length && '先移除原规则',template[t.templates[0]] ?? '附加模板',t.rule+' ×'+t.times]);
  }
  if (r.features?.length) return '附加地形 · '+r.features.map(x=>x.id+' ×'+x.count).join('、');
  if (r.horizontal) return '调整起始基地的水平与垂直位置范围';
  return '附加区域 · '+list(r.zones?.map(id=>lookup(ref,'biome',id)));
};
export function mapSummary(ref,{kind,row:r},range) {
  if (kind==='cluster') return join([r.id,layouts[r.layout],eco(ref,r.start,range)]);
  if (kind==='world') return join([r.width+'×'+r.height+' 格', r.mixingOnly?'混入星体':r.start?'起始星体':'其他星体',
    eco(ref,r.start,range) || r.zones.length+' 类生态']);
  if (kind==='biome') return r.bands.length===1 ? range(r.bands[0].lowK,r.bands[0].highK)+' · 地形温区' :
    r.bands.length+' 个温区 · '+bands(r).map(k=>+(k-273.15).toFixed(2)+'°C').join(' / ')+' 起';
  if (kind==='worldTrait') return describeTrait(ref,r);
}
const level = {VeryVeryLow:'极低',VeryLow:'很低',Low:'低',MedLow:'中低',Med:'中等',MedHigh:'中高',
  High:'高',VeryHigh:'很高',VeryVeryHigh:'极高',VeryVeryVeryHigh:'超高'};
function environment(id) {
  const match=/^(sunlight|cosmicRadiation)(.+)$/.exec(id);
  if (match) return (match[1]==='sunlight'?'日照':'宇宙辐射')+' '+(level[match[2]]??match[2]);
  return ({largeImpactorFragmentsAllowed:'允许大型撞击体碎片',northernLightsOn:'北极光'})[id]??id;
}
export function mapValues(ref, {kind,row:r}, {start,put,add,range,namesOf,lookup}) {
  const zone = id=>lookup('biome',id);
  const world = id=>lookup('world',id);
  if (kind==='cluster') {
    start('开局配置');
    put('坐标前缀',r.id); put('星群类型',layouts[r.layout]); put('起始星体',world(r.startWorld));
    put('起始生态',zone(r.start.id)); put('起始生成温区',range(r.start.lowK,r.start.highK));
    const home=ref.raw.world.get(r.startWorld);
    put('起始宽 × 高',home.width+' × '+home.height+' 格'); add('难度配置值',r.difficulty);
    put('星群标签',list(r.tags)); put('指定初始角色',list(r.startingMinions)); add('固定坐标',r.fixedCoordinate);
    add('配置环数',r.rings); add('默认星体数',r.placements.length);
    start('默认星体与距中心环数');
    for (const p of r.placements) put(world(p.id),join([p.start?'起点':role[p.location]??p.location,
      p.min!=null && span(p.min,p.max)+' 环', p.mayMix && '允许按条件混入',
      p.requiredTags && '需 '+list(p.requiredTags),p.forbiddenTags && '排除 '+list(p.forbiddenTags)]));
    put('读图',r.placements.length===1?limit:'环数以星群中心为参照。起点也可能偏心，不能用环数差推算航程。混入、种子和已启用内容包会改变实际星图。');
  } else if (kind==='world') {
    start('星体与起点');
    put('宽 × 高',r.width+' × '+r.height+' 格'); put('网格面积',r.width*r.height+' 格，包含边界与不可用格');
    put('星体标签',list(r.tags)); put('禁止混入的星群标签',list(r.forbiddenClusterTags));
    put('用途',r.starts?.length?'起始星体':r.mixingOnly?'可选混入':'非初始星体'); put('起始坐标前缀',list(r.starts));
    if (r.start) { put('起始生态',zone(r.start.id)); put('起始生成温区',range(r.start.lowK,r.start.highK)); }
    put('环境标签',list(r.environment?.map(environment))); put('流星季配置',list(r.seasons));
    start('候选生态与生成温区');
    for (const v of r.zones) put(zone(v.id),v.bands.map(pair=>range(...pair)).join(' / '));
    put('如何使用',limit);
    start('特质抽取规则');
    put('随机特质',r.traitsDisabled?'禁用':'按规则选择，名额可能因候选不足而空缺');
    add('特质缩放系数',r.traitScale);
    for (const [i,v] of (r.rules??[]).entries()) {
      const group = '第 '+(i+1)+' 组';
      if (v.min!=null) put(group+' 抽取',span(v.min,v.max)+' 项');
      put(group+' 指定',namesOf('worldTrait',v.fixed)); put(group+' 排除',namesOf('worldTrait',v.forbidden));
      put(group+' 需要标签',list(v.requiredTags)); put(group+' 禁止标签',list(v.forbiddenTags));
    }
  } else if (kind==='biome') {
    start('生态配置'); put('取样范围','汇总原版可达地形的候选矿带与生物标记，已合并同温区变体。不同星体只会用到其中一部分。');
    put('如何使用',limit);
    for (const v of r.bands) {
      start(range(v.lowK,v.highK));
      put('矿带候选',list(v.elements?.map(ref.name)));
      put('生物候选',list(v.species?.map(ref.name)));
      if (!v.elements && !v.species) put('说明','该温区未匹配到可列举的矿带或生物标记。');
    }
  } else if (kind==='worldTrait') {
    start('生成规则');
    put('变更',describeTrait(ref,r)); put('规则标签',list(r.tags));
    put('排除特质',namesOf('worldTrait',r.excludes)); put('排除标签',list(r.excludesTags));
    put('附加生态',namesOf('biome',r.zones)); put('移除规则',list(r.removed));
    for (const t of r.extra??[]) put('附加模板',join([list(t.templates.map(id=>template[id]??id)),t.rule+' ×'+t.times,t.count && '选取 '+t.count]));
    if (r.horizontal) { put('水平位置修正',span(r.horizontal.min,r.horizontal.max)); put('垂直位置修正',span(r.vertical.min,r.vertical.max)); }
    put('生成限制','按该特质自身列出的排除项展示，反向排除可能不同。次数是模板原始参数，受星体大小、放置空间与冲突影响。');
    if (r.bands) {
      start('矿物参数');
      for (const x of r.bands) put(ref.name(x.id),'质量 ×'+x.mass+' · 矿带 ×'+x.band);
      put('估量','矿带还会与其他材料争用空间。请用实际分布与格内质量盘点总量。');
    }
  }
  if (r.excludedPacks?.length) put('不兼容',list(r.excludedPacks.map(packName)));
}
