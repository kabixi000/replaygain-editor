import { test } from 'node:test'
import assert from 'node:assert/strict'
import { feishinGain, formatDb, navidromeGainDb, navidromeR128Db, r128Description, stepGainText } from './playback.js'

test('Navidrome は最初の "dB" だけを除いて数値にする (db / DB は読めない)', () => {
  assert.equal(navidromeGainDb('-6.54 dB'), -6.54)
  assert.equal(navidromeGainDb('+2.50 dB'), 2.5)
  assert.equal(navidromeGainDb('3'), 3)
  assert.equal(navidromeGainDb('-6.54 db'), null)
  assert.equal(navidromeGainDb('-6.54 DB'), null)
  assert.equal(navidromeGainDb(''), null)
})

test('Navidrome は R128 を 256 で割って 5dB を足す', () => {
  assert.equal(navidromeR128Db('0'), 5)
  assert.equal(navidromeR128Db('-512'), 3)
  assert.equal(navidromeR128Db('1.5'), null)
  assert.equal(navidromeR128Db(''), null)
})

test('Feishin は track → album の順に使い、どちらも無ければ 0dB', () => {
  assert.deepEqual(feishinGain({ REPLAYGAIN_TRACK_GAIN: '-6.54 dB', REPLAYGAIN_ALBUM_GAIN: '-3 dB' }), { db: -6.54, source: 'REPLAYGAIN_TRACK_GAIN' })
  assert.deepEqual(feishinGain({ REPLAYGAIN_TRACK_GAIN: '', REPLAYGAIN_ALBUM_GAIN: '-3 dB' }), { db: -3, source: 'REPLAYGAIN_ALBUM_GAIN' })
  assert.deepEqual(feishinGain({ R128_TRACK_GAIN: '-512' }), { db: 3, source: 'R128_TRACK_GAIN' })
  assert.deepEqual(feishinGain({ R128_TRACK_GAIN: '', R128_ALBUM_GAIN: '256' }), { db: 6, source: 'R128_ALBUM_GAIN' })
  assert.deepEqual(feishinGain({ REPLAYGAIN_TRACK_GAIN: '-6.54 db' }), { db: 0, source: null })
  assert.deepEqual(feishinGain({}), { db: 0, source: null })
})

test('R128 の説明に -23 LUFS 基準の dB と Feishin での dB を並べる', () => {
  assert.equal(r128Description('-512'), '= -2.00 dB (-23 LUFS 基準) → Feishin では +3.00 dB')
  assert.equal(r128Description(''), '')
  assert.equal(formatDb(0), '+0.00 dB')
})

test('gain を 0.1dB 刻みで動かし、+/- 付き小数 2 桁の dB 表記にする', () => {
  assert.equal(stepGainText('-6.54 dB', 0.1), '-6.44 dB')
  assert.equal(stepGainText('-6.54 dB', -0.1), '-6.64 dB')
  assert.equal(stepGainText('-0.05 dB', 0.1), '+0.05 dB')
  assert.equal(stepGainText('-0.1 dB', 0.1), '+0.00 dB', '-0 にしない')
  assert.equal(stepGainText('+0.2', -0.1), '+0.10 dB', '浮動小数の誤差を残さない')
  assert.equal(stepGainText('', 0.1), '+0.10 dB', '空欄は 0dB から')
  assert.equal(stepGainText('abc', 0.1), null)
})
