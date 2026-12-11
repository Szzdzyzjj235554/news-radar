'use strict';

/**
 * 启动一个「截图专用」Electron 实例：
 *   npm run capture            # 三张图全截
 *   npm run capture -- quotes  # 只截行情列表
 *
 * 使用独立的 NR_CONFIG_PATH（_shots/config.json），不会污染真实用户配置。
 */

const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
const mode = String(process.argv[2] || process.env.NR_CAPTURE_MODE || 'all');
const shotsDir = path.join(root, '_shots');
const configPath = path.join(shotsDir, 'config.json');

fs.mkdirSync(shotsDir, { recursive: true });

// 每次从干净的基线配置开始，避免上一次运行残留的配置（旧版本号 / 上百只代码）影响截图。
fs.writeFileSync(
  configPath,
  JSON.stringify(
    {
      version: 9,
      codes: [],
      visibleCodes: null,
      bounds: { x: 200, y: 120, width: 280, height: 108 },
      columns: ['name', 'price', 'changePct'],
      floatMaxRows: 5,
      theme: 'blue',
      fontSize: 11,
      refreshMs: 1000,
    },
    null,
    2,
  ),
  'utf8',
);

const electronBin = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
if (!fs.existsSync(electronBin)) {
  console.error('找不到 electron 可执行文件，请先执行 npm install：', electronBin);
  process.exit(1);
}

const env = Object.assign({}, process.env, {
  NR_CAPTURE: '1',
  NR_CAPTURE_MODE: mode,
  NR_SHOTS_DIR: shotsDir,
  NR_CONFIG_PATH: configPath,
  ELECTRON_ENABLE_LOGGING: '0',
});

// 独立 userData：避免与正在运行的正式实例抢单实例锁，也避免污染真实缓存。
// 之前直接用默认 userData，正式实例开着时本进程会立刻 app.quit()，
// 结果是「什么也没截、退出码还是 0」，看起来像通过。
const userDataDir = path.join(shotsDir, 'capture-userdata');
const startedAt = Date.now();
const result = spawnSync(electronBin, [root, `--user-data-dir=${userDataDir}`], {
  cwd: root,
  env,
  stdio: 'inherit',
  windowsHide: false,
});
if (result.status !== 0) {
  console.error(`[capture] 应用退出码 ${result.status}`);
  process.exit(result.status == null ? 1 : result.status);
}

const verifyPath = path.join(shotsDir, 'verify.json');
let fresh = false;
try {
  fresh = fs.statSync(verifyPath).mtimeMs >= startedAt - 1000;
} catch (_) {
  fresh = false;
}
if (!fresh) {
  console.error('[capture] 没有生成新的 verify.json，截图流程没有真正执行');
  process.exit(1);
}
const verify = JSON.parse(fs.readFileSync(verifyPath, 'utf8'));
console.log(
  `[capture] 完成：mode=${verify.mode} 截图 ${verify.written.length} 张，` +
    `断言 ${Object.keys(verify.assertions).length} 项`,
);
for (const [name, value] of Object.entries(verify.assertions)) {
  if (value && (value.quoteCount === 0 || value.error || value.hasRows === false)) {
    console.error(`[capture] 断言异常：${name} ${JSON.stringify(value)}`);
    process.exitCode = 1;
  }
}
process.exit(process.exitCode || 0);
