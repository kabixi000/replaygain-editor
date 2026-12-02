// RMS の推移を、mpv.conf の RMS メーター ([a3] の lavfi-complex) と同じ計算で求める純粋な関数群。
// 計算: L/R 別に二乗 → 300ms 矩形窓の移動平均 (mpv では afir) → dB。
// 基準は raw RMS (フルスケール正弦 = -3dB)。窓は過去側 300ms。
// かける gain は playback.js (Feishin + Navidrome の規則) が決める。

export const WINDOW_SECONDS = 0.3
export const FRAMES_PER_SECOND = 75 // mpv のメーターの描画レート
export const RANGE_DB = Object.freeze({ min: -24, max: 0 }) // mpv のメーターの表示窓
export const RED_ZONE_DB = -9
export const TICKS_DB = Object.freeze([-24, -19, -14, -9, -4, 0]) // -9dB を中心に 5dB 間隔 (mpv の目盛りに合わせる)
// -9dB の ±5dB (-14..-4dB) に 1dB 間隔で入れる細かい目盛り。5dB 間隔の目盛りと重なる値は除く (mpv の目盛りと同じ範囲)
export const MINOR_TICKS_DB = Object.freeze(
  Array.from({ length: 11 }, (_, i) => { return -14 + i }).filter((db) => { return !TICKS_DB.includes(db) }),
)

// 1/75 秒ごとに、直前 300ms の二乗平均を dB で返す。
// 再生開始前は無音として扱う (afir の初期状態と同じく、窓長で割るため冒頭は立ち上がりになる)。
// 数千万サンプルを走査するホットパスなので、関数内に閉じたループで書く
export const movingRmsDb = (samples, sampleRate) => {
  const windowLength = Math.round(sampleRate * WINDOW_SECONDS)
  const frameCount = Math.floor(samples.length * FRAMES_PER_SECOND / sampleRate)
  const frames = new Float32Array(frameCount)
  let sum = 0
  let frame = 0
  let frameEnd = Math.round(sampleRate / FRAMES_PER_SECOND) - 1
  for (let i = 0; i < samples.length && frame < frameCount; i += 1) {
    sum += samples[i] * samples[i]
    if (i >= windowLength) {
      sum -= samples[i - windowLength] * samples[i - windowLength]
    }
    if (i === frameEnd) {
      frames[frame] = 10 * Math.log10(Math.max(sum / windowLength, 1e-12))
      frame += 1
      frameEnd = Math.round((frame + 1) * sampleRate / FRAMES_PER_SECOND) - 1
    }
  }
  return frames
}

// mpv は aformat=channel_layouts=stereo で 2ch にそろえるため、モノラルは L と R に同じ信号が入る
export const stereoChannels = (channels) => {
  return channels.length === 1 ? [channels[0], channels[0]] : channels.slice(0, 2)
}

// columns 個の区間に分け、各区間の最大値を返す (区間内で -9dB を超えた瞬間を落とさないため)
export const columnMax = (frames, columns) => {
  return Array.from({ length: columns }, (_, column) => {
    const start = Math.floor(column * frames.length / columns)
    const end = Math.max(start + 1, Math.floor((column + 1) * frames.length / columns))
    return frames.subarray(start, Math.min(end, frames.length)).reduce((max, value) => {
      return Math.max(max, value)
    }, -Infinity)
  })
}

// 1 チャンネルの RMS (300ms 窓、1/75 秒刻みの dB) を、windowSeconds の中心窓で移動平均した RMS [dB] にする。
// dB のまま平均すると静かな部分に引っ張られるため、電力 (二乗平均) に戻して平均してから dB にする。
// 両端は窓を縮めて平均する
export const movingAverageDb = (frames, windowSeconds) => {
  const half = Math.round(windowSeconds * FRAMES_PER_SECOND / 2)
  // 累積和を作る。フレーム数ぶん回すだけなので、関数内に閉じたループで書く
  const prefix = new Float64Array(frames.length + 1)
  for (let i = 0; i < frames.length; i += 1) {
    prefix[i + 1] = prefix[i] + 10 ** (frames[i] / 10)
  }
  return Float32Array.from({ length: frames.length }, (_, i) => {
    const start = Math.max(0, i - half)
    const end = Math.min(frames.length, i + half + 1)
    return 10 * Math.log10(Math.max((prefix[end] - prefix[start]) / (end - start), 1e-12))
  })
}

// 横軸の目盛り間隔 (秒)。目盛りが maxTicks 本以下になる最小の間隔を選ぶ
const TIME_STEPS = Object.freeze([1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200, 1800, 3600])

export const timeTicks = (duration, maxTicks) => {
  const step = TIME_STEPS.find((candidate) => { return duration / candidate <= maxTicks }) ?? TIME_STEPS.at(-1)
  return Array.from({ length: Math.floor(duration / step) + 1 }, (_, i) => { return i * step })
}

export const formatTime = (seconds) => {
  const minutes = Math.floor(seconds / 60)
  return `${minutes}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`
}
