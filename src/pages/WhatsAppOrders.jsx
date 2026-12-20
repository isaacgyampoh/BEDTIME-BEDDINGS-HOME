import { useState, useEffect } from 'react'
import { figure, statusIs } from '../lib/counts'
import { chaseSummary, isAwaitingPayment } from '../lib/orderReminders'
import { useStore } from '../hooks/useStore'
import { getSupabase, callFunction } from '../lib/supabase'
import { money, fmtDateTime, PAYMENTS_ENABLED, SHOP } from '../lib/utils'
import Modal from '../components/Modal'
import toast from 'react-hot-toast'
import { askText, askConfirm } from '../components/PromptDialog'
import { printDocument, lastPrintError } from '../lib/printer'
import { deliveryLabelHTML, qrDataUri } from '../lib/deliveryLabel'
import { normalisePhone } from '../lib/phone'
import { branchIsOpen } from '../lib/branchLifecycle'


/** A headline number, marked with ~ when it is not a database count. */
function Figure({ of }) {
  if (of.value === null) return <span className="opacity-50">--</span>
  return <>{of.exact ? '' : '~'}{of.value}</>
}

export default function WhatsAppOrders({ onPrintReceipt }) {
  const { waOrders, waFilter, setWAFilter, refreshWAOrders, user, setLoading, loadAll, beginTx, endTx, counts, refreshCounts, branches, tillBranchId } = useStore()
  // Which origin to show. Separate from the status filter so a packer can ask
  // "Ho orders awaiting payment" rather than having to choose one or the other.
  // The origin filter starts on whichever branch the switcher is set to, so
  // "switch to Ho, open Orders" shows Ho's orders without a second choice.
  // "All branches" is still one tap away -- central admin has to be able to
  // see the whole business, which is the point of one order book.
  const [branchFilter, setBranchFilter] = useState(() => tillBranchId || 'all')
  useEffect(() => { setBranchFilter(tillBranchId || 'all') }, [tillBranchId])
  const [search, setSearch] = useState('')

  // Auto-reconcile: check recent pending orders against NaloPay and confirm any
  // that actually paid (covers payments where NaloPay's callback never arrived).
  // Runs on load and every 30s while the orders page is open.
  useEffect(() => {
    if (!PAYMENTS_ENABLED) return
    const run = async () => {
      try {
        const j = await callFunction('reconcile-payments')
        if (j?.confirmed > 0) { refreshWAOrders(); toast.success(`${j.confirmed} payment(s) confirmed`) }
      } catch {}
    }
    run()
    const iv = setInterval(run, 30000)
    return () => clearInterval(iv)
  }, []) // eslint-disable-line
  const [srcFilter, setSrcFilter] = useState('all')
  const [selected, setSelected] = useState(null)
  const [editDelivery, setEditDelivery] = useState(false)
  const [editName, setEditName] = useState('')
  const [editPhone, setEditPhone] = useState('')
  const [editAddress, setEditAddress] = useState('')
  const [editNotes, setEditNotes] = useState('')

  // Counted in the database. These used to be filters over `waOrders`, which
  // holds only the newest N orders — 200 on the initial load, 500 after a
  // refresh — so the same figure read 53, then 42, then 23 across restarts.
  // Each was an honest count of a different, moving window. See lib/counts.js.
  useEffect(() => { refreshCounts() }, [refreshCounts])

  const pending = figure(counts.pending, waOrders.filter(o => statusIs(o.status, ['Pending', 'Awaiting Payment'])).length)
  const paid = figure(counts.paid, waOrders.filter(o => statusIs(o.status, ['Paid'])).length)
  const completed = figure(counts.completed, waOrders.filter(o => statusIs(o.status, ['Completed'])).length)
  const awaiting = figure(counts.awaiting, waOrders.filter(isAwaitingPayment).length)
  const awaitingCount = awaiting.value ?? 0

  const byStatus = waFilter === 'all' ? waOrders : waOrders.filter(o => statusIs(o.status, [waFilter]))
  const filtered = branchFilter === 'all' ? byStatus : byStatus.filter(o => o.branchId === branchFilter)
  const bySource = srcFilter === 'all' ? filtered
    : srcFilter === 'needs-address' ? filtered.filter(o => o.source === 'whatsapp' && !o.address)
    : srcFilter === 'awaiting-payment' ? filtered.filter(isAwaitingPayment)
    : filtered.filter(o => o.source === srcFilter)
  const searched = search.trim()
    ? bySource.filter(o => (o.customerName || '').toLowerCase().includes(search.toLowerCase()) || (o.customerPhone || '').includes(search) || (o.orderNo || '').toLowerCase().includes(search.toLowerCase()))
    : bySource
  const sorted = [...searched].sort((a, b) => new Date(b.date) - new Date(a.date))

  // Manually confirm a payment the gateway didn't auto-confirm (customer showed proof).
  const markPaid = async (o) => {
    if (!(await askConfirm(`Mark ${o.orderNo} as PAID?`, `Only do this if you have CONFIRMED that ${money(o.total)} was received.`))) return
    setLoading(true, 'Marking paid...')
    try {
      const sb = getSupabase()
      // Walk-in -> Completed, web/whatsapp -> Paid, matching the auto flow.
      const isWalkin = o.source === 'walkin' || (o.orderNo || '').startsWith('POS-')
      const { error } = await sb.from('whatsapp_orders').update({ status: isWalkin ? 'Completed' : 'Paid', paid_at: new Date().toISOString(), processed_by: user?.name || '' }).eq('id', o.id)
      setLoading(false)
      if (error) { toast.error(error.message || 'Error'); return }
      toast.success('Marked as paid'); setSelected(null); refreshWAOrders()
    } catch { setLoading(false); toast.error('Error') }
  }

  const cancel = async (id) => {
    const reason = await askText('Cancel this order', 'Reason for cancellation:')
    if (reason === null) return
    setLoading(true, 'Cancelling...')
    const sb = getSupabase()
    // Restore stock if this order had already deducted it (was Paid). Safe/idempotent.
    try { await sb.rpc('restore_order_stock', { p_order_id: id }) } catch (e) { console.error('restore_order_stock:', e) }
    await sb.from('whatsapp_orders').update({ status: 'Cancelled', processed_by: user?.name || '', processed_at: new Date().toISOString(), notes: reason }).eq('id', id)
    setLoading(false); setSelected(null); toast('Cancelled'); refreshWAOrders()
  }

  const markPackaged = async (id) => {
    const sb = getSupabase()
    const { data: orderData } = await sb.from('whatsapp_orders').select('*').eq('id', id).limit(1)
    const order = orderData?.[0]
    if (!order) { toast.error('Order not found'); return }

    setLoading(true, 'Packaging...')
    beginTx()   // records a sale, deducts stock and prints — do not restart through this

    // Record the sale FIRST. This used to run after the status was set to
    // Completed, and complete_wa_order refuses an order that is already
    // Completed — so the sale was never written and online revenue never
    // appeared in the reports. complete_wa_order is idempotent now, so
    // packaging twice returns the same receipt instead of double-counting.
    let sale = null
    if (statusIs(order.status, ['Paid', 'Completed'])) {
      const { data, error } = await sb.rpc('complete_wa_order', {
        p_order_id: id, p_processed_by: user?.name || '',
      })
      if (data?.success) sale = data
      else {
        setLoading(false); endTx()
        toast.error(data?.error || error?.message || 'Could not record the sale')
        return   // do not advance the order if its revenue was not captured
      }
    }

    const { error: upErr } = await sb.from('whatsapp_orders').update({
      delivery_status: 'Packaged',
      status: 'Completed',
      processed_by: user?.name || '',
      processed_at: new Date().toISOString(),
    }).eq('id', id)
    if (upErr) { setLoading(false); endTx(); toast.error('Could not update order: ' + upErr.message); return }

    setLoading(false)
    endTx()

    // Print the receipt for the package.
    if (sale) {
      let items = sale.items
      if (typeof items === 'string') { try { items = JSON.parse(items) } catch { items = [] } }
      onPrintReceipt?.({
        receiptNo: sale.receiptNo,
        date: sale.date || new Date().toISOString(),
        customer: sale.customer || order.customer_name || 'Walk-in',
        cashier: sale.cashier || user?.name || '',
        payment: 'Momo',
        type: sale.type || 'Online',
        items: Array.isArray(items) ? items : [],
        total: sale.total,
        discount: 0,
      })
    }

    callFunction('delivery-sms', { orderId: id, stage: 'packaged' }).catch(() => {})

    setSelected(s => s ? { ...s, deliveryStatus: 'Packaged', status: 'Completed' } : s)
    loadAll()
    toast.success(sale
      ? (sale.alreadyRecorded ? `Packaged — receipt ${sale.receiptNo} (already in sales)` : `Packaged — sale ${sale.receiptNo} recorded`)
      : 'Packaged')
  }

  const markDispatched = async (id, deliveryGuy) => {
    const sb = getSupabase()
    await sb.from('whatsapp_orders').update({
      delivery_status: 'Out for Delivery',
      delivery_guy: deliveryGuy,
    }).eq('id', id)
    callFunction('delivery-sms', { orderId: id, stage: 'dispatched' }).catch(() => {})
    setSelected(s => s ? { ...s, deliveryStatus: 'Out for Delivery', deliveryGuy } : s)
    refreshWAOrders()
    toast.success('Dispatched — customer notified')
  }

  const markPickedUp = async (id, method) => {
    const sb = getSupabase()
    const who = method === 'self'
      ? 'Customer (Self Pickup)'
      : await askText('Picked up by', 'Rider or service name (e.g. Yango, Bolt):')
    if (!who) return
    await sb.from('whatsapp_orders').update({
      delivery_status: 'Picked Up',
      delivery_guy: who,
      delivered_at: new Date().toISOString(),
      status: 'Completed',
    }).eq('id', id)
    callFunction('delivery-sms', { orderId: id, stage: 'delivered' }).catch(() => {})
    setSelected(s => s ? { ...s, deliveryStatus: 'Picked Up', deliveryGuy: who, deliveredAt: new Date().toISOString(), status: 'Completed' } : s)
    refreshWAOrders()
    toast.success(method === 'self' ? 'Customer picked up' : 'Picked up by ' + who)
  }

  const resendInvoice = (o) => {
    const link = window.location.origin + '/#/pay/' + o.id
    const lines = [`Hi${o.customerName ? ' ' + o.customerName : ''}, just a reminder about your order from BEDTIME BEDDINGS & HOME.`, '']
    o.items.forEach(it => lines.push(`${it.qty}x ${it.name} - ${money(it.lineTotal || it.price * it.qty)}`))
    lines.push('', `Total: ${money(o.total)}`, '', 'Please click the link below to make payment:', link, '', 'Thank you.')
    const msg = lines.join('\n')
    const waPhone = (o.customerPhone || '').replace(/^0/, '233')
    const isMobile = /Android|iPhone|iPad/i.test(navigator.userAgent)
    if (isMobile) window.location.href = `whatsapp://send?phone=${waPhone}&text=${encodeURIComponent(msg)}`
    else window.open(`https://web.whatsapp.com/send?phone=${waPhone}&text=${encodeURIComponent(msg)}`, '_blank')
    try { navigator.clipboard.writeText(msg) } catch {}
    toast.success('Invoice resent')
  }

  const saveDeliveryDetails = async () => {
    const sb = getSupabase()
    await sb.from('whatsapp_orders').update({
      customer_name: editName.trim(),
      customer_phone: normalisePhone(editPhone),
      address: editAddress.trim(),
      notes: editNotes.trim() || null,
    }).eq('id', selected.id)
    setSelected({ ...selected, customerName: editName.trim(), customerPhone: editPhone.trim(), address: editAddress.trim(), notes: editNotes.trim() })
    setEditDelivery(false)
    refreshWAOrders()
    toast.success('Delivery details saved')
  }

  const startEditDelivery = (o) => {
    setEditName(o.customerName || '')
    setEditPhone(o.customerPhone || '')
    setEditAddress(o.address || '')
    setEditNotes(o.notes && o.notes !== 'Invoice from POS' && o.notes !== 'USSD order' ? o.notes : '')
    setEditDelivery(true)
  }

  const copyLink = (o) => {
    const link = window.location.origin + '/#/pay/' + o.id
    navigator.clipboard?.writeText(link)
    toast.success('Link copied')
  }

  const printSticker = async (o) => {
    const deliverUrl = window.location.origin + '/#/deliver/' + o.id

    // Fetch the QR BEFORE printing and embed it as a data URI. The old label
    // pointed an <img> at an external service at print time, so no internet
    // meant a broken image and a lost delivery-confirmation link.
    const qr = await qrDataUri(deliverUrl)

    // The origin, only when it is not the default branch -- a packer sorting
    // a tray of main-branch labels does not need "MCCARTHY" on each one,
    // but a Ho
    // parcel going out of the same room does need to be spottable. The code,
    // not the name: it is a 50mm label, and HO is read at a glance.
    const ob = branches.find(x => x.id === o.branchId)
    const withOrigin = { ...o, branchCode: ob && !ob.is_default ? ob.code : '' }
    const html = deliveryLabelHTML(withOrigin, { qr, deliverUrl, shop: SHOP })
    const ok = await printDocument(html, { title: `Label ${o.trackingNo || o.orderNo}` })
    if (!ok) toast.error(lastPrintError() || 'Could not reach the printer. Check it is on and has paper.', { duration: 8000 })
    else if (!qr) toast('Label printed — QR unavailable offline, the link is printed instead')
  }

  const statusColor = (s) => {
    const sc = s?.toLowerCase()
    if (sc === 'paid') return 'bg-[#33363d] text-white'
    if (sc === 'completed') return 'bg-[#16181d] text-white'
    if (sc === 'cancelled') return 'bg-[#c0492f] text-white'
    return 'bg-[#16181d] text-white'
  }

  const deliveryColor = (s) => {
    if (s === 'Delivered') return 'bg-[#33363d] text-white'
    if (s === 'Picked Up') return 'bg-[#33363d] text-white'
    if (s === 'Out for Delivery') return 'bg-[#16181d] text-white'
    if (s === 'Packaged') return 'bg-[#5e6b62] text-white'
    return 'bg-[#dde2dc] text-[#5e6b62]'
  }

  const o = selected // shorthand for modal

  return (
    <div >
      <div className="flex justify-between items-start flex-wrap gap-4 mb-5">
        <div>
          <h1 className="text-[22px] md:text-[26px] font-bold tracking-tight">WhatsApp Invoices</h1>
          <p className="text-gray-400 text-sm mt-0.5">Send invoices, track payments</p>
        </div>
        <button onClick={refreshWAOrders} className="h-10 px-4 bg-white border border-gray-200 rounded-xl text-sm font-semibold text-gray-600 hover:bg-gray-50 transition">Refresh</button>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-3 gap-3 mb-5">
        <div className="bg-gray-100 rounded-2xl p-4 text-gray-900">
          <div className="text-xs font-medium opacity-60">Pending</div><div className="text-[22px] font-bold mt-0.5"><Figure of={pending} /></div>
        </div>
        <div className="bg-gray-900 rounded-2xl p-4 text-white">
          <div className="text-xs font-medium opacity-70">Paid</div><div className="text-[22px] font-bold mt-0.5"><Figure of={paid} /></div>
        </div>
        <div className="bg-gray-900 rounded-2xl p-4 text-white">
          <div className="text-xs font-medium opacity-70">Completed</div><div className="text-[22px] font-bold mt-0.5"><Figure of={completed} /></div>
        </div>
      </div>

      {/* Search + Filters */}
      <input className="w-full h-10 px-4 bg-white rounded-xl text-sm placeholder:text-stone-300 border border-gray-100 focus:outline-none focus:ring-2 focus:ring-gray-400/30 mb-4" placeholder="Search by name, phone, or order #..." value={search} onChange={e => setSearch(e.target.value)} />

      {/* Origin filter. Hidden entirely while the shop has one branch: a
          control with a single choice is just clutter on a till. A branch that
          has been closed stays in the row, marked, because the orders it took
          are still on file and a filter it has dropped out of cannot find
          them. Order counts here come from the newest few hundred orders
          only, so they are no basis for deciding what to show. */}
      {branches.length > 1 && (
        <div className="flex gap-1.5 mb-3 overflow-x-auto scrollbar-hide">
          <button onClick={() => setBranchFilter('all')}
            className={`h-8 px-4 rounded-full text-xs font-semibold whitespace-nowrap transition ${branchFilter === 'all' ? 'bg-gray-900 text-white' : 'bg-white text-stone-400'}`}>
            All branches
          </button>
          {branches.map(b => (
            <button key={b.id} onClick={() => setBranchFilter(b.id)}
              className={`h-8 px-4 rounded-full text-xs font-semibold whitespace-nowrap transition ${branchFilter === b.id ? 'bg-gray-900 text-white' : 'bg-white text-stone-400'}`}>
              {b.display_name || b.name}{branchIsOpen(b) ? '' : ' · closed'}
            </button>
          ))}
        </div>
      )}

      <div className="flex gap-1.5 mb-3 overflow-x-auto scrollbar-hide">
        {['Pending', 'Paid', 'Completed', 'Cancelled', 'all'].map(f => (
          <button key={f} onClick={() => setWAFilter(f)}
            className={`h-8 px-4 rounded-full text-xs font-semibold whitespace-nowrap transition ${waFilter === f ? ('bg-gray-900 text-white') : 'bg-white text-stone-400'}`}>
            {f === 'all' ? 'All' : f}
          </button>
        ))}
      </div>

      <div className="flex gap-1.5 mb-5 overflow-x-auto scrollbar-hide">
        {[
          { k: 'all', label: 'All sources' },
          { k: 'whatsapp', label: 'WhatsApp' },
          { k: 'web', label: 'Website' },
          { k: 'walkin', label: 'Walk-in' },
          { k: 'awaiting-payment', label: `Awaiting payment${awaitingCount ? ` (${awaitingCount})` : ''}` },
          { k: 'needs-address', label: 'Needs address' },
        ].map(f => (
          <button key={f.k} onClick={() => setSrcFilter(f.k)}
            className={`h-8 px-4 rounded-full text-xs font-semibold whitespace-nowrap transition ${srcFilter === f.k ? (f.k === 'needs-address' || f.k === 'awaiting-payment' ? 'bg-amber-500 text-white' : 'bg-[#0e7c86] text-white') : 'bg-white text-stone-400'}`}>
            {f.label}
          </button>
        ))}
      </div>

      {/* Orders — clickable cards */}
      <div className="space-y-3">
        {sorted.length === 0 && (
          <div className="text-center py-16">
            <p className="text-stone-400 text-sm">No invoices found</p>
            <p className="text-stone-300 text-xs mt-1">Go to POS to create and send one</p>
          </div>
        )}
        {sorted.map(order => (
          <div key={order.id} onClick={() => setSelected(order)} className="bg-white rounded-2xl overflow-hidden cursor-pointer hover:bg-stone-50/50 transition border border-transparent hover:border-stone-200">
            <div className="p-4">
              <div className="flex items-center justify-between mb-2.5">
                <div>
                  <div className="text-sm font-bold flex items-center gap-2">
                    {order.customerName || 'Customer'}
                    {order.source === 'web' && <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-blue-50 text-blue-600">WEB</span>}
                    {order.source === 'whatsapp' && <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-[#0e7c86]/10 text-[#0e7c86]">WHATSAPP</span>}
                    {order.source === 'walkin' && <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-stone-100 text-stone-500">WALK-IN</span>}
                    {/* Origin, shown only when it is NOT the default branch.
                        Tagging every main-branch order would put a badge on almost
                        every row and teach people to stop reading them; the
                        ones that need noticing are the ones that differ. */}
                    {(() => {
                      const b = branches.find(x => x.id === order.branchId)
                      if (!b || b.is_default) return null
                      return <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-gray-900 text-white">{b.code}</span>
                    })()}
                    {order.source === 'whatsapp' && !order.detailsFilled && !order.address && <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-amber-50 text-amber-600">NO ADDRESS</span>}
                  </div>
                  <div className="text-xs text-stone-400 mt-0.5">{order.orderNo} · {fmtDateTime(order.date)}</div>
                  {/* What the automated chaser has already done. Staff had no way to
                      tell an order chased four times from one nobody had touched, so
                      they would chase it again by hand. */}
                  {(() => {
                    const chase = chaseSummary(order)
                    if (!chase) return null
                    return (
                      <div className={`text-[11px] mt-1 font-semibold ${chase.count ? 'text-stone-500' : 'text-amber-600'}`}>
                        {chase.count > 0 && <span className="mr-1">{chase.sent.join(' ')}</span>}
                        {chase.text}
                      </div>
                    )
                  })()}
                </div>
                <span className={`px-3 py-1.5 rounded-lg text-[11px] font-bold ${statusColor(order.status)}`}>{order.status}</span>
              </div>
              <div className="text-xs text-stone-400 mb-2 flex items-center gap-2 flex-wrap">
                <span>{order.items.length} item{order.items.length !== 1 ? 's' : ''}</span>
                {order.deliveryStatus && (
                  <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${deliveryColor(order.deliveryStatus)}`}>{order.deliveryStatus}</span>
                )}
                {order.deliveryGuy && <span className="text-[10px]">· {order.deliveryGuy}</span>}
                {order.notes && order.notes.includes('PICKUP') && <span className="text-[10px] font-bold text-amber-600">PICKUP</span>}
                {order.notes && order.notes.includes('DELIVERY') && <span className="text-[10px] font-bold text-blue-600">DELIVERY</span>}
              </div>
              <div className="flex items-center justify-between pt-2.5 border-t border-stone-100">
                <div className="text-lg font-bold">{money(order.total)}</div>
                <span className="text-xs font-medium text-gray-700">View details</span>
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Order Detail Modal */}
      <Modal open={!!selected} onClose={() => { setSelected(null); setEditDelivery(false) }} title="Order Details">
        {o && (
          <div className="space-y-4">
            {/* Status + Order No */}
            <div className="flex items-center justify-between">
              <div>
                <div className="text-lg font-bold">{o.orderNo}</div>
                <div className="text-xs text-gray-400">{fmtDateTime(o.date)}</div>
              </div>
              <span className={`px-4 py-1.5 rounded-full text-xs font-bold ${statusColor(o.status)}`}>{o.status}</span>
            </div>

            {/* Customer + Delivery Info */}
            <div className="bg-gray-50 rounded-xl p-4">
              <div className="flex items-center justify-between mb-2">
                <div className="text-xs text-gray-400 uppercase tracking-wider font-semibold">Customer & Delivery</div>
                {!editDelivery && (
                  <button onClick={() => startEditDelivery(o)} className="text-xs font-semibold text-gray-500 hover:text-gray-800 transition">Edit</button>
                )}
              </div>

              {editDelivery ? (
                <div className="space-y-3">
                  <div>
                    <label className="text-[11px] text-gray-400 block mb-1">Name</label>
                    <input className="w-full h-10 px-3 bg-white border border-gray-200 rounded-lg text-sm focus:outline-none focus:border-gray-400" value={editName} onChange={e => setEditName(e.target.value)} placeholder="Customer name" />
                  </div>
                  <div>
                    <label className="text-[11px] text-gray-400 block mb-1">Phone</label>
                    <input className="w-full h-10 px-3 bg-white border border-gray-200 rounded-lg text-sm focus:outline-none focus:border-gray-400" value={editPhone} onChange={e => setEditPhone(e.target.value)} placeholder="0XX XXX XXXX" />
                  </div>
                  <div>
                    <label className="text-[11px] text-gray-400 block mb-1">Delivery Address</label>
                    <textarea className="w-full h-20 px-3 py-2 bg-white border border-gray-200 rounded-lg text-sm focus:outline-none focus:border-gray-400 resize-none" value={editAddress} onChange={e => setEditAddress(e.target.value)} placeholder="Region, city, area, landmark..." />
                  </div>
                  <div>
                    <label className="text-[11px] text-gray-400 block mb-1">Notes (optional)</label>
                    <input className="w-full h-10 px-3 bg-white border border-gray-200 rounded-lg text-sm focus:outline-none focus:border-gray-400" value={editNotes} onChange={e => setEditNotes(e.target.value)} placeholder="Special instructions..." />
                  </div>
                  <div className="flex gap-2 pt-1">
                    <button onClick={saveDeliveryDetails} className="flex-1 h-10 bg-gray-900 text-white rounded-lg text-sm font-semibold active:scale-[.98] transition">Save</button>
                    <button onClick={() => setEditDelivery(false)} className="flex-1 h-10 bg-white border border-gray-200 text-gray-600 rounded-lg text-sm font-semibold active:scale-[.98] transition">Cancel</button>
                  </div>
                </div>
              ) : (
                <div>
                  <div className="text-sm font-bold">{o.customerName || 'No name'}</div>
                  <div className="text-sm text-gray-500">{o.customerPhone || 'No phone'}</div>
                  {o.address ? (
                    <div className="text-sm font-semibold text-gray-700 mt-2 bg-white rounded-lg p-3 border border-gray-100">{o.address}</div>
                  ) : (
                    <button onClick={() => startEditDelivery(o)} className="mt-2 w-full h-10 bg-white border-2 border-dashed border-gray-200 rounded-lg text-sm text-gray-400 font-medium hover:border-gray-300 hover:text-gray-500 transition">
                      + Add delivery address
                    </button>
                  )}
                  {o.notes && o.notes !== 'Invoice from POS' && o.notes !== 'USSD order' && <div className="text-xs text-gray-400 mt-2 italic">{o.notes}</div>}
                </div>
              )}
            </div>

            {/* Items */}
            <div className="bg-gray-50 rounded-xl overflow-hidden">
              <div className="px-4 py-2.5 border-b border-gray-200/50">
                <div className="text-xs text-gray-400 uppercase tracking-wider font-semibold">Items ({o.items.length})</div>
              </div>
              {o.items.map((it, i) => (
                <div key={i} className="flex justify-between items-center px-4 py-3 border-b border-gray-100 last:border-0">
                  <div>
                    <div className="text-sm font-semibold">{it.name}</div>
                    <div className="text-xs text-gray-400">{it.qty} × {money(it.price)}</div>
                  </div>
                  <div className="text-sm font-bold">{money(it.lineTotal || it.price * it.qty)}</div>
                </div>
              ))}
              <div className="flex justify-between px-4 py-3 bg-gray-100/50">
                <span className="text-sm font-bold">Total</span>
                <span className="text-lg font-bold">{money(o.total)}</span>
              </div>
            </div>

            {/* USSD Payment Code */}
            {o.ussdCode && (
              <div className="bg-gray-50 rounded-xl p-4 border border-gray-200">
                <div className="text-xs text-gray-500 uppercase tracking-wider mb-2 font-semibold">USSD Payment Code</div>
                <div className="flex items-center justify-between">
                  <div className="text-lg font-bold text-gray-900 font-mono tracking-wider">*920*141*{o.ussdCode}#</div>
                  <button onClick={(e) => { e.stopPropagation(); navigator.clipboard?.writeText(`*920*141*${o.ussdCode}#`); toast.success('USSD code copied!') }}
                    className="h-9 px-4 bg-gray-500 text-white rounded-lg text-xs font-bold active:scale-95 transition">Copy</button>
                </div>
              </div>
            )}

            {/* Payment Info */}
            {o.paystackRef && (
              <div className="bg-gray-50 rounded-xl p-4">
                <div className="text-xs text-gray-400 uppercase tracking-wider mb-2 font-semibold">Payment</div>
                <div className="text-sm text-gray-600">Paystack Ref: <span className="font-mono font-semibold">{o.paystackRef}</span></div>
                {o.paidAt && <div className="text-sm text-gray-500 mt-1">Paid: {fmtDateTime(o.paidAt)}</div>}
              </div>
            )}

            {/* Processed Info */}
            {o.processedBy && (
              <div className="bg-gray-50 rounded-xl p-4">
                <div className="text-xs text-gray-400 uppercase tracking-wider mb-2 font-semibold">Processed</div>
                <div className="text-sm text-gray-600">By: <span className="font-semibold">{o.processedBy}</span></div>
                {o.processedAt && <div className="text-sm text-gray-500 mt-1">{fmtDateTime(o.processedAt)}</div>}
              </div>
            )}

            {/* Delivery Tracking Pipeline */}
            {o.trackingNo && (
              <div className="bg-gray-50 rounded-xl p-4">
                <div className="flex items-center justify-between mb-3">
                  <div className="text-xs text-gray-400 uppercase tracking-wider font-semibold">Delivery Tracking</div>
                  <div className="text-xs font-bold font-mono text-gray-500">{o.trackingNo}</div>
                </div>

                {/* Pipeline steps */}
                <div className="flex items-center gap-1 mb-3">
                  {(() => {
                    const ds = o.deliveryStatus || ''
                    const isPickup = ds === 'Picked Up'
                    const steps = isPickup
                      ? ['Paid', 'Packaged', 'Picked Up']
                      : ['Paid', 'Packaged', 'Dispatched', 'Delivered']
                    const stageMap = isPickup
                      ? { '': 0, 'Packaged': 1, 'Picked Up': 2 }
                      : { '': 0, 'Packaged': 1, 'Out for Delivery': 2, 'Delivered': 3 }
                    const currentIdx = stageMap[ds] ?? 0
                    return steps.map((label, i) => (
                      <div key={label} className="flex-1 flex flex-col items-center">
                        <div className={`w-full h-[4px] rounded-full ${i <= currentIdx ? 'bg-gray-900' : 'bg-gray-200'}`} />
                        <div className={`text-[9px] mt-1 font-semibold ${i <= currentIdx ? 'text-gray-900' : 'text-gray-300'}`}>{label}</div>
                      </div>
                    ))
                  })()}
                </div>

                {/* Current status detail */}
                <div className="flex items-center justify-between">
                  <span className={`px-2.5 py-1 rounded-lg text-[10px] font-bold ${deliveryColor(o.deliveryStatus)}`}>
                    {o.deliveryStatus || 'Awaiting packaging'}
                  </span>
                  <div className="text-right">
                    {o.deliveryGuy && <div className="text-[11px] text-gray-500">By: {o.deliveryGuy}</div>}
                    {o.deliveredAt && <div className="text-[10px] text-gray-400">{fmtDateTime(o.deliveredAt)}</div>}
                  </div>
                </div>
              </div>
            )}

            {/* Actions */}
            {statusIs(o.status, ['Pending', 'Awaiting Payment']) && (
              <div className="space-y-2 pt-2">
                <button onClick={() => resendInvoice(o)} className="w-full h-12 bg-[#25d366] text-white rounded-xl text-sm font-bold active:scale-[.98] transition">Resend Invoice</button>
                <div className="flex gap-2">
                  <button onClick={() => copyLink(o)} className="flex-1 h-11 bg-gray-100 text-gray-700 rounded-xl text-sm font-semibold active:scale-[.98] transition">Copy Link</button>
                  {o.ussdCode && <button onClick={() => { navigator.clipboard?.writeText(`*920*141*${o.ussdCode}#`); toast.success('USSD code copied!') }} className="flex-1 h-11 bg-gray-800 text-white rounded-xl text-sm font-semibold active:scale-[.98] transition">Copy USSD</button>}
                  <button onClick={() => cancel(o.id)} className="flex-1 h-11 bg-white text-red-500 rounded-xl text-sm font-semibold active:scale-[.98] transition border border-red-200">Cancel</button>
                </div>
                <button onClick={() => markPaid(o)} className="w-full h-11 bg-white border border-gray-300 text-gray-700 rounded-xl text-sm font-semibold active:scale-[.98] transition">
                  Payment received — mark as Paid
                </button>
              </div>
            )}

            {statusIs(o.status, ['Paid', 'Completed']) && (
              <div className="space-y-2 pt-2">

                {/* Step 1: Process & Package */}
                {(!o.deliveryStatus || o.deliveryStatus === '') && o.status === 'Paid' && (
                  <button onClick={() => markPackaged(o.id)} className="w-full h-12 bg-gray-900 text-white rounded-xl text-sm font-bold active:scale-[.98] transition">Process & Package</button>
                )}
                {(!o.deliveryStatus || o.deliveryStatus === '') && o.status === 'Completed' && (
                  <button onClick={() => markPackaged(o.id)} className="w-full h-12 bg-gray-900 text-white rounded-xl text-sm font-bold active:scale-[.98] transition">Mark as Packaged</button>
                )}

                {/* Step 2: Choose dispatch method */}
                {o.deliveryStatus === 'Packaged' && (
                  <>
                    <p className="text-[11px] text-gray-400 font-medium pt-1">How is this order leaving?</p>
                    <button onClick={async () => {
                      const guy = await askText('Dispatch order', 'Delivery person name:')
                      if (guy) markDispatched(o.id, guy)
                    }} className="w-full h-11 bg-gray-900 text-white rounded-xl text-sm font-bold active:scale-[.98] transition">Send with our delivery</button>
                    <div className="flex gap-2">
                      <button onClick={() => markPickedUp(o.id, 'self')} className="flex-1 h-11 bg-gray-100 text-gray-800 rounded-xl text-sm font-semibold active:scale-[.98] transition">Customer pickup</button>
                      <button onClick={() => markPickedUp(o.id, 'rider')} className="flex-1 h-11 bg-gray-100 text-gray-800 rounded-xl text-sm font-semibold active:scale-[.98] transition">Rider pickup</button>
                    </div>
                  </>
                )}

                {/* Step 3: Out for delivery — show status + print sticker */}
                {o.deliveryStatus === 'Out for Delivery' && (
                  <div className="bg-gray-50 rounded-xl p-4 text-center border border-gray-100">
                    <div className="text-sm font-semibold text-gray-700">Out for delivery</div>
                    <div className="text-xs text-gray-400 mt-1">With: {o.deliveryGuy || 'delivery personnel'}</div>
                    <div className="text-[11px] text-gray-300 mt-1">Awaiting QR scan confirmation at destination</div>
                  </div>
                )}

                {/* Final: Delivered or Picked Up */}
                {(o.deliveryStatus === 'Delivered' || o.deliveryStatus === 'Picked Up') && (
                  <div className="bg-gray-50 rounded-xl p-4 text-center border border-gray-100">
                    <div className="text-sm font-semibold text-gray-900">{o.deliveryStatus === 'Picked Up' ? 'Collected' : 'Delivered'}</div>
                    <div className="text-xs text-gray-400 mt-1">
                      {o.deliveryGuy && `By: ${o.deliveryGuy}`}
                      {o.deliveredAt && ` · ${fmtDateTime(o.deliveredAt)}`}
                    </div>
                  </div>
                )}

                {/* Print Sticker — available from packaged until delivered */}
                {o.deliveryStatus && o.deliveryStatus !== '' && o.deliveryStatus !== 'Delivered' && o.deliveryStatus !== 'Picked Up' && (
                  <button onClick={() => printSticker(o)} className="w-full h-10 bg-white text-gray-600 rounded-xl text-[13px] font-semibold active:scale-[.98] transition border border-gray-200">Print delivery sticker</button>
                )}
              </div>
            )}

            {statusIs(o.status, ['Cancelled']) && (
              <div className="pt-2">
                <div className="w-full py-3 bg-gray-50 text-gray-400 rounded-xl text-sm font-medium text-center border border-gray-100">Order cancelled</div>
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  )
}
