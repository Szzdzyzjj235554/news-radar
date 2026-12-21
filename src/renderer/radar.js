'use strict';

// The float is a quick view of the same ranked boards as the stock picker.
// Stock loading, screening and watchlist changes belong to the picker.
function createRadarView() {
  const api = window.nrDesktop;
  const $ = id => document.getElementById(id);
  const widget = $('widget');
  const nav = $('views');
  const list = $('rank-list');
  const summary = $('summary');
  const ticker = $('leaders');
  const time = $('rank-time');
  const reload = $('reload');
  const density = $('density');
  const find = $('find');
  const findToggle = $('find-toggle');
  const scope = $('rank-count');
  const column = $('rank-column');
  scope.value = localStorage.getItem('boardScope') === 'main' ? 'main' : 'common';
  let counts = localStorage.getItem('rankColumn') !== 'leader';
  const views = nav.querySelectorAll('[data-view]');
  let boards = [];
  let attempted = false;
  let view = 'watch';
  let initialized = false;
  let compact = localStorage.getItem('compact') === '1';
  let ascending = false;
  let refreshing = false;

  function node(tag, cls, label) {
    const el = document.createElement(tag);
    el.className = cls;
    if (label != null) el.textContent = label;
    return el;
  }

  function resize() {
    const height = el => el.getBoundingClientRect().height;
    const bar = height($('bar')) + (compact ? 0 : height(nav) +
      parseFloat(getComputedStyle(nav).marginTop) + parseFloat(getComputedStyle(nav).marginBottom));
    const padding = parseFloat(getComputedStyle(widget).paddingBlockStart) * 2;
    const body = view === 'watch'
      ? height(ticker) + height($('grid')) + height($('empty'))
      : height(summary) + height($('rank-head')) + 29 * (compact ? 4 : 8);
    api.contentHeight(Math.ceil(bar + body + padding));
  }

  async function openWorkbench(sectorId) {
    try {
      if (sectorId) await api.themeOpen(sectorId);
      else await api.themeOpen();
    } catch {
      const link = $('open-workbench');
      link.title = '选股台打开失败，请重试';
      link.firstChild.textContent = '重试 ';
      setTimeout(() => {
        link.title = '打开选股台，筛选板块内的股票';
        link.firstChild.textContent = '选股台 ';
      }, 3000);
    }
  }

  function boardButton(row, cls) {
    const button = node('button', cls);
    button.dataset.sectorId = row.sectorId;
    const count = row.count > 0 ? row.count + ' 只成分股' : '查看成分股';
    button.title = [row.name, boardView.label(row), row.stale ? '旧数据' : formatPercent(row.changePct), count,
      row.time ? '行情 ' + row.time : '抓取 ' + quoteTimeOf(row), row.sectorId].join(' · ');
    button.onclick = () => openWorkbench(row.sectorId);
    return button;
  }

  function drawTicker() {
    ticker.replaceChildren();
    const top = boardView.filter(boards, scope.value).filter(boardView.valid).slice(0, 2);
    if (!top.length) {
      ticker.append(node('span', 'ticker-state', attempted ? '暂无题材行情，点刷新重试' : '正在读取题材行情…'));
      return;
    }
    for (const row of top) {
      const item = boardButton(row, 'highlight');
      item.append(node('span', '', row.name), node('b', row.stale ? 'flat' : tone(row.changePct),
        row.stale ? '旧数据' : formatPercent(row.changePct)));
      ticker.append(item);
    }
  }

  function drawBreadth(rows) {
    const up = rows.filter(r => r.changePct > 0).length;
    const down = rows.filter(r => r.changePct < 0).length;
    const flat = rows.length - up - down;
    const track = node('div', 'breadth');
    for (const [cls, n] of [['rise', up], ['even', flat], ['fall', down]]) {
      if (!n) continue;
      const line = node('i', cls);
      line.style.flexGrow = n;
      track.append(line);
    }
    summary.title = '题材涨跌分布 · 平盘 ' + flat;
    summary.replaceChildren(node('span', 'up', '涨 ' + up), track, node('span', 'down', '跌 ' + down));
  }

  function drawRank(reset) {
    const scroll = reset ? 0 : list.scrollTop;
    const query = find.value.trim().toLowerCase();
    const rows = boardView.filter(boards, scope.value, query).sort(boardView.compare(ascending));
    for (const option of scope.options) {
      const count = boardView.filter(boards, option.value).length;
      option.textContent = (option.value === 'common' ? '常用' : '全部') + ' ' + count;
    }
    scope.title = query ? '正在搜索全部行业与概念' : '切换常用板块与全部排行';
    column.textContent = counts ? '成分股 ⇄' : '领涨股 ⇄';
    $('rank-sort').textContent = ascending ? '涨幅 ↑' : '涨幅 ↓';
    if (!rows.length) {
      summary.replaceChildren();
      summary.title = '';
      const empty = attempted ? '暂无题材行情，点右上角刷新重试' : '正在读取题材行情…';
      list.replaceChildren(node('div', 'notice', boards.length ? '没有匹配的题材' : empty));
      return;
    }

    const fresh = rows.filter(boardView.valid);
    drawBreadth(fresh);
    const scale = Math.max(0.01, ...fresh.map(r => Math.abs(r.changePct)));
    const fragment = document.createDocumentFragment();
    let rank = 0;
    for (const row of rows) {
      const valid = boardView.valid(row);
      const line = boardButton(row, 'board-line');
      const name = node('span', 'board-name', row.name);
      if (valid) {
        const bar = node('i', 'strength ' + tone(row.changePct));
        bar.style.width = Math.abs(row.changePct) / scale * 100 + '%';
        name.append(bar);
      }
      const leader = node('span', 'leader', counts ? (row.count ? row.count + ' 只' : '—') :
        valid && row.leadingName || '—');
      const change = row.leadingChangePct == null ? '—' : formatPercent(row.leadingChangePct);
      if (valid && row.leadingName) leader.title = row.leadingName + ' ' + change;
      line.append(node('span', 'rank', valid ? ++rank : '—'), name,
        node('b', valid ? tone(row.changePct) : 'flat', valid ? formatPercent(row.changePct) : row.stale ? '旧数据' : '—'), leader);
      fragment.append(line);
    }
    list.replaceChildren(fragment);
    list.scrollTop = scroll;
  }

  function layout() {
    const watch = view === 'watch';
    widget.classList.toggle('compact', compact);
    density.title = compact ? '展开题材与自选' : '精简盯盘';
    $('scroll').hidden = !watch;
    $('radar').hidden = watch;
    $('meta').hidden = !watch;
    time.hidden = watch;
    findToggle.hidden = watch;
    ticker.hidden = !watch;
    for (const b of views) b.setAttribute('aria-pressed', String(b.dataset.view === view));
  }

  function switchTo(next) {
    if (next === 'watch') {
      find.hidden = true;
      find.value = '';
    }
    view = next;
    layout();
    if (view === 'watch') drawTicker();
    else drawRank(false);
    resize();
  }

  function update(snapshot) {
    const next = (snapshot.boards || []).filter(boardView.isMain);
    // The push event and the refresh response can carry exactly the same data.
    // In watch mode only the first two rows can affect what is on screen.
    const visible = rows => view === 'watch' ?
      boardView.filter(rows, scope.value).filter(boardView.valid).slice(0, 2) : rows;
    const changed = attempted !== snapshot.attempted ||
      JSON.stringify(visible(next)) !== JSON.stringify(visible(boards));
    attempted = snapshot.attempted;
    boards = next;
    const latest = boards.filter(boardView.valid).reduce((at, row) => Math.max(at, row.at || 0), 0);
    const phase = boards.some(row => row.stale) ? '含旧数据' : snapshot.trading ? '抓取' : '快照';
    time.textContent = phase + ' ' + quoteTimeOf({ at: latest });
    time.title = '最近抓取 ' + quoteTimeOf({ at: latest }) + ' · 盘中约每分钟刷新，旧数据不参与排名';
    if (!changed) return;
    if (view === 'watch') drawTicker();
    else drawRank(false);
  }

  async function refresh(manual) {
    if (refreshing || (!manual && document.hidden)) return;
    refreshing = true;
    reload.disabled = true;
    try {
      if (manual && view === 'watch') void api.refresh().catch(() => {});
      update(await api.radarRefresh(manual));
    } catch {
      time.textContent = '刷新失败';
    } finally {
      refreshing = false;
      reload.disabled = false;
    }
  }

  findToggle.onclick = () => {
    find.hidden = !find.hidden;
    if (find.hidden) {
      find.value = '';
      drawRank(true);
    } else find.focus();
    resize();
  };
  find.oninput = () => drawRank(true);
  column.onclick = () => {
    counts = !counts;
    localStorage.setItem('rankColumn', counts ? 'count' : 'leader');
    drawRank(false);
  };
  scope.onchange = () => {
    localStorage.setItem('boardScope', scope.value);
    find.value = '';
    drawRank(true);
  };
  window.addEventListener('storage', e => {
    if (e.key !== 'boardScope') return;
    scope.value = e.newValue === 'main' ? 'main' : 'common';
    if (view === 'watch') drawTicker();
    else drawRank(true);
  });
  for (const b of views) b.onclick = () => switchTo(b.dataset.view);
  $('open-workbench').onclick = () => openWorkbench();
  $('rank-sort').onclick = () => {
    ascending = !ascending;
    drawRank(true);
  };
  density.onclick = () => {
    compact = !compact;
    localStorage.setItem('compact', compact ? '1' : '0');
    layout();
    resize();
  };
  reload.onclick = () => refresh(true);
  document.addEventListener('keydown', e => {
    if (e.ctrlKey && e.key.toLowerCase() === 'f' && view === 'rank') {
      e.preventDefault();
      if (find.hidden) findToggle.click();
      find.select();
    }
    if (e.key === 'Escape' && !find.hidden) findToggle.click();
  });
  api.onRadar(update);
  api.radarList().then(update).catch(() => update({ boards: [], attempted: true }));
  setInterval(() => refresh(false), 60000);
  document.addEventListener('visibilitychange', () => refresh(false));

  function sync(config) {
    if (!config || initialized) return;
    initialized = true;
    switchTo(config.codes.length || compact ? 'watch' : 'rank');
  }
  return { sync, resize };
}
