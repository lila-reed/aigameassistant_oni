/**
 * U60 压力按占格取样。原生 PressureVulnerable.GetPressureOverArea 的回调仅累计
 * 非固体且元素允许的格，分母为这些格数。SlicedSim1000ms 使用 0.7/0.3 平滑。
 * 这里只计算给定条件，不推断实际植株的萎蔫、热交换或其他生长条件。
 */
const f32 = Math.fround;
const present = (v) => v !== undefined && v !== null;
const finite = (v) => typeof v === 'number' && Number.isFinite(v);

function rangeState(value, lowLethal, lowWarning, highWarning, highLethal) {
  const limits = [lowLethal, lowWarning, highWarning, highLethal];
  if (limits.some(v => present(v) && !finite(v))) throw new Error('原生阈值必须是有限数字。');
  if (!limits.some(present)) return 'unknown';
  const v = f32(value);
  const [ll, lw, hw, hl] = limits.map(n => present(n) ? f32(n) : null);
  // 等号处的状态依赖先前状态，原生转换使用严格大小比较。
  if ([ll, lw, hw, hl].some(n => n !== null && v === n)) return 'boundary';
  // 部分植物的致伤阈值落在预警阈值之内。状态机须先进入预警态，不能越级判死。
  if (ll!==null && lw!==null && lw<ll && v>lw && v<ll ||
      hl!==null && hw!==null && hw>hl && v>hl && v<hw) return 'historyDependent';
  if (ll !== null && v < ll) return 'lethalLow';
  if (hl !== null && v > hl) return 'lethalHigh';
  if (lw !== null && v < lw) return 'warningLow';
  if (hw !== null && v > hw) return 'warningHigh';
  return 'normal';
}

const update=(prior,target)=>f32(f32(f32(prior)*f32(0.7))+f32(f32(target)*f32(0.3)));
export function smooth(prior,target,steps) {
  if (!present(prior)) return null;
  let value=f32(prior);
  for (let i=0;i<steps;i++) {
    const next=update(value,target);
    if (next===value) break;
    value=next;
  }
  return value;
}

// 仅预测读数越过预警线的次数。相等时还未严格越界，稳定到浮点定值时终止。
// 同一方向的单调序列不重复穿越。按游戏每次取样的浮点舍入逐次计算，避免对数近似在临界点差一拍。
function pressureOutlook(p,prior,target) {
  if (!present(prior) || p.sensitive===false) return null;
  const limits=['warningLowKg','warningHighKg'].filter(k=>present(p[k]));
  if (!limits.length) return null;
  const startKg=f32(prior),crossings=[];
  let value=startKg;
  for (let i=1;i<=10000;i++) {
    const next=update(value,target);
    if (next===value) return {startKg,crossings,stableAfterSamples:i-1,stableKg:value};
    for (const key of limits) {
      const limit=f32(p[key]);
      const up=next>limit && value<=limit,down=next<limit && value>=limit;
      if (up||down) crossings.push({threshold:key,limitKg:p[key],position:up?'above':'below',afterSamples:i,valueKg:next});
    }
    value=next;
  }
  return {startKg,crossings,stableAfterSamples:null,stableKg:null};
}

/**
 * @param {object} plant 原始 plants 条目
 * @param {{cells:{element:string,kg:number,solid?:boolean}[],plantC?:number,priorKg?:number,priorSafe?:number,steps?:number}} request
 */
export function diagnosePlant(plant, request) {
  if (!plant || typeof plant !== 'object' || Array.isArray(plant) || typeof plant.id !== 'string' || !plant.id)
    throw new Error('请提供带原生编号的植物数据。');
  if (!request || !Array.isArray(request.cells) || !request.cells.length)
    throw new Error('请提供植物占格的非空 cells 数组。');
  for (const cell of request.cells) {
    if (!cell || typeof cell.element !== 'string' || !cell.element.trim() || !finite(cell.kg) || !Number.isFinite(f32(cell.kg)) || cell.kg < 0 ||
        (present(cell.solid) && typeof cell.solid !== 'boolean'))
      throw new Error('每格需要原生元素编号、非负有限质量 kg，solid 如填写须为布尔值。');
  }
  if (present(request.plantC) && (!finite(request.plantC) || !Number.isFinite(f32(request.plantC + 273.15)) || request.plantC < -273.15))
    throw new Error('植物本体温度须为不低于绝对零度的有限摄氏温度。');
  if (present(request.priorKg) && (!finite(request.priorKg) || !Number.isFinite(f32(request.priorKg)) || request.priorKg < 0))
    throw new Error('初始平滑压力须为非负有限 kg。');
  if (present(request.priorSafe) && (!finite(request.priorSafe) || request.priorSafe < 0 || request.priorSafe > 1))
    throw new Error('初始安全分数须在 0 至 1 之间。');
  const steps = request.steps ?? 1;
  if (!Number.isInteger(steps) || steps < 1 || steps > 10000) throw new Error('平滑步数须为 1 至 10000 的整数。');
  if (present(request.steps) && !present(request.priorKg) && !present(request.priorSafe))
    throw new Error('指定平滑步数时请提供至少一个初始平滑值。');

  const warnings = [];
  let pressure = null;
  const p = plant.pressure;
  if (p) {
    const offsets = p.cellOffsets;
    if (Array.isArray(offsets) && offsets.length && offsets.length !== request.cells.length)
      throw new Error('提供的占格数与原生植物占格数不一致，请按实际占格逐格填写。');
    if (!Array.isArray(p.elements) || p.elements.some(e => typeof e !== 'string' || !e))
      throw new Error('缺少有效的原生允许元素列表，无法诊断压力。');
    const allowed = new Set(p.elements);
    const cells = request.cells.map((cell, index) => ({
      index, element: cell.element, kg: cell.kg, solid: cell.solid === true,
      allowed: cell.solid !== true && (!allowed.size || allowed.has(cell.element)),
    }));
    const eligible = cells.filter(c => c.allowed);
    const instantKg = eligible.length ? f32(eligible.reduce((s, c) => f32(s + f32(c.kg)), 0) / eligible.length) : 0;
    // 旧版导出中的 requiresFullCell 对应原生 allCellsMustBeSafe。
    const all = p.allCellsMustBeSafe ?? p.requiresFullCell ?? false;
    const elementSafe = all ? eligible.length === cells.length : eligible.length > 0;
    const smoothedKg = smooth(request.priorKg, instantKg, steps);
    const smoothedSafe = smooth(request.priorSafe, elementSafe ? 1 : 0, steps);
    const state = (kg) => p.sensitive === false ? 'insensitive' : rangeState(
      kg, p.lethalLowKg, p.warningLowKg, p.warningHighKg, p.lethalHighKg);
    pressure = {
      sensitive: p.sensitive !== false, allCellsMustBeSafe: !!all, cells,
      eligibleCellCount: eligible.length, instantKg, elementSafe,
      instantState: state(instantKg), smoothedKg, smoothedSafe,
      smoothedState: smoothedKg === null ? null : state(smoothedKg),
      // 没有限制介质名单时，原生状态机跳过 0.06 的平滑门槛。占格是否有可用样本仍单列。
      smoothedElementSafe: !allowed.size ? true : smoothedSafe === null ? null : smoothedSafe >= f32(0.06),
      outlook:pressureOutlook(p,request.priorKg,instantKg),
    };
    if ([pressure.instantState,pressure.smoothedState].includes('historyDependent'))
      warnings.push('原生压力预警和致伤阈值交叉。读数落在交叉区，须查先前状态和后续变化。');
    if (!elementSafe) warnings.push(allowed.size?'当前占格不满足原生元素条件，平滑后的安全状态需结合历史判断。':
      '介质种类不限，但没有可用的非固体占格。压力样本与介质安全门槛分开判断。');
    if (cells.some(c => !c.allowed)) warnings.push('不允许的元素和固体格不计入压力平均，不能用全部格质量直接平均。');
    if (pressure.sensitive && ['warningLow', 'lethalLow', 'warningHigh', 'lethalHigh'].includes(pressure.instantState))
      warnings.push('即时允许格平均压力超出原生阈值，实际状态取决于平滑压力。');
    if (pressure.smoothedElementSafe === false) warnings.push('按给定历史计算的平滑元素安全分数低于 0.06。');
    if (['warningLow', 'lethalLow', 'warningHigh', 'lethalHigh'].includes(pressure.smoothedState))
      warnings.push('按给定历史计算的平滑压力超出原生阈值。');
    if (pressure.instantState === 'boundary' || pressure.smoothedState === 'boundary')
      warnings.push('压力恰在阈值上，原生状态转换依赖先前状态。');
  }
  let temperature = null;
  if (present(request.plantC) && plant.temperatureK) {
    const t = plant.temperatureK;
    const kelvin = request.plantC + 273.15;
    temperature = { plantC: request.plantC, plantK: kelvin,
      state: rangeState(kelvin, t.lethalLow, t.warningLow, t.warningHigh, t.lethalHigh) };
    if (['warningLow', 'lethalLow', 'warningHigh', 'lethalHigh'].includes(temperature.state))
      warnings.push('植物本体温度超出原生温区，环境格温度不能代替本体温度。');
    if (temperature.state==='historyDependent')
      warnings.push('原生本体温度预警和致伤阈值交叉。当前读数不能确定是否已进入预警或致伤状态。');
    if (temperature.state === 'boundary') warnings.push('本体温度恰在阈值上，原生状态转换依赖先前状态。');
  }
  const states = [pressure?.instantState, pressure?.smoothedState, temperature?.state];
  const status = (pressure && (!pressure.elementSafe || pressure.smoothedElementSafe === false)) || states.some(s => /^(warning|lethal)/.test(s ?? ''))
    ? 'warning' : states.includes('historyDependent') ? 'historyDependent' : states.includes('boundary') ? 'boundary'
      : !pressure && !temperature ? 'unknown' : 'withinLimits';
  return { id: plant.id, status, pressure, temperature, actualWilting: null, warnings };
}
