'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createWidgetRadar } = require('../../src/main/widget-radar');
const codetable = require('../../src/main/codetable');

function fixture(codes = []) {
  const state = {
    tabs: [{
      key: 'industry', at: Date.now(), rows: [{
        sectorId: 'abc', leadingCode: '000001', changePct: null, name: '示例行业',
      }],
    }],
    members: new Map([['abc', codes.map(code => ({ code }))]]),
    errors: {}, pollCount: 1,
  };
  const calls = [];
  const quotes = {
    async fetchQuotes(entries) {
      calls.push(entries.map(e => e.key));
      return { quotes: entries.map(e => ({ ...e, amountUnit: '万', amount: null, changePct: 0 })) };
    },
  };
  const radar = createWidgetRadar({ sector: { state }, codetable, quotes });
  return { radar, state, calls };
}

test('snapshot flags source failure and distinguishes unknown change from zero', () => {
  const { radar, state } = fixture();
  assert.equal(radar.snapshot().tabs[0].stale, false);
  state.errors['rank-industry'] = 'unavailable';
  const tab = radar.snapshot().tabs[0];
  assert.equal(tab.stale, true);
  assert.equal(tab.rows[0].changePct, null);
  assert.ok(!JSON.stringify(tab).includes('unavailable'));
});

test('only the leader is returned when no constituent source is available', async () => {
  const { radar, calls } = fixture();
  const page = await radar.members('abc', 0);
  assert.equal(page.leaderOnly, true);
  assert.deepEqual(calls, [['sz000001']]);
  assert.equal(page.rows[0].changePct, 0);
  assert.equal(page.rows[0].amount, null);
});

test('resolve exchange, deduplicate, keep the source count and skip missing codes', async () => {
  const { radar, calls } = fixture(['000001', '600000', '600000', '920001', 'unknown']);
  const page = await radar.members('abc', 0);
  assert.equal(page.total, 4);
  assert.equal(page.matched, 3);
  assert.equal(page.next, 3);
  assert.deepEqual(calls, [['sz000001', 'sh600000', 'bj920001']]);
  assert.equal((await radar.members('abc', 3)).rows.length, 0);
  assert.equal(calls.length, 1);
});

test('limit each quote batch to 40 and reject invalid requests', async () => {
  const codes = codetable.getRecords().filter(e => e.record.type === '沪').slice(0, 43).map(e => e.record.code);
  const { radar, calls } = fixture(codes);
  await assert.rejects(radar.members('absent', 0));
  await assert.rejects(radar.members('abc', -1));
  const first = await radar.members('abc', 0);
  assert.equal(first.next, 40);
  const last = await radar.members('abc', first.next);
  assert.equal(last.next, 43);
  assert.equal(new Set(calls.flat()).size, 43);
});
