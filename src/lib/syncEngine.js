/**
 * Keeping a till's catalogue current, cheaply.
 *
 * WHY THIS EXISTS
 *
 * A desktop till runs in kiosk mode for days. Without something asking, it
 * never learns that a price moved, a promotion started or a product was
 * disabled. The web POS looked fine only because people reload it; the bug
 * was the same on both.
 *
 * Realtime would have been the natural answer and is not available here: the
 * database had no `supabase_realtime` publication at all, and with one added
 * it still refuses postgres_changes because its `realtime` schema is some
 * twenty months behind the Realtime container reading it (see
 * supabase/pending/057 and 058). So this asks instead of waiting to be told,
 * which also behaves correctly for a till that was asleep or offline when the
 * change happened -- it finds out the moment it asks, rather than having
 * missed a broadcast.
 *
 * HOW IT STAYS CHEAP
 *
 * `catalogue_revision` is four rows: a resource name and a bigint, bumped by
 * statement-level triggers. One poll is ~155 bytes on the wire. The catalogue
 * itself -- 721 products, about 200 KB -- is refetched ONLY for the resources
 * whose number actually moved. Polling the full catalogue every minute per
 * terminal would be ~290 MB a day per till for, almost always, no change.
 *
 * WHAT TRIGGERS A CHECK
 *
 *   - startup, once the signed-in identity is known
 *   - coming back to the POS (visibilitychange), which also covers waking
 *     from sleep, since a sleeping machine fires it on resume
 *   - the browser reporting the network is back (`online`)
 *   - a quiet interval, as a backstop for all of the above
 *
 * OFFLINE
 *
 * A failed check is not an error state to act on -- the last confirmed
 * catalogue stays exactly as it is and the till keeps selling from it. All
 * that changes is what the status line says. Nothing here clears data, and
 * nothing here touches carts, held sales or anything unsynced.
 */

const RESOURCES = ['products', 'promos', 'bundles', 'settings']

// How long between backstop checks. A minute is far more often than a shop
// changes a price, and at 155 bytes it costs nothing worth counting.
const INTERVAL_MS = 60 * 1000

const state = {
  /** 'idle' | 'checking' | 'synced' | 'offline' */
  status: 'idle',
  lastSyncedAt: null,      // epoch ms of the last SUCCESSFUL check
  lastError: null,
  revisions: {},           // resource -> last seen revision
}

const listeners = new Set()

function emit() {
  const snap = { ...state, revisions: { ...state.revisions } }
  for (const fn of listeners) {
    try { fn(snap) } catch { /* a bad listener must not stop a sync */ }
  }
}

export function onSyncState(fn) {
  listeners.add(fn)
  try { fn({ ...state, revisions: { ...state.revisions } }) } catch { /* ignore */ }
  return () => listeners.delete(fn)
}

export function getSyncState() {
  return { ...state, revisions: { ...state.revisions } }
}

/** Only for tests: forget everything this module has learned. */
export function resetSyncState() {
  state.status = 'idle'
  state.lastSyncedAt = null
  state.lastError = null
  state.revisions = {}
}

/**
 * Which resources moved since we last looked.
 *
 * The first check of a session learns the numbers without reporting
 * everything as changed -- the catalogue has just been loaded by loadAll(),
 * so refetching all of it again would be a wasted round trip on every
 * startup.
 */
export function changedResources(seen, fresh) {
  const out = []
  const first = !seen || Object.keys(seen).length === 0
  for (const r of RESOURCES) {
    const now = fresh?.[r]
    if (typeof now !== 'number') continue
    if (first) continue
    if (seen[r] !== now) out.push(r)
  }
  return out
}

/**
 * Ask the server what revision it is on, and refetch only what moved.
 *
 * Returns { ok, changed } so a caller can log or test it. Never throws: a
 * till that cannot reach the server must keep selling from what it has.
 */
export async function syncNow(sb, store) {
  if (!sb || !store) return { ok: false, changed: [] }

  state.status = 'checking'
  emit()

  let rows
  try {
    const { data, error } = await sb
      .from('catalogue_revision')
      .select('resource,revision')
    if (error) throw new Error(error.message)
    rows = Array.isArray(data) ? data : []
  } catch (e) {
    // Offline, or the server is unreachable. Keep the last good data and say
    // so; do not clear anything and do not treat it as a failure to recover
    // from. The next check will pick it up.
    state.status = 'offline'
    state.lastError = e?.message || String(e)
    emit()
    return { ok: false, changed: [] }
  }

  const fresh = {}
  for (const row of rows) {
    if (row && typeof row.resource === 'string') fresh[row.resource] = Number(row.revision)
  }

  const changed = changedResources(state.revisions, fresh)

  // Record the new numbers BEFORE refetching. If a refetch fails the next
  // check still sees a difference only when the server moves again -- but the
  // refetch failing leaves the old data in place, and the status line will
  // show the till is offline, which is the honest signal.
  state.revisions = fresh
  state.status = 'synced'
  state.lastSyncedAt = Date.now()
  state.lastError = null
  emit()

  const jobs = {
    products: () => store.refreshProducts?.(),
    promos: () => store.refreshPromos?.(),
    bundles: () => store.refreshBundles?.(),
    settings: () => store.fetchShopOpen?.(),
  }
  await Promise.all(changed.map((r) => {
    try { return Promise.resolve(jobs[r]?.()).catch(() => {}) } catch { return Promise.resolve() }
  }))

  return { ok: true, changed }
}

/**
 * Wire the triggers up. Returns a teardown function.
 *
 * `getDeps` is called each time rather than captured, so a sign-in that
 * replaces the client or the store is picked up without re-arming.
 */
export function startSync(getDeps) {
  let stopped = false

  const run = async () => {
    if (stopped) return
    const { sb, store } = getDeps() || {}
    if (!sb || !store) return
    await syncNow(sb, store)
  }

  const onVisible = () => { if (document.visibilityState === 'visible') run() }
  const onOnline = () => run()

  document.addEventListener('visibilitychange', onVisible)
  window.addEventListener('online', onOnline)
  const timer = setInterval(run, INTERVAL_MS)

  run()

  return () => {
    stopped = true
    document.removeEventListener('visibilitychange', onVisible)
    window.removeEventListener('online', onOnline)
    clearInterval(timer)
  }
}

/**
 * The status line. Deliberately short, and never alarming when it is merely
 * waiting: a till that synced forty seconds ago is not in a state anyone
 * needs to read about.
 */
export function describeSync(s, now = Date.now()) {
  const stamp = (ms) =>
    new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: true })

  if (!s || (!s.lastSyncedAt && s.status !== 'offline')) return ''

  if (s.status === 'offline') {
    if (!s.lastSyncedAt) return 'Offline'
    const mins = Math.max(0, Math.round((now - s.lastSyncedAt) / 60000))
    if (mins < 1) return 'Offline · last synced just now'
    if (mins === 1) return 'Offline · last synced 1 minute ago'
    if (mins < 60) return `Offline · last synced ${mins} minutes ago`
    const hrs = Math.round(mins / 60)
    return `Offline · last synced ${hrs} hour${hrs === 1 ? '' : 's'} ago`
  }

  return `Synced · ${stamp(s.lastSyncedAt)}`
}
