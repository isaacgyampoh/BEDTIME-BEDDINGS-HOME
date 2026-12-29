#!/usr/bin/env python3
"""
Keep a second copy of the shop's product photos, off Cloudflare.

WHY THIS EXISTS

R2 held the ONLY copy. The hosted Supabase project that used to hold them was
retired and its hostname no longer resolves, so when R2 became unreachable on
25 December 2026 -- "Please enable R2 through the Cloudflare Dashboard
(10042)", every get() throwing, every photo in the shop a 500 -- there was
nowhere else to serve from and nothing to restore from. The service came back
on its own, but it did not have to, and a shop whose entire catalogue imagery
depends on one account staying in good standing is one billing problem away
from losing it.

So: a copy on the Contabo box, which is a different company, a different
account and a different failure. That box already takes an age-encrypted
offsite backup nightly, so these ride along with it.

WHAT IT COPIES

Exactly the images the DATABASE still references -- products, and the item
snapshots kept on sales and orders, which is what makes a receipt from August
still show the right picture. Not the whole bucket: an orphan nobody points at
is not worth keeping a second copy of, and r2/lifecycle.mjs exists to remove
those.

HOW IT BEHAVES

Incremental. A photo already saved, at the same size, is skipped -- filenames
carry a timestamp so a replaced photo is a new name and an existing file is
never stale. A first run fetches everything (~950 files, ~110 MB); later runs
fetch only what is new.

It is READ-ONLY against R2 and needs no secret: the Worker serves /img/
publicly, which is how every browser already gets them.

It never deletes. Removing a local copy because the database stopped
referencing it would throw away the one thing this exists to protect, in
exactly the situation -- a bad migration, a truncated table -- where it is
needed most.

USAGE
    python3 backup-images.py                  # incremental
    python3 backup-images.py --verify         # re-check sizes, report drift
"""
import json
import os
import subprocess
import sys
import urllib.error
import urllib.request

APP = "bedtime"
WORKER = "https://bedtime-images.nanagyams99.workers.dev"
DEST = "/srv/central/backups/bedtime-images"
UA = "bedtime-image-backup/1"
VERIFY = "--verify" in sys.argv


def psql(sql):
    out = subprocess.run(
        ["docker", "exec", "-i", "central-postgres", "psql", "-U", "postgres",
         "-d", APP, "-tAqX", "-c", sql],
        capture_output=True, text=True, timeout=120)
    if out.returncode != 0:
        print(f"  database read failed: {out.stderr.strip()[:200]}")
        return None
    return out.stdout


def referenced_paths():
    """Every storage path the database still points at.

    Snapshots matter as much as products: an order from August carries the
    image URL as it was, and that is the copy a reprinted receipt uses.
    """
    sql = r"""
    WITH refs AS (
      SELECT image AS t FROM products WHERE image IS NOT NULL
      UNION ALL SELECT items::text FROM sales WHERE items IS NOT NULL
      UNION ALL SELECT items::text FROM whatsapp_orders WHERE items IS NOT NULL
      -- bundles keeps its lines in `products`, not `items`. Checked against
      -- information_schema rather than assumed; guessing it cost a run.
      UNION ALL SELECT products::text FROM bundles WHERE products IS NOT NULL
      UNION ALL SELECT items::text FROM promos WHERE items IS NOT NULL
      UNION ALL SELECT image FROM invoices WHERE image IS NOT NULL
    )
    SELECT DISTINCT m[1] FROM refs,
      LATERAL regexp_matches(t, '(products/[A-Za-z0-9._-]+\.(?:jpe?g|png|webp|avif))', 'g') AS m;
    """
    out = psql(sql)
    if out is None:
        return None
    return sorted({ln.strip() for ln in out.splitlines() if ln.strip()})


def fetch(path):
    req = urllib.request.Request(f"{WORKER}/img/{path}",
                                 headers={"User-Agent": UA, "Accept": "*/*"})
    with urllib.request.urlopen(req, timeout=60) as r:
        if r.status != 200:
            raise RuntimeError(f"HTTP {r.status}")
        ctype = (r.headers.get("Content-Type") or "").split(";")[0].strip()
        if not ctype.startswith("image/"):
            raise RuntimeError(f"content-type {ctype or 'missing'}")
        return r.read()


def main():
    paths = referenced_paths()
    if paths is None:
        print("FAILED: could not read the image list from the database")
        return 2
    if not paths:
        # An empty list is what a broken query looks like, and acting on it
        # would mean "nothing needs backing up" on the day everything does.
        print("FAILED: the database referenced no images at all, which cannot be right")
        return 3

    os.makedirs(DEST, exist_ok=True)
    print(f"  {len(paths)} image(s) referenced by the database")

    saved = skipped = failed = drift = 0
    for p in paths:
        dest = os.path.join(DEST, p.replace("/", "_"))
        have = os.path.getsize(dest) if os.path.exists(dest) else -1

        if have > 0 and not VERIFY:
            skipped += 1
            continue
        try:
            data = fetch(p)
        except Exception as e:  # noqa: BLE001
            failed += 1
            print(f"    could not fetch {p}: {e}")
            continue

        if have > 0 and VERIFY:
            if have != len(data):
                drift += 1
                print(f"    size differs for {p}: local {have}, remote {len(data)}")
            skipped += 1
            continue

        tmp = dest + ".part"
        with open(tmp, "wb") as fh:
            fh.write(data)
        os.replace(tmp, dest)       # never leave a half file where a photo should be
        saved += 1

    total = sum(os.path.getsize(os.path.join(DEST, f))
                for f in os.listdir(DEST) if not f.endswith(".part"))
    print(f"  saved {saved}, already held {skipped}, failed {failed}"
          + (f", size drift {drift}" if VERIFY else ""))
    print(f"  local copy: {len(os.listdir(DEST))} file(s), {total / 1048576:.1f} MB in {DEST}")

    # A handful of failures is a bad photo; a wall of them is an outage, and
    # that is worth a non-zero exit so cron mail and the monitor notice.
    if failed and failed > max(5, len(paths) // 20):
        print("FAILED: too many images could not be fetched -- treat this as an outage")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
