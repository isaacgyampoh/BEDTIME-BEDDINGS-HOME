/**
 * Which branch the management screens are working in, and what belongs to it.
 *
 * Ho and the main branch are separate operating branches. A product belongs to
 * one of them and carries that branch's own stock, so "Ho's products" is a
 * real question with a real answer -- and when Ho has none, the answer is
 * none. There is deliberately NO rule anywhere that reads "if this branch has
 * nothing, show the main branch's": an empty branch is a valid state and the
 * screens say so in words.
 *
 * The one thing that does resolve is WHICH branch, not WHAT it owns. A till
 * that has never been told which counter it is falls back to the default
 * branch, because a till has to be somewhere. That is branch resolution, and
 * it is the opposite of a catalogue fallback.
 */

/** The branch being worked in: what was chosen, else the default branch. */
export function currentBranchId(tillBranchId, branches) {
  if (tillBranchId) return tillBranchId
  const def = (branches || []).find(b => b && b.is_default)
  return def ? def.id : ''
}

/**
 * The rows this branch owns. Never a fallback: an unknown branch owns nothing,
 * which is how a half-loaded screen stays honest instead of briefly showing
 * another branch's catalogue.
 */
export function ownedBy(rows, branchId, key = 'branchId') {
  if (!Array.isArray(rows)) return []
  if (!branchId) return []
  return rows.filter(r => r && r[key] === branchId)
}

/**
 * Bundles this branch can actually sell.
 *
 * A bundle is a basket of products. If the branch does not stock every one of
 * them it cannot sell the bundle, and offering it would be a promise the till
 * cannot keep at the counter.
 */
export function sellableBundles(bundles, products) {
  if (!Array.isArray(bundles)) return []
  const have = new Set((products || []).map(p => p && p.id))
  return bundles.filter(b => {
    const items = Array.isArray(b?.products) ? b.products : []
    return items.length > 0 && items.every(i => have.has(i && i.productId))
  })
}
