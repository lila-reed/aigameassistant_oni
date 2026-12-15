import {
  getSqliteManager, registerSqliteExtension,
} from '@aigameassistant/sdk/sqlite';
import { OniStore } from './oni_store.js';

const ONI_EXTENSION = 'oni';
registerSqliteExtension(ONI_EXTENSION, database => new OniStore(database));

/** 游戏数据随插件装配，不向其他插件使用的公共管理器添加属性。 */
export function getOniStore(manager = getSqliteManager()) {
  return manager.extension<OniStore>(ONI_EXTENSION);
}

export { getSqliteManager };
