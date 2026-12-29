import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { suite } from './harness.mjs'

const t = suite('Every product read names its columns, and names the same ones')

/**
 * THE BUG THIS PINS
 *
 * loadAll() named the product columns explicitly; refreshProducts() sent no
 * select at all, which PostgREST reads as `select=*`. The two had drifted.
 *
 * `anon` holds COLUMN-level SELECT on products, with cost_price and
 * group_tag withheld -- correct, those are the margins. So `select=*`
 * returns 42501 "permission denied" for any reader without a staff session,
 * and q() turns an error into an empty list.
 *
 * Measured against the live API:
 *   select=*                 -> HTTP 401
 *   select=id,name,price     -> HTTP 200
 *
 * It mattered because refreshProducts() is what the sync engine calls when
 * the catalogue revision moves. On the public catalogue route, or on a till
 * whose session had lapsed, a routine sync answered 401 and quietly emptied
 * the product list -- the same "empty shop, nothing said" shape that has
 * caught this codebase before, arriving by a new route.
 *
 * Nothing failed loudly: no build error, no lint, no test. A bare select is
 * indistinguishable from a careful one until a role without every column
 * asks the question.
 */

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const store = readFileSync(join(root, 'src/hooks/useStore.js'), 'utf8')

// The column list exists exactly once.
const decl = store.match(/const PRODUCT_COLUMNS = '([^']+)'/)
t.ok('the product column list is defined once', !!decl)

if (decl) {
  const cols = decl[1].split(',')
  // The ones a till cannot work without.
  for (const needed of ['id', 'name', 'price', 'quantity', 'image', 'branch_id']) {
    t.ok(`the list includes ${needed}`, cols.includes(needed))
  }
  t.ok('and cost_price, which staff need for margin',
    cols.includes('cost_price'))
}

// No read of products may go out without naming its columns.
const productReads = [...store.matchAll(/q(?:All)?\(sb,\s*'products'(?:,\s*\{([^}]*)\})?\s*\)/g)]
t.ok('there is at least one product read to check', productReads.length > 0)

const bare = productReads.filter(m => !/select\s*:/.test(m[1] || ''))
t.ok(
  bare.length === 0
    ? 'every product read names its columns'
    : `${bare.length} product read(s) send select=* and will 401 for a reader without every column`,
  bare.length === 0,
)

// Both readers must use the shared constant rather than a literal of their
// own, because a literal is how they drifted the first time. The constant's
// OWN declaration is the one place the list may be written out, so it is
// counted and excluded rather than matched -- an earlier version of this
// check flagged the declaration itself.
const occurrences = decl
  ? store.split(decl[1]).length - 1
  : 0
t.ok(
  occurrences <= 1
    ? 'the column list appears only in its declaration'
    : `the product column list is written out ${occurrences} times; the readers can drift again`,
  occurrences <= 1,
)
