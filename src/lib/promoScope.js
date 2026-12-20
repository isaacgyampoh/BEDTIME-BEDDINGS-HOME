/**
 * What a promotion's scope and status actually mean.
 *
 * Kept out of the page so the rules can be tested, and so the shop front, the
 * till and the admin screen cannot drift into disagreeing about whether a
 * promotion is running.
 *
 * SCOPE
 *
 * promo_branches holds the narrowing. NO ROWS MEANS EVERY BRANCH -- that
 * direction is deliberate: every promotion written before branches existed
 * keeps working untouched, and the failure mode of forgetting is "applies
 * everywhere", which is the status quo, rather than "silently applies
 * nowhere".
 *
 * The form still makes the manager choose, because the safe default for a NEW
 * promotion is not the safe default for an old one. Someone setting up a Ho
 * campaign should never discover it ran in Accra because a field defaulted.
 */

export const SCOPE_ALL = 'all'
export const SCOPE_SELECTED = 'selected'

/**
 * Status, derived rather than stored.
 *
 * Deriving it is what makes a scheduled promotion start and an expired one
 * stop without anything having to run at that moment. A stored status needs a
 * job, and a job that does not run on time is a promotion that does not stop.
 */
export function promoStatus(promo, now = new Date()) {
  if (!promo) return 'draft'
  if (promo.active === false) return 'draft'

  const t = now.getTime()
  const startsAt = promo.startsAt ? Date.parse(promo.startsAt) : null
  const endsAt = promo.endsAt ? Date.parse(promo.endsAt) : null
  // Ghana is UTC+0 all year, so the ISO date IS the local trading day and no
  // conversion is needed.
  const day = isoDay(now)

  // BOTH windows have to hold, which is exactly what product_effective_price
  // does in the database: `starts_at IS NULL OR starts_at <= now()` AND the
  // whole-day bounds, each side independent. A missing bound is unbounded.
  //
  // Making the exact instant REPLACE the day instead was wrong in the one case
  // the form allows: a time on the start and none on the end. The server then
  // stopped the promotion at the end of its last day while the screen ran it
  // forever, and every sale after that was refused as stale.
  //
  // The END DATE COUNTS, all of it -- the bug this project has hit before was
  // treating end_date as exclusive and stopping a promotion at midnight on its
  // own last day.
  if (endsAt && t > endsAt) return 'ended'
  if (promo.endDate && promo.endDate < day) return 'ended'
  if (startsAt && t < startsAt) return 'scheduled'
  if (promo.startDate && promo.startDate > day) return 'scheduled'
  return 'live'
}

function isoDay(d) {
  return new Date(d).toISOString().slice(0, 10)
}

export const STATUS_LABEL = {
  draft: 'Draft',
  scheduled: 'Scheduled',
  live: 'Live',
  ended: 'Ended',
}

/** How a scope reads in a list, in as few words as carry the meaning. */
export function scopeLabel(branchIds, branches) {
  const ids = Array.isArray(branchIds) ? branchIds.filter(Boolean) : []
  if (!ids.length) return 'All branches'
  const names = ids
    .map(id => (branches || []).find(b => b.id === id))
    .filter(Boolean)
    .map(b => b.name)
  if (!names.length) return 'All branches'
  // Scoped to every branch there is: say what it means, not how it is stored.
  const active = (branches || []).filter(b => b.active !== false)
  if (active.length && names.length >= active.length) return 'All branches'
  return names.join(', ')
}

/**
 * The line a manager reads before saving.
 *
 * Deliberately a sentence rather than a table: the question it answers is
 * "is this the promotion I meant?", and that is read in one glance or not at
 * all.
 */
export function promoSummary({ scope, name, itemCount, branchIds, branches, startDate, endDate, startTime, endTime }) {
  const when = (d, t) => {
    if (!d) return null
    return t ? `${d} ${t}` : d
  }
  const from = when(startDate, startTime)
  const to = when(endDate, endTime)

  const parts = []
  parts.push(`${itemCount || 0} product${itemCount === 1 ? '' : 's'}`)
  // While the form is still open the scope can be unchosen, and the summary
  // must not read "All branches" for a decision nobody has made yet.
  parts.push(scope !== undefined && validateScope({ scope, branchIds })
    ? 'Branch not chosen'
    : scopeLabel(branchIds, branches))
  if (from && to) parts.push(`${from} to ${to}`)
  else if (from) parts.push(`from ${from}`)
  else if (to) parts.push(`until ${to}`)
  else parts.push('no dates set')

  return { title: (name || '').trim() || 'Untitled promotion', detail: parts.join(' · ') }
}

/**
 * What stops a promotion being saved.
 *
 * Scope is required on purpose. The brief this implements asks that nobody
 * can create a Ho promotion and have it appear in Accra because a field was
 * left alone, and the only way to guarantee that is to refuse to guess.
 */
export function validateScope({ scope, branchIds }) {
  if (scope !== SCOPE_ALL && scope !== SCOPE_SELECTED) {
    return 'Choose where this promotion should run'
  }
  if (scope === SCOPE_SELECTED && !(branchIds || []).length) {
    return 'Pick at least one branch, or choose All branches'
  }
  return null
}

/**
 * The price every screen in the till should show.
 *
 * One function, because three screens used to work this out for themselves
 * (POS.jsx, Catalog.jsx and the shop front) and each had a slightly different
 * idea of when a promotion was running. A till that disagrees with the server
 * does not show a wrong price for long: record_sale reprices and refuses the
 * sale, and the cashier is left reading "prices have changed" with a queue
 * waiting.
 *
 * `scopes` maps a promo id to the branch ids it is narrowed to; no entry, or an
 * empty one, means every branch. `branchId` is the branch this till sells from
 * -- when it is unknown, nothing is narrowed, which is the behaviour the app
 * had before branches existed.
 */
export function promoPriceMap(promos, scopes, branchId, now = new Date()) {
  const map = {}
  for (const p of promos || []) {
    if (promoStatus(p, now) !== 'live') continue
    if (branchId) {
      const only = (scopes || {})[p.id]
      if (only && only.length && !only.includes(branchId)) continue
    }
    for (const it of p.items || []) {
      const pid = it?.productId || it?.product_id || it?.id
      const pr = Number(it?.promoPrice ?? it?.promo_price ?? it?.price ?? 0)
      if (pid && pr > 0 && (!map[pid] || pr < map[pid].price)) map[pid] = { price: pr, name: p.name }
    }
  }
  return map
}

/**
 * The next instant any of these promotions starts or stops.
 *
 * The till holds its catalogue between polls, and at a promotion's start time
 * nothing is written to the database -- so there is no revision to notice and
 * nothing to sync. The boundary is already known from the rows in hand.
 * Mirrors nextBoundary() in the shop front, on the camelCase rows the till
 * keeps.
 */
export function nextPromoBoundary(promos, now = Date.now()) {
  let soonest = null
  const consider = (t) => {
    if (Number.isFinite(t) && t > now && (soonest === null || t < soonest)) soonest = t
  }
  // The EFFECTIVE bound on each side, because both windows have to hold: the
  // promotion starts at the later of its two starts and stops at the earlier
  // of its two ends. Taking only the exact instant would miss a boundary when
  // the two disagree; taking both unconditionally would wake the page at a
  // midnight that changes nothing.
  //
  // Ghana keeps UTC+0 all year, so midnight UTC is midnight in Accra. The last
  // day counts in full, so a whole-day promo ends at the midnight that begins
  // the following day.
  const dayStart = (d) => (d ? Date.parse(`${String(d).slice(0, 10)}T00:00:00Z`) : NaN)
  const dayEnd = (d) => (d ? dayStart(d) + 86400000 : NaN)
  const later = (a, b) => (Number.isFinite(a) && Number.isFinite(b) ? Math.max(a, b) : (Number.isFinite(a) ? a : b))
  const earlier = (a, b) => (Number.isFinite(a) && Number.isFinite(b) ? Math.min(a, b) : (Number.isFinite(a) ? a : b))

  for (const p of promos || []) {
    if (!p || p.active === false) continue
    consider(later(p.startsAt ? Date.parse(p.startsAt) : NaN, dayStart(p.startDate)))
    consider(earlier(p.endsAt ? Date.parse(p.endsAt) : NaN, dayEnd(p.endDate)))
  }
  return soonest
}

/**
 * What a NEW promotion should be scoped to, given the branch being worked in.
 *
 * Switch to Ho, make a promotion, and it is a Ho promotion -- that is the
 * whole point of the branch switcher. But the one thing this must never
 * default to is every branch: that is how a Ho campaign quietly runs in the
 * main branch and gives margin away there. So with no branch selected, or one
 * that is not trading, it returns an EMPTY scope that the manager has to
 * answer for themselves.
 *
 * Returns { scope, branchIds } ready to spread into the form.
 */
export function newPromoScope(branchId, branches, isOpen) {
  const open = typeof isOpen === 'function' ? isOpen : () => true
  const here = (branches || []).find(b => b && b.id === branchId && open(b))
  return here
    ? { scope: SCOPE_SELECTED, branchIds: [here.id] }
    : { scope: '', branchIds: [] }
}
