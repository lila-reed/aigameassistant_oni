/** 发行包仅编译游戏实现。SDK 由平台提供，内置静态文件按入口的相对路径读取。 */
const { buildSync } = require('esbuild');
const { main, aigameassistant } = require('../package.json');
buildSync({
  absWorkingDir: require('node:path').resolve(__dirname, '..'),
  entryPoints: [aigameassistant.source], outfile: main,
  bundle: true, platform: 'node', target: 'node26', format: 'cjs', packages: 'external',
  define: { 'import.meta.url': 'pluginUrl' },
  banner: { js: "const pluginUrl = require('node:url').pathToFileURL(__filename).href;" },
});
