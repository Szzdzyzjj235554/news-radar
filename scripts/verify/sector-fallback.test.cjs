'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createSectorEngine } = require('../../src/main/sector-engine');
const codetable = require('../../src/main/codetable');
const sina = require('../../src/main/quotes-sina');

const DAY = 24 * 3600 * 1000;

function fixture(age = 2 * DAY) {
  let now = 20 * DAY;
  const at = now - age;
  const calls = { boards: 0, members: 0, ths: 0 };
  const cached = rows => ({ ttlMs = DAY } = {}) =>
    now - at < ttlMs ? { ok: true, rows, at } : { ok: false, code: 'CACHE_STALE' };
  const cache = {
    MEMBERS_TTL_MS: DAY,
    readBoards: cached([{ sectorId: 'sample', name: '测试行业', kind: 'industry' }]),
    readMembers: cached({ sample: { sh600000: '沪股', sz000001: '深股', bj920001: '京股' } }),
  };
  const directory = {
    hasToken: false,
    async ensureBoards() { calls.boards++; return { ok: false, code: 'TOKEN_MISSING' }; },
    async ensureMembers() { calls.members++; return { ok: false, code: 'TOKEN_MISSING' }; },
  };
  const client = {
    async thsFetchText() { calls.ths++; throw new Error('offline'); },
  };
  const engine = createSectorEngine({ cache, directory, client, now: () => now });
  return { engine, calls, at, directory, cache, tick: ms => { now += ms; } };
}

test('expired A4 and A5 restore the last full cache with its real timestamp and retry on the next poll', async () => {
  const { engine, calls, at, directory } = fixture();
  const { state } = engine;
  await engine.ensureDirectory();
  await engine.ensureMembers();
  assert.equal(state.boardsAt, at);
  assert.equal(state.membersAt, at);
  assert.equal(state.membersStale, true);
  assert.equal(state.membersSource, 'a4');
  assert.deepEqual(state.members.get('sample').map(s => [s.key, s.code]), [
    ['sh600000', '600000'], ['sz000001', '000001'], ['bj920001', '920001'],
  ]);
  await engine.ensureDirectory();
  await engine.ensureMembers();
  assert.deepEqual(calls, { boards: 2, members: 2, ths: 0 });

  directory.ensureMembers = async () => ({
    ok: true, at: at + 2 * DAY,
    bySector: [{ sectorId: 'sample', codes: [{ code: 'SZ301661', name: '新增' }] }],
  });
  await engine.ensureMembers();
  assert.equal(state.membersStale, false);
  assert.equal(state.errors.members, undefined);
  assert.equal(state.members.get('sample')[0].key, 'sz301661');
});

test('fresh member cache skips A4, failed force refresh cannot replace memory with empty rows', async () => {
  const { engine, calls, cache, directory } = fixture(1000);
  await engine.ensureDirectory();
  await engine.ensureMembers();
  const { boards, members } = engine.state;
  assert.equal(calls.members, 0);
  cache.readBoards = cache.readMembers = () => ({ ok: false });
  directory.ensureBoards = async () => { throw new Error('offline'); };
  directory.ensureMembers = async () => ({ ok: true, bySector: [{ sectorId: 'sample', codes: [] }] });
  await engine.ensureDirectory({ force: true });
  await engine.ensureMembers({ force: true });
  assert.equal(engine.state.boards, boards);
  assert.equal(engine.state.members, members);
  assert.equal(calls.ths, 0);
});

test('reject caches older than seven days and avoid repeated THS requests without a usable directory', async () => {
  const { engine, calls, tick } = fixture(8 * DAY);
  assert.equal((await engine.ensureDirectory()).ok, false);
  assert.equal((await engine.ensureMembers()).ok, false);
  assert.equal(engine.state.members.size, 0);
  assert.equal(calls.ths, 0);
  engine.state.boards = [{ sectorId: 'sample', name: '测试行业' }];
  await engine.ensureMembers();
  await engine.ensureMembers();
  assert.equal(calls.ths, 1);
  tick(3600_000);
  await engine.ensureMembers();
  assert.equal(calls.ths, 2);
});

test('register only valid prefixed stocks, preserve existing names and make additions searchable', () => {
  const before = codetable.getRecords().length;
  const existing = codetable.lookup(['sh600000']).get('sh600000').name;
  const valid = ['sh688999', 'sz302999', 'bj920999', 'sh605998', 'sz003996'];
  const invalid = ['sz600666', 'sh301661', 'sh000001', '600009', 'sh500000', 'bj9201234', 'xx920000'];
  const entries = [...valid, ...invalid, 'sh600000'].map(key => ({ key, name: '测试新股' + key }));
  assert.equal(codetable.registerStocks(entries), valid.length);
  assert.equal(codetable.registerStocks(entries), 0);
  assert.equal(codetable.getRecords().length, before + valid.length);
  assert.equal(codetable.lookup(['sh600000']).get('sh600000').name, existing);
  assert.deepEqual([...codetable.lookup(valid).values()].map(r => r.type), ['科', '创', '京', '沪', '深']);
  assert.equal(codetable.search('测试新股').total, valid.length);
  assert.equal(codetable.search('bj920999').items[0].code, '920999');
  assert.equal(codetable.stockKey('000001'), 'sz000001');
  assert.equal(codetable.stockKey('sh000001'), null);
});

test('Sina A-share parser exposes the best ask and preserves missing values and real zeros', () => {
  const entry = { key: 'sh600000', code: '600000', market: 'sh', type: '沪' };
  const parse = (close, price, ask) => sina.parseOne(entry, ['示例', 9, close, price, 11, 9, 10, ask].join(','));
  const q = parse(10, 10.5, 10.51);
  assert.equal(q.askPrice, 10.51);
  assert.equal(q.change, 0.5);
  assert.equal(q.changePct, 5);
  for (const r of [parse(10, '', ''), parse(' ', 11, ' '), parse(10, '--', '--')]) {
    assert.equal(r.change, null);
    assert.equal(r.changePct, null);
    assert.equal(r.askPrice, null);
  }
  assert.equal(parse(10, 10, 0).changePct, 0);
  assert.equal(parse(10, 10, 0).askPrice, 0);
});
