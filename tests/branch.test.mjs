import { suite } from './harness.mjs'
import { pickBranch } from '../storefront/src/lib/branch.js'

const t = suite('A campaign link decides which branch a customer is shopping from')

const SLUGS = ['makati', 'ho']
const D = 'makati'
const at = (pathname, search = '') => ({ pathname, search })

// ── the campaign URL ───────────────────────────────────────────────────────
t.eq('the /ho link opens Ho', pickBranch(at('/ho'), SLUGS, D, null), 'ho')
t.eq('a deeper Ho path still opens Ho', pickBranch(at('/ho/shop'), SLUGS, D, null), 'ho')
t.eq('?branch=ho opens Ho', pickBranch(at('/', '?branch=ho'), SLUGS, D, null), 'ho')
t.eq('case does not matter', pickBranch(at('/HO'), SLUGS, D, null), 'ho')
t.eq('the plain site is the default', pickBranch(at('/'), SLUGS, D, null), 'makati')

// ── the ordinary pages are not campaigns ──────────────────────────────────
for (const p of ['/checkout', '/cart', '/shop', '/track', '/pay/abc']) {
  t.eq(`${p} is not read as a branch`, pickBranch(at(p), SLUGS, D, null), 'makati')
}

// ── an unknown branch never takes effect ──────────────────────────────────
t.eq('an unknown slug falls back to the default',
  pickBranch(at('/kumasi'), SLUGS, D, null), 'makati')
t.eq('a branch the server did not list is ignored',
  pickBranch(at('/', '?branch=ho'), ['accra'], D, null), 'makati')
t.eq('an injected value is ignored',
  pickBranch(at('/', '?branch=%3Cscript%3Eho'), SLUGS, D, null), 'makati')

// ── it survives the visit ─────────────────────────────────────────────────
t.eq('a remembered branch carries to the next page',
  pickBranch(at('/checkout'), SLUGS, D, 'ho'), 'ho')
t.eq('and through a payment redirect back to the root',
  pickBranch(at('/'), SLUGS, D, 'ho'), 'ho')

// ── but a link always wins over memory ────────────────────────────────────
t.eq('an Accra link overrides a remembered Ho',
  pickBranch(at('/accra'), SLUGS, D, 'ho'), 'makati')
t.eq('a Ho link overrides a remembered Accra',
  pickBranch(at('/ho'), SLUGS, D, 'makati'), 'ho')
t.eq('the query beats the path',
  pickBranch(at('/ho', '?branch=accra'), SLUGS, D, 'ho'), 'makati')

// ── nothing blows up on nonsense input ────────────────────────────────────
t.eq('no location at all', pickBranch(null, SLUGS, D, null), 'makati')
t.eq('no slugs known yet', pickBranch(at('/ho'), [], D, null), 'makati')
t.eq('a remembered branch that no longer exists',
  pickBranch(at('/'), SLUGS, D, 'tamale'), 'makati')

// ── how it reads ──────────────────────────────────────────────────────────

// ── the link that was printed before the branch was renamed ──────────────
//
// Accra became Makati Hill Junction, and its slug went with it. Every /accra
// link already out in the world has to keep landing on that same branch.
// Falling through to "whatever this browser remembered" would put someone who
// browsed Ho yesterday into Ho on an Accra link, which is precisely what a
// campaign link exists to prevent.
t.eq('the old /accra link still opens Makati',
  pickBranch(at('/accra'), SLUGS, D, null), 'makati')
t.eq('even for someone who was last in Ho',
  pickBranch(at('/accra'), SLUGS, D, 'ho'), 'makati')
t.eq('?branch=accra too', pickBranch(at('/', '?branch=accra'), SLUGS, D, 'ho'), 'makati')
t.eq('a branch remembered under its old slug still resolves',
  pickBranch(at('/'), SLUGS, D, 'accra'), 'makati')
t.eq('and a live Ho link still beats the legacy one',
  pickBranch(at('/ho'), SLUGS, D, 'accra'), 'ho')
