'use strict';

/*
 * 功能冒烟：行情刷新、数据面板、任务栏行情条四边、托盘/快捷键状态。
 * 与几何回归互补：verify 系列只盯窗口尺寸，这支确认「东西真的能取到、能显示」。
 *
 *   node scripts/verify/app-smoke.cjs
 *   NR_EXE="dist/选股王桌面版-1.3.8-portable.exe" node scripts/verify/app-smoke.cjs
 *
 * 不依赖 AI Key，不读写 secrets.json。结果写 _shots/app-smoke/result.json。
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const outDir = path.join(ROOT, '_shots', 'app-smoke');
fs.mkdirSync(outDir, { recursive: true });
const configPath = path.join(outDir, 'config.json');
const port = Number(process.env.NR_PORT || 9366);

fs.writeFileSync(
  configPath,
  JSON.stringify(
    {
      version: 9,
      codes: ['sh600000', 'sz000001', 'sz300750', 'sh601919', 'sh600519'],
      visibleCodes: null,
      bounds: { x: 120, y: 160, width: 280, height: 108 },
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

/**
 * A 股连续竞价时段（本地时间）。休市/午休时行情本来就不变，
 * 这时只要求两次刷新都取全 5 条，不能拿「没变化」判失败。
 */
function isTradingSession(now = new Date()) {
  const day = now.getDay();
  if (day === 0 || day === 6) return false;
  const minutes = now.getHours() * 60 + now.getMinutes();
  return (
    (minutes >= 9 * 60 + 30 && minutes <= 11 * 60 + 30) ||
    (minutes >= 13 * 60 && minutes <= 15 * 60)
  );
}

function makeClient() {
  const client = { ws: null, id: 0, pending: new Map(), closed: false };
  client.failAll = (err) => {
    for (const { reject } of client.pending.values()) reject(err);
    client.pending.clear();
  };
  client.send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      if (client.closed) {
        reject(new Error('CDP 连接已关闭'));
        return;
      }
      const msgId = ++client.id;
      // 窗口被关掉时 ws 可能不再回任何消息；给每条命令兜一个超时，避免整支脚本挂死。
      const timer = setTimeout(() => {
        if (client.pending.delete(msgId)) reject(new Error(`CDP 超时：${method}`));
      }, 30000);
      client.pending.set(msgId, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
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
  const deadline = Date.now() + 40000;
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

function kill() {
  if (!child.pid) return;
  try {
    spawnSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' });
  } catch (_) {
    /* ignore */
  }
}

const state = (client) => client.evaluate('window.nrDesktop.debugState()');

(async () => {
  const watchdog = setTimeout(() => {
    console.error('[smoke] 超时');
    kill();
    process.exit(3);
  }, 300000);
  watchdog.unref();

  const report = { checks: [], details: {} };
  const fail = (msg) => report.checks.push(msg);
  let widget = null;
  let manage = null;

  /** 管理窗被外部关掉时 CDP 会超时：重开一次再继续，别让整支冒烟挂住。 */
  async function withManage(fn) {
    try {
      return await fn(manage);
    } catch (err) {
      const msg = String((err && err.message) || err);
      if (!/CDP |WebSocket|Target closed|Connection closed|等待超时/.test(msg)) throw err;
      console.warn(`[smoke] 管理窗口不可用（${msg}），重开一次`);
      await widget.evaluate('window.nrDesktop.openManage()');
      manage.close();
      manage = await connectPage(/\/manage\.html/i, 'manage.html');
      await waitFor(manage, 'document.getElementById("watchList").children.length > 0', 30000, '自选列表(重开)');
      return fn(manage);
    }
  }

  try {
    widget = await connectPage(/\/index\.html/i, 'index.html');
    await waitFor(widget, 'window.__nrFloatSnapshot && window.__nrFloatSnapshot().rows.length >= 1', 40000, '首屏');
    await widget.evaluate('window.nrDesktop.openManage()');
    manage = await connectPage(/\/manage\.html/i, 'manage.html');
    await withManage((m) =>
      waitFor(m, 'document.getElementById("watchList").children.length > 0', 30000, '自选列表'),
    );

    // 1) 浮窗基础状态
    let s = await withManage(state);
    report.details.base = {
      visible: s.widgetVisible,
      bounds: s.widgetBounds,
      alwaysOnTop: s.widgetAlwaysOnTop,
      opacity: s.widgetOpacity,
      tray: s.tray,
      hotkeys: s.hotkeys,
    };
    if (s.widgetVisible !== true) fail('浮窗未显示');
    if (s.widgetAlwaysOnTop !== true) fail('浮窗未置顶');
    if (s.tray !== true) fail('托盘未创建');
    if (!s.hotkeys || s.hotkeys.toggle !== 'Control+Alt+F') fail('快捷键未配置为 Ctrl+Alt+F');

    // 2) 行内容：数量、名称、价格
    const snap = await widget.evaluate('window.__nrFloatSnapshot()');
    report.details.rows = {
      count: snap.rows.length,
      columns: snap.columns,
      first: snap.rows[0] ? snap.rows[0].cells.map((c) => c.text) : [],
    };
    if (snap.rows.length !== 5) fail(`浮窗行数 ${snap.rows.length}，期望 5`);
    if (snap.columns.join(',') !== 'name,price,changePct') fail(`列配置 ${snap.columns.join(',')} 不符`);
    for (const row of snap.rows) {
      const name = (row.cells[0] && row.cells[0].text || '').trim();
      const price = Number(String((row.cells[1] && row.cells[1].text) || '').replace(/[^\d.-]/g, ''));
      if (!name || /^—$/.test(name)) fail(`行 ${row.key} 缺名称`);
      if (!(price > 0)) fail(`行 ${row.key} 价格异常：${row.cells[1] && row.cells[1].text}`);
    }

    // 3) 行情刷新：两次刷新之间至少有字段变化（交易时段）
    const fetchQuotes = () =>
      widget.evaluate(
        "window.nrDesktop.refresh().then((p) => (p && p.quotes ? p.quotes.map((q) => [q.key, q.price, q.volume, q.time]) : null))",
      );
    const q1 = await fetchQuotes();
    await sleep(8000);
    const q2 = await fetchQuotes();
    const sig = (list) => (list || []).map((row) => row.join('|')).join(';');
    const trading = isTradingSession();
    report.details.refresh = {
      first: q1 && q1.length,
      second: q2 && q2.length,
      tradingSession: trading,
      changed: sig(q1) !== sig(q2),
      sample: q2 && q2[0],
    };
    if (!q1 || q1.length !== 5) fail(`首次刷新只取到 ${q1 ? q1.length : 0}/5 条行情`);
    if (!q2 || q2.length !== 5) fail(`第二次刷新只取到 ${q2 ? q2.length : 0}/5 条行情`);
    if (trading && q1.length === 5 && !report.details.refresh.changed) fail('8 秒内行情没有任何字段变化（交易时段，可能数据源异常）');

    // 4) 数据面板引擎状态
    s = await withManage(state);
    report.details.panels = {
      feed: {
        itemCount: s.feed && s.feed.itemCount,
        sourceCount: s.feed && s.feed.sourceCount,
        failStreak: s.feed && s.feed.failStreak,
        wallstcn: s.feed && s.feed.sources && s.feed.sources.find((x) => x.id === 'wallstcn'),
      },
      sector: {
        industry: s.sector && s.sector.ranks && s.sector.ranks.industry && s.sector.ranks.industry.count,
        concept: s.sector && s.sector.ranks && s.sector.ranks.concept && s.sector.ranks.concept.count,
        style: s.sector && s.sector.ranks && s.sector.ranks.style && s.sector.ranks.style.count,
        area: s.sector && s.sector.ranks && s.sector.ranks.area && s.sector.ranks.area.count,
      },
      hotpool: {
        hasPool: s.hotpool && s.hotpool.hasPool,
        hasBillboard: s.hotpool && s.hotpool.hasBillboard,
        hasSentiment: s.hotpool && s.hotpool.hasSentiment,
      },
    };
    const p = report.details.panels;
    if (!(p.feed.itemCount > 0)) fail('快讯引擎没有数据');
    // 华尔街见闻是已知失败源，只要求其余源正常
    if (p.feed.failStreak && p.feed.failStreak >= p.feed.sourceCount) fail('快讯全部数据源失败');
    if (!(p.sector.industry > 0 && p.sector.concept > 0)) fail('题材锚定板块数据为空');
    if (!p.hotpool.hasPool) fail('热点池没有数据');

    // 4b) 题材排行窗口：只保留题材视图，板块排行界面已移除
    console.log('[smoke] 4b 打开题材排行窗口');
    // 题材窗口由主进程开，不依赖管理窗还活着。
    await widget.evaluate('window.nrDesktop.themeOpen()');
    const themeWin = await connectPage(/\/theme\.html/i, 'theme.html');
    console.log('[smoke] 4b 已连接 theme.html');
    // 冷启动建池 + 拉 2,296 只行情可能要几十秒；有行、或状态已经从「加载中」变成
    // 明确结果（含板块缓存缺失这类数据态）就继续，避免把数据缺失误当成卡死。
    await waitFor(
      themeWin,
      `(() => {
        const rows = document.querySelectorAll('#themeRows tr').length;
        const st = (document.querySelector('#themeState') || {}).textContent || '';
        return rows > 0 || (st && !/加载中|重算中/.test(st));
      })()`,
      150000,
      '题材行渲染',
    );
    const themeInfo = await themeWin.evaluate(`({
      title: document.title,
      hasTheme: Boolean(document.querySelector('#theme')),
      hasRows: Boolean(document.querySelector('#themeRows')),
      rowCount: document.querySelectorAll('#themeRows tr').length,
      state: (document.querySelector('#themeState') || {}).textContent || '',
      hasLegacySector: Boolean(document.querySelector('#sector, #sectorView, #viewTabs')),
    })`);
    report.details.themeWindow = themeInfo;
    if (!/题材排行/.test(themeInfo.title)) fail(`题材排行窗口标题不对：${themeInfo.title}`);
    if (!themeInfo.hasTheme || !themeInfo.hasRows) fail('题材排行窗口没有渲染容器');
    if (/^读取失败/.test(themeInfo.state)) fail(`题材排行读取失败：${themeInfo.state}`);
    if (themeInfo.hasLegacySector) fail('题材排行窗口仍残留板块视图');
    themeWin.close();
    console.log('[smoke] 4b 题材窗口检查完成');

    // 5) 任务栏行情条四边贴边
    const widgetBefore = (await withManage(state)).widgetBounds;
    const edges = ['top', 'bottom', 'left', 'right'];
    report.details.taskbar = {};
    for (const edge of edges) {
      await widget.evaluate(
        `window.nrDesktop.setConfig({ taskbar: ${JSON.stringify({
          enabled: true,
          edge,
          source: 'index',
          count: 5,
          scroll: true,
          width: 0,
          displayId: null,
        })} })`,
      );
      await waitFor(
        manage,
        `window.nrDesktop.debugState().then((s) => s.taskbar.expected.edge === '${edge}' && Boolean(s.taskbar.windowBounds))`,
        15000,
        `任务栏条 ${edge}`,
      );
      await sleep(800);
      s = await withManage(state);
      const tb = s.taskbar;
      const expected = tb.expected.bounds;
      const actual = tb.windowBounds;
      const positionOk = actual.x === expected.x && actual.y === expected.y;
      const sizeOk =
        Math.abs(actual.width - expected.width) <= 8 && Math.abs(actual.height - expected.height) <= 8;
      report.details.taskbar[edge] = { expected, actual, positionOk, sizeOk };
      if (!positionOk) fail(`任务栏条 ${edge} 位置 ${actual.x},${actual.y}，期望 ${expected.x},${expected.y}`);
      if (!sizeOk) fail(`任务栏条 ${edge} 尺寸 ${actual.width}x${actual.height} 偏差过大`);
      const widgetNow = (await withManage(state)).widgetBounds;
      if (widgetNow.width !== widgetBefore.width) fail(`任务栏条 ${edge} 期间浮窗宽度变化`);
    }
    await widget.evaluate('window.nrDesktop.setConfig({ taskbar: { enabled: false } })');
    await sleep(600);

    // 6) 主题下拉必须 10 套
    const themeCount = await withManage((m) =>
      m.evaluate(
        'document.querySelectorAll("#theme-select option").length || document.querySelectorAll("#themeSelect option, #theme option, select[data-role=theme] option").length',
      ),
    );
    report.details.themeOptions = themeCount;
    if (themeCount !== 10) fail(`主题选项 ${themeCount} 套，期望 10 套`);

    // 7) 收尾：进程仍存活、状态可读
    const finalState = await withManage(state);
    report.details.final = {
      visible: finalState.widgetVisible,
      bounds: finalState.widgetBounds,
      width: finalState.widgetBounds && finalState.widgetBounds.width,
    };
    if (!finalState.widget) fail('流程结束后浮窗窗口消失');

    console.log(JSON.stringify(report, null, 2));
    fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify(report, null, 2), 'utf8');
    if (report.checks.length) {
      console.error('[smoke] 发现问题：', report.checks);
      process.exitCode = 1;
    } else {
      console.log('[smoke] 通过：行情刷新 / 面板数据 / 题材窗口 / 任务栏四边 / 托盘快捷键配置均正常');
    }
  } catch (err) {
    console.error('[smoke] 失败', err && err.stack ? err.stack : err);
    process.exitCode = 1;
  } finally {
    clearTimeout(watchdog);
    manage && manage.close();
    widget && widget.close();
    log.end();
    kill();
  }
})();
