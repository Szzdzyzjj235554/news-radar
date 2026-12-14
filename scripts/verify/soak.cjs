'use strict';

/*
 * 长时稳定性采样（soak）：让浮窗持续刷新 N 分钟，每 15 秒记录几何尺寸、
 * 渲染层 innerWidth、JS 堆和进程树内存，检查「缓慢漂移 / 慢泄漏」。
 *
 * 用法：
 *   node scripts/verify/soak.cjs                       # 开发版，默认 30 分钟
 *   SOAK_MINUTES=60 node scripts/verify/soak.cjs
 *   NR_EXE="dist/选股王桌面版-1.3.8-portable.exe" node scripts/verify/soak.cjs
 *
 * 断言：宽度漂移 ≤2px，x/y 漂移 ≤2px，高度漂移 ≤6px。
 * 内存只报告并给出警告，不参与失败判定（受 GC 时机影响）。
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const outDir = path.join(ROOT, '_shots', 'soak');
fs.mkdirSync(outDir, { recursive: true });
const configPath = path.join(outDir, 'config.json');
const port = Number(process.env.NR_PORT || 9365);
const minutes = Math.max(1, Number(process.env.SOAK_MINUTES || 30));
const sampleMs = Math.max(2000, Number(process.env.SOAK_INTERVAL_MS || 15000));

fs.writeFileSync(
  configPath,
  JSON.stringify(
    {
      version: 9,
      codes: ['sh600000', 'sz000001', 'sz300750', 'sh601919', 'hk00700'],
      visibleCodes: null,
      bounds: { x: 100, y: 150, width: 280, height: 108 },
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

const electronBin = process.env.NR_EXE
  ? process.env.NR_EXE
  : path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const launchArgs = process.env.NR_EXE
  ? [`--remote-debugging-port=${port}`, `--user-data-dir=${path.join(outDir, 'userdata')}`]
  : [ROOT, `--remote-debugging-port=${port}`, `--user-data-dir=${path.join(outDir, 'userdata')}`];
const child = spawn(electronBin, launchArgs, {
  cwd: ROOT,
  env: Object.assign({}, process.env, {
    NR_CONFIG_PATH: configPath,
    ELECTRON_ENABLE_LOGGING: '0',
  }),
  stdio: ['ignore', 'pipe', 'pipe'],
});
const log = fs.createWriteStream(path.join(outDir, 'main.log'), { flags: 'w' });
child.stdout.on('data', (d) => log.write(d));
child.stderr.on('data', (d) => log.write(d));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeClient() {
  const client = { ws: null, id: 0, pending: new Map() };
  client.send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const msgId = ++client.id;
      client.pending.set(msgId, { resolve, reject });
      client.ws.send(JSON.stringify({ id: msgId, method, params }));
    });
  client.evaluate = async (expression) => {
    const res = await client.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) throw new Error(JSON.stringify(res.exceptionDetails));
    return res.result ? res.result.value : undefined;
  };
  client.close = () => {
    try {
      client.ws && client.ws.close();
    } catch (_) {
      /* ignore */
    }
  };
  return client;
}

async function connectPage(pattern, label) {
  const deadline = Date.now() + 45000;
  let page = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (res.ok) {
        const targets = await res.json();
        page = targets.find((t) => t.type === 'page' && pattern.test(t.url || ''));
        if (page) break;
      }
    } catch (_) {
      /* retry */
    }
    await sleep(300);
  }
  if (!page) throw new Error(`CDP 找不到 ${label}`);
  const client = makeClient();
  client.ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    client.ws.onopen = resolve;
    client.ws.onerror = reject;
  });
  client.ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && client.pending.has(msg.id)) {
      const { resolve, reject } = client.pending.get(msg.id);
      client.pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  };
  await client.send('Runtime.enable');
  return client;
}

async function waitFor(client, expression, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (await client.evaluate(expression)) return;
    } catch (_) {
      /* retry */
    }
    await sleep(200);
  }
  throw new Error(`等待超时：${label}`);
}

/** 读取整棵进程树（root + 所有子孙）的 WorkingSet64 之和。 */
function treeRssBytes() {
  try {
    const out = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,WorkingSetSize | ConvertTo-Json -Compress',
      ],
      { encoding: 'utf8', timeout: 15000, windowsHide: true },
    );
    if (out.status !== 0 || !out.stdout) return null;
    const rows = JSON.parse(out.stdout);
    const list = Array.isArray(rows) ? rows : [rows];
    const byParent = new Map();
    for (const r of list) {
      const pid = Number(r.ProcessId);
      const ppid = Number(r.ParentProcessId);
      if (!byParent.has(ppid)) byParent.set(ppid, []);
      byParent.get(ppid).push({ pid, rss: Number(r.WorkingSetSize) || 0 });
    }
    let total = 0;
    const queue = [child.pid];
    const seen = new Set();
    while (queue.length) {
      const pid = queue.shift();
      if (seen.has(pid)) continue;
      seen.add(pid);
      const self = list.find((r) => Number(r.ProcessId) === pid);
      if (self) total += Number(self.WorkingSetSize) || 0;
      for (const kid of byParent.get(pid) || []) queue.push(kid.pid);
    }
    return total;
  } catch (_) {
    return null;
  }
}

function kill() {
  if (!child.pid) return;
  try {
    spawnSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' });
  } catch (_) {
    /* ignore */
  }
}

const mb = (n) => (n == null ? null : Math.round((n / 1048576) * 10) / 10);
const range = (arr) => (arr.length ? Math.max(...arr) - Math.min(...arr) : 0);

(async () => {
  const watchdog = setTimeout(() => {
    console.error('[soak] 超时');
    kill();
    process.exit(3);
  }, (minutes + 5) * 60 * 1000);
  watchdog.unref();

  let widget = null;
  let manage = null;
  const samples = [];
  try {
    widget = await connectPage(/\/index\.html/i, 'index.html');
    await waitFor(widget, 'window.__nrFloatSnapshot && window.__nrFloatSnapshot().rows.length >= 1', 35000, '首屏');
    await widget.evaluate('window.nrDesktop.openManage()');
    manage = await connectPage(/\/manage\.html/i, 'manage.html');

    const deadline = Date.now() + minutes * 60 * 1000;
    let index = 0;
    while (Date.now() < deadline) {
      const state = await manage.evaluate(
        'window.nrDesktop.debugState().then((s) => ({ bounds: s.widgetBounds, rows: s.widgetScroll && s.widgetScroll.rows, theme: s.config.theme }))',
      );
      const innerWidth = await widget.evaluate('window.innerWidth');
      const heap = await widget.evaluate(
        'performance && performance.memory ? performance.memory.usedJSHeapSize : 0',
      );
      const rss = treeRssBytes();
      const b = state.bounds || {};
      samples.push({
        t: new Date().toISOString(),
        x: b.x,
        y: b.y,
        w: b.width,
        h: b.height,
        innerWidth,
        rows: state.rows,
        heap,
        rss,
      });
      index += 1;
      const last = samples[samples.length - 1];
      console.log(
        `[soak] ${String(index).padStart(3)}/${Math.ceil((minutes * 60000) / sampleMs)} ` +
          `bounds=${last.w}x${last.h}@${last.x},${last.y} inner=${last.innerWidth} ` +
          `heap=${mb(last.heap)}MB rss=${mb(last.rss)}MB rows=${last.rows}`,
      );
      await sleep(sampleMs);
    }

    const w = samples.map((s) => s.w);
    const h = samples.map((s) => s.h);
    const xs = samples.map((s) => s.x);
    const ys = samples.map((s) => s.y);
    const heaps = samples.map((s) => s.heap || 0);
    const rsses = samples.filter((s) => s.rss != null).map((s) => s.rss);

    const summary = {
      minutes,
      sampleMs,
      samples: samples.length,
      widthRange: range(w),
      heightRange: range(h),
      xRange: range(xs),
      yRange: range(ys),
      widthStart: w[0],
      widthEnd: w[w.length - 1],
      heapStartMB: mb(heaps[0]),
      heapEndMB: mb(heaps[heaps.length - 1]),
      heapMaxMB: mb(Math.max(...heaps)),
      rssStartMB: rsses.length ? mb(rsses[0]) : null,
      rssEndMB: rsses.length ? mb(rsses[rsses.length - 1]) : null,
      rssMaxMB: rsses.length ? mb(Math.max(...rsses)) : null,
    };
    summary.rssGrowthMB =
      summary.rssStartMB != null && summary.rssEndMB != null
        ? Math.round((summary.rssEndMB - summary.rssStartMB) * 10) / 10
        : null;

    const checks = [];
    if (summary.widthRange > 2) checks.push(`宽度漂移 ${summary.widthRange}px`);
    if (summary.xRange > 2) checks.push(`x 漂移 ${summary.xRange}px`);
    if (summary.yRange > 2) checks.push(`y 漂移 ${summary.yRange}px`);
    if (summary.heightRange > 6) checks.push(`高度漂移 ${summary.heightRange}px`);
    const warnings = [];
    if (summary.rssGrowthMB != null && summary.rssGrowthMB > 120) {
      warnings.push(`RSS 增长 ${summary.rssGrowthMB}MB，建议复测`);
    }

    const report = { summary, checks, warnings, samples };
    console.log(JSON.stringify(summary, null, 2));
    fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify(report, null, 2), 'utf8');
    if (checks.length) {
      console.error('[soak] 发现问题：', checks);
      process.exitCode = 1;
    } else {
      console.log('[soak] 通过：几何尺寸全程稳定', warnings.length ? `（提醒：${warnings.join('；')}）` : '');
    }
  } catch (err) {
    console.error('[soak] 失败', err && err.stack ? err.stack : err);
    process.exitCode = 1;
  } finally {
    clearTimeout(watchdog);
    manage && manage.close();
    widget && widget.close();
    log.end();
    kill();
  }
})();
