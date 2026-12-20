import { suite } from './harness.mjs'
import { pickBranch } from '../storefront/src/lib/branch.js'

const t = suite('A campaign link decides which branch a customer is shopping from')

const SLUGS = ['mccarthy', 'ho']
const D = 'mccarthy'
const at = (pathname, search = '') => ({ pathname, search })

// ── the campaign URL ───────────────────────────────────────────────────────
t.eq('the /ho link opens Ho', pickBranch(at('/ho'), SLUGS, D, null), 'ho')
t.eq('a deeper Ho path still opens Ho', pickBranch(at('/ho/shop'), SLUGS, D, null), 'ho')
t.eq('?branch=ho opens Ho', pickBranch(at('/', '?branch=ho'), SLUGS, D, null), 'ho')
t.eq('case does not matter', pickBranch(at('/HO'), SLUGS, D, null), 'ho')
t.eq('the plain site is the default', pickBranch(at('/'), SLUGS, D, null), 'mccarthy')

// ── the ordinary pages are not campaigns ──────────────────────────────────
for (const p of ['/checkout', '/cart', '/shop', '/track', '/pay/abc']) {
  t.eq(`${p} is not read as a branch`, pickBranch(at(p), SLUGS, D, null), 'mccarthy')
}

// ── an unknown branch never takes effect ──────────────────────────────────
t.eq('an unknown slug falls back to the default',
  pickBranch(at('/kumasi'), SLUGS, D, null), 'mccarthy')
t.eq('a branch the server did not list is ignored',
  pickBranch(at('/', '?branch=ho'), ['accra'], D, null), 'mccarthy')
t.eq('an injected value is ignored',
  pickBranch(at('/', '?branch=%3Cscript%3Eho'), SLUGS, D, null), 'mccarthy')

// ── it survives the visit ─────────────────────────────────────────────────
t.eq('a remembered branch carries to the next page',
  pickBranch(at('/checkout'), SLUGS, D, 'ho'), 'ho')
t.eq('and through a payment redirect back to the root',
  pickBranch(at('/'), SLUGS, D, 'ho'), 'ho')

// ── but a link always wins over memory ────────────────────────────────────
t.eq('an Accra link overrides a remembered Ho',
  pickBranch(at('/accra'), SLUGS, D, 'ho'), 'mccarthy')
t.eq('a Ho link overrides a remembered Accra',
  pickBranch(at('/ho'), SLUGS, D, 'mccarthy'), 'ho')
t.eq('the query beats the path',
  pickBranch(at('/ho', '?branch=accra'), SLUGS, D, 'ho'), 'mccarthy')

// ── nothing blows up on nonsense input ────────────────────────────────────
t.eq('no location at all', pickBranch(null, SLUGS, D, null), 'mccarthy')
t.eq('no slugs known yet', pickBranch(at('/ho'), [], D, null), 'mccarthy')
t.eq('a remembered branch that no longer exists',
  pickBranch(at('/'), SLUGS, D, 'tamale'), 'mccarthy')

// ── how it reads ──────────────────────────────────────────────────────────

// ── links printed before the branch was renamed ──────────────────────────
//
// The main branch has been /accra, then /makati, and is now /mccarthy -- the
// spelling the shop's own footer and map have always used. Every link already
// out in the world under an older slug has to keep landing on that same
// branch. Falling through to "whatever this browser remembered" would put
// someone who browsed Ho yesterday into Ho on a main-branch link, which is
// precisely what a campaign link exists to prevent.
for (const old of ['accra', 'makati']) {
  t.eq(`the old /${old} link still opens the main branch`,
    pickBranch(at(`/${old}`), SLUGS, D, null), 'mccarthy')
  t.eq(`/${old} wins even for someone who was last in Ho`,
    pickBranch(at(`/${old}`), SLUGS, D, 'ho'), 'mccarthy')
  t.eq(`?branch=${old} too`,
    pickBranch(at('/', `?branch=${old}`), SLUGS, D, 'ho'), 'mccarthy')
  t.eq(`a branch remembered as "${old}" still resolves`,
    pickBranch(at('/'), SLUGS, D, old), 'mccarthy')
  t.eq(`and a live Ho link still beats /${old}`,
    pickBranch(at('/ho'), SLUGS, D, old), 'ho')
}
// A slug that was never this shop's is still not a branch.
t.eq('an unrelated slug is not quietly aliased',
  pickBranch(at('/lagos'), SLUGS, D, null), 'mccarthy')
