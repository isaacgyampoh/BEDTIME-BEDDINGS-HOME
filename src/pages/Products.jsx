import { useState, useMemo } from 'react'
import { useStore } from '../hooks/useStore'
import { getSupabase, STORAGE_URL } from '../lib/supabase'
import { chooseUpload, uploadPath, verifyUploaded } from '../lib/productImage'
import { uploadProductImage } from '../lib/imageUpload'
import { imageUrl as servedUrl } from '../lib/imageHost'
import { money, num, thumb } from '../lib/utils'
import Modal from '../components/Modal'
import PromoteProduct from '../components/PromoteProduct'
import toast from 'react-hot-toast'
import { adminDelete } from '../lib/adminActions'
import { auditProducts } from '../lib/dataHealth'

// Shrink an image file client-side to a max width, re-encoded as JPEG. Keeps
// stored product photos small and uploads fast. Falls back to the original
// file if anything goes wrong.
/**
 * Re-encode a photo to a sensible width as JPEG.
 *
 * Resolves with null when the browser cannot decode the file — a HEIC photo
 * off an iPhone, say. It used to resolve with the ORIGINAL file, which was
 * then uploaded under a .jpg name as image/jpeg, and the picture never
 * appeared anywhere. The caller decides what to do about null; this function's
 * job is to be honest about having failed.
 */
function resizeImage(file, maxW = 1400, quality = 0.82) {
  return new Promise((resolve) => {
    try {
      const img = new Image()
      const url = URL.createObjectURL(file)
      img.onload = () => {
        URL.revokeObjectURL(url)
        try {
          const scale = Math.min(1, maxW / img.width)
          const canvas = document.createElement('canvas')
          canvas.width = Math.round(img.width * scale)
          canvas.height = Math.round(img.height * scale)
          const ctx = canvas.getContext('2d')
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
          // Null here means the browser declined to encode; the caller falls
          // back to the original file when that file is one a browser can show.
          canvas.toBlob((b) => resolve(b && b.size > 0 ? b : null), 'image/jpeg', quality)
        } catch { resolve(null) }
      }
      img.onerror = () => { URL.revokeObjectURL(url); resolve(null) }
      img.src = url
    } catch { resolve(null) }
  })
}

export default function Products() {
  const { products, refreshProducts, setLoading, branches, tillBranchId } = useStore()
  const [query, setQuery] = useState('')
  const [modal, setModal] = useState(false)
  const [form, setForm] = useState({ id: '', name: '', category: '', description: '', costPrice: '', price: '', wholesalePrice: '', wholesaleMinQty: '', quantity: '', groupTag: '', file: null, existingImage: '' })
  const [preview, setPreview] = useState('')
  const [photoFilter, setPhotoFilter] = useState(false)
  const [promoting, setPromoting] = useState(null)   // product being promoted
  const [issueFilter, setIssueFilter] = useState(null)   // data-health filter

  // Old Cloudinary images are unrecoverable (account blocked); those products
  // need a fresh photo. This flags them so staff can work through re-uploads.
  const needsPhoto = (p) => !p.image || p.image.includes('res.cloudinary.com')

  // Catalogue problems that distort the figures — missing cost prices above
  // all, since those record profit as the full selling price.
  // The catalogue of the branch being worked in. Switch to Ho and this is Ho's
  // products -- none at first, which is the correct answer and not a fault.
  // Everything on the screen is counted from it, so the health figures and the
  // photo count describe the branch she is actually looking at.
  const branchProducts = useMemo(() => {
    const here = tillBranchId || (branches.find(b => b.is_default) || {}).id
    if (!here) return products
    return products.filter(p => p.branchId === here)
  }, [products, branches, tillBranchId])

  const workingIn = useMemo(
    () => branches.find(b => b.id === (tillBranchId || (branches.find(x => x.is_default) || {}).id)) || null,
    [branches, tillBranchId])

  const issues = auditProducts(branchProducts)
  const activeIssue = issues.find(i => i.id === issueFilter) || null

  const filtered = branchProducts
    .filter(p => (p.name || '').toLowerCase().includes(query.toLowerCase()))
    .filter(p => !photoFilter || needsPhoto(p))
    .filter(p => !activeIssue || activeIssue.test(p))

  const openNew = () => { setForm({ id: '', name: '', category: '', description: '', costPrice: '', price: '', wholesalePrice: '', wholesaleMinQty: '', quantity: '', groupTag: '', file: null, existingImage: '' }); setPreview(''); setModal(true) }
  const openEdit = (p) => { setForm({ id: p.id, name: p.name, category: p.category, description: p.description || '', costPrice: p.costPrice, price: p.price, wholesalePrice: p.wholesalePrice, wholesaleMinQty: p.wholesaleMinQty || '', quantity: p.quantity, groupTag: p.groupTag || '', file: null, existingImage: p.image }); setPreview(p.image || ''); setModal(true) }
  const handleFile = (e) => { const file = e.target.files[0]; if (!file) return; setForm({ ...form, file }); const r = new FileReader(); r.onload = (ev) => setPreview(ev.target.result); r.readAsDataURL(file) }

  const save = async () => {
    if (!form.name.trim()) { toast.error('Enter name'); return }
    setLoading(true, 'Saving...'); const sb = getSupabase(); let imageUrl = form.existingImage || ''
    if (form.file) {
      // Upload the image directly to this project's storage bucket, after
      // shrinking it client-side to a sensible max width so we never store a
      // multi-MB phone photo (keeps uploads fast + storage small; the /render
      // transform still serves smaller thumbnails on top of this).
      try {
        const rawFile = form.file
        if (rawFile.size > 15 * 1024 * 1024) { toast.error('Image too large (max 15MB)'); setLoading(false); return }
        // A small JPEG needs no re-encoding; anything else goes through the
        // canvas so that what we store is what we say it is.
        const alreadyFine = rawFile.type === 'image/jpeg' && rawFile.size < 500 * 1024
        const encoded = alreadyFine ? null : await resizeImage(rawFile, 1400, 0.82)
        const picked = chooseUpload(rawFile, encoded)
        if (picked.error) { toast.error(picked.error, { duration: 8000 }); setLoading(false); return }

        const path = uploadPath(picked.ext)
        // R2 first, Supabase as the fallback. What goes in the row is the
        // Supabase-shaped URL either way -- imageHost.js rewrites it on the
        // way to the <img> tag, so the stored shape stays the one every past
        // receipt already holds.
        const put = await uploadProductImage({
          sb, path, blob: picked.blob, contentType: picked.contentType, storageUrl: STORAGE_URL,
        })
        if (!put.ok) { toast.error('Upload failed: ' + put.error); setLoading(false); return }
        imageUrl = put.url

        // Ask for it back before telling anyone it worked. An upload can
        // succeed and the file still be invisible, and "Saved!" with no
        // picture is the failure that is hardest to act on.
        // Read it back through the host that will actually SERVE it, not
        // through Supabase. A photo that went only to R2 is not at the
        // Supabase URL, and checking there would tell a staff member their
        // upload failed when it had not.
        const seen = await verifyUploaded(servedUrl(imageUrl))
        if (!seen.ok) {
          console.error('Image verification failed:', seen)
          toast.error(seen.why, { duration: 12000 })
          setLoading(false)
          return
        }
      } catch (e) { console.error('Image upload failed:', e); toast.error('Image upload failed: ' + (e?.message || '')); setLoading(false); return }
    }
    const data = { name: form.name.trim(), category: form.category.trim(), description: form.description.trim() || null, cost_price: num(form.costPrice), price: num(form.price), wholesale_price: num(form.wholesalePrice), wholesale_min_qty: num(form.wholesaleMinQty), quantity: num(form.quantity), group_tag: form.groupTag.trim().toLowerCase(), image: imageUrl }

    // A product belongs to the branch being worked in: switch to Ho, add a
    // product, and it is a Ho product, in Ho's shop and Ho's till, with Ho's
    // own stock figure. The column is NOT NULL on purpose -- a product that
    // named no branch would be invisible everywhere -- so a new one says which
    // branch it is for before it is saved, and an existing one is never
    // silently moved to whichever branch happens to be selected while editing.
    if (!form.id) {
      const owner = tillBranchId || (branches.find(b => b.is_default) || {}).id
      if (!owner) {
        setLoading(false)
        toast.error('Choose a branch first — a product has to belong to one.')
        return
      }
      data.branch_id = owner
    }

    const { error } = form.id
      ? await sb.from('products').update(data).eq('id', form.id)
      : await sb.from('products').insert(data)
    if (error) { setLoading(false); toast.error('Save failed: ' + error.message); return }
    await refreshProducts(); setLoading(false); setModal(false); toast.success('Saved!')
  }
  const del = async (p) => {
    if (!(await adminDelete('products', p.id, p.name))) return
    setLoading(true); await refreshProducts(); setLoading(false)
  }

  return (
    <div >
      <div className="flex justify-between items-start flex-wrap gap-4 mb-6"><div><h1 className="text-[22px] md:text-[26px] font-bold">Products</h1>{workingIn && branches.length > 1 && <p className="text-xs text-gray-400 mt-1">{workingIn.display_name || workingIn.name} · {branchProducts.length} product{branchProducts.length === 1 ? '' : 's'}</p>}</div><div className="flex gap-2">{branchProducts.some(needsPhoto) && <button onClick={() => setPhotoFilter(v => !v)} className={`h-12 px-4 rounded-xl text-xs font-semibold border transition ${photoFilter ? 'bg-amber-500 border-amber-500 text-white' : 'border-amber-400 bg-amber-50 text-amber-700'}`}>{photoFilter ? 'Showing: needs photo' : `${branchProducts.filter(needsPhoto).length} need new photos`}</button>}<button onClick={openNew} className="h-12 px-5 bg-gray-700 text-white rounded-xl text-sm font-semibold">Add</button></div></div>
      {issues.length > 0 && (
        <div className="bg-white rounded-2xl border border-gray-200/70 p-5 mb-4">
          <div className="flex items-baseline justify-between gap-3 flex-wrap mb-1">
            <h3 className="text-sm font-bold text-gray-800">Catalogue health</h3>
            {activeIssue && (
              <button onClick={() => setIssueFilter(null)} className="text-[12px] font-semibold text-[#0e7c86]">
                Clear filter
              </button>
            )}
          </div>
          <p className="text-[12px] text-gray-400 mb-3">Tap one to see and fix those products</p>
          <div className="flex flex-wrap gap-2">
            {issues.map(i => {
              const on = issueFilter === i.id
              const tone = i.severity === 'high'
                ? (on ? 'bg-red-600 border-red-600 text-white' : 'bg-red-50 border-red-200 text-red-700')
                : i.severity === 'medium'
                ? (on ? 'bg-amber-600 border-amber-600 text-white' : 'bg-amber-50 border-amber-200 text-amber-700')
                : (on ? 'bg-gray-800 border-gray-800 text-white' : 'bg-gray-50 border-gray-200 text-gray-600')
              return (
                <button key={i.id} onClick={() => setIssueFilter(on ? null : i.id)}
                  className={`h-10 px-3.5 rounded-xl border text-[12px] font-semibold transition ${tone}`}>
                  {i.products.length} {i.label}
                </button>
              )
            })}
          </div>
          {activeIssue && (
            <div className="mt-3 text-[12px] text-gray-600 bg-gray-50 rounded-xl px-3.5 py-2.5 border border-gray-100">
              {activeIssue.why}
            </div>
          )}
        </div>
      )}

      <div className="bg-white rounded-2xl p-6 shadow-md">
        <input className="w-full h-13 px-4 bg-gray-50 border-2 border-gray-200 rounded-xl text-base mb-5" placeholder="Search..." value={query} onChange={e => setQuery(e.target.value)} />
        <div className="overflow-x-auto"><table className="w-full min-w-[600px]"><thead><tr><th className="p-3 bg-gray-50 text-left text-[11px] font-bold text-gray-500 uppercase">Product</th><th className="p-3 bg-gray-50 text-left text-[11px] font-bold text-gray-500 uppercase">Price</th><th className="p-3 bg-gray-50 text-left text-[11px] font-bold text-gray-500 uppercase">Margin</th><th className="p-3 bg-gray-50 text-left text-[11px] font-bold text-gray-500 uppercase">Stock</th><th className="p-3 bg-gray-50 text-[11px] font-bold text-gray-500 uppercase">Actions</th></tr></thead>
          <tbody>{filtered.length === 0 && (
            <tr><td colSpan={5} className="p-10 text-center">
              <p className="text-sm font-semibold text-gray-700">
                {branchProducts.length === 0 && workingIn
                  ? `No products at ${workingIn.display_name || workingIn.name} yet`
                  : 'Nothing matches that'}
              </p>
              <p className="text-xs text-gray-400 mt-1.5">
                {branchProducts.length === 0 && workingIn
                  ? 'Use Add to put the first one in. It will appear in this branch\u2019s shop and till, with its own stock.'
                  : 'Try a different search, or clear the filters above.'}
              </p>
            </td></tr>
          )}{filtered.map(p => (
            <tr key={p.id} className="border-b border-gray-50"><td className="p-3"><div className="flex items-center gap-3"><div className={`w-11 h-11 bg-gray-100 rounded-xl flex-shrink-0 overflow-hidden flex items-center justify-center text-xl ${needsPhoto(p) ? 'ring-2 ring-amber-400' : ''}`} title={needsPhoto(p) ? 'Needs a new photo' : ''}>{p.image ? <img src={thumb(p.image, 88)} alt="" onError={e => { if (!e.target.dataset.fb) { e.target.dataset.fb = 1; e.target.src = p.image } }} className="w-full h-full object-cover" /> : ''}</div><div><b className="text-sm">{p.name}</b><br /><small className="text-gray-400">{p.category || '-'}</small></div></div></td><td className="p-3 font-bold text-sm">{money(p.price)}</td><td className="p-3 text-xs">{p.costPrice > 0 ? <span className={`font-bold ${((p.price - p.costPrice) / p.price * 100) >= 30 ? 'text-emerald-600' : ((p.price - p.costPrice) / p.price * 100) >= 15 ? 'text-amber-600' : 'text-red-500'}`}>{((p.price - p.costPrice) / p.price * 100).toFixed(0)}%</span> : <span className="text-stone-300">—</span>}</td><td className={`p-3 font-bold text-sm ${p.quantity === 0 ? 'text-red-500' : p.quantity <= 5 ? 'text-amber-500' : ''}`}>{p.quantity}</td><td className="p-3"><div className="flex gap-2 justify-center"><button onClick={() => setPromoting(p)} disabled={p.quantity === 0} title={p.quantity === 0 ? 'Out of stock' : 'Promote on TikTok or WhatsApp'} className="h-9 px-3 bg-[#0e7c86] text-white rounded-lg text-xs font-medium hover:bg-[#0b626a] disabled:opacity-30 transition">Promote</button><button onClick={() => openEdit(p)} className="h-9 px-3 border border-stone-300 rounded-lg text-xs font-medium text-stone-600 hover:bg-stone-100 transition">Edit</button><button onClick={() => del(p)} className="h-9 px-3 bg-[#c0492f] text-white rounded-lg text-xs font-medium hover:bg-[#a83d27] transition">Delete</button></div></td></tr>
          ))}</tbody></table></div>
      </div>
      <PromoteProduct product={promoting} open={!!promoting} onClose={() => setPromoting(null)} />

      <Modal open={modal} onClose={() => setModal(false)} title={form.id ? 'Edit Product' : 'Add Product'} footer={<><button onClick={() => setModal(false)} className="h-12 px-5 border border-stone-300 rounded-xl text-sm font-semibold text-stone-600">Cancel</button><button onClick={save} className="flex-1 h-12 bg-gray-700 text-white rounded-xl text-sm font-bold">Save</button></>}>
        <div className="space-y-4">
          <div><label className="block text-xs font-semibold text-gray-500 mb-2">Product Image</label><div className="flex items-center gap-4"><div className="w-20 h-20 bg-gray-100 rounded-xl overflow-hidden flex items-center justify-center text-3xl flex-shrink-0">{preview ? <img src={thumb(preview, 160)} alt="" onError={e => { if (!e.target.dataset.fb) { e.target.dataset.fb = 1; e.target.src = preview } }} className="w-full h-full object-cover" /> : ''}</div><div className="flex-1"><input type="file" accept="image/*" className="w-full text-sm file:mr-3 file:py-2 file:px-4 file:rounded-lg file:border-0 file:text-sm file:font-semibold file:bg-gray-50 file:text-gray-600" onChange={handleFile} /><p className="text-xs text-gray-400 mt-1">JPG, PNG or WebP up to 15MB. iPhone photos saved as HEIC cannot be shown on the web.</p></div></div></div>
          <div><label className="block text-xs font-semibold text-gray-500 mb-2">Name</label><input className="w-full h-13 px-4 bg-gray-50 border-2 border-gray-200 rounded-xl text-base" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></div>
          <div><label className="block text-xs font-semibold text-gray-500 mb-2">Category</label><select className="w-full h-13 px-4 bg-gray-50 border-2 border-gray-200 rounded-xl text-base appearance-none" value={form.category} onChange={e => setForm({ ...form, category: e.target.value })}><option value="">Select category...</option>{['Curtains','Kitchenware','Cookware Sets','Racks','Rods','Chairs','Carpets','Home Appliances','Blankets','Bed Sheets','Mats','Pillows','Towels & Covers','Artefacts & Decor','Other'].map(c => <option key={c} value={c}>{c}</option>)}</select></div>
          <div><label className="block text-xs font-semibold text-gray-500 mb-2">Description <span className="font-normal text-gray-400">(optional — used in promotions)</span></label><textarea rows={3} className="w-full px-4 py-3 bg-gray-50 border-2 border-gray-200 rounded-xl text-base resize-y" placeholder="A short selling line for TikTok and WhatsApp posts" value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} /></div>
          <div className="grid grid-cols-2 gap-3.5"><div><label className="block text-xs font-semibold text-gray-500 mb-2">Cost</label><input type="number" className="w-full h-13 px-4 bg-gray-50 border-2 border-gray-200 rounded-xl text-base" value={form.costPrice} onChange={e => setForm({ ...form, costPrice: e.target.value })} /></div><div><label className="block text-xs font-semibold text-gray-500 mb-2">Price</label><input type="number" className="w-full h-13 px-4 bg-gray-50 border-2 border-gray-200 rounded-xl text-base" value={form.price} onChange={e => setForm({ ...form, price: e.target.value })} /></div></div>
          <div><label className="block text-xs font-semibold text-gray-500 mb-2">Stock Quantity</label><input type="number" className="w-full h-13 px-4 bg-gray-50 border-2 border-gray-200 rounded-xl text-base" placeholder="e.g. 20" value={form.quantity} onChange={e => setForm({ ...form, quantity: e.target.value })} /></div>
          <div className="grid grid-cols-2 gap-3.5"><div><label className="block text-xs font-semibold text-gray-500 mb-2">Wholesale Price <span className="font-normal text-gray-400">(optional)</span></label><input type="number" className="w-full h-13 px-4 bg-gray-50 border-2 border-gray-200 rounded-xl text-base" placeholder="0.00" value={form.wholesalePrice} onChange={e => setForm({ ...form, wholesalePrice: e.target.value })} /></div><div><label className="block text-xs font-semibold text-gray-500 mb-2">Wholesale Min Qty</label><input type="number" className="w-full h-13 px-4 bg-gray-50 border-2 border-gray-200 rounded-xl text-base" placeholder="e.g. 5" value={form.wholesaleMinQty} onChange={e => setForm({ ...form, wholesaleMinQty: e.target.value })} /></div></div>
          <div><label className="block text-xs font-semibold text-gray-500 mb-2">Variant Group <span className="font-normal text-gray-400">(optional)</span></label><input className="w-full h-13 px-4 bg-gray-50 border-2 border-gray-200 rounded-xl text-base" placeholder="e.g. sunblock-curtains" value={form.groupTag} onChange={e => setForm({ ...form, groupTag: e.target.value })} /><p className="text-xs text-gray-400 mt-1.5">Give every colour/type of the same product the SAME group so 5 across colours triggers wholesale. Leave blank if no variants.</p></div>
          {num(form.price) > 0 && !num(form.costPrice) && (
            <div className="bg-red-50 border border-red-200 rounded-xl p-3 text-xs text-red-700">
              Without a cost price this product's profit is recorded as the full
              selling price, which overstates profit on every sale of it.
            </div>
          )}
          {num(form.costPrice) > 0 && num(form.price) > 0 && num(form.price) < num(form.costPrice) && (
            <div className="bg-red-50 border border-red-200 rounded-xl p-3 text-xs text-red-700">
              The selling price is below the cost price — every sale loses
              {' '}GHS {(num(form.costPrice) - num(form.price)).toFixed(2)}.
            </div>
          )}
          {num(form.wholesalePrice) > 0 && num(form.price) > 0 && num(form.wholesalePrice) >= num(form.price) && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-800">
              The wholesale price is not lower than retail, so buying more costs
              the same or more.
            </div>
          )}
          {num(form.wholesalePrice) > 0 && num(form.wholesaleMinQty) > 0 && <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-700">When a customer buys <b>{form.wholesaleMinQty}+</b> units, price switches from <b>GHS {num(form.price).toFixed(2)}</b> to <b>GHS {num(form.wholesalePrice).toFixed(2)}</b></div>}
        </div>
      </Modal>
    </div>
  )
}
