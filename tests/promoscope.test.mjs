import { suite } from './harness.mjs'
import {
  promoStatus, scopeLabel, promoSummary, validateScope, promoPriceMap, nextPromoBoundary,
  SCOPE_ALL, SCOPE_SELECTED,
} from '../src/lib/promoScope.js'

const t = suite('A promotion knows where it runs and whether it is running')

const BRANCHES = [
  { id: 'b1', code: 'ACCRA', name: 'Accra', active: true },
  { id: 'b2', code: 'HO', name: 'Ho', active: true },
]
const NOW = new Date('2026-12-20T12:00:00Z')

// ── status is DERIVED, so a schedule needs no job to fire ─────────────────
t.eq('an inactive promotion is a draft',
  promoStatus({ active: false, startDate: '2026-12-01', endDate: '2026-12-31' }, NOW), 'draft')
t.eq('inside its days it is live',
  promoStatus({ active: true, startDate: '2026-12-01', endDate: '2026-12-31' }, NOW), 'live')
t.eq('before its days it is scheduled',
  promoStatus({ active: true, startDate: '2026-12-25', endDate: '2026-12-31' }, NOW), 'scheduled')
t.eq('after its days it has ended',
  promoStatus({ active: true, startDate: '2026-12-01', endDate: '2026-12-19' }, NOW), 'ended')

// The bug this project has hit before: an end date that stops counting on its
// own last day, so the shop front and the till disagree and every sale of it
// is refused as stale.
t.eq('the end date COUNTS, all of it',
  promoStatus({ active: true, startDate: '2026-12-01', endDate: '2026-12-20' }, NOW), 'live')

// ── an exact instant beats a whole day ────────────────────────────────────
t.eq('an exact start in the future is scheduled',
  promoStatus({ active: true, startsAt: '2026-12-20T18:00:00Z' }, NOW), 'scheduled')
t.eq('an exact start in the past is live',
  promoStatus({ active: true, startsAt: '2026-12-20T06:00:00Z' }, NOW), 'live')
t.eq('an exact end in the past has ended',
  promoStatus({ active: true, startsAt: '2026-12-01T00:00:00Z', endsAt: '2026-12-20T11:00:00Z' }, NOW), 'ended')
t.eq('one minute before its exact end it is still live',
  promoStatus({ active: true, endsAt: '2026-12-20T12:01:00Z' }, NOW), 'live')
t.eq('a Monday promo is scheduled on Sunday night',
  promoStatus({ active: true, startsAt: '2026-12-21T00:00:00Z', endsAt: '2026-12-21T23:59:00Z' }, NOW), 'scheduled')

// A time on the start and none on the end is what the form produces when the
// manager types "from Monday noon until Wednesday". The database applies the
// whole-day end as well, so the screen must too, or it runs the promotion
// forever and every sale after Wednesday is refused as stale.
t.eq('an exact start does not cancel the end DATE',
  promoStatus({ active: true, startDate: '2026-12-18', endDate: '2026-12-19', startsAt: '2026-12-18T12:00:00Z' }, NOW),
  'ended')
t.eq('an exact end does not cancel the start DATE',
  promoStatus({ active: true, startDate: '2026-12-25', endDate: '2026-12-31', endsAt: '2026-12-31T18:00:00Z' }, NOW),
  'scheduled')
t.eq('both windows holding is live',
  promoStatus({ active: true, startDate: '2026-12-18', endDate: '2026-12-21', startsAt: '2026-12-18T12:00:00Z' }, NOW),
  'live')

// ── scope ─────────────────────────────────────────────────────────────────
t.eq('no rows means every branch', scopeLabel([], BRANCHES), 'All branches')
t.eq('null means every branch', scopeLabel(null, BRANCHES), 'All branches')
t.eq('one branch names it', scopeLabel(['b2'], BRANCHES), 'Ho')
t.eq('two branches name both', scopeLabel(['b1', 'b2'], BRANCHES), 'All branches')
t.eq('an unknown id does not invent a branch', scopeLabel(['gone'], BRANCHES), 'All branches')

// Scoping to literally every branch is the same thing as not scoping; say so
// rather than listing them, or the list reads as narrower than it is.
t.eq('selecting all of them reads as all branches',
  scopeLabel(['b1', 'b2'], BRANCHES), 'All branches')

// ── the summary a manager reads before saving ─────────────────────────────
{
  const s = promoSummary({
    name: 'Ho Monday Promo', itemCount: 12, branchIds: ['b2'], branches: BRANCHES,
    startDate: '2026-12-21', startTime: '00:00', endDate: '2026-12-21', endTime: '23:59',
  })
  t.eq('the summary titles itself', s.title, 'Ho Monday Promo')
  t.eq('and reads in one line', s.detail, '12 products · Ho · 2026-12-21 00:00 to 2026-12-21 23:59')
}
t.eq('one product is not "1 products"',
  promoSummary({ name: 'x', itemCount: 1, branchIds: [], branches: BRANCHES }).detail,
  '1 product · All branches · no dates set')
t.eq('an unnamed promotion still summarises',
  promoSummary({ itemCount: 0, branchIds: [], branches: BRANCHES }).title, 'Untitled promotion')

// A half-filled form must not claim a decision the manager has not made. No
// rows means "all branches" for a SAVED promotion; it means "not chosen yet"
// while the form is still open, and those must not look alike.
t.eq('an unchosen scope does not read as all branches',
  promoSummary({ scope: '', itemCount: 3, branchIds: [], branches: BRANCHES }).detail,
  '3 products · Branch not chosen · no dates set')
t.eq('"selected" with nothing picked does not read as all branches',
  promoSummary({ scope: SCOPE_SELECTED, itemCount: 3, branchIds: [], branches: BRANCHES }).detail,
  '3 products · Branch not chosen · no dates set')
t.eq('a chosen all-branches scope reads as all branches',
  promoSummary({ scope: SCOPE_ALL, itemCount: 3, branchIds: [], branches: BRANCHES }).detail,
  '3 products · All branches · no dates set')

// ── scope must be chosen, never guessed ───────────────────────────────────
t.eq('nothing chosen is refused', validateScope({ scope: '', branchIds: [] }),
  'Choose where this promotion should run')
t.eq('"selected" with no branches is refused',
  validateScope({ scope: SCOPE_SELECTED, branchIds: [] }),
  'Pick at least one branch, or choose All branches')
t.eq('"all branches" is a valid choice', validateScope({ scope: SCOPE_ALL, branchIds: [] }), null)
t.eq('"selected" with a branch is valid',
  validateScope({ scope: SCOPE_SELECTED, branchIds: ['b2'] }), null)


// ── the price the till shows ───────────────────────────────────────────────
// One function for every screen in the app, because three of them used to
// work this out separately and disagreed with each other and with the server.
{
  const items = [{ productId: 'a', promoPrice: 70 }]
  const hoOnly = { id: 'p1', name: 'Ho Weekend', active: true, startDate: '2026-12-19', endDate: '2026-12-21', items }
  const scopes = { p1: ['b2'] }
  const mid = new Date('2026-12-20T10:00:00Z')

  t.eq('a Ho promotion prices at the Ho till',
    promoPriceMap([hoOnly], scopes, 'b2', mid).a.price, 70)
  t.eq('and does not price at the Accra till',
    promoPriceMap([hoOnly], scopes, 'b1', mid).a, undefined)
  t.eq('an unscoped promotion prices everywhere',
    promoPriceMap([hoOnly], {}, 'b1', mid).a.price, 70)
  t.eq('an empty scope list means everywhere, not nowhere',
    promoPriceMap([hoOnly], { p1: [] }, 'b1', mid).a.price, 70)
  // Before branches existed no till had one. Narrowing on a branch the till
  // does not know would silently drop every promotion.
  t.eq('a till with no branch is not narrowed',
    promoPriceMap([hoOnly], scopes, null, mid).a.price, 70)
  t.eq('an ended promotion prices nothing',
    promoPriceMap([hoOnly], {}, 'b2', new Date('2026-12-22T10:00:00Z')).a, undefined)
  t.eq('a draft promotion prices nothing',
    promoPriceMap([{ ...hoOnly, active: false }], {}, 'b2', mid).a, undefined)
  t.eq('the cheapest of two promotions wins',
    promoPriceMap([hoOnly, { ...hoOnly, id: 'p2', items: [{ productId: 'a', promoPrice: 55 }] }], {}, 'b2', mid).a.price, 55)
  t.eq('a zero price is not a promotion',
    promoPriceMap([{ ...hoOnly, items: [{ productId: 'a', promoPrice: 0 }] }], {}, 'b2', mid).a, undefined)

  // An exact window, as the admin form writes it when a time of day is given.
  const timed = { ...hoOnly, startsAt: '2026-12-20T12:00:00+00:00', endsAt: '2026-12-20T18:00:00+00:00' }
  t.eq('nothing before the exact start, on its own start day',
    promoPriceMap([timed], {}, 'b2', new Date('2026-12-20T11:59:00Z')).a, undefined)
  t.eq('priced from the exact start',
    promoPriceMap([timed], {}, 'b2', new Date('2026-12-20T12:00:00Z')).a.price, 70)
  t.eq('nothing after the exact end, on its own end day',
    promoPriceMap([timed], {}, 'b2', new Date('2026-12-20T18:01:00Z')).a, undefined)

  // ── the instant the till has to re-evaluate at ──────────────────────────
  const ms = (iso) => Date.parse(iso)
  t.eq('the next boundary is the exact start',
    nextPromoBoundary([timed], ms('2026-12-20T09:00:00Z')), ms('2026-12-20T12:00:00Z'))
  t.eq('then the exact end',
    nextPromoBoundary([timed], ms('2026-12-20T13:00:00Z')), ms('2026-12-20T18:00:00Z'))
  t.eq('a whole-day promo turns over at the midnight after its last day',
    nextPromoBoundary([hoOnly], ms('2026-12-20T13:00:00Z')), ms('2026-12-22T00:00:00Z'))
  t.eq('a draft has no boundary',
    nextPromoBoundary([{ ...timed, active: false }], ms('2026-12-20T09:00:00Z')), null)
  t.eq('nothing left to wait for once it is over',
    nextPromoBoundary([timed], ms('2026-12-20T19:00:00Z')), null)
  t.eq('nothing at all is handled', nextPromoBoundary(null), null)

  // Both windows hold, so the promotion starts at the LATER of its two starts
  // and stops at the EARLIER of its two ends.
  const mixed = { ...hoOnly, startsAt: '2026-12-20T12:00:00+00:00' }  // ends 2026-12-21, whole day
  t.eq('a start time with a whole-day end waits for the day to turn over',
    nextPromoBoundary([mixed], ms('2026-12-20T13:00:00Z')), ms('2026-12-22T00:00:00Z'))
  t.eq('and before noon it waits for the start time',
    nextPromoBoundary([mixed], ms('2026-12-20T09:00:00Z')), ms('2026-12-20T12:00:00Z'))
  t.eq('an exact end earlier than the end day wins',
    nextPromoBoundary([{ ...hoOnly, endsAt: '2026-12-20T18:00:00+00:00' }], ms('2026-12-20T13:00:00Z')),
    ms('2026-12-20T18:00:00Z'))
  t.eq('a start DATE later than the start time wins',
    nextPromoBoundary([{ ...hoOnly, startDate: '2026-12-25', endDate: '2026-12-26', startsAt: '2026-12-20T12:00:00+00:00' }], ms('2026-12-20T13:00:00Z')),
    ms('2026-12-25T00:00:00Z'))
}

// ── what a new promotion is scoped to ─────────────────────────────────────
// The branch switcher pre-answers this: work in Ho, make a promotion, get a Ho
// promotion. The one answer it must never give on its own is "every branch",
// because that runs a Ho campaign in the main branch and gives margin away.
{
  const { newPromoScope } = await import('../src/lib/promoScope.js')
  const open = b => b.status !== 'inactive'
  const BRANCHES = [
    { id: 'main', name: 'McCarthy', status: 'active', is_default: true },
    { id: 'ho', name: 'Ho branch', status: 'active' },
  ]
  const shut = [BRANCHES[0], { ...BRANCHES[1], status: 'inactive' }]

  t.eq('working in Ho scopes a new promotion to Ho',
    JSON.stringify(newPromoScope('ho', BRANCHES, open)),
    JSON.stringify({ scope: 'selected', branchIds: ['ho'] }))
  t.eq('working in the main branch scopes it there',
    JSON.stringify(newPromoScope('main', BRANCHES, open)),
    JSON.stringify({ scope: 'selected', branchIds: ['main'] }))
  t.eq('with no branch chosen the manager still has to choose',
    JSON.stringify(newPromoScope('', BRANCHES, open)),
    JSON.stringify({ scope: '', branchIds: [] }))
  t.eq('a branch that is not trading is not assumed either',
    JSON.stringify(newPromoScope('ho', shut, open)),
    JSON.stringify({ scope: '', branchIds: [] }))
  t.eq('an unknown branch id is not trusted',
    JSON.stringify(newPromoScope('nowhere', BRANCHES, open)),
    JSON.stringify({ scope: '', branchIds: [] }))
  t.eq('and no branches at all is handled',
    JSON.stringify(newPromoScope('ho', null, open)),
    JSON.stringify({ scope: '', branchIds: [] }))
  t.ok('it never defaults to every branch',
    ['ho', 'main', '', 'nowhere', null].every(id =>
      newPromoScope(id, BRANCHES, open).scope !== SCOPE_ALL))
}
