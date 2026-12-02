// LUFS (ITU-R BS.1770 / EBU R128) の推移を求める純粋な関数群。
// K 特性フィルタは状態を持つため、フィルタを回すループは main.js 側にあり、
// ここはブロックの区切りと、ブロックごとのエネルギーからの窓処理だけを扱う。
// L/R は規格どおり電力を足し合わせて 1 本にする (LUFS の定義。RMS グラフと違い L/R 別にはしない)。
import { FRAMES_PER_SECOND } from './meter.js'

export const LUFS_OFFSET = -0.691 // BS.1770 の定数 (1kHz フルスケール正弦を両 ch に入れると 0 LUFS になるための補正)
export const MOMENTARY_SECONDS = 0.4
export const SHORT_TERM_SECONDS = 3
export const REFERENCE_LUFS = -18 // ReplayGain 2.0 の基準
export const LUFS_RANGE = Object.freeze({ min: -30, max: 0 })
export const LUFS_TICKS = Object.freeze(Array.from({ length: 11 }, (_, i) => { return -30 + i * 3 }))

// RMS の推移と同じ 1/75 秒のブロック [start, end) に分ける (時間軸を RMS グラフとそろえるため)
export const blockRanges = (length, sampleRate) => {
  const count = Math.floor(length * FRAMES_PER_SECOND / sampleRate)
  return Array.from({ length: count }, (_, k) => {
    return {
      start: Math.round(k * sampleRate / FRAMES_PER_SECOND),
      end: Math.round((k + 1) * sampleRate / FRAMES_PER_SECOND),
    }
  })
}

// ブロックの各チャンネルの K 特性つき二乗平均から、チャンネル重みをかけたエネルギー (二乗の和) を求める
export const blockEnergy = (meanSquares, weights, length) => {
  return meanSquares.reduce((sum, meanSquare, channel) => {
    return sum + (weights[channel] ?? 1) * meanSquare * length
  }, 0)
}

// 各ブロックの終端で、直前 seconds 秒の loudness [LUFS] を返す (momentary / short-term。窓は過去側)。
// 再生開始前は無音として扱い、窓の長さで割る (EBU のメーターと同じく冒頭は立ち上がりになる)
export const windowedLufs = (energies, sampleRate, seconds) => {
  const blocks = Math.round(seconds * FRAMES_PER_SECOND)
  const windowLength = Math.round(seconds * sampleRate)
  // 累積和を作る。ブロック数ぶん回すだけなので、関数内に閉じたループで書く
  const prefix = new Float64Array(energies.length + 1)
  for (let i = 0; i < energies.length; i += 1) {
    prefix[i + 1] = prefix[i] + energies[i]
  }
  return Float32Array.from({ length: energies.length }, (_, i) => {
    const sum = prefix[i + 1] - prefix[Math.max(0, i + 1 - blocks)]
    return LUFS_OFFSET + 10 * Math.log10(Math.max(sum / windowLength, 1e-12))
  })
}
