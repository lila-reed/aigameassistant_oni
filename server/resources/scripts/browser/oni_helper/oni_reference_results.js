import { smooth } from '../../common/oni_helper/oni_reference_atmosphere.js';
import { researchView } from './oni_reference_research.js';
import { transferView } from './oni_reference_transfers.js';
import { sweepView } from './oni_reference_sweep_view.js';
import { climateView } from './oni_reference_climate.js';
import { fmt,unit } from '../../common/oni_helper/oni_reference_values.js';
import { wallExchange } from '../../common/oni_helper/oni_reference_heat.js';
import { el,anchor,table,urlFor,svgNode } from './oni_reference_ui.js';
import { balanceResult } from './oni_reference_production.js';

const stateNames={
  historyDependent:'阈值交叉，需查历史',normal:'范围内',warningLow:'偏低',warningHigh:'偏高',lethalLow:'越过致死下限',lethalHigh:'越过致死上限',
  insensitive:'对压力不敏感',boundary:'恰在边界',unknown:'未知',missing:'未知',unavailable:'缺少配置',
};
const state=v=>v==null?'未知':stateNames[v]??v;
const yes=v=>v==null?'未知':v?'是':'否';
const val=(n,u)=>n==null?'未知':unit(n,u);
const material=(ref,id)=>{
  const href=ref.native.get(id);
  return href?anchor(urlFor(href),'',ref.name(id)):ref.name(id);
};
function statGrid(rows) {
  return el('div','stats',rows.filter(Boolean).map(([label,value,unit])=>
    el('div','stat',el('span','',label),el('strong','',typeof value==='string'?value:val(value,unit)))));
}
function detailRows(title,rows) {
  return el('section','result-group',el('h3','',title),
    el('dl','metrics',rows.filter(Boolean).map(([k,v,u])=>el('div','metric',el('dt','',k),
      el('dd','',typeof v==='number' || v==null?val(v,u):v)))));
}
const margins=r=>[
  r.toFreezingK!=null && ['高于凝固点',r.toFreezingK,'K'],
  r.toBoilingK!=null && ['低于沸点',r.toBoilingK,'K'],
];

function pressureGraph(p) {
  const {startKg,crossings,stableAfterSamples}=p.outlook;
  const caption=el('section','result-group',el('h3','','若各占格保持不变'));
  for (const cross of crossings) {
    const direction=cross.position==='below'?'低于':'高于';
    const side=cross.threshold==='warningLowKg'?'下限':'上限';
    caption.append(el('p','muted','第 '+cross.afterSamples+' 次采样后，平滑读数'+direction+'预警'+side+
      ' '+fmt(cross.limitKg*1000)+' g/格，当次约 '+fmt(cross.valueKg*1000)+' g/格。'));
  }
  if (!crossings.length) caption.append(el('p','muted',stableAfterSamples==null?'在推算范围内未穿过预警线。':
    '平滑读数不会跨过预警线。已超限的读数也可能一直留在原侧。'));
  const count=Math.max(8,(crossings.at(-1)?.afterSamples??0)+3);
  const high=Math.max(startKg,p.instantKg),low=Math.min(startKg,p.instantKg);
  if (high-low<=high*1e-6) return caption;
  const chart=svgNode('svg',{viewBox:'0 0 390 158',class:'chart',role:'img','aria-label':'平滑压力随持续采样变化，横轴为采样次数'});
  const x=i=>70+i*300/count,y=v=>14+(high-v)*108/(high-low);
  const mass=v=>Number((v*(high>3?1:1000)).toPrecision(5))+(high>3?' kg':' g');
  for (const v of [high,low]) chart.append(
    svgNode('path',{d:'M70 '+y(v)+'H370',stroke:'#cfdfda','stroke-dasharray':'3 3'}),
    svgNode('text',{x:64,y:y(v)+4,'text-anchor':'end'},mass(v)));
  const points=[];
  let value=startKg;
  for (let i=0;i<=count;i++) {
    points.push(x(i)+','+y(value));
    if (count<=16) chart.append(svgNode('circle',{cx:x(i),cy:y(value),r:2.8,fill:'#106c58'}));
    value=smooth(value,p.instantKg,1);
  }
  chart.append(svgNode('polyline',{points:points.join(' '),stroke:'#106c58','stroke-width':2.4,fill:'none'}));
  for (const cross of crossings) chart.append(
    svgNode('path',{d:'M70 '+y(cross.limitKg)+'H370',stroke:'#ac5622','stroke-width':1.6,'stroke-dasharray':'5 4'}),
    svgNode('circle',{cx:x(cross.afterSamples),cy:y(cross.valueKg),r:4.5,fill:'#ca6218',stroke:'white'}));
  const labels=[y(low),y(high)],ticks=[0,count];
  for (const cross of crossings) {
    const pos=y(cross.limitKg);
    if (labels.every(v=>Math.abs(v-pos)>15)) {
      labels.push(pos);
      chart.append(svgNode('text',{x:64,y:pos+4,'text-anchor':'end'},mass(cross.limitKg)));
    }
    if (ticks.every(i=>Math.abs(x(i)-x(cross.afterSamples))>36)) ticks.push(cross.afterSamples);
  }
  const middle=Math.floor(count/2);
  if (ticks.every(i=>Math.abs(x(i)-x(middle))>44)) ticks.push(middle);
  for (const i of ticks) chart.append(svgNode('text',{x:x(i),y:147,'text-anchor':'middle'},i+' 次'));
  caption.append(el('figure','graph',el('figcaption','',el('span','green','● 平滑压力 / 格'),
    crossings.length>0 && el('span','orange','● 首次越线')),chart),
    el('p','muted','从已知平滑读数开始。横轴为采样次数，图中未模拟气体流动或萎蔫延迟。'));
  return caption;
}

function atmosphere(ref,r) {
  const p=r.pressure;
  const rows=[];
  if (p) {
    rows.push(statGrid([['即时压力',p.instantKg,'kg/格'],['压力判定',state(p.instantState)],
      ['介质合格',yes(p.elementSafe)],['合格占格',p.eligibleCellCount,'格']]));
    rows.push(table(['占格','介质','质量 g','计入平均'],p.cells.map(c=>[
      String(c.index+1),material(ref,c.element),fmt(c.kg*1000),yes(c.allowed && !c.solid),
    ])));
    if (p.outlook) rows.push(pressureGraph(p));
    rows.push(detailRows('把历史与当前值分开',[
      ['介质条件',p.allCellsMustBeSafe?'每格都要合适':'至少一格合适'],
      ['平滑压力',p.smoothedKg,'kg/格'],['平滑后压力判定',state(p.smoothedState)],
      ['介质安全分数',p.smoothedSafe],['平滑后介质合格',yes(p.smoothedElementSafe)],
      ['本体温度判定',state(r.temperature?.state)],['实际萎蔫','需查现场'],
    ]));
  } else rows.push(el('p','notice','无适用的气压判定，需检查具体植物配置。'));
  if (r.site) {
    const {support,supported,immersion,light,radiation,wiltDelayS,recoveryDelayS}=r.site;
    rows.push(detailRows('种植位置与其他条件',[
      ['支撑要求',support],supported!==undefined && ['已满足支撑',yes(supported)],
      immersion && ['未触发浸水',yes(immersion.safe)],
      !!immersion?.submerged.length && ['浸水格号',immersion.submerged.join('、')],
      !!immersion?.uncertain.length && ['待查上方的格号',immersion.uncertain.map(v=>v.cell).join('、')],
      light && ['原点光照 · '+(light.darkness?'无光':'≥ '+light.thresholdLux+' lux'),yes(light.met)],
      radiation && ['原点辐射在基础范围内',yes(radiation.met)],
      wiltDelayS!=null && ['萎蔫延迟参数',wiltDelayS,'秒'],
      recoveryDelayS!=null && ['恢复延迟参数',recoveryDelayS,'秒'],
    ]),el('p','muted',r.site.note));
  }
  return rows;
}
function wallGraph(ref,input,r) {
  if (r.estimatedFrontC==null || input.seconds<=0) return null;
  const low=Math.min(input.wallC,input.frontC),high=Math.max(input.wallC,input.frontC);
  if (high-low<1) return null;
  const chart=svgNode('svg',{viewBox:'0 0 390 181',class:'chart',role:'img','aria-label':'在所选时间内背墙和前景温度的估算变化'});
  const y=v=>14+(high-v)*128/(high-low);
  const x=v=>66+v*307;
  for (const v of [high,(high+low)/2,low]) {
    chart.append(svgNode('path',{d:'M66 '+y(v)+'H373',stroke:'#d5e4e0','stroke-dasharray':'4 4'}),
      svgNode('text',{x:59,y:y(v)+4,'text-anchor':'end'},fmt(v)+'°'));
  }
  const pairs=Array.from({length:45},(_,i)=>{
    const q=wallExchange(ref.data.elements,{...input,seconds:input.seconds*i/44});
    return [q.estimatedWallC,q.estimatedFrontC];
  });
  for (const j of [0,1]) {
    const tone=j?'#16736a':'#d47536';
    const points=pairs.map((pair,i)=>x(i/44)+','+y(pair[j])).join(' ');
    chart.append(svgNode('polyline',{points,stroke:tone,'stroke-width':2.5,fill:'none'}),
      svgNode('circle',{cx:373,cy:y(pairs.at(-1)[j]),r:3.8,fill:tone}));
  }
  chart.append(svgNode('text',{x:66,y:166},'0 s'),
    svgNode('text',{x:373,y:166,'text-anchor':'end'},fmt(input.seconds)+' s'));
  return el('figure','graph',el('figcaption','',el('span','orange','● 背墙'),el('span','green','● 同格前景')),chart);
}
function rocket(ref,r) {
  const fuel=r.fuelUnit==='kg'?'kg':'粒子',loaded=r.oxidizer;
  const cargo={Solid:'固体',Gas:'气体',Liquid:'液体',Entities:'生物'};
  return [
    !r.layoutValid && el('p','error','装配或装载条件未通过。以下仅显示理论参数，请先处理下方警告。'),
    statGrid([['航程上限',r.layoutValid?val(r.rangeHex,'格'):'不可用'],
      ['巡航速度',r.speedHexPerCycle,'格/周期'],['总高度 / 限高',fmt(r.heightCells)+' / '+fmt(r.maxHeightCells)+' 格'],
      ['飞完航程',r.layoutValid?val(r.equivalentCruiseCycles,'周期'):'不可用']]),
    detailRows('动力与装载',[
      ['总动力 / 负担',fmt(r.totalEnginePower)+' / '+fmt(r.totalBurden)],['基础速度',r.baseSpeedHexPerCycle,'格/周期'],
      ['燃料容量',r.fuelCapacity,fuel],['可用燃料',r.usableFuel,fuel],['每格燃料',r.fuelPerHex,fuel],
      ['巡航燃耗',r.fuelPerCycle,fuel+'/周期'],
      loaded.id && ['氧化剂',ref.name(loaded.id)],loaded.id && ['氧化剂等效倍率',loaded.efficiency],
      loaded.id && ['氧化剂容量',loaded.capacityKg,'kg'],loaded.id && ['巡航消耗氧化剂',r.oxidizerKgPerCycle,'kg/周期'],
      r.dataBanks.perHex>0 && ['每格光盘',r.dataBanks.perHex,'张'],
      r.dataBanks.perHex>0 && ['光盘容量',r.dataBanks.capacity,'张'],
      ...Object.entries(r.cargoCapacityKgByType).map(([k,v])=>[(cargo[k]??k)+'货舱',v,'kg']),
    ]),
  ];
}
function waterlineView(ref,r) {
  const names={desalinator:'脱盐器',purifier:'净水器',inlet:'入口',between:'串联段',outlet:'出口'};
  const {desalinator:d,purifier:p}=r.machines,flow=r.totals;
  const route=d.count?(p.count?'先脱盐，再净水':'只需脱盐'):(p.count?'只需净水':'清水可直接送出');
  const rows=[['进水',flow.input],['成品清水',flow.clean],['副产盐',flow.salt],['消耗过滤介质',flow.filter],['产生污染土',flow.toxicSand]];
  return [
    el('h3','',route),
    statGrid([['净水产量',flow.clean.kgPerS,'kg/s'],['脱盐器',d.count,'台'],['净水器',p.count,'台'],['加工平均用电',r.power.averageW,'W']]),
    table(['物料','每秒','每周期'],rows.map(([label,v])=>[label,val(v.kgPerS,'kg'),val(v.kgPerCycle,'kg')])),
    el('h3','','每股水离开脱盐段时'),
    table(['来源','进水','清水','仍需净化','析出盐'],r.sources.filter(x=>x.input.kgPerS>0).map(x=>[
      material(ref,x.id),...[x.input,x.clean,x.dirty,x.salt].map(q=>val(q.kgPerS,'kg/s'))])),
    el('h3','','只对需要加工的部分配机'),
    table(['设备','待加工','满载当量','按工时取整','平均负载'],Object.entries(r.machines).map(([name,v])=>[
      names[name],val(v.processKgPerS,'kg/s'),val(v.equivalent,'台'),val(v.count,'台'),val(v.averagePowerW,'W')])),
    detailRows('分开核算单套能力和全线负荷',[
      ['单套名义处理量',r.oneLine.maxInputKgPerS,'kg/s'],['先到上限',r.oneLine.limiting.map(x=>names[x]).join('、')],
      ['全线同时加工',r.power.simultaneousW,'W'],['全线平均产热',r.power.averageHeatKDTUPerS,'kDTU/s']]),
    ...(r.saltStorage?[detailRows('这台脱盐器何时需要清盐',[
      ['距清盐线还可收盐',r.saltStorage.remainingKg,'kg'],
      ['按名义台数均分',r.saltStorage.evenSplit.cycles,'周期'],
      ['连续满载',r.saltStorage.fullLoad.seconds,'秒'],
      ...(r.saltStorage.measuredLine?[['按单线实测速率',r.saltStorage.measuredLine.cycles,'周期']]:[])])]:[]),
    ...(r.observation?[detailRows('按同配比单线实测复核',[
      ['单线实际处理',r.observation.measuredKgPerS,'kg/s'],['单线缺口',r.observation.singleLineDeficitKgPerS,'kg/s'],
      ['按实测速度需并联',r.observation.linesAtMeasuredRate,'条']])]:[]),
    table(['管段','平均流量','满包管数下限'],Object.entries(r.pipes).map(([name,v])=>[
      names[name],val(v.kgPerS,'kg/s'),val(v.minFullPipes,'条')])),
    el('p','muted','管数按每条 '+fmt(r.liquidPacketKg)+' kg/s 满包估算。异种水不能合到同一包。平均用电不含泵和搬运，缺砂、积盐和回堵都会降低实收。'),
  ];
}

function results(ref,key,input,r) {
  if (r.text) return [el('p','estimate',r.text)];
  switch (key) {
    case 'skills':return [
      statGrid([['需新学',r.totalPoints,'项'],['还缺技能点',r.missingPoints,'点'],
        ['最低起始士气',r.requiredStartingMorale]]),
      detailRows('技能点与经验',[
        ['可用技能点',r.availablePoints,'点'],['已获自然点',r.earnedPoints,'点'],
        ['下一自然点累计经验',r.nextPointExperience],['补足缺点还需经验',r.additionalExperience],
        ['按实测增速等待',r.waitSeconds,'秒'],
      ]),
      detailRows('保持其他加成不变',[
        ['兴趣增加士气',r.totalInterestBonus],['学习后士气',r.finalMorale],
        ['期望增加',r.totalCost],['学习后期望',r.finalExpectation],
        ['还需额外士气',r.finalExpectation==null?null:Math.max(0,r.finalExpectation-r.finalMorale)],
      ]),
      r.steps.length ? table(['学习顺序','所需技能点缺口','学后士气','学后期望','士气缺口'],r.steps.map((s,i)=>[
        anchor(urlFor('skill:'+s.id),'',(i+1)+' · '+s.name),s.missingPoints,s.projectedMorale,s.projectedExpectation,s.missingMorale])) :
        el('p','muted','已掌握所选全部技能。'),
      el('p','muted','每行均按从第一步累计到该行计算。学习时仍需核对技能面板、特质与职业限制。'),
    ];
    case 'research':return researchView(ref,r);
    case 'radbolts':return [
      statGrid([['预计还需',r.shots,'批'],['剩余原料需求',r.fuelKg,'kg'],
        ['当前可追加',r.immediateShots??'待检查',r.immediateShots==null?'':'批']]),
      detailRows('终端与发射路径',[
        ['账面还缺',r.remainingPoints,'点'],['本机已做未入账',r.pendingPointFraction,'点'],
        ['研究还需',r.demand,'粒'],['已存入',r.stored,'粒'],['缺口',r.deficit,'粒'],
        ['标称单发',r.emitted,'粒'],['实收单发',r.receivedPerShot,'粒'],['每发未收到',r.lossPerShot,'粒'],
        ['按无损容纳',r.safeLimit,'批'],['本轮按上限预计库存',r.expectedAfterNext,'粒'],
        ['本轮最多容纳的需求',r.nextShots,'批'],['已排未发（含在制）',r.queued,'批'],['清场后可追加',r.moreShots,'批'],['已排超出空位',r.excessShots,'批'],
      ]),detailRows('按同一路径完成研究',[
        ['使用配方',ref.name(r.fuel)],['基础工时',r.baseWorkSeconds,'秒'],
        ['贫铀产物',r.depletedUraniumKg,'kg'],['完成后估计余量',r.expectedRemainder,'粒'],
      ]),
    ];
    case 'balance':return balanceResult(ref,input,r);
    case 'rocket':return rocket(ref,r);
    case 'sweep':return sweepView(input,r);
    case 'shipping':return transferView(ref,r);
    case 'climate':return climateView(ref,r);
    case 'atmosphere':return atmosphere(ref,r);
    case 'waterline':return waterlineView(ref,r);
    case 'spom':return [
      statGrid([['电解器下限',r.electrolyzers,'台'],['平均净电力',r.netW,'W'],['耗水',r.waterKgPerCycle,'kg/周期'],['电解器满载当量',r.activeEquivalent,'台']]),
      detailRows('平均流量与设备下限',[
        ['需氧',r.oxygenKgPerS,'kg/s'],['产氢',r.hydrogenKgPerS,'kg/s'],['供水',r.waterKgPerS,'kg/s'],
        ['氧气泵',r.oxygenPumps,'台'],['氢气泵',r.hydrogenPumps,'台'],['氢气发电机',r.hydrogenGenerators,'台'],
        ['平均发电',r.generatedW,'W'],['平均用电',r.consumedW,'W'],['电解器和泵同时启动',r.simultaneousW,'W'],
      ]),
    ];
    case 'ranch':return [
      statGrid([r.plantsRequired!=null ? ['需要活株',r.plantsRequired,'株'] : ['饲料',r.feedKgPerCycle,'kg/周期'],
        ['最小空间参数',r.spaceTilesMin,'格'],['总需求',r.kcalPerCycle,'kcal/周期'],
        r.output && [ref.name(r.output.id),r.output.kgPerCycle,'kg/周期']]),
      r.plantInputs?.length && table(['肥灌项','平均 kg/周期','满速 kg/周期'],
        r.plantInputs.map(m=>[material(ref,m.id),fmt(m.kgPerCycle),fmt(m.kgPerCycleAtFullGrowth)])),
      detailRows('长期平均',[
        ['单一食物',ref.name(r.food)],r.growthUnitsPerCycle!=null && ['所需生长量',r.growthUnitsPerCycle,'单位/周期'],
        r.plantsEquivalent!=null && ['未取整株数',r.plantsEquivalent,'株'],
        r.maxFluidKgPerCycle!=null && ['最大吸取量',r.maxFluidKgPerCycle,'kg/周期'],
        r.shearPotential && ['可剪取 '+ref.name(r.shearPotential.id),r.shearPotential.kgPerCycle,'kg/周期'],
        r.shearPotential && ['剪取条件',r.shearPotential.condition],
      ]),
    ];
    case 'grubfruit':return [
      statGrid([['上次折算生长',r.secondsBefore,'秒'],['本次折算生长',r.secondsAfter,'秒'],
        ['距离成熟',r.secondsToRipe,'秒'],['本次照料节省',r.baseLeft-r.secondsToRipe,'秒']]),
      detailRows('只按这一茬和眼前的效果计算',[
        ['物种变化',r.converted?'贫瘠虫果芽转为虫果芽':input.beforePlant===input.afterPlant?'相同':'换回贫瘠虫果芽'],
        r.deltaSeconds!=null&&['区间折算生长量',r.deltaSeconds,'秒'],
        r.averageMultiplier!=null&&['区间表观倍率',r.averageMultiplier,'倍'],
        ['到成熟还需',r.cyclesToRipe,'周期'],['当前照料覆盖至成熟前',r.boostedSeconds,'秒'],
        r.secondsToDrop!=null&&['距自然落果约',r.secondsToDrop,'秒'],
      ]),
      el('p','muted','转换前后的百分数使用不同分母。短间隔、取整和游戏更新步长会使表观倍率偏离真实生长速度。'),
    ];
    case 'croptime':{
      const cases=[['成熟就收',r.immediate],['自然掉落',r.natural]];
      return [
        statGrid([['长到成熟',r.firstRipeCycles,'周期'],['成熟后挂留',r.configuredHangCycles,'周期'],
          ['等自然掉落的产量比例',r.naturalRatePercent,'%'],['维持同等产量需种',r.plantsForSameRate,'株']]),
        el('h3','',fmt(input.plants)+' 株种植 '+fmt(input.spanCycles)+' 周期'),
        table(['收获方式','每轮用时','期内整轮','收获物','整排一轮','长期平均','期内总量'],cases.flatMap(([mode,x])=>
          x.products.map(p=>{
            const u=p.unit==='unit'?'份':'kg';
            return [mode,val(x.intervalCycles,'周期'),fmt(x.rounds),material(ref,p.id),
              val(p.perRound,u),val(p.perCycle,u+'/周期'),val(p.total,u)];
          }))),
        el('p','muted','按长期平均计算。要赶上 '+fmt(input.plants)+' 株成熟就收的产量，等自然掉落需种 '+fmt(r.plantsForSameRate)+' 株。'),
      ];
    }
    case 'harvest':return [
      statGrid([['种植面积',r.plants,'株'],['首茬用时',r.firstHarvestCycles,'周期'],['每周期有效供给',r.availableKcalPerCycle,'kcal'],['过渡口粮',r.interimKcal,'kcal']]),
      detailRows('口粮收支与满速供料',[
        ['长到成熟',r.firstRipeCycles,'周期'],['成熟后等待',r.waitCycles,'周期'],
        r.configuredHangCycles!=null && ['自然挂留时长',r.configuredHangCycles,'周期'],
        ['每轮收获间隔',r.harvestIntervalCycles,'周期'],['每株有效热量',r.kcalPerPlantCycle,'kcal/周期'],['每周期需求',r.demandKcalPerCycle,'kcal'],
        ...r.inputs.map(x=>[ref.name(x.id),x.fullKgPerCycle,'kg/周期']),
      ]),
    ];
    case 'geyser':return [
      statGrid([['调谐后温度',r.temperatureC,'°C'],['长期均产',r.longAverageKgPerS,'kg/s'],
        ['长期净余量',r.netOutputKgPerS,'kg/s'],['保守储备',r.conservativeBufferKg,'kg']]),
      detailRows('喷发、活跃与休眠',[
        ['喷出物',ref.name(r.element)],['压制阈值',r.pressureKg,'kg/格'],['未调谐喷发',r.baseEruptRateKgPerS,'kg/s'],
        ['喷发占比',r.eruptionFraction*100,'%'],['活跃占比',r.activeFraction*100,'%'],
        ['喷发流量',r.eruptRateKgPerS,'kg/s'],['单次喷出',r.eruptionMassKg,'kg'],['活跃期平均',r.activeAverageKgPerS,'kg/s'],
        ['长期周期均产',r.outputKgPerCycle,'kg/周期'],['一轮活跃与休眠',r.outputKgPerYear,'kg'],
        ['休眠时长',r.dormantSeconds/600,'周期'],['休眠储备',r.dormantBufferKg,'kg'],['停喷间隔储备',r.activeGapBufferKg,'kg'],
        ['长期可持续',yes(r.sustainable)],r.activeDeficitKg>0 && ['活跃期缺口',r.activeDeficitKg,'kg'],
      ]),
      r.layers>0 && detailRows('调谐耗材',[
        ['消耗 '+ref.name(r.material),r.materialKgPerCycle,'kg/周期'],['喷发时摊销',r.materialKgPerSWhileErupting,'kg/s'],
        ['活跃期平均',r.materialActiveKgPerS,'kg/s'],['长期均耗',r.materialLongKgPerS,'kg/s'],['整轮耗材',r.materialKgPerYear,'kg'],
        r.netSameMaterialKgPerS!=null && ['扣除同种耗材后',r.netSameMaterialKgPerS,'kg/s'],
      ]),
    ];
    case 'wall':return [
      statGrid([['背墙终温',r.estimatedWallC,'°C'],['前景终温',r.estimatedFrontC,'°C'],
        ['封闭热平衡温度',r.equilibriumC,'°C'],['估计传热量',r.estimatedTransferDTU/1000,'kDTU']]),
      wallGraph(ref,input,r),
      detailRows('传热路径',[
        ['背墙热容',r.wallCapacityDTUPerC,'DTU/K'],['前景热容',r.frontCapacityDTUPerC,'DTU/K'],
        ['初始传热速率',r.initialRateDTUPerS,'DTU/s'],['完全平衡传热量',r.equilibriumTransferDTU/1000,'kDTU'],
        ['有效换热步数',r.simulatedTicks,'步'],['因相变截断',yes(r.phaseLimited)],
      ]),
    ];
    case 'coolant':return [
      statGrid([['最冷出口',r.outletC,'°C'],['建议最低入口',r.minimumInletC,'°C'],
        ['平均移热',r.averageKDTUPerS,'kDTU/s'],['平均耗电',r.averageW,'W']]),
      detailRows('开机与防冻',[
        ['开机移热',r.activeKDTUPerS,'kDTU/s'],['开机电力',r.activeW,'W'],...margins(r),
        ['最冷入口达到目标余量',r.minimumInletC==null?'未知':yes(input.inletC>=r.minimumInletC)],
      ]),
    ];
    case 'mix':return [
      statGrid([['混合温度',r.finalC,'°C'],['总质量',r.massKg,'kg'],...margins(r)]),
    ];
    case 'heat':return [
      statGrid([['总热量变化',r.energyKDTU,'kDTU'],['热功率',r.rateKDTUPerS,'kDTU/s'],
        ['比热',r.specificHeat,'DTU/(g·K)'],['在标称相区内',yes(r.singlePhase)]]),
    ];
    case 'refinery':return [
      statGrid([['每炉温升',r.deltaK,'K'],['末炉出口',r.outletC,'°C'],['每炉入液热量',r.energyKDTU,'kDTU'],['在标称相区内',yes(r.singlePhase)]]),
      detailRows('该批冷却液',[
        ['冷却液质量',r.coolantKg,'kg'],...margins(r),['累计基础工时',r.baseWorkSeconds,'s'],['累计额定耗电',r.nominalKWh,'kWh'],
      ]),
      detailRows('每炉用料与产出',[...r.inputs.map(v=>[ref.name(v.id),v.kgPerBatch,'kg']),['产出 '+ref.name(r.product),r.productKg,'kg']]),
    ];
    case 'turbine':return [
      statGrid([['温度与进汽达标',yes(r.ready)],['平均发电',r.averageW,'W'],['开机需冷却',r.bodyHeatKDTUPerS,'kDTU/s'],['每周期出水',r.waterKgPerCycle,'kg']]),
      detailRows('开机时',[
        ['发电',r.activeW,'W'],['蒸汽放热',r.steamHeatKDTUPerS,'kDTU/s'],['机身吸热',r.bodyHeatKDTUPerS,'kDTU/s'],
        ['净移热量',r.netRemovalKDTUPerS,'kDTU/s'],
      ]),
    ];
    case 'power':return [
      statGrid([['峰值余量',r.peakMarginW,'W'],['平均供电缺口',r.deficitW,'W'],['可用储能',r.storedJ/1000,'kJ'],
        ['当前收支下续航',r.reserveSeconds==null?'没有持续缺口':val(r.reserveSeconds,'s')]]),
      detailRows('电网与储能',[['支路上限',r.ratingW,'W'],['电池损失',r.leakW,'W']]),
    ];
    case 'reserve':{
      const state={below:'已到停机余量',depleting:'持续净耗',filling:'持续净增',unclear:'趋势未定'}[r.state];
      const wait=n=>n==null?'无法推算':n===0?'现在':val(n,'s');
      const safe=r.earliestSeconds==null?null:Math.max(0,r.earliestSeconds-input.leadSeconds);
      return [
        statGrid([['两次读数',state],['高于停机余量',r.usableKg,'kg'],['预计触阈还要',wait(r.secondsToFloor)],['最多再等',wait(r.startBySeconds)]]),
        detailRows('按这段时间的收支估计',[
          ['净耗速，负值表示增加',r.netKgPerSecond,'kg/s'],['补给提前量',input.leadSeconds,'s'],
          r.triggerKg!=null&&['建议至迟在以下库存时补给',r.triggerKg,'kg'],
        ]),
        input.uncertaintyKg>0&&detailRows('考虑读数误差，按最早触阈预留时间',[
          ['最早触阈',wait(r.earliestSeconds)],['最晚触阈',r.latestSeconds==null?'可能始终不到':wait(r.latestSeconds)],
          ['保守估计还能等',wait(safe)],
        ]),
      ].filter(Boolean);
    }
    case 'throughput':return [
      statGrid([['每秒质量',r.kgPerS,'kg/s'],['每秒克数',r.gramsPerS,'g/s']]),
      detailRows('单选对应的输送方式',[['气管',r.gasLines,'条'],['液管',r.liquidLines,'条'],['运输轨道',r.railLines,'条']]),
    ];
    default:throw new Error('尚无此计算器的结果说明。');
  }
}
export function renderAnswer(ref,spec,input,result,parent) {
  const content=results(ref,spec.id,input,result);
  const foot=el('div','assumptions',
    el('h3','','公式与适用范围'),el('p','',spec.formula),spec.note && el('p','',spec.note));
  if (result.warnings?.length) foot.append(el('ul','',result.warnings.map(t=>el('li','',t))));
  const outOfBounds=result.singlePhase===false || result.sustainable===false || result.phaseLimited===true ||
    result.status==='historyDependent' || result.ready===false || result.peakMarginW<0 || result.status==='warning' || result.toFreezingK<=0 && result.toFreezingK!=null ||
    result.toBoilingK<=0 && result.toBoilingK!=null || result.minimumInletC!=null && input.inletC<result.minimumInletC;
  parent.replaceChildren(...[outOfBounds && !['shipping','climate'].includes(spec.id) && el('p','warning','有条件未满足或超出模型范围，请核对下方说明。'),...content,foot].filter(Boolean));
}
