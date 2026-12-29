// 只按标准作物状态机估算挂留。特殊收取、分枝和变种需单独观察。
const special = new Set(['ButterflyPlant','Clam','CritterTrapPlant','FlyTrapPlant','UrchinPlant',
  'ForestTree','ForestTreeBranch','SpaceTree','SpaceTreeBranch','SeaTree','SeaTreeBranch',
  'VineMother','VineBranch','WormPlant','SuperWormPlant']);

export function hangCycles(row) {
  const age=row.age;
  if (!row.crop?.renewable || special.has(row.id) || !age?.standardCropPlant ||
      age.shouldGrowOld!==true || !Number.isFinite(age.maxAgeSeconds) || age.maxAgeSeconds<=0) return null;
  return age.maxAgeSeconds/600;
}

export function harvestTiming(plant,input) {
  const duration=input.wild ? plant.wildGrowthSeconds : plant.growthSeconds;
  if (!(duration>0)) throw new Error('该植株缺少对应生长时长，不能换算收获周期。');
  const ripe=duration/600*100/input.growthPercent;
  const delay=hangCycles(plant);
  if (input.naturalDrop && input.waitCycles>0) throw new Error('已选按自然掉落计算，请把自定等待设为 0，避免重复计算。');
  if (input.naturalDrop && delay==null) throw new Error('该品种的自然掉落条件没有确认。请按实际采收情况填写每轮等待周期。');
  const waiting=input.naturalDrop ? delay : input.waitCycles ?? 0;
  return {firstRipeCycles:ripe,waitCycles:waiting,harvestIntervalCycles:ripe+waiting,configuredHangCycles:delay};
}

export function compareHarvest(plant,input) {
  const {firstRipeCycles:ripe,configuredHangCycles:delay}=harvestTiming(plant,{...input,naturalDrop:true});
  const count=input.plants,span=input.spanCycles;
  const scenario=wait=>{
    const interval=ripe+wait,ratio=span/interval;
    const rounds=Math.floor(ratio+Number.EPSILON*8*Math.max(1,ratio));
    return {waitCycles:wait,intervalCycles:interval,rounds,
      products:plant.crop.products.map(p=>({id:p.id,unit:p.unit,perRound:p.quantity*count,
        perCycle:p.quantity*count/interval,total:p.quantity*count*rounds}))};
  };
  const immediate=scenario(0),natural=scenario(delay),ratio=(ripe+delay)/ripe;
  return {firstRipeCycles:ripe,configuredHangCycles:delay,immediate,natural,
    plantsForSameRate:Math.ceil(count*ratio-Number.EPSILON*8*count*ratio),
    naturalRatePercent:100/ratio,
    warnings:[
      '从同时种下算起，期末只累计到达收获时点的整轮。平均产出按长期周转估算。掉落到地面后仍需搬运、保鲜或加工。',
      '挂留取自原版普通植株的老化配置。未包含突变、啃食、间歇停长或采收任务耗时。生长率只调整成熟时间。',
      '等待期间仍可能消耗肥料和灌溉水。先核实采收动线和可储存空间，再决定扩种。'
    ]};
}

// 按同一农砖的两个样本折算。跨茬、野生、突变和多种叠加效果不在这个模型中。
export function grubfruitProgress(ref,input) {
  const before=ref.raw.plant.get(input.beforePlant);
  const after=ref.raw.plant.get(input.afterPlant);
  const cycle=ref.data.cycleSeconds;
  if (![before,after].every(p=>['WormPlant','SuperWormPlant'].includes(p?.id) && p.growthSeconds>0))
    throw new Error('需要两次已核对物种的虫果芽读数。');
  const secondsBefore=before.growthSeconds*input.beforePercent/100;
  const secondsAfter=after.growthSeconds*input.afterPercent/100;
  const converted=before.id==='WormPlant' && after.id==='SuperWormPlant';
  const reset=secondsAfter<secondsBefore-1e-6 || (before.id!==after.id && !converted) || input.beforePercent===100;
  const warnings=[];
  if (reset) warnings.push('可能已跨茬、换株、跨过成熟时点或读数有误。不要用本段推算加速。');
  if (converted) warnings.push('转种会改变基础生长期与植株标识。应在同一块砖上核对期间是否有收获、拔种或重新播种。');
  const effect=input.effect??'none',remaining=input.remainingSeconds??0;
  let bonus=0;
  if (effect!=='none'){
    const row=ref.data.effects.find(k=>k.id===effect);
    const mod=row?.modifiers.find(v=>v.id==='MaturityDelta'&&v.multiply);
    if (!mod||!(mod.value>0)||!(row.seconds>0)||remaining>row.seconds)
      throw new Error('请核对照料效果及当前剩余时间。');
    if (after.id!=='SuperWormPlant')throw new Error('先确认已转种为虫果芽，再计入当前照料效果。');
    bonus=mod.value;
  }else if (remaining!==0)throw new Error('未选照料效果时，剩余时间请填 0。');
  const baseLeft=Math.max(0,after.growthSeconds-secondsAfter);
  const boosted=Math.min(remaining,baseLeft/(1+bonus));
  const secondsToRipe=Math.max(0,baseLeft-bonus*boosted);
  const age=after.age;
  const hang=age?.standardCropPlant&&age?.shouldGrowOld&&age.maxAgeSeconds>0?age.maxAgeSeconds:null;
  const delta=reset?null:Math.max(0,secondsAfter-secondsBefore);
  const ageProgress=input.ageProgress;
  if (ageProgress!==undefined && (baseLeft>0 || hang===null))
    throw new Error('只有已成熟且年龄在推进的标准虫果芽才能用成熟后年龄倒推落果时间。');
  const secondsToDrop=hang===null ? null : baseLeft>0 ? secondsToRipe+hang :
    ageProgress===undefined ? null : hang*(1-ageProgress);
  if (!baseLeft) warnings.push(ageProgress===undefined ?
    '已经成熟。读 farm.age.progress（0–1）和 maxAgeSeconds，确认年龄在推进。仅有成长 100% 无法推出剩余挂果时间。' :
    '已经成熟。按当前成熟后年龄估算，临近零秒需复查落地果实与下一茬。');
  warnings.push('只计当前一次照料，按无其他加速且不停长估算。后续再照料、换种或萎蔫时重新计算。测得的区间平均值不证明有持续照料。');
  return {secondsBefore,secondsAfter,converted,deltaSeconds:delta,
    averageMultiplier:delta===null?null:delta/input.elapsedSeconds,
    baseLeft,bonus,boostedSeconds:boosted,secondsToRipe,cyclesToRipe:secondsToRipe/cycle,
    secondsToDrop,hangSeconds:hang,warnings};
}

