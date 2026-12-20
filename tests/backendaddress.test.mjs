import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { suite } from './harness.mjs'

const t = suite('No shipping code can point a till at a retired backend')

/**
 * THE OUTAGE THIS PINS DOWN
 *
 * The desktop installer packages a snapshot of dist/ and loads it from disk,
 * so whatever Vite inlined at build time is frozen into the binary. The
 * release workflow passed no VITE_* variables at all, so every installer ever
 * published compiled in the source fallbacks -- the hosted Supabase project
 * retired on 25 November 2026, whose hostname now returns NXDOMAIN and whose
 * anon key returns 401 against the live API.
 *
 * The till therefore showed real-but-old products and promotions while the
 * project was still serving its frozen copy, and then nothing at all once it
 * was deleted. It could not be repointed without a new installer, and the
 * last installer was built on 24 September 2026.
 *
 * Nothing failed anywhere: not a build, not a lint, not a test. A fallback
 * that silently addresses a dead host looks exactly like a fallback that
 * works. This is the check that makes it look different.
 */

const RETIRED = ['wqkgfvmvuljzexhevlnp.supabase.co']
const LIVE_API = 'https://api.bedtimehome.com'

// fileURLToPath, not new URL().pathname: on Windows the latter yields
// '/C:/...', which no fs call can open. Every other test here already
// does it this way; these two did not, and the Windows release runner is
// where that showed up.
const root = join(fileURLToPath(new URL('.', import.meta.url)), '..')

function sourceFiles(dir) {
  const out = []
  let entries
  try { entries = readdirSync(dir) } catch { return out }
  for (const name of entries) {
    if (name === 'node_modules') continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...sourceFiles(p))
    else if (/\.(jsx?|mjs|cjs)$/.test(name)) out.push(p)
  }
  return out
}

// Files allowed to NAME a retired host, because naming it is how they refuse
// to use it. They must not use it as an address.
const MIGRATION_LISTS = new Set([
  'src/lib/runtimeConfig.js',
  'desktop/main.js',
])

const offenders = []
for (const dir of ['src', 'storefront/src', 'desktop']) {
  for (const file of sourceFiles(join(root, dir))) {
    const rel = relative(root, file).split(sep).join('/')
    const text = readFileSync(file, 'utf8')
    for (const host of RETIRED) {
      if (!text.includes(host)) continue
      if (MIGRATION_LISTS.has(rel)) continue
      offenders.push(`${rel} still addresses ${host}`)
    }
  }
}

t.ok(
  offenders.length === 0
    ? 'no shipping source addresses a retired backend'
    : `RETIRED BACKEND STILL ADDRESSED: ${offenders.join('; ')}`,
  offenders.length === 0,
)

// The defaults must be the live backend, because a build with no environment
// is exactly what the desktop workflow produced for a year.
const cfg = readFileSync(join(root, 'src/lib/runtimeConfig.js'), 'utf8')
t.ok('the built-in default API address is the live backend', cfg.includes(LIVE_API))
t.ok('the built-in default is not a retired host',
  !RETIRED.some(h => new RegExp(`apiBase:\\s*'https://${h.replace(/\./g, '\\.')}`).test(cfg)))

// The desktop must be able to be repointed without a new installer.
const main = readFileSync(join(root, 'desktop/main.js'), 'utf8')
t.ok('the desktop resolves its address at runtime', main.includes('resolveConfig'))
t.ok('the desktop hands that address to the renderer synchronously',
  main.includes('--pos-config='))
t.ok('the desktop migrates a till off a retired host', main.includes('RETIRED_HOSTS'))

const preload = readFileSync(join(root, 'desktop/preload.js'), 'utf8')
t.ok('preload exposes the config for module-scope use', /config:\s*posConfig\(\)/.test(preload))

// And the release workflow must pass the values, so a fresh build is right
// even before the runtime override is considered.
const wf = readFileSync(join(root, '.github/workflows/desktop-build.yml'), 'utf8')
t.ok('the release build is given VITE_SUPABASE_URL', wf.includes('VITE_SUPABASE_URL'))
t.ok('the release build is given the anon key', wf.includes('VITE_SUPABASE_ANON_KEY'))
t.ok('the release refuses to publish a bundle naming a retired backend',
  wf.includes('retired backend'))
