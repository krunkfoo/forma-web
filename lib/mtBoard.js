// The manager web app's read model: one company's records, grouped, with each turn's status derived by
// lib/turnStatus.js. Nothing here is stored. Money is integer cents; a missing price stays missing.
const TS = require('./turnStatus');
const RL = require('./rateLearning');

const DAY = 86400000;
const live = (r) => !r.deletedAt;
const ms = (iso) => Date.parse(iso);
const byName = (a, b) => String(a.data.name || '').localeCompare(String(b.data.name || ''), 'en', { numeric: true });

// Board columns. "Approved / OK to start" holds two statuses.
const STAGES = [
  { k: 'vacant', n: 'Vacant', c: '#5F655F', statuses: ['vacant'] },
  { k: 'scoped', n: 'Scoped', c: '#2F6F8F', statuses: ['scoped'] },
  { k: 'outToBid', n: 'Out to bid', c: '#9A6208', statuses: ['outToBid'] },
  { k: 'sentToOwner', n: 'Sent to owner', c: '#7A4E9A', statuses: ['sentToOwner'] },
  { k: 'approved', n: 'Approved / OK to start', c: '#2E7D4F', statuses: ['approved', 'okToStart'] },
  { k: 'inProgress', n: 'In progress', c: '#BF4F14', statuses: ['inProgress'] },
  { k: 'done', n: 'Done', c: '#1E3A2B', statuses: ['done'] },
];
const stageOf = (status) => STAGES.findIndex((s) => s.statuses.includes(status));

// An owner_viewer sees only the properties of their owner, and what hangs under them.
function scopeToOwner(records, ownerId) {
  const ok = new Set(records.filter((r) => r.type === 'property' && ownerId && r.data.ownerId === ownerId).map((r) => r.id));
  for (const type of ['floorPlan', 'unit', 'turn']) for (const r of records) if (r.type === type && ok.has(r.parentId)) ok.add(r.id);
  for (const r of records) if (ok.has(r.parentId)) ok.add(r.id);
  return records.filter((r) => ok.has(r.id) || (r.type === 'settings' && r.data.scope === 'company') || (r.type === 'owner' && r.id === ownerId));
}

function build(allRecords, people = [], { ownerId, restrict = false } = {}) {
  const records = restrict ? scopeToOwner(allRecords, ownerId) : allRecords;
  const of = (type) => records.filter((r) => r.type === type);
  const kidsByParent = new Map();
  for (const r of records) {
    if (!r.parentId) continue;
    const bucket = kidsByParent.get(r.parentId) || {};
    (bucket[r.type] = bucket[r.type] || []).push(r);
    kidsByParent.set(r.parentId, bucket);
  }
  const M = { records, people, restrict };
  M.peopleByUser = new Map(people.filter((p) => p.userId).map((p) => [p.userId, p]));
  M.nameOf = (userId) => { const p = M.peopleByUser.get(userId); return p ? (p.name || p.email) : null; };

  M.properties = of('property').filter(live).sort(byName);
  M.propById = new Map(M.properties.map((p) => [p.id, p]));
  M.owners = of('owner').filter(live).sort(byName);
  M.ownerById = new Map(M.owners.map((o) => [o.id, o]));
  M.units = of('unit').filter((u) => live(u) && M.propById.has(u.parentId));
  M.unitById = new Map(M.units.map((u) => [u.id, u]));
  M.turns = of('turn').filter((t) => live(t) && M.unitById.has(t.parentId));
  M.turnById = new Map(M.turns.map((t) => [t.id, t]));
  M.samples = of('rateSample');
  M.floorPlans = of('floorPlan').filter((f) => live(f) && M.propById.has(f.parentId));

  const settings = of('settings').filter(live);
  M.companySettings = settings.find((s) => s.data.scope === 'company') || null;
  M.propertySettings = new Map(settings.filter((s) => s.data.scope === 'property').map((s) => [s.data.scopeId, s]));
  const values = (rec) => (rec && rec.data.values) || {};
  M.companyValues = values(M.companySettings);
  // Effective value of a key for a property: property layer, then company layer (the owner layer is the threshold only).
  M.valueFor = (propertyId, key, owner) => {
    if (key === 'approvalThresholdCents' && owner && owner.data.approvalThresholdCents != null) return owner.data.approvalThresholdCents;
    const p = values(M.propertySettings.get(propertyId))[key];
    return p != null ? p : (M.companyValues[key] ?? null);
  };

  const kidsOf = (id) => kidsByParent.get(id) || {};
  M.kids = (turn) => {
    const k = kidsOf(turn.id);
    const get = (type) => (k[type] || []).filter(live);
    return { decisions: get('roomDecision'), pins: get('damagePin'), checks: get('checkAnswer'), bids: get('bid'),
      approvals: get('approval'), links: get('link'), photos: get('photo'), tags: get('tag'), samples: get('rateSample') };
  };
  M.walkers = people.filter((p) => p.role === 'walker' && p.userId);
  M.unitsOf = (propertyId) => M.units.filter((u) => u.parentId === propertyId).sort(byName);
  M.turnsOf = (unitId) => M.turns.filter((t) => t.parentId === unitId).sort((a, b) => b.data.number - a.data.number);
  M.currentTurn = (unitId) => M.turnsOf(unitId)[0] || null;

  // The walker who last wrote anything under the turn. Used when the turn has no assigneeId.
  const assigneeOf = (turn, k) => {
    const written = [turn, ...k.decisions, ...k.pins, ...k.checks, ...k.photos].filter((r) => {
      const p = M.peopleByUser.get(r.updatedBy);
      return p && p.role === 'walker';
    });
    if (!written.length) return null;
    return written.reduce((a, b) => (ms(b.updatedAt) > ms(a.updatedAt) ? b : a)).updatedBy;
  };

  // When the turn entered its current status, from the dates on its records. Null when none says.
  const sinceOf = (turn, k, status) => {
    const t = turn.data;
    const times = (list) => list.filter(Boolean).map(ms).filter(Number.isFinite);
    const first = (list) => { const x = times(list); return x.length ? Math.min(...x) : null; };
    const last = (list) => { const x = times(list); return x.length ? Math.max(...x) : null; };
    const latest = TS.latestApproval(k.approvals);
    switch (status) {
      case 'vacant': return ms(t.openedAt);
      case 'scoped': return ms(TS.scopedAt(turn, k.decisions) || t.openedAt);
      case 'outToBid': return first([...k.links.filter((l) => l.data.kind === 'bid').map((l) => l.data.createdAt), ...Object.values(t.bidSheetSharedAt || {})]);
      case 'okToStart': return last(TS.chosen(k.bids, turn).map((b) => b.updatedAt));
      case 'sentToOwner': return latest ? ms(latest.data.sentAt) : null;
      case 'approved': return latest ? ms(latest.data.decidedAt || latest.data.sentAt) : null;
      case 'inProgress': return ms(t.startedWorkAt);
      default: return ms(t.doneAt);
    }
  };

  M.info = (turn, now = Date.now()) => {
    const k = M.kids(turn);
    const unit = M.unitById.get(turn.parentId), property = M.propById.get(unit.parentId);
    const { status, detail } = TS.summary({ turn, decisions: k.decisions, bids: k.bids, approvals: k.approvals, links: k.links });
    const since = sinceOf(turn, k, status);
    const days = since == null ? null : Math.max(0, Math.floor((now - since) / DAY));
    const stuckAfter = M.companyValues.stuckAfterDays;  // blank means the flag is off
    const latest = TS.latestApproval(k.approvals);
    const owner = property.data.ownerId ? M.ownerById.get(property.data.ownerId) || null : null;
    return {
      turn, unit, property, owner, kids: k, status, detail, stage: stageOf(status),
      days, stuck: Number.isInteger(stuckAfter) && status !== 'done' && days != null && days > stuckAfter,
      cents: turn.data.budget ? turn.data.budget.totalCents : null,
      cost: turnCostCents(M, turn), costFrom: TS.chosen(k.bids, turn).length ? 'chosen bids' : turn.data.budget ? 'rate card budget' : '',
      awaitingCents: status === 'sentToOwner' && latest ? latest.data.totalCents : 0,
      assignee: turn.data.assigneeId || assigneeOf(turn, k),
      pendingPhotos: k.photos.filter((p) => p.data.stored !== true),
    };
  };

  // Each unit's current turn. Done turns older than 30 days leave the board. A unit with no turn is not on it.
  M.board = (now = Date.now()) => M.units.map((u) => M.currentTurn(u.id)).filter(Boolean).map((t) => M.info(t, now))
    .filter((i) => i.status !== 'done' || (i.turn.data.doneAt && now - ms(i.turn.data.doneAt) <= 30 * DAY))
    .sort((a, b) => a.property.data.name.localeCompare(b.property.data.name) || byName(a.unit, b.unit));
  M.unitsWithoutTurn = () => M.units.filter((u) => !M.currentTurn(u.id)).length;
  return M;
}

// The top strip of the board.
function kpis(M, infos, now = Date.now()) {
  const open = infos.filter((i) => i.status !== 'done');
  const finished = M.turns.filter((t) => t.data.doneAt && now - ms(t.data.doneAt) <= 90 * DAY);
  const lengths = finished.map((t) => (ms(t.data.doneAt) - ms(t.data.openedAt)) / DAY).filter((d) => d >= 0);
  const pending = new Map();
  for (const i of infos) for (const p of i.pendingPhotos) pending.set(p.updatedBy, (pending.get(p.updatedBy) || 0) + 1);
  const phones = [...pending.entries()].map(([userId, n]) => ({ userId, n, name: M.nameOf(userId) || 'a teammate' })).sort((a, b) => b.n - a.n);
  const awaiting = infos.filter((i) => i.status === 'sentToOwner');
  return {
    vacant: open.length,
    avgDays: lengths.length ? Math.round(lengths.reduce((a, b) => a + b, 0) / lengths.length * 10) / 10 : null,
    awaitingCents: awaiting.reduce((a, i) => a + i.awaitingCents, 0), awaitingCount: awaiting.length,
    phones, photosPending: phones.reduce((a, p) => a + p.n, 0),
  };
}

// Days spent in each stage, from the dates on each turn's records. Only turns that have both dates count.
const STAGE_NAMES = ['Vacant', 'Scoped', 'Out to bid', 'Sent to owner', 'Approved', 'In progress'];
function stageDays(M, periodDays, now = Date.now()) {
  const rows = new Map();
  for (const turn of M.turns) {
    const ref = turn.data.doneAt || turn.data.openedAt;
    if (now - ms(ref) > periodDays * DAY) continue;
    const k = M.kids(turn);
    const t = turn.data;
    const min = (list) => { const x = list.filter(Boolean).map(ms).filter(Number.isFinite); return x.length ? Math.min(...x) : null; };
    const decided = k.approvals.filter((a) => a.data.decision === 'approved').map((a) => a.data.decidedAt);
    const marks = [ms(t.openedAt), TS.scopedAt(turn, k.decisions) && ms(TS.scopedAt(turn, k.decisions)),
      min([...k.links.filter((l) => l.data.kind === 'bid').map((l) => l.data.createdAt), ...Object.values(t.bidSheetSharedAt || {})]),
      min(k.approvals.map((a) => a.data.sentAt)), min(decided), t.startedWorkAt && ms(t.startedWorkAt), t.doneAt && ms(t.doneAt)];
    const propertyId = M.unitById.get(turn.parentId).parentId;
    const row = rows.get(propertyId) || STAGE_NAMES.map(() => []);
    for (let i = 0; i < 6; i++) if (marks[i] != null && marks[i + 1] != null && marks[i + 1] >= marks[i]) row[i].push((marks[i + 1] - marks[i]) / DAY);
    rows.set(propertyId, row);
  }
  return M.properties.filter((p) => rows.has(p.id)).map((p) => ({
    property: p, days: rows.get(p.id).map((d) => (d.length ? Math.round(d.reduce((a, b) => a + b, 0) / d.length * 10) / 10 : null)),
  })).filter((r) => r.days.some((d) => d != null));
}

// What a turn cost: the chosen bids when there are any, otherwise the rate card budget.
function turnCostCents(M, turn) {
  const chosen = TS.chosen(M.kids(turn).bids, turn);
  if (chosen.length) return chosen.reduce((a, b) => a + b.data.totalCents, 0);
  return turn.data.budget ? turn.data.budget.totalCents : null;
}
function costByProperty(M, periodDays, now = Date.now()) {
  return M.properties.map((p) => {
    const costs = M.turns.filter((t) => M.unitById.get(t.parentId).parentId === p.id && now - ms(t.data.doneAt || t.data.openedAt) <= periodDays * DAY)
      .map((t) => turnCostCents(M, t)).filter((c) => c != null);
    return { property: p, n: costs.length, avgCents: costs.length ? Math.round(costs.reduce((a, b) => a + b, 0) / costs.length) : null };
  }).filter((r) => r.n);
}

// Your rate beside what accepted bids implied, for each rate key that has a learned rate.
function learnedVsCard(M) {
  const card = M.companyValues.rateCard || {};
  return RL.RATE_KEYS.map((k) => ({ key: k, card: RL.rateOf(card, k.id), learned: RL.learnedRate(k.id, M.samples, M.companyValues.learnedRates === true) }))
    .filter((r) => r.learned);
}

module.exports = { STAGES, STAGE_NAMES, stageOf, build, kpis, stageDays, costByProperty, learnedVsCard, turnCostCents };
