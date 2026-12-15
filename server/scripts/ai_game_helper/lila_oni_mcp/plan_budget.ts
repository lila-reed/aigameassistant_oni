/** 材料按游戏定义的分类顺序提供，峰值功率以 W 为单位。 */
export type BudgetItem = {
  id: string;
  prefab: string;
  massKg: number[];
  choices: string[][];
  available: { tag: string; amount: number }[][];
  materials?: string[];
  consumeW?: number;
  produceW?: number;
};

export type BudgetOptions = { reserve?: Record<string, number>; maxWatts?: number; exclude?: string[] };

const PREFERRED = ['SandStone', 'Dirt', 'Cuprite'];
const SEARCH_BUDGET = 50000;

type Demand = { item: BudgetItem; index: number; kg: number; options: string[] };

/**
 * 整体核算材料分配，同一材料的多次快照按最小库存去重。
 */
export function budgetFor(items: BudgetItem[], options: BudgetOptions = {}) {
  const reasons: string[] = [];
  const stock = new Map<string, number>();
  for (const item of items)
    for (const group of item.available ?? [])
      for (const row of group ?? []) {
        if (!row || typeof row.tag !== 'string' || !Number.isFinite(row.amount) || row.amount < 0) continue;
        stock.set(row.tag, stock.has(row.tag) ? Math.min(stock.get(row.tag)!, row.amount) : row.amount);
      }
  const excluded = new Set(options.exclude ?? []);
  const demands: Demand[] = [];
  let invalidDemand = false;
  for (const item of items) {
    const count = Math.max(item.massKg?.length ?? 0, item.choices?.length ?? 0);
    if (!count || (item.materials && item.materials.length !== count)) {
      reasons.push(item.prefab + ' 的材料数量与分类不匹配。');
      invalidDemand = true;
      continue;
    }
    for (let index = 0; index < count; index++) {
      const kg = item.massKg[index];
      const forced = item.materials?.[index];
      const tags = [...new Set(item.choices[index] ?? [])].filter(
        (tag) => !excluded.has(tag) && (forced === undefined || forced === tag),
      );
      if (!Number.isFinite(kg) || kg < 0 || !tags.length) {
        invalidDemand = true;
        reasons.push(
          `${item.id}/${item.prefab} 材料组 ${index + 1} 无有效需求或无可选材料，检查指定材料、choices 与 exclude。`,
        );
        continue;
      }
      demands.push({ item, index, kg, options: tags });
    }
  }
  const reserve = options.reserve ?? {};
  const capacity = new Map<string, number>();
  for (const tag of stock.keys())
    capacity.set(tag, Math.max(0, (stock.get(tag) ?? 0) - Math.max(0, reserve[tag] ?? 0)));
  const rank = (tag: string) => {
    const i = PREFERRED.indexOf(tag);
    return i < 0 ? PREFERRED.length : i;
  };
  demands.sort(
    (a, b) =>
      a.options.length - b.options.length || b.kg - a.kg || a.item.id.localeCompare(b.item.id) || a.index - b.index,
  );
  for (const d of demands) d.options.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));

  // 受限项优先，在计算预算内回溯共享库存。
  let nodes = 0,
    exhausted = false;
  const picked = new Map<Demand, string>();
  const search = (at: number): boolean => {
    if (++nodes > SEARCH_BUDGET) {
      exhausted = true;
      return false;
    }
    if (at === demands.length) return true;
    const d = demands[at];
    for (const tag of d.options) {
      const left = capacity.get(tag) ?? 0;
      if (left + 1e-9 < d.kg) continue;
      capacity.set(tag, left - d.kg);
      picked.set(d, tag);
      if (search(at + 1)) return true;
      capacity.set(tag, left);
      picked.delete(d);
      if (exhausted) return false;
    }
    return false;
  };
  const feasible = !invalidDemand && search(0);
  const materials: Record<string, string[]> = {};
  if (feasible) for (const d of demands) (materials[d.item.id] ??= [])[d.index] = picked.get(d)!;
  const need: Record<string, number> = {},
    short: Record<string, number> = {};
  for (const d of demands) {
    const key = feasible
      ? picked.get(d)!
      : d.options.length
        ? d.options.join('|')
        : `${d.item.id}/group-${d.index + 1}`;
    need[key] = (need[key] ?? 0) + d.kg;
  }
  if (!feasible) {
    for (const [key, amount] of Object.entries(need)) {
      const tags = key.split('|');
      const usable = tags.map((tag) => Math.max(0, (stock.get(tag) ?? 0) - Math.max(0, reserve[tag] ?? 0)));
      // 不能直接把所有需求都算在同一种材料上，多选组仅报告必然缺口的下界。
      const deficit = Math.max(0, amount - usable.reduce((a, b) => a + b, 0));
      if (deficit) short[key] = Number(deficit.toFixed(3));
    }
    reasons.push(
      exhausted
        ? '材料组合搜索达到计算预算，无法确认该方案可行，拆分批次或减少备选材料组后重试。'
        : '现有库存无法同时满足所有建筑，缺口按共享材料库存核算，请补充可选材料或减少建造量。',
    );
  }
  const balance = feasible
    ? Object.entries(need).map(([tag, usedKg]) => {
        const beforeKg = stock.get(tag) ?? 0;
        const afterKg = Number((beforeKg - usedKg).toFixed(3));
        const reserveKg = options.reserve?.[tag] ?? 0;
        return { tag, beforeKg, usedKg, afterKg, reserveKg, reserveMet: afterKg >= reserveKg };
      })
    : [];
  const consumeW = items.reduce((n, i) => n + (Number.isFinite(i.consumeW) ? i.consumeW! : 0), 0);
  const produceW = items.reduce((n, i) => n + (Number.isFinite(i.produceW) ? i.produceW! : 0), 0);
  if (options.maxWatts != null && consumeW > options.maxWatts)
    reasons.push(`峰值用电 ${consumeW} W 超过上限 ${options.maxWatts} W，不以发电量抵消峰值需求。`);
  return {
    ok: feasible && !(options.maxWatts != null && consumeW > options.maxWatts),
    reasons,
    materials,
    need,
    short,
    balance,
    consumeW,
    produceW,
  };
}
