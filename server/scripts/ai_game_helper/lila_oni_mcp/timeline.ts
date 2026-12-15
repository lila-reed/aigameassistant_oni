import { z } from 'zod';

/** 缺氧存档的真实时间位置。 */
export interface Timeline {
  /** 当前周期。 */
  cycle: number;
  /** 从存档开始累计的模拟秒数。 */
  timeSeconds: number;
  /** 当前活动世界编号。 */
  world: number;
}

/** 时间线记录必须完整且为有效数值。 */
export const TIMELINE = z.object({
  cycle: z.number().int().nonnegative(),
  timeSeconds: z.number().finite().nonnegative(),
  world: z.number().int().nonnegative(),
});

/** 判断历史记忆与当前游戏时间是否仍适用。 */
export function assessTimeline(
  recorded: Timeline | undefined,
  current: Timeline | undefined,
): { state: 'recent' | 'distant' | 'rollback' | 'world' | 'unknown'; recheck: boolean; deltaCycles?: number } {
  if (!recorded || !current || !TIMELINE.safeParse(recorded).success || !TIMELINE.safeParse(current).success)
    return { state: 'unknown', recheck: true };
  const deltaCycles = current.cycle - recorded.cycle;
  if (current.world !== recorded.world) return { state: 'world', recheck: true, deltaCycles };
  if (current.timeSeconds < recorded.timeSeconds - 1) return { state: 'rollback', recheck: true, deltaCycles };
  if (Math.abs(deltaCycles) >= 5) return { state: 'distant', recheck: true, deltaCycles };
  return { state: 'recent', recheck: false, deltaCycles };
}
