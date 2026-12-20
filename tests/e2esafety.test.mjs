import { suite } from './harness.mjs'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const t = suite('The end-to-end suites cannot write to the live shop')

/**
 * The browser suites answer every write themselves so a cash sale in a test is
 * not a cash sale in the shop. That rested on one CDP pattern, '*supabase.co/*',
 * and when the backend moved to api.bedtimehome.com the pattern matched nothing
 * at all -- so the stubbing silently stopped and eight suites would have posted
 * real sales, real orders, real stock movements and real uploads to a live
 * business. A test that writes to production still passes, so nothing said so.
 *
 * These assertions are the thing that says so. They run in plain Node, with no
 * Electron, so they are checked on every `npm test` rather than only when
 * somebody remembers to run the browser suites.
 */
const flow = readFileSync(join(root, 'tests/e2e/flow.cjs'), 'utf8')
const config = readFileSync(join(root, 'src/lib/runtimeConfig.js'), 'utf8')

const apiHost = new URL(config.match(/apiBase:\s*'([^']+)'/)[1]).host
const hosts = [...flow.matchAll(/'([a-z0-9.-]+\.[a-z]{2,})'/g)]
  .map(m => m[1])
  .filter(h => flow.slice(0, flow.indexOf('function apiHostFromSource')).includes(`'${h}'`))

t.ok('the app has a configured API host', !!apiHost, apiHost)
t.ok('the harness declares the hosts it intercepts', /WRITE_HOSTS\s*=\s*\[/.test(flow))
t.ok('the live API host is one of them',
  hosts.some(h => apiHost === h || apiHost.endsWith('.' + h) || apiHost.endsWith(h)),
  `${apiHost} vs ${hosts.join(', ')}`)

// The patterns must be built FROM that list, not written separately beside it,
// or the two drift and the list becomes decoration.
t.ok('the CDP patterns are built from the list',
  /patterns:\s*WRITE_HOSTS\.map/.test(flow))

// And the run must refuse rather than proceed unstubbed.
t.ok('an uncovered host stops the run instead of writing',
  /throw new Error\(/.test(flow) && /would NOT stub writes/.test(flow))

// The old single pattern must not come back on its own.
t.ok('there is no lone supabase.co pattern left',
  !/urlPattern:\s*'\*supabase\.co\/\*'/.test(flow))
