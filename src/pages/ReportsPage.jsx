import { useState, useEffect } from 'react'
import { useStore } from '../hooks/useStore'
import { money, num, today, weekStartDate, monthStart, isoDate, fmtDate } from '../lib/utils'
import { branchesForHistory, branchIsOpen } from '../lib/branchLifecycle'

// min-w-0 is load-bearing. Every Section is a grid item, and a grid item
// defaults to `min-width: auto`, which resolves to its MIN-CONTENT width --
// so a card refuses to shrink to its track and pushes the page out instead.
// Measured on a Pixel 9 Pro XL: the grid was 416px wide and this card was
// 622px, which is what dragged the whole Reports page into horizontal
// scrolling (scrollWidth 638 against a 448px viewport). Nothing above it was
// a scroll container, so the page itself had to move.
const Section = ({ title, children, action }) => (
  <div className="bg-white rounded-xl border border-gray-200/80 min-w-0">
    <div className="flex items-center justify-between px-5 py-3.5 border-b border-gray-100">
      <h3 className="text-[13px] font-bold text-gray-700 uppercase tracking-wide">{title}</h3>
      {action}
    </div>
    <div className="p-5">{children}</div>
  </div>
)

// A compact KPI cell for the top summary strip (not a floating card).
const Kpi = ({ label, value, sub, accent }) => (
  <div className="px-5 py-4 border-r border-gray-100 last:border-r-0">
    <div className="text-[11px] text-gray-400 font-medium uppercase tracking-wide">{label}</div>
    <div className={`text-xl md:text-2xl font-bold mt-1 tabular-nums ${accent || 'text-gray-900'}`}>{value}</div>
    {sub && <div className="text-[11px] text-gray-400 mt-0.5">{sub}</div>}
  </div>
)

export default function ReportsPage() {
  const { sales, expenses, refunds, branches, waOrders, tillBranchId } = useStore()
  const [tab, setTab] = useState('today')

  // All Branches | Main | Ho. Starts on whichever branch the switcher is set
  // to, so "switch to Ho, open Reports" reads Ho's figures -- but the owner
  // has to be able to see the whole business too, so All Branches is one tap
  // away and is what the combined totals have always meant.
  //
  // Expenses and refunds are NOT branch-stamped in the data, so a per-branch
  // view cannot honestly split them. It says so rather than quietly dividing
  // them or showing the group's figure against one branch's name.
  const [branchView, setBranchView] = useState(() => tillBranchId || 'all')
  useEffect(() => { setBranchView(tillBranchId || 'all') }, [tillBranchId])
  const viewBranch = branches.find(b => b.id === branchView) || null
  const oneBranch = !!viewBranch

  const t = today(), ws = weekStartDate(), ms = monthStart()

  const filterSales = (list) => {
    if (tab === 'today') return list.filter(s => isoDate(s.date) === t)
    if (tab === 'week') return list.filter(s => isoDate(s.date) >= ws && isoDate(s.date) <= t)
    if (tab === 'month') return list.filter(s => isoDate(s.date) >= ms && isoDate(s.date) <= t)
    return list // overall
  }
  const filterByDate = (list, dateFn) => {
    if (tab === 'today') return list.filter(e => dateFn(e) === t)
    if (tab === 'week') return list.filter(e => dateFn(e) >= ws && dateFn(e) <= t)
    if (tab === 'month') return list.filter(e => dateFn(e) >= ms && dateFn(e) <= t)
    return list
  }

  const inView = (branchId) => !oneBranch || branchId === viewBranch.id
  const fSales = filterSales(sales.filter(s => !s.voided && inView(s.branchId)))

  // Per-branch performance. Consolidated totals above are untouched -- this
  // is a breakdown of the same figures, not a second set of books, which is
  // the whole point of one catalogue and one stock pool.
  //
  // Inventory is deliberately absent: stock is central, and showing it per
  // branch would imply Ho holds its own, which is exactly the impression the
  // business does not want.
  //
  // A closed branch stays here for as long as it has anything on file. An
  // owner who shuts Ho at the end of the campaign still has to be able to see
  // what Ho took -- dropping the row would read as if the money had gone.
  const byBranch = (() => {
    if (!Array.isArray(branches) || branches.length < 2) return []
    const salesIn = (b) => fSales.filter(x => x.branchId === b.id)
    const ordersIn = (b) => (waOrders || []).filter(o => o.branchId === b.id)
    const recorded = (b) => salesIn(b).length + ordersIn(b).length
    return branchesForHistory(branches, recorded).map(b => {
      const mine = salesIn(b)
      const revenue = mine.reduce((a, x) => a + num(x.total), 0)
      const units = mine.reduce((a, x) => a + (x.items || []).reduce((n, it) => n + num(it.qty), 0), 0)
      return {
        id: b.id,
        name: b.display_name || b.name,
        code: b.code,
        open: branchIsOpen(b),
        sales: mine.length,
        revenue,
        units,
        orders: ordersIn(b).length,
        aov: mine.length ? revenue / mine.length : 0,
      }
    })
  })()
  const fExpenses = filterByDate(expenses, e => isoDate(e.date))
  const fRefunds = filterByDate(refunds, r => isoDate(r.date))

  const totalRev = fSales.reduce((a, s) => a + s.total, 0)
  const totalProfit = fSales.reduce((a, s) => a + s.profit, 0)
  const totalDiscount = fSales.reduce((a, s) => a + s.discount, 0)
  const totalExp = fExpenses.reduce((a, e) => a + e.amount, 0)
  const totalRefAmt = fRefunds.reduce((a, r) => a + r.refundAmount, 0)
  const netCashFlow = totalRev - totalExp - totalRefAmt

  const cashSales = fSales.filter(s => s.payment === 'Cash')
  const momoSales = fSales.filter(s => s.payment === 'Momo' || s.payment === 'Paystack')
  const splitSales = fSales.filter(s => s.payment === 'Split')
  const cashTotal = cashSales.reduce((a, s) => a + s.total, 0) + splitSales.reduce((a, s) => a + (s.splitCash || 0), 0)
  const momoTotal = momoSales.reduce((a, s) => a + s.total, 0) + splitSales.reduce((a, s) => a + (s.splitMomo || 0), 0)

  const retailSales = fSales.filter(s => s.type === 'Retail')
  const wholesaleSales = fSales.filter(s => s.type === 'Wholesale')
  const waSales = fSales.filter(s => s.type === 'WhatsApp')
  // Web-shop sales are recorded as 'Online' by complete_wa_order. Without this
  // row their revenue was counted in the totals but invisible in the breakdown.
  const onlineSales = fSales.filter(s => s.type === 'Online')

  // Top selling products
  const prodMap = {}
  fSales.forEach(s => s.items?.forEach(it => {
    const key = it.name || it.productId
    if (!prodMap[key]) prodMap[key] = { name: it.name, qty: 0, revenue: 0 }
    prodMap[key].qty += num(it.qty)
    prodMap[key].revenue += num(it.price) * num(it.qty)
  }))
  const topProducts = Object.values(prodMap).sort((a, b) => b.qty - a.qty).slice(0, 15)
  const maxQty = topProducts[0]?.qty || 1

  // Daily breakdown
  const dayMap = {}
  fSales.forEach(s => {
    const d = isoDate(s.date)
    if (!dayMap[d]) dayMap[d] = { date: d, sales: 0, revenue: 0, profit: 0, cash: 0, momo: 0 }
    dayMap[d].sales++
    dayMap[d].revenue += s.total
    dayMap[d].profit += s.profit
    if (s.payment === 'Cash') dayMap[d].cash += s.total
    else if (s.payment === 'Momo' || s.payment === 'Paystack') dayMap[d].momo += s.total
    else if (s.payment === 'Split') { dayMap[d].cash += (s.splitCash || 0); dayMap[d].momo += (s.splitMomo || 0) }
  })
  const days = Object.values(dayMap).sort((a, b) => b.date.localeCompare(a.date))

  // Expense categories
  const expCatMap = {}
  fExpenses.forEach(e => {
    const cat = e.category || 'Other'
    if (!expCatMap[cat]) expCatMap[cat] = { category: cat, total: 0, count: 0 }
    expCatMap[cat].total += e.amount
    expCatMap[cat].count++
  })
  const expCats = Object.values(expCatMap).sort((a, b) => b.total - a.total)

  // Staff performance
  const staffMap = {}
  fSales.forEach(s => {
    const name = s.cashier || 'Unknown'
    if (!staffMap[name]) staffMap[name] = { name, sales: 0, revenue: 0 }
    staffMap[name].sales++
    staffMap[name].revenue += s.total
  })
  const staffPerf = Object.values(staffMap).sort((a, b) => b.revenue - a.revenue)

  // Excel/Sheets treat a leading = + - @ as a formula. Product names and
  // customer notes are free text from the DB, so neutralise them on export.
  const csvCell = (v) => {
    const str = String(v ?? '')
    const safe = /^[=+\-@\t\r]/.test(str) ? "'" + str : str
    return '"' + safe.replace(/"/g, '""') + '"'
  }

  const exportCsv = () => {
    const rows = [['Date','Receipt','Customer','Staff','Payment','Type','Items','Subtotal','Discount','Total','Profit']]
    fSales.forEach(s => rows.push([isoDate(s.date), s.receiptNo, s.customer, s.cashier, s.payment, s.type, (s.items||[]).map(i=>i.name).join('; '), s.total+s.discount, s.discount, s.total, s.profit]))
    rows.push([]); rows.push(['','','','','','','TOTAL','',totalDiscount,totalRev,totalProfit])
    const csv = rows.map(r => r.map(csvCell).join(',')).join('\n')
    const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url; a.download = `bedtime-report-${tab}-${today()}.csv`
    document.body.appendChild(a); a.click(); a.remove()
    URL.revokeObjectURL(url)
  }

  const tabs = [
    { id: 'today', label: 'Today' },
    { id: 'week', label: 'This Week' },
    { id: 'month', label: 'This Month' },
    { id: 'overall', label: 'Overall' },
  ]

  return (
    <div >
      <div className="flex justify-between items-start flex-wrap gap-3 mb-5">
        <div>
          <h1 className="text-[22px] md:text-[26px] font-bold tracking-tight">Reports</h1>
          <p className="text-gray-400 text-sm mt-0.5">Business analytics & insights</p>
        </div>
        <button onClick={exportCsv} className="h-10 px-4 bg-[#16181d] text-white rounded-xl text-sm font-semibold hover:bg-[#2a2d34] active:scale-[.97] transition">
          Export CSV
        </button>
      </div>

      {/* Period control — segmented */}
      <div className="inline-flex bg-gray-100 rounded-lg p-1 mb-6">
        {tabs.map(tb => (
          <button key={tb.id} onClick={() => setTab(tb.id)}
            className={`h-9 px-4 rounded-md text-[13px] font-semibold whitespace-nowrap transition-all ${tab === tb.id ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}>
            {tb.label}
          </button>
        ))}
      </div>

      {/* Branch view. Hidden while there is only one branch to look at. */}
      {branches.length > 1 && (
        <div className="inline-flex bg-gray-100 rounded-lg p-1 mb-6 ml-0 md:ml-3 flex-wrap">
          <button onClick={() => setBranchView('all')}
            className={`h-9 px-4 rounded-md text-[13px] font-semibold whitespace-nowrap transition-all ${branchView === 'all' ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}>
            All Branches
          </button>
          {branches.map(b => (
            <button key={b.id} onClick={() => setBranchView(b.id)}
              className={`h-9 px-4 rounded-md text-[13px] font-semibold whitespace-nowrap transition-all ${branchView === b.id ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}>
              {b.display_name || b.name}
            </button>
          ))}
        </div>
      )}

      {oneBranch && (
        <p className="text-[11px] text-gray-400 mb-4 -mt-2">
          Showing {viewBranch.display_name || viewBranch.name} only. Expenses and refunds are
          recorded for the business as a whole, not per branch, so those figures stay group-wide.
        </p>
      )}

      {/* Summary strip — unified, not scattered cards */}
      <div className="bg-white rounded-xl border border-gray-200/80 mb-5 overflow-hidden">
        <div className="grid grid-cols-2 md:grid-cols-4 divide-x divide-y md:divide-y-0 divide-gray-100">
          <Kpi label="Total Revenue" value={money(totalRev)} sub={fSales.length + ' sales'} />
          <Kpi label="Gross Profit" value={money(totalProfit)} accent="text-green-600" />
          <Kpi label="Expenses" value={money(totalExp)} sub={fExpenses.length + ' entries'} accent="text-red-500" />
          <Kpi label="Net Cash Flow" value={money(netCashFlow)} accent={netCashFlow >= 0 ? 'text-green-600' : 'text-red-500'} />
        </div>
      </div>
      <div className="bg-white rounded-xl border border-gray-200/80 mb-6 overflow-hidden">
        <div className="grid grid-cols-2 md:grid-cols-4 divide-x divide-y md:divide-y-0 divide-gray-100">
          <Kpi label="Cash Collected" value={money(cashTotal)} sub={cashSales.length + ' sales'} accent="text-green-600" />
          <Kpi label="Momo Collected" value={money(momoTotal)} sub={momoSales.length + ' sales'} accent="text-amber-600" />
          <Kpi label="Refunds" value={money(totalRefAmt)} sub={fRefunds.length + ' refunds'} accent="text-violet-500" />
          <Kpi label="Discounts Given" value={money(totalDiscount)} accent="text-gray-500" />
        </div>
      </div>

      <div className="grid md:grid-cols-2 gap-5 mb-5">
        {/* Payment Breakdown */}
        <Section title="Payment Breakdown">
          <div className="space-y-3">
            {[
              { label: 'Cash', count: cashSales.length, amount: cashTotal, color: 'bg-gray-800', pct: totalRev ? (cashTotal / totalRev * 100) : 0 },
              { label: 'Mobile Money', count: momoSales.length, amount: momoTotal, color: 'bg-gray-500', pct: totalRev ? (momoTotal / totalRev * 100) : 0 },
              { label: 'Split', count: splitSales.length, amount: splitSales.reduce((a, s) => a + s.total, 0), color: 'bg-gray-300', pct: totalRev ? (splitSales.reduce((a, s) => a + s.total, 0) / totalRev * 100) : 0 },
            ].map((p, i) => (
              <div key={i}>
                <div className="flex justify-between text-sm mb-1.5">
                  <span className="font-semibold text-gray-700">{p.label} <span className="text-gray-400 font-normal">({p.count})</span></span>
                  <span className="font-bold">{money(p.amount)} <span className="text-gray-400 text-xs">({p.pct.toFixed(0)}%)</span></span>
                </div>
                <div className="w-full h-2.5 bg-gray-100 rounded-full overflow-hidden">
                  <div className={`h-full rounded-full ${p.color} transition-all`} style={{ width: Math.max(1, p.pct) + '%' }} />
                </div>
              </div>
            ))}
          </div>
        </Section>

        {/* Sales Type Breakdown */}
        <Section title="Sales Type">
          <div className="space-y-3">
            {[
              { label: 'Retail', count: retailSales.length, amount: retailSales.reduce((a, s) => a + s.total, 0), color: 'bg-gray-800' },
              { label: 'Wholesale', count: wholesaleSales.length, amount: wholesaleSales.reduce((a, s) => a + s.total, 0), color: 'bg-amber-500' },
              { label: 'WhatsApp', count: waSales.length, amount: waSales.reduce((a, s) => a + s.total, 0), color: 'bg-green-500' },
              { label: 'Online shop', count: onlineSales.length, amount: onlineSales.reduce((a, s) => a + s.total, 0), color: 'bg-[#0e7c86]' },
            ].map((p, i) => (
              <div key={i} className="flex items-center justify-between p-3 bg-gray-50 rounded-xl">
                <div className="flex items-center gap-3">
                  <div className={`w-3 h-3 rounded-full ${p.color}`} />
                  <span className="text-sm font-semibold text-gray-700">{p.label}</span>
                </div>
                <div className="text-right">
                  <div className="text-sm font-bold">{money(p.amount)}</div>
                  <div className="text-xs text-gray-400">{p.count} sales</div>
                </div>
              </div>
            ))}
          </div>
        </Section>
      </div>

      <div className="grid md:grid-cols-2 gap-5 mb-5">
        {/* Branch performance. Rendered only when there is more than one
            branch, so a single-branch shop sees the report it always had. */}
        {/* Only in the combined view. Narrowed to one branch the other rows
            would all read zero, which looks like a shop that stopped selling
            rather than a filter that is doing its job. */}
        {!oneBranch && byBranch.length > 1 && (
          <Section title="By Branch">
            <div className="space-y-2.5">
              {byBranch.map(b => (
                <div key={b.id} className="flex items-center gap-3">
                  <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-gray-900 text-white flex-shrink-0">{b.code}</span>
                  <div className="flex-1 min-w-0">
                    <div className="flex justify-between items-baseline gap-2 min-w-0">
                      <span className="text-sm font-semibold text-gray-700 truncate min-w-0">
                        {b.name}
                        {!b.open && <span className="ml-1.5 text-[10px] font-bold text-amber-600 uppercase tracking-wide">closed</span>}
                      </span>
                      <span className="text-sm font-bold text-gray-900 whitespace-nowrap shrink-0">{money(b.revenue)}</span>
                    </div>
                    <div className="text-[11px] text-gray-400 mt-0.5">
                      {b.sales} sale{b.sales === 1 ? '' : 's'} · {b.orders} order{b.orders === 1 ? '' : 's'} · {b.units} item{b.units === 1 ? '' : 's'} · avg {money(b.aov)}
                    </div>
                  </div>
                </div>
              ))}
            </div>
            <p className="text-[11px] text-gray-400 mt-3 pt-3 border-t border-gray-100">
              Stock is central: every branch sells from one inventory, so there is no per-branch stock figure.
              A closed branch keeps its history here.
            </p>
          </Section>
        )}

        {/* Top Selling Products */}
        <Section title="Top Selling Products">
          {topProducts.length === 0 ? <p className="text-gray-400 text-sm text-center py-4">No sales data</p> : (
            <div className="space-y-2.5">
              {topProducts.map((p, i) => (
                <div key={i} className="flex items-center gap-3">
                  <span className={`w-7 h-7 rounded-lg flex items-center justify-center text-xs font-bold ${i < 3 ? 'bg-gray-800 text-white' : 'bg-gray-100 text-gray-500'}`}>{i + 1}</span>
                  <div className="flex-1 min-w-0">
                    {/* min-w-0 on BOTH the row and the truncating span.
                        `truncate` sets white-space:nowrap, and a flex item
                        defaults to min-width:auto -- which for nowrap text is
                        the width of the whole string. So the span refused to
                        shrink and this card grew to whatever the longest
                        product name needed. Measured on the Pixel: the card
                        reached 622px inside a 448px viewport and dragged the
                        entire Reports page into horizontal scrolling, because
                        nothing above it was a scroll container. The ellipsis
                        could never appear either, which is the tell. */}
                    <div className="flex justify-between items-baseline mb-1 gap-2 min-w-0">
                      <span className="text-sm font-semibold text-gray-700 truncate min-w-0">{p.name}</span>
                      <span className="text-xs text-gray-400 whitespace-nowrap shrink-0">{p.qty} sold • {money(p.revenue)}</span>
                    </div>
                    <div className="w-full h-1.5 bg-gray-100 rounded-full overflow-hidden">
                      <div className="h-full bg-gray-800 rounded-full transition-all" style={{ width: (p.qty / maxQty * 100) + '%' }} />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Section>

        {/* Expense Breakdown */}
        <Section title="Expense Categories">
          {expCats.length === 0 ? <p className="text-gray-400 text-sm text-center py-4">No expenses</p> : (
            <div className="space-y-2.5">
              {expCats.map((c, i) => (
                <div key={i} className="flex items-center justify-between p-3 bg-gray-50 rounded-xl">
                  <div>
                    <div className="text-sm font-semibold text-gray-700">{c.category}</div>
                    <div className="text-xs text-gray-400">{c.count} entries</div>
                  </div>
                  <span className="text-sm font-bold text-red-500">{money(c.total)}</span>
                </div>
              ))}
              <div className="flex justify-between p-3 bg-red-50 rounded-xl border border-red-100">
                <span className="text-sm font-bold text-red-600">Total Expenses</span>
                <span className="text-sm font-bold text-red-600">{money(totalExp)}</span>
              </div>
            </div>
          )}
        </Section>
      </div>

      <div className="grid md:grid-cols-2 gap-5 mb-5">
        {/* Staff Performance */}
        <Section title="Staff Performance">
          {staffPerf.length === 0 ? <p className="text-gray-400 text-sm text-center py-4">No data</p> : (
            <div className="space-y-2.5">
              {staffPerf.map((s, i) => (
                <div key={i} className="flex items-center justify-between p-3 bg-gray-50 rounded-xl">
                  <div className="flex items-center gap-3">
                    <div className="w-9 h-9 rounded-full bg-gray-100 flex items-center justify-center text-gray-800 text-sm font-bold">{s.name.charAt(0)}</div>
                    <div>
                      <div className="text-sm font-semibold text-gray-700">{s.name}</div>
                      <div className="text-xs text-gray-400">{s.sales} sales</div>
                    </div>
                  </div>
                  <span className="text-sm font-bold text-gray-800">{money(s.revenue)}</span>
                </div>
              ))}
            </div>
          )}
        </Section>

        {/* Refund Summary */}
        <Section title="Refunds">
          {fRefunds.length === 0 ? <p className="text-gray-400 text-sm text-center py-4">No refunds</p> : (
            <div className="space-y-2.5">
              {fRefunds.slice(0, 8).map((r, i) => (
                <div key={i} className="flex items-center justify-between p-3 bg-gray-50 rounded-xl">
                  <div>
                    <div className="text-sm font-semibold text-violet-600">{r.refundNo}</div>
                    <div className="text-xs text-gray-400">{r.reason || '-'} • {fmtDate(r.date)}</div>
                  </div>
                  <span className="text-sm font-bold text-red-500">-{money(r.refundAmount)}</span>
                </div>
              ))}
              <div className="flex justify-between p-3 bg-gray-50 rounded-xl border border-gray-100">
                <span className="text-sm font-bold text-violet-600">Total Refunds</span>
                <span className="text-sm font-bold text-violet-600">{money(totalRefAmt)}</span>
              </div>
            </div>
          )}
        </Section>
      </div>

      {/* Daily Breakdown Table */}
      <Section title="Daily Breakdown">
        <div className="overflow-x-auto -mx-2">
          <table className="w-full min-w-[600px]">
            <thead>
              <tr>
                {['Date', 'Sales', 'Revenue', 'Cash', 'Momo', 'Profit'].map(h => (
                  <th key={h} className="p-3 bg-gray-50 text-left text-[11px] md:text-xs font-bold text-gray-400 uppercase tracking-wide first:rounded-l-xl last:rounded-r-xl">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {days.length === 0 && <tr><td colSpan={6} className="text-center py-8 text-gray-400 text-sm">No data for this period</td></tr>}
              {days.map((d, i) => (
                <tr key={i} className="border-b border-gray-50 hover:bg-gray-50/50 transition">
                  <td className="p-3 text-sm font-semibold text-gray-700">{fmtDate(d.date)}</td>
                  <td className="p-3"><span className="px-2.5 py-1 bg-gray-50 text-gray-800 rounded-lg text-xs font-bold">{d.sales}</span></td>
                  <td className="p-3 text-sm font-bold text-gray-800">{money(d.revenue)}</td>
                  <td className="p-3 text-sm font-semibold text-green-600">{money(d.cash)}</td>
                  <td className="p-3 text-sm font-semibold text-amber-600">{money(d.momo)}</td>
                  <td className="p-3 text-sm font-bold text-green-600">{money(d.profit)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {days.length > 0 && (
          <div className="flex flex-wrap gap-4 mt-4 pt-4 border-t border-gray-100">
            <div className="text-sm"><span className="text-gray-400">Total Days:</span> <span className="font-bold">{days.length}</span></div>
            <div className="text-sm"><span className="text-gray-400">Avg Revenue/Day:</span> <span className="font-bold text-gray-800">{money(totalRev / days.length)}</span></div>
            <div className="text-sm"><span className="text-gray-400">Avg Sales/Day:</span> <span className="font-bold">{(fSales.length / days.length).toFixed(1)}</span></div>
            <div className="text-sm"><span className="text-gray-400">Avg Profit/Day:</span> <span className="font-bold text-green-600">{money(totalProfit / days.length)}</span></div>
          </div>
        )}
      </Section>
    </div>
  )
}
