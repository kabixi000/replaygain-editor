import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LUFS_OFFSET, LUFS_TICKS, blockEnergy, blockRanges, windowedLufs } from './loudness.js'

test('RMS と同じ 1/75 秒のブロックに、すき間なく分ける', () => {
  const ranges = blockRanges(44100, 44100)
  assert.equal(ranges.length, 75)
  assert.deepEqual(ranges[0], { start: 0, end: 588 })
  assert.ok(ranges.every(({ start }, i) => { return i === 0 || start === ranges[i - 1].end }))
  assert.equal(ranges.at(-1).end, 44100)
})

test('ブロックのエネルギーはチャンネル重みつきの二乗の和', () => {
  assert.equal(blockEnergy([0.5, 0.25], [1, 1], 100), 75)
  assert.equal(blockEnergy([0.5, 0.25, 1], [1, 1, 0], 100), 75, '重み 0 (LFE) は数えない')
})

test('窓が埋まれば LUFS = -0.691 + 10log10(二乗平均の和)、冒頭は無音からの立ち上がり', () => {
  const sampleRate = 48000
  // 両チャンネルとも二乗平均 0.5 (フルスケール正弦相当、K 特性は省略) → 和 1.0 → -0.691 LUFS
  const energies = Float64Array.from(blockRanges(sampleRate * 5, sampleRate), ({ start, end }) => {
    return blockEnergy([0.5, 0.5], [1, 1], end - start)
  })
  const momentary = windowedLufs(energies, sampleRate, 0.4)
  const shortTerm = windowedLufs(energies, sampleRate, 3)
  assert.ok(Math.abs(momentary[29] - LUFS_OFFSET) < 1e-6, '400ms (30 ブロック) で窓が埋まる')
  assert.ok(momentary[0] < LUFS_OFFSET - 10)
  assert.ok(Math.abs(shortTerm[224] - LUFS_OFFSET) < 1e-6, '3 秒 (225 ブロック) で窓が埋まる')
  assert.ok(shortTerm[100] < LUFS_OFFSET)
})

test('縦軸の目盛りは -30〜0 LUFS を 3 LU 間隔で、-18 LUFS を含む', () => {
  assert.deepEqual(LUFS_TICKS, [-30, -27, -24, -21, -18, -15, -12, -9, -6, -3, 0])
})
