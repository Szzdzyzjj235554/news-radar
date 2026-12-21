'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const view = require('../../src/shared/boards');
const { createWidgetRadar } = require('../../src/main/widget-radar');

const coal = { sectorId: 'pt01801950', name: '煤炭', level: 1, kind: 'industry' };
const robot = { sectorId: 'pt01850781', name: '机器人', level: 3, kind: 'industry' };
const concept = { sectorId: 'pt02003640', name: '机器人概念', level: 0, kind: 'concept', ranked: true };
const chips = { sectorId: 'pt01801081', name: '半导体', level: 2, kind: 'industry', ranked: true };
const time = '2026-12-21 10:15:00';
const now = Date.parse(time);

test('common shortcuts keep original names, kinds, and IDs. Searching still covers other industries', () => {
  const rows = [coal, robot, chips, concept];
  assert.deepEqual(view.filter(rows, 'common'), [coal, chips, concept]);
  assert.deepEqual(view.filter(rows, 'common', '机器人'), [robot, concept]);
  assert.deepEqual(view.related(robot.sectorId, rows), [concept]);
  assert.equal(view.isCommon({ ...chips, name: '半导体产业' }), false);
  assert.equal(view.isCommon({ ...concept, sectorId: 'other' }), false);
  assert.equal(view.label(robot), '申万三级');
  assert.equal(view.label(concept), '概念');
  assert.deepEqual(view.filter(rows, 'pins', '', new Set([robot.sectorId])), [robot]);
});

test('stale board changes never take a rank, in either direction, real zero can rank', () => {
  const up = { ...coal, changePct: 2 };
  const flat = { ...chips, changePct: 0 };
  const old = { ...concept, changePct: 12, stale: true };
  const rows = [old, robot, up, flat];
  assert.deepEqual(rows.sort(view.compare(false)).slice(0, 2), [up, flat]);
  assert.deepEqual(rows.sort(view.compare(true)).slice(0, 2), [flat, up]);
  assert.deepEqual(rows.filter(view.valid), [flat, up]);
});

test('rank callbacks share each supplement once. Invalid and failed replies cannot inherit a previous percentage', async () => {
  const calls = [];
  let failure = false;
  const state = {
    boards: [coal, robot, chips, concept], pollCount: 1, lastPollAt: now,
    tabs: [{ key: 'industry', at: now, rows: [{ ...chips, changePct: 2 }] },
      { key: 'concept', at: now, rows: [{ ...concept, changePct: -1 }] }],
    members: new Map(), errors: {},
  };
  const quote = { ...coal, changePct: 3.5, at: now, time };
  const radar = createWidgetRadar({ sector: { state }, now: () => now, codetable: { getRecords: () => [] },
    fetchBoards: async ids => {
      calls.push(ids);
      if (failure) throw new Error('timeout');
      return { [coal.sectorId]: { ...quote } };
    },
  });
  const [one, two] = await Promise.all([radar.list(), radar.list()]);
  assert.deepEqual(calls, [[coal.sectorId]]);
  assert.deepEqual(one, two);
  assert.equal(one.boards[0].changePct, 3.5);
  assert.equal(one.boards[0].time, time);
  assert.deepEqual(one.boards.filter(view.valid).map(b => b.name), ['煤炭', '半导体', '机器人概念']);
  quote.time = '2026-12-18 15:00:00';
  state.pollCount++;
  const current = async () => (await radar.list()).boards.find(b => b.sectorId === coal.sectorId);
  assert.equal((await current()).stale, true);
  state.pollCount++;
  quote.name = '煤炭概念';
  assert.equal((await current()).changePct, null);
  state.pollCount++;
  failure = true;
  assert.equal((await current()).changePct, null);
});

test('refresh follows the market clock and refreshes on crossing a session boundary', async () => {
  let clock = Date.parse('2026-12-21 11:28:55');
  const state = { pollCount: 1, lastPollAt: clock, members: new Map(), tabs: [] };
  const sector = { state, poll: async () => { state.lastPollAt = clock; state.pollCount++; } };
  const radar = createWidgetRadar({ sector, now: () => clock, codetable: { getRecords: () => [] } });
  clock += 44000;
  await radar.refresh(false);
  assert.equal(state.pollCount, 1);
  clock += 16000;
  await radar.refresh(false);
  assert.equal(state.pollCount, 2);
  clock += 10000;
  assert.equal((await radar.refresh(false)).trading, false);
  assert.equal(state.pollCount, 3);
  await radar.refresh(false);
  assert.equal(state.pollCount, 3);
  await radar.refresh(true);
  assert.equal(state.pollCount, 4);
});
