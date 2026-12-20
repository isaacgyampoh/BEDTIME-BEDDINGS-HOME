import { suite } from './harness.mjs'
import { pickBranch, branchLabel } from '../storefront/src/lib/branch.js'

const t = suite('A campaign link decides which branch a customer is shopping from')

const SLUGS = ['accra', 'ho']
const D = 'accra'
const at = (pathname, search = '') => ({ pathname, search })

// ── the campaign URL ───────────────────────────────────────────────────────
t.eq('the /ho link opens Ho', pickBranch(at('/ho'), SLUGS, D, null), 'ho')
t.eq('a deeper Ho path still opens Ho', pickBranch(at('/ho/shop'), SLUGS, D, null), 'ho')
t.eq('?branch=ho opens Ho', pickBranch(at('/', '?branch=ho'), SLUGS, D, null), 'ho')
t.eq('case does not matter', pickBranch(at('/HO'), SLUGS, D, null), 'ho')
t.eq('the plain site is the default', pickBranch(at('/'), SLUGS, D, null), 'accra')

// ── the ordinary pages are not campaigns ──────────────────────────────────
for (const p of ['/checkout', '/cart', '/shop', '/track', '/pay/abc']) {
  t.eq(`${p} is not read as a branch`, pickBranch(at(p), SLUGS, D, null), 'accra')
}

// ── an unknown branch never takes effect ──────────────────────────────────
t.eq('an unknown slug falls back to the default',
  pickBranch(at('/kumasi'), SLUGS, D, null), 'accra')
t.eq('a branch the server did not list is ignored',
  pickBranch(at('/', '?branch=ho'), ['accra'], D, null), 'accra')
t.eq('an injected value is ignored',
  pickBranch(at('/', '?branch=%3Cscript%3Eho'), SLUGS, D, null), 'accra')

// ── it survives the visit ─────────────────────────────────────────────────
t.eq('a remembered branch carries to the next page',
  pickBranch(at('/checkout'), SLUGS, D, 'ho'), 'ho')
t.eq('and through a payment redirect back to the root',
  pickBranch(at('/'), SLUGS, D, 'ho'), 'ho')

// ── but a link always wins over memory ────────────────────────────────────
t.eq('an Accra link overrides a remembered Ho',
  pickBranch(at('/accra'), SLUGS, D, 'ho'), 'accra')
t.eq('a Ho link overrides a remembered Accra',
  pickBranch(at('/ho'), SLUGS, D, 'accra'), 'ho')
t.eq('the query beats the path',
  pickBranch(at('/ho', '?branch=accra'), SLUGS, D, 'ho'), 'accra')

// ── nothing blows up on nonsense input ────────────────────────────────────
t.eq('no location at all', pickBranch(null, SLUGS, D, null), 'accra')
t.eq('no slugs known yet', pickBranch(at('/ho'), [], D, null), 'accra')
t.eq('a remembered branch that no longer exists',
  pickBranch(at('/'), SLUGS, D, 'tamale'), 'accra')

// ── how it reads ──────────────────────────────────────────────────────────
t.eq('the default branch says nothing',
  branchLabel({ name: 'Accra', display_name: 'Accra / Makati' }, true), '')
t.eq('a campaign branch names itself',
  branchLabel({ name: 'Ho', display_name: 'Ho' }, false), 'Shopping from: Ho')
t.eq('the display name is preferred',
  branchLabel({ name: 'Ho', display_name: 'Ho (Volta)' }, false), 'Shopping from: Ho (Volta)')
t.eq('no branch, no label', branchLabel(null, false), '')
