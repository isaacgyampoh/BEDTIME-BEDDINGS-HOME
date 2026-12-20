import { useState, useEffect } from 'react'
import { useStore } from '../hooks/useStore'
import { getSupabase } from '../lib/supabase'
import Modal from '../components/Modal'
import toast from 'react-hot-toast'
import { askConfirm } from '../components/PromptDialog'
import { SHOP } from '../lib/utils'
import { branchState, branchIsOpen, BRANCH_STATE_LABEL } from '../lib/branchLifecycle'

/**
 * Sales branches.
 *
 * A branch is where an order CAME FROM, not where stock sits. Everything is
 * still packed from the one Accra warehouse against one quantity per product,
 * so nothing on this screen touches inventory and nothing here creates a
 * second stock count.
 *
 * Adding Kumasi is a row here. Nothing in the application reads a branch code,
 * so a new branch needs no deploy: it appears in the till's origin filter, in
 * the branch report, and at /<slug> on the shop front as soon as it is saved.
 *
 * DELETION IS NOT OFFERED. Orders reference their branch, so removing one
 * would either fail on the foreign key or, worse, take the record of where
 * historical sales came from with it. Deactivating is the operation that
 * exists: the branch stops accepting new orders, its campaign link falls back
 * to the default, and every order it ever produced keeps its label.
 */
export default function BranchesPage() {
  const { branches, refreshBranches, waOrders, setLoading } = useStore()
  const [modal, setModal] = useState(false)
  const [form, setForm] = useState(null)

  const blank = {
    id: '', code: '', name: '', display_name: '', slug: '',
    region: '', active: true, is_default: false, sort_order: 10,
    activeFrom: '', activeUntil: '',
  }

  // Ghana keeps UTC+0 all year, so the date and time typed here ARE Accra
  // time and need no conversion -- the same rule the promotion form uses.
  const toLocalInput = (iso) => (iso ? new Date(iso).toISOString().slice(0, 16) : '')
  const fromLocalInput = (v) => (v ? new Date(`${v}:00Z`).toISOString() : null)

  const openNew = () => { setForm({ ...blank }); setModal(true) }
  const openEdit = (b) => {
    setForm({
      id: b.id, code: b.code || '', name: b.name || '',
      display_name: b.display_name || '', slug: b.slug || '',
      region: b.region || '', active: b.active !== false,
      is_default: !!b.is_default, sort_order: b.sort_order ?? 10,
      activeFrom: toLocalInput(b.active_from), activeUntil: toLocalInput(b.active_until),
    })
    setModal(true)
  }

  /** How many orders already point at a branch. Decides what may be changed. */
  const orderCount = (id) => (waOrders || []).filter(o => o.branchId === id).length

  const save = async () => {
    const f = form
    if (!f.name.trim()) { toast.error('Name is required'); return }
    if (!/^[A-Za-z0-9_-]{2,20}$/.test(f.code.trim())) {
      toast.error('Code: 2–20 letters, numbers, - or _ (e.g. KUMASI)'); return
    }
    // The slug becomes a public URL, so it is held to what is safe in a path.
    if (!/^[a-z0-9-]{2,30}$/.test(f.slug.trim())) {
      toast.error('Campaign link: lowercase letters, numbers and dashes (e.g. kumasi)'); return
    }

    setLoading(true, 'Saving...')
    const sb = getSupabase()
    const row = {
      code: f.code.trim().toUpperCase(),
      name: f.name.trim(),
      display_name: f.display_name.trim() || null,
      slug: f.slug.trim().toLowerCase(),
      region: f.region.trim() || null,
      active: !!f.active,
      sort_order: Number(f.sort_order) || 10,
      active_from: fromLocalInput(f.activeFrom),
      active_until: fromLocalInput(f.activeUntil),
    }
    if (row.active_from && row.active_until && row.active_until <= row.active_from) {
      toast.error('The operating period ends before it starts'); setLoading(false); return
    }

    let error
    if (f.id) ({ error } = await sb.from('branches').update(row).eq('id', f.id))
    else ({ error } = await sb.from('branches').insert(row))

    // Exactly one default is a unique index in the database, so promoting one
    // is two writes in a fixed order: clear the old, set the new. The index is
    // what guarantees the outcome, not this sequence.
    if (!error && f.is_default) {
      await sb.from('branches').update({ is_default: false }).neq('id', f.id || '-')
      if (f.id) await sb.from('branches').update({ is_default: true }).eq('id', f.id)
      else await sb.from('branches').update({ is_default: true }).eq('code', row.code)
    }

    setLoading(false)
    if (error) {
      toast.error(/duplicate|unique/i.test(error.message)
        ? 'That code or campaign link is already used by another branch'
        : error.message)
      return
    }
    toast.success(f.id ? 'Branch updated' : 'Branch added')
    setModal(false)
    refreshBranches()
  }

  const toggleActive = async (b) => {
    const n = orderCount(b.id)
    if (b.is_default && b.active) {
      toast.error('The default branch cannot be switched off. Make another branch the default first.')
      return
    }
    const msg = b.active
      ? `${b.name} stops taking new orders. It leaves the shop's location picker, its campaign link falls back to the main branch, its promotions stop applying, and its till refuses sales.\n\nNOTHING IS DELETED. Its products, stock, ${n ? `${n} order${n === 1 ? '' : 's'}, ` : ''}receipts, customers, promotions and reports all stay exactly as they are, and you can reopen it here at any time.`
      : `${b.name} starts trading again straight away — location picker, campaign link, till, promotions and reporting — using the data it already has. No rebuild, no deploy.`
    if (!(await askConfirm(b.active ? `Deactivate ${b.name}?` : `Activate ${b.name}?`, msg))) return

    const sb = getSupabase()
    // status is the lifecycle; the database keeps the older `active` flag in
    // step with it, so nothing written against that flag has to change.
    const { error } = await sb.from('branches')
      .update({ status: b.active ? 'inactive' : 'active' }).eq('id', b.id)
    if (error) { toast.error(error.message); return }
    toast.success(b.active ? `${b.name} deactivated` : `${b.name} activated`)
    refreshBranches()
  }

  const campaignLink = (slug) => `https://${String(SHOP.website || 'bedtimehome.com').replace(/^https?:\/\//, '')}/${slug}`

  // A tick so a branch whose period ends while this screen is open stops
  // claiming to be active. Nothing is written at that instant, so there is
  // nothing to receive -- the screen simply re-reads its own clock.
  const [clock, setClock] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setClock(Date.now()), 30000)
    return () => clearInterval(id)
  }, [])

  const fmt = (iso) => (iso
    ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })
    : '')
  /** The operating period in words, or nothing when it trades indefinitely. */
  const period = (b) => {
    if (b.active_from && b.active_until) return `${fmt(b.active_from)} to ${fmt(b.active_until)}`
    if (b.active_from) return `from ${fmt(b.active_from)}`
    if (b.active_until) return `until ${fmt(b.active_until)}`
    return ''
  }

  const sorted = [...(branches || [])].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))

  return (
    <div className="px-4 md:px-7 lg:px-9 py-4 md:py-5 max-w-[1600px] mx-auto">
      <div className="flex items-center justify-between mb-5">
        <div className="min-w-0">
          <h1 className="text-xl font-bold text-gray-900">Branches</h1>
          <p className="text-xs text-gray-400 mt-0.5">
            Where a sale came from. Stock stays central — every branch sells the same inventory.
          </p>
        </div>
        <button onClick={openNew}
          className="h-10 px-5 bg-gray-900 text-white rounded-xl text-sm font-bold whitespace-nowrap">
          Add branch
        </button>
      </div>

      <div className="space-y-2.5">
        {sorted.map(b => {
          const n = orderCount(b.id)
          const state = branchState(b, clock)
          const open = branchIsOpen(b, clock)
          return (
            <div key={b.id}
              className={`bg-white rounded-xl border border-gray-200/80 p-4 min-w-0 ${open ? '' : 'opacity-70'}`}>
              <div className="flex items-start justify-between gap-3 min-w-0">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-gray-900 text-white">{b.code}</span>
                    <span className="text-sm font-semibold text-gray-900">{b.display_name || b.name}</span>
                    {b.is_default && (
                      <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-gray-100 text-gray-600">DEFAULT</span>
                    )}
                  </div>
                  {/* Status, in words and in a colour, because "Active" on a
                      branch whose period ended last week is a lie that costs
                      a morning of wondering why the till will not sell. */}
                  <div className="flex items-center gap-1.5 mt-1.5">
                    <span className={`w-2 h-2 rounded-full ${
                      state === 'open' ? 'bg-emerald-500'
                      : state === 'scheduled' ? 'bg-blue-500'
                      : state === 'archived' ? 'bg-gray-300' : 'bg-amber-500'}`} />
                    <span className={`text-xs font-bold ${
                      state === 'open' ? 'text-emerald-700'
                      : state === 'scheduled' ? 'text-blue-700'
                      : state === 'archived' ? 'text-gray-400' : 'text-amber-700'}`}>
                      {BRANCH_STATE_LABEL[state]}
                    </span>
                    {period(b) && <span className="text-[11px] text-gray-400">· {period(b)}</span>}
                  </div>
                  <div className="text-[11px] text-gray-400 mt-1 break-all">
                    {b.region ? `${b.region} · ` : ''}{campaignLink(b.slug)}
                  </div>
                  <div className="text-[11px] text-gray-400 mt-0.5">
                    {n} order{n === 1 ? '' : 's'} recorded{open ? '' : ' · kept in full'}
                  </div>
                </div>
                <div className="flex items-center gap-2 flex-shrink-0">
                  <button onClick={() => openEdit(b)}
                    className="h-9 px-4 rounded-lg text-xs font-semibold bg-gray-100 text-gray-700">Edit</button>
                  <button onClick={() => toggleActive(b)}
                    className={`h-9 px-4 rounded-lg text-xs font-semibold whitespace-nowrap ${b.active ? 'bg-amber-50 text-amber-700' : 'bg-gray-900 text-white'}`}>
                    {b.active ? 'Deactivate branch' : 'Activate branch'}
                  </button>
                </div>
              </div>
            </div>
          )
        })}
        {!sorted.length && (
          <p className="text-sm text-gray-400 text-center py-8">No branches yet.</p>
        )}
      </div>

      <p className="text-[11px] text-gray-400 mt-5 pt-4 border-t border-gray-100 leading-relaxed">
        A branch cannot be deleted: orders point at theirs, and removing one would take the record of
        where those sales came from with it. Switching a branch off stops new orders and falls its
        campaign link back to the default, while every order it produced keeps its label.
      </p>

      <Modal open={modal} onClose={() => setModal(false)} title={form?.id ? 'Edit branch' : 'Add branch'}>
        {form && (
          <div className="space-y-3.5">
            <div>
              <label className="block text-xs font-semibold text-gray-500 mb-2">Name</label>
              <input className="w-full h-13 px-4 bg-gray-50 border-2 border-gray-200 rounded-xl text-base"
                placeholder="e.g. Kumasi" value={form.name}
                onChange={e => setForm({ ...form, name: e.target.value })} />
            </div>
            <div className="grid grid-cols-2 gap-3.5">
              <div>
                <label className="block text-xs font-semibold text-gray-500 mb-2">Code</label>
                <input className="w-full h-13 px-4 bg-gray-50 border-2 border-gray-200 rounded-xl text-base uppercase"
                  placeholder="KUMASI" value={form.code}
                  onChange={e => setForm({ ...form, code: e.target.value })} />
                <p className="text-[11px] text-gray-400 mt-1.5">Shown on order badges.</p>
              </div>
              <div>
                <label className="block text-xs font-semibold text-gray-500 mb-2">Campaign link</label>
                <input className="w-full h-13 px-4 bg-gray-50 border-2 border-gray-200 rounded-xl text-base lowercase"
                  placeholder="kumasi" value={form.slug}
                  onChange={e => setForm({ ...form, slug: e.target.value })} />
                <p className="text-[11px] text-gray-400 mt-1.5 break-all">
                  {campaignLink(form.slug || 'kumasi')}
                </p>
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-gray-500 mb-2">
                Display name <span className="font-normal text-gray-400">(optional)</span>
              </label>
              <input className="w-full h-13 px-4 bg-gray-50 border-2 border-gray-200 rounded-xl text-base"
                placeholder="e.g. McCarthy Hills Junction branch" value={form.display_name}
                onChange={e => setForm({ ...form, display_name: e.target.value })} />
            </div>
            <div className="grid grid-cols-2 gap-3.5">
              <div>
                <label className="block text-xs font-semibold text-gray-500 mb-2">
                  Region <span className="font-normal text-gray-400">(optional)</span>
                </label>
                <input className="w-full h-13 px-4 bg-gray-50 border-2 border-gray-200 rounded-xl text-base"
                  placeholder="Ashanti" value={form.region}
                  onChange={e => setForm({ ...form, region: e.target.value })} />
              </div>
              <div>
                <label className="block text-xs font-semibold text-gray-500 mb-2">Order in lists</label>
                <input type="number" className="w-full h-13 px-4 bg-gray-50 border-2 border-gray-200 rounded-xl text-base"
                  value={form.sort_order}
                  onChange={e => setForm({ ...form, sort_order: e.target.value })} />
              </div>
            </div>

            {/* An optional operating period, for a branch opened for a
                campaign. Nothing runs at the end of it: whether a branch is
                trading is worked out from the clock every time the question
                is asked, in the database as well as on every screen. An owner
                can still deactivate or reactivate by hand at any moment, and
                doing so beats the dates. */}
            <div className="rounded-xl border-2 border-gray-200 p-4">
              <div className="text-sm font-bold text-gray-800">Operating period <span className="font-normal text-gray-400">(optional)</span></div>
              <p className="text-[11px] text-gray-400 mt-0.5 mb-3">
                For a branch opened for a campaign. Leave both blank and it trades until you deactivate it.
              </p>
              <div className="grid grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-gray-500 mb-2">Active from</label>
                  <input type="datetime-local" className="w-full h-13 px-4 bg-gray-50 border-2 border-gray-200 rounded-xl text-base"
                    value={form.activeFrom}
                    onChange={e => setForm({ ...form, activeFrom: e.target.value })} />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-gray-500 mb-2">Active until</label>
                  <input type="datetime-local" className="w-full h-13 px-4 bg-gray-50 border-2 border-gray-200 rounded-xl text-base"
                    value={form.activeUntil}
                    onChange={e => setForm({ ...form, activeUntil: e.target.value })} />
                </div>
              </div>
              <p className="text-[11px] text-gray-400 mt-2">
                Accra time. At the end the branch stops taking orders on its own — nothing is deleted, and you can reactivate it here.
              </p>
              {(form.activeFrom || form.activeUntil) && (
                <button onClick={() => setForm({ ...form, activeFrom: '', activeUntil: '' })}
                  className="mt-2 text-[11px] font-semibold text-gray-500 underline">Clear the period</button>
              )}
            </div>

            <label className="flex items-center gap-3 py-1">
              <input type="checkbox" className="w-5 h-5" checked={form.active}
                onChange={e => setForm({ ...form, active: e.target.checked })} />
              <span className="text-sm text-gray-700">Accepting orders</span>
            </label>
            <label className="flex items-start gap-3 py-1">
              <input type="checkbox" className="w-5 h-5 mt-0.5" checked={form.is_default}
                onChange={e => setForm({ ...form, is_default: e.target.checked })} />
              <span className="text-sm text-gray-700">
                Default branch
                <span className="block text-[11px] text-gray-400">
                  Where a sale with no campaign is recorded. Only one branch can be the default.
                </span>
              </span>
            </label>

            <div className="flex gap-3 pt-2">
              <button onClick={() => setModal(false)}
                className="flex-1 h-13 border border-gray-300 rounded-xl text-sm font-semibold text-gray-600">Cancel</button>
              <button onClick={save}
                className="flex-[2] h-13 bg-gray-900 text-white rounded-xl text-sm font-bold">Save</button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  )
}
