import { useState, useMemo, useEffect, memo } from 'react'
import { usePosMode } from '../hooks/usePosMode'
import TextKeyboard from '../components/TextKeyboard'
import { useStore } from '../hooks/useStore'
import { money, num, thumb } from '../lib/utils'
import { promoPriceMap, nextPromoBoundary } from '../lib/promoScope'
import { branchIsOpen, branchState, BRANCH_STATE_LABEL, nextBranchBoundary } from '../lib/branchLifecycle'
import { currentBranchId, ownedBy, sellableBundles } from '../lib/branchScope'
import toast from 'react-hot-toast'

const ProductCard = memo(({ item, price, hasPromo, onAdd }) => {
  const qty = item.quantity
  return (
    <button onClick={onAdd} disabled={qty === 0}
      className={`bg-white rounded-2xl overflow-hidden text-left transition-transform active:scale-[.97] ${hasPromo ? 'ring-2 ring-gray-400' : ''} ${qty === 0 ? 'opacity-30 pointer-events-none' : ''}`}>
      {hasPromo && <div className="bg-gray-900 text-white text-[10px] font-bold text-center py-1 tracking-wider uppercase">Promo</div>}
      <div className="w-full aspect-[4/3] bg-stone-100 overflow-hidden">
        {item.image ? <img src={thumb(item.image, 300)} alt="" className="w-full h-full object-cover" loading="lazy" decoding="async" /> : <div className="w-full h-full flex items-center justify-center text-stone-300"><svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg></div>}
      </div>
      <div className="p-2.5">
        <div className="text-[12px] md:text-[13px] font-semibold text-gray-900 leading-snug break-words">{item.name}</div>
        <div className="flex items-end justify-between mt-1.5">
          <div>
            {hasPromo && <div className="text-[10px] text-stone-400 line-through">{money(item.price)}</div>}
            <div className={`text-base font-bold leading-none ${hasPromo ? 'text-gray-900' : 'text-gray-900'}`}>{money(price)}</div>
          </div>
          <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${qty === 0 ? 'bg-gray-900 text-white' : qty <= 5 ? 'bg-gray-200 text-gray-700' : 'bg-gray-100 text-gray-500'}`}>
            {qty === 0 ? 'OUT' : qty}
          </span>
        </div>
      </div>
    </button>
  )
})

export default function POS() {
  const { products, bundles, promos, promoScopes, branches, tillBranchId, setTillBranch, mode, setMode, selectedCat, setCat, addToCart, loadError, loadAll, setPage, isAdmin } = useStore()
  const [query, setQuery] = useState('')
  const touchPOS = usePosMode()
  const [kbOpen, setKbOpen] = useState(false)

  // THE TILL'S OWN CATALOGUE.
  //
  // A product belongs to one branch and carries that branch's stock, so this
  // till sells what its branch owns and nothing else. A branch with no
  // products of its own sells nothing, and the grid says so -- there is no
  // rule anywhere that substitutes the main branch's catalogue for an empty
  // one, and an empty branch is a valid state, not a fault to paper over.
  const sellingFrom = useMemo(
    () => currentBranchId(tillBranchId, branches), [tillBranchId, branches])
  const branchProducts = useMemo(
    () => ownedBy(products, sellingFrom), [products, sellingFrom])
  // A bundle the branch cannot fully stock is a promise the counter cannot
  // keep, so it is not offered here either.
  const branchBundles = useMemo(
    () => sellableBundles(bundles, branchProducts), [bundles, branchProducts])

  const categories = useMemo(() => ['all', ...new Set(branchProducts.filter(p => p.category).map(p => p.category))], [branchProducts])

  // Re-evaluated at every promotion boundary, so a till left open through a
  // promotion's start or end stops showing a price the server will refuse.
  // Nothing is written at that instant, so there is nothing to sync and no
  // revision to notice -- the boundary is known from the rows already here.
  const [branchMenu, setBranchMenu] = useState(false)

  // Re-read at the instant any branch's operating period starts or ends, so a
  // till left open through a campaign's close stops selling on its own.
  // Nothing is written then, so there is nothing to sync and no revision to
  // notice -- the boundary is known from the rows already here.
  const [branchClock, setBranchClock] = useState(0)
  useEffect(() => {
    const at = nextBranchBoundary(branches)
    if (at === null) return
    const id = setTimeout(() => setBranchClock(n => n + 1), Math.min(at - Date.now() + 1000, 0x7fffffff))
    return () => clearTimeout(id)
  }, [branches, branchClock])

  // Only branches actually trading can be sold from. A counter closed for the
  // season must not still be pickable.
  const sellingBranches = useMemo(
    () => branches.filter(b => branchIsOpen(b)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [branches, branchClock])

  // The branch this till is SET to, open or not -- kept separate from the
  // list above on purpose. When Ho closes, the Ho till must stop and say so,
  // not quietly start filing its takings under the main branch. record_sale
  // refuses it too; this is so the cashier finds out before the queue does.
  const setBranch = useMemo(() => branches.find(b => b.id === tillBranchId) || null, [branches, tillBranchId])
  const defaultBranch = useMemo(() => branches.find(b => b.is_default) || null, [branches])
  const tillClosed = !!(setBranch && !branchIsOpen(setBranch))
  const tillBranch = tillClosed ? setBranch : (setBranch || defaultBranch)

  const [promoClock, setPromoClock] = useState(0)
  useEffect(() => {
    const at = nextPromoBoundary(promos)
    if (at === null) return
    // setTimeout keeps its delay in a 32-bit int; past that it fires at once,
    // in a loop. A distant boundary costs one harmless extra wake-up instead.
    const id = setTimeout(() => setPromoClock(n => n + 1), Math.min(at - Date.now() + 1000, 0x7fffffff))
    return () => clearTimeout(id)
  }, [promos, promoClock])

  // Branch-scoped, so the Ho till shows the Ho price and the Accra till does
  // not. The same function the catalogue and the cart use.
  //
  // The RESOLVED branch, not the stored id: an unset till sells as the default
  // branch, and record_sale prices it against the default branch. If the screen
  // narrowed on nothing while the server narrowed on Accra, the till would show
  // a Ho price the sale is then refused for. The stored id is the fallback so a
  // Ho till still prices correctly when the branch list has not arrived.
  const promos4Branch = useMemo(
    () => promoPriceMap(promos, promoScopes, tillBranch?.id || tillBranchId),
    // promoClock is the boundary tick; the map is what has to change with it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [promos, promoScopes, tillBranch, tillBranchId, promoClock])

  const getPrice = (p) => promos4Branch[p.id]?.price || (mode === 'wholesale' && p.wholesalePrice > 0 ? p.wholesalePrice : p.price)

  const filtered = useMemo(() => {
    const q = query.toLowerCase()
    if (mode === 'bundle') return branchBundles.filter(b => b.active && (!q || b.name.toLowerCase().includes(q)))
    return branchProducts.filter(p => (!q || p.name.toLowerCase().includes(q)) && (selectedCat === 'all' || p.category === selectedCat))
  }, [branchProducts, branchBundles, mode, query, selectedCat])

  const doAdd = (item) => {
    if (tillClosed) { toast.error(`${setBranch?.name} is not trading. Reopen it under Branches, or switch this till.`); return }
    if (mode === 'bundle') {
      let cost = 0; for (const bi of item.products) { const p = branchProducts.find(x => x.id === bi.productId); if (p) cost += p.costPrice * num(bi.qty) }
      if (addToCart({ bundleId: item.id, name: item.name, price: item.bundlePrice, costPrice: cost, isBundle: true, bundleItems: item.products })) toast.success('Added')
    } else {
      if (item.quantity === 0) return
      const price = getPrice(item)
      if (!(price > 0)) { toast.error(`${item.name} has no price yet. Set it under Products first.`); return }
      if (addToCart({ productId: item.id, name: item.name, price, costPrice: item.costPrice, image: item.image, originalPrice: item.price, isPromo: !!promos4Branch[item.id] })) toast.success('Added')
      else toast.error('Out of stock')
    }
  }

  const searchAdd = (p) => { if (tillClosed) { toast.error(`${setBranch?.name} is not trading.`); return false } if (!p || p.quantity === 0) return false; const pr = getPrice(p); if (!(pr > 0)) { toast.error(`${p.name} has no price yet. Set it under Products first.`); return false } if (addToCart({ productId: p.id, name: p.name, price: pr, costPrice: p.costPrice, image: p.image, originalPrice: p.price, isPromo: !!promos4Branch[p.id] })) { toast.success(p.name); return true } return false }

  // Typing (scanner or on-screen keyboard) auto-adds on an exact name match,
  // matching the previous behaviour of the raw input.
  const onQuery = (v) => {
    setQuery(v)
    const t = v.trim()
    if (t.length > 3) {
      const exact = branchProducts.find(p => (p.name || '').toLowerCase() === t.toLowerCase())
      if (exact && searchAdd(exact)) setQuery('')
    }
  }

  const submitSearch = () => {
    if (query.trim() && filtered[0] && mode !== 'bundle' && searchAdd(filtered[0])) setQuery('')
  }

  const promoCount = Object.keys(promos4Branch).length

  return (
    <div >
      <div className="flex items-start justify-between gap-3">
        <h1 className="text-[19px] md:text-[22px] font-bold tracking-tight">Point of Sale</h1>

        {/* Which counter this till sells as. On screen at all times, because a
            cashier must never have to wonder which branch a receipt will say,
            and because it decides which promotions price here. Hidden entirely
            in a one-branch shop. */}
        {(sellingBranches.length > 1 || tillClosed) && (
          <div className="relative flex-shrink-0">
            <button onClick={() => setBranchMenu(v => !v)} aria-haspopup="listbox" aria-expanded={branchMenu}
              aria-label={`Selling as ${tillBranch?.name || 'the main branch'}. Change counter`}
              className={`h-10 pl-3 pr-2.5 rounded-xl flex items-center gap-2 active:scale-95 transition ${tillClosed ? 'bg-amber-100 ring-1 ring-amber-300' : 'bg-white'}`}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={tillClosed ? 'text-amber-600' : 'text-stone-400'} aria-hidden="true">
                <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0z" /><circle cx="12" cy="10" r="3" />
              </svg>
              <span className={`text-[13px] font-bold ${tillClosed ? 'text-amber-900' : 'text-gray-900'}`}>{tillBranch?.name || 'Main'}</span>
              {tillClosed && <span className="text-[10px] font-bold text-amber-700 uppercase">Closed</span>}
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className="text-stone-400" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
            </button>
            {branchMenu && (
              <>
                <button className="fixed inset-0 z-40 cursor-default" aria-label="Close" onClick={() => setBranchMenu(false)} />
                <div role="listbox" className="absolute right-0 top-12 z-50 w-56 bg-white rounded-xl shadow-xl border border-stone-100 p-1.5">
                  <div className="px-2.5 py-1.5 text-[11px] font-bold text-stone-400 uppercase tracking-wide">Selling as</div>
                  {sellingBranches.map(b => (
                    <button key={b.id} role="option" aria-selected={b.id === tillBranch?.id}
                      onClick={() => { setTillBranch(b.id); setBranchMenu(false); toast.success(`Now selling as ${b.name}`) }}
                      className={`w-full h-11 px-2.5 rounded-lg flex items-center justify-between text-left text-[14px] font-semibold transition ${b.id === tillBranch?.id ? 'bg-gray-900 text-white' : 'text-stone-600 hover:bg-stone-50'}`}>
                      <span className="truncate">{b.name}</span>
                      {b.id === tillBranch?.id && <span className="text-[11px] font-bold opacity-70">THIS TILL</span>}
                    </button>
                  ))}
                  {/* The counter this till is set to, when it is not trading.
                      Listed but not sellable, so the cashier can see what it
                      is set to rather than wondering why the list looks wrong. */}
                  {tillClosed && (
                    <div className="px-2.5 py-2 mt-1 border-t border-stone-100">
                      <div className="text-[13px] font-bold text-amber-900 truncate">{setBranch?.name}</div>
                      <div className="text-[11px] text-amber-700">{BRANCH_STATE_LABEL[branchState(setBranch)]} — an owner reopens it in Branches</div>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {/* The counter is closed. Said once, plainly, with the way out of it --
          not a disabled button the cashier pokes at while a queue waits. */}
      {tillClosed && (
        <div className="mt-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3">
          <div className="text-sm font-bold text-amber-900">
            {setBranch?.name} is not trading, so this till cannot take a sale.
          </div>
          <div className="text-[13px] text-amber-800 mt-0.5">
            {branchState(setBranch) === 'ended'
              ? 'Its operating period has ended.'
              : branchState(setBranch) === 'scheduled'
                ? 'Its operating period has not started yet.'
                : 'It has been switched off.'}
            {' '}Nothing has been lost — its sales, stock and reports are all still there.
            An owner can reopen it under Branches, or switch this till to a counter that is trading.
          </div>
        </div>
      )}

      {promoCount > 0 && (
        <div className="bg-gray-900 rounded-xl px-4 py-2.5 mt-3 flex items-center gap-3 text-white ">
          
          <span className="text-sm font-semibold ">{promoCount} product{promoCount > 1 ? 's' : ''} on promo!</span>
        </div>
      )}

      {/* Search — the input stays live for the barcode scanner; on a touch
          terminal the keyboard button opens an on-screen QWERTY as well. */}
      <div className="mt-3.5 mb-3 flex gap-2">
        <input className="flex-1 h-12 px-4 bg-white rounded-xl text-[15px] font-medium placeholder:text-stone-300 focus:outline-none focus:ring-2 focus:ring-gray-400/30"
          placeholder="Search or scan barcode..." value={query}
          onChange={e => onQuery(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') submitSearch() }}
        />
        {query && (
          <button onClick={() => setQuery('')} aria-label="Clear search"
            className="w-12 h-12 rounded-xl bg-white text-stone-400 flex items-center justify-center active:scale-95 transition">✕</button>
        )}
        {touchPOS && (
          <button onClick={() => setKbOpen(v => !v)} aria-label="On-screen keyboard" aria-pressed={kbOpen}
            className={`w-12 h-12 rounded-xl flex items-center justify-center active:scale-95 transition ${kbOpen ? 'bg-[#16181d] text-white' : 'bg-white text-stone-500'}`}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <rect x="2" y="6" width="20" height="12" rx="2" /><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M8 14h8" />
            </svg>
          </button>
        )}
      </div>

      {/* Modes */}
      <div className="flex gap-2 mb-3">
        {[{ id: 'retail', l: 'Retail' }, { id: 'wholesale', l: 'Wholesale' }, { id: 'bundle', l: 'Bundles' }].map(m => (
          <button key={m.id} onClick={() => setMode(m.id)}
            className={`h-11 px-5 rounded-lg text-[13px] font-bold transition active:scale-95 ${mode === m.id ? 'bg-gray-900 text-white' : 'bg-white text-stone-500 hover:text-stone-700'}`}>
            {m.l}
          </button>
        ))}
      </div>

      {mode !== 'bundle' && (
        <div className="flex gap-1.5 overflow-x-auto mb-3.5 scrollbar-hide">
          {categories.map(c => (
            <button key={c} onClick={() => setCat(c)}
              className={`h-10 px-4 rounded-lg text-[13px] font-semibold whitespace-nowrap transition active:scale-95 ${selectedCat === c ? 'bg-gray-800 text-white' : 'bg-white text-stone-400 hover:text-stone-600'}`}>
              {c === 'all' ? 'All' : c}
            </button>
          ))}
        </div>
      )}

      {/* Grid */}
      <div className={`grid gap-2.5 ${touchPOS ? 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-5' : 'grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7'}`}>
        {filtered.length === 0 && (loadError && products.length === 0
          ? <div role="alert" className="col-span-full py-16 text-center">
              <div className="text-[15px] font-bold text-gray-900 mb-1">{loadError}</div>
              <div className="text-[13px] text-gray-600 mb-4">Products could not be loaded, so nothing can be sold yet.</div>
              <button onClick={() => loadAll()} className="h-12 px-6 bg-[#16181d] text-white rounded text-sm font-bold">Try again</button>
            </div>
          : branchProducts.length === 0
          ? <div className="col-span-full py-20 text-center">
              {/* A branch with nothing of its own. Not an error, not a search
                  that missed -- this counter has no catalogue yet, and the
                  way out of it is adding one, so the way out is on screen. */}
              <div className="text-[15px] font-bold text-gray-900 mb-1">
                No products in {tillBranch?.display_name || tillBranch?.name || 'this branch'} yet
              </div>
              <div className="text-[13px] text-gray-600 mb-4">
                Add products from Products to start selling from this branch.
              </div>
              {isAdmin && (
                <button onClick={() => setPage('products')}
                  className="h-12 px-6 bg-[#16181d] text-white rounded text-sm font-bold">
                  Add product
                </button>
              )}
            </div>
          : <div className="col-span-full py-20 text-center text-stone-500 text-sm">No products found</div>)}
        {filtered.map((item) => {
          if (mode === 'bundle') return (
            <button key={item.id} onClick={() => doAdd(item)} className="bg-white rounded-2xl p-4 text-left active:scale-[.97] transition-transform">
              <div className="text-sm font-semibold">{item.name}</div>
              <div className="text-lg font-bold mt-1">{money(item.bundlePrice)}</div>
            </button>
          )
          return <ProductCard key={item.id} item={item} price={getPrice(item)} hasPromo={!!promos4Branch[item.id]} onAdd={() => doAdd(item)} />
        })}
      </div>

      {kbOpen && (
        <>
          {/* Reserve room so the sheet never covers the last row of products. */}
          <div className="h-[340px]" aria-hidden="true" />
          <TextKeyboard
            value={query}
            onChange={onQuery}
            onSubmit={submitSearch}
            onClose={() => setKbOpen(false)}
          />
        </>
      )}
    </div>
  )
}
