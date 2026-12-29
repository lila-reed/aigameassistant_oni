/**
 * 天然背景墙与同格元素的封闭双体估算。正热量表示墙向前景放热。
 * specificHeat 的 DTU/g/°C 与 kDTU/kg/°C 数值相同。
 * 依据社区模型 https://oxygennotincluded.wiki.gg/wiki/Thermal_Conductivity
 * 实测背景墙规则 https://kleiforums.com/forums/topic/172413-the-thermal-properties-of-natural-backwall/
 */
export function wallExchange(elements, request) {
  const warnings = [
    '采用社区换热模型，未针对当前游戏版本进行实机校准。',
    '仅适用于天然背景墙与同格自然元素。建筑、建筑材料修正、管道和相邻背景墙不适用。',
    '忽略浮点精度停滞、其他格及外部热源。质量和比热按输入及当前元素固定。'
  ];
  const fail = (message) => ({ ok: false, warnings: [...warnings, message] });
  if (!Array.isArray(elements) || !request || typeof request !== 'object')
    return fail('需要元素表和换热参数。');
  const { wall, wallKg, wallC, front, frontKg, frontC, seconds } = request;
  if (typeof wall !== 'string' || typeof front !== 'string')
    return fail('需要墙和前景的原生元素 ID。');
  if (![wallKg, frontKg, wallC, frontC, seconds].every(Number.isFinite) ||
      wallKg <= 0 || frontKg < 0 || wallC < -273.15 || frontC < -273.15 || seconds < 0 ||
      !Number.isSafeInteger(Math.floor(seconds / 0.2)))
    return fail('质量、温度或时长无效。墙质量须大于零，温度不得低于绝对零度。');
  const w = elements.find(e => e?.id === wall);
  const f = elements.find(e => e?.id === front);
  if (!w || !f) return fail('找不到指定元素 ID。');
  if (w.state !== 'solid') return fail('天然背景墙仅支持固体元素。');
  if (frontKg === 0 || f.state === 'vacuum' || front === 'Vacuum') {
    warnings.push('前景是真空或零质量，不能通过同格元素传热。');
    return { ok: true, model: 'natural-backwall-community', warnings,
      equilibriumC: null, equilibriumTransferDTU: 0, estimatedTransferDTU: 0,
      estimatedWallC: wallC, estimatedFrontC: null, initialRateDTUPerS: 0, simulatedTicks: 0 };
  }
  if (!['solid', 'liquid', 'gas'].includes(f.state) ||
      [wall, front].some(id => ['Unobtanium', 'TempConductorSolid', 'Neutronium', 'Thermium'].includes(id)))
    return fail('此元素具有特殊换热规则或状态，当前模型不支持。');
  if (![w.specificHeat, f.specificHeat].every(n => Number.isFinite(n) && n > 0) ||
      ![w.conductivity, f.conductivity].every(n => Number.isFinite(n) && n >= 0))
    return fail('缺少有效的比热或导热率。');
  for (const [element, tempC] of [[w, wallC], [f, frontC]]) {
    const kelvin = tempC + 273.15;
    if ((Number.isFinite(element.lowK) && kelvin < element.lowK) ||
        (Number.isFinite(element.highK) && kelvin > element.highK))
      return fail('元素 ' + element.id + ' 的初始温度已超出相变阈值，请先确认元素状态。');
  }
  const cw = wallKg * 1000 * w.specificHeat;
  const cf = frontKg * 1000 * f.specificHeat;
  const dt = wallC - frontC;
  const inverseCapacity = 1 / cw + 1 / cf;
  const conductance = 1000 * Math.sqrt(w.conductivity * f.conductivity) * (f.state === 'gas' ? 25 : 1);
  if (![cw, cf, inverseCapacity, conductance, dt].every(Number.isFinite) ||
      cw <= 0 || cf <= 0 || inverseCapacity <= 0)
    return fail('输入超出数值计算范围。');
  const equilibriumTransferDTU = dt / inverseCapacity;
  const equilibriumC = wallC - equilibriumTransferDTU / cw;
  const alpha = Math.min(conductance * 0.2, Math.min(cw, cf) / 100);
  const initialQ = Math.abs(dt) * alpha;
  const initialRateDTUPerS = Math.abs(dt) < 1 || initialQ < 0.1 ? 0 : Math.sign(dt) * initialQ / 0.2;
  const requestedTicks = Math.floor(seconds / 0.2 + 1e-9);
  let ticks = 0;
  let q = 0;
  if (requestedTicks > 0 && initialRateDTUPerS !== 0 && alpha > 0) {
    const beta = alpha * inverseCapacity;
    const logR = Math.log1p(-beta);
    const threshold = Math.max(1, 0.1 / alpha);
    const activeTicks = Math.max(0, Math.floor(Math.log(threshold / Math.abs(dt)) / logR) + 1);
    ticks = Math.min(requestedTicks, activeTicks);
    q = equilibriumTransferDTU * -Math.expm1(ticks * logR);
  }
  // 相变后模型不再成立，将报告限制在首次相变边界。
  const phaseLimit = (element, tempC, capacity, direction) => {
    const k = direction > 0 ? element.highK : element.lowK;
    if (!Number.isFinite(k)) {
      warnings.push('元素 ' + element.id + ' 缺少该方向的相变阈值，无法核对相变边界。');
      return Infinity;
    }
    return Math.max(0, (direction > 0 ? k - 273.15 - tempC : tempC - (k - 273.15)) * capacity);
  };
  let phaseLimited = false;
  if (dt !== 0) {
    const sign = Math.sign(dt);
    const limit = Math.min(phaseLimit(w, wallC, cw, -sign), phaseLimit(f, frontC, cf, sign));
    if (Math.abs(q) > limit) {
      q = sign * limit;
      phaseLimited = true;
      const fraction = limit / Math.abs(equilibriumTransferDTU);
      const logR = Math.log1p(-alpha * inverseCapacity);
      if (fraction < 1 && logR < 0)
        ticks = Math.min(ticks, Math.max(0, Math.ceil(Math.log1p(-fraction) / logR)));
      warnings.push('估算达到相变边界，热量已截断。后续相变及产物需另行计算。');
    }
  }
  if (![q, equilibriumC, equilibriumTransferDTU, initialRateDTUPerS].every(Number.isFinite))
    return fail('计算结果超出数值范围。');
  return { ok: true, model: 'natural-backwall-community', warnings,
    wallCapacityDTUPerC: cw, frontCapacityDTUPerC: cf,
    equilibriumC, equilibriumTransferDTU, estimatedTransferDTU: q,
    estimatedWallC: wallC - q / cw, estimatedFrontC: frontC + q / cf,
    initialRateDTUPerS, simulatedTicks: ticks, phaseLimited };
}
