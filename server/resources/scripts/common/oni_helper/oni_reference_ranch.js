/**
 * 按发布目录的原生基础代谢与食谱估算长期平均养殖需求。
 * U60 Diet.Info.ConvertCaloriesToConsumptionMass 和 ConvertConsumptionMassToProducedMass
 * 分别执行除以 kcal 密度、乘以产物系数。活株的单位是生长量，不是物品质量。
 */
const positive = n => typeof n === 'number' && Number.isFinite(n) && n > 0;
// 原生表为单精度。只修正每只满代谢的原生比值，不能抹掉用户输入的少量损耗。
function nativeRatio(n) {
  const nearest = Math.round(n);
  return nearest > 0 && Math.abs(n - nearest) <= Math.min(1e-4, n * 5e-7) ? nearest : n;
}
const ceilCount = n => Math.ceil(n - Math.min(1e-8, n * 1e-12));

/**
 * @param {object} data 完整发布目录
 * @param {{critter:string,food:string,count:number,metabolismPercent:number,availabilityPercent:number,wildPlants?:boolean}} request
 */
export function ranchPlan(data, request) {
  if (!data || !Array.isArray(data.critters) || !Array.isArray(data.plants) || !positive(data.cycleSeconds))
    throw new Error('目录缺少动物、植物或周期时长。');
  if (!request || typeof request.critter !== 'string' || !request.critter ||
      typeof request.food !== 'string' || !request.food)
    throw new Error('请填写动物和食物的原生编号。');
  if (!Number.isSafeInteger(request.count) || request.count < 1)
    throw new Error('动物数量须为正整数。');
  if (!positive(request.metabolismPercent)) throw new Error('代谢百分比须为正的有限数字。');
  if (!positive(request.availabilityPercent) || request.availabilityPercent > 100)
    throw new Error('活株有效生长比例须在 1 至 100 之间。');
  if (request.availabilityPercent < 1) throw new Error('活株有效生长比例须在 1 至 100 之间。');
  if (request.wildPlants !== undefined && typeof request.wildPlants !== 'boolean')
    throw new Error('野生植物标记须为布尔值。');
  const critter = data.critters.find(c => c.id === request.critter);
  if (!critter || /Baby|Egg/.test(critter.id) || !positive(critter.kcalPerSecond))
    throw new Error('请提供有基础代谢数据的成年动物编号。');
  const matches = (critter.diet ?? []).filter(d => Array.isArray(d.consumed) && d.consumed.includes(request.food));
  if (matches.length !== 1) throw new Error('食物须唯一匹配该动物原生食谱中的 consumed 编号。');
  const diet = matches[0];
  if (!positive(diet.kcalPerKg)) throw new Error('缺少该食谱的有效热量换算，无法计算。');
  if (!['EatSolid', 'EatPlantDirectly'].includes(diet.foodType))
    throw new Error('该食谱涉及猎物或植物储存，目录缺少可靠的单体换算，无法计算。');

  const cycle = data.cycleSeconds;
  const kcalPerCycle = critter.kcalPerSecond * cycle * request.count * request.metabolismPercent / 100;
  const base = nativeRatio(critter.kcalPerSecond * cycle / diet.kcalPerKg);
  const consumptionUnitsPerCycle = base * request.count * request.metabolismPercent / 100;
  if (!Number.isFinite(kcalPerCycle) || !Number.isFinite(consumptionUnitsPerCycle))
    throw new Error('计算结果超出可用数值范围。');
  const warnings = [
    '按给定代谢估算长期平均值。进食间隔、驯服、幸福度、疾病和供给中断会改变现场表现。',
    '空间下限只按每只动物的原生需求相加。房间边界、蛋和其他动物仍可能造成拥挤。'
  ];
  const result = {
    critter: critter.id, food: request.food, count: request.count, foodType: diet.foodType,
    kcalPerCycle, feedKgPerCycle: null, growthUnitsPerCycle: null,
    plantsRequired: null, plantInputs: null, spaceTilesMin: positive(critter.spaceRequired) ? critter.spaceRequired * request.count : null,
    output: null, shearPotential: null, warnings
  };
  if (diet.foodType === 'EatPlantDirectly') {
    const plant = data.plants.find(p => p.id === request.food);
    // 标准植物的成熟度上限由 cropDuration / 600 建立。特殊植物的收获计时与成熟度不同。
    if (!plant || !positive(plant.crop?.seconds) || !positive(plant.growthSeconds) ||
        Math.abs(plant.crop.seconds - plant.growthSeconds) > 0.01)
      throw new Error('该活株缺少可核对的标准成熟度与生长时间，无法可靠计算株数。');
    const duration = request.wildPlants ? plant.wildGrowthSeconds : plant.growthSeconds;
    if (!positive(duration)) throw new Error('缺少所选种植方式的生长时间。');
    const unitsPerPlantCycle = plant.crop.seconds / duration;
    const effectiveUnits = unitsPerPlantCycle * request.availabilityPercent / 100;
    const exactPlants = consumptionUnitsPerCycle / effectiveUnits;
    const plants = ceilCount(exactPlants);
    if (!Number.isSafeInteger(plants)) throw new Error('所需株数超出可用数值范围。');
    result.growthUnitsPerCycle = consumptionUnitsPerCycle;
    result.plantsRequired = plants;
    result.plantsEquivalent = exactPlants;
    result.growthUnitsPerPlantCycle = unitsPerPlantCycle;
    if (request.wildPlants) result.plantInputs = [];
    else if (Array.isArray(plant.inputs)) {
      result.plantInputs = plant.inputs.map(input => {
        if (!positive(input.kgPerSecond) || typeof input.id !== 'string') return {
          id: input.id ?? null, kind: input.kind ?? null, kgPerCycle: null, kgPerCycleAtFullGrowth: null
        };
        const full = input.kgPerSecond * cycle * plants;
        return { id: input.id, kind: input.kind, kgPerCycle: full * request.availabilityPercent / 100,
          kgPerCycleAtFullGrowth: full };
      });
    } else warnings.push('目录未列出该植物的肥料或灌溉需求，无法确认投入量。');
    warnings.push('活株食谱按成熟度生长单位计算，不能换算成收获物 kg。株数向上取整。');
    warnings.push('投入量假定植物只在有效生长时消耗肥料和灌溉。满速投入另列，环境消耗和采收延迟另计。');
  } else {
    result.feedKgPerCycle = consumptionUnitsPerCycle;
    if (request.wildPlants || request.availabilityPercent !== 100)
      warnings.push('野生标记和活株生长比例不影响此实物食谱计算。');
    if (diet.source === 'fluid') {
      warnings.push('气液摄食还受原生吸取速率和可达性限制，平均需求不保证实际吸取。');
      if (positive(critter.fluidConsumptionKgPerSecond)) {
        result.maxFluidKgPerCycle = critter.fluidConsumptionKgPerSecond * cycle * request.count;
        if (result.feedKgPerCycle > result.maxFluidKgPerCycle)
          warnings.push('所需气液质量超过原生最大吸取速率，给定代谢无法靠此食谱持续满足。');
      }
    }
  }
  if (typeof diet.produced === 'string' && positive(diet.producedConversionRate))
    result.output = { id: diet.produced, kgPerCycle: consumptionUnitsPerCycle * diet.producedConversionRate,
      solidTile: diet.produceSolidTile === true };
  const shear = critter.shear;
  const scales = critter.scales;
  if (shear && typeof shear.id === 'string' && positive(shear.kg) && positive(shear.growthSeconds)) {
    // 原生效果持续时间按符合食谱要求的摄入热量增加。
    if (shear.requiredDiet && shear.requiredDiet !== request.food) {
      warnings.push('此食谱不满足剪毛所需食物 '+shear.requiredDiet+'，无法持续长出该产物。');
    } else if (!positive(shear.kcalPerCycle)) {
      warnings.push('缺少剪毛所需热量参数，无法估算持续产量。');
    } else {
      const growthFraction = Math.min(1, nativeRatio(kcalPerCycle / (shear.kcalPerCycle * request.count)));
      result.shearPotential = { id: shear.id, kgPerCycle: shear.kg * cycle / shear.growthSeconds * request.count * growthFraction,
        condition: '按符合条件的摄入热量估算，需及时剪取' };
    }
  } else if (scales && typeof scales.id === 'string' && positive(scales.kg) && positive(scales.growthFractionPerSecond)) {
    result.shearPotential = { id: scales.id, kgPerCycle: scales.kg * scales.growthFractionPerSecond * cycle * request.count,
      condition: '需满足鳞片生长环境及剪取条件', atmosphere: scales.atmosphere ?? null };
  }
  if (result.shearPotential) warnings.push('剪取产量为持续满足生长条件的理论值，实际受环境、进食和剪取间隔影响。');
  return result;
}
