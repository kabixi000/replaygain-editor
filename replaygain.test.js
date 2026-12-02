import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  R128_KEYS,
  REPLAYGAIN_KEYS,
  applyToProperties,
  applyToTxxx,
  changedEntries,
  decodeTxxx,
  encodeTxxx,
  formatPeak,
  keysForFormat,
  samplePeak,
  valuesFromProperties,
  valuesFromTxxx,
} from './replaygain.js'

const latin1 = (text) => {
  return [...text].map((c) => { return c.charCodeAt(0) })
}
const utf16le = (text) => {
  return [...text].flatMap((c) => { return [c.charCodeAt(0), 0] })
}
const utf16be = (text) => {
  return [...text].flatMap((c) => { return [0, c.charCodeAt(0)] })
}

test('Opus だけ R128_* を編集対象にする', () => {
  assert.equal(keysForFormat('OPUS'), R128_KEYS)
  assert.equal(keysForFormat('MP3'), REPLAYGAIN_KEYS)
  assert.equal(keysForFormat('MP4'), REPLAYGAIN_KEYS)
})

test('変更のあったタグだけを返し、前後の空白は無視する', () => {
  const entries = changedEntries([
    { key: 'A', before: '-6.54 dB', after: '-6.54 dB ' },
    { key: 'B', before: '0.9', after: '1.0' },
    { key: 'C', before: '-1.00 dB', after: '' },
  ])
  assert.deepEqual(entries, [['B', '1.0'], ['C', '']])
})

test('全チャンネルの絶対値の最大をサンプルピークとし、6 桁で表記する', () => {
  const peak = samplePeak([Float32Array.of(0.1, -0.5, 0.3), Float32Array.of(0.25, 1.25, -1.5)])
  assert.equal(peak, 1.5)
  assert.equal(formatPeak(peak), '1.500000')
  assert.equal(samplePeak([]), 0)
})

test('PropertyMap から値を読み、編集を適用する (削除はキーごと除く)', () => {
  const properties = { title: ['t'], replayGainTrackGain: ['-6.54 dB'], replayGainTrackPeak: ['0.98'] }
  assert.deepEqual(valuesFromProperties(properties, REPLAYGAIN_KEYS), {
    REPLAYGAIN_TRACK_GAIN: '-6.54 dB',
    REPLAYGAIN_TRACK_PEAK: '0.98',
    REPLAYGAIN_ALBUM_GAIN: '',
    REPLAYGAIN_ALBUM_PEAK: '',
  })
  const next = applyToProperties(properties, [['REPLAYGAIN_TRACK_GAIN', '+1.00 dB'], ['REPLAYGAIN_TRACK_PEAK', '']])
  assert.deepEqual(next, { title: ['t'], replayGainTrackGain: ['+1.00 dB'] })
  assert.deepEqual(properties.replayGainTrackPeak, ['0.98'], '元のマップは変更しない')
})

test('TXXX を 4 種類の文字コードで読める', () => {
  const cases = [
    [0, ...latin1('REPLAYGAIN_TRACK_GAIN'), 0, ...latin1('-1.00 dB')],
    [1, 0xff, 0xfe, ...utf16le('REPLAYGAIN_TRACK_GAIN'), 0, 0, 0xff, 0xfe, ...utf16le('-1.00 dB'), 0, 0],
    [1, 0xfe, 0xff, ...utf16be('REPLAYGAIN_TRACK_GAIN'), 0, 0, 0xfe, 0xff, ...utf16be('-1.00 dB')],
    [2, ...utf16be('REPLAYGAIN_TRACK_GAIN'), 0, 0, ...utf16be('-1.00 dB')],
    [3, ...latin1('REPLAYGAIN_TRACK_GAIN'), 0, ...latin1('-1.00 dB')],
  ]
  cases.forEach((bytes) => {
    assert.deepEqual(decodeTxxx(Uint8Array.from(bytes)), { description: 'REPLAYGAIN_TRACK_GAIN', value: '-1.00 dB' })
  })
})

test('TXXX は説明の大文字小文字を区別せずに読み、編集対象だけを差し替える', () => {
  const comment = encodeTxxx('comment', 'hello')
  const bodies = [
    encodeTxxx('replaygain_track_gain', '-6.54 dB'),
    comment,
    encodeTxxx('REPLAYGAIN_TRACK_PEAK', '0.98'),
  ]
  assert.equal(valuesFromTxxx(bodies, REPLAYGAIN_KEYS).REPLAYGAIN_TRACK_GAIN, '-6.54 dB')
  const next = applyToTxxx(bodies, [['REPLAYGAIN_TRACK_GAIN', '+1.00 dB'], ['REPLAYGAIN_TRACK_PEAK', '']])
  assert.deepEqual(next.map(decodeTxxx), [
    { description: 'comment', value: 'hello' },
    { description: 'REPLAYGAIN_TRACK_GAIN', value: '+1.00 dB' },
  ])
  assert.equal(next[0], comment, '対象外のフレームはバイト列をそのまま残す')
})
