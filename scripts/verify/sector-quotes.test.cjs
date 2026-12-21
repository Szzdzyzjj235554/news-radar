'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createSectorEngine } = require('../../src/main/sector-engine');
const { fetchTencentBoardQuotes, mapTencentSectorRow, parseBoardIndex } = require('../../src/main/sector-sources');

const sectorId = 'pt01801081';
const fund = { leadingCode: '600001', leadingName: '乙', leadingChangePct: 5 };

function leader(row) {
  return [row.leadingCode, row.leadingName, row.leadingChangePct, row.leadingPrice];
}

test('A1 owns the leader and its fields even when an A2 record is more complete', () => {
  const rank = { nzg_code: 'sz000001', nzg_name: '甲', nzg_zdf: '0', nzg_zxj: '12.5' };
  assert.deepEqual(leader(mapTencentSectorRow(rank, { fund })), ['000001', '甲', 0, 12.5]);
  const partial = { ...rank, nzg_name: ' ', nzg_zdf: '  ', nzg_zxj: '\t' };
  assert.deepEqual(leader(mapTencentSectorRow(partial, { fund })), ['000001', '', null, null]);
  const noId = { nzg_zdf: '8', nzg_zxj: '99' };
  assert.deepEqual(leader(mapTencentSectorRow(noId, { fund })), ['600001', '乙', 5, null]);
  assert.deepEqual(leader(mapTencentSectorRow(noId)), ['', '', null, null]);
  assert.equal(mapTencentSectorRow({ bd_zdf: '  ' }).changePct, null);
  assert.equal(mapTencentSectorRow({ bd_zdf: '0' }).changePct, 0);
});

test('multiple A2 lists can supplement fund data but cannot splice two different leaders', () => {
  const first = { code: sectorId, lzg: { code: 'sz000001', name: '甲', zdf: ' ' } };
  const second = { code: sectorId, cje: '20', lzg: { code: 'sh600001', name: '乙', zdf: '5' } };
  const result = parseBoardIndex({ rank: { one: [first], two: [second] } }).byCode.get(sectorId);
  assert.deepEqual(leader(mapTencentSectorRow({}, { fund: result })), ['000001', '甲', null, null]);
  assert.equal(result.amount, 200000);
});

test('the engine never joins fresh A1 to previous A2 or previous A1 to fresh A2', async () => {
  let fail = '';
  const fetchImpl = async url => {
    const rank = url.includes('/rank?');
    const kind = new URL(url).searchParams.get('t')?.slice(0, 2);
    const data = rank
      ? (fail === 'rank' && kind === '01' ? [] : [{ bd_code: kind === '01' ? sectorId : 'pt' + kind, bd_zdf: '1' }])
      : (fail === 'fund' ? {} : { rank: { top: [{ code: sectorId, lzg: { code: 'sh600001', name: '乙', zdf: '5' } }] } });
    return { ok: true, json: async () => ({ code: 0, data }) };
  };
  const now = Date.now();
  const engine = createSectorEngine({
    fetchImpl,
    cache: { cacheInfo: () => ({}) },
    directory: {
      ensureBoards: async () => ({ ok: true, rows: [{ sectorId, kind: 'industry', level: 2 }], at: now }),
      status: () => ({}),
    },
    fundflow: { snapshot: () => ({ at: now, rows: [] }) },
  });
  engine.state.membersAt = engine.state.fund.at = now;
  engine.state.members.set(sectorId, []);
  for (fail of ['', 'fund', 'rank', '']) {
    const result = await engine.poll();
    assert.ok(result.ok);
    const row = result.payload.tabs.find(tab => tab.key === 'industry').rows[0];
    assert.deepEqual(leader(row), fail ? ['', '', null, null] : ['600001', '乙', 5, null]);
    assert.equal(Boolean(engine.state.errors.a2), fail === 'fund');
  }
});

test('A3 retains the quote time separately from fetch time, missing values and real zeroes', async () => {
  const fields = Array(35).fill('');
  fields[30] = '20261218150000';
  fields[31] = '0';
  fields[32] = '  ';
  const fetchImpl = async () => ({
    ok: true, arrayBuffer: async () => Buffer.from('v_' + sectorId + '="' + fields.join('~') + '";'),
  });
  const get = async () => (await fetchTencentBoardQuotes([sectorId], { fetchImpl }))[sectorId];
  const quote = await get();
  assert.equal(quote.time, '2026-12-18 15:00:00');
  assert.ok(Number.isFinite(quote.at));
  assert.equal(quote.change, 0);
  assert.equal(quote.changePct, null);
  fields[3] = fields[4] = '1000.50';
  fields[32] = fields[33] = fields[34] = '0';
  assert.equal((await get()).changePct, null, 'a ticking previous close is not an intraday quote');
  fields[33] = '1001.00';
  fields[34] = '999.68';
  assert.equal((await get()).changePct, 0, 'a traded flat session is valid');
  fields[30] = '   ';
  assert.equal((await get()).time, null);
});
