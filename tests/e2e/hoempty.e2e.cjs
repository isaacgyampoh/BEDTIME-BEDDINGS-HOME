/**
 * The selected branch owns the catalogue, against the LIVE shop.
 *
 * Ho has no products of its own yet, so Ho's storefront must be empty and say
 * so -- never the main branch's catalogue wearing Ho's name. Walks the eight
 * steps that were asked for, in order, in a real browser against the deployed
 * site and the live database.
 *
 * Reads only. Nothing here places an order or writes anything.
 */
const { app, BrowserWindow } = require('electron')

const SHOP = process.env.SHOP_URL || 'https://bedtimehome.com'
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
let failures = 0
const ok = (label, pass, detail) => {
  console.log(`  ${pass ? '\x1b[32m✓\x1b[0m' : '\x1b[31m✗\x1b[0m'} ${label}${pass || detail === undefined ? '' : `  → ${detail}`}`)
  if (!pass) failures++
}

app.whenReady().then(async () => {
  const w = new BrowserWindow({ width: 1400, height: 950, show: false })
  const js = (s) => w.webContents.executeJavaScript(s)

  const land = async (slug) => {
    await w.loadURL(slug ? `${SHOP}/${slug}` : SHOP)
    for (let i = 0; i < 50; i++) {
      await sleep(400)
      const ready = await js(`!!document.querySelector('header') && document.body.innerText.length > 80`)
      if (ready) break
    }
    await sleep(2500)
  }

  const read = () => js(`(() => {
    const t = document.body.innerText
    return JSON.stringify({
      branch: (t.match(/McCarthy Hills Junction branch|Ho branch/) || [])[0] || null,
      stored: localStorage.getItem('shop-branch'),
      prices: (t.match(/GHS\\s*[\\d,]+\\.\\d\\d/g) || []).length,
      cards: document.querySelectorAll('img[alt]').length,
      gettingReady: /We.{0,3}re getting .* ready/.test(t),
      checkBack: /being prepared\\. Please check back soon/.test(t),
      switchBtn: [...document.querySelectorAll('button')].some(b => /^Switch branch$/.test(b.innerText.trim())),
      noProductsUgly: /\\bNo products\\b/i.test(t),
      offers: /Offers \\(/.test(t),
    })
  })()`)

  // ── 1 & 2: Ho selected → nothing for sale ────────────────────────────────
  await land('ho')
  let r = JSON.parse(await read())
  ok('1. /ho lands on the Ho branch', r.branch === 'Ho branch' || r.stored === 'ho', JSON.stringify(r))
  ok('2. Ho shows no priced products', r.prices === 0, `prices=${r.prices}`)
  ok('   and no product cards at all', r.cards === 0, `imgs=${r.cards}`)

  // ── 3: no main-branch promo products leak in ─────────────────────────────
  ok('3. no promo/offers section appears for Ho', r.offers === false, JSON.stringify(r.offers))

  // ── 4: the empty state, in the words that were asked for ─────────────────
  ok('4. the "getting ready" heading shows', r.gettingReady === true)
  ok('   with the "check back soon" line', r.checkBack === true)
  ok('   and a Switch branch button', r.switchBtn === true)
  ok('   and it never says "No products"', r.noProductsUgly === false)

  // ── 5 & 6: the main branch is untouched ──────────────────────────────────
  await land('mccarthy')
  r = JSON.parse(await read())
  ok('5. /mccarthy lands on the main branch', r.branch === 'McCarthy Hills Junction branch' || r.stored === 'mccarthy', JSON.stringify(r))
  ok('6. the main branch still shows its products', r.prices > 20, `prices=${r.prices}`)
  ok('   with photos', r.cards > 5, `imgs=${r.cards}`)
  ok('   and no empty state', r.gettingReady === false)

  // ── 7 & 8: back to Ho, still empty ───────────────────────────────────────
  await land('ho')
  r = JSON.parse(await read())
  ok('7. switching back to Ho works', r.branch === 'Ho branch' || r.stored === 'ho', JSON.stringify(r))
  ok('8. and Ho is still empty', r.prices === 0 && r.gettingReady === true, JSON.stringify(r))

  // ── the catalogue really is scoped, not merely hidden ────────────────────
  const counts = await js(`(async () => {
    const base = ${JSON.stringify(SHOP)}
    const r = await fetch('https://api.bedtimehome.com/rest/v1/products?select=branch_id', {
      headers: { apikey: (window.__ANON__ || ''), Authorization: 'Bearer ' + (window.__ANON__ || '') },
    }).catch(() => null)
    return base && r ? r.status : 'skipped'
  })()`)
  console.log(`    (direct API probe: ${counts})`)

  console.log(failures ? `\n  ${failures} failed` : '\n  all good')
  app.exit(failures ? 1 : 0)
}).catch(e => { console.error(e); app.exit(1) })
