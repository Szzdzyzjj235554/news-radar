'use strict';

/*
 * 回归验证入口：顺序跑「浮窗几何 / 生命周期」相关自检，聚合结果。
 *
 *   npm run verify                 # 核心三项（宽度稳定、生命周期扫查、二次启动）
 *   npm run verify:full            # 核心 + 主题 / 管理窗口 / 粉色主题与任务栏覆盖
 *   npm run verify:packaged        # 用 dist 里最新 portable 产物跑核心三项
 *   node scripts/verify/run-all.cjs --only=width-stable,second-instance
 *   node scripts/verify/run-all.cjs --list
 *
 * 每支脚本的详细结果写在 _shots/<name>/result.json。
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const args = process.argv.slice(2);
const has = (flag) => args.includes(flag);

const CHECKS = [
  {
    name: 'width-stable',
    script: 'width-stable-check.cjs',
    group: 'core',
    desc: '宽度压力 + 自然刷新不漂移',
  },
  {
    name: 'lifecycle-sweep',
    script: 'widget-lifecycle-sweep.cjs',
    group: 'core',
    desc: '主题/列数/显隐/高度/任务栏条全流程',
  },
  {
    name: 'second-instance',
    script: 'second-instance-check.cjs',
    group: 'core',
    desc: '再次启动不会隐藏浮窗',
  },
  {
    name: 'pink-overlap',
    script: 'pink-overlap-check.cjs',
    group: 'full',
    desc: '粉色主题 + 允许覆盖任务栏',
  },
  {
    name: 'theme',
    script: 'theme-check.cjs',
    group: 'full',
    desc: '主题切换 / 展示范围 / 不翻页',
  },
  {
    name: 'manage',
    script: 'manage-check.cjs',
    group: 'full',
    desc: '管理窗口搜索直接显隐',
  },
  {
    name: 'app-smoke',
    script: 'app-smoke.cjs',
    group: 'full',
    desc: '行情刷新 / 面板数据 / 题材窗口 / 任务栏四边',
  },
];

if (has('--list')) {
  for (const item of CHECKS) console.log(`${item.group.padEnd(4)}  ${item.name.padEnd(16)} ${item.desc}`);
  process.exit(0);
}

/** 找 dist 下版本号最高的 portable exe。 */
function latestPortable() {
  const dist = path.join(ROOT, 'dist');
  if (!fs.existsSync(dist)) return null;
  const files = fs
    .readdirSync(dist)
    .map((name) => {
      const m = name.match(/^选股王桌面版-(\d+)\.(\d+)\.(\d+)-portable\.exe$/);
      return m ? { name, key: [Number(m[1]), Number(m[2]), Number(m[3])] } : null;
    })
    .filter(Boolean)
    .sort((a, b) => b.key[0] - a.key[0] || b.key[1] - a.key[1] || b.key[2] - a.key[2]);
  return files.length ? path.join(dist, files[0].name) : null;
}

let selected = CHECKS.filter((c) => c.group === 'core' || has('--full'));
const onlyArg = args.find((a) => a.startsWith('--only='));
if (onlyArg) {
  const wanted = onlyArg.slice('--only='.length).split(',').map((s) => s.trim()).filter(Boolean);
  selected = CHECKS.filter((c) => wanted.includes(c.name));
  const missing = wanted.filter((w) => !CHECKS.some((c) => c.name === w));
  if (missing.length) {
    console.error(`[verify] 未知检查项：${missing.join(', ')}`);
    process.exit(2);
  }
}

const env = Object.assign({}, process.env);
if (has('--packaged')) {
  const exe = latestPortable();
  if (!exe) {
    console.error('[verify] dist 里没有 portable 产物，先执行 npm run build');
    process.exit(2);
  }
  env.NR_EXE = exe;
  console.log(`[verify] 使用打包产物：${path.basename(exe)}`);
}

const results = [];
/** 同步休眠，等上一个 portable 实例完全释放解包目录再启动下一个。 */
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
for (const item of selected) {
  const started = Date.now();
  console.log(`\n[verify] ▶ ${item.name}（${item.desc}）`);
  const res = spawnSync(process.execPath, [path.join(__dirname, item.script)], {
    cwd: ROOT,
    env,
    stdio: 'inherit',
  });
  const seconds = Math.round((Date.now() - started) / 1000);
  const code = res.status == null ? -1 : res.status;
  results.push({ name: item.name, code, seconds });
  if (code !== 0) console.error(`[verify] ✗ ${item.name} 退出码 ${code}`);
  else console.log(`[verify] ✓ ${item.name}（${seconds}s）`);
  // portable 版所有用例共用同一个解包目录，上一个实例刚退出时立刻启动下一个
  // 会排队等解包，偶尔超过 CDP 连接超时。留 3 秒缓冲。
  if (item !== selected[selected.length - 1]) sleepSync(3000);
}

console.log('\n[verify] 汇总');
for (const r of results) {
  console.log(`  ${r.code === 0 ? '✓' : '✗'} ${r.name.padEnd(16)} ${String(r.seconds + 's').padStart(5)}`);
}
const failed = results.filter((r) => r.code !== 0);
if (failed.length) {
  console.error(`\n[verify] 失败 ${failed.length}/${results.length}：${failed.map((r) => r.name).join(', ')}`);
  process.exit(1);
}
console.log(`\n[verify] 全部通过（${results.length} 项）。详细结果见 _shots/<name>/result.json`);
