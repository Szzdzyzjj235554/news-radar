'use strict';

/* 一次性自检：外观设置默认展开 / floatMaxRows 默认 5 + 旧值迁移 /
 * 搜索结果里直接切换「浮窗显示」。 */

const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const outDir = path.join(ROOT, '_shots', 'manage-check');
fs.mkdirSync(outDir, { recursive: true });
const configPath = path.join(outDir, 'config.json');
const port = Number(process.env.NR_PORT || 9343);

fs.writeFileSync(
  configPath,
  JSON.stringify(
    {
      // 模拟旧版配置：version 8 + 旧的默认展示行数 3
      version: 8,
      codes: ['sh600000', 'sz000001', 'sz300750', 'sh601919', 'hk00700'],
      visibleCodes: null,
      bounds: { x: 1000, y: 700, width: 288, height: 141 },
      columns: ['name', 'price', 'changePct'],
      floatMaxRows: 3,
      theme: 'blue',
      fontSize: 11,
      refreshMs: 3000,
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
child.stdout.on('data', (d) => process.stdout.write(`[electron] ${d}`));
child.stderr.on('data', (d) => process.stderr.write(`[electron] ${d}`));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeClient() {
  const client = { ws: null, id: 0, pending: new Map(), send: null, evaluate: null, close: null };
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
    await sleep(150);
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

function resultButton(key) {
  return `(() => {
    const item = document.querySelector('#resultList .item[data-key="${key}"]');
    if (!item) return null;
    const btn = item.querySelector('button');
    return btn ? { text: btn.textContent, cls: btn.className, title: btn.title } : null;
  })()`;
}

(async () => {
  const watchdog = setTimeout(() => {
    console.error('[manage-check] 超时');
    kill();
    process.exit(3);
  }, 150000);
  watchdog.unref();

  const results = {};
  let widget = null;
  let manage = null;
  try {
    widget = await connectPage(/\/index\.html/i, 'index.html');
    await waitFor(widget, 'window.__nrFloatSnapshot && window.__nrFloatSnapshot().rows.length >= 1', 25000, '首屏');
    results.widgetRows = await widget.evaluate('window.__nrFloatSnapshot().rows.length');
    results.configFloatMaxRows = await widget.evaluate(
      'window.nrDesktop.getConfig().then((c) => c.floatMaxRows)',
    );

    await widget.evaluate('window.nrDesktop.openManage()');
    manage = await connectPage(/\/manage\.html/i, 'manage.html');
    await waitFor(manage, 'document.getElementById("watchList").children.length > 0', 20000, '自选列表');

    results.settings = await manage.evaluate(`(() => ({
      open: document.getElementById('settings').open,
      theme: document.getElementById('theme-select') && document.getElementById('theme-select').value,
      rowsInput: document.getElementById('float-max-rows') && document.getElementById('float-max-rows').value,
    }))()`);

    // 搜索已有自选，验证结果行直接提供「显示 / 浮窗中」按钮
    await manage.evaluate('window.__nrCaptureSearch("600000")');
    await waitFor(
      manage,
      'Boolean(document.querySelector(\'#resultList .item[data-key="sh600000"] button\'))',
      10000,
      '搜索结果按钮',
    );
    results.beforeToggle = await manage.evaluate(resultButton('sh600000'));

    await manage.evaluate(
      'document.querySelector(\'#resultList .item[data-key="sh600000"] button\').click()',
    );
    await waitFor(
      manage,
      'document.querySelector(\'#resultList .item[data-key="sh600000"] button\').textContent.trim() === "显示"',
      8000,
      '切换为隐藏',
    );
    results.afterHide = await manage.evaluate(resultButton('sh600000'));
    results.visibleAfterHide = await manage.evaluate(
      'window.nrDesktop.getConfig().then((c) => c.visibleCodes)',
    );
    // 浮窗中显示的排前面：隐藏后 sh600000 应落到自选列表末尾。
    results.watchOrderAfterHide = await manage.evaluate(
      '[...document.querySelectorAll("#watchList .item")].map((el) => el.dataset.key)',
    );

    await manage.evaluate(
      'document.querySelector(\'#resultList .item[data-key="sh600000"] button\').click()',
    );
    await waitFor(
      manage,
      'document.querySelector(\'#resultList .item[data-key="sh600000"] button\').textContent.trim() !== "显示"',
      8000,
      '切换为显示',
    );
    results.afterShow = await manage.evaluate(resultButton('sh600000'));
    results.watchOrderAfterShow = await manage.evaluate(
      '[...document.querySelectorAll("#watchList .item")].map((el) => el.dataset.key)',
    );
    results.codesOrder = await manage.evaluate(
      'window.nrDesktop.getConfig().then((c) => c.codes)',
    );

    console.log(JSON.stringify(results, null, 2));
    fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify(results, null, 2), 'utf8');

    const ok =
      results.settings.open === true &&
      results.settings.rowsInput === '5' &&
      results.configFloatMaxRows === 5 &&
      results.settings.theme === 'blue' &&
      results.beforeToggle &&
      /浮窗/.test(results.beforeToggle.text) &&
      results.afterHide &&
      results.afterHide.text === '显示' &&
      Array.isArray(results.visibleAfterHide) &&
      !results.visibleAfterHide.includes('sh600000') &&
      results.afterShow &&
      /浮窗/.test(results.afterShow.text) &&
      results.watchOrderAfterHide &&
      results.watchOrderAfterHide[0] !== 'sh600000' &&
      results.watchOrderAfterHide[results.watchOrderAfterHide.length - 1] === 'sh600000' &&
      results.watchOrderAfterShow &&
      results.watchOrderAfterShow[0] === 'sh600000' &&
      Array.isArray(results.codesOrder) &&
      results.codesOrder.join(',') === 'sh600000,sz000001,sz300750,sh601919,hk00700';
    if (!ok) {
      console.error('[manage-check] 断言失败');
      process.exitCode = 1;
    }
  } catch (err) {
    console.error('[manage-check] 失败', err && err.stack ? err.stack : err);
    process.exitCode = 1;
  } finally {
    clearTimeout(watchdog);
    manage && manage.close();
    widget && widget.close();
    kill();
  }
})();
