/**
 * Which backend this copy of the POS talks to, decided at RUNTIME.
 *
 * WHY THIS FILE EXISTS -- the desktop outage of November 2026
 *
 * The desktop installer packages a snapshot of `dist/` (see
 * desktop/package.json extraResources) and loads it from disk over file://.
 * Whatever Vite inlined at build time is therefore frozen into the binary for
 * the life of that installation.
 *
 * The release workflow built with no VITE_* variables at all, so every
 * installer compiled in the fallbacks below -- which pointed at the old
 * hosted Supabase project. On 25 November 2026 the backend moved to Contabo;
 * the old project kept serving its frozen copy for a while, which is exactly
 * why the till showed real-but-old products and promotions while the web POS
 * showed current ones. The project was then deleted and its hostname now
 * returns NXDOMAIN, so the till could reach nothing at all.
 *
 * No amount of in-app synchronising can rescue a build hard-wired to a dead
 * hostname. The address itself has to be something an installed copy can be
 * told, which is what this resolves:
 *
 *   1. the desktop's runtime config, handed to the renderer by preload
 *      (changeable on an installed machine, no reinstall)
 *   2. the build-time VITE_* values, for the web deploys
 *   3. the live defaults below
 *
 * The defaults are now the LIVE backend, so even a build made with no
 * environment at all reaches the right place. They are deliberately the same
 * public values that ship in every browser bundle -- the anon key is public
 * by design and the row policies, not its secrecy, are what protect the data.
 */

const LIVE = {
  apiBase: 'https://api.bedtimehome.com',
  anonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiIsImlzcyI6InN1cGFiYXNlIiwiaWF0IjoxNzk1NTM0NTIyLCJleHAiOjIxMTA4OTQ1MjJ9.riVLLDub2YuLym3Umm11Y6KigpHW4Vw6-igjwiOVAV4',
  imageHost: 'https://bedtime-images.nanagyams99.workers.dev',
}

/**
 * Vite statically replaces `import.meta.env.VITE_X` ONLY when it is written
 * as that exact member expression -- a destructure or `import.meta.env?.X`
 * leaves it undefined in the production bundle, which this project has been
 * bitten by before. Hence the long form, and the try/catch so the module can
 * still be imported from plain Node in tests, where `import.meta.env` does
 * not exist.
 */
let BUILD = {}
try {
  BUILD = {
    apiBase: import.meta.env.VITE_SUPABASE_URL,
    anonKey: import.meta.env.VITE_SUPABASE_ANON_KEY,
    imageHost: import.meta.env.VITE_IMAGE_HOST,
  }
} catch {
  BUILD = {}
}

function desktopConfig() {
  try {
    const c = typeof window !== 'undefined' && window.posDesktop && window.posDesktop.config
    return c && typeof c === 'object' ? c : {}
  } catch {
    return {}
  }
}

const DESK = desktopConfig()

const pick = (...vals) => {
  for (const v of vals) {
    if (typeof v === 'string' && v.trim()) return v.trim().replace(/\/+$/, '')
  }
  return ''
}

export const API_BASE = pick(DESK.apiBase, BUILD.apiBase, LIVE.apiBase)
export const ANON_KEY = pick(DESK.anonKey, BUILD.anonKey, LIVE.anonKey)

/**
 * The image host may legitimately be empty -- that means "serve images from
 * the API host as before" -- so an explicit empty string must win over the
 * default rather than fall through to it.
 */
export const IMAGE_HOST = (() => {
  for (const v of [DESK.imageHost, BUILD.imageHost]) {
    if (typeof v === 'string') return v.trim().replace(/\/+$/, '')
  }
  return LIVE.imageHost
})()

/** Which layer decided the address. Shown on the health screen. */
export const CONFIG_SOURCE =
  pick(DESK.apiBase) ? 'desktop-runtime' : pick(BUILD.apiBase) ? 'build-time' : 'built-in default'

/**
 * Hosts that must never be used again: the retired project. An installed
 * desktop may still be carrying one of these in its saved settings, and the
 * migration in desktop/main.js uses this list to drop it.
 */
export const RETIRED_HOSTS = ['wqkgfvmvuljzexhevlnp.supabase.co']

export function isRetiredHost(url) {
  const s = String(url || '')
  return RETIRED_HOSTS.some((h) => s.includes(h))
}
