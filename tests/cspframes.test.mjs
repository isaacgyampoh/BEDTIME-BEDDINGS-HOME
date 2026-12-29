import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { suite } from './harness.mjs'

const t = suite('Anything the app embeds is allowed by its own CSP')

/**
 * THE BREAKAGE THIS PINS
 *
 * The Content-Security-Policy was moved from report-only to enforced, which
 * was the right move -- and it silently broke the map on the shop's "Visit
 * our shop" panel.
 *
 * frame-src falls back to child-src, which falls back to default-src. The
 * policy sets `default-src 'self'` and named no frame-src, so a Google Maps
 * iframe became a same-origin-only request and never loaded. Verified in
 * Safari on the live site: the iframe's contentDocument was reachable, which
 * for a cross-origin frame means nothing ever loaded there.
 *
 * Nothing failed. No console anyone was watching, no test, no monitor -- the
 * page simply had a blank rectangle where the map used to be. That is the
 * characteristic shape of a CSP regression: everything still "works" except
 * the one thing that was quietly refused.
 *
 * So: every cross-origin iframe in each app must be named in that app's own
 * frame-src. The POS has none and deliberately gets no frame-src at all,
 * which this also protects -- adding an embed there will fail here until the
 * policy is updated with it.
 */

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..')

const APPS = [
  { name: 'POS', src: 'src', headers: 'public/_headers' },
  { name: 'shop front', src: 'storefront/src', headers: 'storefront/public/_headers' },
]

function jsxFiles(dir) {
  const out = []
  let entries
  try { entries = readdirSync(dir) } catch { return out }
  for (const name of entries) {
    if (name === 'node_modules') continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...jsxFiles(p))
    else if (/\.jsx?$/.test(name)) out.push(p)
  }
  return out
}

/** The enforced policy, as a directive -> value map. */
function enforcedCsp(headersPath) {
  const text = readFileSync(headersPath, 'utf8')
  const line = text.split('\n').find(
    l => /Content-Security-Policy:/i.test(l) && !/Report-Only/i.test(l))
  if (!line) return null
  const policy = line.slice(line.indexOf(':') + 1).trim()
  const out = {}
  for (const part of policy.split(';')) {
    const bits = part.trim().split(/\s+/).filter(Boolean)
    if (bits.length) out[bits[0]] = bits.slice(1)
  }
  return out
}

/** Cross-origin iframe srcs written into the source of an app. */
function embeddedOrigins(srcDir) {
  const origins = new Set()
  for (const file of jsxFiles(srcDir)) {
    const text = readFileSync(file, 'utf8')
    // Only literal https:// srcs. A srcdoc or blob: frame is same-origin and
    // needs no frame-src, which is how the receipt printer works.
    for (const m of text.matchAll(/<iframe[\s\S]{0,400}?src=["'](https?:\/\/[^"']+)["']/g)) {
      try { origins.add(new URL(m[1]).origin) } catch { /* not a URL */ }
    }
  }
  return [...origins]
}

for (const app of APPS) {
  const csp = enforcedCsp(join(root, app.headers))
  t.ok(`${app.name}: ships an enforced CSP`, !!csp)
  if (!csp) continue

  // The fallback chain is the trap: without frame-src, frames are governed by
  // default-src, and 'self' means no embed loads at all.
  const allowed = csp['frame-src'] || csp['child-src'] || csp['default-src'] || []
  const origins = embeddedOrigins(join(root, app.src))

  if (origins.length === 0) {
    t.ok(`${app.name}: embeds nothing cross-origin`, true)
    continue
  }

  for (const origin of origins) {
    t.ok(
      allowed.includes(origin)
        ? `${app.name}: ${origin} is allowed to be framed`
        : `${app.name}: EMBEDS ${origin} but the CSP allows only [${allowed.join(' ') || 'nothing'}] -- it will render blank`,
      allowed.includes(origin),
    )
  }
}

// The specific one that broke, named so a future edit cannot quietly drop it.
const shopCsp = enforcedCsp(join(root, 'storefront/public/_headers'))
t.ok('the shop front still permits the Google map it embeds',
  !!shopCsp && (shopCsp['frame-src'] || []).includes('https://www.google.com'))
