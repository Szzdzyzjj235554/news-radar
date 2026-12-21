'use strict';

// node scripts/verify/screener-check.cjs
// Optional NR_EXE points to the unpacked or portable desktop executable.
// The two board fixtures provide membership only. Quotes come from the app.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');

const root = path.resolve(__dirname, '../..');
const fixtures = process.env.NR_BOARD_FIXTURES || path.join(root, '_shots', 'radar-test', 'userdata');
const output = path.join(root, '_shots', 'screener-check');
const report = { ok: false, packaged: Boolean(process.env.NR_EXE) };
const pages = [];
let child;
let launchError;

async function until(label, read, timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (launchError) throw launchError;
    if (child.exitCode != null) throw new Error('测试进程已退出 ' + child.exitCode);
    const result = await read();
    if (result) return result;
    await sleep(180);
  }
  throw new Error('等待超时 ' + label);
}

async function connect(port, filename) {
  const target = await until(filename, async () => {
    const list = await fetch('http://127.0.0.1:' + port + '/json/list', {
      signal: AbortSignal.timeout(3000),
    }).then(res => res.json());
    return list.find(t => t.type === 'page' && t.url.startsWith('file:') &&
      new URL(t.url).pathname.endsWith('/' + filename));
  });
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  pages.push(ws);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error('无法连接 ' + filename));
  });

  // Each page is driven sequentially. Ignore CDP events and late responses.
  let id = 0;
  function send(method, params) {
    return new Promise((resolve, reject) => {
      const request = ++id;
      const timer = setTimeout(() => reject(new Error('CDP 超时 ' + method)), 30000);
      ws.onmessage = event => {
        const msg = JSON.parse(event.data);
        if (msg.id !== request) return;
        clearTimeout(timer);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      };
      ws.send(JSON.stringify({ id: request, method, params }));
    });
  }
  async function run(fn, ...args) {
    const res = await send('Runtime.evaluate', {
      expression: '(' + fn.toString() + ')(...' + JSON.stringify(args) + ')',
      awaitPromise: true, returnByValue: true,
    });
    if (res.exceptionDetails) throw new Error(JSON.stringify(res.exceptionDetails));
    return res.result.value;
  }
  async function screenshot(name) {
    await sleep(300);
    const image = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(output, name + '.png'), Buffer.from(image.data, 'base64'));
  }
  const click = selector => run(sel => document.querySelector(sel).click(), selector);
  async function minimizeForTick() {
    try {
      const { windowId } = await send('Browser.getWindowForTarget', { targetId: target.id });
      await send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } });
      const { bounds } = await send('Browser.getWindowBounds', { windowId });
      if (bounds.windowState === 'minimized') return 'minimized';
    } catch { /* Electron builds may omit the Browser window management commands. */ }
    // Exercise the visibility guard in that case. Do not modify market data or advance clocks.
    await run(() => Object.defineProperty(document, 'hidden', { configurable: true, value: true }) && true);
    return 'simulated-hidden';
  }
  return { run, click, screenshot, minimizeForTick };
}

async function verify() {
  const userData = fs.mkdtempSync(path.join(output, 'userdata-'));
  for (const name of ['sector-boards.json', 'sector-members.json']) {
    fs.copyFileSync(path.join(fixtures, name), path.join(userData, name));
  }
  const fixture = JSON.parse(fs.readFileSync(path.join(userData, 'sector-members.json'), 'utf8'));
  assert.ok(Date.now() - fixture.at <= 7 * 86400000, '测试用板块名单已超过七天，请更新测试夹具');
  const config = path.join(userData, 'config.json');
  const codes = ['sh600000', 'sz000001', 'sz300750', 'sh600519', 'sh601919'];
  fs.writeFileSync(config, JSON.stringify({
    version: 9, codes, visibleCodes: codes.slice(0, 4), theme: 'teal',
    columns: ['name', 'price', 'changePct'], floatMaxRows: 5,
    bounds: { x: 100, y: 100, width: 280, height: 240 },
  }));
  const exe = process.env.NR_EXE || path.join(root, 'node_modules/electron/dist/electron.exe');
  const args = ['--user-data-dir=' + userData, '--remote-debugging-port=0'];
  if (!process.env.NR_EXE) args.unshift(root);
  const env = { NR_CONFIG_PATH: config, APPDATA: userData, LOCALAPPDATA: userData };
  for (const key of ['SystemRoot', 'WINDIR', 'PATH', 'PATHEXT', 'COMSPEC', 'TEMP', 'TMP', 'USERPROFILE']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const log = fs.openSync(path.join(output, 'main.log'), 'w');
  try {
    child = spawn(exe, args, { cwd: root, env, stdio: ['ignore', log, log] });
    child.once('error', err => { launchError = err; });
  } finally {
    fs.closeSync(log);
  }
  // Read only our fresh profile's dynamic port, never attach to a running user instance.
  const portFile = path.join(userData, 'DevToolsActivePort');
  const port = await until('独立调试端口', () => fs.existsSync(portFile) &&
    Number(fs.readFileSync(portFile, 'utf8').split(/\r?\n/)[0]), 60000);
  const widget = await connect(port, 'index.html');
  await until('自选及领涨板块', () => widget.run(() => !!document.querySelector('#rows tr') &&
    !!document.querySelector('#leaders [data-sector-id]')), 90000);
  await widget.screenshot('watch');
  await widget.click('#views [data-view=rank]');
  await until('浮窗排行', () => widget.run(() => !!document.querySelector('#rank-list .board-line')), 90000);
  await widget.screenshot('rank');
  report.common = await widget.run(() => Array.from(document.querySelectorAll('#rank-list .board-line'),
    row => row.dataset.sectorId));
  assert.equal(new Set(report.common).size, 40);
  for (const id of ['pt01801950', 'pt01801740', 'pt01801081', 'pt02003640']) assert.ok(report.common.includes(id));
  report.commonQuotes = await widget.run(async ids => {
    const { boards } = await window.nrDesktop.radarList();
    const rows = boards.filter(b => ids.includes(b.sectorId));
    return {
      valid: rows.filter(b => !b.stale && Number.isFinite(b.changePct)).length,
      withMembers: rows.filter(b => b.count > 0).length,
      primary: rows.filter(b => b.kind === 'industry' && b.level === 1).length,
    };
  }, report.common);
  assert.equal(report.commonQuotes.primary, 31);
  report.common = report.common.length;
  const first = await widget.run(() => {
    const row = document.querySelector('#rank-list .board-line');
    const info = { id: row.dataset.id || row.dataset.sectorId, text: row.innerText };
    row.click();
    return info;
  });
  const theme = await connect(port, 'theme.html');
  const active = () => theme.run(() => {
    const row = document.querySelector('#themeRows tr.active[data-id]');
    const name = document.querySelector('#boardName')?.textContent.trim();
    return row && name && { id: row.dataset.id, name };
  });
  report.first = await until('首行打开对应题材', async () => {
    const current = await active();
    if (current && (first.id ? first.id === current.id : first.text.includes(current.name))) return current;
  });

  const board = await widget.run(async () => (await window.nrDesktop.radarList()).boards
    .find(row => row.name === '商业航天'));
  assert.ok(board?.sectorId, '缺少商业航天板块');
  const expected = Object.keys(fixture.rows[board.sectorId]).sort();
  assert.ok(expected.length > 40, '测试板块未覆盖跨批加载');
  report.expected = expected.length;
  await widget.run(id => window.nrDesktop.themeOpen(id), board.sectorId);
  await until('切换到商业航天', async () => {
    const current = await active();
    return current?.id === board.sectorId && current.name.includes(board.name);
  });
  const toggle = '#onlyStrong';
  const strong = () => theme.run(() => document.querySelector('#onlyStrong').getAttribute('aria-pressed'));
  if (await strong() === 'true') await theme.click(toggle);
  const keys = () => theme.run(() => Array.from(document.querySelectorAll('#stockRows tr[data-key]'), row => row.dataset.key));
  await until('全批次完成', () => theme.run(() => document.querySelector('#progress').dataset.complete === 'true'), 150000);
  const all = await until('完整成分股列表', async () => {
    const rows = await keys();
    report.rendered = rows.length;
    return rows.length === expected.length && rows;
  }, 6000);
  assert.deepEqual([...all].sort(), expected, '有缺失、重复或其他板块的股票');
  await theme.screenshot('members');

  const sort = 'table:has(#stockRows) th[data-sort=changePct]';
  async function changes() {
    return theme.run(sel => {
      const col = document.querySelector(sel).cellIndex;
      return Array.from(document.querySelectorAll('#stockRows tr[data-key]'), row =>
        parseFloat(row.cells[col].textContent.trim().replace('−', '-'))).filter(Number.isFinite);
    }, sort);
  }
  const directions = [];
  for (let i = 0; i < 2; i++) {
    await theme.click(sort);
    const values = await changes();
    assert.ok(new Set(values).size > 1, '涨幅数据不足');
    report.priced = values.length;
    const dir = Math.sign(values.at(-1) - values[0]);
    assert.ok(dir && values.every((n, j) => !j || dir * (n - values[j - 1]) >= 0), '涨幅排序错误');
    directions.push(dir);
  }
  assert.equal(directions[0], -directions[1], '再次点击未反转涨幅排序');
  const search = query => theme.run(value => {
    const input = document.querySelector('#stockQuery');
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, query);
  const chosen = all.find(key => !codes.includes(key));
  await search(chosen.slice(-6));
  await until('按代码搜索', async () => {
    const rows = await keys();
    return rows.length === 1 && rows[0] === chosen;
  });
  await theme.click('#stockRows tr[data-key] .watch-btn');
  await until('自选同步至浮窗', () => widget.run(async key => {
    const { codes, visibleCodes } = await window.nrDesktop.getConfig();
    return codes.includes(key) && visibleCodes.includes(key) &&
      [...document.querySelectorAll('#rows tr')].some(row => row.dataset.key === key);
  }, chosen));
  const updated = JSON.parse(fs.readFileSync(config, 'utf8'));
  assert.deepEqual([...updated.codes].sort(), [...codes, chosen].sort());
  assert.deepEqual([...updated.visibleCodes].sort(), [...codes.slice(0, 4), chosen].sort());
  report.saved = chosen;
  await search('');
  await until('清空搜索', async () => (await keys()).length === expected.length);
  await theme.click(toggle);
  await until('开启强势筛选', async () => await strong() === 'true');
  const filtered = await keys();
  report.strong = filtered.length;
  assert.ok(filtered.length < all.length && filtered.every(key => all.includes(key)), '筛选结果未缩小或越界');
  await widget.run(() => window.nrDesktop.setConfig({ theme: 'midnight' }));
  await until('深色主题同步', () => theme.run(() => document.documentElement.dataset.theme === 'midnight'));
  await theme.screenshot('strong-dark');
  await theme.click(toggle);
  await until('取消筛选恢复完整列表', async () => await strong() === 'false' && (await keys()).length === expected.length);
  await theme.click('#sortTier');
  await theme.screenshot('members-dark');
  await theme.click('#edit');
  await theme.click('#more');
  await theme.run(() => {
    const field = document.querySelector('#minRatio');
    field.value = '10000';
    field.dispatchEvent(new Event('change'));
  });
  assert.equal(await theme.run(() => document.querySelector('#strongCount').textContent), '0');
  await theme.click('#defaultRules');
  assert.equal(await theme.run(() => Number(document.querySelector('#strongCount').textContent)), filtered.length);
  await theme.click('#pin');
  await theme.run(() => {
    const el = document.querySelector('#scope');
    el.value = 'pins';
    el.dispatchEvent(new Event('change'));
  });
  assert.equal(await theme.run(() => document.querySelectorAll('#themeRows tr').length), 1);
  await theme.screenshot('options');
  const sub = await widget.run(async () => (await window.nrDesktop.radarList()).boards
    .find(row => row.name === '半导体设备' && row.kind === 'industry'));
  assert.ok(sub?.count);
  await widget.run(id => window.nrDesktop.themeOpen(id), sub.sectorId);
  await until('细分行业涨幅及成员', () => theme.run(name =>
    document.querySelector('#boardName').textContent === name &&
    document.querySelector('#progress').dataset.complete === 'true', sub.name));
  assert.deepEqual((await keys()).sort(), Object.keys(fixture.rows[sub.sectorId]).sort());
  report.subIndustry = sub.count;
  const robotId = 'pt01850781';
  const conceptId = 'pt02003640';
  const loaded = id => theme.run(key => document.querySelector('#themeRows tr.active')?.dataset.id === key &&
    document.querySelector('#progress').dataset.complete === 'true', id);
  await theme.click('#edit');
  await theme.click('#more');
  await widget.run(id => window.nrDesktop.themeOpen(id), 'pt01801950');
  await until('煤炭行业', () => loaded('pt01801950'));
  assert.deepEqual((await keys()).sort(), Object.keys(fixture.rows.pt01801950).sort());
  const clock = () => theme.run(() => ({
    quote: document.querySelector('#boardPct').title, stock: document.querySelector('#boardMeta').textContent,
    watch: document.querySelector('#themeState').textContent,
    hidden: document.hidden, progress: document.querySelector('#progress').textContent,
  }));
  report.coal = await clock();
  assert.match(report.coal.stock, /申万一级/);
  assert.ok(await theme.run(() => document.querySelector('#boardPct').textContent.includes('%')));
  await theme.screenshot('coal');
  if (process.env.NR_TEST_TICK && report.coal.watch.includes('盘中')) {
    report.visibilityTest = await theme.minimizeForTick();
    await until('盘中自动推进板块及成分股行情时间', async () => {
      const current = await clock();
      report.tick = current;
      return current.quote > report.coal.quote && current.stock > report.coal.stock && await loaded('pt01801950');
    }, 145000);
    if (report.visibilityTest === 'simulated-hidden') await theme.run(() => delete document.hidden);
  }
  await widget.run(id => window.nrDesktop.themeOpen(id), robotId);
  await until('机器人行业', () => loaded(robotId));
  assert.deepEqual((await keys()).sort(), Object.keys(fixture.rows[robotId]).sort());
  report.robot = await clock();
  assert.match(report.robot.stock, /申万三级/);
  if (report.robot.stock.includes('暂无有效涨幅')) {
    assert.equal(await theme.run(() => document.querySelector('#strongCount').textContent), '0');
  }
  await theme.screenshot('robot');
  await theme.click('#related [data-id=pt02003640]');
  await until('机器人概念独立名单', async () => (await active())?.id === conceptId &&
    (await keys()).length === Object.keys(fixture.rows[conceptId]).length);
  assert.deepEqual((await keys()).sort(), Object.keys(fixture.rows[conceptId]).sort());
  report.robotConcept = (await keys()).length;
  await theme.click('#related [data-id=pt01850781]');
  await until('切回行业', () => loaded(robotId));
  await theme.run(() => {
    const el = document.querySelector('#boardQuery');
    el.value = '军工';
    el.dispatchEvent(new Event('input'));
  });
  for (const id of ['pt01801740', 'pt02003490']) assert.ok(await theme.run(key =>
    [...document.querySelectorAll('#themeRows tr')].some(row => row.dataset.id === key), id));
  await theme.click('#themeRows tr[data-id=pt01801740]');
  await until('国防军工行业', () => loaded('pt01801740'));
  assert.deepEqual((await keys()).sort(), Object.keys(fixture.rows.pt01801740).sort());
  await theme.screenshot('defense');
  await widget.run(id => window.nrDesktop.themeOpen(id), 'pt01801081');
  await until('半导体行业', () => loaded('pt01801081'));
  assert.deepEqual((await keys()).sort(), Object.keys(fixture.rows.pt01801081).sort());
  report.chips = (await keys()).length;
  await theme.screenshot('chips');
  await widget.run(() => {
    const scope = document.querySelector('#rank-count');
    scope.value = 'main';
    scope.dispatchEvent(new Event('change'));
  });
  report.all = await widget.run(() => document.querySelectorAll('#rank-list .board-line').length);
  assert.ok(report.all > 800);
  await until('浮窗同步范围到选股台', () => theme.run(() => document.querySelector('#scope').value === 'main'));
  await widget.click('#rank-column');
  assert.ok(await widget.run(() => document.querySelector('#rank-column').textContent.includes('领涨股')));
  await widget.run(() => {
    const el = document.querySelector('#find');
    el.value = '煤炭';
    el.dispatchEvent(new Event('input'));
  });
  const coalIds = await widget.run(() => Array.from(document.querySelectorAll('#rank-list .board-line'),
    row => row.dataset.sectorId));
  assert.ok(coalIds.includes('pt01801950') && coalIds.includes('pt02041334') && !coalIds.includes('pt01801161'));
  report.ok = true;
}

fs.mkdirSync(output, { recursive: true });
verify().catch(err => {
  report.error = err.stack;
  process.exitCode = 1;
}).finally(() => {
  for (const page of pages) page.close();
  if (child?.pid && child.exitCode == null && child.signalCode == null) {
    spawnSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' });
  }
  const json = JSON.stringify(report, null, 2);
  fs.writeFileSync(path.join(output, 'result.json'), json);
  console.log(json);
});
