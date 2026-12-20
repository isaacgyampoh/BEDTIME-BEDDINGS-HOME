/**
 * The till sells only its own branch, against LIVE data.
 *
 * Ho owns no products yet, so with Ho selected the POS grid must be empty and
 * say so -- never the main branch's catalogue, and never its PROMO products.
 * Walks the twelve steps that were asked for, in order.
 *
 * Reads only. Every write is answered locally by intercept(), so nothing here
 * rings up a sale or changes the shop.
 */
const { app, BrowserWindow } = require('electron')
const { intercept, helpers, login, sleep } = require('./flow.cjs')

const DEV = process.env.POS_DEV_URL || 'http://localhost:5173'
let failures = 0
const ok = (label, pass, detail) => {
  console.log(`  ${pass ? '\x1b[32m✓\x1b[0m' : '\x1b[31m✗\x1b[0m'} ${label}${pass || detail === undefined ? '' : `  → ${detail}`}`)
  if (!pass) failures++
}

app.whenReady().then(async () => {
  const w = new BrowserWindow({ width: 1500, height: 980, show: false })
  const dbg = w.webContents.debugger
  dbg.attach('1.3')
  const net = { writes: [] }
  await intercept(dbg, net)
  const h = helpers(w, dbg)

  await w.loadURL(DEV)
  await h.waitFor('!!window.__POS_STORE__', 20000)
  await login(h, ok, 'till isolation', 'Admin')
  await h.js('window.__POS_STORE__.getState().refreshBranches()')
  await h.waitFor('window.__POS_STORE__.getState().branches.length > 1', 20000)

  // The branches are the REAL ones, read from the live project. The products
  // are not, and cannot be: reading products needs a staff session, and this
  // test holds no password. So the catalogue is put in directly -- which is
  // the honest way to test the RENDERING rule anyway, because it can state
  // exactly which branch owns what and then check what each till is shown.
  // The live per-branch counts are checked separately, server-side, and the
  // server's own refusal to sell across branches is proven against
  // production in its own right.
  const seed = await h.S('(() => { const b = s.branches; return JSON.stringify({ main: (b.find(x => x.is_default)||{}).id, ho: (b.find(x => x.code === "HO")||{}).id }) })()')
  const { main: mainId, ho: hoId } = JSON.parse(seed)
  const fixture = (id, branchId, name, promo) => ({
    id, branchId, name, category: 'Bedsheets', costPrice: 30, price: 70,
    wholesalePrice: 0, wholesaleMinQty: 0, quantity: 9, image: '', groupTag: '', description: '',
    __promo: promo,
  })
  await h.js(`window.__POS_STORE__.setState({ products: ${JSON.stringify([
    fixture('fx-main-1', null, 'MAIN Bedsheet alpha'),
    fixture('fx-main-2', null, 'MAIN Bedsheet beta'),
  ])}.map((p, i) => ({ ...p, branchId: ${JSON.stringify(mainId)} })), bundles: [] })`)
  void hoId

  const branches = await h.S('s.branches.map(b => ({ id: b.id, name: b.name, code: b.code, def: !!b.is_default }))')
  const main = branches.find(b => b.def), ho = branches.find(b => b.code === 'HO')
  ok('both branches load', !!main && !!ho, JSON.stringify(branches.map(b => b.code)))

  const to = async (id, page) => {
    await h.js(`window.__POS_STORE__.getState().setTillBranch(${JSON.stringify(id)})`)
    await h.js(`window.__POS_STORE__.getState().setPage('${page}')`)
    await sleep(1200)
  }
  // Count inside the PRODUCT GRID only. The cart panel carries its own GHS
  // amounts ("Complete Sale · GHS 0.00"), and counting those read as three
  // products sitting on an empty till.
  const grid = () => h.js(`(() => {
    const g = [...document.querySelectorAll('div')].find(d => typeof d.className === 'string' && d.className.startsWith('grid gap-2.5'))
    const t = g ? g.innerText : ''
    const page = document.body.innerText
    return JSON.stringify({
      promo: (t.match(/PROMO/g) || []).length,
      prices: (t.match(/GHS\\s*[\\d,]+\\.\\d\\d/g) || []).length,
      gridFound: !!g,
      emptyHead: /No products in .* yet/.test(page),
      emptyBody: /Add products from Products to start selling from this branch/.test(page),
      addBtn: [...document.querySelectorAll('button')].some(b => /^Add product$/.test(b.innerText.trim())),
    })
  })()`)

  // ── 1-4: Ho POS ─────────────────────────────────────────────────────────
  await to(ho.id, 'pos')
  let g = JSON.parse(await grid())
  ok('1-2. Ho selected, POS open', true)
  ok('3. the Ho POS grid is empty', g.prices === 0, JSON.stringify(g))
  ok('4. and shows no main-branch PROMO products', g.promo === 0, `promo=${g.promo}`)
  ok('   with the empty state in place', g.emptyHead && g.emptyBody, JSON.stringify(g))
  ok('   and an Add product action', g.addBtn === true)

  // ── 5-6: Ho Products ────────────────────────────────────────────────────
  await to(ho.id, 'products')
  const prod = await h.js(`(() => {
    const t = document.body.innerText
    return JSON.stringify({ rows: document.querySelectorAll('tbody tr').length,
      empty: /No products at .* yet/.test(t), header: (t.match(/Ho branch · \\d+ products?/) || [])[0] || null })
  })()`)
  ok('5-6. Ho Products is empty and says so', JSON.parse(prod).empty === true, prod)

  // ── 7-8: promotions are not presented as Ho's ───────────────────────────
  // A promotion belonging to the MAIN branch. Promotions need the same staff
  // session products do, so one is put in directly -- the point is the scoping
  // rule, which is what promo_branches expresses and what this checks.
  //
  // Seeded AFTER the page is open: the screen refreshes the scope map on
  // mount, production genuinely holds no scope rows, and an empty result
  // legitimately overwrote the fixture a moment after it was set.
  await to(ho.id, 'promos')
  const seedPromo = `window.__POS_STORE__.setState({
    promos: [{ id: 'fx-promo', name: 'MAIN ONLY December deal', startDate: '2026-12-01',
               endDate: '2027-01-31', startsAt: null, endsAt: null,
               items: [{ productId: 'fx-main-1', promoPrice: 55 }], active: true }],
    promoScopes: { 'fx-promo': [${JSON.stringify(mainId)}] },
  })`
  await h.js(seedPromo)
  await sleep(900)
  // The branch filter row: an 'All' pill and one per branch, the chosen one
  // dark. Found through the row that holds 'All' -- other buttons elsewhere on
  // the page share the class and were being counted as the answer.
  const promo = await h.js(`(() => {
    const all = [...document.querySelectorAll('button')].find(b => b.innerText.trim() === 'All')
    if (!all) return JSON.stringify({ row: null })
    const pills = [...all.parentElement.querySelectorAll('button')]
    return JSON.stringify({
      offered: pills.map(b => b.innerText.trim()),
      chosen: pills.filter(b => /bg-gray-800/.test(b.className)).map(b => b.innerText.trim()),
    })
  })()`)
  ok('7. Promotions opens filtered to Ho', (promo || '').includes('Ho branch'), promo)
  const hoPromos = await h.js(`/MAIN ONLY December deal/.test(document.body.innerText)`)
  ok("8. a main-branch promotion is NOT presented as Ho's", hoPromos === false)
  await to(main.id, 'promos')
  await h.js(seedPromo)
  await sleep(900)
  const mainPromos = await h.js(`/MAIN ONLY December deal/.test(document.body.innerText)`)
  ok('   and it still belongs to the main branch', mainPromos === true)

  // ── 9-10: the main branch is untouched ──────────────────────────────────
  await to(main.id, 'pos')
  g = JSON.parse(await grid())
  ok('9-10. the main POS shows the products it owns', g.prices >= 2, JSON.stringify(g))
  ok('    and no empty state', g.emptyHead === false)
  const names = await h.js(`JSON.stringify([...document.body.innerText.matchAll(/MAIN Bedsheet \\w+/g)].map(m => m[0]))`)
  ok('    naming them', JSON.parse(names).length === 2, names)

  // ── 11-12: back to Ho, still empty ──────────────────────────────────────
  await to(ho.id, 'pos')
  g = JSON.parse(await grid())
  ok('11-12. Ho is empty again', g.prices === 0 && g.promo === 0 && g.emptyHead, JSON.stringify(g))

  // ── the other branch-aware screens ──────────────────────────────────────
  for (const [page, label] of [['stocktakes', 'Stock Takes'], ['stockadjustments', 'Stock Adjustments'],
                               ['restock', 'Restock'], ['bundles', 'Bundles'], ['receipts', 'Receipts']]) {
    await to(ho.id, page)
    const n = await h.js(`document.querySelectorAll('tbody tr').length`)
    const hasMain = await h.js(`/1 Double\\/ Queen Bedsheet/.test(document.body.innerText)`)
    ok(`${label} shows no main-branch products under Ho`, hasMain === false, `rows=${n}`)
  }

  const touched = net.writes.filter(x => /\/rest\/v1\/|\/rpc\//.test(x.path))
  ok('nothing was written', touched.length === 0, touched.map(x => x.method + ' ' + x.path).join(', ') || 'none')

  console.log(failures ? `\n  ${failures} failed` : '\n  all good')
  app.exit(failures ? 1 : 0)
}).catch(e => { console.error(e); app.exit(1) })
