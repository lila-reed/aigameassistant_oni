/** 按未调谐的分析读数估算喷泉。每周期为 600 秒。 */
export function geyserPlan(geyser, request) {
  const fail = message => { throw new Error(message); };
  const positive = (value, label) => {
    if (!Number.isFinite(value) || value <= 0) fail(label + '必须为有限正数。');
    return value;
  };
  if (!geyser || !request) fail('请提供喷泉模板和分析读数。');
  const rate = positive(request.rateKgPerS, '未调谐喷发速率');
  const erupt = positive(request.eruptSeconds, '每次喷发时长');
  const period = positive(request.periodSeconds, '喷发间隔');
  const active = positive(request.activeCycles, '活跃周期数') * 600;
  const year = positive(request.yearCycles, '完整周期数') * 600;
  const layers = request.layers;
  if (!Number.isInteger(layers) || layers < 0) fail('调谐层数必须为非负整数。');
  const tuning = geyser.tuning;
  if (layers > (tuning?.maxLayers ?? 0)) fail('调谐层数超过此喷泉的原生上限。');
  if (erupt > period || active > year) fail('喷发时长不能超过间隔，活跃时长不能超过完整周期。');
  const demand = request.demandKgPerS ?? 0;
  if (!Number.isFinite(demand) || demand < 0) fail('持续需求必须为有限的非负数。');
  const checkRange = (value, min, max, label) => {
    if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) fail('缺少有效的' + label + '模板范围。');
    const tolerance = Math.max(1, Math.abs(min), Math.abs(max)) * 1e-6;
    if (value < min - tolerance || value > max + tolerance) fail(label + '超出此喷泉的原生范围。');
  };
  const eruptionFraction = erupt / period;
  const activeFraction = active / year;
  const baseActiveRate = rate * eruptionFraction;
  checkRange(period, geyser.minIterationSeconds, geyser.maxIterationSeconds, '喷发间隔');
  checkRange(eruptionFraction, geyser.minEruptionFraction, geyser.maxEruptionFraction, '喷发占比');
  checkRange(year, geyser.minYearSeconds, geyser.maxYearSeconds, '完整周期时长');
  checkRange(activeFraction, geyser.minActiveFraction, geyser.maxActiveFraction, '活跃占比');
  checkRange(baseActiveRate, geyser.minActiveAverageKgPerSecond, geyser.maxActiveAverageKgPerSecond, '未调谐活跃均值');
  const massFraction = layers ? tuning.massFractionPerLayer : 0;
  const deltaK = layers ? tuning.temperaturePerLayerK : 0;
  if (!Number.isFinite(massFraction) || !Number.isFinite(deltaK)) fail('缺少有效的调谐倍率或温升。');
  const multiplier = 1 + layers * massFraction;
  const eruptRateKgPerS = rate * multiplier;
  const activeAverageKgPerS = eruptRateKgPerS * eruptionFraction;
  const longAverageKgPerS = activeAverageKgPerS * activeFraction;
  const temperatureK = positive(geyser.temperatureK, '喷发温度') + layers * deltaK;
  const pressureKg = positive(geyser.pressureKg, '压制质量阈值');
  const warnings = [];
  let materialKgPerSWhileErupting = 0;
  if (layers) {
    const batchKg = positive(tuning.batchKg, '调谐材料批量');
    const batchSeconds = positive(tuning.batchSeconds, '调谐持续时间');
    if (!tuning.material) fail('缺少调谐材料编号。');
    materialKgPerSWhileErupting = layers * batchKg / batchSeconds;
    warnings.push('升温可能跨过元素相变点，请核对产物相变温度与环境；实际转相取决于格子热交换。');
  }
  const materialActiveKgPerS = materialKgPerSWhileErupting * eruptionFraction;
  const materialLongKgPerS = materialActiveKgPerS * activeFraction;
  const dormantSeconds = year - active;
  const dormantBufferKg = demand * dormantSeconds;
  const activeGapBufferKg = demand * (period - erupt);
  const activeDeficitKg = Math.max(0, demand - activeAverageKgPerS) * active;
  const netOutputKgPerS = longAverageKgPerS - demand;
  if (netOutputKgPerS < -1e-9) warnings.push('长期产量不足以满足持续需求。');
  if (demand > activeAverageKgPerS) warnings.push('活跃期间的平均产量也低于需求，需要额外补给。');
  warnings.push('调谐耗材按喷发状态估算，实际需要研究员补充调谐数据。');
  warnings.push('压制阈值按喷出口格质量计，背压、泵送与温度变化可能降低实际产量。');
  return {
    id: geyser.id, element: geyser.element, layers, eruptionFraction, activeFraction,
    baseEruptRateKgPerS: rate, baseActiveAverageKgPerS: baseActiveRate,
    eruptRateKgPerS, activeAverageKgPerS, longAverageKgPerS,
    eruptionMassKg: eruptRateKgPerS * erupt, temperatureK, pressureKg,
    outputKgPerCycle: longAverageKgPerS * 600, outputKgPerYear: longAverageKgPerS * year,
    material: layers ? tuning.material : null, materialKgPerSWhileErupting,
    materialActiveKgPerS, materialLongKgPerS, materialKgPerCycle: materialLongKgPerS * 600,
    materialKgPerYear: materialLongKgPerS * year,
    demandKgPerS: demand, netOutputKgPerS, sustainable: netOutputKgPerS >= -1e-9, dormantSeconds, dormantBufferKg,
    activeGapBufferKg, conservativeBufferKg: dormantBufferKg + activeGapBufferKg + activeDeficitKg,
    activeDeficitKg,
    netSameMaterialKgPerS: layers && tuning.material === geyser.element ? netOutputKgPerS - materialLongKgPerS : null,
    warnings,
  };
}
