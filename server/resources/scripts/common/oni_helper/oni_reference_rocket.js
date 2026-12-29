/** 根据已安装的模块估算《眼冒金星》火箭的巡航能力。输入燃料为 kg，粒子引擎使用粒子数。 */
export function rocketPlan(rockets, request) {
  const fail = message => { throw new Error(message); };
  const number = (value, label, fallback = undefined) => {
    if (value === undefined && fallback !== undefined) return fallback;
    if (!Number.isFinite(value) || value < 0) fail(label + '必须为有限的非负数。');
    return value;
  };
  if (!Array.isArray(rockets) || !request || !Array.isArray(request.modules) || !request.modules.length)
    fail('请提供火箭模块数据和从底到顶的模块编号。');
  const byId = new Map(rockets.map(r => [r.id, r]));
  const modules = request.modules.map(id => {
    if (typeof id !== 'string' || !byId.has(id)) fail('未知火箭模块：' + String(id));
    return byId.get(id);
  });
  const fuel = number(request.fuel, '燃料');
  const oxidizerKg = number(request.oxidizerKg, '氧化剂', 0);
  const piloting = number(request.piloting, '驾驶属性', 0);
  const dataBanks = number(request.dataBanks, '数据光盘数量', 0);
  if (request.oxidizer !== undefined && (typeof request.oxidizer !== 'string' || !request.oxidizer))
    fail('氧化剂必须为原生物料编号。');
  if (!Number.isInteger(dataBanks)) fail('数据光盘数量必须为整数。');

  const warnings = [];
  let layoutValid = true;
  const warn = (message, invalid = false) => {
    warnings.push(message);
    if (invalid) layoutValid = false;
  };
  const engines = modules.filter(m => m.engine?.mainEngine);
  const engine = engines[0];
  if (engines.length !== 1) warn('火箭需要且只能安装一个主引擎。', true);
  if (engine && modules[0] !== engine) warn('主引擎必须位于最底部。', true);
  const tops = modules.filter(m => m.topOnly ?? ['NoseconeBasic', 'NoseconeHarvest', 'HabitatModuleSmall'].includes(m.id));
  if (tops.length !== 1 || modules.at(-1) !== tops[0]) warn('需要一个位于顶部的前锥或单人太空员前锥。', true);
  const passenger = modules.filter(m => m.passengerModule ?? ['HabitatModuleMedium', 'HabitatModuleSmall'].includes(m.id));
  const robots = modules.filter(m => m.roboPilot ?? m.id === 'RoboPilotModule');
  if ((!passenger.length && !robots.length) || passenger.length > 1 || robots.length > 1)
    warn('需要人工驾驶舱或机器驾驶舱，且每种驾驶舱最多一个。', true);
  const heightCells = modules.reduce((sum, m) => sum + number(m.heightCells, '模块高度'), 0);
  const maxHeightCells = engine?.engine.maxHeight ?? null;
  if (maxHeightCells !== null && heightCells > maxHeightCells) warn('模块总高度超过引擎限制。', true);
  const totalBurden = modules.reduce((sum, m) => sum + number(m.performance?.burden, '模块负担'), 0);
  const totalEnginePower = modules.reduce((sum, m) => sum + number(m.performance?.enginePower, '引擎动力'), 0);
  if (totalBurden <= 0) fail('模块总负担必须大于零。');
  const cargoCapacityKgByType = {};
  for (const m of modules) {
    if (m.cargoType && Number.isFinite(m.cargoCapacityKg) && m.cargoCapacityKg >= 0)
      cargoCapacityKgByType[m.cargoType] = (cargoCapacityKgByType[m.cargoType] ?? 0) + m.cargoCapacityKg;
  }
  const fuelPerHex = engine ? number(engine.performance?.fuelPerHex, '每格燃料') : 0;
  if (engine && fuelPerHex <= 0) fail('引擎缺少有效的每格燃料数据。');
  const fuelUnit = engine?.performance?.fuelUnit ?? 'kg';
  let fuelCapacity = engine?.physicalFuelCapacityKg ?? engine?.physicalParticleCapacity ?? 0;
  // 普通液缸只为液体燃料引擎提供额外容量。
  const liquidFuels = ['Petroleum', 'RefinedLipid', 'LiquidHydrogen'];
  for (const m of modules) {
    if (m === engine) continue;
    if (m.id === 'LiquidFuelTankCluster') {
      if (liquidFuels.includes(engine?.engine.fuelTag)) fuelCapacity += m.physicalFuelCapacityKg ?? 0;
      else warn('液体燃料舱与当前引擎燃料不匹配。', true);
    }
  }
  if (fuel > fuelCapacity) warn('输入燃料超过可识别的燃料容量。', true);

  const oxidizerTanks = modules.filter(m => m.oxidizerStorage || m.oxidizerTags ||
    ['OxidizerTankCluster', 'OxidizerTankLiquidCluster', 'SmallOxidizerTank'].includes(m.id));
  const oxidizerId = request.oxidizer ?? null;
  const efficiency = oxidizerId ? (engine?.engine.oxidizerEfficiencies?.[oxidizerId] ?? 0) : 0;
  let oxidizerCapacityKg = 0;
  let capacityKnown = true;
  for (const tank of oxidizerTanks) {
    const tags = tank.oxidizerTags ?? tank.oxidizerStorage?.acceptedTags;
    if (oxidizerId && Array.isArray(tags) && tags.length && !tags.includes(oxidizerId))
      warn('氧化剂与氧化剂舱不匹配：' + tank.id, true);
    if (!Array.isArray(tags) || !tags.length) warn('无法从模板确认氧化剂舱的物料过滤条件。');
    if (Number.isFinite(tank.oxidizerStorage?.capacityKg)) oxidizerCapacityKg += tank.oxidizerStorage.capacityKg;
    else capacityKnown = false;
  }
  if (!capacityKnown) warn('部分氧化剂舱缺少容量数据，容量上限无法确认。');
  if (engine?.engine.requiresOxidizer) {
    if (!oxidizerTanks.length) warn('此引擎需要氧化剂舱。', true);
    if (!oxidizerId || !efficiency) warn('请选择引擎支持的氧化剂。', true);
    if (capacityKnown && oxidizerKg > oxidizerCapacityKg) warn('输入氧化剂超过氧化剂舱容量。', true);
  } else if (oxidizerKg || oxidizerTanks.length) {
    warn('当前引擎不需要氧化剂。');
  }
  const usableFuel = engine?.engine.requiresOxidizer ? Math.min(fuel, oxidizerKg * efficiency) : fuel;
  const banksPerHex = robots[0]?.dataBanksPerHex ?? 0;
  const bankCapacity = robots[0]?.dataBankCapacity ?? null;
  if (robots.length && !banksPerHex) warn('缺少机器驾驶舱的数据光盘消耗率。', true);
  if (bankCapacity !== null && dataBanks > bankCapacity) warn('数据光盘数量超过驾驶舱容量。', true);
  if (robots.length && dataBanks === 0) warn('机器驾驶舱没有数据光盘。', true);
  if (!robots.length && dataBanks) warn('没有机器驾驶舱，输入的数据光盘不参与计算。');
  const fuelRange = fuelPerHex > 0 ? usableFuel / fuelPerHex : 0;
  const bankRange = robots.length && banksPerHex > 0 ? dataBanks / banksPerHex : null;
  const limitingRange = Math.min(fuelRange, passenger.length ? Infinity : bankRange ?? Infinity);
  // 百科中的单格耗量经过浮点序列化，整数边界允许极小误差。
  const rangeHex = Math.max(0, Math.floor(limitingRange + Math.max(1, limitingRange) * 1e-6));
  if (engine && fuelRange < 1) warn('燃料及有效氧化剂不足以飞行一格。');
  if (robots.length && bankRange !== null && bankRange < 1) warn('数据光盘不足以维持机器驾驶一格。');
  const baseSpeedHexPerCycle = totalEnginePower / totalBurden;
  // 假定乘员正在操作控制站，机器驾驶舱有光盘且未收到临时任务控制加成。
  const robotActive = robots.length && dataBanks > 1;
  const multiplier = passenger.length ? (1 + piloting * 0.025) * (robotActive ? 1.5 : 1) :
    robotActive ? 1 : 0;
  const speedHexPerCycle = baseSpeedHexPerCycle * multiplier;
  const fuelPerCycle = speedHexPerCycle * fuelPerHex;
  const oxidizerKgPerCycle = engine?.engine.requiresOxidizer && efficiency ? fuelPerCycle / efficiency : 0;
  const dataBanksPerCycle = robotActive ? speedHexPerCycle * banksPerHex : 0;
  const boostedHex = passenger.length && robotActive && bankRange !== null ? Math.min(rangeHex, bankRange) : 0;
  const cruiseCycles = speedHexPerCycle > 0 ? boostedHex / speedHexPerCycle +
    (rangeHex - boostedHex) / (passenger.length ? baseSpeedHexPerCycle * (1 + piloting * 0.025) : speedHexPerCycle) : null;
  if (boostedHex && boostedHex < rangeHex) warn('数据光盘耗尽后联驾加速停止，巡航时间按两段估算。');
  if (passenger.length) warn('乘员舱内需有可用的火箭控制站及合格驾驶员。');
  warn('巡航估算未计起降、停靠、临时任务控制加成和航路限制，需在游戏内核对发射条件。');
  return {
    modules: [...request.modules], engineId: engine?.id ?? null, layoutValid,
    heightCells, maxHeightCells, totalBurden, totalEnginePower, cargoCapacityKgByType,
    fuelUnit, fuelPerHex, fuelCapacity, loadedFuel: fuel, usableFuel,
    oxidizer: { id: oxidizerId, loadedKg: oxidizerKg, capacityKg: capacityKnown ? oxidizerCapacityKg : null, efficiency },
    dataBanks: { loaded: dataBanks, capacity: bankCapacity, perHex: banksPerHex },
    rangeHex, baseSpeedHexPerCycle, speedHexPerCycle, fuelPerCycle,
    oxidizerKgPerCycle, dataBanksPerCycle,
    equivalentCruiseCycles: cruiseCycles,
    warnings,
  };
}
