'use strict';

// Percent fields use percentage points. All quote amounts are in 万元.
const screening = (() => {
  const defaults = { minRatio: 1.2, maxDrop: 2, minAmount: 0.5 };
  const finite = Number.isFinite;
  const round = n => Math.round(n * 10000) / 10000;

  const { cutoff } = typeof module !== 'undefined' ? require('../shared/boards') : boardView;

  function evaluate(row, board, context, rules = defaults) {
    const priced = row.price > 0 && finite(row.changePct);
    const stamp = Date.parse(row.time);
    const stale = priced && (!finite(stamp) || row.time.slice(0, 10) !== context.day ||
      stamp < (context.cutoff ?? cutoff(context.now, context.trading)) ||
      stamp > context.now + 300000 || row.failed);
    const traded = priced && row.volume > 0 && row.amount > 0;
    const st = /^(?:XD|XR|DR)?S?\*?ST/i.test(row.name);
    const relative = priced && !stale && finite(board.changePct) && !board.stale
      ? round(row.changePct - board.changePct) : null;
    const drop = priced && row.high >= row.price ? round((1 - row.price / row.high) * 100) : null;
    const beats = relative != null && relative > 0;
    const hasAsk = priced && !stale && row.ask > 0;
    const regular = traded && hasAsk && !st;
    const strong = regular && beats && row.changePct > 0 && finite(row.volumeRatio) &&
      row.volumeRatio >= rules.minRatio && row.amount >= rules.minAmount * 10000 &&
      drop != null && drop <= rules.maxDrop;
    // The default order keeps all members visible, even those awaiting quotes.
    let tier = 0;
    if (strong) tier = 5;
    else if (regular && beats && row.changePct > 0) tier = 4;
    else if (regular) tier = 3;
    else if (traded && !stale) tier = 2;
    else if (priced) tier = 1;
    return { ...row, priced, stale, traded, st, relative, drop, beats, hasAsk, strong, tier };
  }

  function matches(row, f) {
    if (f.query && ![row.name, row.key, row.abbr].some(s => s?.toLowerCase().includes(f.query))) return false;
    if (f.market && !f.market.includes(row.type)) return false;
    if (f.strong && !row.strong || f.beats && !row.beats || f.ask && !row.hasAsk || f.noST && row.st) return false;
    if (f.price != null && !(row.price > 0 && row.price <= f.price)) return false;
    if (f.min != null && !(finite(row.changePct) && row.changePct >= f.min)) return false;
    if (f.max != null && !(finite(row.changePct) && row.changePct <= f.max)) return false;
    return true;
  }

  function compare(field, asc) {
    return (a, b) => {
      const x = a[field], y = b[field];
      if (finite(x) !== finite(y)) return finite(x) ? -1 : 1;
      if (finite(x) && x !== y) return asc ? x - y : y - x;
      return (b.changePct ?? -Infinity) - (a.changePct ?? -Infinity)
        || (b.amount ?? -Infinity) - (a.amount ?? -Infinity)
        || (a.key || a.sectorId).localeCompare(b.key || b.sectorId);
    };
  }

  return { evaluate, matches, compare, defaults, cutoff };
})();

if (typeof module !== 'undefined') module.exports = screening;
