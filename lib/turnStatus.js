// The board status of a turn, worked out from its records and never stored (spec section 1.4). A port of
// FormaCore TurnState.swift: the first rule that matches wins, and only the turn's own, undeleted records count.
// Records are sync envelopes: { id, parentId, updatedAt, deletedAt, data }, with ISO date strings.
// Keep this file and TurnState.swift in step; test/turn-status.test.js runs the Swift cases.

const STATUS = {
  vacant: 'Vacant', scoped: 'Scoped', outToBid: 'Out to bid', okToStart: 'OK to start',
  sentToOwner: 'Sent to owner', approved: 'Approved', inProgress: 'In progress', done: 'Done',
};
const TRADES = ['painting', 'flooring'];  // Trade.allCases order

const has = (v) => v !== null && v !== undefined;
const time = (iso) => Date.parse(iso);
const own = (records, turn) => (records || []).filter((r) => r.parentId === turn.id && !r.deletedAt);

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dateText = (iso) => { const d = new Date(iso); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
const dollars = (cents) => '$' + Math.round(cents / 100).toLocaleString('en-US');

// The turn's chosen bids: one for each trade, the most recently changed if there are two.
function chosen(bids, turn) {
  const byTrade = {};
  for (const b of own(bids, turn)) {
    if (!b.data.chosen) continue;
    const have = byTrade[b.data.trade];
    if (have && time(have.updatedAt) >= time(b.updatedAt)) continue;
    byTrade[b.data.trade] = b;
  }
  return TRADES.map((t) => byTrade[t]).filter(Boolean);
}

// Every trade in the budget has a chosen bid, each trade whose budget is above bidsRequiredAboveCents has at least
// bidsRequiredCount bids (2 when not set), and the chosen bids with markup and tax are within the owner's limit.
function okToStart(turn, bids, settings) {
  const budget = turn.data.budget;
  if (!budget || !budget.lines || !budget.lines.length || !settings || !has(settings.approvalThresholdCents)) return false;
  const picked = chosen(bids, turn);
  for (const trade of new Set(budget.lines.map((l) => l.trade))) {
    if (!picked.some((b) => b.data.trade === trade)) return false;
    if (has(settings.bidsRequiredAboveCents)) {
      const amount = budget.lines.filter((l) => l.trade === trade).reduce((a, l) => a + (l.totalCents || 0), 0);
      if (amount > settings.bidsRequiredAboveCents && bids.filter((b) => b.data.trade === trade).length < (settings.bidsRequiredCount ?? 2)) return false;
    }
  }
  return ownerTotalCents(picked, settings) <= settings.approvalThresholdCents;
}

// The chosen bids plus markup (always counted, whatever showMarkup says) plus tax on both, in cents.
function ownerTotalCents(picked, settings) {
  const sum = picked.reduce((a, b) => a + b.data.totalCents, 0);
  const markup = Math.round(sum * ((settings && settings.markupPercent) ?? 0) / 100);
  const tax = Math.round((sum + markup) * ((settings && settings.taxPercent) ?? 0) / 100);
  return sum + markup + tax;
}

function latestApproval(approvals) {
  return approvals.reduce((best, next) => (!best || time(next.data.sentAt) > time(best.data.sentAt) ? next : best), null);
}

// { status, detail } for one turn. `settings` defaults to the turn's own snapshot.
function summary({ turn, decisions = [], bids = [], approvals = [], links = [], settings }) {
  const t = turn.data;
  if (has(t.doneAt)) return { status: 'done', detail: null };
  if (has(t.startedWorkAt)) return { status: 'inProgress', detail: null };

  const latest = latestApproval(own(approvals, turn));
  if (latest) {
    const a = latest.data;
    if (a.decision === 'approved') {
      const detail = a.decidedVia === 'recorded' ? `Recorded by ${a.decidedByName ?? 'the manager'}, ${dateText(a.decidedAt ?? a.sentAt)}` : null;
      return { status: 'approved', detail };
    }
    return { status: 'sentToOwner', detail: a.decision === 'changes' ? 'Owner asked for changes' : null };
  }

  const mine = own(bids, turn);
  const s = settings ?? t.settings;
  if (s && has(s.approvalThresholdCents) && okToStart(turn, mine, s)) {
    return { status: 'okToStart', detail: `Under the owner's ${dollars(s.approvalThresholdCents)} limit` };
  }
  if (own(links, turn).some((l) => l.data.kind === 'bid' && !has(l.data.revokedAt)) || Object.keys(t.bidSheetSharedAt || {}).length) {
    return { status: 'outToBid', detail: null };
  }
  if (own(decisions, turn).some((d) => has(d.data.quote && d.data.quote.wallsDecision) || has(d.data.quote && d.data.quote.floorDecision))) {
    return { status: 'scoped', detail: null };
  }
  return { status: 'vacant', detail: null };
}

const status = (ctx) => summary(ctx).status;

// When the turn was first scoped: its earliest decision time. Derived, so it can't leak to another unit.
function scopedAt(turn, decisions) {
  const times = own(decisions, turn).map((d) => d.data.decidedAt).filter(has).map(time);
  return times.length ? new Date(Math.min(...times)).toISOString() : null;
}

// The status of the unit's turn with the highest number. A unit with no turn is Vacant.
function unitStatus({ unit, turns = [], decisions = [], bids = [], approvals = [], links = [] }) {
  const mine = turns.filter((t) => t.parentId === unit.id && !t.deletedAt);
  if (!mine.length) return 'vacant';
  const current = mine.reduce((best, t) => (t.data.number > best.data.number ? t : best));
  return status({ turn: current, decisions, bids, approvals, links });
}

module.exports = { STATUS, summary, status, chosen, ownerTotalCents, scopedAt, unitStatus, latestApproval, own, dollars };
