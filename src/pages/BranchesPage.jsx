import { useState } from 'react'
import { useStore } from '../hooks/useStore'
import { getSupabase } from '../lib/supabase'
import Modal from '../components/Modal'
import toast from 'react-hot-toast'
import { askConfirm } from '../components/PromptDialog'
import { SHOP } from '../lib/utils'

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
  }

  const openNew = () => { setForm({ ...blank }); setModal(true) }
  const openEdit = (b) => {
    setForm({
      id: b.id, code: b.code || '', name: b.name || '',
      display_name: b.display_name || '', slug: b.slug || '',
      region: b.region || '', active: b.active !== false,
      is_default: !!b.is_default, sort_order: b.sort_order ?? 10,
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
      ? `New orders will stop being attributed to ${b.name}, and its campaign link will fall back to the default branch.${n ? ` Its ${n} existing order${n === 1 ? '' : 's'} keep their label.` : ''}`
      : `${b.name} will start accepting orders again, and its campaign link will work.`
    if (!(await askConfirm(b.active ? `Switch off ${b.name}?` : `Switch on ${b.name}?`, msg))) return

    const sb = getSupabase()
    const { error } = await sb.from('branches').update({ active: !b.active }).eq('id', b.id)
    if (error) { toast.error(error.message); return }
    toast.success(b.active ? `${b.name} switched off` : `${b.name} switched on`)
    refreshBranches()
  }

  const campaignLink = (slug) => `https://${String(SHOP.website || 'bedtimehome.com').replace(/^https?:\/\//, '')}/${slug}`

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
          return (
            <div key={b.id}
              className={`bg-white rounded-xl border border-gray-200/80 p-4 min-w-0 ${b.active ? '' : 'opacity-60'}`}>
              <div className="flex items-start justify-between gap-3 min-w-0">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-gray-900 text-white">{b.code}</span>
                    <span className="text-sm font-semibold text-gray-900">{b.display_name || b.name}</span>
                    {b.is_default && (
                      <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-gray-100 text-gray-600">DEFAULT</span>
                    )}
                    {!b.active && (
                      <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-50 text-amber-700">OFF</span>
                    )}
                  </div>
                  <div className="text-[11px] text-gray-400 mt-1 break-all">
                    {b.region ? `${b.region} · ` : ''}{campaignLink(b.slug)}
                  </div>
                  <div className="text-[11px] text-gray-400 mt-0.5">
                    {n} order{n === 1 ? '' : 's'} recorded
                  </div>
                </div>
                <div className="flex items-center gap-2 flex-shrink-0">
                  <button onClick={() => openEdit(b)}
                    className="h-9 px-4 rounded-lg text-xs font-semibold bg-gray-100 text-gray-700">Edit</button>
                  <button onClick={() => toggleActive(b)}
                    className={`h-9 px-4 rounded-lg text-xs font-semibold ${b.active ? 'bg-amber-50 text-amber-700' : 'bg-gray-900 text-white'}`}>
                    {b.active ? 'Switch off' : 'Switch on'}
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
