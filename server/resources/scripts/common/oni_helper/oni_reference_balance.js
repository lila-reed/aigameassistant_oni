const EPS = 1e-10;
const RESIDUAL = 1e-8;

function invalid(message) {
  throw new Error(message);
}

function record(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('请使用普通对象。');
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) invalid('请使用普通对象，不能传入自定义原型。');
  return value;
}

function field(object, key, optional = false) {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  if (!descriptor) {
    if (optional) return undefined;
    invalid('缺少字段 ' + key + '。');
  }
  if (!Object.hasOwn(descriptor, 'value')) invalid('字段不能使用访问器。');
  return descriptor.value;
}

function list(value, min, max) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype ||
      value.length < min || value.length > max) invalid('数组长度或类型无效。');
  const result = [];
  for (let i = 0; i < value.length; i++) result.push(field(value, String(i)));
  return result;
}

function number(value, label, min = -Infinity, max = Infinity) {
  if (!Number.isFinite(value) || value < min || value > max) invalid(label + '超出有效范围。');
  return value;
}

function idOf(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 256) invalid('ID 必须为非空字符串。');
  return value;
}

function finite(value) {
  if (!Number.isFinite(value)) invalid('数值过大，无法可靠计算。');
  return value;
}

function flows(value) {
  return list(value, 0, 128).map(item => {
    record(item);
    return { id: idOf(field(item, 'id')), rate: number(field(item, 'rate'), '流率', 0) };
  });
}

// 行列缩放后使用带主元的消元，最后用原方程检查残差。
function solveLinear(matrix, rhs, size) {
  if (!size) return [];
  if (matrix.length < size) invalid('未知台数多于独立目标，请增加目标或固定部分台数。');
  const scales = Array.from({ length: size }, (_, j) =>
    Math.max(...matrix.map(row => Math.abs(row[j]))));
  if (scales.some(s => s === 0)) invalid('存在无法由目标确定的台数，请增加独立目标。');
  const a = matrix.map((row, i) => {
    const scaled = row.map((v, j) => v / scales[j]);
    const scale = Math.max(...scaled.map(Math.abs));
    if (!scale) return [...scaled, rhs[i]];
    return [...scaled.map(v => v / scale), finite(rhs[i] / scale)];
  });
  for (let col = 0; col < size; col++) {
    let pivot = col;
    for (let i = col + 1; i < a.length; i++)
      if (Math.abs(a[i][col]) > Math.abs(a[pivot][col])) pivot = i;
    if (Math.abs(a[pivot][col]) < EPS) invalid('目标欠定或方程接近奇异，请调整目标或固定台数。');
    [a[col], a[pivot]] = [a[pivot], a[col]];
    for (let i = col + 1; i < a.length; i++) {
      const factor = a[i][col] / a[col][col];
      for (let j = col; j <= size; j++) a[i][j] = finite(a[i][j] - factor * a[col][j]);
    }
  }
  const y = Array(size).fill(0);
  for (let i = size - 1; i >= 0; i--) {
    let value = a[i][size];
    for (let j = i + 1; j < size; j++) value -= a[i][j] * y[j];
    y[i] = finite(value / a[i][i]);
  }
  return y.map((v, j) => finite(v / scales[j]));
}

function machineCeil(count) {
  const nearest = Math.round(count);
  const tolerance = Math.min(1e-4, 1e-7 * Math.max(1, count));
  return nearest > 0 && Math.abs(count - nearest) <= tolerance ? nearest : Math.ceil(count);
}

/** 求各方案台数。目标和资源流率均使用调用方提供的同一单位每秒。 */
export function solveFlows(rows, targets = []) {
  const plans = list(rows, 1, 32).map(item => {
    record(item);
    const count = field(item, 'count', true);
    if (Object.hasOwn(item, 'count')) number(count, '台数', 0, Number.MAX_SAFE_INTEGER);
    const inputs = flows(field(item, 'inputs'));
    const outputs = flows(field(item, 'outputs'));
    const net = new Map();
    for (const x of inputs) net.set(x.id, finite((net.get(x.id) ?? 0) - x.rate));
    for (const x of outputs) net.set(x.id, finite((net.get(x.id) ?? 0) + x.rate));
    return { id: idOf(field(item, 'id')), count,
      uptime: number(field(item, 'uptime'), '运行率', 0, 1),
      powerW: number(field(item, 'powerW'), '功率'),
      heatKDTUPerS: number(field(item, 'heatKDTUPerS'), '热率'),
      inputs, outputs, net };
  });
  const goals = new Map();
  for (const item of list(targets, 0, 32)) {
    record(item);
    const id = idOf(field(item, 'id'));
    if (goals.has(id)) invalid('目标 ID 重复，请合并目标。');
    goals.set(id, number(field(item, 'rate'), '目标流率'));
  }
  const unknown = plans.filter(p => p.count === undefined);
  const matrix = [];
  const rhs = [];
  for (const [id, rate] of goals) {
    let fixed = 0;
    for (const p of plans) if (p.count !== undefined)
      fixed = finite(fixed + (p.net.get(id) ?? 0) * p.count * p.uptime);
    matrix.push(unknown.map(p => finite((p.net.get(id) ?? 0) * p.uptime)));
    rhs.push(finite(rate - fixed));
  }
  const solution = solveLinear(matrix, rhs, unknown.length);
  for (let i = 0; i < solution.length; i++) {
    if (solution[i] < 0) invalid('需要负台数，请调整目标或固定台数。');
    if (solution[i] > Number.MAX_SAFE_INTEGER) invalid('所需台数过大，请调整目标。');
  }
  unknown.forEach((p, i) => { p.count = solution[i]; });
  for (const [id, rate] of goals) {
    let actual = 0;
    let scale = Math.abs(rate);
    for (const p of plans) {
      const term = finite((p.net.get(id) ?? 0) * p.count * p.uptime);
      actual = finite(actual + term);
      scale = finite(scale + Math.abs(term));
    }
    if (Math.abs(actual - rate) > RESIDUAL * scale)
      invalid('目标与各方案流量冲突，请检查固定台数和目标。');
  }
  if (!plans.some(p => p.count > 0 && p.uptime > 0)) invalid('没有运行中的方案，请调整台数或目标。');
  const resources = new Map();
  let powerW = 0, heatKDTUPerS = 0, generatedW = 0, consumedW = 0;
  const result = plans.map(p => {
    const activeCount = finite(p.count * p.uptime);
    const power = finite(p.powerW * activeCount);
    const heat = finite(p.heatKDTUPerS * activeCount);
    powerW = finite(powerW + power);
    heatKDTUPerS = finite(heatKDTUPerS + heat);
    if (power > 0) generatedW = finite(generatedW + power);
    else consumedW = finite(consumedW - power);
    for (const [items, key] of [[p.inputs, 'consumed'], [p.outputs, 'produced']]) {
      for (const item of items) {
        if (!resources.has(item.id)) resources.set(item.id, { id: item.id, produced: 0, consumed: 0 });
        const resource = resources.get(item.id);
        resource[key] = finite(resource[key] + item.rate * activeCount);
      }
    }
    return { id: p.id, count: p.count, uptime: p.uptime, activeCount,
      minMachines: machineCeil(p.count), powerW: power, heatKDTUPerS: heat };
  });
  return { rows: result, resources: [...resources.values()].map(r =>
    ({ ...r, net: finite(r.produced - r.consumed) })),
    powerW, heatKDTUPerS, generatedW, consumedW };
}
