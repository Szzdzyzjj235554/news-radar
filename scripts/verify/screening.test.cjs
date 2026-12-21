'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { compare, evaluate, matches, defaults } = require('../../src/renderer/screening');
const { createWidgetRadar } = require('../../src/main/widget-radar');
const codetable = require('../../src/main/codetable');

const row = {
  name: '示例', key: 'sh600000', type: '沪', changePct: 4.2, price: 9.8, high: 10,
  ask: 9.81, amount: 5000, volume: 5000, volumeRatio: 1.2, time: '2026-12-18 10:30:00',
};
const board = { changePct: 2.1 };
const context = { day: '2026-12-18', trading: true, now: Date.parse('2026-12-18 10:30:40') };
const check = patch => evaluate({ ...row, ...patch }, board, context);

test('strong candidates meet each condition including threshold equality', () => {
  const strong = check({});
  assert.equal(strong.strong, true);
  assert.equal(strong.relative, 2.1);
  assert.equal(strong.drop, 2);
  for (const patch of [
    { volumeRatio: 1.19 }, { volumeRatio: null }, { changePct: 2.1 }, { changePct: null },
    { ask: 0 }, { ask: null }, { name: '*ST示例' }, { name: 'XDST示例' }, { high: null },
    { volume: 0 }, { amount: 4999 }, { price: 9.79 }, { time: '2026-12-18 10:24:00' },
    { time: null }, { time: '2026-12-17 10:30:00' }, { failed: true },
  ]) assert.equal(check(patch).strong, false, JSON.stringify(patch));
  assert.equal(evaluate(row, board, context, { ...defaults, minRatio: 1.5 }).strong, false);
  assert.equal(evaluate({ ...row, changePct: -1 }, { changePct: -2 }, context).strong, false);
});

test('never compare against missing or stale board quotes', () => {
  for (const b of [{ changePct: null }, { changePct: 1, stale: true }]) {
    const r = evaluate(row, b, context);
    assert.equal(r.relative, null);
    assert.equal(r.strong, false);
    assert.equal(matches(r, { beats: true }), false);
  }
});

test('screening preserves all members by default and can narrow by market, price, code and strength', () => {
  const valid = check({});
  const missing = check({ price: null, changePct: null });
  assert.equal(matches(missing, {}), true);
  assert.equal(matches(valid, { price: 10, market: '沪深', query: '600000', min: 2, max: 5, strong: true }), true);
  for (const f of [{ market: '创' }, { min: 5 }, { price: 9 }, { max: 3 }]) assert.equal(matches(valid, f), false);
  assert.equal(matches(check({ ask: null }), { ask: true }), false);
  assert.equal(matches(check({ name: 'ST示例' }), { noST: true }), false);
  assert.equal(matches(missing, { min: -1 }), false);
});

test('no ask or missing change cannot crowd out a strong stock, missing sorts last either direction', () => {
  const a = check({}), b = check({ price: 10, ask: 0, changePct: 10 }), c = check({ changePct: null });
  assert.deepEqual([c, b, a].sort(compare('tier', false)), [a, b, c]);
  assert.deepEqual([a, b, c].sort(compare('changePct', false)), [b, a, c]);
  assert.deepEqual([c, b, a].sort(compare('changePct', true)), [a, b, c]);
});

test('same ID drives ranking and exact membership, priority snapshot only orders requests, old plan is rejected', async () => {
  const state = {
    tabs: [{ key: 'concept', rows: [{ sectorId: 'a', name: '商业航天', changePct: 2 }] },
      { key: 'industry', rows: [{ sectorId: 'b', name: '航天装备', changePct: 3 }] }],
    errors: {}, members: new Map([
      ['a', [{ code: '600000' }, { code: '000001' }]], ['b', [{ code: '600519' }]],
    ]),
  };
  const service = createWidgetRadar({
    sector: { state }, codetable, readPriority: () => ({ '000001': { changePct: 9 } }),
    quotes: { async fetchQuotes(list) { return { quotes: list.map(s => ({ ...s, changePct: 1 })) }; } },
  });
  assert.deepEqual(service.snapshot().boards.map(b => b.sectorId), ['b', 'a']);
  const first = service.roster('a');
  assert.deepEqual(first.rows.map(s => s.key), ['sz000001', 'sh600000']);
  assert.equal(first.rows[0].changePct, undefined);
  assert.equal((await service.members('a', 0, first.version)).rows[0].changePct, 1);
  service.roster('b');
  await assert.rejects(service.members('a', 0, first.version));
});

test('close and lunch require recent enough quotes even when the entire batch is old', () => {
  const snapshot = (time, now) => evaluate({ ...row, time }, board,
    { now: Date.parse(now), day: time.slice(0, 10), trading: false });
  assert.equal(snapshot('2026-12-17 15:00:00', '2026-12-18 15:04:00').strong, false);
  assert.equal(snapshot('2026-12-18 11:05:00', '2026-12-18 11:34:00').strong, false);
  assert.equal(snapshot('2026-12-18 11:30:00', '2026-12-18 12:34:00').strong, true);
  assert.equal(snapshot('2026-12-18 15:00:00', '2026-12-20 10:34:00').strong, true);
});

test('late responses cannot overwrite the cache for the new board', async () => {
  const state = {
    tabs: [{ key: 'industry', rows: [{ sectorId: 'a' }, { sectorId: 'b' }] }],
    members: new Map(['a', 'b'].map(id => [id, [{ code: '600000' }]])),
  };
  let finishOld;
  const pending = new Promise(resolve => { finishOld = resolve; });
  let now = Date.now();
  const service = createWidgetRadar({ sector: { state }, codetable, now: () => now, quotes: {
    fetchQuotes() { return pending; },
  } });
  const plan = service.roster('a');
  const old = service.members('a', 0, plan.version);
  service.roster('b');
  finishOld({ quotes: [row] });
  await assert.rejects(old);
  assert.equal(service.roster('b').rows[0].price, undefined);
});
