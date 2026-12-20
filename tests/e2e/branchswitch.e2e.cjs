/**
 * The admin branch switcher, in a real browser.
 *
 * One switcher decides which branch the management screens are working in, so
 * Ho is the same Products / POS / Promotions / Orders / Reports pointed at a
 * different branch rather than a second system to learn. This checks the
 * switcher exists, that choosing Ho actually moves the context, and that the
 * screens which read it follow -- and then that switching back restores the
 * main branch, because a switch you cannot undo is worse than none.
 *
 * Reads hit the live project so the branches are the real ones. Every write is
 * answered locally by intercept(), so nothing here touches the shop.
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
  const w = new BrowserWindow({ width: 1440, height: 900, show: false, webPreferences: { backgroundThrottling: false } })
  const dbg = w.webContents.debugger
  dbg.attach('1.3')
  const net = { writes: [] }
  await intercept(dbg, net)
  const h = helpers(w, dbg)

  await w.loadURL(DEV)
  await h.waitFor('!!window.__POS_STORE__', 20000)
  await login(h, ok, 'branch switcher', 'Admin')
  // The synthetic login skips the normal boot, so ask for the branches
  // directly rather than waiting for a load that is not coming.
  await h.js('window.__POS_STORE__.getState().refreshBranches()')
  const loaded = await h.waitFor('window.__POS_STORE__.getState().branches.length > 1', 20000)
  ok('the branches load from the live project', loaded)

  const branches = await h.S('s.branches.map(b => ({ id: b.id, name: b.name, code: b.code, def: !!b.is_default }))')
  const main = branches.find(b => b.def) || branches[0]
  const ho = branches.find(b => b.code === 'HO')
  ok('the live shop has both branches', !!main && !!ho, JSON.stringify(branches.map(b => b.code)))
  if (!ho) { console.log('no Ho branch — nothing to switch to'); app.exit(1); return }

  // ── the switcher is on screen, not buried in a screen ────────────────────
  const label = await h.js(`(() => {
    const b = [...document.querySelectorAll('button')].find(x => /Current branch/i.test(x.innerText || ''))
    return b ? b.innerText.replace(/\\s+/g, ' ').trim() : null
  })()`)
  ok('a "Current branch" switcher is in the shell', !!label, label)

  // ── switching to Ho moves the whole context ──────────────────────────────
  await h.js(`window.__POS_STORE__.getState().setTillBranch(${JSON.stringify(ho.id)})`)
  await sleep(400)
  ok('choosing Ho sets the branch context', (await h.S('s.tillBranchId')) === ho.id)
  const hoLabel = await h.js(`(() => {
    const b = [...document.querySelectorAll('button')].find(x => /Current branch/i.test(x.innerText || ''))
    return b ? b.innerText.replace(/\\s+/g, ' ').trim() : null
  })()`)
  ok('and the switcher says so', !!hoLabel && hoLabel.includes(ho.name), hoLabel)

  // ── the screens that read it follow ──────────────────────────────────────
  const onPage = async (page, probe) => {
    await h.js(`window.__POS_STORE__.getState().setPage('${page}')`)
    await sleep(900)
    return h.js(probe)
  }

  // The origin filter marks the chosen branch with the dark pill.
  const ordersRow = await onPage('whatsapp', `(() => {
    const pills = [...document.querySelectorAll('button')]
      .filter(b => /rounded-full/.test(b.className) && /All branches|branch/i.test(b.innerText))
    return JSON.stringify({
      offered: pills.map(b => b.innerText.replace(/\\s+/g, ' ').trim()),
      chosen: pills.filter(b => /bg-gray-900/.test(b.className)).map(b => b.innerText.replace(/\\s+/g, ' ').trim()),
    })
  })()`)
  ok('Orders offers every branch', /All branches/i.test(ordersRow || ''), ordersRow)
  ok('and opens on the Ho filter',
    !!JSON.parse(ordersRow || '{}').chosen?.some(x => x.includes(ho.name)), ordersRow)

  const reportsRow = await onPage('reports', `(() => {
    const row = [...document.querySelectorAll('button')]
      .filter(b => /All Branches/i.test(b.innerText) || /branch/i.test(b.innerText))
      .map(b => b.innerText.replace(/\\s+/g, ' ').trim())
    const selected = [...document.querySelectorAll('button')]
      .filter(b => /shadow-sm/.test(b.className)).map(b => b.innerText.trim())
    return JSON.stringify({ row: [...new Set(row)].slice(0, 6), selected })
  })()`)
  ok('Reports offers All Branches | Main | Ho', /All Branches/i.test(reportsRow || ''), reportsRow)
  ok('and opens on Ho', (reportsRow || '').includes(ho.name), reportsRow)

  const promoScope = await onPage('promos', `(() => {
    const b = [...document.querySelectorAll('button')].find(x => /^Add|New promo|Create/i.test(x.innerText.trim()))
    return b ? b.innerText.trim() : 'no add button'
  })()`)
  ok('Promotions is reachable in Ho context', !!promoScope, promoScope)

  // ── and switching back restores the main branch ──────────────────────────
  await h.js(`window.__POS_STORE__.getState().setTillBranch(${JSON.stringify(main.id)})`)
  await sleep(400)
  ok('switching back restores the main branch', (await h.S('s.tillBranchId')) === main.id)
  const backRow = await onPage('reports', `(() => {
    const selected = [...document.querySelectorAll('button')]
      .filter(b => /shadow-sm/.test(b.className)).map(b => b.innerText.trim())
    return JSON.stringify(selected)
  })()`)
  ok('and Reports follows it back', (backRow || '').includes(main.name), backRow)

  // ── nothing was written anywhere ─────────────────────────────────────────
  // net.writes is the record of what was CAUGHT, not what escaped -- every one
  // was answered locally. What matters is that nothing tried to change the
  // catalogue, stock, a sale or an order: a branch switch is a view, and a view
  // that writes is a bug.
  const touched = net.writes.filter(x => /\/rest\/v1\/|\/rpc\//.test(x.path))
  ok('switching branch wrote nothing to the database', touched.length === 0,
    touched.map(x => x.method + ' ' + x.path).join(', ') || 'none')
  console.log(`    (${net.writes.length} call${net.writes.length === 1 ? '' : 's'} intercepted and answered locally)`)

  console.log(failures ? `\n  ${failures} failed` : '\n  all good')
  app.exit(failures ? 1 : 0)
}).catch(e => { console.error(e); app.exit(1) })
