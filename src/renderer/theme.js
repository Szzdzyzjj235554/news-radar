'use strict';

(() => {
  const api = window.nrDesktop;
  const $ = id => document.getElementById(id);
  const toggles = ['onlyStrong', 'beats', 'ask', 'noST'];
  const fields = ['market', 'price', 'min', 'max'];
  const scope = $('scope');
  const preferred = () => localStorage.getItem('boardScope') === 'main' ? 'main' : 'common';
  scope.value = preferred();
  const pins = new Set(JSON.parse(localStorage.getItem('pinnedBoards') || '[]'));
  const extraQuotes = new Map();
  let data = { boards: [] };
  let selection = null;
  let requested = null;
  let config = {};
  let boardAsc = false;
  let sort = 'tier';
  let asc = false;
  let refreshing = false;
  let noticeTimer;

  const finite = Number.isFinite;
  const num = n => finite(n) ? n.toFixed(2) : '—';
  const signed = n => finite(n) ? (n > 0 ? '+' : '') + num(n) : '—';
  const pct = n => finite(n) ? signed(n) + '%' : '—';
  const amount = n => !finite(n) ? '—' : n >= 10000 ? (n / 10000).toFixed(2) + '亿' : Math.round(n) + '万';
  const tone = n => n > 0 ? 'up' : n < 0 ? 'down' : 'flat';
  const stamp = at => at ? new Date(at).toLocaleTimeString('zh-CN', { hour12: false }) : '—';
  const read = id => finite($(id).valueAsNumber) ? $(id).valueAsNumber : null;
  const pressed = id => $(id).getAttribute('aria-pressed') === 'true';
  function node(tag, text, cls = '') {
    const el = document.createElement(tag);
    el.textContent = text;
    if (cls) el.className = cls;
    return el;
  }
  function notice(text) {
    $('message').textContent = text;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { $('message').textContent = ''; }, 3200);
  }

  function drawBoards(reveal = false) {
    const query = $('boardQuery').value.trim().toLowerCase();
    const boards = boardView.filter(data.boards, scope.value, query, pins, selection?.board.sectorId);
    boards.sort(boardView.compare(boardAsc));
    $('boardQuery').placeholder = ['common', 'main'].includes(scope.value) ? '搜索全部行业与概念' : '搜索当前范围';
    scope.title = scope.value === 'common' ? '申万一级行业、半导体和 8 个常用概念，涨幅均来自原板块' :
      '选择排行范围';
    const fragment = document.createDocumentFragment();
    let rank = 0;
    for (const board of boards) {
      const tr = document.createElement('tr');
      tr.dataset.id = board.sectorId;
      tr.tabIndex = 0;
      tr.title = [board.name, boardView.label(board), board.sectorId, !board.stale && board.leadingName && '领涨 ' + board.leadingName,
        ...board.aliases].filter(Boolean).join(' · ');
      const label = node('td', board.name, 'label');
      if (pins.has(board.sectorId)) label.prepend(node('span', '★', 'pinned'));
      label.append(node('small', boardView.label(board)));
      tr.append(node('td', boardView.valid(board) ? ++rank : '—'), label,
        node('td', board.count || '—'), node('td', board.stale ? '旧数据' : pct(board.changePct),
          board.stale ? 'muted' : tone(board.changePct)));
      if (board.sectorId === selection?.board.sectorId) tr.className = 'active';
      fragment.append(tr);
    }
    $('themeRows').replaceChildren(fragment);
    $('sortBoard').textContent = boardAsc ? '涨幅 ↑' : '涨幅 ↓';
    $('boardCount').textContent = boards.length;
    $('themeEmpty').hidden = boards.length > 0;
    $('themeEmpty').textContent = scope.value === 'pins' && !pins.size ? '点题材旁的 ☆ 添加关注' :
      data.boards.length ? '没有匹配的题材' : data.attempted ? '暂无题材数据，请刷新重试' : '正在读取题材行情…';
    if (reveal) $('themeRows').querySelector('.active')?.scrollIntoView({ block: 'center' });
  }

  function pick(id, external = false) {
    const board = data.boards.find(b => b.sectorId === id);
    if (!board) { requested = id; return; }
    requested = null;
    if (external) {
      $('boardQuery').value = '';
      scope.value = boardView.isMain(board) ? (boardView.isCommon(board) ? preferred() : 'main') : board.kind;
    }
    if (selection?.board.sectorId !== id) {
      $('stockQuery').value = '';
      $('stocks').scrollTop = 0;
      $('message').textContent = '';
      load(board);
    }
    if (external) drawBoards(true);
    else {
      $('themeRows').querySelector('.active')?.classList.remove('active');
      for (const tr of $('themeRows').rows) if (tr.dataset.id === id) tr.classList.add('active');
    }
  }

  function drawRelated(board) {
    const group = boardView.related(board.sectorId, data.boards);
    const related = $('related');
    related.hidden = !group.length;
    related.replaceChildren(node('span', '相关板块'));
    for (const b of group) {
      const btn = node('button', b.name);
      btn.dataset.id = b.sectorId;
      btn.title = [boardView.label(b), b.sectorId, boardView.valid(b) && pct(b.changePct)].filter(Boolean).join(' · ');
      btn.append(node('small', b.count ? b.count + ' 只' : '—'));
      btn.onclick = () => pick(b.sectorId, true);
      related.append(btn);
    }
  }

  function receive(snapshot) {
    const justClosed = data.trading && !snapshot.trading;
    data = snapshot;
    for (const board of data.boards) {
      const extra = extraQuotes.get(board.sectorId);
      if (!board.at && extra && !board.ranked && !boardView.isCommon(board)) {
        Object.assign(board, extra, { stale: boardView.expired(extra, Date.now(), data.trading) });
      }
    }
    const latest = data.boards.filter(boardView.valid).reduce((at, b) => Math.max(at, b.at || 0), 0);
    const status = data.trading ? '盘中 · 抓取' : '盘外快照 · 抓取';
    $('themeState').title = '选股台打开期间，盘中约每分钟更新板块和当前名单的个股行情。抓取时间为本机取数时间。';
    $('themeState').textContent = latest ? status + ' ' + stamp(latest) :
      data.attempted ? '暂无板块报价' : '加载中…';
    const current = data.boards.find(b => b.sectorId === selection?.board.sectorId);
    if (requested && data.boards.some(b => b.sectorId === requested)) {
      pick(requested, true);
      return;
    }
    if (!current) {
      const options = boardView.filter(data.boards, scope.value, '', pins);
      const first = options.find(boardView.valid) || options[0];
      if (first) pick(first.sectorId);
      else { selection = null; $('stockRows').replaceChildren(); }
      drawBoards();
      return;
    }
    selection.board = current;
    if (justClosed || selection.membersAt !== data.membersAt || current.count !== selection.count ||
        (!current.count && selection.leader !== current.leadingCode)) load(current, justClosed);
    else {
      if (!current.ranked && !boardView.isCommon(current) && (current.stale || !current.at)) loadExtra(selection);
      drawRelated(current);
      drawStocks();
    }
    drawBoards();
  }

  async function loadExtra(job) {
    if (job.loadingQuote) return;
    job.loadingQuote = true;
    const id = job.board.sectorId;
    try {
      const q = await api.radarBoard(id);
      if (job !== selection || job.board.ranked) return;
      if (q?.sectorId !== id) throw new Error();
      const extra = { at: q.at, time: q.time, changePct: q.changePct };
      extraQuotes.set(id, extra);
      Object.assign(job.board, extra, { stale: boardView.expired(q, Date.now(), data.trading) });
    } catch {
      if (job !== selection) return;
      extraQuotes.delete(id);
      job.board.stale = true;
      notice('板块涨幅暂不可用');
    } finally {
      job.loadingQuote = false;
      if (job === selection) { drawBoards(); drawStocks(); }
    }
  }

  // Each selection owns its in-flight requests. A late batch can neither change
  // the current table nor continue scheduling work for a previous selection.
  async function load(board, force = false) {
    const previous = selection?.board.sectorId === board.sectorId ? selection : null;
    const job = {
      board, count: board.count, leader: board.leadingCode, membersAt: data.membersAt, rows: new Map(),
      complete: false, processed: 0, missed: 0, error: '',
    };
    selection = job;
    // The directory also covers industries outside the rank feed. Their own
    // quote is requested only on selection, independently of the stock scan.
    drawRelated(board);
    if (!board.ranked && !boardView.isCommon(board)) void loadExtra(job);
    if (!previous) drawStocks();
    $('progress').dataset.complete = 'false';
    try {
      const plan = await api.radarRoster(board.sectorId);
      if (job !== selection) return;
      job.plan = plan;
      job.membersAt = plan.membersAt;
      for (const stock of plan.rows) job.rows.set(stock.key, { ...previous?.rows.get(stock.key), ...stock });
      drawStocks();
      while (job.processed < plan.matched) {
        const start = job.processed;
        let page;
        try {
          page = await api.radarMembers(board.sectorId, start, plan.version, force);
        } catch {
          // One unavailable batch must not hide the rest of the board.
          page = { rows: [], next: Math.min(start + plan.batchSize, plan.matched) };
        }
        if (job !== selection) return;
        const hits = new Set();
        for (const row of page.rows) {
          if (!job.rows.has(row.key)) continue;
          hits.add(row.key);
          Object.assign(job.rows.get(row.key), row, { failed: false });
        }
        for (const { key } of plan.rows.slice(start, page.next)) {
          if (!hits.has(key)) { job.rows.get(key).failed = true; job.missed++; }
        }
        job.processed = page.next;
        drawStocks();
      }
    } catch {
      job.error = '名单加载失败，请刷新重试';
    } finally {
      if (selection === job) {
        job.complete = true;
        drawStocks();
      }
    }
  }

  function status(job, stocks, latest) {
    const { board, plan } = job;
    $('boardName').textContent = board.name;
    $('boardName').title = [board.name, boardView.label(board), board.sectorId].join(' · ');
    $('boardPct').textContent = board.stale ? '—' : pct(board.changePct);
    $('boardPct').className = board.stale ? 'muted' : tone(board.changePct);
    $('boardPct').title = '腾讯行情 · ' + (board.time || '抓取 ' + stamp(board.at));
    const pinned = pins.has(board.sectorId);
    $('pin').textContent = pinned ? '★ 已关注' : '☆ 关注';
    $('pin').setAttribute('aria-pressed', String(pinned));
    const meta = [boardView.label(board)];
    $('boardMeta').title = ['腾讯板块 ' + board.sectorId, board.time && '板块行情 ' + board.time,
      board.at && '抓取 ' + stamp(board.at), plan?.membersAt && !plan.leaderOnly &&
        (plan.partial ? '同花顺部分名单 ' : '腾讯成分名单 ') + new Date(plan.membersAt).toLocaleString()].filter(Boolean).join(' · ');
    if (board.stale) meta.push('板块报价已过期');
    else if (!finite(board.changePct)) meta.push('暂无有效涨幅，停用相对强弱筛选');
    if (plan?.leaderOnly) meta.push(data.membersRefreshing ? '正在加载名单' : plan.total ? '无成分名单，仅展示领涨股' : '成分名单不可用');
    else if (plan) {
      meta.push((plan.partial ? '部分名单 ' : '成分股 ') + plan.total + ' 只');
      if (Date.now() - plan.membersAt >= 86400000) meta.push('旧名单 ' + new Date(plan.membersAt).toLocaleDateString());
    }
    if (latest) meta.push('个股行情 ' + latest.slice(5));
    $('boardMeta').textContent = meta.join('  ·  ');
    const quotes = stocks.filter(r => r.priced && !r.stale);
    const up = quotes.filter(r => r.changePct > 0).length;
    const down = quotes.filter(r => r.changePct < 0).length;
    const flat = quotes.length - up - down;
    const bars = document.querySelectorAll('.track i');
    [up, flat, down].forEach((n, i) => { bars[i].style.flexGrow = n; });
    $('up').textContent = '涨 ' + (quotes.length ? up : '—');
    $('flat').textContent = '平 ' + (quotes.length ? flat : '—');
    $('down').textContent = '跌 ' + (quotes.length ? down : '—');
    const progress = $('progress');
    progress.dataset.complete = String(job.complete);
    progress.className = job.error || job.missed || plan?.partial || plan?.leaderOnly ? 'warn' : '';
    const info = [];
    if (plan) {
      info.push('有效行情 ' + quotes.length + ' / ' + plan.total);
      if (!job.complete) info.push('扫描中 ' + job.processed + ' / ' + plan.matched);
      if (job.missed) info.push(job.missed + ' 只获取失败');
      if (plan.total > plan.matched) info.push((plan.total - plan.matched) + ' 只代码未匹配');
      if (job.complete && quotes.length < plan.matched - job.missed) info.push('含缺失或旧行情');
    }
    progress.textContent = job.error || info.join('  ·  ') || '正在读取成分股…';
  }

  function getRules() {
    const rules = {};
    for (const [key, fallback] of Object.entries(screening.defaults)) {
      rules[key] = $(key).validity.valid ? read(key) ?? fallback : fallback;
    }
    return rules;
  }

  function stockLine(r, watched, visible, rules) {
    const tr = document.createElement('tr');
    tr.dataset.key = r.key;
    const cell = document.createElement('td');
    const identity = node('div', '', 'identity');
    const copy = node('button', r.name, 'copy');
    copy.title = r.name + ' · 点击复制代码';
    copy.dataset.code = r.code;
    copy.append(node('small', r.code + '  ' + r.type));
    identity.append(copy);
    const mark = r.failed ? '失败' : r.stale ? '旧行情' : r.strong ? '强势' :
      r.st ? 'ST' : r.priced && r.volume === 0 ? '无成交' : '';
    if (mark) identity.append(node('span', mark, 'mark' + (r.strong ? ' strong' : '')));
    cell.append(identity);
    const action = document.createElement('td');
    const saved = visible.has(r.key);
    const btn = node('button', saved ? '✓' : '+', 'watch-btn');
    btn.disabled = saved;
    btn.title = saved ? '已勾选自选' : watched.has(r.key) ? '恢复浮窗勾选' : '加入自选并勾选';
    btn.setAttribute('aria-label', r.name + ' ' + btn.title);
    action.append(btn);
    const ask = r.ask === 0 ? '无卖一' : num(r.ask);
    tr.title = [r.name, r.time, r.source, r.beats && '涨幅超过板块',
      r.strong && '符合全部强势条件', r.ask === 0 && '快照中未见卖一报价'].filter(Boolean).join(' · ');
    tr.append(cell, node('td', num(r.price)), node('td', pct(r.changePct), 'emphasis ' + tone(r.changePct)),
      node('td', signed(r.relative), tone(r.relative)), node('td', num(r.volumeRatio), finite(r.volumeRatio) && r.volumeRatio >= rules.minRatio ? 'positive' : ''),
      node('td', amount(r.amount)), node('td', pctUnsigned(r.turnoverRate)), node('td', pctUnsigned(r.drop)),
      node('td', ask, r.ask > 0 ? '' : 'muted'), action);
    return tr;
  }

  const pctUnsigned = n => finite(n) ? num(n) + '%' : '—';

  function drawStocks(reset = false) {
    if (!selection) return;
    const rows = [...selection.rows.values()];
    const latest = rows.reduce((t, r) => r.time && r.time > t && !r.failed ? r.time : t, '');
    const context = { day: latest.slice(0, 10), trading: data.trading, now: Date.now() };
    context.cutoff = screening.cutoff(context.now, context.trading);
    const rules = getRules();
    const benchmark = selection.plan?.leaderOnly ? {} : selection.board;
    const stocks = rows.map(r => screening.evaluate(r, benchmark, context, rules));
    const comparable = boardView.valid(benchmark);
    for (const id of ['onlyStrong', 'beats']) {
      $(id).disabled = !comparable;
      $(id).title = comparable ? '' : '需要有效板块涨幅和成分名单';
    }
    status(selection, stocks, latest);
    $('ruleText').textContent = '上涨且跑赢板块 · 量比 ≥ ' + rules.minRatio + ' · 成交额 ≥ ' + rules.minAmount +
      ' 亿 · 距高点 ≤ ' + rules.maxDrop + '% · 有卖一 · 非 ST';
    $('sortTier').textContent = sort === 'tier' ? '强势优先' : '恢复强势优先';
    $('strongCount').textContent = stocks.filter(r => r.strong).length;
    const filters = {
      strong: comparable && pressed('onlyStrong'), beats: comparable && pressed('beats'),
      ask: pressed('ask'), noST: pressed('noST'),
      price: read('price'), min: read('min'), max: read('max'), market: $('market').value,
      query: $('stockQuery').value.trim().toLowerCase(),
    };
    $('more').classList.toggle('filtered', fields.some(id => $(id).value !== ''));
    for (const th of document.querySelectorAll('[data-sort]')) {
      if (th.dataset.sort === sort) th.setAttribute('aria-sort', asc ? 'ascending' : 'descending');
      else th.removeAttribute('aria-sort');
    }
    const results = stocks.filter(r => screening.matches(r, filters)).sort(screening.compare(sort, asc));
    const watched = new Set(config.codes || []);
    const visible = new Set(config.visibleCodes || watched);
    const scroll = reset ? 0 : $('stocks').scrollTop;
    const fragment = document.createDocumentFragment();
    for (const row of results) fragment.append(stockLine(row, watched, visible, rules));
    $('stockRows').replaceChildren(fragment);
    $('resultCount').textContent = results.length;
    $('stockEmpty').hidden = results.length > 0;
    if (!results.length) {
      $('stockEmpty').textContent = !selection.complete ? '正在加载个股行情…' :
        !rows.length ? '没有取得成分股，请检查板块数据源或稍后刷新' :
        '没有符合条件的股票。可重置筛选，查看全部成分股。';
    }
    $('stocks').scrollTop = scroll;
  }

  function selectRow(e) {
    const tr = e.target.closest('tr[data-id]');
    if (tr) pick(tr.dataset.id);
  }
  $('themeRows').onclick = selectRow;
  $('themeRows').onkeydown = e => {
    if (e.key === 'Enter') selectRow(e);
  };
  $('boardQuery').oninput = () => {
    $('boardList').scrollTop = 0;
    drawBoards();
  };
  function setScope(value) {
    scope.value = value;
    $('boardQuery').value = '';
    const boards = boardView.filter(data.boards, value, '', pins).sort(boardView.compare(boardAsc));
    if (boards.length && !boards.some(b => b.sectorId === selection?.board.sectorId)) pick(boards[0].sectorId);
    $('boardList').scrollTop = 0;
    drawBoards(true);
  }
  scope.onchange = () => {
    if (['common', 'main'].includes(scope.value)) localStorage.setItem('boardScope', scope.value);
    setScope(scope.value);
  };
  window.addEventListener('storage', e => {
    if (e.key === 'boardScope' && ['common', 'main'].includes(scope.value)) setScope(preferred());
  });
  $('sortBoard').onclick = () => {
    boardAsc = !boardAsc;
    drawBoards();
    $('boardList').scrollTop = 0;
  };
  $('pin').onclick = () => {
    if (!selection) return;
    const id = selection.board.sectorId;
    if (pins.has(id)) pins.delete(id);
    else pins.add(id);
    localStorage.setItem('pinnedBoards', JSON.stringify([...pins]));
    drawBoards();
    drawStocks();
  };

  $('stockRows').onclick = async e => {
    const btn = e.target.closest('button');
    if (!btn) return;
    if (btn.dataset.code) {
      try {
        await navigator.clipboard.writeText(btn.dataset.code);
        notice('已复制 ' + btn.dataset.code);
      } catch { notice('股票代码 ' + btn.dataset.code); }
      return;
    }
    btn.disabled = true;
    try {
      await api.radarWatch(btn.closest('tr').dataset.key);
      notice('已加入自选');
    } catch {
      btn.disabled = false;
      notice('添加失败，请重试');
    }
  };

  for (const th of document.querySelectorAll('[data-sort]')) {
    th.tabIndex = 0;
    th.onclick = () => {
      const field = th.dataset.sort;
      asc = field === sort ? !asc : field === 'drop';
      sort = field;
      drawStocks(true);
    };
    th.onkeydown = e => { if (e.key === 'Enter') th.click(); };
  }
  for (const id of toggles) {
    $(id).onclick = () => {
      $(id).setAttribute('aria-pressed', String(!pressed(id)));
      drawStocks(true);
    };
  }
  for (const [button, panel] of [['edit', 'parameters'], ['more', 'advanced']]) {
    $(button).onclick = () => {
      $(panel).hidden = !$(panel).hidden;
      $(button).setAttribute('aria-expanded', String(!$(panel).hidden));
    };
  }
  for (const id of [...fields, 'stockQuery']) $(id).oninput = () => drawStocks(true);

  function restoreRules(rules) {
    for (const key of Object.keys(screening.defaults)) $(key).value = rules[key] ?? screening.defaults[key];
  }
  restoreRules(JSON.parse(localStorage.getItem('strengthRules') || '{}'));
  for (const key of Object.keys(screening.defaults)) {
    $(key).onchange = () => {
      const rules = getRules();
      restoreRules(rules);
      localStorage.setItem('strengthRules', JSON.stringify(rules));
      drawStocks(true);
    };
  }
  $('defaultRules').onclick = () => {
    restoreRules(screening.defaults);
    localStorage.removeItem('strengthRules');
    drawStocks(true);
  };
  $('sortTier').onclick = () => {
    sort = 'tier';
    asc = false;
    drawStocks(true);
  };
  $('reset').onclick = () => {
    for (const id of toggles) $(id).setAttribute('aria-pressed', 'false');
    for (const id of [...fields, 'stockQuery']) $(id).value = '';
    $('sortTier').click();
  };

  async function refresh(manual, scheduled = false) {
    if (refreshing) return;
    refreshing = true;
    $('themeRefresh').disabled = true;
    const before = selection;
    try {
      receive(await api.radarRefresh(manual));
      if (selection && before === selection && selection.complete && (manual || data.trading)) {
        await load(selection.board, manual || scheduled);
      }
    } catch { notice('行情刷新失败'); }
    finally {
      refreshing = false;
      $('themeRefresh').disabled = false;
    }
  }

  for (const [id, open] of Object.entries({ hot: api.openHotpool, news: api.feedOpen, ai: api.aiOpen, manage: api.openManage })) {
    $(id).onclick = () => open().catch(() => notice('窗口打开失败'));
  }
  $('themeRefresh').onclick = () => refresh(true);
  api.onThemeSelect(id => pick(id, true));
  api.onRadar(receive);
  api.onConfig(next => { config = next; drawStocks(); });
  api.getConfig().then(next => { config = next; drawStocks(); });
  api.radarList().then(receive).catch(() => { $('themeState').textContent = '读取失败，请刷新'; });
  setInterval(() => refresh(false, true), 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(false); });
  document.addEventListener('keydown', e => {
    if (e.ctrlKey && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      $('stockQuery').focus();
      $('stockQuery').select();
    }
  });
})();
