// 再生時間を横軸にした推移グラフを canvas に描く。描画 (副作用) は drawTimeChart / mountChart だけが担い、
// グラフごとの軸・線の設定は rmsChartSpec / lufsChartSpec が値として組み立てる。値の計算は meter.js / loudness.js が行う
import { MINOR_TICKS_DB, RANGE_DB, RED_ZONE_DB, TICKS_DB, columnMax, formatTime, timeTicks } from './meter.js'
import { LUFS_RANGE, LUFS_TICKS, MOMENTARY_SECONDS, REFERENCE_LUFS, SHORT_TERM_SECONDS } from './loudness.js'

// 左右の余白は全グラフ共通 (RMS と LUFS で時間軸の位置をそろえるため)
const MARGIN = Object.freeze({ left: 64, right: 16, top: 16, bottom: 36 })
// 黒背景の配色。移動平均線を目立たせるため、元の線は抑えた色、平均線は明るい色にする
const THEME = Object.freeze({
  background: '#000',
  text: '#ddd',
  grid: '#444',
  minorGrid: '#262626',
  minorText: '#888',
  timeGrid: '#2a2a2a',
  frame: '#888',
  redZone: '#ff4d4d',
  reference: '#3fb950',
})
const CHANNEL_COLORS = Object.freeze(['#3d8fd6', '#e07b1f'])
const AVERAGE_COLORS = Object.freeze(['#a8dcff', '#ffd08a'])
const CHANNEL_NAMES = Object.freeze(['L', 'R'])
const LUFS_COLORS = Object.freeze({ momentary: '#7a6fc0', shortTerm: '#d9ccff', integrated: '#fff' })
const MAJOR_FONT = '12px sans-serif'
const MINOR_FONT = '10px sans-serif'

// ---- グラフごとの設定 (純粋) ----
// ticks: 縦軸の目盛り { value, label, lineColor, textColor, font }。配列の後ろほど上に重ねて描く
// series: 折れ線 { values, offset, color, width }。values は 1/75 秒刻み、offset は上乗せする gain
// hlines: 全幅の水平線 { value, color, dash }、legend: 凡例 { text, color }

// frames: チャンネルごとの RMS [dB] (gain 適用前)、averages: チャンネルごとの移動平均 (null なら描かない)
export const rmsChartSpec = ({ frames, duration }, gainDb, { averages = null, averageSeconds = 0 } = {}) => {
  return {
    duration,
    range: RANGE_DB,
    ticks: [
      ...MINOR_TICKS_DB.map((db) => {
        return { value: db, label: `${db}`, lineColor: THEME.minorGrid, textColor: THEME.minorText, font: MINOR_FONT }
      }),
      ...TICKS_DB.map((db) => {
        const color = db === RED_ZONE_DB ? THEME.redZone : null
        return { value: db, label: `${db} dB`, lineColor: color ?? THEME.grid, textColor: color ?? THEME.text, font: MAJOR_FONT }
      }),
    ],
    series: [
      ...frames.map((values, channel) => {
        return { values, offset: gainDb, color: CHANNEL_COLORS[channel], width: 1 }
      }),
      // 移動平均は元の線の上に太く重ねる
      ...(averages ?? []).map((values, channel) => {
        return { values, offset: gainDb, color: AVERAGE_COLORS[channel], width: 2 }
      }),
    ],
    hlines: [],
    legend: [
      ...CHANNEL_NAMES.map((name, channel) => { return { text: `■ ${name}`, color: CHANNEL_COLORS[channel] } }),
      ...(averages === null ? [] : CHANNEL_NAMES.map((name, channel) => {
        return { text: `■ ${name} ${averageSeconds} 秒平均`, color: AVERAGE_COLORS[channel] }
      })),
    ],
  }
}

// loudness: { momentary, shortTerm, integrated } (gain 適用前。integrated は無音なら null)
export const lufsChartSpec = ({ duration, loudness }, gainDb) => {
  const { momentary, shortTerm, integrated } = loudness
  return {
    duration,
    range: LUFS_RANGE,
    ticks: LUFS_TICKS.map((lufs) => {
      const color = lufs === REFERENCE_LUFS ? THEME.reference : null
      return { value: lufs, label: `${lufs} LUFS`, lineColor: color ?? THEME.grid, textColor: color ?? THEME.text, font: MAJOR_FONT }
    }),
    series: [
      { values: momentary, offset: gainDb, color: LUFS_COLORS.momentary, width: 1 },
      { values: shortTerm, offset: gainDb, color: LUFS_COLORS.shortTerm, width: 2 },
    ],
    hlines: integrated === null ? [] : [{ value: integrated + gainDb, color: LUFS_COLORS.integrated, dash: [6, 4] }],
    legend: [
      { text: `■ momentary (${MOMENTARY_SECONDS * 1000} ms)`, color: LUFS_COLORS.momentary },
      { text: `■ short-term (${SHORT_TERM_SECONDS} 秒)`, color: LUFS_COLORS.shortTerm },
      ...(integrated === null ? [] : [{ text: '┅ integrated', color: LUFS_COLORS.integrated }]),
      { text: `━ ${REFERENCE_LUFS} LUFS (ReplayGain 2.0 の基準)`, color: THEME.reference },
    ],
  }
}

// ---- 描画 (副作用) ----

// canvas.width / height は画面ピクセル数。scale (画面ピクセル / CSS px) をかけて、CSS px の座標で描く
export const drawTimeChart = (canvas, scale, { duration, range, ticks, series, hlines, legend }) => {
  const context = canvas.getContext('2d')
  context.setTransform(scale, 0, 0, scale, 0, 0)
  const cssWidth = canvas.width / scale
  const cssHeight = canvas.height / scale
  const plot = {
    left: MARGIN.left,
    top: MARGIN.top,
    width: cssWidth - MARGIN.left - MARGIN.right,
    height: cssHeight - MARGIN.top - MARGIN.bottom,
  }
  const yOf = (value) => {
    const clamped = Math.min(Math.max(value, range.min), range.max)
    return plot.top + plot.height * (range.max - clamped) / (range.max - range.min)
  }
  const xOf = (seconds) => {
    return plot.left + plot.width * seconds / duration
  }
  const horizontalLine = (value) => {
    context.beginPath()
    context.moveTo(plot.left, yOf(value))
    context.lineTo(plot.left + plot.width, yOf(value))
    context.stroke()
  }

  context.fillStyle = THEME.background
  context.fillRect(0, 0, cssWidth, cssHeight)
  context.lineWidth = 1

  // 縦軸: 目盛りと補助線
  context.textAlign = 'right'
  context.textBaseline = 'middle'
  ticks.forEach(({ value, label, lineColor, textColor, font }) => {
    context.strokeStyle = lineColor
    horizontalLine(value)
    context.font = font
    context.fillStyle = textColor
    context.fillText(label, plot.left - 6, yOf(value))
  })

  // 横軸: 再生時間
  context.font = MAJOR_FONT
  context.textAlign = 'center'
  context.textBaseline = 'top'
  context.fillStyle = THEME.text
  timeTicks(duration, 12).forEach((seconds) => {
    context.strokeStyle = THEME.timeGrid
    context.beginPath()
    context.moveTo(xOf(seconds), plot.top)
    context.lineTo(xOf(seconds), plot.top + plot.height)
    context.stroke()
    context.fillText(formatTime(seconds), xOf(seconds), plot.top + plot.height + 6)
  })

  context.strokeStyle = THEME.frame
  context.strokeRect(plot.left, plot.top, plot.width, plot.height)

  // 折れ線: 1 ピクセル幅ごとの最大値を結ぶ (区間内で基準線を超えた瞬間を落とさないため)
  const columns = Math.floor(plot.width)
  context.save()
  context.beginPath()
  context.rect(plot.left, plot.top, plot.width, plot.height)
  context.clip()
  series.forEach(({ values, offset, color, width }) => {
    context.strokeStyle = color
    context.lineWidth = width
    context.beginPath()
    columnMax(values, columns).forEach((value, column) => {
      const x = plot.left + column + 0.5
      const y = yOf(value + offset)
      if (column === 0) {
        context.moveTo(x, y)
      } else {
        context.lineTo(x, y)
      }
    })
    context.stroke()
  })
  hlines.forEach(({ value, color, dash }) => {
    context.strokeStyle = color
    context.lineWidth = 1
    context.setLineDash(dash)
    horizontalLine(value)
    context.setLineDash([])
  })
  context.restore()

  // 凡例 (右上から左へ並べる)
  context.font = MAJOR_FONT
  context.textAlign = 'right'
  context.textBaseline = 'top'
  legend.reduceRight((right, { text, color }) => {
    context.fillStyle = color
    context.fillText(text, right, plot.top + 4)
    return right - context.measureText(text).width - 12
  }, plot.left + plot.width - 6)
}

// canvas の内部解像度を画面ピクセル数に合わせ続け (ブラウザによる引き伸ばしを避ける)、
// サイズや倍率が変わったら最後の内容で描き直す。戻り値の関数にグラフの設定 (rmsChartSpec などの結果) を渡して描く。
// canvas の表示サイズは CSS で固定しておくこと (内部解像度の変更で表示サイズが変わると通知が繰り返される)
export const mountChart = (canvas) => {
  // 直近の設定と倍率。ResizeObserver とデータ更新のどちらからも描き直すため、ここに閉じ込めて持つ
  let latest = null
  let scale = null
  const redraw = () => {
    if (latest === null || scale === null || canvas.width === 0) {
      return
    }
    drawTimeChart(canvas, scale, latest)
  }
  new ResizeObserver(([entry]) => {
    const { inlineSize, blockSize } = entry.devicePixelContentBoxSize[0]
    canvas.width = inlineSize
    canvas.height = blockSize
    // hidden の間は表示サイズが 0 になるので描かない
    scale = entry.contentRect.width === 0 ? null : inlineSize / entry.contentRect.width
    redraw()
  }).observe(canvas, { box: 'device-pixel-content-box' })
  return (spec) => {
    latest = spec
    redraw()
  }
}
