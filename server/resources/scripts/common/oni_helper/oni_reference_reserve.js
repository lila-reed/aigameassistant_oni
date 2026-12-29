/** 按同一封闭统计边界的两次库存读数估算补给时间。 */
export function reservePlan(request) {
  if (!request || typeof request !== 'object' || Array.isArray(request))
    throw new Error('请提供库存观察参数。');
  const { beforeKg, afterKg, elapsedSeconds, floorKg, leadSeconds, uncertaintyKg = 0 } = request;
  for (const [name, value] of [['初次库存', beforeKg], ['末次库存', afterKg], ['库存阈值', floorKg],
    ['补给提前量', leadSeconds], ['读数误差', uncertaintyKg]])
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
      throw new Error(name + ' 须为非负有限数字。');
  if (typeof elapsedSeconds !== 'number' || !Number.isFinite(elapsedSeconds) || elapsedSeconds <= 0)
    throw new Error('观察间隔须为正的有限数字。');
  const finite = value => {
    if (!Number.isFinite(value)) throw new Error('计算结果超出可用数值范围。');
    return value;
  };
  const netKgPerSecond = finite((beforeKg - afterKg) / elapsedSeconds);
  const usableKg = Math.max(0, afterKg - floorKg);
  const warnings = [
    '封闭测试架总量阈值不能直接套到其他布局。',
    '总量趋势不代表设备真实耗速或局部库存可达性。',
    '线性趋势只适用于当前阶段，不能推算换阶段后的表现。'
  ];
  const result = { state: 'unclear', netKgPerSecond, usableKg, secondsToFloor: null,
    startBySeconds: null, triggerKg: null, earliestSeconds: null, latestSeconds: null, warnings };
  const beforeLow = Math.max(0, beforeKg - uncertaintyKg);
  const beforeHigh = finite(beforeKg + uncertaintyKg);
  const afterLow = Math.max(0, afterKg - uncertaintyKg);
  const afterHigh = finite(afterKg + uncertaintyKg);
  // 同一个末次读数同时决定剩余量和斜率。
  const timeToFloor = (before, after) => {
    if (after <= floorKg) return 0;
    if (before <= after) return null;
    return finite((after - floorKg) / (before - after) * elapsedSeconds);
  };
  result.earliestSeconds = timeToFloor(beforeHigh, afterLow);
  result.latestSeconds = timeToFloor(beforeLow, afterHigh);
  if (afterKg <= floorKg) {
    return { ...result, state: 'below', secondsToFloor: 0, startBySeconds: 0 };
  }
  if (beforeLow > afterHigh) {
    result.state = 'depleting';
    result.secondsToFloor = timeToFloor(beforeKg, afterKg);
    result.startBySeconds = Math.max(0, result.secondsToFloor - leadSeconds);
    result.triggerKg = finite(floorKg + finite(netKgPerSecond * leadSeconds));
  } else if (afterLow > beforeHigh) {
    result.state = 'filling';
  } else {
    warnings.push('读数误差范围内无法确认净耗或净增，中心预测不可靠。');
  }
  return result;
}
