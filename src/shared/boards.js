'use strict';

// Both windows use the same native board IDs. Shortcuts never define a new
// basket or change the prices, weights or membership of any existing board.
const boardView = (() => {
  const shortcuts = new Map([
    ['pt01801081', '半导体'], ['pt02003640', '机器人概念'],
    ['pt02003800', '人工智能'], ['pt02GN2238', '人形机器人'],
    ['pt02GN2306', '商业航天'], ['pt02081407', '固态电池'],
    ['pt02GN2294', '低空经济'], ['pt02003900', '新能源车'], ['pt02131362', '创新药'],
  ]);
  const groups = [
    ['pt01801950', 'pt01801951', 'pt02041334'],
    ['pt01801740', 'pt02003490', 'pt01801745'],
    ['pt01801081', 'pt02GN2116', 'pt01850818', 'pt01850813'],
    ['pt01850781', 'pt02003640', 'pt02GN2238'],
  ];
  const isCommon = b => (b.kind === 'industry' && b.level === 1) ||
    (shortcuts.has(b.sectorId) && shortcuts.get(b.sectorId) === b.name);
  const isMain = b => b.kind === 'industry' || b.kind === 'concept';
  const valid = b => !b.stale && Number.isFinite(b.changePct);
  const label = b => b.kind === 'industry' && [1, 2, 3].includes(b.level)
    ? '申万' + '一二三'[b.level - 1] + '级'
    : ({ industry: '行业', concept: '概念', area: '地区', style: '风格' })[b.kind] || '板块';
  function related(id, boards) {
    const group = groups.find(g => g.includes(id)) || [];
    return group.filter(code => code !== id).map(code => boards.find(b => b.sectorId === code)).filter(Boolean);
  }

  // A query in either main scope searches the whole directory. An unquoted
  // directory entry can be selected, but never gets a rank or a fake 0%.
  function filter(boards, scope, query = '', pins = new Set(), active = '') {
    return boards.filter(b => {
      if (scope === 'pins' ? !pins.has(b.sectorId) :
        ['main', 'common'].includes(scope) ? !isMain(b) : b.kind !== scope) return false;
      if (query) return [b.name, ...(b.aliases || [])].some(t => t.toLowerCase().includes(query));
      if (scope === 'common') return isCommon(b);
      return scope !== 'main' || b.ranked || isCommon(b) || b.sectorId === active;
    });
  }
  function compare(asc) {
    return (a, b) => {
      if (valid(a) !== valid(b)) return valid(a) ? -1 : 1;
      if (valid(a) && a.changePct !== b.changePct) return (asc ? 1 : -1) * (a.changePct - b.changePct);
      return a.name.localeCompare(b.name, 'zh') || a.sectorId.localeCompare(b.sectorId);
    };
  }

  // Local A-share session clock. At lunch or over a weekend allow the latest
  // session's close. A holiday quote outside that window is marked old.
  function cutoff(now, trading) {
    if (trading) return now - 300000;
    const d = new Date(now);
    const minute = d.getHours() * 60 + d.getMinutes();
    const weekday = d.getDay() > 0 && d.getDay() < 6;
    if (weekday && minute >= 690 && minute < 780) return d.setHours(11, 25, 0, 0);
    if (minute < 570) d.setDate(d.getDate() - 1);
    while (d.getDay() === 6 || d.getDay() === 0) d.setDate(d.getDate() - 1);
    return d.setHours(14, 55, 0, 0);
  }
  function expired(quote, now, trading) {
    const time = Date.parse(quote.time);
    return !Number.isFinite(time) || time < cutoff(now, trading) || time > now + 300000 ||
      !quote.at || now - quote.at > (trading ? 120000 : 360000);
  }
  return { isCommon, isMain, valid, label, related, filter, compare, cutoff, expired };
})();

if (typeof module !== 'undefined') module.exports = boardView;
