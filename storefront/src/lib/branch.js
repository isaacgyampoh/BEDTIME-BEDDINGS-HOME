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
    const s = String(v || '').trim().toLowerCase()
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

/**
 * How to show it. One line, no flag, no second logo: it is still one shop.
 * The default branch says nothing at all -- a customer in Accra should not be
 * told they are "shopping from Accra" when that is simply the shop.
 */
export function branchLabel(branch, isDefault) {
  if (!branch || isDefault) return ''
  return `Shopping from: ${branch.display_name || branch.name}`
}
