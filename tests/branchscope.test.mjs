import { suite } from './harness.mjs'
import { currentBranchId, ownedBy, sellableBundles } from '../src/lib/branchScope.js'

const t = suite('A branch owns its catalogue, and an empty branch stays empty')

const BRANCHES = [
  { id: 'main', code: 'MCCARTHY', is_default: true },
  { id: 'ho', code: 'HO' },
]

// ── which branch ──────────────────────────────────────────────────────────
t.eq('what was chosen wins', currentBranchId('ho', BRANCHES), 'ho')
t.eq('nothing chosen falls back to the DEFAULT BRANCH, not to everything',
  currentBranchId('', BRANCHES), 'main')
t.eq('and with no branches at all there is no branch', currentBranchId('', []), '')
t.eq('nor with none passed', currentBranchId('', null), '')

// ── what it owns ──────────────────────────────────────────────────────────
const PRODUCTS = [
  { id: 'a', branchId: 'main' },
  { id: 'b', branchId: 'main' },
  { id: 'c', branchId: 'ho' },
]
const ids = (rows) => rows.map(r => r.id).join(',')

t.eq('the main branch sees its own', ids(ownedBy(PRODUCTS, 'main')), 'a,b')
t.eq('Ho sees its own', ids(ownedBy(PRODUCTS, 'ho')), 'c')

// The whole point. This is the assertion that fails if anybody ever puts the
// fallback back: a branch with nothing gets NOTHING, never the main branch's
// catalogue standing in for it.
t.eq('a branch with no products of its own gets none',
  ids(ownedBy(PRODUCTS, 'kumasi')), '')
t.eq('and an unresolved branch gets none rather than everything',
  ids(ownedBy(PRODUCTS, '')), '')
t.eq('nothing at all is handled', ids(ownedBy(null, 'ho')), '')
t.eq('a row with no branch belongs to no branch',
  ids(ownedBy([{ id: 'x' }, { id: 'y', branchId: 'ho' }], 'ho')), 'y')

// ── bundles ───────────────────────────────────────────────────────────────
const BUNDLES = [
  { id: 'all-main', products: [{ productId: 'a' }, { productId: 'b' }] },
  { id: 'crosses', products: [{ productId: 'a' }, { productId: 'c' }] },
  { id: 'all-ho', products: [{ productId: 'c' }] },
  { id: 'empty', products: [] },
]
const mainStock = ownedBy(PRODUCTS, 'main')
const hoStock = ownedBy(PRODUCTS, 'ho')

t.eq('the main branch can sell a bundle of its own products',
  ids(sellableBundles(BUNDLES, mainStock)), 'all-main')
t.eq('Ho can sell its own', ids(sellableBundles(BUNDLES, hoStock)), 'all-ho')
t.eq('a bundle that crosses branches is sellable at neither',
  sellableBundles(BUNDLES, mainStock).concat(sellableBundles(BUNDLES, hoStock))
    .some(b => b.id === 'crosses'), false)
t.eq('an empty bundle is not offered', ids(sellableBundles(BUNDLES, mainStock)).includes('empty'), false)
t.eq('a branch with no products can sell no bundles',
  ids(sellableBundles(BUNDLES, [])), '')
t.eq('nothing at all is handled', ids(sellableBundles(null, mainStock)), '')
