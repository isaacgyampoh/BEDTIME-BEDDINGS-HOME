/**
 * Whether a branch is trading, and when that next changes.
 *
 * A branch is not a switch. Ho opens for a campaign, closes when it ends, and
 * may reopen or become permanent -- and "closed" must never mean "deleted".
 * Its sales, orders, receipts, promotions and reporting all stay exactly where
 * they are, and reopening is one click.
 *
 *   draft      set up, never traded
 *   active     trading, subject to its operating period
 *   inactive   temporarily closed, everything kept
 *   archived   closed for good, everything kept
 *
 * On top of the status sits an OPTIONAL operating period. An active branch
 * outside its period is not trading, and nothing has to run at the closing
 * instant to make that true -- the window is read at the moment the question
 * is asked. branch_is_open() in the database says the same thing, and it is
 * the one that decides: this is what the screens show, not what they charge.
 *
 * A row from before the lifecycle existed has no status, only `active`. That
 * reads as active/inactive, so nothing has to be backfilled to be correct.
 */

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
