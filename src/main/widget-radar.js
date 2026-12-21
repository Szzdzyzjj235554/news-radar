'use strict';

const { isQuoteTime } = require('./sector-clock');
const { BATCH } = require('./quotes-tencent');
const boardView = require('../shared/boards');

const num = value => Number.isFinite(value) ? value : null;
const compare = boardView.compare(false);

// Keep search synonyms local to one name. Legacy multi-board titles such as
// “煤炭 / 电力” would incorrectly return the electricity board for a coal query.
function aliasesOf(name) {
  if (name === '存储器') return ['存储芯片', 'DRAM'];
  if (name === '新能源车') return ['新能源汽车'];
  if (name === '人工智能') return ['AI'];
  return [];
}

function quoteRow(q) {
  return {
    key: q.key, name: q.name, code: q.code, price: num(q.price), changePct: num(q.changePct),
    high: num(q.high), open: num(q.open), volume: num(q.volume),
    amount: q.amountUnit === '万' ? num(q.amount) : null,
    volumeRatio: num(q.volumeRatio), turnoverRate: num(q.turnoverRate),
    ask: num(q.fiveLevels?.sellPrice?.[0] ?? q.askPrice),
    time: q.time || null, source: q.source,
  };
}

function createWidgetRadar({ sector, codetable, quotes, fetchBoards, readPriority = () => ({}), now = Date.now }) {
  const { state } = sector;
  const stocks = new Map();
  const cache = new Map();
  let knownMembers;
  let nextRequest = 0;
  let active;
  let generation = 0;
  let completedRound;
  let pending;
  let supplements = new Map();

  // One request plan per rank poll, shared by both windows and background
  // member/fund callbacks. Avoid averaging stocks or borrowing a concept quote.
  async function list() {
    const round = state.pollCount;
    if (fetchBoards && round && round !== completedRound) {
      completedRound = round;
      const ranked = new Set(state.tabs.flatMap(t => t.rows.map(r => r.sectorId)));
      const ids = (state.boards || []).filter(b => boardView.isCommon(b) && !ranked.has(b.sectorId))
        .map(b => b.sectorId);
      const next = new Map();
      const requests = [];
      for (let i = 0; i < ids.length; i += 30) {
        const batch = ids.slice(i, i + 30);
        requests.push(fetchBoards(batch, { timeoutMs: 4000 }).then(result => {
          for (const id of batch) {
            if (result[id]?.sectorId === id) next.set(id, result[id]);
          }
        }));
      }
      pending = Promise.allSettled(requests).then(() => {
        if (completedRound === round) supplements = next;
      });
    }
    await pending;
    return snapshot();
  }

  function syncStocks() {
    if (knownMembers === state.members) return;
    knownMembers = state.members;
    // Current constituent files also contain listings newer than the bundled directory.
    function* entries() {
      for (const list of state.members.values()) {
        for (const item of list) if (item.key) yield item;
      }
    }
    codetable.registerStocks?.(entries());
    for (const { record } of codetable.getRecords()) {
      if (['沪', '深', '京', '科', '创'].includes(record.type)) stocks.set(record.code, record);
    }
  }

  function snapshot() {
    syncStocks();
    const trading = isQuoteTime(new Date(now()));
    const byId = new Map();
    const tabs = state.tabs.map(({ key, at, rows }) => {
      const stale = now() - at > (trading ? 120000 : 360000) ||
        Boolean(state.errors['rank-' + (key === 'style' ? 'concept' : key)]);
      const items = rows.map(r => {
        const { name, sectorId, leadingName, leadingCode, level } = r;
        const board = {
          sectorId, name, kind: key, level, changePct: num(r.changePct), at, stale, ranked: true,
          leadingCode, leadingName, leadingChangePct: num(r.leadingChangePct),
          count: state.members.get(sectorId)?.length || null, aliases: aliasesOf(name),
        };
        if (!byId.has(sectorId)) byId.set(sectorId, board);
        return board;
      });
      return { key, at, stale, rows: items };
    });
    // Level 1 has its own batch quotes, level 3 is queried on selection.
    for (const { sectorId, name, kind, level } of state.boards || []) {
      if (byId.has(sectorId)) continue;
      const quote = supplements.get(sectorId);
      const match = quote?.name === name && Number.isFinite(quote?.changePct);
      byId.set(sectorId, {
        sectorId, name, kind, level, at: match ? quote.at : null,
        time: match ? quote.time : null, stale: match && boardView.expired(quote, now(), trading),
        changePct: match ? quote.changePct : null,
        count: state.members.get(sectorId)?.length || null, aliases: aliasesOf(name),
      });
    }
    return {
      trading, attempted: Boolean(state.pollCount || state.lastError),
      membersAt: state.membersAt, membersRefreshing: state.membersRefreshing,
      tabs, boards: [...byId.values()].sort(compare),
    };
  }

  async function refresh(manual) {
    const last = state.lastPollAt || 0;
    const trading = isQuoteTime(new Date(now()));
    if (manual || (trading && now() - last >= 45000) ||
        trading !== isQuoteTime(new Date(last)) || now() - last > 360000) {
      await sector.poll();
    }
    return list();
  }

  function recent(key) {
    const hit = cache.get(key);
    return hit && now() - hit.at < 45000 ? hit.row : null;
  }

  function roster(id) {
    syncStocks();
    const board = state.tabs.flatMap(t => t.rows).find(r => r.sectorId === id)
      || state.boards?.find(r => r.sectorId === id);
    if (!board) throw new Error('板块已变更');
    const members = state.members.get(id) || [];
    const codes = new Map(members.map(m => [m.code, m]));
    if (!codes.size && board.leadingCode) codes.set(board.leadingCode, { code: board.leadingCode });
    // Freeze request order until the selected board changes. Older fund quotes
    // only determine request priority, never the displayed prices or ranking.
    const priority = readPriority();
    const order = entry => entry.code === board.leadingCode ? Infinity :
      priority[entry.code]?.changePct ?? -Infinity;
    const entries = [...codes.values()].map(m => {
      const stock = stocks.get(m.code);
      return stock && { ...stock, name: m.name || stock.name };
    }).filter(Boolean).sort((a, b) => order(b) - order(a));
    const info = {
      version: ++generation, total: codes.size, matched: entries.length, batchSize: BATCH,
      partial: state.membersSource === 'ths-fallback', leaderOnly: !members.length,
      membersAt: state.membersAt,
    };
    active = { id, entries, info };
    const rows = entries.map(({ key, name, code, type, abbr }) =>
      ({ key, name, code, type, abbr, ...recent(key) }));
    return { ...info, rows };
  }

  async function members(id, offset, version, force = false) {
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('无效的行情批次');
    if (version == null && active?.id !== id) roster(id);
    const plan = active;
    if (plan?.id !== id || (version != null && plan.info.version !== version)) {
      throw new Error('已切换题材');
    }
    const batch = plan.entries.slice(offset, offset + BATCH);
    const result = { ...plan.info, next: offset + batch.length, rows: [] };
    const needed = [];
    for (const entry of batch) {
      const hit = !force && recent(entry.key);
      if (hit) result.rows.push(hit);
      else needed.push(entry);
    }
    if (!needed.length) return result;
    const wait = nextRequest - now();
    if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
    if (plan !== active) throw new Error('已切换题材');
    nextRequest = now() + 1000;
    const response = await quotes.fetchQuotes(needed, { timeoutMs: 3500 });
    if (plan !== active) throw new Error('已切换题材');
    for (const q of response.quotes) {
      const row = quoteRow(q);
      cache.set(q.key, { at: now(), row });
      result.rows.push(row);
    }
    return result;
  }

  // The AI overview follows the same board universe without starting a second
  // scan across thousands of unrelated stocks. Only include confirmed leaders.
  function themeSnapshot() {
    const rows = snapshot().boards.filter(b => ['industry', 'concept'].includes(b.kind)
      && b.changePct != null && !b.stale).map(b => ({
      id: b.sectorId, name: b.name, boardName: b.name, boardId: b.sectorId,
      boardPct: b.changePct, stockCount: b.count, avgPct: null,
      top: b.leadingCode ? [{
        code: b.leadingCode, name: b.leadingName, changePct: b.leadingChangePct,
      }] : [],
    }));
    return { rows, ok: rows.length > 0, at: state.lastPollAt || null };
  }

  return { snapshot, list, refresh, roster, members, themeSnapshot };
}

module.exports = { createWidgetRadar };
