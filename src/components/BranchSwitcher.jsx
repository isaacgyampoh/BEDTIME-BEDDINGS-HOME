import { useState, useRef, useEffect, useMemo } from 'react'
import { useStore } from '../hooks/useStore'
import { branchIsOpen, branchState, BRANCH_STATE_LABEL } from '../lib/branchLifecycle'

/**
 * Which branch the management screens are working in.
 *
 * The client should not feel she is learning a second system. Ho is not a
 * different application -- it is the same Products, POS, Promotions, Orders
 * and Reports, pointed at a different branch. So there is ONE switcher, here,
 * rather than a branch control hidden on each screen for her to keep in step
 * by hand.
 *
 * It writes the same value the till's own "Selling as" menu has always
 * written, so nothing about how a sale is filed changes -- this is a second,
 * more findable place to set it, not a second setting. That matters: a Ho
 * counter and the main counter are different machines, and the branch is a
 * property of the machine.
 *
 * Only branches that are actually trading can be picked. A branch closed for
 * the season still shows if it is the one selected, because silently moving
 * someone to another branch's prices is the failure this whole area exists to
 * prevent.
 */
export default function BranchSwitcher({ tone = 'dark', compact = false, iconOnly = false }) {
  const { branches, tillBranchId, setTillBranch } = useStore()
  const [open, setOpen] = useState(false)
  const box = useRef(null)

  const openBranches = useMemo(() => branches.filter(b => branchIsOpen(b)), [branches])
  const selected = useMemo(
    () => branches.find(b => b.id === tillBranchId) || null, [branches, tillBranchId])
  const fallback = useMemo(() => branches.find(b => b.is_default) || null, [branches])
  const current = selected || fallback
  const closed = !!(selected && !branchIsOpen(selected))

  useEffect(() => {
    if (!open) return
    const away = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false) }
    const esc = (e) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', away)
    document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc) }
  }, [open])

  // One branch and there is nothing to switch between. A control with a single
  // choice is furniture, and this sits on every screen.
  if (openBranches.length < 2 && !closed) return null

  const dark = tone === 'dark'
  const name = current ? (current.display_name || current.name) : 'Choose a branch'

  return (
    <div ref={box} className="relative">
      <button type="button" onClick={() => setOpen(v => !v)}
        aria-haspopup="listbox" aria-expanded={open}
        title={`Working in ${name}. Tap to change branch.`}
        className={`flex items-center rounded-lg transition min-w-0 ${
          iconOnly ? 'w-11 h-10 justify-center' : `w-full gap-2 ${compact ? 'h-9 px-2.5' : 'h-11 px-3'}`} ${
          dark
            ? 'bg-white/8 hover:bg-white/14 text-white border border-white/10'
            : 'bg-white hover:bg-gray-50 text-gray-800 border border-gray-200'}`}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="flex-shrink-0 opacity-70">
          <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" /><circle cx="12" cy="10" r="3" />
        </svg>
        {iconOnly && current && (
          <span className="sr-only">Current branch: {name}</span>
        )}
        {!iconOnly && <span className="min-w-0 flex-1 text-left">
          {!compact && (
            <span className={`block text-[9px] font-bold uppercase tracking-[0.08em] leading-none mb-0.5 ${dark ? 'text-white/40' : 'text-gray-400'}`}>
              Current branch
            </span>
          )}
          <span className="block text-[12px] font-semibold truncate leading-tight">{name}</span>
        </span>}
        {closed && !iconOnly && (
          <span className="flex-shrink-0 text-[9px] font-bold uppercase text-amber-400 tracking-wide">closed</span>
        )}
        {!iconOnly && (
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
            className={`flex-shrink-0 opacity-60 transition-transform ${open ? 'rotate-180' : ''}`}>
            <path d="m6 9 6 6 6-6" />
          </svg>
        )}
      </button>

      {open && (
        <div role="listbox"
          className={`absolute top-full mt-1.5 z-[200] rounded-xl overflow-hidden shadow-xl ${
            iconOnly ? 'left-0 w-[200px]' : 'left-0 right-0'} ${
            dark ? 'bg-[#15181e] border border-white/10' : 'bg-white border border-gray-200'}`}>
          {openBranches.map(b => {
            const on = current && b.id === current.id
            return (
              <button key={b.id} type="button" role="option" aria-selected={on}
                onClick={() => { setTillBranch(b.id); setOpen(false) }}
                className={`w-full flex items-center gap-2 px-3 py-2.5 text-left transition ${
                  dark ? 'hover:bg-white/10 text-white' : 'hover:bg-gray-50 text-gray-800'} ${on ? (dark ? 'bg-white/8' : 'bg-gray-50') : ''}`}>
                <span className={`flex-shrink-0 w-1.5 h-1.5 rounded-full ${on ? 'bg-emerald-400' : dark ? 'bg-white/20' : 'bg-gray-300'}`} />
                <span className="min-w-0 flex-1">
                  <span className="block text-[12px] font-semibold truncate">{b.display_name || b.name}</span>
                  <span className={`block text-[10px] truncate ${dark ? 'text-white/40' : 'text-gray-400'}`}>{b.code}</span>
                </span>
                {on && <span className={`text-[10px] font-bold ${dark ? 'text-white/50' : 'text-gray-400'}`}>✓</span>}
              </button>
            )
          })}

          {/* The selected branch has stopped trading. It stays listed, and
              unselectable, so the reason is on screen rather than guessed at. */}
          {closed && (
            <div className={`px-3 py-2.5 border-t ${dark ? 'border-white/10' : 'border-gray-100'}`}>
              <div className="text-[11px] font-semibold text-amber-500">
                {selected.display_name || selected.name} — {BRANCH_STATE_LABEL[branchState(selected)]}
              </div>
              <div className={`text-[10px] mt-0.5 ${dark ? 'text-white/40' : 'text-gray-400'}`}>
                Nothing is lost. Reopen it under Branches.
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
