# Bedtime — desktop synchronisation and sales branches

20 December 2026. Everything below was applied to production and verified
against it. Where something is unproven or undone, it says so.

---

## 1. Root cause of the stale desktop

Proven from the repository, not inferred.

| Evidence | Finding |
|---|---|
| `desktop/package.json` | `extraResources: ../dist → app` — the installer **packages a snapshot** of the web build |
| `desktop/main.js:85` | `loadFile(appIndex())` — loads that snapshot from disk, never the network |
| `.github/workflows/desktop-build.yml` | built with `env: GH_TOKEN` only — **no `VITE_*` at all** |
| `src/lib/supabase.js:8` | so every installer compiled in the fallback `https://wqkgfvmvuljzexhevlnp.supabase.co`, and that project's anon key |
| `host wqkgfvmvuljzexhevlnp.supabase.co` | **NXDOMAIN** — retired 25 November, and its key returns **401** against the live API |
| GitHub releases | latest was **v1.0.9, 24 September 2026** — three months before the migration |

**The till was hard-wired at compile time to a backend that no longer exists,
and could not be repointed without a new installer that nobody had built.**

The timeline matches the symptom exactly: after the 25 November cutover the
old project kept serving its frozen copy, so the till showed real-but-old
products and promotions while the web POS showed current ones. Once the
project was deleted the till could reach nothing at all.

`electron-updater` was never broken. It had nothing to find.

### A second, independent cause

`SELECT * FROM pg_publication` returned **nothing**. There was no
`supabase_realtime` publication, so every `postgres_changes` subscription the
POS makes — products, sales, orders — had been receiving nothing since the
migration. `app-full-resync.sh` drops and recreates `public`, which takes the
publication with it. **The other tenant on this server has none either.**

This affected the web POS too; frequent reloads simply hid it.

---

## 2. What changed

**The address is now data, not code.** `src/lib/runtimeConfig.js` resolves it
at runtime: desktop runtime config → build-time `VITE_*` → live defaults. The
desktop main process resolves it and hands it to the renderer **on argv**,
synchronously, because the renderer picks its address at module scope before
any async IPC could answer.

A till carrying the retired host in its settings is migrated off it on next
start, and the repoint is recorded rather than done silently. Only the address
is touched — printer, kiosk, display and register settings are left alone, and
held carts live in storage this never reads.

The release workflow now passes the values and **refuses to publish** a bundle
that names the retired project or omits the live API.

Also stale, found while tracing it: the storefront's fallback URL and key, the
CSP in both `_headers`, and `scripts/healthcheck.sh` — which had been
health-checking the deleted project, so its verdict meant nothing.

**Released as v1.1.4**, with installer and `latest.yml` published. An installed
v1.0.9 till sees it and updates itself on next quit. No reinstall.

---

## 3. Database changes

All reversible; each file carries its own rollback.

| | |
|---|---|
| **057** | `supabase_realtime` publication, catalogue tables only |
| **058** | `catalogue_revision` — four rows, bumped by statement-level triggers |
| **059** | `branches`, `fulfillment_locations`, order origin on `sales` and `whatsapp_orders`, backfill, trigger, indexes |
| **060** | `resolve_branch()`, `record_sale` gains `p_branch` |
| **061** | `promo_branches`, optional `starts_at`/`ends_at`, branch-aware `product_effective_price()`, `active_promos()` |
| **062** | `resolve_branch()` made idempotent — fixes a refused-sale bug |
| **063** | `public_order_create` carries the branch |

Backup taken before the schema change
(`/srv/central/backups/bedtime-pre059-20261220T105938Z.sql.gz`), on top of the
nightly that ran at 02:15.

---

## 4. Sync architecture

**Not realtime.** With the publication added, Realtime still refuses:

```
column "slot_changes_count" does not exist
```

This database's `realtime` schema is at `20240321100241`; the running Realtime
v2.148.3 expects a much later one. Another tenant here is on `20261009120000`,
so bedtime is ~20 months behind the container reading it. Repairing that is
surgery on a service two shops share, and I did not do it to a live platform as
a side quest. The publication is left in place, correct and harmless, for
whenever that is fixed.

**Revision counters instead.** `catalogue_revision` is four rows; a till asks
"what revision are you on?" — **155 bytes measured on the wire** — and refetches
only the resources whose number moved. Polling the catalogue itself would be
~200 KB a time; at one poll a minute per terminal that is ~290 MB a day per
till to discover that nothing changed.

Checks fire on startup once the identity is known, on `visibilitychange`
(returning to the POS, and waking from sleep), on `online`, and on a 60-second
backstop.

Asking also behaves correctly where a socket does not: a till that was asleep
or offline finds out the moment it asks, instead of having missed a broadcast.

---

## 5. Offline and reconnect

A failed check is **not** an error to act on. The last confirmed catalogue
stays, the till keeps selling from it, and only the status line changes.
Nothing clears data; nothing touches carts, held sales or anything unsynced.

The status line is deliberately quiet — grey and just the time when healthy,
amber only when the server cannot be reached, nothing at all before the first
check:

```
Synced · 10:45 AM
Offline · last synced 18 minutes ago
```

Worth knowing: Safari suspends timers for a tab that is not the selected one,
so a hidden tab stops polling. That is correct, and `visibilitychange` is what
brings it back — confirmed by watching a tab go visible and sync.

---

## 6. Branch architecture

Two tables, deliberately not one:

- **`branches`** — where a sale came from (Accra, Ho)
- **`fulfillment_locations`** — which stock pool served it (Central warehouse)

Ho is a place orders come from, not a place stock sits. Modelling it as a
warehouse would create a second stock count, which is the one thing the
business does not have. The second table has one row today and looks
redundant; it is the seam for the day a real second warehouse opens, so that
is a row rather than a migration across every historical sale.

**Branch is data.** Nothing reads a branch code; adding Kumasi is a row in the
Branches screen. The campaign URL is a column (`slug`), not a route.

1,843 sales and 959 orders were backfilled to the default branch — a value
where there was none, changing no total, date, id or status. A `BEFORE INSERT`
trigger fills the origin from whichever branch is currently default, rather
than a column default that would freeze today's id into the schema.
`branch_id` is `NOT NULL` from here.

**Deletion is refused by the database**, not merely hidden in the UI. Orders
point at their branch. Switching off stops new orders and falls the campaign
link back to the default, while every order keeps its label.

---

## 7. How shared stock is protected

Unchanged, and deliberately so. `record_sale` takes stock under
`SELECT … FOR UPDATE` followed by one decrementing `UPDATE`. Branch is recorded
beside a sale and appears nowhere in that path.

Proven with **two real concurrent sessions** racing the last unit:

```
accra -> REFUSED (Not enough stock)
ho    -> WON (receipt RCP20261220-001)
stock left: 0        sales of it: 1
```

Exactly one won. Stock went to 0, not −1.

---

## 8. How Ho promotions work

`promo_branches` is a join table, and **no rows means every branch**. That
direction matters: every promotion that existed before branches continues to
apply everywhere untouched, and the failure mode of forgetting is "applies
everywhere" — the status quo — rather than "silently applies nowhere".

`product_effective_price()` is already what `record_sale` trusts; the line is
stored with *the price the database says, not the browser*, and a cart whose
total disagrees is refused. Making that function branch-aware **is** the
security story: an Accra customer cannot be given a Ho price, because nothing
the browser sends chooses the price. They can only ask for a branch, and
`resolve_branch()` decides whether it is real and active.

Unknown or inactive falls back to the default rather than refusing — a stale
campaign link should not become a failed checkout for a customer who did
nothing wrong. Misattribution is recoverable from the order record; a refused
payment is not.

Timezone checked rather than assumed: the database is UTC and Ghana is UTC+0
all year, so `CURRENT_DATE` already is the Accra date.

---

## 9. Tests performed, and their results

**Automated:** 837 pass, 0 fail, 0 lint errors. New suites cover the backend
address, the sync engine, the branch context and the sale-failure message.

**Against production, in rolled-back transactions** (no sale created, no stock
moved):

| Test | Result |
|---|---|
| Start 10 → Accra 2 → Ho 3 | **8 → 5**, one stock row |
| Oversell 6 of 5 | refused, quantity unchanged |
| Ho price / Accra price | **70** / **100** |
| Ho sale at 70 | accepted |
| Accra forcing 70 | **refused** |
| Promo expiry / future start | both handled, no job needed |

**With real concurrency** (isolated test product, deleted after): exactly one
of two simultaneous sales won; sales returned to 1,843 and GHS 973,811.00.

**Web orders:** a Ho order with a **Kumasi** address kept the Ho price and the
HO label; a forged `<script>ho` fell back to Accra at full price.

**Branch management, live API with a real staff token:** anon create **401**,
staff create **201**, disable **204**, **DELETE 403**.

**Campaign link, live in Safari:** `/ho` → "Shopping from: Ho"; survives
navigation; the plain site shows no strip; `/kumasi` falls back silently.

**Sync, live in a browser:** product revision 3 → 4 after a server-side edit;
the browser polled, then refetched products — **~20 seconds, no reload**.

### Bugs this testing found

- **`resolve_branch` was not idempotent.** `record_sale` resolved the branch
  then passed the *id* down; `resolve_branch` matched only code and slug, fell
  back to Accra, and priced a Ho sale at 100. The symptom was a **refused
  sale** — the guard that rejects a lying cart firing against an honest one.
- **The release was unbuildable on Windows.** `tests/label.test.mjs` used
  `/(^|\/)index\.html$/`, which matches nothing against `storefront\index.html`.
  CI runs on Linux and the release is the only Windows job, so every commit
  since September went out untested on the platform the installer is built for.
- **Two of my own tests** used `new URL().pathname`, which yields `/C:/…` on
  Windows. Fixed to `fileURLToPath`, as every other test here already did.
- **I called `getSupabase()` in the storefront**, which exports the `supabase`
  instance. It threw inside an async IIFE and failed silently; eslint reports
  nothing even with `no-undef` forced on. Only the browser caught it.

---

## 10. Production state

```
sales 1,843   orders 959   products 721   money GHS 973,811.00
```

Identical before and after every migration. Monitor: 14 checks.
Everytinroom untouched — containers up 2 weeks, its site file unchanged.

Two monitor/isolation items, **both pre-existing and neither caused by this
work**:

1. **`reconciliation: 90 charges pending over 45 min`** — not a job failure.
   `btm-reconcile-payments` succeeded 36 times in three hours, newest response
   11:57 (`{"success": true, "checked": 6}`). These are **79 genuinely unpaid
   orders from 14–19 December** — customers who began a checkout and never
   paid. Worth someone chasing; it is not a fault.
2. **`check-tenant-isolation.sh: control failed: coldstore-rest unreachable`** —
   a *control* probe, so it proves nothing rather than proving a breach. That
   tenant runs `coldstore-web`/`coldstore-api`, not a Supabase-shaped `-rest`
   container. The script assumes every tenant has one. Every real cross-tenant
   check passed.

---

## 11. Not done, stated plainly

- **The desktop v1.1.4 installer has not been run on a Windows machine.** It
  built, gated and published; I have no Windows host. The first real proof will
  be a till taking the update.
- **Realtime postgres_changes remains unavailable** — the `realtime` schema is
  ~20 months behind its container. The revision sync does not depend on it.
- **Repo variables `VITE_SUPABASE_URL` / `_ANON_KEY` / `_IMAGE_HOST` are not
  set** in GitHub. The build falls back to the live defaults in
  `runtimeConfig.js`, which is why v1.1.4 is correct, but setting them is the
  belt to that braces and needs your admin access.
- **No Ho promotion has been created.** The machinery is proven; the first real
  one is a business decision about price and dates.
- **Offline checkout toast** was not demonstrated end-to-end on a device;
  checkout validation stops the flow before the network call. Covered by unit
  tests instead.
- **Branch filtering was not added to every historical report view** — Reports
  has a By Branch section and the orders screen filters; the older per-page
  sales views still show consolidated figures only.
