// Parity with FormaCore TurnStateTests.swift: the same cases, in the same order, against lib/turnStatus.js.
// The Swift test names are kept in the titles. testAnswersAreTheJobAnswersPlusThisTurnsRooms is not ported:
// the web never builds quote answers.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const TS = require('../lib/turnStatus');

const t0 = '2026-11-27T12:00:00.000Z';
const day = (n) => new Date(Date.parse(t0) + n * 86400000).toISOString();

const envelope = (data, parent, { at = t0, deleted = false } = {}) =>
  ({ id: crypto.randomUUID(), parentId: parent || null, updatedAt: at, updatedBy: null, deletedAt: deleted ? t0 : null, data });

// A turn with a painting and a flooring budget of $1,000 each.
function turn({ number = 1, unit = crypto.randomUUID(), budget = true, settings = null, edit = () => {} } = {}) {
  const data = { number, openedAt: t0, quote: {}, showMarkup: false };
  if (budget) {
    const line = (ref, trade) => ({ ref, trade, room: 'Hall', title: 'Work', quantity: 1, unit: 'ea', rateKey: 'wall', rate: 1000, totalCents: 100000 });
    data.budget = { lines: [line('P1', 'painting'), line('F1', 'flooring')], subtotalCents: 200000, totalCents: 200000, builtAt: t0 };
  }
  if (settings) data.settings = settings;
  edit(data);
  return envelope(data, unit);
}
const decision = (t, { walls = 'repaint', floor, at = t0 } = {}) =>
  envelope({ scanId: crypto.randomUUID(), area: 0, roomName: 'Hall', quote: { ...(walls && { wallsDecision: walls }), ...(floor && { floorDecision: floor }) }, decidedAt: at }, t.id);
const bid = (t, trade = 'painting', { cents = 100000, chosen = false, deleted = false } = {}) =>
  envelope({ trade, source: 'manual', bidder: 'Sam', totalCents: cents, submittedAt: t0, chosen, lines: [] }, t.id, { deleted });
const approval = (t, { sent = t0, decision, via, name, decidedAt } = {}) =>
  envelope({ channel: 'link', sentAt: sent, totalCents: 0, showMarkup: false, summary: {}, ...(decision && { decision }), ...(decidedAt && { decidedAt }),
    ...(name && { decidedByName: name }), ...(via && { decidedVia: via }) }, t.id);
const bidLink = (t) => envelope({ kind: 'bid', trade: 'painting', url: 'https://maketurn.ai/b/x', createdAt: t0 }, t.id);

const status = (t, o = {}) => TS.status({ turn: t, ...o });
const summary = (t, o = {}) => TS.summary({ turn: t, ...o });
const ready = (settings) => { const t = turn({ settings }); return [t, [bid(t, 'painting', { chosen: true }), bid(t, 'flooring', { chosen: true })]]; };

// Statuses

test('testVacantThenScopedThenOutToBid', () => {
  const t = turn();
  assert.equal(status(t), 'vacant');
  assert.equal(status(t, { decisions: [decision(t)] }), 'scoped');
  assert.equal(status(t, { decisions: [decision(t, { walls: null })] }), 'vacant', 'a room with no decision is not scoped');
  assert.equal(status(t, { decisions: [decision(t)], links: [bidLink(t)] }), 'outToBid');
  assert.equal(status(turn({ edit: (d) => { d.bidSheetSharedAt = { painting: t0 }; } })), 'outToBid');
});

test('testAnApprovalSentWithNoDecisionIsSentToOwnerNotApproved', () => {
  const t = turn();
  assert.equal(status(t, { approvals: [approval(t)] }), 'sentToOwner');
});

test('testOwnerApprovalIsApproved', () => {
  const t = turn();
  assert.equal(status(t, { approvals: [approval(t, { decision: 'approved', via: 'link', name: 'Pat' })] }), 'approved');
});

test('testChangesRequestedIsSentToOwnerWithAReason', () => {
  const t = turn();
  const s = summary(t, { approvals: [approval(t, { decision: 'changes', via: 'link' })] });
  assert.equal(s.status, 'sentToOwner');
  assert.equal(s.detail, 'Owner asked for changes');
});

test('testAManagerRecordedApprovalCountsAndIsLabelled', () => {
  const t = turn();
  const s = summary(t, { approvals: [approval(t, { decision: 'approved', via: 'recorded', name: 'Maria', decidedAt: t0 })] });
  assert.equal(s.status, 'approved');
  assert.ok(s.detail.startsWith('Recorded by Maria'), s.detail);
  assert.ok(s.detail.includes('27 Nov 2026'), s.detail);
});

test('testTheLatestApprovalWins', () => {
  const t = turn();
  const oldApproved = approval(t, { sent: day(0), decision: 'approved', via: 'link' });
  const newSent = approval(t, { sent: day(1) });
  assert.equal(status(t, { approvals: [oldApproved, newSent] }), 'sentToOwner');
  assert.equal(status(t, { approvals: [newSent, oldApproved] }), 'sentToOwner');
  const oldChanges = approval(t, { sent: day(0), decision: 'changes', via: 'link' });
  const newApproved = approval(t, { sent: day(1), decision: 'approved', via: 'link' });
  assert.equal(status(t, { approvals: [newApproved, oldChanges] }), 'approved');
});

test('testAHandSetStatusBeatsTheDerivedOnes', () => {
  const approved = turn({ edit: (d) => { d.startedWorkAt = day(1); } });
  assert.equal(status(approved, { approvals: [approval(approved, { decision: 'approved', via: 'link' })] }), 'inProgress');
  const done = turn({ edit: (d) => { d.startedWorkAt = day(1); d.doneAt = day(2); } });
  assert.equal(status(done), 'done');
});

test('testTheOldRawValuesStillDecode', () => {
  for (const raw of ['vacant', 'scoped', 'outToBid', 'approved', 'inProgress', 'done', 'sentToOwner', 'okToStart']) assert.ok(TS.STATUS[raw], raw);
  assert.equal(TS.STATUS.sentToOwner, 'Sent to owner');
  assert.equal(TS.STATUS.okToStart, 'OK to start');
});

// Units and turns

test('testAChosenBidOnUnitAsTurnLeavesUnitBVacantOrScoped', () => {
  const a = turn(), b = turn();
  const chosenOnA = [bid(a, 'painting', { chosen: true }), bid(a, 'flooring', { chosen: true })];
  assert.equal(status(b, { bids: chosenOnA }), 'vacant');
  assert.equal(status(b, { decisions: [decision(b)], bids: chosenOnA }), 'scoped');
});

test('testApprovalsAndLinksOfAnotherTurnDoNotCount', () => {
  const a = turn(), b = turn();
  assert.equal(status(b, { approvals: [approval(a, { decision: 'approved', via: 'link' })], links: [bidLink(a)] }), 'vacant');
});

test('testDecidingUnitAsRoomsDoesNotScopeUnitB', () => {
  const a = turn(), b = turn();
  assert.equal(status(a, { decisions: [decision(a)] }), 'scoped');
  assert.equal(status(b, { decisions: [decision(a)] }), 'vacant');
});

test('testScopedAtIsPerTurn', () => {
  const a = turn(), b = turn();
  const undated = decision(a);
  delete undated.data.decidedAt;
  const all = [decision(a, { at: day(3) }), decision(a, { at: day(1) }), decision(b, { at: day(5) }), undated];
  assert.equal(TS.scopedAt(a, all), day(1));
  assert.equal(TS.scopedAt(b, all), day(5));
  assert.equal(TS.scopedAt(turn(), all), null);
});

test('testTheTurnWithTheHighestNumberDrivesTheUnit', () => {
  const unit = envelope({ name: '4B' }, crypto.randomUUID());
  const one = turn({ number: 1, unit: unit.id, edit: (d) => { d.doneAt = t0; } });
  const two = turn({ number: 2, unit: unit.id });
  const three = envelope({ number: 3, openedAt: t0, doneAt: t0, quote: {}, showMarkup: false }, unit.id, { deleted: true });
  const other = turn({ number: 9, unit: crypto.randomUUID(), edit: (d) => { d.doneAt = t0; } });
  const board = (turns, decisions = []) => TS.unitStatus({ unit, turns, decisions });
  assert.equal(board([one]), 'done');
  assert.equal(board([one, two, three, other]), 'vacant');
  assert.equal(board([two, one, three, other], [decision(two)]), 'scoped');
  assert.equal(board([]), 'vacant');
});

// Choosing bids

test('testChoosingABidAloneNeverGivesApproved', () => {
  const t = turn();
  assert.equal(status(t, { bids: [bid(t, 'painting', { chosen: true }), bid(t, 'flooring', { chosen: true })] }), 'vacant');
  assert.equal(status(t, { bids: [bid(t, 'painting', { chosen: true })], links: [bidLink(t)] }), 'outToBid');
  const [ok, bids] = ready({ approvalThresholdCents: 1 });
  assert.equal(status(ok, { bids, links: [bidLink(ok)] }), 'outToBid', 'over the limit stays Out to bid');
});

test('testOnlyTheChosenBidsOfThisTurnAreCounted', () => {
  const t = turn(), other = turn();
  const mine = bid(t, 'painting', { chosen: true });
  const deleted = bid(t, 'flooring', { chosen: true, deleted: true });
  assert.deepEqual(TS.chosen([mine, deleted, bid(other, 'painting', { chosen: true }), bid(t)], t).map((b) => b.id), [mine.id]);
});

// OK to start

test('testTheThresholdGivesOKToStartAndANilThresholdNeverDoes', () => {
  const [t, bids] = ready({ approvalThresholdCents: 200000 });
  const s = summary(t, { bids });
  assert.equal(s.status, 'okToStart');
  assert.equal(s.detail, "Under the owner's $2,000 limit");
  const [over, overBids] = ready({ approvalThresholdCents: 199999 });
  assert.notEqual(status(over, { bids: overBids }), 'okToStart');
  const [none, noneBids] = ready({});
  assert.notEqual(status(none, { bids: noneBids }), 'okToStart');
  assert.notEqual(status(turn(), { bids: noneBids }), 'okToStart');
});

test('testOKToStartNeedsAChosenBidForEveryBudgetTrade', () => {
  const t = turn({ settings: { approvalThresholdCents: 1000000 } });
  assert.notEqual(status(t, { bids: [bid(t, 'painting', { chosen: true })] }), 'okToStart');
  assert.notEqual(status(t, { bids: [bid(t, 'painting', { chosen: true }), bid(t, 'flooring')] }), 'okToStart');
  assert.equal(status(t, { bids: [bid(t, 'painting', { chosen: true }), bid(t, 'flooring', { chosen: true })] }), 'okToStart');
});

test('testATurnWithNoBudgetIsNeverOKToStart', () => {
  const t = turn({ budget: false, settings: { approvalThresholdCents: 1000000 } });
  assert.notEqual(status(t, { bids: [bid(t, 'painting', { chosen: true })] }), 'okToStart');
});

test('testOKToStartHonoursBidsRequiredCount', () => {
  // Each trade's budget is $1,000, so a $500 "bids required above" applies to both trades.
  const settings = (count, above = 50000) => ({ approvalThresholdCents: 1000000, bidsRequiredAboveCents: above, bidsRequiredCount: count });
  const one = (s) => { const t = turn({ settings: s }); return status(t, { bids: [bid(t, 'painting', { chosen: true }), bid(t, 'flooring', { chosen: true })] }); };
  const two = (s) => {
    const t = turn({ settings: s });
    return status(t, { bids: [bid(t, 'painting', { chosen: true }), bid(t, 'painting'), bid(t, 'flooring', { chosen: true }), bid(t, 'flooring')] });
  };
  assert.notEqual(one(settings(undefined)), 'okToStart', 'nil reads 2');
  assert.notEqual(one(settings(2)), 'okToStart');
  assert.equal(one(settings(1)), 'okToStart');
  assert.equal(two(settings(undefined)), 'okToStart');
  assert.notEqual(two(settings(3)), 'okToStart');
  // A trade under the "above" amount needs no second bid.
  assert.equal(one(settings(2, 100000)), 'okToStart');
  assert.equal(one(settings(2, null)), 'okToStart');
  // A deleted bid is not a bid.
  const t = turn({ settings: settings(2) });
  assert.notEqual(status(t, { bids: [bid(t, 'painting', { chosen: true }), bid(t, 'painting', { deleted: true }),
    bid(t, 'flooring', { chosen: true }), bid(t, 'flooring')] }), 'okToStart');
});

test('testMarkupAndTaxCountTowardTheThresholdEvenWhenMarkupIsHidden', () => {
  // Chosen bids total $2,000. Markup 10% makes $2,200; tax 10% on that makes $2,420.
  const s = (limit, markup, tax) => {
    const [t, bids] = ready({ markupPercent: markup, taxPercent: tax, approvalThresholdCents: limit });
    assert.equal(t.data.showMarkup, false);
    return status(t, { bids });
  };
  assert.equal(s(200000), 'okToStart');
  assert.notEqual(s(219999, 10), 'okToStart');
  assert.equal(s(220000, 10), 'okToStart');
  assert.notEqual(s(241999, 10, 10), 'okToStart');
  assert.equal(s(242000, 10, 10), 'okToStart');
});

test('testAnApprovalBeatsOKToStart', () => {
  const [t, bids] = ready({ approvalThresholdCents: 1000000 });
  assert.equal(status(t, { bids, approvals: [approval(t)] }), 'sentToOwner');
});

test('testARevokedBidLinkDoesNotCountAsOutToBid', () => {
  const t = turn();
  const revoked = bidLink(t);
  revoked.data.revokedAt = t0;
  assert.equal(status(t, { decisions: [decision(t)], links: [revoked] }), 'scoped');
  assert.equal(status(t, { decisions: [decision(t)], links: [revoked, bidLink(t)] }), 'outToBid');
});
