/**
 * Which branch a customer is shopping from.
 *
 * A campaign link is the whole reason this exists: someone opens the Ho link,
 * buys, and the order has to be a Ho order even though it is packed in Accra.
 *
 * WHAT DECIDES IT
 *
 * In order: an explicit ?branch= in the query, the first path segment (the
 * campaign URL, /ho), what was remembered from earlier in the visit, and
 * finally the default branch. The URL wins over memory so a Ho link always
 * opens Ho even for someone who browsed Accra yesterday; memory then carries
 * it through the rest of the visit.
 *
 * WHAT IT IS NOT
 *
 * Never the delivery address. Someone can live in Kumasi and buy through the
 * Ho campaign, and where the parcel goes says nothing about which campaign
 * earned the sale.
 *
 * WHAT IT IS WORTH
 *
 * Nothing on its own. The value here is a REQUEST: the server resolves it
 * with resolve_branch() and decides whether that branch is real and active,
 * and all pricing is computed there. Editing this in a browser changes which
 * branch is asked for, not what anything costs.
 *
 * The slug is kept, not the id -- it is what appears in the URL, it is stable
 * and readable, and it means nothing here has to know an id to work.
 */

const KEY = 'shop-branch'

/**
 * Campaign slugs that a branch used to answer to.
 *
 * The main branch has been /accra and then /makati, and is now /mccarthy --
 * the spelling the shop's own footer and map have always used, and the one
 * customers write in their delivery addresses. Every link printed, pasted or
 * shared under an older slug has to keep landing on the same branch. Falling
 * through to "whatever this browser remembered" would put someone who browsed
 * Ho yesterday into Ho on a main-branch link, which is the one thing a
 * campaign link exists to prevent.
 *
 * Only the client needs this. On the server resolve_branch() already falls back
 * to the default branch, which is this same one.
 */
const LEGACY = { accra: 'mccarthy', makati: 'mccarthy' }

/** Slugs that are never a branch, so /checkout is not read as a campaign. */
const RESERVED = new Set([
  'shop', 'cart', 'checkout', 'track', 'pay', 'order', 'orders',
  'product', 'products', 'about', 'contact', 'catalog', 'assets', 'index.html',
])

/**
 * Pick the branch for this page load.
 *
 * @param {object}   loc       { search, pathname } — window.location, or a stub
 * @param {string[]} slugs     the slugs the server says exist and are active
 * @param {string}   fallback  the default branch's slug
 * @param {string|null} stored what a previous page remembered
 */
export function pickBranch(loc, slugs, fallback, stored) {
  const known = new Set((slugs || []).map((s) => String(s).toLowerCase()))
  const ok = (v) => {
    let s = String(v || '').trim().toLowerCase()
    if (s && !known.has(s) && LEGACY[s]) s = LEGACY[s]
    return s && known.has(s) ? s : null
  }

  // 1. An explicit campaign parameter, which is the least ambiguous thing a
  //    link can carry and survives being pasted anywhere.
  let q = null
  try {
    q = new URLSearchParams(loc?.search || '').get('branch')
  } catch { q = null }
  if (ok(q)) return ok(q)

  // 2. The campaign URL itself: /ho
  const seg = String(loc?.pathname || '/').split('/').filter(Boolean)[0]
  if (seg && !RESERVED.has(seg.toLowerCase()) && ok(seg)) return ok(seg)

  // 3. What this visit already decided.
  if (ok(stored)) return ok(stored)

  // 4. The shop's default.
  return ok(fallback) || (fallback ? String(fallback).toLowerCase() : null)
}

export function readStoredBranch() {
  try { return localStorage.getItem(KEY) } catch { return null }
}

export function storeBranch(slug) {
  try {
    if (slug) localStorage.setItem(KEY, String(slug))
    else localStorage.removeItem(KEY)
  } catch { /* private browsing; the URL still decides each load */ }
}

/* ──────────────────────────────────────────────────────────────────────────
 * BRANCH LIFECYCLE
 *
 * The shop front keeps its own copy of these rules, because it is a separate
 * build. tests/branchlifecycle.test.mjs runs both copies over the same table
 * of cases and fails if they ever disagree -- which is how the last pair of
 * duplicated modules was caught after one was fixed and the other was not.
 * ────────────────────────────────────────────────────────────────────────── */

export const BRANCH_STATUSES = ['draft', 'active', 'inactive', 'archived']

export const BRANCH_STATUS_LABEL = {
  draft: 'Draft',
  active: 'Active',
  inactive: 'Inactive',
  archived: 'Archived',
}

/** The stored lifecycle status, defaulting from the older boolean. */
export function branchStatus(branch) {
  if (!branch) return 'inactive'
  if (branch.status && BRANCH_STATUSES.includes(branch.status)) return branch.status
  return branch.active === false ? 'inactive' : 'active'
}

/** Is it trading at this instant? Status AND operating period. */
export function branchIsOpen(branch, now = Date.now()) {
  if (branchStatus(branch) !== 'active') return false
  const from = branch.active_from ? Date.parse(branch.active_from) : NaN
  const until = branch.active_until ? Date.parse(branch.active_until) : NaN
  if (Number.isFinite(from) && now < from) return false
  if (Number.isFinite(until) && now > until) return false
  return true
}

/**
 * What to tell a manager looking at the list.
 *
 * "Active" on a branch whose period ended last week is a lie that costs a
 * morning of wondering why the till will not sell.
 */
export function branchState(branch, now = Date.now()) {
  const status = branchStatus(branch)
  if (status !== 'active') return status
  const from = branch.active_from ? Date.parse(branch.active_from) : NaN
  const until = branch.active_until ? Date.parse(branch.active_until) : NaN
  if (Number.isFinite(until) && now > until) return 'ended'
  if (Number.isFinite(from) && now < from) return 'scheduled'
  return 'open'
}

export const BRANCH_STATE_LABEL = {
  open: 'Active',
  scheduled: 'Scheduled',
  ended: 'Period ended',
  inactive: 'Inactive',
  draft: 'Draft',
  archived: 'Archived',
}

/**
 * The next instant any branch opens or closes on its own.
 *
 * Nothing is written to the database when an operating period ends, so there
 * is no revision to notice and no event to receive. The boundary is already
 * known from the rows in hand, and a page or a till can simply wait for it.
 * Returns a millisecond timestamp, or null when nothing changes from here on.
 */
export function nextBranchBoundary(branches, now = Date.now()) {
  let soonest = null
  const consider = (t) => {
    if (Number.isFinite(t) && t > now && (soonest === null || t < soonest)) soonest = t
  }
  for (const b of branches || []) {
    if (!b || branchStatus(b) !== 'active') continue
    if (b.active_from) consider(Date.parse(b.active_from))
    if (b.active_until) consider(Date.parse(b.active_until))
  }
  return soonest
}
