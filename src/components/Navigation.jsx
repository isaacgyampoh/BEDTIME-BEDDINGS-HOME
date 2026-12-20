import { useState, useEffect, useRef } from 'react'
import SyncStatus from './SyncStatus'
import { useStore } from '../hooks/useStore'
import BranchSwitcher from './BranchSwitcher'
import { LogoMark } from './Logo'
import { ECOMMERCE_ENABLED } from '../lib/utils'
import { openCustomerScreenManual } from '../hooks/useCustomerDisplay'
import { usePosMode, isTouchPOS, setPosOverride } from '../hooks/usePosMode'
import PrinterSettings from './PrinterSettings'
import InstallDesktop, { canInstallDesktop } from './InstallDesktop'
import toast from 'react-hot-toast'
import { statusIs } from '../lib/counts'

// Clean minimal SVG icons
const I = ({ d, ...p }) => <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...p}><path d={d} /></svg>

const icons = {
  dash: <I d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />,
  pos: <I d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4zM3 6h18M16 10a4 4 0 0 1-8 0" />,
  whatsapp: <I d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />,
  receipts: <I d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M16 13H8M16 17H8M10 9H8" />,
  refunds: <I d="M3 10h10a8 8 0 0 1 8 8v2M3 10l6 6M3 10l6-6" />,
  performance: <I d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />,
  products: <I d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />,
  promos: <I d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82zM7 7h.01" />,
  restock: <I d="M1 3h15v13H1zM16 8h4l3 3v5h-7V8zM5.5 21a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM18.5 21a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z" />,
  stocktakes: <I d="M9 11l3 3L22 4M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />,
  stockadjustments: <I d="M12 9v4M12 17h.01M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />,
  invoices: <I d="M4 4h16v16H4zM4 9h16M9 4v16" />,
  customers: <I d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z" />,
  social: <I d="M18 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 22a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM8.6 13.5l6.8 3.9M15.4 6.6L8.6 10.5" />,
  promotions: <I d="M3 3v18h18M18 9l-5 5-3-3-4 4" />,
  expenses: <I d="M12 1v22M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" />,
  reports: <I d="M18 20V10M12 20V4M6 20v-6" />,
  staff: <I d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />,
  onlineshop: <I d="M3 9l1-5h16l1 5M4 9v10a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V9M3 9h18" />,
}

const NAV_GROUPS = [
  { section: 'Workspace', items: [
    { id: 'dash', label: 'Dashboard', admin: true },
    { id: 'pos', label: 'Point of Sale' },
    { id: 'receipts', label: 'Receipts' },
    { id: 'refunds', label: 'Refunds' },
    { id: 'customers', label: 'Customers', admin: true },
  ]},
  { section: 'Inventory', items: [
    { id: 'products', label: 'Products', admin: true },
    { id: 'stocktakes', label: 'Stock Takes', admin: true },
    { id: 'stockadjustments', label: 'Stock Adjustments', admin: true },
    { id: 'restock', label: 'Restock', admin: true },
    { id: 'promos', label: 'Promos & Bundles', admin: true },
  ]},
  { section: 'Finance', items: [
    { id: 'invoices', label: 'Invoices', admin: true },
    { id: 'expenses', label: 'Expenses', admin: true },
    { id: 'performance', label: 'Staff Sales', admin: true },
    { id: 'reports', label: 'Reports', admin: true },
  ]},
  { section: 'Channels', items: [
    { id: 'whatsapp', label: 'WhatsApp Orders', wa: true },
    { id: 'social', label: 'Social Commerce', admin: true },
    { id: 'promotions', label: 'Promotion History', admin: true },
  ]},
  { section: 'System', items: [
    { id: 'onlineshop', label: 'Online Shop', admin: true },
    { id: 'staff', label: 'Staff & Roles', admin: true },
    { id: 'branches', label: 'Branches', admin: true },
  ]},
]

const MOB = [
  { id: 'pos', label: 'Sale' },
  { id: 'whatsapp', label: 'WA', wa: true },
  { id: 'receipts', label: 'Receipts' },
  { id: 'refunds', label: 'Refund' },
  { id: 'dash', label: 'More', admin: true },
]


export default function Navigation({ onOpenCart }) {
  const touchPOS = usePosMode()
  // A touchscreen cannot hover, so a hover-to-expand sidebar shows nothing but
  // unlabelled icons on a POS terminal. Default those machines to pinned-open.
  const [pinned, setPinned] = useState(() => {
    try {
      const saved = localStorage.getItem('sidebar-pinned')
      if (saved !== null) return saved === '1'
    } catch {}
    return isTouchPOS()
  })
  const [hovering, setHovering] = useState(false)
  const hoverTimer = useRef(null)
  const expanded = pinned || hovering
  // Hover-expand is a mouse affordance only; on touch it would fire from the
  // synthetic mouseenter a tap emits and leave the sidebar stuck open.
  const onEnter = () => { if (pinned || touchPOS) return; clearTimeout(hoverTimer.current); hoverTimer.current = setTimeout(() => setHovering(true), 90) }
  const onLeave = () => { if (pinned || touchPOS) return; clearTimeout(hoverTimer.current); hoverTimer.current = setTimeout(() => setHovering(false), 180) }
  const togglePin = () => { const nx = !pinned; setPinned(nx); setHovering(false); try { localStorage.setItem('sidebar-pinned', nx ? '1' : '0') } catch {} }
  useEffect(() => () => clearTimeout(hoverTimer.current), [])
  const [mobileOpen, setMobileOpen] = useState(false)
  const [printerOpen, setPrinterOpen] = useState(false)
  const [installOpen, setInstallOpen] = useState(false)
  const showInstall = canInstallDesktop()
  const { page, setPage, user, isAdmin, logout, waOrders, cart, darkMode, toggleDark, shopOpen, shopSettingLoaded, fetchShopOpen, setShopOpen, counts} = useStore()
  useEffect(() => { if (ECOMMERCE_ENABLED && isAdmin) fetchShopOpen() }, [isAdmin])
  useEffect(() => { document.documentElement.style.setProperty('--sidebar-w', (pinned ? 236 : 68) + 'px') }, [pinned])
  const toggleShop = async () => {
    const next = !shopOpen
    const res = await setShopOpen(next)
    if (res?.ok) toast.success(next ? 'Online shop is now OPEN' : 'Online shop is now CLOSED')
    else toast.error('Could not save: ' + (res?.error || 'unknown error'))
  }

  // Some terminals misreport their pointer capabilities, so the installer can
  // force touch mode on or off for the machine. Also pins the sidebar open,
  // since that is the setting a touch terminal actually needs.
  const toggleTouchMode = () => {
    const next = !touchPOS
    setPosOverride(next)
    if (next) { setPinned(true); try { localStorage.setItem('sidebar-pinned', '1') } catch {} }
    window.dispatchEvent(new Event('pos-mode-change'))
    toast.success(next ? 'Touch POS mode ON — bigger targets, on-screen keypads' : 'Touch POS mode OFF')
  }

  // Open the customer screen — on a dual-screen POS (e.g. GS-3063) put it on
  // the SECOND physical display in fullscreen. Falls back to a popup window.
  const openCustomerScreen = async () => {
    const w = await openCustomerScreenManual()
    if (w) toast.success('Customer screen opened')
    else toast.error('Could not open — check the second display is connected and popups are allowed')
  }
  // Counted in the database, not from `waOrders`, which holds only the newest
  // 500 orders — the badge used to drift with the window the same way the
  // headline figures did. See lib/counts.js.
  const wa = (counts.pending ?? 0) + (counts.paid ?? 0)
    || waOrders.filter(o => statusIs(o.status, ['Pending', 'Awaiting Payment', 'Paid'])).length
  const cc = cart.reduce((a, c) => a + c.qty, 0)
  const go = (p) => {
    const allItems = [...NAV_GROUPS.flatMap(g => g.items), ...MOB]
    const item = allItems.find(n => n.id === p)
    if (item && item.admin && !isAdmin) return
    setPage(p); setMobileOpen(false)
  }

  // Filter each group's items by permission; drop empty groups.
  const groups = NAV_GROUPS.map(g => ({
    ...g,
    items: g.items.filter(n => (!n.admin || isAdmin))
  })).filter(g => g.items.length > 0)

  return (<>
    <PrinterSettings open={printerOpen} onClose={() => setPrinterOpen(false)} />
    <InstallDesktop open={installOpen} onClose={() => setInstallOpen(false)} />

    {/* Desktop Sidebar — solid, structured, enterprise */}
    <aside className={`hidden md:flex fixed top-0 left-0 bottom-0 z-[100] flex-col bg-[#0f1115] border-r border-black/20 transition-[width] duration-200 ease-out ${expanded && !pinned ? 'shadow-2xl shadow-black/40' : ''}`}
      onMouseEnter={onEnter} onMouseLeave={onLeave}
      style={{ width: expanded ? 236 : 68 }}>

      {/* Brand + collapse toggle */}
      <div className="flex items-center gap-2 px-3 h-16 flex-shrink-0 border-b border-white/5">
        <LogoMark size={30} rounded={8} />
        {expanded && <div className="font-heading text-[14px] font-bold tracking-tight text-white whitespace-nowrap flex-1">BEDTIME</div>}
        {/* Always rendered. Previously this only appeared once expanded, which
            on a no-hover terminal meant a collapsed sidebar could never be
            reopened. */}
        <button onClick={togglePin}
          title={pinned ? 'Collapse sidebar' : 'Expand sidebar'}
          aria-label={pinned ? 'Collapse sidebar' : 'Expand sidebar'}
          aria-expanded={expanded}
          className={`flex-shrink-0 w-11 h-11 -mr-1 rounded-lg flex items-center justify-center transition ${pinned ? 'text-white hover:bg-white/10' : 'text-white/50 hover:text-white hover:bg-white/10'}`}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="3" width="18" height="18" rx="2" /><path d="M9 3v18" />
            {!pinned && <path d="M13.5 9l2.5 3-2.5 3" />}
          </svg>
        </button>
      </div>

      {/* Which branch these screens are working in. Above the navigation
          because it changes what every item below it shows -- Products, POS,
          Promotions, Orders and Reports all follow it. Hidden entirely while
          the shop has one trading branch. */}
      {/* Always rendered, like the collapse toggle above it and for the same
          reason: on a no-hover terminal a collapsed sidebar would otherwise
          put the branch beyond reach entirely. Collapsed it is the pin icon
          alone, and the menu opens out over the content. */}
      <div className={`flex-shrink-0 pt-3 ${expanded ? 'px-3' : 'px-2.5'}`}>
        <BranchSwitcher tone="dark" iconOnly={!expanded} />
      </div>

      {/* Nav groups */}
      <nav className="flex-1 overflow-y-auto overflow-x-hidden py-3 scrollbar-hide">
        {groups.map(g => (
          <div key={g.section} className="mb-4">
            {expanded && <div className="px-5 mb-1.5 text-[10px] font-bold uppercase tracking-[0.1em] text-white/30">{g.section}</div>}
            <div className="px-2 space-y-0.5">
              {g.items.map(n => {
                const active = page === n.id
                return (
                  <button key={n.id} onClick={() => go(n.id)}
                    className={`w-full flex items-center gap-3 h-10 px-3 rounded-lg transition-colors relative group ${active ? 'bg-white text-[#0f1115] font-semibold' : 'text-white/55 hover:bg-white/8 hover:text-white'}`}>
                    <span className="flex-shrink-0 w-5 flex justify-center">{icons[n.id] || <I d="M12 12h.01" />}</span>
                    {expanded && <span className="text-[13px] whitespace-nowrap overflow-hidden flex-1 text-left">{n.label}</span>}
                    {n.wa && wa > 0 && <span className={`${expanded ? 'ml-auto' : 'absolute top-1 right-1'} min-w-[18px] h-[18px] px-1 bg-red-500 rounded-full text-[9px] font-bold text-white flex items-center justify-center`}>{wa}</span>}
                    {!expanded && <div className="absolute left-full ml-2 px-2.5 py-1 bg-[#0f1115] border border-white/10 text-white text-xs font-medium rounded-lg whitespace-nowrap opacity-0 group-hover:opacity-100 pointer-events-none transition-opacity z-50">{n.label}</div>}
                  </button>
                )
              })}
            </div>
          </div>
        ))}
      </nav>

      {/* Bottom — tools + user */}
      <div className="flex-shrink-0 border-t border-white/5 px-2 py-2 space-y-0.5">
        {showInstall && <button onClick={() => setInstallOpen(true)} className="w-full flex items-center gap-3 h-9 px-3 rounded-lg text-white/45 hover:bg-white/8 hover:text-white transition group relative">
          <span className="flex-shrink-0 w-5 flex justify-center"><I d="M12 3v12M7 10l5 5 5-5M5 21h14" /></span>
          {expanded && <span className="text-[13px]">Install Desktop App</span>}
          {!expanded && <div className="absolute left-full ml-2 px-2.5 py-1 bg-[#0f1115] border border-white/10 text-white text-xs rounded-lg whitespace-nowrap opacity-0 group-hover:opacity-100 pointer-events-none transition-opacity z-50">Install Desktop App</div>}
        </button>}
        <button onClick={() => setPrinterOpen(true)} className="w-full flex items-center gap-3 h-9 px-3 rounded-lg text-white/45 hover:bg-white/8 hover:text-white transition group relative">
          <span className="flex-shrink-0 w-5 flex justify-center"><I d="M6 9V2h12v7M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M6 14h12v8H6z" /></span>
          {expanded && <span className="text-[13px]">Receipt Printer</span>}
          {!expanded && <div className="absolute left-full ml-2 px-2.5 py-1 bg-[#0f1115] border border-white/10 text-white text-xs rounded-lg whitespace-nowrap opacity-0 group-hover:opacity-100 pointer-events-none transition-opacity z-50">Receipt Printer</div>}
        </button>
        <button onClick={openCustomerScreen} className="w-full flex items-center gap-3 h-9 px-3 rounded-lg text-white/45 hover:bg-white/8 hover:text-white transition group relative">
          <span className="flex-shrink-0 w-5 flex justify-center"><I d="M2 3h20v14H2zM8 21h8M12 17v4" /></span>
          {expanded && <span className="text-[13px]">Customer Screen</span>}
          {!expanded && <div className="absolute left-full ml-2 px-2.5 py-1 bg-[#0f1115] border border-white/10 text-white text-xs rounded-lg whitespace-nowrap opacity-0 group-hover:opacity-100 pointer-events-none transition-opacity z-50">Customer Screen</div>}
        </button>
        {ECOMMERCE_ENABLED && isAdmin && <button onClick={toggleShop} disabled={!shopSettingLoaded} className="w-full flex items-center gap-3 h-9 px-3 rounded-lg text-white/45 hover:bg-white/8 hover:text-white transition disabled:opacity-40">
          <span className="flex-shrink-0 w-5 flex justify-center"><I d="M3 9l1-5h16l1 5M4 9v10a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V9M3 9h18" /></span>
          {expanded && <span className="flex-1 flex items-center justify-between text-[13px]"><span>Online Shop</span><span className={`relative w-9 h-5 rounded-full transition-colors ${shopOpen ? 'bg-green-500' : 'bg-white/20'}`}><span className={`absolute top-0.5 w-4 h-4 bg-white rounded-full transition-all ${shopOpen ? 'left-[18px]' : 'left-0.5'}`} /></span></span>}
        </button>}
        {isAdmin && <button onClick={toggleTouchMode} title="Touch POS mode" className="w-full flex items-center gap-3 h-9 px-3 rounded-lg text-white/45 hover:bg-white/8 hover:text-white transition">
          <span className="flex-shrink-0 w-5 flex justify-center"><I d="M9 11V6a2 2 0 1 1 4 0v9M9 11a2 2 0 1 0-4 0v2a7 7 0 0 0 7 7h1a6 6 0 0 0 6-6v-3a2 2 0 1 0-4 0M13 11a2 2 0 1 1 4 0" /></span>
          {expanded && <span className="flex-1 flex items-center justify-between text-[13px]"><span>Touch POS</span><span className={`relative w-9 h-5 rounded-full transition-colors ${touchPOS ? 'bg-green-500' : 'bg-white/20'}`}><span className={`absolute top-0.5 w-4 h-4 bg-white rounded-full transition-all ${touchPOS ? 'left-[18px]' : 'left-0.5'}`} /></span></span>}
        </button>}
        {isAdmin && <button onClick={toggleDark} className="w-full flex items-center gap-3 h-9 px-3 rounded-lg text-white/45 hover:bg-white/8 hover:text-white transition">
          <span className="flex-shrink-0 w-5 flex justify-center">{darkMode ? <I d="M12 3v1m0 16v1m9-9h-1M4 12H3m3.34-5.66l-.7-.7m12.73 0l-.71.7M6.34 17.66l-.7.7m12.73 0l-.71-.7M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z" /> : <I d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />}</span>
          {expanded && <span className="text-[13px]">{darkMode ? 'Light mode' : 'Dark mode'}</span>}
        </button>}
        <div className="flex items-center gap-3 h-11 px-3 mt-1 border-t border-white/5 pt-2">
          <div className="w-7 h-7 bg-white/10 rounded-lg flex items-center justify-center text-white text-[11px] font-bold flex-shrink-0">{user?.name?.charAt(0)}</div>
          {expanded && <div className="flex-1 overflow-hidden"><div className="text-[13px] font-medium text-white truncate">{user?.name}</div><div className="text-[10px] text-white/40">{isAdmin ? 'Administrator' : 'Staff'}</div></div>}
          {expanded && <button onClick={logout} className="text-white/40 hover:text-red-400 transition flex-shrink-0"><I d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" width="16" height="16" /></button>}
        </div>
        {!expanded && <button onClick={logout} className="w-full flex items-center justify-center h-9 rounded-lg text-white/45 hover:bg-red-500/10 hover:text-red-400 transition"><I d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" width="16" height="16" /></button>}
      </div>
    </aside>

    {/* Cart FAB */}
    {page === 'pos' && <button onClick={onOpenCart} className="fixed bottom-[calc(90px+env(safe-area-inset-bottom))] md:bottom-6 right-4 md:right-6 w-14 h-14 bg-[#16181d] rounded-2xl flex items-center justify-center text-white z-[99] shadow-lg shadow-[#16181d]/30 active:scale-90 transition hover:bg-[#2a2d34]"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"/></svg>{cc>0&&<span className="absolute -top-1.5 -right-1.5 min-w-[22px] h-[22px] bg-white text-[#16181d] rounded-full text-[11px] font-bold flex items-center justify-center shadow-md">{cc}</span>}</button>}

    {/* Mobile Header */}
    <header className="flex md:hidden fixed top-0 left-0 right-0 h-14 safe-top glass px-4 items-center gap-2 z-[100] border-b border-stone-200/30">
      <div className="flex items-center gap-2 font-heading text-base font-bold tracking-tight flex-1 min-w-0">
        <LogoMark size={28} rounded={7} />
        <span className="flex flex-col min-w-0">
          <span className="font-heading text-[15px] font-semibold tracking-tight truncate">BEDTIME BEDDINGS &amp; HOME</span>
          <SyncStatus />
        </span>
      </div>
      {/* max-w so a long branch name cannot squeeze the burger off a phone. */}
      <div className="flex-shrink-0 max-w-[132px]">
        <BranchSwitcher tone="light" compact />
      </div>
      <button onClick={() => setMobileOpen(true)} className="w-9 h-9 rounded-xl bg-gray-900 flex items-center justify-center text-white flex-shrink-0">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 12h18M3 6h18M3 18h18"/></svg>
      </button>
    </header>

    {/* Mobile Bottom Nav */}
    <nav className="flex md:hidden fixed bottom-0 left-0 right-0 glass safe-bottom px-3 pt-2 z-[100] border-t border-stone-200/30">
      {MOB.filter(n => !n.admin || isAdmin).map(n => (
        <button key={n.id} onClick={() => go(n.id)} className={`flex-1 flex flex-col items-center gap-0.5 py-1.5 rounded-xl text-[10px] font-semibold relative transition ${page === n.id ? 'text-gray-800' : 'text-stone-300'}`}>
          <span className="w-5 h-5 flex items-center justify-center">{icons[n.id] || <I d="M12 12h.01" />}</span>
          {n.label}
          {n.wa && wa > 0 && <span className="absolute top-0 right-1/4 w-3.5 h-3.5 bg-red-500 rounded-full text-[8px] font-bold text-white flex items-center justify-center">{wa}</span>}
        </button>
      ))}
    </nav>

    {/* Mobile Drawer */}
    {mobileOpen && <div className="fixed inset-0 bg-black/40 z-[200]" onClick={() => setMobileOpen(false)} />}
    <div className={`fixed top-0 right-0 bottom-0 w-72 bg-white z-[201] flex flex-col transition-transform duration-200 ${mobileOpen ? 'translate-x-0' : 'translate-x-full'}`}>
      <div className="flex items-center justify-between p-4 safe-top">
        <h3 className="font-heading text-base font-bold">Menu</h3>
        <button onClick={() => setMobileOpen(false)} className="w-8 h-8 bg-stone-100 rounded-lg flex items-center justify-center">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 6L6 18M6 6l12 12"/></svg>
        </button>
      </div>
      <div className="flex-1 overflow-y-auto px-3 pb-3">
        <div className="bg-gray-900 rounded-2xl p-5 text-center text-white mb-4 relative overflow-hidden">
          <div className="relative z-10">
            <div className="w-12 h-12 bg-white/15 rounded-xl flex items-center justify-center text-lg font-bold mx-auto mb-2">{user?.name?.charAt(0)}</div>
            <div className="text-sm font-bold">{user?.name}</div>
            <div className="text-[10px] text-white/50 mt-1">{user?.role?.toUpperCase()}</div>
          </div>
        </div>
        <div className="space-y-4">
          {groups.map(g => (
            <div key={g.section}>
              <div className="px-3 mb-1 text-[10px] font-bold uppercase tracking-[0.1em] text-stone-400">{g.section}</div>
              <div className="space-y-0.5">
                {g.items.map(n => (
                  <button key={n.id} onClick={() => go(n.id)} className={`flex items-center gap-3 w-full px-3 py-3 rounded-xl text-sm font-medium text-left transition ${page === n.id ? 'bg-gray-900 text-white' : 'text-stone-500 hover:bg-stone-50'}`}>
                    <span className="w-5 flex justify-center">{icons[n.id] || <I d="M12 12h.01" />}</span>{n.label}
                    {n.wa && wa > 0 && <span className="ml-auto min-w-[18px] h-[18px] px-1 bg-red-500 rounded-full text-[9px] font-bold text-white flex items-center justify-center">{wa}</span>}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
      <div className="p-3 safe-bottom space-y-2 border-t border-stone-100">
        <div className="px-1 pb-1"><SyncStatus /></div>
        {ECOMMERCE_ENABLED && isAdmin && <button onClick={toggleShop} disabled={!shopSettingLoaded} className="w-full py-3 bg-stone-100 rounded-xl text-sm font-semibold flex items-center justify-between px-4 disabled:opacity-50">
          <span className="flex items-center gap-2"><I d="M3 9l1-5h16l1 5M4 9v10a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V9M3 9h18" /> Online Shop {shopOpen ? 'Open' : 'Closed'}</span>
          <span className={`relative w-10 h-6 rounded-full transition-colors flex-shrink-0 ${shopOpen ? 'bg-[#16181d]' : 'bg-stone-300'}`}>
            <span className={`absolute top-0.5 w-5 h-5 bg-white rounded-full shadow transition-all ${shopOpen ? 'left-[18px]' : 'left-0.5'}`} />
          </span>
        </button>}
        {showInstall && <button onClick={() => { setInstallOpen(true); setMobileOpen(false) }} className="w-full py-3 bg-[#16181d] text-white rounded-xl text-sm font-semibold flex items-center justify-center gap-2">
          <I d="M12 3v12M7 10l5 5 5-5M5 21h14" /> Install Desktop App
        </button>}
        <button onClick={() => { setPrinterOpen(true); setMobileOpen(false) }} className="w-full py-3 bg-stone-100 rounded-xl text-sm font-semibold flex items-center justify-center gap-2">
          <I d="M6 9V2h12v7M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M6 14h12v8H6z" /> Receipt Printer
        </button>
        {isAdmin && <button onClick={toggleDark} className="w-full py-3 bg-stone-100 rounded-xl text-sm font-semibold flex items-center justify-center gap-2">
          {darkMode ? <I d="M12 3v1m0 16v1m9-9h-1M4 12H3m3.34-5.66l-.7-.7m12.73 0l-.71.7M6.34 17.66l-.7.7m12.73 0l-.71-.7M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z" /> : <I d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />}
          {darkMode ? 'Light Mode' : 'Dark Mode'}
        </button>}
        <button onClick={() => { logout(); setMobileOpen(false) }} className="w-full py-3 bg-red-50 rounded-xl text-sm font-semibold text-red-500">Sign Out</button>
      </div>
    </div>
  </>)
}
