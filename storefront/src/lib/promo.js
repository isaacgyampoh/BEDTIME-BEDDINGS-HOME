/**
 * Which products are in a live promotion, and in what order to show them.
 *
 * The source of truth is the `promos` table the shop edits in the admin app:
 * a name, a start and end date, an active flag, and the list of products with
 * their promotional price. Nothing here is hardcoded, so the next campaign is
 * set up in the admin screen and appears on the site by itself.
 *
 * Dates are plain YYYY-MM-DD strings compared as strings, and BOTH ends count
 * — the same rule the till (src/pages/POS.jsx) and the admin promo list use.
 * The site used to do `new Date(end_date) < now`, which dropped a promo at
 * midnight ON its last day while the counter was still selling it. Ghana keeps
 * UTC+0 all year, so the ISO date is already the local trading day.
 */

/** Today in Ghana, as the YYYY-MM-DD the promo dates are written in. */
export const todayISO = () => new Date().toISOString().slice(0, 10)

/** Whole-percent saving, or 0 when there is nothing real to claim. */
export function discountPct(original, promoPrice) {
  const o = Number(original), p = Number(promoPrice)
  if (!(o > 0) || !(p > 0) || p >= o) return 0
  return Math.round((1 - p / o) * 100)
}

/**
 * Is this promo row running right now?
 *
 * Two kinds of window exist, and the exact one wins where it is set:
 *
 *   starts_at / ends_at  an instant, written by the admin form when the
 *                        manager gives a time of day ("Monday 12:00").
 *   start_date/end_date  a whole trading day, both ends counting.
 *
 * The exact pair MUST be honoured here, because public_order_create on the
 * server honours it. When the shop front ignored it, a promotion scheduled for
 * noon was priced from midnight, the customer saw 70 and the server charged
 * 100 — and refused the order with "prices have changed", which is correct and
 * unreadable next to a label still saying 70.
 */
export function isLive(promo, today = todayISO(), now = Date.now()) {
  if (!promo || promo.active === false) return false

  // BOTH windows have to hold, each side independent — exactly what
  // product_effective_price does in the database. A missing bound is
  // unbounded. (Letting the instant REPLACE the day was wrong for the one
  // case the admin form allows: a time on the start and none on the end. The
  // server then stopped at the end of the last day while the page ran on.)
  const startsAt = promo.starts_at ? Date.parse(promo.starts_at) : NaN
  const endsAt = promo.ends_at ? Date.parse(promo.ends_at) : NaN
  const from = (promo.start_date || '').slice(0, 10)
  const to = (promo.end_date || '').slice(0, 10)

  if (Number.isFinite(endsAt) && now > endsAt) return false
  if (to && to < today) return false          // finished — the last day counts
  if (Number.isFinite(startsAt) && now < startsAt) return false
  if (from && from > today) return false      // not started
  return true
}

/**
 * The next instant at which any of these promotions starts or stops.
 *
 * This is what makes a scheduled promotion begin and an expired one end on an
 * open tab with NOTHING WRITTEN TO THE DATABASE. Waiting for a revision to
 * change cannot work: at a promotion's start time no row changes, so there is
 * no revision to notice. The boundary is already known from the rows in hand,
 * so the page can simply wait for it.
 *
 * Returns a millisecond timestamp, or null when nothing changes from here on.
 */
export function nextBoundary(rows, now = Date.now()) {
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

  for (const p of rows || []) {
    if (!p || p.active === false) continue
    consider(later(p.starts_at ? Date.parse(p.starts_at) : NaN, dayStart(p.start_date)))
    consider(earlier(p.ends_at ? Date.parse(p.ends_at) : NaN, dayEnd(p.end_date)))
  }
  return soonest
}

/**
 * How long to wait for that boundary, in milliseconds a timer will accept.
 *
 * setTimeout keeps its delay in a 32-bit int: anything over about 24.8 days
 * overflows and fires IMMEDIATELY, in a loop. Capping means a distant boundary
 * costs one harmless extra wake-up instead of a spin.
 */
export const MAX_TIMEOUT = 0x7fffffff
export function boundaryDelay(at, now = Date.now()) {
  if (at === null || at === undefined || !Number.isFinite(at)) return null
  // A whole second of slack, so the timer never fires a millisecond early and
  // re-reads the same state it already had.
  return Math.min(Math.max(at - now + 1000, 1000), MAX_TIMEOUT)
}

/**
 * Live promos and the product -> { price, name } map they produce.
 * A product in more than one live promo gets the cheapest price.
 */
export function buildPromoMap(rows, today = todayISO(), now = Date.now()) {
  const map = {}, active = []
  for (const p of rows || []) {
    if (!isLive(p, today, now)) continue
    let items
    try { items = typeof p.items === 'string' ? JSON.parse(p.items) : p.items }
    catch { continue }
    if (!Array.isArray(items)) continue
    active.push(p)
    for (const it of items) {
      const pid = it?.productId || it?.product_id || it?.id
      const pp = Number(it?.promoPrice ?? it?.promo_price ?? it?.price ?? 0)
      if (pid && pp > 0 && (!map[pid] || pp < map[pid].price)) map[pid] = { price: pp, name: p.name }
    }
  }
  return { map, active }
}

/** Heading for the promo section, taken from what the shop called the promo. */
export function promoHeading(promos) {
  const names = [...new Set((promos || []).map(p => (p?.name || '').trim()).filter(Boolean))]
  if (names.length !== 1) return 'Deals'
  return /\b(deals?|offers?|sale)\b/i.test(names[0]) ? names[0] : `${names[0]} Deals`
}

/**
 * The moment the countdown should reach zero: the END of the last day, not its
 * midnight start, because the last day is a trading day like any other.
 *
 * The offset is written out. Without it `new Date()` reads the string in the
 * viewer's own timezone, so a customer in London saw the sale end an hour early
 * and one in New York saw five hours that were not there. The shop trades in
 * Ghana, which is UTC+0 all year, so that is the clock the countdown runs on
 * wherever it is being watched from.
 */
export function promoEndsAt(promos) {
  const ends = (promos || [])
    // An exact end instant is what the server will enforce, so it is what the
    // countdown must show. Falling back to the whole-day end told a customer
    // a promotion ending at 18:00 had until midnight.
    .map(p => p?.ends_at
      ? new Date(p.ends_at).toISOString()
      : (p?.end_date ? `${String(p.end_date).slice(0, 10)}T23:59:59.000Z` : ''))
    .map(x => x.replace(/\.\d{3}Z$/, 'Z'))
    .filter(Boolean)
    .sort()
  if (!ends.length) return null
  const last = ends[ends.length - 1]
  // Keep the shape the countdown has always been given: an explicit offset, so
  // it is never read in the viewer's own timezone.
  return last.replace(/Z$/, '+00:00')
}

/**
 * What the promotion is worth, for the line under the heading.
 *
 * `count` is how many products are in it, `maxPct` the biggest saving, and
 * `totalSaved` what a shopper would keep by taking one of each — the figure
 * that makes "12 items" mean something.
 */
export function promoSavings(products, map) {
  let count = 0, maxPct = 0, totalSaved = 0
  for (const p of products || []) {
    const promo = map?.[p.id]
    if (!promo) continue
    const was = Number(p.price), now = Number(promo.price)
    count++
    maxPct = Math.max(maxPct, discountPct(was, now))
    if (was > now) totalSaved += was - now
  }
  return { count, maxPct, totalSaved: Math.round(totalSaved * 100) / 100 }
}

/**
 * Has the promotion finished while the page sat open?
 *
 * A tab left open overnight keeps rendering yesterday's prices, because the
 * promos are read once on load. The customer adds a 300-cedi duvet, and
 * public_order_create reprices it at 450 and refuses the order with "prices
 * have changed" — correct, and baffling to someone looking at a 300 label.
 * The countdown already knows the moment it ends; this is what it reports.
 */
export function isPromoOver(endsAt, now = Date.now()) {
  if (!endsAt) return false
  const t = new Date(endsAt).getTime()
  return Number.isFinite(t) && t <= now
}

/** Only the products in a live promo, in the order the section shows them. */
export function promoIds(products, map) {
  return new Set((products || []).filter(p => map?.[p.id]).map(p => p.id))
}

/** Only the products in a live promo, biggest saving first. */
export function promoFirst(products, map) {
  return (products || [])
    .filter(p => map[p.id])
    .sort((a, b) => discountPct(b.price, map[b.id].price) - discountPct(a.price, map[a.id].price))
}

/**
 * Re-order a list so promotional products lead, biggest saving first, with
 * everything else keeping the order it already had. Which products are in the
 * list is not changed — a category filter or a search still decides that.
 */
export function orderPromoFirst(products, map) {
  const saving = (p) => map[p.id] ? Math.max(discountPct(p.price, map[p.id].price), 1) : 0
  return (products || [])
    .map((p, i) => ({ p, i, s: saving(p) }))
    .sort((a, b) => (b.s - a.s) || (a.i - b.i))
    .map(x => x.p)
}
