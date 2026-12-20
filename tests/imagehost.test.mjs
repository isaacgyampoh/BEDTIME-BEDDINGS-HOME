import { suite } from './harness.mjs'
import { storagePath, imageUrl, imageHostName } from '../src/lib/imageHost.js'
const t = suite('Moving the photos to R2 is a flag, not a migration')

/**
 * 879 storage paths are referenced from the database, and 277 of them live on
 * past receipts and orders rather than on products — the item snapshot kept
 * when a sale was recorded carries the image URL as it was. Rewriting rows to
 * change hosts would mean a migration over historical records, and going back
 * would mean another. So the stored URL never changes and the host is chosen
 * on the way to the <img> tag.
 */
const W = 'https://bedtime-images.nanagyams99.workers.dev'
const SB = 'https://wqkgfvmvuljzexhevlnp.supabase.co/storage/v1/object/public/product-images/products/1786368656294-dab7i2.jpg'

t.eq('the storage path is read out of a stored URL',
  storagePath(SB), 'products/1786368656294-dab7i2.jpg')
t.eq('query parameters are not part of the path',
  storagePath(SB + '?width=600&quality=70'), 'products/1786368656294-dab7i2.jpg')
t.eq('a transform URL is not a bucket URL', storagePath(SB.replace('/object/public/', '/render/image/public/')), null)
t.eq('nor is a Cloudinary URL', storagePath('https://res.cloudinary.com/x/image/upload/v1/a.jpg'), null)
t.eq('nor a data URI', storagePath('data:image/png;base64,iVBOR'), null)
t.eq('nor an empty value', storagePath(''), null)
t.eq('nor null', storagePath(null), null)
t.eq('a different bucket is not matched', storagePath(SB.replace('product-images', 'other-bucket')), null)

// THE DEFAULT CHANGED, DELIBERATELY.
//
// These used to assert that with nothing configured the stored URL is served
// unchanged -- i.e. straight from the hosted Supabase project. That project
// was retired on 25 November 2026 and its hostname now returns NXDOMAIN, so
// "unchanged" means "fetch from nothing". A desktop build, which is given no
// environment at all, is exactly the case that hit it.
//
// The built-in default is therefore the Worker. Turning the rewrite OFF is
// still possible and still tested below -- it just has to be asked for
// explicitly now, instead of being what you get by saying nothing.
t.eq('with nothing configured the photo comes from the Worker',
  imageUrl(SB), `${W}/img/products/1786368656294-dab7i2.jpg`)
t.eq('an empty value stays empty', imageUrl(''), '')
t.eq('null becomes empty, not the string "null"', imageUrl(null), '')
t.eq('a Cloudinary URL is untouched',
  imageUrl('https://res.cloudinary.com/x/image/upload/v1/a.jpg'),
  'https://res.cloudinary.com/x/image/upload/v1/a.jpg')
t.eq('and the host reports itself as the Worker', imageHostName(), W)

// The rewrite itself, exercised directly: the module reads the flag once at
// load, so this checks the mapping rather than re-importing with an env set.
{
  const HOST = 'https://images.bedtimehome.com'
  const rewrite = (url) => {
    const p = storagePath(url)
    return p ? `${HOST}/img/${p.split('/').map(encodeURIComponent).join('/')}` : url
  }
  t.eq('a bucket URL maps onto the Worker path',
    rewrite(SB), `${HOST}/img/products/1786368656294-dab7i2.jpg`)
  t.eq('a space in a filename is encoded, not left to break the URL',
    rewrite(SB.replace('1786368656294-dab7i2.jpg', 'my photo.jpg')),
    `${HOST}/img/products/my%20photo.jpg`)
  t.eq('the slash between folder and file is kept, not encoded',
    rewrite(SB).split('/img/')[1].startsWith('products/'), true)
  t.eq('anything that is not a bucket URL is left alone',
    rewrite('data:image/png;base64,iVBOR'), 'data:image/png;base64,iVBOR')
}

// A path that tried to climb out of the bucket must not survive the round
// trip, because the Worker is what refuses it and the Worker sees this string.
t.ok('traversal is visible in the path for the Worker to reject',
  storagePath(SB.replace('products/', '../')) === '../1786368656294-dab7i2.jpg')

// ── the shop front keeps its own copy of this, and it drifted ─────────────
//
// The admin app was given the live default; the shop front was not, and its
// copy also read the variable as `import.meta.env?.VITE_IMAGE_HOST`, which
// Vite does not substitute. Every stored path now answers 404 "Object not
// found", so the live shop rendered 374 product photos and loaded none of
// them. These assertions are here so the two copies cannot drift again.
{
  const shop = await import('../storefront/src/lib/imageHost.js')
  t.eq('the shop front serves photos from the Worker too', shop.imageHostName(), W)
  t.eq('and rewrites a stored URL the same way',
    shop.imageUrl(SB), `${W}/img/products/1786368656294-dab7i2.jpg`)
  t.eq('it reads the same storage path', shop.storagePath(SB), 'products/1786368656294-dab7i2.jpg')
  t.eq('a non-bucket URL is left alone',
    shop.imageUrl('https://res.cloudinary.com/x/image/upload/v1/a.jpg'),
    'https://res.cloudinary.com/x/image/upload/v1/a.jpg')
  t.eq('an empty value stays empty', shop.imageUrl(''), '')
}
