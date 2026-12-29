const fail = message => { throw new TypeError(message); };
const own = (obj, key) => {
  if (obj === null || typeof obj !== 'object') return fail('需要对象或数组。');
  const d = Object.getOwnPropertyDescriptor(obj, key);
  if (!d || !Object.prototype.hasOwnProperty.call(d, 'value')) return fail('缺少字段或字段为访问器：' + key + '。');
  return d.value;
};

function keysOnly(value, allowed) {
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !allowed(key)) return fail('存在未知字段：' + String(key) + '。');
    const d = Object.getOwnPropertyDescriptor(value,key);
    if (!d || !Object.prototype.hasOwnProperty.call(d,'value')) return fail('禁止访问器字段：' + key + '。');
  }
}

function arrayLength(value, min, max) {
  if (!Array.isArray(value)) return fail('需要数组。');
  const n = own(value, 'length');
  if (n < min || n > max) return fail('数组长度须为 ' + min + '–' + max + '。');
  keysOnly(value, key => key === 'length' || /^(0|[1-9]\d*)$/.test(key) && Number(key) < n);
  return n;
}

function parseLayout(layout) {
  const height = arrayLength(layout, 1, 32);
  const rows = [];
  let width = 0, source, targets = [];
  for (let i = 0; i < height; i++) {
    const row = own(layout, String(i));
    if (typeof row !== 'string' || row.length < 1 || row.length > 48) return fail('每行须为 1–48 个字符的字符串。');
    if (!i) width = row.length;
    if (row.length !== width) return fail('各行宽度必须一致。');
    if (!/^[.#+STt]+$/.test(row)) return fail('未知字符，只允许 . # + S T t。');
    const y = height - 1 - i;
    rows.push(row);
    for (let x = 0; x < width; x++) {
      if (row[x] === 'S') {
        if (source) return fail('只能有一个供料点 S。');
        source = [x, y];
      }
      if (row[x] === 'T' || row[x] === 't') targets.push([x, y]);
    }
  }
  if (!source) return fail('缺少供料点 S。');
  if (targets.length < 1 || targets.length > 32) return fail('目标 T/t 数量须为 1–32。');
  targets.sort((a,b) => a[1]-b[1] || a[0]-b[0]);
  const cell = (x,y) => rows[height-1-y][x];
  return { width, height, source, targets, cell };
}

function point(value, grid) {
  arrayLength(value, 2, 2);
  const x = own(value, '0'), y = own(value, '1');
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x >= grid.width || y < 0 || y >= grid.height) return fail('坐标须为网格内的整数 [x,y]。');
  return [x,y];
}

function reachable(grid, x, y, tx, ty) {
  const dx = tx-x, dy = ty-y, ax = Math.abs(dx), ay = Math.abs(dy);
  if (ax > 4 || ay > 4) return false;
  const horizontal = ax >= ay;
  const major = horizontal ? ax : ay, minor = horizontal ? ay : ax;
  for (let step = 1; step < major; step++) {
    const offset = Math.floor((Math.floor(major/2) + step*minor)/major);
    const px = x + Math.sign(dx)*(horizontal ? step : offset);
    const py = y + Math.sign(dy)*(horizontal ? offset : step);
    const cell = grid.cell(px,py);
    if (cell === '#' || cell === 'T') return false;
  }
  return true;
}

export function sweepLine(layout, from, to) {
  const grid = parseLayout(layout);
  const [x,y] = point(from, grid), [tx,ty] = point(to, grid);
  return reachable(grid,x,y,tx,ty);
}

function countBits(n) {
  n >>>= 0;
  n -= (n >>> 1) & 0x55555555;
  n = (n & 0x33333333) + ((n >>> 2) & 0x33333333);
  return (((n + (n >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

function overlaps(a,b) {
  return a.vertical === b.vertical
    ? (a.vertical ? a.x === b.x && Math.abs(a.y-b.y) <= 2 : a.y === b.y && Math.abs(a.x-b.x) <= 2)
    : Math.abs(a.x-b.x) <= 1 && Math.abs(a.y-b.y) <= 1;
}

export function planSweep(options) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) return fail('需要包含 layout 和 vertical 的对象。');
  keysOnly(options, key => key === 'layout' || key === 'vertical');
  const layout = own(options, 'layout'), vertical = own(options, 'vertical');
  if (typeof vertical !== 'boolean') return fail('vertical 必须为布尔值。');
  const grid = parseLayout(layout);
  const { width, height, source, targets, cell } = grid;
  const candidates = [];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    for (const upright of vertical ? [false,true] : [false]) {
      if (upright ? y < 1 || y >= height-1 : x < 1 || x >= width-1) continue;
      if (cell(x,y) !== '.' || cell(x-(upright?0:1),y-(upright?1:0)) !== '.' ||
          cell(x+(upright?0:1),y+(upright?1:0)) !== '.') continue;
      if (!reachable(grid,x,y,...source)) continue;
      let mask = 0;
      const distances = targets.map(([tx,ty],i) => {
        if (!reachable(grid,x,y,tx,ty)) return Infinity;
        mask |= 1 << i;
        return (tx-x)**2 + (ty-y)**2;
      });
      if (mask) candidates.push({x,y,vertical:upright,mask,distances});
    }
  }
  let best = [], bestCount = 0, bestCost = Infinity, bestVertical = Infinity;
  function consider(arms, mask) {
    const count = countBits(mask);
    if (count < bestCount || (count === bestCount && arms.length > best.length)) return;
    let cost = 0;
    for (let k = 0; k < targets.length; k++) if ((mask >>> k) & 1) {
      cost += Math.min(...arms.map(a => a.distances[k]));
    }
    const turns = arms.reduce((n,a) => n + Number(a.vertical), 0);
    if (count > bestCount || arms.length < best.length || cost < bestCost ||
        (cost === bestCost && turns < bestVertical)) {
      best = arms; bestCount = count; bestCost = cost; bestVertical = turns;
    }
  }
  for (const a of candidates) consider([a], a.mask);
  for (let i = 0; i < candidates.length; i++) for (let j = i+1; j < candidates.length; j++) {
    const a = candidates[i], b = candidates[j], mask = a.mask | b.mask;
    if (countBits(mask) <= bestCount && best.length < 2) continue;
    if (overlaps(a,b)) continue;
    consider([a,b], mask);
  }
  const arms = best.map(a => ({x:a.x,y:a.y,vertical:a.vertical,targets:[]}));
  const covered = [], uncovered = [];
  targets.forEach((target,k) => {
    let chosen = -1, distance = Infinity;
    best.forEach((a,i) => { if (a.distances[k] < distance) { chosen = i; distance = a.distances[k]; } });
    if (chosen < 0) uncovered.push(target);
    else { covered.push(target); arms[chosen].targets.push(target); }
  });
  return {width,height,source,targets,arms,covered,uncovered,candidates:candidates.length};
}
