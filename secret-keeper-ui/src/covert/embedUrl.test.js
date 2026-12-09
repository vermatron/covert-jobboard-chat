// Run with: node --test src/covert/embedUrl.test.js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { instagramEmbedUrl } from './embedUrl.js'

const REEL = 'https://www.instagram.com/reel/DAbc_12-xyz/embed/'

test('reel link, with and without the share identifier', () => {
  assert.equal(instagramEmbedUrl('https://www.instagram.com/reel/DAbc_12-xyz/'), REEL)
  assert.equal(instagramEmbedUrl('https://www.instagram.com/reel/DAbc_12-xyz/?igsh=MWx5=='), REEL)
  assert.equal(instagramEmbedUrl('https://instagram.com/reel/DAbc_12-xyz'), REEL)
  assert.equal(instagramEmbedUrl('http://m.instagram.com/reel/DAbc_12-xyz/#x'), REEL)
})

test('reels, username-prefixed, post and tv routes', () => {
  assert.equal(instagramEmbedUrl('https://www.instagram.com/reels/DAbc_12-xyz/'), REEL)
  assert.equal(instagramEmbedUrl('https://www.instagram.com/someone/reel/DAbc_12-xyz/?igsh=a'), REEL)
  assert.equal(instagramEmbedUrl('https://www.instagram.com/p/Cxyz/?img_index=2'), 'https://www.instagram.com/p/Cxyz/embed/')
  assert.equal(instagramEmbedUrl('https://instagr.am/p/Cxyz'), 'https://www.instagram.com/p/Cxyz/embed/')
  assert.equal(instagramEmbedUrl('https://www.instagram.com/tv/Cxyz/'), 'https://www.instagram.com/tv/Cxyz/embed/')
})

test('trailing sentence punctuation does not end up in the id', () => {
  assert.equal(instagramEmbedUrl('https://www.instagram.com/reel/DAbc_12-xyz/.'), REEL)
  assert.equal(instagramEmbedUrl('https://www.instagram.com/reel/DAbc_12-xyz!'), REEL)
})

test('things with no embed page are refused', () => {
  for (const u of [
    'https://www.instagram.com/share/reel/BAabc123/',
    'https://www.instagram.com/someone/',
    'https://www.instagram.com/stories/someone/123/',
    'https://www.instagram.com/',
    'https://www.instagram.com/reel/',
    'https://example.com/reel/DAbc/',
  ]) assert.equal(instagramEmbedUrl(u), null, u)
})

test('lookalike and odd hosts are refused', () => {
  for (const u of [
    'https://notinstagram.com/reel/DAbc/',
    'https://instagram.com.evil.example/reel/DAbc/',
    'https://evil.example/instagram.com/reel/DAbc/',
    'https://user@instagram.com/reel/DAbc/',
    'https://instagram.com:8443/reel/DAbc/',
    'https://www.instagram.com@evil.example/reel/DAbc/',
    'javascript://www.instagram.com/reel/DAbc/',
  ]) assert.equal(instagramEmbedUrl(u), null, u)
})

test('an id cannot smuggle anything into the built address', () => {
  // The id stops at the first character outside the charset, and what follows
  // must be a separator - so this is refused rather than half-accepted.
  assert.equal(instagramEmbedUrl('https://www.instagram.com/reel/DAbc"onload="x/'), null)
  assert.equal(instagramEmbedUrl('https://www.instagram.com/reel/DAbc%2F..%2Fx/'), null)
  assert.equal(instagramEmbedUrl('https://www.instagram.com/reel/../accounts/login/'), null)
})

test('never throws on junk', () => {
  for (const u of [null, undefined, 42, {}, '', 'not a url', 'https://']) {
    assert.equal(instagramEmbedUrl(u), null)
  }
})
