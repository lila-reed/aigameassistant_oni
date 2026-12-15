/** Human-facing display order. Colors also identify coincident utility runs. */
export const LAYERS = {
  building: ['建筑', '#38a687'], wall: ['背景建筑', '#8c94a0'],
  gas: ['气体管道', '#efac44'], liquid: ['液体管道', '#48b9f8'],
  solid: ['固体运载管道', '#ac88ed'], tube: ['运输管', '#b68d6c'],
  power: ['电路', '#e46663'], logic: ['信号线', '#57c991'],
  matter: ['内容物', '#56b5b4'], pin: ['标记', '#eda23d'], grid: ['网格', '#879fae'],
};
/** Game bit order, in blueprint coordinates. */
export const SIDES = [[1,-1,0,'左'],[2,1,0,'右'],[4,0,1,'上'],[8,0,-1,'下']];

/** Devices with ports remain buildings. Only network layers are classified by medium. */
export function category(row) {
  if (row.kind === 'wire') return row.layer.includes('Logic') ? 'logic' : 'power';
  if (row.kind === 'pipe') {
    if (row.layer.includes('Solid')) return 'solid';
    if (row.layer.includes('Liquid')) return 'liquid';
    if (row.layer.includes('Travel')) return 'tube';
    return 'gas';
  }
  return row.kind;
}

/** Index every occupied cell, including offsets below or left of the anchor. */
export function indexSheet(sheet) {
  const [width] = sheet.size;
  const cells = new Map();
  const counts = {};
  const list = sheet.items.map(row => {
    const layer = category(row);
    counts[layer] = (counts[layer] ?? 0) + 1;
    const entry = { row, layer, left: Infinity, bottom: Infinity, right: -Infinity, top: -Infinity };
    for (const [dx,dy] of row.footprint ?? [[0,0]]) {
      const x = row.x + dx, y = row.y + dy, key = y*width + x;
      entry.left = Math.min(x, entry.left);
      entry.bottom = Math.min(y, entry.bottom);
      entry.right = Math.max(x+1, entry.right);
      entry.top = Math.max(y+1, entry.top);
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(entry);
    }
    return entry;
  });
  /** Never wrap across opposite edges of the map. */
  const at = (x,y) => x < 0 || x >= width ? [] : cells.get(y*width + x) ?? [];
  /** Only contiguous identical tiles share an edge. Pipes use the explicit masks instead. */
  function tileMask(row) {
    return SIDES.reduce((mask,[bit,dx,dy]) => at(row.x+dx,row.y+dy)
      .some(e=>e.row.prefab===row.prefab && e.row.layer===row.layer) ? mask | bit : mask, 0);
  }
  counts.pin = sheet.markers.length;
  counts.matter ||= sheet.items.filter(row => row.contents?.length).length;
  return {list, counts, at, tileMask};
}
