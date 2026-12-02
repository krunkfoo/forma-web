// Owner portfolio figures from saved MakeTurn records. Money is always cents.
const mt = require('./mt');
const DAY = 86400000;
const validDate = (value) => { const n = Date.parse(value); return Number.isFinite(n) ? n : null; };
const safeCents = (value) => Number.isSafeInteger(value) && value >= 0 ? value : null;

function daysVacant(openedAt, doneAt, now = new Date()) {
  const start = validDate(openedAt);
  const end = doneAt ? validDate(doneAt) : new Date(now).getTime();
  return start == null || !Number.isFinite(end) || end < start ? null : Math.floor((end - start) / DAY);
}

function summarize(records, ownerId, now = new Date()) {
  const live = records.filter((r) => !r.deletedAt);
  const byType = (type) => live.filter((r) => r.type === type);
  const owner = byType('owner').find((r) => r.id === ownerId);
  if (!owner) return null;
  const properties = byType('property').filter((r) => r.data.ownerId === ownerId);
  const units = byType('unit');
  const turns = byType('turn');
  const approvals = byType('approval');
  const bids = byType('bid');
  const date = new Date(now);
  const monthStart = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
  const yearStart = Date.UTC(date.getUTCFullYear(), 0, 1);
  const unitRows = [];
  for (const property of properties) for (const unit of units.filter((u) => u.parentId === property.id)) {
    let monthCents = 0, yearCents = 0, turnsInProgress = 0, days = null;
    const unitTurns = turns.filter((t) => t.parentId === unit.id);
    for (const turn of unitTurns) {
      if (!turn.data.doneAt) turnsInProgress++;
      const vacant = daysVacant(turn.data.openedAt, turn.data.doneAt, date);
      if (vacant != null) days = days == null ? vacant : days + vacant;
      const approved = approvals.filter((a) => a.parentId === turn.id && a.data.decision === 'approved')
        .sort((a, b) => (validDate(b.data.decidedAt || b.data.sentAt) || 0) - (validDate(a.data.decidedAt || a.data.sentAt) || 0))[0];
      let amount = approved && safeCents(approved.data.totalCents);
      let at = approved && validDate(approved.data.decidedAt || approved.data.sentAt);
      if (amount == null) {
        const chosen = bids.filter((b) => b.parentId === turn.id && b.data.chosen && safeCents(b.data.totalCents) != null);
        const trades = new Map();
        for (const bid of chosen) {
          const old = trades.get(bid.data.trade);
          if (!old || (validDate(bid.updatedAt) || 0) > (validDate(old.updatedAt) || 0)) trades.set(bid.data.trade, bid);
        }
        const awarded = [...trades.values()];
        amount = awarded.reduce((sum, b) => sum + b.data.totalCents, 0);
        at = awarded.length ? Math.max(...awarded.map((b) => validDate(b.updatedAt) || 0)) : null;
      }
      if (at != null && at <= date.getTime()) {
        if (at >= yearStart) yearCents += amount;
        if (at >= monthStart) monthCents += amount;
      }
    }
    unitRows.push({ property: property.data.name || 'Property', unit: unit.data.name || 'Unit', monthCents, yearCents,
      daysVacant: days, turnsInProgress });
  }
  unitRows.sort((a, b) => a.property.localeCompare(b.property) || a.unit.localeCompare(b.unit));
  return { ownerId, ownerName: owner.data.name || 'Owner', ownerEmail: owner.data.email || null,
    month: date.toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }), units: unitRows };
}

async function load(companyId, ownerId, now = new Date()) {
  return summarize(await mt.listRecords(companyId), ownerId, now);
}
const money = (c) => '$' + (c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function buildEmail(report) {
  return [`MakeTurn portfolio · ${report.month}`, `Owner: ${report.ownerName}`, '',
    ...report.units.flatMap((u) => [`${u.property} · ${u.unit}`, `This month: ${money(u.monthCents)} | Year to date: ${money(u.yearCents)}`,
      `Days vacant: ${u.daysVacant == null ? 'Not known' : u.daysVacant} | Turns in progress: ${u.turnsInProgress}`, '']),
    report.units.length ? '' : 'No units yet.'].join('\n').trim();
}
module.exports = { daysVacant, summarize, load, buildEmail, money };
