import { z } from 'zod';
import { PACK_NAMES } from '../../../resources/scripts/common/oni_helper/oni_content_packs.js';

export type Edition = keyof typeof PACK_NAMES;
export const EDITION = z.enum(Object.keys(PACK_NAMES) as [Edition, ...Edition[]]);
type Pack = Exclude<Edition, 'COMMON'>;

const space = 'EXPANSION1_ID';
const frosty = 'DLC2_ID';
const bionic = 'DLC3_ID';
const ancient = 'DLC4_ID';
const aquatic = 'DLC5_ID';

/** U60-766861，图纸中至少一种建筑的原生配置要求相应包。 */
const buildings: ReadonlyMap<string, Pack> = new Map<string, Pack>([
  ['launch_service', space],
  ['bionic_bay', bionic], ['remote_console', bionic], ['remote_stable', bionic], ['remote_well', bionic],
  ['clam_bed', aquatic], ['clam_store', aquatic], ['palm_lumber', aquatic], ['coral_oxygen', aquatic], ['marine_ranch', aquatic],
  ['rubber_line', aquatic], ['wall_reef', aquatic], ['wide_farm', aquatic],
]);

/** 通用结构仍可能要求专属种源、舱室或地形。只标原设计目标，改种、改养和搬到别的地点要重核。 */
const targets: ReadonlyMap<string, Pack> = new Map<string, Pack>([
  ['beeta_hive', space], ['grubfruit_ranch', space], ['grub_sulfur', space], ['slug_loft', space],
  ['niobium_quench', space], ['rocket_living', space],
  ['bammoth_graze', frosty], ['bammoth_feed', frosty],
  ['bonbon_seal', frosty], ['flox_stable', frosty], ['frost_farm', frosty], ['ice_oxylite', frosty],
  ['nectar_freezer', frosty], ['nectar_grove', frosty], ['crown_turn', frosty], ['squash_row', frosty], ['zoned_ranches', frosty],
  ['lumb_stable', ancient], ['megafrond_room', ancient], ['ovagro_spine', ancient], ['seakomb_tank', ancient],
  ['tower_kelp', aquatic], ['palm_feeder', aquatic],
]);

export function blueprintProfile(id: string) {
  const buildingDlc = buildings.get(id);
  const targetDlc = targets.get(id);
  const editions: Edition[] = [buildingDlc ?? targetDlc ?? 'COMMON'];
  // 石墨制富勒烯是空间版的一条供料路径，已有富勒烯的本体档仍可使用。
  if (id === 'supercoolant_lab') editions.push(space);
  return { editions, ...(buildingDlc && {buildingDlc}), ...(targetDlc && {targetDlc}) };
}
