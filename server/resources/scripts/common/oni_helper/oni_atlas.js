/** Resources belong to the installed game build, independently of the MCP version. */
export const ATLAS_CONFIG = '/config/oni_atlas.json';
const BUILD = /^U\d+-\d+$/;
const PNG = /^[A-Za-z0-9_-]+(?:\/(?:\d|1[0-5]))?\.png$/;

/** Normalize the manifest only. Never resolve paths from user-supplied blueprint fields. */
export function readManifest(value) {
  if (!BUILD.test(value?.gameBuild) || value.baseUrl !== '/image/oni/' ||
      !/^[a-f0-9]{8,64}$/i.test(value.revision) || !value.buildings || !value.elements) {
    throw new Error('蓝图图集配置无效');
  }
  return {...value, buildings:Object.assign(Object.create(null), value.buildings),
    elements:Object.assign(Object.create(null), value.elements)};
}

/** Resolve a specific native connection state, falling back to the base sprite. */
export function spriteUrl(atlas, prefab, mask) {
  const building = atlas.buildings[prefab];
  const file = building?.tiles?.[mask] ?? building?.image;
  return typeof file === 'string' && PNG.test(file) ? atlas.baseUrl + file + '?v=' + atlas.revision : null;
}

/** Include both versions in the warning and distinguish missing data from a mismatch. */
export function atlasWarning(atlas, gameBuild) {
  if (!atlas?.gameBuild) return '内置蓝图资源不可用，部分建筑只能显示名称。';
  if (!gameBuild) return '图集版本 ' + atlas.gameBuild + '，未能确认当前游戏版本。';
  if (gameBuild === atlas.gameBuild) return '';
  return '蓝图资源版本不符。图集 ' + atlas.gameBuild + '，当前游戏 ' + gameBuild + '。请更新图集后再依据预览做决策。';
}
