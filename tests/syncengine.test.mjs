import { suite } from './harness.mjs'
import { changedResources, describeSync, syncNow, resetSyncState, getSyncState } from '../src/lib/syncEngine.js'

const t = suite('A till finds out that the catalogue changed, cheaply')

/**
 * A desktop till runs in kiosk mode for days and never learns that a price
 * moved. Realtime is unavailable on this platform -- no publication at all,
 * and with one added the Realtime container still refuses because the
 * database's `realtime` schema is ~20 months behind it -- so the till asks
 * instead of waiting to be told. Asking also behaves correctly for a till
 * that was asleep or offline when the change happened.
 */

// ── which resources moved ──────────────────────────────────────────────────
t.eq('the first check learns the numbers without refetching everything',
  changedResources({}, { products: 7, promos: 2, bundles: 1, settings: 1 }).length, 0)

t.eq('a price change refetches only products',
  changedResources({ products: 7, promos: 2 }, { products: 8, promos: 2 }).join(','), 'products')

t.eq('a promotion change refetches only promos',
  changedResources({ products: 7, promos: 2 }, { products: 7, promos: 3 }).join(','), 'promos')

t.eq('two at once refetches both',
  changedResources({ products: 7, promos: 2 }, { products: 8, promos: 3 }).join(','), 'products,promos')

t.eq('nothing moved means nothing is refetched',
  changedResources({ products: 7, promos: 2 }, { products: 7, promos: 2 }).length, 0)

t.eq('a resource the server did not report is left alone',
  changedResources({ products: 7 }, {}).length, 0)

// ── the status line ────────────────────────────────────────────────────────
const T = Date.parse('2026-12-20T10:45:00Z')
t.ok('a healthy till shows the time it synced',
  describeSync({ status: 'synced', lastSyncedAt: T }, T + 1000).startsWith('Synced · '))

t.eq('offline names how long ago, in minutes',
  describeSync({ status: 'offline', lastSyncedAt: T }, T + 18 * 60000),
  'Offline · last synced 18 minutes ago')

t.eq('one minute is not "1 minutes"',
  describeSync({ status: 'offline', lastSyncedAt: T }, T + 60000),
  'Offline · last synced 1 minute ago')

t.eq('a long outage reads in hours',
  describeSync({ status: 'offline', lastSyncedAt: T }, T + 3 * 3600000),
  'Offline · last synced 3 hours ago')

t.eq('offline before the first successful sync says only that',
  describeSync({ status: 'offline', lastSyncedAt: null }), 'Offline')

t.eq('a till that has never synced says nothing at all',
  describeSync({ status: 'idle', lastSyncedAt: null }), '')

// ── syncNow against a fake server ──────────────────────────────────────────
const fakeSb = (rows, fail) => ({
  from: () => ({
    select: async () => (fail ? { data: null, error: { message: 'Failed to fetch' } } : { data: rows, error: null }),
  }),
})

const spyStore = () => {
  const calls = []
  return {
    calls,
    refreshProducts: async () => { calls.push('products') },
    refreshPromos: async () => { calls.push('promos') },
    refreshBundles: async () => { calls.push('bundles') },
    fetchShopOpen: async () => { calls.push('settings') },
  }
}

{
  resetSyncState()
  const store = spyStore()
  // first check: learn the numbers, refetch nothing
  await syncNow(fakeSb([{ resource: 'products', revision: 2 }, { resource: 'promos', revision: 1 }]), store)
  t.eq('first check refetches nothing', store.calls.length, 0)
  t.eq('and reports itself synced', getSyncState().status, 'synced')

  // the shop changes a price
  await syncNow(fakeSb([{ resource: 'products', revision: 3 }, { resource: 'promos', revision: 1 }]), store)
  t.eq('a bumped product revision refetches products', store.calls.join(','), 'products')

  // a promotion starts
  await syncNow(fakeSb([{ resource: 'products', revision: 3 }, { resource: 'promos', revision: 2 }]), store)
  t.eq('a bumped promo revision refetches promos', store.calls.join(','), 'products,promos')
}

{
  resetSyncState()
  const store = spyStore()
  await syncNow(fakeSb([{ resource: 'products', revision: 5 }]), store)
  const before = getSyncState().lastSyncedAt

  const r = await syncNow(fakeSb(null, true), store)
  t.ok('a failed check reports not-ok', r.ok === false)
  t.eq('and goes offline', getSyncState().status, 'offline')
  t.eq('it refetches nothing while offline', store.calls.length, 0)
  t.eq('and keeps the last successful sync time', getSyncState().lastSyncedAt, before)
  t.eq('and keeps the revisions it already knew', getSyncState().revisions.products, 5)
}

{
  resetSyncState()
  const store = spyStore()
  // recovering: the server moved while we were away
  await syncNow(fakeSb([{ resource: 'products', revision: 9 }]), store)
  await syncNow(fakeSb(null, true), store)
  await syncNow(fakeSb([{ resource: 'products', revision: 11 }]), store)
  t.eq('reconnecting picks up what changed during the outage',
    store.calls.join(','), 'products')
  t.eq('and is synced again', getSyncState().status, 'synced')
}

t.ok('a missing client is handled rather than thrown',
  (await syncNow(null, null)).ok === false)
