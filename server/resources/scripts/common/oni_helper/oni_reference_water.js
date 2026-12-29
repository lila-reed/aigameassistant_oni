/** 稳态水处理。来源按原生配比处理，液管按满包容量估算下界。 */
export function waterTreatment(ref, input) {
  const keys = ['water', 'dirtyWater', 'saltWater', 'brine', 'murkyBrine'];
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(input)) ||
      Reflect.ownKeys(input).some(k => typeof k !== 'string' || ![...keys, 'uptimePercent', 'measuredKgPerS', 'storedSaltKg'].includes(k)))
    throw new Error('水处理参数含未知字段。');
  const rates = Object.fromEntries(keys.map(k => [k, Object.hasOwn(input, k) ? input[k] : 0]));
  if (keys.some(k => !Number.isFinite(rates[k]) || rates[k] < 0 || rates[k] > 1e5))
    throw new Error('来量须为 0 至 100000 kg/s 的有限数值。');
  const uptimePercent = Object.hasOwn(input, 'uptimePercent') ? input.uptimePercent : 100;
  if (!Number.isFinite(uptimePercent) || uptimePercent <= 0 || uptimePercent > 100)
    throw new Error('开工上限须大于 0 且不超过 100%。');
  const total = keys.reduce((n, k) => n + rates[k], 0);
  if (total <= 0) throw new Error('至少一路来量须大于零。');

  const cycle = ref?.data?.cycleSeconds;
  const packet = ref?.data?.packetsKg?.liquid;
  const desal = ref?.process?.get('Desalinator');
  const purifier = ref?.process?.get('WaterPurifier');
  const positive = n => Number.isFinite(n) && n > 0;
  const rate = (machine, side, id) => machine?.[side]?.find(v => v.id === id)?.rateKgPerS;
  const saltCapacity = rate(desal, 'inputs', 'SaltWater');
  const saltWaterClean = rate(desal, 'outputs', 'Water');
  const saltWaterSalt = rate(desal, 'outputs', 'Salt');
  const dirtyCapacity = rate(purifier, 'inputs', 'DirtyWater');
  const filterRate = rate(purifier, 'inputs', 'Filter');
  const cleanRate = rate(purifier, 'outputs', 'Water');
  const soilRate = rate(purifier, 'outputs', 'ToxicSand');
  if (![cycle, packet, saltCapacity, saltWaterClean, saltWaterSalt, dirtyCapacity, filterRate, cleanRate, soilRate].every(positive) ||
      Math.abs(saltWaterClean + saltWaterSalt - saltCapacity) > saltCapacity * 1e-7)
    throw new Error('缺少有效的水处理配比或液管容量。');
  const energy = machine => {
    const powerW = machine.activePowerW;
    const heat = machine.selfHeatKDTUPerS + machine.exhaustHeatKDTUPerS;
    if (!Number.isFinite(powerW) || powerW < 0 || !Number.isFinite(heat) ||
        !Number.isFinite(machine.selfHeatKDTUPerS) || !Number.isFinite(machine.exhaustHeatKDTUPerS))
      throw new Error('缺少有效的设备功率或热量。');
    return { powerW, heat };
  };
  const desalEnergy = energy(desal), purifierEnergy = energy(purifier);
  // U60 ConfigureBuildingTemplate 对两种浓盐水各以 5 kg 分离 1.5 kg 盐。
  const brineSalt = 1.5 / 5, brineLiquid = 3.5 / 5;
  const saltFraction = saltWaterSalt / saltCapacity;
  const cleanFraction = saltWaterClean / saltCapacity;
  const sources = [
    {id:'Water', input:rates.water, clean:rates.water, salt:0, dirty:0},
    {id:'DirtyWater', input:rates.dirtyWater, clean:0, salt:0, dirty:rates.dirtyWater},
    {id:'SaltWater', input:rates.saltWater, clean:rates.saltWater * cleanFraction, salt:rates.saltWater * saltFraction, dirty:0},
    {id:'Brine', input:rates.brine, clean:rates.brine * brineLiquid, salt:rates.brine * brineSalt, dirty:0},
    {id:'MurkyBrine', input:rates.murkyBrine, clean:0, salt:rates.murkyBrine * brineSalt, dirty:rates.murkyBrine * brineLiquid},
  ];
  const sum = key => sources.reduce((n, s) => n + s[key], 0);
  const desalRate = rates.saltWater + rates.brine + rates.murkyBrine;
  const purifierRate = sum('dirty');
  const filter = purifierRate * filterRate / dirtyCapacity;
  const soil = purifierRate * soilRate / dirtyCapacity;
  const clean = sum('clean') + purifierRate * cleanRate / dirtyCapacity;
  const salt = sum('salt');
  const perPeriod = kgPerS => ({kgPerS, kgPerCycle:kgPerS * cycle});
  const ceil = n => Math.ceil(n - Math.min(1e-12, n * 1e-12));
  const machine = (kgPerS, capacity, e) => {
    const equivalent = kgPerS / capacity;
    const count = ceil(equivalent / (uptimePercent / 100));
    if (!Number.isSafeInteger(count)) throw new Error('开工上限超出可靠台数范围。');
    return {processKgPerS:kgPerS, processKgPerCycle:kgPerS * cycle,
      fullLoadKgPerS:capacity, equivalent, count,
      averagePowerW:equivalent * e.powerW, averageHeatKDTUPerS:equivalent * e.heat,
      simultaneousPowerW:count * e.powerW};
  };
  const machines = {desalinator:machine(desalRate, saltCapacity, desalEnergy),
    purifier:machine(purifierRate, dirtyCapacity, purifierEnergy)};
  const liquidRates = {inlet:total, between:sum('clean') + purifierRate, outlet:clean};
  const pipes = Object.fromEntries(Object.entries(liquidRates).map(([site, kgPerS]) =>
    [site, {kgPerS, minFullPipes:ceil(kgPerS / packet)}]));
  const limits = {
    desalinator:desalRate > 0 ? saltCapacity * uptimePercent / 100 / desalRate : null,
    purifier:purifierRate > 0 ? dirtyCapacity * uptimePercent / 100 / purifierRate : null,
    inlet:packet / total, between:liquidRates.between > 0 ? packet / liquidRates.between : null,
    outlet:clean > 0 ? packet / clean : null,
  };
  const maxScale = Math.min(...Object.values(limits).filter(v => v !== null));
  if (!Number.isFinite(maxScale)) throw new Error('来量超出可靠计算范围。');
  const limiting = Object.entries(limits).filter(([, v]) =>
    v !== null && Math.abs(v - maxScale) <= Math.abs(maxScale) * 1e-12).map(([k]) => k);
  // 单支路读数已经包括实际停机，独立列出，避免重复打折。
  const measured=Object.hasOwn(input,'measuredKgPerS') ? input.measuredKgPerS : 0;
  if (!Number.isFinite(measured) || measured<0 || measured>packet)
    throw new Error('单线实测处理量应在 0 与满管流量之间。');
  const lines=measured>0 ? ceil(total/measured) : null;
  if (lines!==null && !Number.isSafeInteger(lines)) throw new Error('实测处理量太小，无法可靠计算并联数。');
  // U60 Desalinator.maxSalt 是 945 kg。整批结束时会略微越线，接受这种实测值。
  const storedSaltKg = Object.hasOwn(input, 'storedSaltKg') ? input.storedSaltKg : 0;
  if (!Number.isFinite(storedSaltKg) || storedSaltKg < 0 || storedSaltKg > 1000)
    throw new Error('待查的单台机内盐量须为 0 至 1000 kg。');
  const thresholdKg=945,remainingKg=Math.max(0,thresholdKg-storedSaltKg);
  const untilFull=kgPerS=>{
    if (!(kgPerS>0))return null;
    const seconds=remainingKg/kgPerS;
    if (!Number.isFinite(seconds)||!Number.isFinite(seconds/cycle))throw new Error('产盐率太小，无法可靠估算盐仓时间。');
    return {kgPerS,seconds,cycles:seconds/cycle};
  };
  if (desalRate>0&&(!(salt>0)||machines.desalinator.count===0))
    throw new Error('含盐水流量太小，无法可靠估算盐仓时间。');
  const saltStorage=desalRate>0?{
    thresholdKg,storedSaltKg,remainingKg,
    evenSplit:untilFull(salt/machines.desalinator.count),
    fullLoad:untilFull(salt/desalRate*saltCapacity),
    measuredLine:measured>0?untilFull(salt/total*measured):null,
  }:null;
  const observation=lines===null?null:{measuredKgPerS:measured,linesAtMeasuredRate:lines,
    singleLineDeficitKgPerS:Math.max(0,total-measured)};
  const mixedSalts=[rates.saltWater,rates.brine,rates.murkyBrine].filter(v=>v>0).length>1;
  const warnings=[];
  if (storedSaltKg>=thresholdKg) warnings.push('实测盐仓已达清盐线，先核实工人能否清盐，停机期间不要按额定产能供水。');
  if (mixedSalts) warnings.push('多种含盐包交替到达，机内可同时有几种原料。台数和功耗按每种料单独加工粗估。实收应扣掉管存和机存，不能按取电秒数乘 5。');
  if (observation) warnings.push('实测并联数要求来水比例和设备布局一致，读数包含停机时间。饥饿供料或短批读数不能代表饱和产能。');
  return {uptimePercent, cycleSeconds:cycle, liquidPacketKg:packet, mixedSalts, observation, saltStorage, warnings,
    sources:sources.map(s => ({id:s.id, input:perPeriod(s.input), clean:perPeriod(s.clean),
      salt:perPeriod(s.salt), dirty:perPeriod(s.dirty)})),
    totals:{input:perPeriod(total), clean:perPeriod(clean), salt:perPeriod(salt),
      filter:perPeriod(filter), toxicSand:perPeriod(soil)},
    machines, power:{averageW:machines.desalinator.averagePowerW + machines.purifier.averagePowerW,
      averageHeatKDTUPerS:machines.desalinator.averageHeatKDTUPerS + machines.purifier.averageHeatKDTUPerS,
      simultaneousW:machines.desalinator.simultaneousPowerW + machines.purifier.simultaneousPowerW},
    pipes, oneLine:{maxScale, maxInputKgPerS:total * maxScale, limiting, limits},
  };
}
