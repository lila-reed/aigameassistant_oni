import { skillPlan } from './oni_reference_skills.js';
import { researchLinks,researchPlan,radboltPlan } from './oni_reference_research.js';
import { grubfruitProgress,compareHarvest,hangCycles,harvestTiming } from './oni_reference_harvest.js';
import { waterTreatment } from './oni_reference_water.js';
import { planSweep } from './oni_reference_sweep.js';
import { planTransfers,transportState } from './oni_reference_transfers.js';
import { climateEligible,planClimate } from './oni_reference_climate.js';
import { plantSite } from './oni_reference_site.js';
import { diagnosePlant } from './oni_reference_atmosphere.js';
import { wallExchange } from './oni_reference_heat.js';
import { rocketPlan } from './oni_reference_rocket.js';
import { geyserPlan } from './oni_reference_geyser.js';
import { reservePlan } from './oni_reference_reserve.js';
import { ranchPlan } from './oni_reference_ranch.js';
import { canBalance, examples, feedChoices, objectKeys, productionPlan, standardCrop, validNumber } from './oni_reference_flow.js';
import { celsius } from './oni_reference_values.js';

const number = (key,label,example,min=0,max=1e8,integer=false) => ({key,type:'number',label,example,min,max,integer});
const positive = (key,label,example) => number(key,label,example,1e-8);
const temperature = (key,label,example) => number(key,label,example,-273.15,100000);
const amount = (key,label,example) => number(key,label,example,1,1e5,true);
const percent = (key,label,example=100) => number(key,label,example,0.00001,100);
const bool = (key,label,example=false) => ({key,label,example,type:'boolean'});
const choice = (key,label,example,source,filter) => ({key,label,example,type:'choice',source,filter});
const optional = field => ({...field,optional:true});
const complex = (key,type,label,example,help) => ({key,type,label,example,help});
const make = (id,title,summary,keys,formula,fields,run,extra={}) =>
  ({id,title,summary,keywords:keys.split(' '),formula,fields,run,...extra});
const isLiquid = t=>t.state==='liquid' && t.specificHeat>0;
const usable = t=>t.specificHeat>0 && t.state!=='vacuum';
const ceil = n=>Math.ceil(n-Math.min(1e-5,n*1e-7));
const need = (v,message) => { if(!v) throw new Error(message); };
const byKind = (...kinds) => item => kinds.includes(item.kind);
const optionLabels = { DivergentCropTended:'甜素甲虫照料（+5%）',DivergentCropTendedWorm:'虫果果虫照料（+50%）', unchecked:'未核对',occupied:'路径有占用',cleared:'已清场并核实隔离',supported:'已核对满足',unsupported:'已核对不满足', second:'每秒',cycle:'每周期',none:'无',Fertilizer:'肥料',LiquidOxygen:'液氧',OxyRock:'氧石' };

export function fieldChoices(ref,f,input={}) {
  if (f.source==='transport') return [...ref.native.keys()].filter(id=>transportState(ref,id)).map(id=>[id,ref.name(id)]);
  if (f.source==='cluster') return ref.data.clusters.map(t=>[t.id,t.name+' · '+t.id]);
  if (f.source==='diet') return feedChoices(ref,input.critter);
  if (Array.isArray(f.source)) return f.source.map(key=>[key,optionLabels[key] ?? ref.name(key)]);
  const map = ref.raw[f.source];
  if (!map) return [];
  return [...map.values()].filter(row=>!f.filter || f.filter(row,input))
    .map(row=>[row.id,ref.byId.get(f.source+':'+row.id)?.title ?? row.name]);
}

export function sampleInputs(spec) {
  return structuredClone(Object.fromEntries(spec.fields.filter(f=>f.example!==undefined).map(f=>[f.key,f.example])));
}

export function describeCalculator(ref,spec) {
  const example = sampleInputs(spec);
  return {id:'calc:'+spec.id,title:spec.title,formula:spec.formula,note:spec.note,fields:spec.fields.map(f=>{
    const {key,label,type,integer,min,max,optional,help} = f;
    const values = type==='choice' ? fieldChoices(ref,f,example) : null;
    return {key,label,type,...(integer&&{integer}),min,max,...(optional&&{optional}),help,
      ...(values && (values.length<=12 && f.source!=='diet' ? {options:values.map(v=>v[0])} :
        {source:f.source==='diet'?'critter.diet 的 consumed 编号':f.source==='transport'?'按质量运输的元素、固体物品或食物原生编号':f.source+' 原生编号'}))};
  }),example};
}

export function runCalculator(ref,id,input) {
  const item = ref.byId.get(id);
  need(item?.kind==='calc','需要完整的计算器 ID，可先搜索 calc 类别。');
  const spec = item.row;
  objectKeys(input,spec.fields.map(f=>f.key),'计算参数');
  for (const f of spec.fields) {
    if (f.optional && !Object.hasOwn(input,f.key)) continue;
    need(Object.hasOwn(input,f.key),'缺少 '+f.label+'（'+f.key+'）。');
    const v = input[f.key];
    if (f.type==='number') validNumber(v,f.min,f.max,f.label,f.integer);
    else if (f.type==='boolean') need(typeof v==='boolean',f.label+' 应为 true 或 false。');
    else if (f.type==='choice') need(fieldChoices(ref,f,input).some(([key])=>key===v),'请核对 '+f.label+' 的原生编号和适用条件。');
    else if (f.type==='knownSkills' || f.type==='interests') need(Array.isArray(v) && v.length<=ref.raw.skill.size,f.label+'应为不超过技能总数的数组。');
    else if (f.type==='knownTechs') need(Array.isArray(v) && v.length<=ref.data.techs.length,'已完成项应为不超过科技总数的数组。');
    else need(Array.isArray(v) && v.length<=32 && (['targets','routes','progress'].includes(f.type)||v.length>0),f.label+' 应为不超过 32 项的数组。');
  }
  const result = spec.run(input);
  need(result && typeof result==='object','计算器没有返回结果。');
  JSON.stringify(result,(_,v)=>{
    if (typeof v==='number' && !Number.isFinite(v)) throw new Error('输入超出了可靠计算范围。');
    return v;
  });
  return result;
}

function checkPhase(row,n,warnings,label) {
  if ((row.highK!=null && n>=celsius(row.highK)) || (row.lowK!=null && n<=celsius(row.lowK))) {
    warnings.push(label+'已到或越过标称相变点。热量按原相比热外推，实际状态、相变缓冲和管道包量须另核。');
    return false;
  }
  return true;
}
const margins = (row,t) => ({
  toFreezingK:row.lowK!=null ? t-celsius(row.lowK) : null,
  toBoilingK:row.highK!=null ? celsius(row.highK)-t : null,
});

function flowModels(ref) {
  const {data,raw,process:machines} = ref;
  const el = id => raw.element.get(id);
  return [
    make('balance','生产链平衡','锁定台数或净流量，反求设备数量、供需、运行耗电与产热。',
      '生产线 生产链 供需平衡 反推 配方 物流 消耗 输出 物料 平衡 设备数量 ONI Canvas',
      '每种物料的净流量 = 各行（满载产出 − 投入）× 数量 × 开工率之和。待求数量由目标联立求解。',[
        choice('period','流量单位','second',['second','cycle']),
        complex('lines','lines','生产项',examples[0].lines,'每行 {id,count?,uptime?}。使用 building:、recipe:、plant:、food:、critter: 或 need:oxygen、need:food。省略 count 反求，uptime 取 0..1。动物加 food，活株供啃食加 graze:true，类别原料用 input 指定。'),
        complex('targets','targets','净流量目标',examples[0].targets,'每项 {id,rate}，原生物料 ID。正为输出，负为输入，0 为平衡。台数全固定时可填 []。'),
      ], input=>productionPlan(ref,input),{note:'同一物料按能互通计算。多条隔离管路请分开核算。',applies:item=>canBalance(ref,item),sources:['canvas']}),
    make('sweep','清扫器选址与遮挡','按实际供料格、种植砖和墙的位置，比较一台或两台自动清扫器的可达范围。',
      '自动清扫器 清扫臂 机械臂 送料 臂心 供肥 农砖 种植砖 农场 施肥 够不到 遮挡 布局 sweeper',
      '同一臂到供料点和接收点的横纵距离分别不超过 4 格，途中按离散直线检查实心格。每台占连续 3 个空格。先求覆盖数量最多，再取较少的臂。坐标从左下角 (0,0) 起。每臂的 targets 是建议分工，两臂之间的重叠只计一次。',[
        complex('layout','sweepLayout','房间剖面',['..........','..........','.++++++++.','S++++++++.','#TTTTTTTT#'],
          '从上到下 1–32 行等宽字符串，每行 1–48 格。用 . 表示可建空格，+ 设备或植株占位，# 实心，S 唯一供料格，T 实心接收点，t 非实心接收点。共 1–32 个接收点。宽砖中心填 T，两侧填 #。按 y 从高到低逐行数，供料格所在行计入总高。'),
        bool('vertical','允许竖放清扫器',true),
      ],planSweep,{note:'只计算同一料源、最多两臂的几何候选。交付还取决于实际储存格、过滤、任务和供电。建好后等模拟刷新，再用 sweeper_reach 和接收端库存核实。',
        links:['building:SolidTransferArm','building:FarmTile','building:WideFarmTile','book_farm_expansion','book_aquaculture','calc:shipping'],sources:['sweeper']}),
    make('shipping','跨区供需与运输瓶颈','按线路方向、有效容量和接收优先级分配一种物料，区分产能不足与运不出去的余量。',
      '配送 运输 通道 物流 线路 流量 跨区 供给 优先级 瓶颈 分流 中转 供水',
      '各站先自用，再按优先级 9 至 1 依次增加可接收量。线路按单向容量约束，可中转。运输缺口 = 实际缺口 − 完全连通时的缺口。extraLineGain 是单独并联一条满包线路能减少的总缺口，各项不能相加。',[
        choice('material','物料','Water','transport'),choice('period','计量周期','second',['second','cycle']),
        complex('sites','sites','各站供需',[
          {name:'净水池',supply:14,demand:0,priority:5},{name:'中转',supply:0,demand:0,priority:5},
          {name:'制氧区',supply:0,demand:5,priority:9},{name:'农田',supply:0,demand:7,priority:4},
        ],'2 至 16 站。{name,supply,demand,priority} 依次为唯一名称、供给、需求、接收优先级整数 1 至 9，9 最高。'),
        complex('routes','routes','单向线路',[
          {from:1,to:2,capacity:10},{from:2,to:3,capacity:10},{from:2,to:4,capacity:10},
        ],'0 至 32 条 {from,to,capacity}。站号从 1 开始。容量与全体供需均用 kg/s 或 kg/周期。'),
      ],i=>planTransfers(ref,i),{note:'只算单物料的稳态可行流量，不自动补给或外排。同级方案可能不唯一。未模拟管道白绿口、混流、相变、装卸间歇或迁移延迟。',
        links:['calc:balance','calc:throughput','book_pipe_balance','book_module_scale','book_pump_energy','book_rail_heat'],sources:['transport']}),
    make('waterline','混水直连与净水产量','输入五种来水的平均流量，算清水、盐、砂耗和两道工序各要几台机器。',
      '脱盐器 净水器 盐水 浓盐水 污水 污染水 污染浓盐水 净水 混水 直通 筛选器 混合 分流 过滤介质 砂 污染土 盐 产水量 直连 清盐 盐仓',
      '每千克盐水分出 0.07 kg 盐，两种浓盐水各分出 0.30 kg 盐。污染浓盐水先脱盐，其余 70% 进入净水工序。每处理 5 kg 污染水用 1 kg 过滤介质，产生 0.2 kg 污染土。台数按各自待加工量与可用工时取整。',[
        optional(number('water','清水 kg/s',1,0,1e5)),optional(number('dirtyWater','污染水 kg/s',2,0,1e5)),
        optional(number('saltWater','盐水 kg/s',2,0,1e5)),optional(number('brine','浓盐水 kg/s',1,0,1e5)),
        optional(number('murkyBrine','污染浓盐水 kg/s',1,0,1e5)),optional(percent('uptimePercent','每台可用于加工的时间 %',90)),
        optional(number('measuredKgPerS','同配比单线实测处理量 kg/s，填 0 跳过',0,0,data.packetsKg.liquid)),
        optional(number('storedSaltKg','待查单台机内已有盐 kg',0,0,1000)),
      ],i=>waterTreatment(ref,i),{note:'仅计列出的水类，未填流量按 0。污染浓盐水来自水生包。两机之间可直接接管。经过设备的清水仍需电网可用。单线实测用同配比、持续有料且末端可排时，扣除在途和库存变化的平均进料处理量。清盐按单台 945 kg 估算。均分按名义台数，满载按同配比的含盐原料满产。工人可提前清盐。另核供砂、温度和病菌。',
        applies:i=>i.kind==='building'&&['Desalinator','WaterPurifier'].includes(i.key),
        links:['mechanic:waterline','building:Desalinator','building:WaterPurifier','element:MurkyBrine','book_water_vents','calc:throughput','calc:geyser'],
        sources:['aquatic','desalination','sieve']}),
    make('spom','制氧与氢电','从呼吸和外送需求反推电解器、水、气泵和可用氢电。',
      'SPOM 高压制氧 氧气消耗 电解器 氢气发电 自供电 制氧机 气泵',
      '目标氧量 ÷ 单台产氧率得到满载当量。气泵分开计算，氢电抵扣运行平均功率。',[
        amount('dupes','呼吸人数',8), positive('grams','每人耗氧 g/s',100),
        number('exportKgPerS','额外外送 kg/s',0),percent('uptimePercent','电解器开工率 %',90),
        number('hydrogenUse','供发电的氢气比例 %',100,0,100), number('otherW','其他平均负载 W',0),
      ],i=>{
        const cell=machines.get('Electrolyzer'), pump=raw.building.get('GasPump'), gen=machines.get('HydrogenGenerator');
        const oxygenKgPerS=i.dupes*i.grams/1000+i.exportKgPerS;
        const active=oxygenKgPerS/cell.outputs.find(v=>v.id==='Oxygen').rateKgPerS;
        const hydrogenKgPerS=active*cell.outputs.find(v=>v.id==='Hydrogen').rateKgPerS;
        const waterKgPerS=active*cell.inputs.find(v=>v.id==='Water').rateKgPerS;
        const generators=hydrogenKgPerS*i.hydrogenUse/100/gen.inputs.find(v=>v.id==='Hydrogen').rateKgPerS;
        const oxygenPumps=oxygenKgPerS/pump.pumpKgPerS, hydrogenPumps=hydrogenKgPerS/pump.pumpKgPerS;
        const consumedW=cell.activePowerW*active+(oxygenPumps+hydrogenPumps)*pump.activePowerW+i.otherW;
        const generatedW=generators*gen.powerW, count=ceil(active*100/i.uptimePercent);
        return {oxygenKgPerS,hydrogenKgPerS,waterKgPerS,waterKgPerCycle:waterKgPerS*600,
          electrolyzers:count,activeEquivalent:active,oxygenPumps:ceil(oxygenPumps),hydrogenPumps:ceil(hydrogenPumps),
          hydrogenGenerators:ceil(generators),generatedW,consumedW,netW:generatedW-consumedW,
          simultaneousW:cell.activePowerW*count+(ceil(oxygenPumps)+ceil(hydrogenPumps))*pump.activePowerW,
          warnings:['泵按满包抽取，实际低压、混气与背压会影响结果。气泵台数按平均需求，核对疏峰储气与同时启动功率。',
            '供水、冷却、过滤等耗电需填入其他负载。开工率用于留出装机余量，按需停机。']};
      },{links:['building:Electrolyzer','building:GasPump','building:HydrogenGenerator','book_spom','book_hydra','book_hydra_bank']}),
    make('geyser','泉口调谐与休眠储备','核对产量、增温、耗材和断供期所需储量。',
      '泉口 火山 喷发 休眠 调谐 间歇泉 地质调谐仪 产水 年均 水泉 储量',
      '瞬时值 × 喷发占比 × 活跃占比 × (1 + 层数 × 每层增产率)。调谐材料按实际喷发时长摊销。',[
        choice('geyser','泉口类型','salt_water','geyser'),positive('rateKgPerS','未调谐喷发 kg/s',10),
        positive('eruptSeconds','单次喷发 s',300),positive('periodSeconds','含喷发间隔 s',600),
        positive('activeCycles','活跃周期数',60),positive('yearCycles','含休眠总周期数',100),
        number('layers','调谐层数',2,0,5,true),number('demandKgPerS','持续需求 kg/s',2),
      ],({geyser,...request})=>{
        const result = geyserPlan(raw.geyser.get(geyser),request);
        result.temperatureC=celsius(result.temperatureK);
        const element=el(result.element);
        if (element) checkPhase(element,result.temperatureC,result.warnings,'调谐后产物温度');
        if (!result.sustainable) result.warnings.push('长期赤字无法靠一次扩库解决。');
        return result;
      },{applies:byKind('geyser'),links:['building:GeoTuner','book_geotuning'],sources:['geo','vents']}),
    make('rocket','火箭组装与航程','检查堆叠高度、有效载荷、氧化剂、驾驶条件与单次航程。',
      '火箭 航程 太空 眼冒金星 乘员舱 引擎 航速 前锥 推进剂 氧化剂',
      '基础巡航速度 = 总动力 ÷ 总负担。航程按燃料、等效氧化剂和必要光盘中最先耗尽的一项取整。',[
        complex('modules','modules','模块从下往上',['KeroseneEngineClusterSmall','SmallOxidizerTank','HabitatModuleSmall'],'原生模块 ID 数组，先放引擎，最后放前锥。'),
        number('fuel','实际燃料 kg 或粒子数',450),choice('oxidizer','氧化剂','OxyRock',['none','OxyRock','LiquidOxygen','Fertilizer']),
        number('oxidizerKg','氧化剂 kg',225),number('piloting','人工驾驶属性',0,0,1000),number('dataBanks','数据光盘',0,0,10000,true),
      ],i=>rocketPlan(data.rockets,{...i,oxidizer:i.oxidizer==='none'?undefined:i.oxidizer}),
      {applies:byKind('rocket'),editions:['EXPANSION1_ID'],sources:['astronaut','rockets'],links:['book_spaceflight','book_colonization']}),
  ];
}
function biologyModels(ref) {
  const {data,raw} = ref;
  const adult = t => !/Baby|Egg/.test(t.id) && t.kcalPerSecond>0 && feedChoices(ref,t.id).length>0;
  const harvestable = p=>standardCrop(p) && p.crop.products.some(x=>raw.food.get(x.id)?.kcalPerUnit > 0);
  return [
    make('climate','农牧温区与楼层布局','把作物和动物按实际楼层排列，查找冷热夹层。用星群起点预筛，也可填入现场温度范围。',
      '冷热夹层 温控分区 农牧 温区 养殖楼层 冷区 开局温度 热区 种植温度 混养 星群 生态温区',
      '植物用生长与存活区间的交集，动物按环境目标和外界致伤边界筛查，未填目标时只列候选。两端内收余量后与目标取交集，按上限从低到高分成可共用设定点的最少组。',[
        choice('cluster','星群起点','CER-C','cluster'),
        number('marginC','两端各留余量 °C',2,0.1,100),
        optional(temperature('measuredLowC','实测低温 °C')),optional(temperature('measuredHighC','实测高温 °C')),
        complex('layers','layers','按现有或拟建顺序排列楼层',[
          {id:'plant:CarrotPlant'},{id:'plant:SpiceVine'},{id:'plant:ColdWheat'},{id:'critter:IceBelly',targetLowC:-36,targetHighC:-20}],
          '按相邻顺序传 1 至 16 个 {id:"plant:…" 或 "critter:…"}。各层可加 targetLowC 和 targetHighC 限制目标，动物可加 bodyC。'),
      ],input=>planClimate(ref,input),{note:'实测上下限会同时替换生成温区。比较值只代表这片区域。植株本体和环境可能不同温。动物体温另判，真空环境不适用。温区组数只考虑温度约束，不计算漏热和制冷能力。',
        applies:t=>climateEligible(t)||t.kind==='cluster'||t.kind==='world'&&!!t.row.starts?.length,
        links:['mechanic:start_climate','mechanic:insulation','book_ranch_stack'],sources:['farm','bammoth','worldTraits']}),
    make('atmosphere','逐格诊断植物环境','分清杂气、压力平滑与植物本体温度。不会根据单帧判定实际萎蔫。',
      '气压 低气压 过压 羽叶果薯 杂气 枯萎 萎蔫 生长条件 逐格 诊断 农业',
      '只平均允许的非固体占格。介质分数和压力分别按 0.7 × 旧值 + 0.3 × 新值逐步更新。',[
        choice('plant','植物','CarrotPlant','plant',r=>!!r.pressure?.cellOffsets?.length),
        complex('cells','cells','每一占格的元素和质量',[{element:'Oxygen',kg:1},{element:'Methane',kg:0.001}],
          '按偏移顺序给 {element,kg}。浅液格上方不在植株占格内时，可补 aboveElement 原生编号。'),
        optional(temperature('plantC','植株本体 °C',-35)),
        optional(choice('support','支撑面检查','unchecked',['unchecked','supported','unsupported'])),
        optional(number('lux','原点亮度 lux',undefined,0,1e9,true)),
        optional(number('radiation','原点辐射 rad/周期',undefined,0,1e9)),
        optional(number('priorKg','上次平滑压力 kg/格',undefined)),optional(number('priorSafe','上次介质安全分数 0–1',undefined,0,1)),
        optional(number('steps','相同输入持续的采样次数',undefined,1,10000,true)),
      ],({plant,cells,...rest})=>{
        const row=raw.plant.get(plant);
        const entries=cells.map((v,i)=>{
          objectKeys(v,['element','kg','aboveElement'],'占格 '+(i+1));
          const e=raw.element.get(v.element);
          need(e,'第 '+(i+1)+' 格缺少有效元素 ID。');
          validNumber(v.kg,0,1e9,'每格质量');
          need(e.state!=='vacuum'||v.kg===0,'真空必须填 0 kg。');
          return {...v,solid:e.state==='solid'};
        });
        return plantSite(ref,row,entries,rest,diagnosePlant(row,{...rest,cells:entries}));
      },{note:'留空历史项只算当前占格，不假定已平衡。上次压力可填实测的平滑值，介质分数不能用是或否代填。outlook 仅表示输入持续不变时越过压力预警线的采样次数，不能推断实际萎蔫时间。',applies:item=>item.kind==='plant'&&!!item.row.pressure?.cellOffsets?.length,
        links:['mechanic:atmosphere'],sources:['farm','squashCN']}),
    make('ranch','动物与饲料','按动物实际代谢估算活株数、肥灌、实物饲料、空间和副产物。',
      '养殖 绒玛兔 绒犸兔 喂养 牧场 饲料 羽叶果薯 壁虎 哈奇 帕库鱼 代谢',
      '满代谢消耗 × 代谢比例 × 只数 ÷ 该食谱热量密度。活株另除以每株有效生长量后向上取整。',[
        choice('critter','成年动物','IceBelly','critter',adult),choice('food','单一饲料','CarrotPlant','diet'),
        amount('count','成年数量',6),number('metabolismPercent','实际代谢 %',100,0.0001,10000),
        number('availabilityPercent','活株有效生长 %',100,1,100),bool('wildPlants','吃野生植物'),
      ],input=>ranchPlan(data,input),{applies:item=>item.kind==='critter'&&adult(item.row),
        note:'实物饲料填生长 100%，不勾选野生。选活株时，请核对恢复期和每株的可达性。',links:['plant:CarrotPlant','mechanic:insulation','book_ranch_feed'],sources:['bammoth','squash','pacu','drecko']}),
    make('grubfruit','虫果芽转种与剩余生长期','比较同一块农砖的两次进度，算剩余授粉效果能省多久。每日供给要再核实首熟、掉果和再转种。',
      '贫瘠虫果芽 虫果芽 甜素甲虫 虫果果虫 成熟 转种 照料 授粉 加速 进度 倒退 生长时间 掉果',
      '折算生长秒数 = 物种的基础生长期 × 成长百分比。当前照料只覆盖剩余有效时间，提前成熟就停止计入。',[
        choice('beforePlant','上次物种','WormPlant',['WormPlant','SuperWormPlant']),
        number('beforePercent','上次成长 %',21.09,0,100),
        choice('afterPlant','当前物种','SuperWormPlant',['WormPlant','SuperWormPlant']),
        number('afterPercent','当前成长 %',10.60,0,100),
        positive('elapsedSeconds','两次间隔，游戏秒',2.77),
        optional(choice('effect','当前明确生效的照料','none',['none','DivergentCropTended','DivergentCropTendedWorm'])),
        optional(number('remainingSeconds','本次照料剩余秒数',0,0,600)),
        optional(number('ageProgress','成熟后年龄进度 0–1，未熟或未知留空',undefined,0,1)),
      ],i=>grubfruitProgress(ref,i),{
        note:'只适用于同一茬驯化植株。输入百分数 21.09 表示 21.09%。若读不到照料，选无并将剩余秒数填 0。已熟后只用正在推进的 farm.age.progress 算挂果时间。',
        applies:item=>['WormPlant','SuperWormPlant','DivergentBeetle','DivergentWorm'].includes(item.key),
        links:['mechanic:grubfruit','plant:WormPlant','plant:SuperWormPlant','critter:DivergentBeetle','critter:DivergentWorm','book_ranches'],
        sources:['grubfruit','plant']}),
    make('croptime','采收与自然掉落','比较成熟就收和留到自然掉落的速度，核算指定周期里能收几轮，以及要多少株才能保持同样产量。',
      '采收 收获 掉落 掉果 自动收获 挂留 脱落 每轮 等待 周期 粘胶棕榈 粘胶木材 产量 掉木 收成',
      '一轮用时 = 成熟时间 + 挂留时间。长期平均产量 = 单株收获量 × 株数 ÷ 一轮用时。期内产量只算整轮。',[
        choice('plant','作物','DewPalm','plant',p=>standardCrop(p)&&hangCycles(p)!=null),
        amount('plants','种植株数',3),positive('spanCycles','从种下算起的周期数',30),
        percent('growthPercent','有效生长 %',100),bool('wild','野生植株'),
      ],i=>compareHarvest(raw.plant.get(i.plant),i),{
        note:'按未突变、未被啃食且能自行掉落的标准作物估算。首轮从播种开始。需要口粮储备时，另查口粮反推。',
        applies:item=>item.kind==='plant'&&standardCrop(item.row)&&hangCycles(item.row)!=null,
        links:['plant:DewPalm','plant:BasicSingleHarvestPlant','calc:harvest','book_aquaculture','book_irrigation_heat','book_farm_expansion'],
        sources:['gumPalm','plant']}),
    make('harvest','从口粮反推种植面积','按基础食物热量、利用率和损耗估算供养人数、首茬和补给需求。',
      '种植 食物 热量 口粮 米虱木 亩产 人口 农业 农场 农田',
      '成熟周期 = 标称生长周期 ÷ 生长比例。收获间隔 = 成熟周期 + 等待周期。每株有效 kcal/周期 = 收获热量 × (1 − 损耗) ÷ 收获间隔。',[
        choice('plant','可直接供餐作物','BasicSingleHarvestPlant','plant',harvestable),
        amount('dupes','需要供餐的人数',6),positive('kcal','每人每周期 kcal',1000),
        percent('growthPercent','有效生长 %',90),number('lossPercent','采收和储藏损耗 %',5,0,99.99),bool('wild','野生植株'),
        optional(number('waitCycles','成熟后每轮等待周期',0)),optional(bool('naturalDrop','按自然掉落计时（等待填 0）')),
      ],i=>{
        const p=raw.plant.get(i.plant);
        const timing=harvestTiming(p,i);
        const total=p.crop.products.reduce((s,v)=>s+(raw.food.get(v.id)?.kcalPerUnit ?? 0)*v.quantity,0);
        need(total>0,'需要可直接计入热量的收获物和明确生长时间。');
        const {harvestIntervalCycles}=timing;
        const firstHarvestCycles=harvestIntervalCycles, kcalPerPlantCycle=total/harvestIntervalCycles*(1-i.lossPercent/100);
        const demandKcalPerCycle=i.dupes*i.kcal,plants=ceil(demandKcalPerCycle/kcalPerPlantCycle);
        return {plants,kcalPerPlantCycle,demandKcalPerCycle,availableKcalPerCycle:plants*kcalPerPlantCycle,firstHarvestCycles,...timing,
          interimKcal:firstHarvestCycles*demandKcalPerCycle,inputs:i.wild?[]:(p.inputs ?? []).map(x=>({id:x.id,fullKgPerCycle:plants*x.kgPerSecond*600})),
          warnings:[...(p.id==='SuperWormPlant'?['按转化后的虫果芽估算。照料加速只在效果生效期间计入。须另核照料时机、收获后重置和首茬延迟。']:[]),...(i.naturalDrop?['按未突变的标准植株自然掉落估算。途中啃食、停长与搬运需另核。']:timing.configuredHangCycles!=null&&timing.waitCycles>timing.configuredHangCycles?['自定等待超过标准植株的挂留时长。核对是否已落地，避免把搬运时间计入生长间隔。']:[]),'等待只计成熟后延误下轮生长的时间。等待期间仍可能用水耗肥。','按原始收获物计算，不含烹饪或配菜。仅使用允许直接食用且可送达的热量。','第一茬前应另留整地、搬运和烹饪时间。肥灌列的是种满后满速用量。']};
      },{applies:item=>item.kind==='plant'&&harvestable(item.row),links:['calc:croptime','book_crops','book_farm_expansion','book_irrigation_heat','book_first_five','book_frozen_pantry']}),
  ];
}

function thermalModels(ref) {
  const {raw,data,process:machines} = ref;
  const el=id=>raw.element.get(id);
  const metal = r => r.machines.includes('MetalRefinery') && r.outputs.length===1 &&
    r.outputs[0].unit==='kg' && el(r.outputs[0].id)?.highK>0;
  const at=machines.get('LiquidConditioner'),turbine=machines.get('SteamTurbine2');
  return [
    make('wall','天然背景墙同格换热','核算热容、封闭平衡温度及有限时间的同格传热估计。',
      '背景墙 背墙 换热 热量 传热 天然背墙 真空 绝热',
      '热容 C = kg × 比热。热量上限由两侧温差与热容求得。社区模型每 0.2 秒按几何平均导热率与背墙限幅复算，气固倍率 25。',[
        choice('wall','背墙材料','Salt','element',t=>t.state==='solid' && usable(t)),positive('wallKg','背墙 kg',200),
        temperature('wallC','背墙 °C',65),choice('front','前景介质','Water','element'),
        number('frontKg','前景 kg',50),temperature('frontC','前景 °C',20),number('seconds','观察时间 s',60),
      ],i=>{
        need(i.front!=='Vacuum'||i.frontKg===0,'真空前景应填 0 kg。');
        const result=wallExchange(data.elements,i);
        if (!result.ok) throw new Error(result.warnings.at(-1));
        return result;
      },{note:'正值表示背墙向前景放热。与实际装置比较时，另查物料流动、周边传热和相变。',links:['mechanic:backwall','book_natural_backwall'],sources:['wall','heat']}),
    make('heat','显热与温控负荷','根据质量、比热和温差计算单批热量及持续加热或制冷功率。',
      '比热 DTU 热量 功率 显热 降温 热负荷 传热',
      'Q = m × c × (目标温度 − 初温)。每秒移热量 = Q ÷ 用时。',[
        choice('element','介质','Water','element',usable),positive('massKg','质量 kg',1000),
        temperature('fromC','初温 °C',80),temperature('toC','目标温度 °C',20),positive('seconds','用时 s',600),
      ],i=>{
        const row=el(i.element),warnings=[];
        const initial=checkPhase(row,i.fromC,warnings,'初温'),final=checkPhase(row,i.toC,warnings,'目标温度');
        const energyKDTU=i.massKg*row.specificHeat*(i.toC-i.fromC);
        return {specificHeat:row.specificHeat,energyKDTU,rateKDTUPerS:energyKDTU/i.seconds,singlePhase:initial&&final,warnings};
      },{note:'热量为负时需移走热量。只算单相显热，电功率另看设备效率。',applies:item=>item.kind==='element'&&usable(item.row),sources:['heat']}),
    make('mix','同种物料混温','估算两批同相物料完全混合后的温度和相变余量。',
      '混合 混温 水池 储液库 回流 热容',
      '混合温度 = (质量 A × 温度 A + 质量 B × 温度 B) ÷ 总质量。',[
        choice('element','同一种元素','DirtyWater','element',usable),positive('massA','第一批 kg',800),temperature('aC','第一批 °C',15),
        positive('massB','第二批 kg',200),temperature('bC','第二批 °C',65),
      ],i=>{
        const e=el(i.element),warnings=[];
        checkPhase(e,i.aC,warnings,'第一批');checkPhase(e,i.bC,warnings,'第二批');
        const massKg=i.massA+i.massB, finalC=(i.massA*i.aC+i.massB*i.bC)/massKg;
        return {massKg,finalC,...margins(e,finalC),warnings};
      },{note:'假定同种物料完全混合且无散热。不要套用到不同元素、分层液池或仍在管中的独立包。',links:['book_buffer_loop','book_volcano_boiler']}),
    make('coolant','液冷机移热与旁通','比较冷却液、入口包温和流量，核对冻管余量与平均耗电。',
      '冷却 冷媒 液冷机 液温调节器 超冷剂 AT 旁通 爆管 热量',
      '单包降温按机型固定。开机移热 = 流量 × 比热 × 温差。开工率只缩放平均移热与耗电。',[
        choice('element','冷却液','DirtyWater','element',isLiquid),temperature('inletC','最冷入口包 °C',20),
        number('rateKgPerS','运行时流量 kg/s',10,1e-7,data.packetsKg.liquid),
        percent('uptimePercent','开工率 %',100),number('marginK','目标防冻余量 K',3),
      ],i=>{
        const e=el(i.element),warnings=[];
        const activeKDTUPerS=-at.temperatureDeltaK*e.specificHeat*i.rateKgPerS;
        const outletC=i.inletC+at.temperatureDeltaK;
        checkPhase(e,i.inletC,warnings,'入口');checkPhase(e,outletC,warnings,'出口');
        const minimumInletC=e.lowK==null?null:celsius(e.lowK)-at.temperatureDeltaK+i.marginK;
        if (minimumInletC!=null && i.inletC<minimumInletC) warnings.push('最冷入口低于目标余量对应的阈值，应旁通或先混温。');
        warnings.push('探头须读将要进入冷机的包。热端需要独立排热。');
        return {outletC,minimumInletC,...margins(e,outletC),activeKDTUPerS,averageKDTUPerS:activeKDTUPerS*i.uptimePercent/100,
          activeW:at.activePowerW,averageW:at.activePowerW*i.uptimePercent/100,warnings};
      },{applies:item=>item.kind==='element'&&isLiquid(item.row),links:['building:LiquidConditioner','book_aquatuner_bypass'],sources:['cooling']}),
    make('refinery','金属精炼器单炉温升','按具体配方核算冷却液出口、热量和下一炉余量。',
      '炼钢 金属精炼器 冷却液 热量 石灰 炸管 温升',
      '入液热量 = 产品质量 × 比热 × (标称熔点 − 设定出料温度) × 传热系数。温升 = 入液热量 ÷ 该批冷却液热容。',[
        choice('recipe','单一金属配方','MetalRefinery_I_Iron_RefinedCarbon_Lime_O_Steel','recipe',metal),
        choice('coolant','冷却液','Petroleum','element',isLiquid),temperature('inletC','实际入口 °C',40),
        amount('batches','同批液体连续回用炉数',1),
      ],i=>{
        const r=raw.recipe.get(i.recipe), b=raw.building.get('MetalRefinery'), o=r.outputs[0],m=el(o.id),fluid=el(i.coolant);
        const energyKDTU=o.amount*m.specificHeat*(m.highK-b.productK)*b.coolantHeatFraction;
        const deltaK=energyKDTU/(b.coolantKg*fluid.specificHeat), outletC=i.inletC+deltaK*i.batches;
        const warnings=['单相外推。假设同批液体均匀回流且中间不散热。实际排包、残液、混合和散热另核。'];
        const valid=checkPhase(fluid,i.inletC,warnings,'冷却液入口') && checkPhase(fluid,outletC,warnings,'冷却液出口');
        return {product:o.id,productKg:o.amount,inputs:r.inputs.map(x=>({id:x.id,kgPerBatch:x.amount})),
          coolantKg:b.coolantKg,energyKDTU,deltaK,outletC,singlePhase:valid,...margins(fluid,outletC),
          baseWorkSeconds:r.timeS*i.batches,nominalKWh:b.activePowerW*r.timeS*i.batches/3600000,warnings};
      },{applies:t=>t.kind==='recipe'&&metal(t.row),links:['building:MetalRefinery','element:Steel','book_steel'],sources:['refinery']}),
    make('turbine','蒸汽涡轮机功率与回热','按蒸汽温度、实际流量和机身温度核对发电上限与冷却需求。',
      '蒸汽机 汽轮机 涡轮机 ST 发电 过热 回热 热量删除',
      '未强化的理论功率随进汽与出水温差、有效流量线性变化，封顶于额定值。机身吸热另加自身发热。',[
        temperature('steamC','蒸汽 °C',200),number('rateKgPerS','开机实收蒸汽 kg/s',2,0,turbine.inputs[0].rateKgPerS),
        temperature('bodyC','机身 °C',80),percent('uptimePercent','运行时间 %',100),
      ],i=>{
        const warnings=['假设各口同温、供汽与排水均畅通，未计电力站加成和设备外部吸热。'];
        const ready=i.steamC>=celsius(turbine.minimumSourceTemperatureK) && i.bodyC<celsius(turbine.maximumBuildingTemperatureK) && i.rateKgPerS>0;
        if (!ready) warnings.push('进汽温度、机身温度或流量未满足工作条件。');
        const out=celsius(turbine.outputs[0].temperatureK), delta=i.steamC-out;
        const fraction=i.rateKgPerS/turbine.inputs[0].rateKgPerS * delta/(celsius(turbine.idealSourceTemperatureK)-out);
        const activeW=ready?turbine.powerW*Math.min(1,fraction):0;
        const steamHeatKDTUPerS=ready?i.rateKgPerS*el('Steam').specificHeat*delta:0;
        const bodyHeatKDTUPerS=ready?(steamHeatKDTUPerS*turbine.wasteHeatToTurbineFraction+turbine.selfHeatKDTUPerS):0;
        return {ready,activeW,averageW:activeW*i.uptimePercent/100,steamHeatKDTUPerS,bodyHeatKDTUPerS,
          netRemovalKDTUPerS:steamHeatKDTUPerS-bodyHeatKDTUPerS,waterKgPerCycle:ready?i.rateKgPerS*6*i.uptimePercent:0,warnings};
      },{links:['building:SteamTurbine2','element:Steam','book_steam_return'],sources:['turbine']}),
  ];
}

export function calculators(ref) {
  const unlock=researchLinks(ref);
  return [...flowModels(ref),...biologyModels(ref),...thermalModels(ref),
    make('skills','技能前置、经验与士气','按复制人类型合并技能前置，核对空闲技能点、下一点经验门槛和学习后的士气。',
      '兴趣 经验值 复制人 技能点 前置技能 士气需求 士气期望 职业 分工 应用科学研究 机电工程 学习 研究员 仿生',
      '新学每项占 1 点，期望按技能等级累加，命中兴趣每项增加 1 士气。第 n 个自然点约需累计 150000 × (n ÷ 15)^1.44 经验。',[
        complex('targets','skillGoals','目标技能',['AtomicResearch'],'1 至 16 个原生技能编号或 skill:…，共用前置只算一次。'),
        optional(complex('mastered','knownSkills','已掌握技能',['Researching1','Researching2'],'含特质赠送技能。每项填原生技能编号或 skill:…，不反推前置。')),
        optional(complex('interests','interests','兴趣组',['Research'],'填技能条目的 group，如 Research。只计新增技能，仿生人和游泳无兴趣加成，缺省无加成。')),
        optional(number('availablePoints','可用技能点',0,0,1e6,true)),
        optional(number('experience','累计经验',13008,0,1e12)),
        optional(number('morale','当前士气',5,0,1000)),
        optional(number('expectation','当前士气期望',3,0,1000)),
        optional(number('xpPerSecond','每游戏秒实测经验增量',undefined,0,1e12)),
      ],input=>skillPlan(ref,input),{applies:byKind('skill'),
        note:'士气和期望应成对填写。累计经验与空闲点数分别读取，未填均按 0 估算。兴趣增加士气，期望仍按全额增加。用跨班次实测增速估时，另查工作禁令、职业管理、研究科技及设备。临界点请看游戏实值。',
        links:['skill:AtomicResearch','skill:Engineering1','calc:research','calc:radbolts','book_opening_crew']}),
    make('radbolts','材料研究与辐射粒子补给','从终端已存量和单发实收计算人力发生器所需原料，区分总批数与本轮上限。',
      '应用科学研究 核研究 人力辐射粒子发生器 材料研究终端 接合板 辐射粒子 铀矿 浓缩铀 催化剂 radbolt',
      '缺口为（剩余点数 − 本终端未入账小数）乘每点消耗，再扣现有库存。总批数按单发实收向上取整，本轮限额按空余容量除以单发标称值向下取整。',[
        number('remainingPoints','尚未入账的研究点总数',20,0,1e5),
        optional({...number('pendingPointFraction','本终端已做的小数点数',undefined,0,1),
          help:'同一终端继续研究，填 pendingPointFraction（0 至小于 1）。remainingPoints 填 costs.nuclear 减 spent.nuclear，未先扣小数。'}),
        choice('fuel','发生器配方','UraniumOre',['UraniumOre','EnrichedUranium']),
        number('stored','终端现有粒子',4.6,0,1e6),
        number('receivedPerShot','同路径单发实收',4.6,0,25),
        optional(choice('pathState','射线及穿透路径','unchecked',['unchecked','occupied','cleared'])),
        optional(number('queued','已排未发批数（含在制）',0,0,1e9)),
        optional(number('capacity','终端容量',100,.01,1e6)),
        optional(number('perPoint','每点消耗粒子',10,.01,1e4)),
      ],i=>radboltPlan(ref,i),{editions:['EXPANSION1_ID'],
        note:'示例用竖排工位实测单发 4.6。尚缺点数从材料研究成本中减去已入账投入。正在做的零头填到本终端已做的小数点数，只扣一次。换原料、方向、距离或接收端后先试一批。无人研究、无其他来源时取终端前后差。容量和每点消耗默认按本机 100 和 10。单配方定量订单填 count（含在制）。无限单、混合配方和在途另核。总需求含已排。扣已排后看清场条件下可追加数，路径有人则停发，未核实隔离时不下发。',
        applies:t=>t.kind==='building'&&['ManualHighEnergyParticleSpawner','NuclearResearchCenter','HEPBridgeTile'].includes(t.key),
        links:['mechanic:radbolts','calc:research','calc:skills','building:NuclearResearchCenter','building:ManualHighEnergyParticleSpawner','building:HEPBridgeTile','book_advanced_materials'],
        sources:['terminal','radbolts','manualRadbolts']}),
    make('research','科技路线与研究耗材','从多项科技或建筑反查解锁顺序，共用前置只计一次，分开计算四类点数和耗材。',
      '科研 科技树 研究点 前置科技 解锁顺序 研究站 超级计算机 材料研究终端 虚拟天象仪 数据磁盘 研究耗水',
      '从目标递归合并前置科技，扣除已完成项和各项已投入点数。按研究设备每点实际消耗核算，可选加入获取各类点数的设备解锁。',[
        complex('targets','researchGoals','研究目标',['building:LiquidConditioner','building:SteamTurbine2'],
          '1 至 32 个科技原生编号、tech:… 或有解锁记录的 building:…，多目标去重。'),
        optional(complex('completed','knownTechs','已完成科技',[],
          '已完成的科技编号数组，同步扣除其科技树前置，不推测已建的设备。')),
        optional(bool('includeStations','计入研究设备解锁',true)),
        optional(complex('spent','progress','已投入研究点',[],
          '未完成科技的进度数组，每项如 {id:"LiquidTemperature",basic:12,advanced:3}，可填 basic、advanced、nuclear、orbital。')),
      ],input=>researchPlan(ref,input),{applies:item=>unlock.has(item.id),editions:['EXPANSION1_ID'],
        note:'使用本机眼冒金星科技树，计入设备解锁时按常规自产研究点推算。技能、供电、设备建造、在途损耗和已有库存另核。任务或遗迹提供的额外点数需确认到账后再扣。顺序只给出一种解，实际研究队列由玩家决定。',
        links:['building:AdvancedResearchCenter','building:NuclearResearchCenter','building:DLC1CosmicResearchCenter','calc:radbolts','calc:skills'],
        sources:['station','computer','terminal','planetarium']}),
    make('power','电网同时负载与储能','分开核对支路峰值、发电缺口、电池漏电和停电续航。',
      '电力 电线 导线 储能 电池 电网 过载 续航',
      '峰值与线材容量比较。每秒缺口 = 平均耗电 + 电池漏电 − 平均发电。剩余电量 ÷ 缺口为支撑秒数。',[
        choice('wire','支路导线','WireRefined','building',b=>b.wireW>0),
        number('peakW','支路同时负载 W',1680),number('averageW','平均负载 W',800),
        number('supplyW','平均可用发电 W',600),choice('battery','蓄电池','BatterySmart','building',b=>b.batteryJ>0&&!b.generatorPowerW),
        number('batteries','电池数量',2,0,100000,true),number('chargePercent','可用电量 %',80,0,100),
      ],i=>{
        need(i.peakW>=i.averageW,'平均负载不能大于同时峰值。');
        const b=ref.raw.building.get(i.battery),ratingW=ref.raw.building.get(i.wire).wireW;
        const storedJ=b.batteryJ*i.batteries*i.chargePercent/100,leakW=(b.leakJPerS??0)*i.batteries;
        const deficitW=i.averageW+leakW-i.supplyW;
        const warnings=['按单一支路的最弱线材计算，变压器、跨网接入和突发用电需另核。'];
        if (i.peakW>ratingW) warnings.push('同时负载超过额定容量。增加电池不能解除线路过载。');
        return {ratingW,peakMarginW:ratingW-i.peakW,storedJ,leakW,deficitW,reserveSeconds:deficitW>0?storedJ/deficitW:null,warnings};
      },{applies:i=>i.kind==='building'&&!!(i.row.wireW||i.row.batteryJ),links:['book_power']}),
    make('reserve','库存与补给时机','用两次库存读数估计何时触及停机余量，并给运输和恢复留时间。',
      '库存 消耗 断供 能撑多久 净耗 阈值 补给 时机 余量 断气 断肥 误差',
      '净耗速 = 两次库存差 ÷ 间隔。可用量扣去停机余量。可等待时间还要减去补给提前量。',[
        number('beforeKg','第一次库存 kg',261.77),number('afterKg','第二次库存 kg',156.47),
        positive('elapsedSeconds','两次相隔 s',389.92),number('floorKg','停机时仍剩 kg',119.7),
        number('leadSeconds','补给与恢复预留 s',80),optional(number('uncertaintyKg','每次读数最大误差 ±kg',0.01)),
      ],reservePlan,{note:'两次都统计同一区域、同一物料，包含管道和设备库存。停机余量填同样布局的实测值。时间从第二次读数算起。误差只作用于两次库存读数。',
        links:['book_irrigation_heat','book_feed_reserve','calc:throughput','calc:atmosphere']}),
    make('throughput','管路与运输线容量','换算 g/s、kg/s、每周期用量和满包线路数。',
      '单位换算 速率 轨道 液管 气管 运输 容量 满包',
      '每周期质量 = 每秒速率 × 600。并联线路下限 = 所需速率 ÷ (额定速率 × 有效利用率)，向上取整。',[
        number('kgPerCycle','目标 kg/周期',3600),percent('utilization','预计可用带宽 %',80),
      ],i=>{
        const kgPerS=i.kgPerCycle/600,n=k=>ceil(kgPerS*100/i.utilization/ref.data.packetsKg[k]);
        return {kgPerS,gramsPerS:kgPerS*1000,liquidLines:n('liquid'),gasLines:n('gas'),railLines:n('solid'),
          warnings:['分别给出气、液、固三种假设的下限，只采用对应相态。未计分流、混气、堵塞和装卸间隔。']};
      },{links:['book_pump_energy','book_rail_heat','book_pipe_balance']}),
  ];
}
