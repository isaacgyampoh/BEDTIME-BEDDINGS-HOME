import { suite } from './harness.mjs'
import * as pos from '../src/lib/branchLifecycle.js'
import * as shop from '../storefront/src/lib/branch.js'

const t = suite('A branch closes without being deleted, and reopens without a rebuild')

const ms = (iso) => Date.parse(iso)
const NOW = ms('2026-12-28T10:00:00Z')

// Both apps keep their own copy of these rules because they are separate
// builds. Every assertion runs against BOTH, so one cannot be fixed while the
// other is left behind -- the exact way the shop front ended up serving its
// product photos from a dead host.
const both = (label, fn, expected) => {
  t.eq(`${label} (till)`, fn(pos), expected)
  t.eq(`${label} (shop front)`, fn(shop), expected)
}

const HO = { id: 'ho', name: 'Ho branch', status: 'active' }

// ── status ────────────────────────────────────────────────────────────────
both('an active branch is open', m => m.branchIsOpen(HO, NOW), true)
both('an inactive branch is not', m => m.branchIsOpen({ ...HO, status: 'inactive' }, NOW), false)
both('a draft branch is not', m => m.branchIsOpen({ ...HO, status: 'draft' }, NOW), false)
both('an archived branch is not', m => m.branchIsOpen({ ...HO, status: 'archived' }, NOW), false)
both('no branch at all is not', m => m.branchIsOpen(null, NOW), false)

// A row written before the lifecycle existed carries only the old boolean.
// It has to keep meaning what it always meant, with nothing backfilled.
both('a row with only active=true reads as open',
  m => m.branchIsOpen({ id: 'x', active: true }, NOW), true)
both('a row with only active=false reads as closed',
  m => m.branchIsOpen({ id: 'x', active: false }, NOW), false)
both('and an unknown status is not trusted into trading',
  m => m.branchIsOpen({ id: 'x', status: 'whatever', active: false }, NOW), false)

// ── the operating period ──────────────────────────────────────────────────
const CAMPAIGN = { ...HO, active_from: '2026-12-22T00:00:00Z', active_until: '2027-01-05T23:59:59Z' }
both('inside its campaign it trades', m => m.branchIsOpen(CAMPAIGN, NOW), true)
both('before it starts it does not',
  m => m.branchIsOpen(CAMPAIGN, ms('2026-12-21T12:00:00Z')), false)
both('after it ends it does not',
  m => m.branchIsOpen(CAMPAIGN, ms('2027-01-06T00:30:00Z')), false)
both('on the final second it still does',
  m => m.branchIsOpen(CAMPAIGN, ms('2027-01-05T23:59:59Z')), true)
both('an open-ended period still trades',
  m => m.branchIsOpen({ ...HO, active_from: '2026-12-22T00:00:00Z' }, NOW), true)

// Switching off by hand beats the schedule. An owner who closes Ho mid-campaign
// has closed it; the dates do not reopen it.
both('a manual close beats a live period',
  m => m.branchIsOpen({ ...CAMPAIGN, status: 'inactive' }, NOW), false)

// ── what the manager is told ──────────────────────────────────────────────
both('a trading branch reads Active', m => m.branchState(CAMPAIGN, NOW), 'open')
both('one whose period has not started reads Scheduled',
  m => m.branchState(CAMPAIGN, ms('2026-12-21T12:00:00Z')), 'scheduled')
// "Active" on a branch whose period ended last week is a lie that costs a
// morning of wondering why the till will not sell.
both('one past its end date does NOT read Active',
  m => m.branchState(CAMPAIGN, ms('2027-02-01T00:00:00Z')), 'ended')
both('a switched-off branch reads Inactive',
  m => m.branchState({ ...HO, status: 'inactive' }, NOW), 'inactive')
both('an archived branch says so', m => m.branchState({ ...HO, status: 'archived' }, NOW), 'archived')

// ── the instant a page has to re-evaluate at ──────────────────────────────
both('before the campaign, the boundary is its start',
  m => m.nextBranchBoundary([CAMPAIGN], ms('2026-12-21T12:00:00Z')), ms('2026-12-22T00:00:00Z'))
both('during it, the boundary is its end',
  m => m.nextBranchBoundary([CAMPAIGN], NOW), ms('2027-01-05T23:59:59Z'))
both('after it, there is nothing to wait for',
  m => m.nextBranchBoundary([CAMPAIGN], ms('2027-02-01T00:00:00Z')), null)
both('a branch with no period never needs waking for',
  m => m.nextBranchBoundary([HO], NOW), null)
both('a switched-off branch has no boundary',
  m => m.nextBranchBoundary([{ ...CAMPAIGN, status: 'inactive' }], ms('2026-12-21T12:00:00Z')), null)
both('the soonest of several wins',
  m => m.nextBranchBoundary(
    [CAMPAIGN, { ...CAMPAIGN, id: 'b', active_until: '2026-12-31T00:00:00Z' }], NOW),
  ms('2026-12-31T00:00:00Z'))
both('nothing at all is handled', m => m.nextBranchBoundary(null), null)

// ── labels both apps agree on ─────────────────────────────────────────────
t.eq('the two copies label states identically',
  JSON.stringify(pos.BRANCH_STATE_LABEL), JSON.stringify(shop.BRANCH_STATE_LABEL))
t.eq('and list the same statuses',
  pos.BRANCH_STATUSES.join(','), shop.BRANCH_STATUSES.join(','))

// ── closing a branch must not hide what it did ────────────────────────────
// Reports' per-branch breakdown used to be built from `branches.filter(active)`,
// so the moment an owner closed Ho at the end of the campaign, Ho's takings
// vanished from the breakdown -- which reads as if the money had gone. This
// rule lives in the till app only: the shop front has no history screens.
const MAIN = { id: 'main', name: 'McCarthy', status: 'active', is_default: true }
const SHUT = { id: 'ho', name: 'Ho branch', status: 'inactive' }
const names = (rows) => rows.map(b => b.id).join(',')
const sold = (counts) => (b) => counts[b.id] || 0

t.eq('an open branch is on the breakdown with nothing recorded',
  names(pos.branchesForHistory([MAIN, SHUT], sold({}), NOW)), 'main')
t.eq('a closed branch that took money stays on it',
  names(pos.branchesForHistory([MAIN, SHUT], sold({ ho: 2 }), NOW)), 'main,ho')
t.eq('a closed branch that never traded does not',
  names(pos.branchesForHistory([MAIN, SHUT], sold({ ho: 0 }), NOW)), 'main')
t.eq('archiving it does not hide its history either',
  names(pos.branchesForHistory([MAIN, { ...SHUT, status: 'archived' }], sold({ ho: 7 }), NOW)), 'main,ho')
t.eq('a branch whose period has ended keeps its history',
  names(pos.branchesForHistory(
    [MAIN, { ...SHUT, status: 'active', active_until: '2026-12-25T00:00:00Z' }],
    sold({ ho: 1 }), ms('2026-12-26T00:00:00Z'))), 'main,ho')
t.eq('and is dropped once there is nothing left to show',
  names(pos.branchesForHistory(
    [MAIN, { ...SHUT, status: 'active', active_until: '2026-12-25T00:00:00Z' }],
    sold({}), ms('2026-12-26T00:00:00Z'))), 'main')
t.eq('no counter at all keeps only what trades',
  names(pos.branchesForHistory([MAIN, SHUT], null, NOW)), 'main')
t.eq('nothing at all is handled', names(pos.branchesForHistory(null, sold({}), NOW)), '')
