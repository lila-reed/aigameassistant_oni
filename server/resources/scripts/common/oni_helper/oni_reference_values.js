import { canBeInterest } from './oni_reference_skills.js';
import { hangCycles } from './oni_reference_harvest.js';
import { supportLabel } from './oni_reference_site.js';
import { mapSummary,mapValues } from './oni_reference_geography.js';
import { packName } from './oni_content_packs.js';

const num = new Intl.NumberFormat('zh-CN',{maximumFractionDigits:5, useGrouping:false});
export const fmt = n => typeof n !== 'number' ? String(n ?? '未知') :
  !Number.isFinite(n) ? '未知' : n && Math.abs(n) < 0.00001 ? n.toPrecision(4) : num.format(Number(n.toPrecision(6)));
export const unit = (n,u) => fmt(n) + (u ? ' ' + u : '');
export const celsius = k => Number.isFinite(k) ? Number((k-273.15).toFixed(3)) : undefined;
const temp = k => unit(celsius(k),'°C');
const days = seconds => unit(seconds/600,'周期');
const pct = n => fmt(n*100)+'%';
const state = {gas:'气体',liquid:'液体',solid:'固体',vacuum:'真空'};
const phase = (v, fallback) => Number.isFinite(v) ? temp(v) : fallback;
const range = (low,high) => phase(low,'未设下限') + ' 至 ' + phase(high,'未设上限');
const crossed = t=>t && (t.warningLow<t.lethalLow || t.warningHigh>t.lethalHigh);
const span = t => t && (t.warningLow != null || t.warningHigh != null) && range(t.warningLow,t.warningHigh);
const text = parts => parts.filter(Boolean).join(' · ');
const list = a => a.filter(Boolean).join('、');
const rated = r => r.activePowerW ? unit(r.activePowerW,'W') : r.generatorPowerW ? unit(r.generatorPowerW,'W 额定') : '';
const groups = {positive:'正面特质',negative:'负面特质',gene:'基因重组',congenital:'先天',joy:'欣喜反应',stress:'压力反应',
  bionicBug:'仿生缺陷',bionicUpgrade:'仿生升级',need:'需求',special:'特殊特质'};
const rate = v => unit(v,'kg/s') + '（' + unit(v*600,'kg/周期') + '）';
const joins = (rows,key) => list((rows ?? []).map(r => key(r)));
const flow = (ref,row) => joins(row, i => ref.name(i.id) + ' ' + unit(i.rateKgPerS,'kg/s'));

export function shortDescription(ref,item) {
  const {kind, row:r, key} = item, title = ref.name;
  const p = kind === 'building' ? ref.process.get(key) : undefined;
  switch (kind) {
    case 'cluster': case 'world': case 'biome': case 'worldTrait': return mapSummary(ref,item,range);
    case 'element': return r.state === 'vacuum' ? '没有可交换热量的物质' :
      text([state[r.state], '比热 '+fmt(r.specificHeat), '导热率 '+fmt(r.conductivity),
        r.highTarget && temp(r.highK) + ' → ' + title(r.highTarget)]);
    case 'building': return text([r.width+'×'+r.height,rated(r),r.pumpKgPerS && unit(r.pumpKgPerS,'kg/s'),
      r.wireW && unit(r.wireW,'W'),p?.outputs?.length && '产出 '+flow(ref,p.outputs),r.overheatable && '过热 '+temp(r.overheatTemperatureK)]);
    case 'recipe': return text([r.machines.map(title).join(' / '),unit(r.timeS,'秒/批'),r.requiredTech && ref.raw.tech.get(r.requiredTech)?.name]);
    case 'plant': return text([crossed(r.temperatureK)?'温度阈值交叉':span(r.temperatureK),r.growthSeconds && days(r.growthSeconds),
      joins(r.inputs,i => title(i.id)+' '+unit(i.kgPerSecond*600,'kg/周期'))]) || '植物配置';
    case 'critter': return text([r.spaceRequired && unit(r.spaceRequired,'格/只'),r.lifespanSeconds && '寿命 '+days(r.lifespanSeconds),
      r.kcalPerSecond && unit(r.kcalPerSecond*600,'kcal/周期'),r.bodyHeatKDTUPerS && unit(r.bodyHeatKDTUPerS,'kDTU/s')]) || '动物配置';
    case 'food': return text([unit(r.kcalPerUnit,'kcal/份'),'品质 '+r.quality,r.canRot && r.spoilSeconds ? '基础腐败 '+days(r.spoilSeconds) : !r.canRot && '不腐败']);
    case 'geyser': return text([title(r.element),temp(r.temperatureK),'压制 '+unit(r.pressureKg,'kg/格'),r.tuning && '调谐用'+title(r.tuning.material)]);
    case 'rocket': return text([r.heightCells+' 格高','负担 '+r.performance?.burden,r.engine && title(r.engine.fuelTag),
      r.performance?.fuelPerHex && unit(r.performance.fuelPerHex,r.performance.fuelUnit === 'kg' ? 'kg/格' : '粒子/格')]);
    case 'room': return joins(r.constraints?.slice(0,3),i=>i.name) || '基础房间';
    case 'tech': return text(['第 '+r.tier+' 层',Object.entries(r.costsByResearchType).map(([k,v])=>title(k)+' '+v).join(' / ')]);
    case 'item': return text([r.slot && title(r.slot),r.countable && r.massPerUnitKg && unit(r.massPerUnitKg,'kg/件'),
      r.element && !['Creature','Dirt'].includes(r.element) && title(r.element)]) || '物品配置';
    case 'skill': return text([title(r.model),'第 '+(r.tier+1)+' 级',r.perks?.[0]]);
    case 'trait': return text([(r.groups ?? []).map(g=>groups[g]).join(' / '),r.disabled?.length && '不能'+list(r.disabled)]);
    case 'effect': return text([r.bad ? '负面效果' : '状态效果',r.seconds>0 && unit(r.seconds,'秒')]);
    case 'sickness': return text([r.severity==='Minor'?'轻症':r.severity==='Major'?'重症':'疾病',r.durationSeconds>0 && days(r.durationSeconds)]);
    case 'disease': return Number.isFinite(r.minGrowthK) ? '生长温区 '+range(r.minGrowthK,r.maxGrowthK) : '辐射相关';
    case 'guide': return text([r.summary || r.keywords.slice(0,4).join(' / '),r.blueprints.length && r.blueprints.length+' 张蓝图']);
    case 'mechanic': return r.summary;
    case 'calc': return r.summary ?? r.fields.slice(0,3).map(f=>f.label).join(' / ');
  }
  return r.name ?? '';
}

const attrs = {
  OverheatTemperature:'过热温度',Decor:'装饰',Athletics:'运动',Digging:'挖掘',Strength:'力量',Learning:'科学',
  Construction:'建造',Machinery:'操作',Insulation:'隔热',ThermalConductivityBarrier:'隔热厚度',
  AirConsumptionRate:'耗氧率',StressDelta:'压力变化',StaminaDelta:'体力变化',CaloriesDelta:'热量变化',
  QualityOfLife:'士气',Happiness:'幸福度',FertilityDelta:'繁殖变化',Metabolism:'代谢',
  ScaldingThreshold:'烫伤阈值',ScoldingThreshold:'冻伤阈值',Caring:'医疗',Cooking:'烹饪',Creativity:'创作',
  Botanist:'农业',Ranching:'畜牧',DiseaseResistance:'病菌抵抗',RadiationResistance:'辐射抗性',
};
const fmtChange = x => (x.value>0?'+':'') + (x.multiply ? pct(x.value) : fmt(x.value));
const directions = {None:'固定',FlipH:'左右翻转',FlipV:'上下翻转',R360:'可旋转',R90:'四向旋转'};
const vector = {Contact:'接触',Digestion:'进食',Inhalation:'吸入',Exposure:'暴露'};
const sourceLabel = {solid:'固体',fluid:'流体',calorie:'热量'};
const dietName = {EatPlantDirectly:'吃活株',EatSolid:'吃实物',EatGas:'吸气',EatLiquid:'饮用'};
const names = (ids,lookup) => list((ids ?? []).map(lookup));

/** 双列读数供百科、对照表和 MCP 共用。未采集的数值不作零处理。 */
export function valueGroups(ref,item) {
  const {kind,row:r,key} = item, name = ref.name;
  const result = [];
  let section;
  const start = title => { section = {title,rows:[]}; result.push(section); };
  const put = (label,value) => { if (value != null && value !== '' && value !== false) section.rows.push([label,String(value)]); };
  const add = (key,n,u) => { if (Number.isFinite(n)) put(key,unit(n,u)); };
  const c = (key,n) => { if (Number.isFinite(n)) put(key,temp(n)); };
  const lookup = (kind,id) => ref.raw[kind]?.get(id)?.name ?? id;
  const namesOf = (kind,ids) => names(ids,id=>lookup(kind,id));
  if (['cluster','world','biome','worldTrait'].includes(kind)) {
    mapValues(ref,item,{start,put,add,range,namesOf,lookup});
  } else if (kind === 'element') {
    start('物性');
    put('状态',state[r.state]);
    if (r.state !== 'vacuum') {
      add('比热容',r.specificHeat,'DTU/(g·K)');
      add('导热率',r.conductivity,'DTU/(m·s·K)');
      if (r.state==='solid') add('硬度',r.hardness);
      if (r.state==='liquid') add('标准满格质量',r.maxMassKg,'kg');
      add('摩尔质量',r.molarMass,'g/mol');
      add('光吸收系数',r.lightAbsorption);
      add('辐射吸收系数',r.radiationAbsorption);
      if (r.radiationPer1000Kg) add('每吨原生辐射值',r.radiationPer1000Kg);
      put('材料类别',name(r.category));
      start('相变与产物');
      for (const [key,label] of [['low','降温'],['high','升温']]) {
        if (!r[key+'Target']) continue;
        const target = name(r[key+'Target']), other = r[key+'Byproduct'], share = r[key+'ByproductFraction'];
        c(label+'标称点',r[key+'K']);
        put(label+'产物',other ? target+' '+pct(1-share)+' + '+name(other)+' '+pct(share) : target);
      }
      if (r.sublimate) put('释放',name(r.sublimate));
      if (section.rows.length) put('判读','标称值不含相变缓冲、包质量规则和局部混温。先核物料本体。');
    }
  } else if (kind === 'building') {
    const p = ref.process.get(key);
    start('建造与运行');
    put('占地',r.width+' × '+r.height+' 格');
    put('材料选项',joins(r.constructionMaterials,m=>name(m.category)+' '+unit(m.massKg,'kg')));
    if (r.buildTimeS > 0) add('基础建造时间',r.buildTimeS,'s');
    put('方向',directions[r.orientation] ?? r.orientation);
    put('常规建造菜单',r.inBuildMenu ? '是' : '未列出，核对专用菜单或遗迹');
    if (r.onePerWorld) put('放置限制','每个世界一座');
    if (r.hitPoints>0) add('耐久',r.hitPoints);
    if (r.decor) put('装饰',fmt(r.decor)+'，半径 '+fmt(r.decorRadius)+' 格');
    if (r.activePowerW || r.requiresPowerInput) add('运行耗电',r.activePowerW,'W');
    if (r.generatorPowerW) add('额定输出',r.generatorPowerW,'W');
    if (r.wireW) add('电路上限',r.wireW,'W');
    if (r.batteryJ) add('容量',r.batteryJ/1000,'kJ');
    if (r.leakJPerS) add('每周期流失',r.leakJPerS*600,'J');
    if (r.storageCapacityKg>0 && r.storageCapacityKg<1e8) add('首个储存组件容量',r.storageCapacityKg,'kg');
    add('泵速上限',r.pumpKgPerS,'kg/s');
    add('排放压力上限',r.ventLimitKg,'kg/格');
    add('过压阈值',r.pressureLimitKg,'kg/格');
    start('热量与工作条件');
    if (r.overheatable) c('基础过热温度',r.overheatTemperatureK);
    if (r.selfHeatKDTUPerS || r.exhaustHeatKDTUPerS) {
      add('自身发热',r.selfHeatKDTUPerS,'kDTU/s');
      add('向环境排热',r.exhaustHeatKDTUPerS,'kDTU/s');
    }
    add('冷却液批量',r.coolantKg,'kg');
    c('设定出料温度',r.productK);
    if (r.coolantHeatFraction) put('计入冷却液的比例',pct(r.coolantHeatFraction));
    add('每包温差',p?.temperatureDeltaK,'K');
    c('最低进汽温度',p?.minimumSourceTemperatureK);
    c('额定进汽温度',p?.idealSourceTemperatureK);
    c('机身停机温度',p?.maximumBuildingTemperatureK);
    if (p?.wasteHeatToTurbineFraction) put('回到机身的热量',pct(p.wasteHeatToTurbineFraction));
    if (p?.hasTargetTemperature) c('目标温度',p.targetTemperatureK);
    add('最低介质质量',p?.minimumCellMassKg,'kg');
    if (p?.gasId) {
      put('井内积气',name(p.gasId)+' '+rate(p.gasAccumulationKgPerS));
      add('停产气量',p.maximumGasPressureKg,'kg');
      add('释放速率',p.gasReleaseKgPerS,'kg/s');
    }
    if (p) {
      start('连续工作时');
      for (const x of p.inputs) put('消耗 · '+name(x.id),rate(x.rateKgPerS));
      for (const x of p.outputs) {
        const rule = x.temperatureK ? '，设定 '+temp(x.temperatureK) : x.minimumTemperatureK > 0 ?
          '，最低设定 '+temp(x.minimumTemperatureK) : x.useEntityTemperature ? '，跟随机身温度' : '';
        put('产出 · '+name(x.id),rate(x.rateKgPerS)+rule);
      }
      if (p.conditionalPower) put('条件','实际发电随环境、燃料或操作改变。');
    }
  } else if (kind === 'plant' || kind === 'critter') {
    const animal = kind === 'critter', t = r.temperatureK, p = r.pressure;
    start(animal ? '体温与环境' : '生长条件');
    put(animal ? '体温舒适区' : crossed(t) ? '原生预警边界' : '适温',span(t));
    if (!animal && crossed(t)) {
      put('保守温区',range(Math.max(t.warningLow,t.lethalLow),Math.min(t.warningHigh,t.lethalHigh)));
      put('阈值交叉','保留原生数值。预警区间超出存活边界，按交集内留余量设计。落在交叉段时须复查前后状态。');
    }
    if (t?.lethalLow!=null || t?.lethalHigh!=null) put(animal ? '外温致死边界' : '生存边界',range(t.lethalLow,t.lethalHigh));
    if (animal && t) put('外温取样','按占格平均，真空格用体温。全身处于真空时跳过外温致死判断。');
    if (r.insulation) {
      put('隔热厚度',r.insulation.display || unit(r.insulation.skinThickness*100,'cm'));
      add('换热面积参数',r.insulation.surfaceArea);
    }
    add('基础产热',r.bodyHeatKDTUPerS,'kDTU/s');
    if (r.bodyHeatKDTUPerS) put('判读','分别读体温、外温和温度不适效果。低温棚内仍可能积热。');
    if (p?.elements) put('适宜介质',names(p.elements,name) || '未限制元素种类');
    if (p?.cellOffsets?.length) put('取样位置',p.cellOffsets.map(v=>'('+v.x+', '+v.y+')').join(' '));
    if (p?.elements?.length) put('介质要求',p.allCellsMustBeSafe ? '全部占格合适' : '至少一格合适');
    if (p?.sensitive) {
      const overlap=p.warningLowKg<p.lethalLowKg || p.warningHighKg>p.lethalHighKg;
      add(overlap?'原生压力预警下限':'正常压力下限',p.warningLowKg,'kg/格');
      add(overlap?'原生压力预警上限':'正常压力上限',p.warningHighKg,'kg/格');
      if (overlap) put('压力阈值交叉','不能从单帧压力判定致伤。先看介质和历史状态。');
      add('致死压力下限',p.lethalLowKg,'kg/格');
      add('致死压力上限',p.lethalHighKg,'kg/格');
      put('压力判读','合格非固体占格的平均质量，经时间平滑。另查介质安全分数和萎蔫状态。');
    } else if (p) put('压力要求','未启用质量压力阈值，仍需核对介质。');
    if (r.lightThresholdLux != null) put('原点光照',r.requiresDarkness ? '需要黑暗，阈值 '+unit(r.lightThresholdLux,'lux') : '最低 '+unit(r.lightThresholdLux,'lux'));
    add('辐射上限参数',r.maxRadiation,'rad/周期');
    add('辐射下限参数',r.minRadiation,'rad/周期');
    if (r.site) {
      const site=r.site;
      start('种植位置与浸水');
      put('支撑检查',supportLabel(site));
      put('相对位置','偏移以植株原点为 (0, 0)，向上为正。多个支撑格需同时满足。');
      if (site.aquaticTag) put('水生标记','有，具体液体种类和占格条件见生长条件。');
      put('浸水检查',site.drowning?'检查全部占格。任一格达到可浸没液量，或该格有液体且上方为液体或固体，都有浸水风险。':'未挂载常规溺水监测，仍需核对介质与其他条件。');
      if (site.drowning) put('单格判定','液体质量达到该元素默认质量的 35%，或液体上方被液体或固体覆盖。不能只看压力。');
      add('萎蔫延迟参数',site.wiltDelayS,'秒'); add('恢复延迟参数',site.recoveryDelayS,'秒');
      for (const seed of site.seeds??[]) {
        const direction={Top:'上侧',Bottom:'下侧',Side:'侧面',Any:'任意侧'}[seed.direction]??seed.direction;
        put('种植材料',name(seed.id)+' · 接口'+direction+(seed.backwall?' · 要求背墙':''));
      }
    }
    if (animal) {
      start('代谢与繁殖');
      add('每只空间参数',r.spaceRequired,'格');
      if (r.lifespanSeconds) put('寿命',days(r.lifespanSeconds));
      if (r.kcalPerSecond) add('基础热量消耗',r.kcalPerSecond*600,'kcal/周期');
      add('基础繁殖间隔',r.baseFertileCycles,'周期');
      if (r.egg) put('基础蛋型',name(r.egg));
      if (r.breedingWeights?.length) put('初始权重',joins(r.breedingWeights,t=>name(t.id)+' '+fmt(t.weight)));
      if (r.milking) put('挤取',name(r.milking.element)+' '+unit(r.milking.kg,'kg/次')+(r.milking.requiresHappy?'，须快乐':''));
      if (r.shear || r.scales) {
        const s = r.shear ?? r.scales;
        put('剪毛产物',name(s.id)+' '+unit(s.kg,'kg/次'));
        if (s.requiredDiet) put('生长所需食谱',name(s.requiredDiet));
        if (s.kcalPerCycle>0) add('生长耗食基准',s.kcalPerCycle,'kcal/周期');
        if (s.atmosphere) put('长鳞介质',name(s.atmosphere));
        if (s.growthSeconds > 0 || s.growthFractionPerSecond > 0) put('连续满足时的生长时长',days(s.growthSeconds ?? 1/s.growthFractionPerSecond));
      }
      if (r.diet?.length) {
        start('可用食物与排出物');
        for (const x of r.diet) {
          const direct = x.foodType === 'EatPlantDirectly';
          put(names(x.consumed,name),text([dietName[x.foodType] ?? sourceLabel[x.source] ?? x.foodType,
            x.kcalPerKg>0 && unit(x.kcalPerKg,direct ? 'kcal/生长周期' : 'kcal/kg'),
            x.produced && '产出'+name(x.produced)]));
        }
      }
    } else {
      start('供料与收获');
      if (r.id==='SuperWormPlant') put('转化条件','须由甜素甲虫或虫果果虫照料贫瘠虫果芽，收获后再核对。转种时基础生长期从 4 周期变为 8 周期，比较折算生长时间。不能把目标植株直接视为播种结果。');
      if (r.growthSeconds) put('驯化生长时间',days(r.growthSeconds));
      if (r.wildGrowthSeconds) put('野生生长时间',days(r.wildGrowthSeconds));
      const hang=hangCycles(r);
      if (hang!=null) {
        put('成熟后挂留',unit(hang,'周期')+'（自然掉落，未计突变和停长）');
        if (r.growthSeconds>0) put('驯化至首轮自然掉落',days(r.growthSeconds+r.age.maxAgeSeconds));
      } else if (r.crop?.products?.length) {
        put('自然掉落',r.age?.shouldGrowOld===false?'未启用常规老化，需按物种核实收取条件':'特殊收获机制或数据不足，需核实收取条件');
      }
      if (r.crop?.products?.length) put('配置收获量',joins(r.crop.products,x=>name(x.id)+' '+unit(x.quantity,x.unit === 'unit'?'份':'kg')));
      for (const x of r.inputs ?? []) put((x.kind==='fertilizer'?'施肥':'灌溉')+' · '+name(x.id),rate(x.kgPerSecond));
      for (const x of r.ambientInputs ?? []) put('环境吸入 · '+name(x.element),rate(x.kgPerSecond));
      for (const x of r.conversion?.inputs ?? []) put('转化消耗 · '+name(x.id),rate(x.kgPerSecond));
      for (const x of r.conversion?.outputs ?? []) put('转化产出 · '+name(x.element),rate(x.kgPerSecond));
      if (r.ambientInputs?.length || r.conversion) put('条件','吸入与转化是不同组件，不能相加。核对野生、浸没、气氛和实测吞吐。');
    }
  } else if (kind === 'food') {
    start('营养与保存');
    add('热量',r.kcalPerUnit,'kcal/份'); add('每份质量',r.kgPerUnit,'kg'); add('品质',r.quality);
    put('可腐败',r.canRot ? '是' : '否');
    if (r.canRot) {
      if (r.staleSeconds > 0) put('基础变陈时间',days(r.staleSeconds));
      if (r.spoilSeconds > 0) put('基础腐败时间',days(r.spoilSeconds));
      c('深度冷冻阈值',r.preserveTemperatureK); c('冷藏阈值',r.rotTemperatureK);
      put('判读','检查食物实际温度、周围介质与无菌状态。腐败时间受现场倍率影响。');
    }
    put('食用效果',namesOf('effect',r.effects));
  } else if (kind === 'recipe') {
    start('每批加工');
    put('设备',names(r.machines,name)); add('基础加工时间',r.timeS,'s');
    if (r.requiredTech) put('前置科技',lookup('tech',r.requiredTech));
    for (const [type,items] of [['投入',r.inputs],['产出',r.outputs]]) {
      for (const x of items) put((x.doNotConsume?'需备齐不消耗':type)+' · '+name(x.id),unit(x.amount,x.unit === 'unit' ? '件' : 'kg')+
        (x.alternatives?.length ? '，可选 '+names(x.alternatives.map(a=>a.id),name) : ''));
    }
    if (r.consumedHep) add('消耗辐射粒子',r.consumedHep);
    if (r.producedHep) add('产生辐射粒子',r.producedHep);
    put('实际节拍','基础时长不含运送、技能、作息、排队、取走产物与冷却液置换。');
  } else if (kind === 'geyser') {
    start('喷发与休眠范围');
    put('产物',name(r.element)); c('喷发温度',r.temperatureK); add('压制阈值',r.pressureKg,'kg/格');
    put('活跃期均值',fmt(r.minActiveAverageKgPerSecond)+' 至 '+unit(r.maxActiveAverageKgPerSecond,'kg/s'));
    put('单轮间隔',fmt(r.minIterationSeconds)+' 至 '+unit(r.maxIterationSeconds,'s'));
    put('喷发占比',pct(r.minEruptionFraction)+' 至 '+pct(r.maxEruptionFraction));
    put('完整年长',fmt(r.minYearSeconds/600)+' 至 '+days(r.maxYearSeconds));
    put('活跃占比',pct(r.minActiveFraction)+' 至 '+pct(r.maxActiveFraction));
    if (r.tuning) {
      start('地质调谐');
      const t = r.tuning;
      put('材料',name(t.material)+' '+unit(t.batchKg,'kg/批')); add('每批覆盖喷发',t.batchSeconds,'s');
      put('每层增产',pct(t.massFractionPerLayer)); add('每层升温',t.temperaturePerLayerK,'K'); add('最大层数',t.maxLayers);
      put('适用条件','模板范围不代表个体。用实测喷发速率、占空比和休眠时间计算，检查出口相态及过压。');
    }
  } else if (kind === 'rocket') {
    start('火箭组装');
    put('尺寸',r.widthCells+' × '+r.heightCells+' 格'); add('负担',r.performance?.burden);
    if (r.engine) {
      add('动力',r.performance?.enginePower); add('高度上限',r.engine.maxHeight,'格');
      put('推进剂',name(r.engine.fuelTag)); add('巡航消耗',r.performance.fuelPerHex,r.performance.fuelUnit==='kg'?'kg/格':'粒子/格');
      put('需要氧化剂',r.engine.requiresOxidizer ? '是' : '否');
      if (r.engine.requiresOxidizer) put('氧化剂倍率',list(Object.entries(r.engine.oxidizerEfficiencies ?? {}).map(([k,n]) => name(k)+' ×'+fmt(n))));
      c('尾气温度参数',r.engine.exhaustTemperatureK);
    }
    add('燃料容量',r.physicalFuelCapacityKg,'kg'); add('粒子容量',r.physicalParticleCapacity);
    add('氧化剂容量',r.oxidizerStorage?.capacityKg,'kg'); add('货舱容量',r.cargoCapacityKg,'kg');
    add('数据光盘消耗',r.dataBanksPerHex,'张/格'); add('光盘容量',r.dataBankCapacity,'张');
    if (r.topOnly) put('安装位置','顶部'); if (r.passengerModule) put('用途','乘员舱');
  } else if (kind === 'tech') {
    start('研发路径'); add('研究层级',r.tier);
    for (const [k,n] of Object.entries(r.costsByResearchType)) add(name(k),n,'点');
    put('前置科技',namesOf('tech',r.requiredTechIds)); put('解锁项目',names(r.unlockedItemIds,name));
  } else if (kind === 'room') {
    start('判定条件');
    for (const [i,x] of (r.constraints ?? []).entries()) put('条件 '+(i+1),x.name + (x.timesRequired>1?' ×'+x.timesRequired:''));
    put('复核','用房间覆盖图检查封闭、内部格数、设备和互斥条件，判定结果以当前游戏为准。');
  } else if (kind === 'skill') {
    start('学习与解锁'); put('复制人',name(r.model)); add('级别',r.tier+1);
    put('技能组编号',r.group); put('可作为兴趣',canBeInterest(r)?'是':'否'); add('士气期望增量',r.tier+1);
    put('前置技能',namesOf('skill',r.requires)); put('能力',list(r.perks ?? []));
  } else if (kind === 'trait') {
    start('特质与互斥'); put('分类',names(r.groups,g=>groups[g])); add('兴趣点修正参数',r.statBonus);
    put('禁止工作',list(r.disabled ?? [])); put('互斥特质',namesOf('trait',r.exclusive));
    put('忽略效果',namesOf('effect',r.ignored));
  } else if (kind === 'effect') {
    start('状态'); put('负面效果',r.bad?'是':'否');
    put('时长',r.seconds>0 ? days(r.seconds)+' / '+unit(r.seconds,'s') : '随状态变化或由其他逻辑移除');
  } else if (kind === 'item') {
    start('物品属性'); add(r.countable ? '每件质量' : '单位质量参数',r.massPerUnitKg,'kg');
    if (r.slot) put('装备位置',name(r.slot));
    if (r.plant) put('种成',name(r.plant));
    if (r.requiresBackWall) put('种植条件','需要背景');
    if (r.hatches) put('孵化为',name(r.hatches));
    if (r.shellRatio!=null) put('蛋壳比例',pct(r.shellRatio));
    put('免疫效果',namesOf('effect',r.immune));
    if (r.element) put('物质模板',name(r.element));
    put('原生分类',names(r.tags?.filter(t=>t!=='PedestalDisplayable'),name));
  } else if (kind === 'disease') {
    start('病菌生存条件');
    if (Number.isFinite(r.minGrowthK)) put('生长范围',range(r.minGrowthK,r.maxGrowthK));
    if (Number.isFinite(r.minViableK)) put('存活范围',range(r.minViableK,r.maxViableK));
    add('辐射灭菌参数',r.radiationKillRate); put('判读','还需核对介质、消毒与传播途径。');
  } else if (kind === 'sickness') {
    start('疾病'); put('传播途径',names(r.vectors,v=>vector[v] ?? v));
    if (r.durationSeconds>0) put('基础时长',days(r.durationSeconds)); if (r.recovery) put('恢复效果',lookup('effect',r.recovery));
  } else if (kind === 'mechanic') {
    start('怎么判断'); for (const [label,value] of r.checks) put(label,value);
  } else if (kind === 'guide') {
    start('工程攻略'); put('检索词',list(r.keywords)); put('蓝图',list(r.blueprints));
  } else if (kind === 'calc') {
    start('计算依据'); put('算法',r.formula); put('范围',r.note);
  }
  if (r.modifiers?.length) {
    start('原生属性修正');
    for (const x of r.modifiers) put(attrs[x.id] ?? x.id,fmtChange(x));
  }
  if (r.dlc?.length || r.materialPacks?.length || r.relatedPacks?.length) {
    start('内容包');
    put('配置要求',names(r.dlc,packName)); put('涉及原料',names(r.materialPacks,packName)); put('涉及解锁项',names(r.relatedPacks,packName));
  }
  return result.filter(g => g.rows.length);
}
