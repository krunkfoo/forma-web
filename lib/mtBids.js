// The Bids tab: each trade's bids side by side, like for like. A bid that leaves a line out, or was priced on an
// older scope revision, is flagged and never ranked against complete bids (scope contract, app rules).
const TS = require('./turnStatus');

const revNumber = (revisionId) => { const m = /^r(\d+)-/.exec(revisionId || ''); return m ? Number(m[1]) : null; };
const sheetOf = (payload) => (payload && payload.scope && Array.isArray(payload.scope.lines) && payload.scope.lines.length ? payload.scope.lines : (payload && payload.lines) || []);

// How a bid sits against the rate card, in cents: its total less the budget for the lines it covers (a bid with no
// line prices covers the whole trade). Null when the budget has nothing to compare with.
function vsCard(turn, d) {
  const budget = ((turn.data.budget && turn.data.budget.lines) || []).filter((l) => l.trade === d.trade);
  const prices = d.linePricesCents || {};
  const covered = Object.keys(prices).length ? budget.filter((l) => prices[l.ref] != null) : budget;
  const base = covered.reduce((a, l) => a + (l.totalCents || 0), 0);
  return base > 0 ? { base, diff: d.totalCents - base } : null;
}

// `links` and `responses` come from mt.bidLinksFor and mt.bidResponsesFor. Returns one block for each trade.
function compare(info, links, responses) {
  const { turn, kids } = info;
  const budget = (turn.data.budget && turn.data.budget.lines) || [];
  const picked = new Set(TS.chosen(kids.bids, turn).map((b) => b.id));
  const settings = turn.data.settings || {};
  const trades = ['painting', 'flooring'].filter((t) => budget.some((l) => l.trade === t) || kids.bids.some((b) => b.data.trade === t));

  return trades.map((trade) => {
    const tradeLinks = links.filter((l) => l.payload && l.payload.trade === trade);
    const currentRev = Math.max(0, ...tradeLinks.map((l) => (l.payload.scope && Number(l.payload.scope.revision)) || 0));
    const label = {};
    const order = [];
    for (const l of tradeLinks) for (const line of sheetOf(l.payload)) {
      if (!line || !line.ref) continue;
      if (!label[line.ref]) { label[line.ref] = [line.ref, line.room, line.work].filter(Boolean).join(' '); order.push(line.ref); }
    }
    const tradeBudget = budget.filter((l) => l.trade === trade);
    for (const l of tradeBudget) if (!label[l.ref]) { label[l.ref] = [l.ref, l.room, l.title].filter(Boolean).join(' '); order.push(l.ref); }

    const bids = kids.bids.filter((b) => b.data.trade === trade).sort((a, b) => Date.parse(a.data.submittedAt) - Date.parse(b.data.submittedAt)).map((b) => {
      const d = b.data;
      const r = d.linkId ? responses.find((x) => x.link_id === d.linkId && String(x.email).toLowerCase() === String(d.email || '').toLowerCase()) : null;
      const prices = d.linePricesCents || {};
      const excluded = (r && r.excluded_refs) || [];
      const rev = revNumber(r && r.revision_id);
      return {
        record: b, id: b.id, chosen: picked.has(b.id), total: d.totalCents, prices, excluded,
        doesntCover: excluded.map((ref) => label[ref] || ref),
        pricedOnRev: rev != null && currentRev && rev < currentRev ? rev : null,
        theirExclusions: (r && r.exclusions) || [], lineNotes: (r && r.line_notes) || {},
        against: (vsCard(turn, d) || {}).diff ?? null,
        flagged: excluded.length > 0 || (rev != null && currentRev && rev < currentRev),
      };
    });
    const refs = [...order, ...[...new Set(bids.flatMap((b) => Object.keys(b.prices)))].filter((r) => !order.includes(r))];
    const rows = refs.map((ref) => {
      const cells = bids.map((b) => (b.excluded.includes(ref) ? { excluded: true } : b.prices[ref] != null ? { cents: b.prices[ref] } : {}));
      // The lowest price on a line is only marked among bids priced on the current scope.
      const priced = cells.filter((c, i) => c.cents != null && bids[i].pricedOnRev == null).map((c) => c.cents);
      const low = priced.length > 1 ? Math.min(...priced) : null;
      return { ref, label: label[ref] || ref, cells: cells.map((c, i) => ({ ...c, low: low != null && c.cents === low && bids[i].pricedOnRev == null })) };
    }).filter((r) => r.cells.some((c) => c.cents != null || c.excluded));

    const amount = tradeBudget.reduce((a, l) => a + (l.totalCents || 0), 0);
    const above = settings.bidsRequiredAboveCents;
    const required = above != null && amount > above ? (settings.bidsRequiredCount ?? 2) : 1;
    return { trade, bids, rows, required, budgetCents: tradeBudget.length ? amount : null };
  });
}

module.exports = { compare, revNumber, vsCard };
