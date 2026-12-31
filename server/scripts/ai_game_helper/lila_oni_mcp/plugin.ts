import { fileURLToPath } from 'node:url';
import type { GamePlugin } from '@aigameassistant/sdk';
import { ONI_API } from '../../../resources/scripts/common/oni_helper/oni_helper_protocol.js';

/** 延迟装载游戏代码与 SQLite 扩展，禁用时无需本机 MOD。 */
export const plugin: GamePlugin = {
  id: 'oni_helper',
  title: '缺氧',
  description: '查看殖民地状态，与助手讨论工程方案，查阅图鉴、计算生产链，整理蓝图和训练文档。',
  page: '/html/oni_helper.html',
  artwork: '/image/oni/Headquarters.png',
  resourceRoot: fileURLToPath(new URL('../../../resources/', import.meta.url)),
  resources: [
    '/scripts/browser/oni_helper/', '/scripts/common/oni_helper/', '/image/oni/',
    '/html/oni_reference.html', '/config/oni_reference.json', '/css/oni_reference.css',
    '/html/oni_dashboard.html', '/css/oni_dashboard.css',
    '/config/oni_atlas.json', '/css/oni_helper.css', '/css/oni_blueprint.css', '/css/oni_footprint.css',
  ],
  root: ONI_API.root,
  create() {
    const { OniHelper }: typeof import('./service.js') = require('./service.ts');
    return new OniHelper();
  },
};
