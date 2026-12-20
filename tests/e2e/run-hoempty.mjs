// Drives the live shop in its own Electron window. No Vite, no local build:
// this checks what a customer actually gets.
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
const here = dirname(fileURLToPath(import.meta.url)), root = join(here, '..', '..')
const electron = join(root, 'desktop/node_modules/.bin/electron' + (process.platform === 'win32' ? '.cmd' : ''))
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
const r = spawnSync(electron, [join(here, 'hoempty.e2e.cjs')], { env, stdio: 'inherit', shell: process.platform === 'win32' })
process.exit(r.status ?? 1)
