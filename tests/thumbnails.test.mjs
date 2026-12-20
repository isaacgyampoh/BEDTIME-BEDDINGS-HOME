import { suite } from './harness.mjs'
import { thumb } from '../src/lib/utils.js'
const t = suite('Images: the URL every photo is actually fetched from')

const STORED = 'https://wqkgfvmvuljzexhevlnp.supabase.co/storage/v1/object/public/product-images/products/1785-ab.jpg'

// On 27 October 2026 Supabase's transform endpoint began answering
//   {"statusCode":"403","error":"FeatureNotEnabled"}
// for this project while the original file still served normally. Every image
// in both apps was rewritten to that endpoint, so every photo failed. The shop
// front survived on an <img onError> that re-fetched the original; the admin
// had no fallback and showed blank squares.
// The stored URL still names the retired project -- that is deliberate, the
// rows are never rewritten -- but it is resolved to the Worker on the way to
// the <img> tag. Asserting it comes back unchanged would assert that a photo
// is fetched from a hostname that no longer resolves.
t.ok('a stored photo is served from the Worker, not the retired project',
  thumb(STORED, 88).startsWith('https://bedtime-images.nanagyams99.workers.dev/img/'))
t.ok('and never through the transform endpoint', !thumb(STORED, 500).includes('/render/image/'))
t.ok('whatever width is asked for', !thumb(STORED, 1400).includes('/render/image/'))
t.ok('including no width at all', !thumb(STORED).includes('/render/image/'))

// The things that were already true must stay true.
t.eq('an empty url stays empty', thumb('', 88), '')
t.eq('a url that is not ours is left alone',
  thumb('https://images.example.com/duvet.jpg', 88), 'https://images.example.com/duvet.jpg')
t.ok('a data: url from the file picker is untouched',
  thumb('data:image/png;base64,iVBORw0KGgo=', 160).startsWith('data:image/png'))
