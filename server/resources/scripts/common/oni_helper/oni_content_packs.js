/** COMMON 表示有可独立使用的通用部分，不是存档里的 DLC 代号。 */
export const PACK_NAMES = Object.freeze({
  COMMON: '通用',
  EXPANSION1_ID: '眼冒金星',
  DLC2_ID: '寒霜',
  DLC3_ID: '仿生',
  DLC4_ID: '史前',
  DLC5_ID: '水生',
});

/** @param {string} id */
export function packName(id) {
  return Object.prototype.hasOwnProperty.call(PACK_NAMES, id)
    ? PACK_NAMES[/** @type {keyof typeof PACK_NAMES} */ (id)] : id;
}

/** @param {{buildingDlc?: string, targetDlc?: string}} profile */
export function packHint(profile) {
  const {buildingDlc, targetDlc} = profile;
  if (buildingDlc) return '建筑需要' + packName(buildingDlc);
  if (targetDlc) return '建筑通用，示例需要' + packName(targetDlc);
  return '通用建筑，另核当地资源';
}
