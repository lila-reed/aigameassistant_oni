import modules from '../../../config/agents/game_helper/oni_modules.json' with { type: 'json' };
import type { GridPoint } from './grid_route.js';

/** 列表按需提供。默认提示不展开占地表、配方和操作。 */
export function moduleIndex() {
  return modules.map(({ name, title, terms, requires, verify }) => ({ name, title, terms, requires, verify }));
}

/** 纯几何建议。镜像只改变锚点布局，不要求 MOD 旋转建筑，也不改变技术、建筑层或玩家权限。 */
export function modulePlan(input: GridPoint & { name: string; mirror: boolean; count?: number; materials?: string[] }) {
  const pattern = modules.find((m) => m.name === input.name);
  if (!pattern) throw new Error('请先查询 modules 中可用的模块名');
  const count = input.count ?? pattern.count;
  const steps = Array.from({ length: count }, (_, i) =>
    pattern.slots.map((slot) => {
      const index = i * pattern.stride + slot.x;
      const dx = input.mirror ? count * pattern.stride - index - slot.width : index;
      return { x: input.x + dx, y: input.y + slot.y, prefab: slot.prefab, materials: input.materials };
    }),
  ).flat();
  return { title: pattern.title, count, steps, requires: pattern.requires, verify: pattern.verify };
}
