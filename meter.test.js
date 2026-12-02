import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  columnMax,
  formatTime,
  movingAverageDb,
  movingRmsDb,
  stereoChannels,
  timeTicks,
} from './meter.js'

const sine = (amplitude, sampleRate, seconds) => {
  return Float32Array.from({ length: sampleRate * seconds }, (_, i) => {
    return amplitude * Math.sin(2 * Math.PI * 1000 * i / sampleRate)
  })
}

test('フルスケール正弦の RMS は -3dB (raw RMS)。冒頭 300ms は無音からの立ち上がり', () => {
  const frames = movingRmsDb(sine(1, 48000, 2), 48000)
  assert.equal(frames.length, 150)
  assert.ok(Math.abs(frames.at(-1) - -3.0103) < 0.01)
  assert.ok(frames[0] < -10, '最初のフレームは窓の大半が無音')
  assert.ok(Math.abs(frames[22] - -3.0103) < 0.05, '300ms (22.5 フレーム) で窓が埋まる')
})

test('44.1kHz でも 1/75 秒刻みのフレームになる', () => {
  assert.equal(movingRmsDb(sine(0.5, 44100, 1), 44100).length, 75)
})

test('無音は下限 -120dB に張り付く', () => {
  assert.equal(movingRmsDb(new Float32Array(48000), 48000)[50], -120)
})

test('モノラルは L/R に複製し、3ch 以上は先頭 2ch を使う', () => {
  const mono = Float32Array.of(1)
  assert.deepEqual(stereoChannels([mono]), [mono, mono])
  assert.equal(stereoChannels([1, 2, 3].map(() => { return new Float32Array(1) })).length, 2)
})

test('区間ごとの最大値を取る', () => {
  assert.deepEqual(columnMax(Float32Array.of(-10, -5, -20, -1, -30, -40), 3), [-5, -1, -30])
  assert.deepEqual(columnMax(Float32Array.of(-10, -5), 4), [-10, -10, -5, -5])
})

test('時間軸の目盛り', () => {
  assert.deepEqual(timeTicks(200, 12), [0, 30, 60, 90, 120, 150, 180])
  assert.deepEqual(timeTicks(5, 12), [0, 1, 2, 3, 4, 5])
  assert.equal(formatTime(125), '2:05')
})

test('移動平均は電力で平均した中心窓の RMS で、両端は窓を縮める', () => {
  // -10dB と -20dB が交互: 電力平均は (0.1 + 0.01) / 2 = 0.055 → -12.6dB (dB の単純平均 -15dB ではない)
  const frames = Float32Array.from({ length: 150 }, (_, i) => { return i % 2 === 0 ? -10 : -20 })
  const average = movingAverageDb(frames, 1)
  assert.equal(average.length, 150)
  assert.ok(Math.abs(average[75] - 10 * Math.log10(0.055)) < 0.05)
  // 先頭は i=0..37 の 38 フレームだけで平均する
  assert.ok(Math.abs(average[0] - 10 * Math.log10(0.055)) < 0.1)
  // 一定の入力はそのまま
  assert.ok(Math.abs(movingAverageDb(new Float32Array(10).fill(-9), 3)[5] - -9) < 1e-4)
})
