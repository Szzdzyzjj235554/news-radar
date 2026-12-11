'use strict';

/*
 * 回归自检：浮窗已可见时再次启动 exe 不应把浮窗藏起来，而应保持显示并聚焦。
 * 旧逻辑 second-instance → showWidget() 是显隐切换，第二次启动会把浮窗隐藏。
 * 用法：node scripts/verify/second-instance-check.cjs
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const outDir = path.join(ROOT, '_shots', 'second-instance-check');
fs.mkdirSync(outDir, { recursive: true });
const userDataDir = path.join(outDir, 'userdata');
const configPath = path.join(outDir, 'config.json');
const port = Number(process.env.NR_PORT || 9360);

fs.writeFileSync(
  configPath,
  JSON.stringify(
    {
      version: 9,
      codes: ['sh600000', 'sz000001', 'sz300750'],
      visibleCodes: null,
      bounds: { x: 120, y: 200, width: 280, height: 108 },
      columns: ['name', 'price', 'changePct'],
      floatMaxRows: 5,
      theme: 'blue',
      fontSize: 11,
      refreshMs: 5000,
    },
    null,
    2,
  ),
  'utf8',
);

const electronBin = process.env.NR_EXE
  ? process.env.NR_EXE
  : path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const firstArgs = process.env.NR_EXE
  ? [`--remote-debugging-port=${port}`, `--user-data-dir=${userDataDir}`]
  : [ROOT, `--remote-debugging-port=${port}`, `--user-data-dir=${userDataDir}`];
const secondArgs = process.env.NR_EXE
  ? [`--user-data-dir=${userDataDir}`]
  : [ROOT, `--user-data-dir=${userDataDir}`];
const env = Object.assign({}, process.env, { NR_CONFIG_PATH: configPath, ELECTRON_ENABLE_LOGGING: '0' });

const first = spawn(electronBin, firstArgs, { cwd: ROOT, env, stdio: 'ignore' });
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
    await sleep(150);
  }
  throw new Error(`等待超时：${label}`);
}

function waitExit(childProc, timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (code) => {
      if (done) return;
      done = true;
      resolve(code);
    };
    childProc.on('exit', (code) => finish(code));
    childProc.on('error', () => finish(null));
    setTimeout(() => {
      try {
        spawnSync('taskkill', ['/F', '/T', '/PID', String(childProc.pid)], { stdio: 'ignore' });
      } catch (_) {
        /* ignore */
      }
      finish(null);
    }, timeoutMs).unref();
  });
}

async function visibleState(manage) {
  return manage.evaluate(
    'window.nrDesktop.debugState().then((s) => ({ visible: s.widgetVisible, hidden: s.config.hidden }))',
  );
}

(async () => {
  const watchdog = setTimeout(() => {
    console.error('[second-instance-check] 超时');
    killAll();
    process.exit(3);
  }, 180000);
  watchdog.unref();

  let widget = null;
  let manage = null;
  const results = {};
  try {
    widget = await connectPage(/\/index\.html/i, 'index.html');
    await waitFor(widget, 'window.__nrFloatSnapshot && window.__nrFloatSnapshot().rows.length >= 1', 30000, '首屏');
    await widget.evaluate('window.nrDesktop.openManage()');
    manage = await connectPage(/\/manage\.html/i, 'manage.html');
    await waitFor(manage, 'document.getElementById("watchList").children.length > 0', 25000, '自选列表');

    results.before = await visibleState(manage);

    const second = spawn(electronBin, secondArgs, { cwd: ROOT, env, stdio: 'ignore' });
    results.secondExit = await waitExit(second, 45000);
    await sleep(1500);
    results.afterSecondLaunch = await visibleState(manage);

    // 隐藏状态下再次启动应显示出来（而不是继续隐藏）
    await widget.evaluate('window.nrDesktop.setConfig({ hidden: true })');
    await waitFor(manage, 'window.nrDesktop.debugState().then((s) => !s.widgetVisible)', 8000, '隐藏浮窗');
    results.hiddenBeforeLaunch = await visibleState(manage);
    const third = spawn(electronBin, secondArgs, { cwd: ROOT, env, stdio: 'ignore' });
    results.thirdExit = await waitExit(third, 45000);
    await waitFor(manage, 'window.nrDesktop.debugState().then((s) => s.widgetVisible)', 8000, '再次启动后显示');
    results.afterHiddenLaunch = await visibleState(manage);

    console.log(JSON.stringify(results, null, 2));
    fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify(results, null, 2), 'utf8');

    const ok =
      results.before.visible === true &&
      results.afterSecondLaunch.visible === true &&
      results.afterSecondLaunch.hidden === false &&
      results.hiddenBeforeLaunch.visible === false &&
      results.afterHiddenLaunch.visible === true;
    if (!ok) {
      console.error('[second-instance-check] 断言失败');
      process.exitCode = 1;
    } else {
      console.log('[second-instance-check] 通过：再启动不会隐藏浮窗');
    }
  } catch (err) {
    console.error('[second-instance-check] 失败', err && err.stack ? err.stack : err);
    process.exitCode = 1;
  } finally {
    clearTimeout(watchdog);
    manage && manage.ws && manage.ws.close();
    widget && widget.ws && widget.ws.close();
    killAll();
  }

  function killAll() {
    try {
      spawnSync('taskkill', ['/F', '/T', '/PID', String(first.pid)], { stdio: 'ignore' });
    } catch (_) {
      /* ignore */
    }
  }
})();
