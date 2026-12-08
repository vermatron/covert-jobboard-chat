// Run with: node --test src/covert/links.test.js   (no dependencies)
// The same cases run against server/links.js from server/test.js's copy of the
// rules; keep the two modules and their expectations identical.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cleanUrl, cleanText, isOpaqueShareLink } from './links.js'

const IG = 'https://www.instagram.com'

test('igsh and igshid are dropped', () => {
  assert.equal(cleanUrl(`${IG}/reel/DAbc123xyz/?igsh=MWx5eWNsb3Q2dGx0NQ==`), `${IG}/reel/DAbc123xyz/`)
  assert.equal(cleanUrl(`${IG}/p/DAbc123xyz/?igshid=NTc4MTIwNjQ2YQ==`), `${IG}/p/DAbc123xyz/`)
})

test('utm_* and any unknown parameter are dropped (allowlist)', () => {
  assert.equal(cleanUrl(`${IG}/reel/X1/?utm_source=ig_web_copy_link&utm_x=1&brandnew=abc`), `${IG}/reel/X1/`)
})

test('fragment is dropped', () => {
  assert.equal(cleanUrl(`${IG}/reel/X1/#token`), `${IG}/reel/X1/`)
  assert.equal(cleanUrl(`${IG}/reel/X1/?igsh=a#frag`), `${IG}/reel/X1/`)
})

test('img_index is kept, everything else around it is not', () => {
  assert.equal(cleanUrl(`${IG}/p/X1/?igsh=abc&img_index=3&utm_source=x`), `${IG}/p/X1/?img_index=3`)
  assert.equal(cleanUrl(`${IG}/p/X1/?img_index=2#f`), `${IG}/p/X1/?img_index=2`)
  assert.equal(cleanUrl(`${IG}/p/X1/?img_index=evil&igsh=abc`), `${IG}/p/X1/`) // not digits: dropped
})

test('username segment is removed from post/reel paths', () => {
  assert.equal(cleanUrl(`${IG}/someuser/reel/DAbc/?igsh=a`), `${IG}/reel/DAbc/`)
  assert.equal(cleanUrl(`${IG}/someuser/p/DAbc`), `${IG}/p/DAbc/`)
  assert.equal(cleanUrl(`${IG}/someuser/tv/DAbc/`), `${IG}/tv/DAbc/`)
  assert.equal(cleanUrl(`${IG}/someuser/reels/DAbc/?img_index=1`), `${IG}/reels/DAbc/?img_index=1`)
  assert.equal(cleanUrl(`${IG}/reel/DAbc/`), `${IG}/reel/DAbc/`) // already clean
})

test('profile URLs and other paths only lose query and fragment', () => {
  assert.equal(cleanUrl(`${IG}/someuser/?igsh=a`), `${IG}/someuser/`)
  assert.equal(cleanUrl(`${IG}/someuser`), `${IG}/someuser`)
  assert.equal(cleanUrl(`${IG}/stories/someuser/123/?igsh=a`), `${IG}/stories/someuser/123/`)
  assert.equal(cleanUrl('https://instagram.com'), 'https://instagram.com')
})

test('/share/ links are not resolved, only stripped, and are flagged', () => {
  assert.equal(cleanUrl(`${IG}/share/reel/BAbCdEf/?igsh=a`), `${IG}/share/reel/BAbCdEf/`)
  assert.equal(isOpaqueShareLink(`${IG}/share/reel/BAbCdEf/?igsh=a`), true)
  assert.equal(isOpaqueShareLink('https://instagram.com/share/BAbC'), true)
  assert.equal(isOpaqueShareLink(`${IG}/reel/X1/`), false)
  assert.equal(isOpaqueShareLink('https://example.com/share/reel/X'), false)
  assert.equal(isOpaqueShareLink(null), false)
})

test('instagr.am, m. and bare hosts are covered, case and scheme preserved', () => {
  assert.equal(cleanUrl('https://instagr.am/p/X1/?igsh=a'), 'https://instagr.am/p/X1/')
  assert.equal(cleanUrl('http://m.instagram.com/u/reel/X1/?igsh=a'), 'http://m.instagram.com/reel/X1/')
  assert.equal(cleanUrl('https://instagram.com/reel/X1?igsh=a'), 'https://instagram.com/reel/X1')
  assert.equal(cleanUrl('HTTPS://WWW.Instagram.COM/Reel/X1/?igsh=a'), 'HTTPS://WWW.Instagram.COM/Reel/X1/')
})

test('lookalike hosts and other sites are untouched', () => {
  for (const u of [
    'https://notinstagram.com/reel/X1/?igsh=a',
    'https://instagram.com.evil.example/reel/X1/?igsh=a',
    'https://evil.example/instagram.com/reel/X1/?igsh=a',
    'https://instagram.com@evil.example/reel/X1/?igsh=a',
    'https://instagram.com:8080/reel/X1/?igsh=a',
    'https://example.com/a/b?x=1&y=2#frag',
    'https://www.youtube.com/watch?v=abc&t=10',
  ]) assert.equal(cleanUrl(u), u)
})

test('malformed input never throws and comes back unchanged', () => {
  for (const u of ['', 'not a url', 'https://', 'http://%', '://x', null, undefined, 42, {}]) {
    assert.doesNotThrow(() => cleanUrl(u))
    assert.equal(cleanUrl(u), u)
  }
  assert.equal(cleanText(undefined), undefined)
  assert.equal(cleanText(''), '')
})

test('percent-encoding in the kept path is not re-encoded', () => {
  assert.equal(cleanUrl(`${IG}/u%C3%A9/reel/X%201/?igsh=a`), `${IG}/reel/X%201/`)
})

test('trailing sentence punctuation survives, outside the URL', () => {
  assert.equal(cleanText(`see ${IG}/reel/X1/?igsh=abc.`), `see ${IG}/reel/X1/.`)
  assert.equal(cleanText(`look: ${IG}/u/reel/X1/!`), `look: ${IG}/reel/X1/!`)
  assert.equal(cleanText(`(${IG}/reel/X1/?igsh=abc)`), `(${IG}/reel/X1/)`)
  assert.equal(cleanText(`${IG}/reel/X1/?igsh=abc, then more`), `${IG}/reel/X1/, then more`)
  assert.equal(cleanText('see https://example.com/a?b=1.'), 'see https://example.com/a?b=1.')
})

test('multiple URLs in one message are each handled', () => {
  const t = `a ${IG}/reel/A1/?igsh=1 b https://example.com/?q=1 c https://instagr.am/u/p/B2/?igshid=2\nd`
  assert.equal(cleanText(t), `a ${IG}/reel/A1/ b https://example.com/?q=1 c https://instagr.am/p/B2/\nd`)
})

test('a truncated excerpt never leaks the identifier', () => {
  const full = `${IG}/reel/DAbc123xyz/?igsh=MWx5eWNsb3Q2dGx0NQ==`
  for (let n = 1; n <= full.length; n++) {
    const out = cleanText(full.slice(0, n))
    assert.ok(!/igsh=./.test(out), `leaked at ${n}: ${out}`)
  }
})
