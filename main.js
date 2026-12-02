import { TagLib } from 'https://cdn.jsdelivr.net/npm/taglib-wasm@2.4.1/dist/index.browser.js'
import {
  R128_KEYS,
  applyToProperties,
  applyToTxxx,
  changedEntries,
  formatPeak,
  keysForFormat,
  samplePeak,
  valuesFromProperties,
  valuesFromTxxx,
} from './replaygain.js'
import { movingAverageDb, movingRmsDb, stereoChannels } from './meter.js'
import { feishinGain, formatDb, r128Description, stepGainText } from './playback.js'
import { blockEnergy, blockRanges, windowedLufs, MOMENTARY_SECONDS, REFERENCE_LUFS, SHORT_TERM_SECONDS } from './loudness.js'
import { lufsChartSpec, mountChart, rmsChartSpec } from './chart.js'
import kWeighting from 'https://cdn.jsdelivr.net/npm/@audio/weighting-k@1.3.1/+esm'
import integratedLufs, { LAYOUTS } from 'https://cdn.jsdelivr.net/npm/@audio/loudness-lufs@1.2.0/+esm'

const ui = {
  open: document.querySelector('#open'),
  form: document.querySelector('#editor'),
  save: document.querySelector('#editor button[type="submit"]'),
  measurePeak: document.querySelector('#measure-peak'),
  fileName: document.querySelector('#file-name'),
  fileFormat: document.querySelector('#file-format'),
  replaygainFields: document.querySelector('#replaygain-fields'),
  r128Fields: document.querySelector('#r128-fields'),
  chart: document.querySelector('#rms-chart'),
  chartNote: document.querySelector('#rms-chart-note'),
  lufsChart: document.querySelector('#lufs-chart'),
  lufsChartNote: document.querySelector('#lufs-chart-note'),
  averageSeconds: document.querySelector('#average-seconds'),
  status: document.querySelector('#status'),
}

const renderRmsChart = mountChart(ui.chart)
const renderLufsChart = mountChart(ui.lufsChart)

const AUDIO_TYPES = [{
  description: 'Audio',
  accept: { 'audio/*': ['.mp3', '.flac', '.ogg', '.oga', '.opus', '.m4a', '.mp4', '.wav'] },
}]

const showStatus = (message) => {
  ui.status.textContent = message
}

const inputOf = (key) => {
  return ui.form.elements.namedItem(key)
}

// 表示中のフォーマットで編集対象になっている input (無効化された fieldset の中は除く)
const activeInputs = () => {
  return [...ui.form.querySelectorAll('fieldset:enabled input')]
}

const updateR128Outputs = () => {
  R128_KEYS.forEach((key) => {
    ui.form.querySelector(`output[data-db-for="${key}"]`).value = r128Description(inputOf(key).value)
  })
}

// 編集中の値 (タグ名 → 入力値)。隠れている fieldset には前のファイルの値が残っているので含めない
const editingValues = () => {
  return Object.fromEntries(activeInputs().map((input) => { return [input.name, input.value.trim()] }))
}

// ---- ファイル I/O ----

const readBytes = async (handle) => {
  const file = await handle.getFile()
  return new Uint8Array(await file.arrayBuffer())
}

// TagLib で開いたファイルは使い終わったら必ず dispose する
const withAudioFile = async (taglib, bytes, fn) => {
  const audio = await taglib.open(bytes)
  try {
    return fn(audio)
  } finally {
    audio.dispose()
  }
}

// MP3 は PropertyMap を経由すると ReplayGain 以外のフレームまで書き換わることがあるため
// (例: TXXX:comment が COMM として複製される)、TXXX フレームを直接読み書きする
const txxxBodies = (audio) => {
  return audio.getId3v2Frames('TXXX').map(({ data }) => { return data })
}

const loadTags = async (taglib, handle) => {
  const bytes = await readBytes(handle)
  return withAudioFile(taglib, bytes, (audio) => {
    const format = audio.getFormat()
    const keys = keysForFormat(format)
    const values = format === 'MP3'
      ? valuesFromTxxx(txxxBodies(audio), keys)
      : valuesFromProperties(audio.properties(), keys)
    return { format, values }
  })
}

// 保存直前にファイルを読み直し、変更したタグだけを書き換えて上書きする
const writeTags = async (taglib, handle, entries) => {
  const bytes = await readBytes(handle)
  const updated = await withAudioFile(taglib, bytes, (audio) => {
    if (audio.getFormat() === 'MP3') {
      audio.setId3v2Frames('TXXX', applyToTxxx(txxxBodies(audio), entries))
    } else {
      audio.setProperties(applyToProperties(audio.properties(), entries))
    }
    if (!audio.save()) {
      throw new Error('TagLib がタグを書き込めませんでした')
    }
    // dispose 後に Wasm 側のメモリを参照しないようコピーする
    return audio.getFileBuffer().slice()
  })
  // createWritable は一時ファイルに書き、close() の時点で元ファイルと置き換わる
  const writable = await handle.createWritable()
  try {
    await writable.write(updated)
    await writable.close()
  } catch (error) {
    await writable.abort()
    throw error
  }
}

// K 特性をかけた loudness の推移 (momentary / short-term) と integrated loudness を求める。
// K 特性フィルタは状態を持つので、RMS と同じ 1/75 秒のブロックを先頭から順に流す (音声のコピーは作らない)。
// integrated は BS.1770 のゲート処理を含む @audio/loudness-lufs に任せる
const measureLoudness = (channels, sampleRate) => {
  const weights = LAYOUTS[channels.length] ?? channels.map(() => { return 1 })
  const filterState = { fs: sampleRate }
  const energies = Float64Array.from(blockRanges(channels[0].length, sampleRate), ({ start, end }) => {
    const meanSquares = kWeighting.ms(channels.map((samples) => { return samples.subarray(start, end) }), filterState)
    return blockEnergy(meanSquares, weights, end - start)
  })
  return {
    momentary: windowedLufs(energies, sampleRate, MOMENTARY_SECONDS),
    shortTerm: windowedLufs(energies, sampleRate, SHORT_TERM_SECONDS),
    integrated: integratedLufs(channels, { fs: sampleRate }),
  }
}

// ブラウザのデコーダで音声を展開し、サンプルピークと RMS・LUFS の推移を求める。
// decodeAudioData は context のサンプルレートへリサンプリングし、それで peak が変わるため、
// TagLib で読んだ元のサンプルレートの context を使う。展開した音声は保持せず、結果だけを返す
const analyzeAudio = async (taglib, handle) => {
  const bytes = await readBytes(handle)
  const sampleRate = await withAudioFile(taglib, bytes, (audio) => {
    return audio.audioProperties()?.sampleRate
  })
  if (!sampleRate) {
    throw new Error('サンプルレートを読み取れませんでした')
  }
  const decoded = await new OfflineAudioContext(1, 1, sampleRate).decodeAudioData(bytes.buffer)
  const channels = Array.from({ length: decoded.numberOfChannels }, (_, channel) => {
    return decoded.getChannelData(channel)
  })
  return {
    peak: samplePeak(channels),
    frames: stereoChannels(channels).map((samples) => { return movingRmsDb(samples, sampleRate) }),
    loudness: measureLoudness(channels, sampleRate),
    duration: decoded.duration,
  }
}

const decodeErrorMessage = (error) => {
  return error.name === 'EncodingError'
    ? 'ブラウザがこの音声をデコードできません (ALAC など)'
    : error.message
}

// ---- 表示 ----

const renderTags = (name, { format, values }) => {
  const isOpus = format === 'OPUS'
  ui.fileName.textContent = name
  ui.fileFormat.textContent = format
  ui.replaygainFields.hidden = isOpus
  ui.replaygainFields.disabled = isOpus
  ui.r128Fields.hidden = !isOpus
  ui.r128Fields.disabled = !isOpus
  Object.entries(values).forEach(([key, value]) => {
    inputOf(key).defaultValue = value
  })
  // reset で value を defaultValue (= ファイル上の値) に揃え、編集済みの状態も消す
  ui.form.reset()
  ui.form.hidden = false
}

// ---- 状態 ----

// 開いているファイル。開くたびに差し替わる。
// analysis は解析結果の Promise (デコードに時間がかかるため、タグの表示とは並行して進める)
let current = null

const formatLu = (value) => {
  return `${value >= 0 ? '+' : ''}${value.toFixed(1)}`
}

const integratedNote = (integrated, gainDb) => {
  if (integrated === null) {
    return 'ほぼ無音のため integrated loudness を計算できません'
  }
  const played = integrated + gainDb
  return `integrated: ファイル ${integrated.toFixed(1)} LUFS → gain 適用後 ${played.toFixed(1)} LUFS`
    + ` (${REFERENCE_LUFS} LUFS との差 ${formatLu(played - REFERENCE_LUFS)} LU)`
}

// グラフを、入力欄の値から Feishin で実際にかかる gain を求めてかけた状態で描き直す
const renderChart = async () => {
  if (current === null) {
    return
  }
  const shown = current
  try {
    const analysis = await shown.analysis
    if (shown !== current) {
      return
    }
    const gain = feishinGain(editingValues())
    const averageSeconds = Number(ui.averageSeconds.value)
    const averages = averageSeconds > 0
      ? analysis.frames.map((frames) => { return movingAverageDb(frames, averageSeconds) })
      : null
    renderRmsChart(rmsChartSpec(analysis, gain.db, { averages, averageSeconds }))
    renderLufsChart(lufsChartSpec(analysis, gain.db))
    ui.chart.hidden = false
    ui.lufsChart.hidden = false
    ui.chartNote.textContent = gain.source === null
      ? 'gain のタグが無い (または読めない) ため、Feishin と同じく 0 dB で描画'
      : `Feishin でかかる gain ${formatDb(gain.db)} (${gain.source} から) を適用して描画`
    ui.lufsChartNote.textContent = integratedNote(analysis.loudness.integrated, gain.db)
  } catch (error) {
    if (shown === current) {
      ui.chart.hidden = true
      ui.lufsChart.hidden = true
      ui.chartNote.textContent = `グラフを描けませんでした: ${decodeErrorMessage(error)}`
      ui.lufsChartNote.textContent = ''
    }
  }
}

// ---- イベント ----

const taglibReady = TagLib.initialize()

const start = () => {
  if (!('showOpenFilePicker' in window)) {
    showStatus('このブラウザは File System Access API に対応していないため、上書き保存できません。Chrome / Edge / Vivaldi などの Chromium 系ブラウザで開いてください。')
    return
  }
  taglibReady.then(() => {
    ui.open.disabled = false
  }, (error) => {
    showStatus(`TagLib を読み込めませんでした: ${error.message}`)
  })
}

// ファイル選択ダイアログとドラッグ & ドロップの両方から呼ぶ。handlePromise は FileSystemFileHandle の Promise
const openFile = async (handlePromise) => {
  try {
    const handle = await handlePromise
    if (handle?.kind !== 'file') {
      showStatus('ファイルではないため開けません (フォルダはドロップできません)')
      return
    }
    showStatus('読み込み中…')
    const taglib = await taglibReady
    const tags = await loadTags(taglib, handle)
    current = { handle, format: tags.format, analysis: analyzeAudio(taglib, handle) }
    ui.chart.hidden = true
    ui.lufsChart.hidden = true
    ui.chartNote.textContent = '音声を解析中…'
    ui.lufsChartNote.textContent = ''
    renderTags(handle.name, tags)
    showStatus('')
  } catch (error) {
    if (error.name === 'AbortError') {
      return
    }
    current = null
    ui.form.hidden = true
    showStatus(`読み込めませんでした: ${error.message}`)
  }
}

ui.open.addEventListener('click', () => {
  openFile(window.showOpenFilePicker({ id: 'replaygain-editor', types: AUDIO_TYPES }).then(([handle]) => {
    return handle
  }))
})

// ページ全体をドロップ先にする。dragover を止めないと drop が発火しない
document.addEventListener('dragover', (event) => {
  if (event.dataTransfer.types.includes('Files')) {
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
  }
})

document.addEventListener('drop', (event) => {
  const item = [...event.dataTransfer.items].find((candidate) => { return candidate.kind === 'file' })
  if (item === undefined) {
    return
  }
  // 既定動作 (ブラウザがファイルを開いてページを離れる) を止める
  event.preventDefault()
  if (typeof item.getAsFileSystemHandle !== 'function') {
    showStatus('このブラウザはドロップしたファイルへの上書き保存に対応していません。Chromium 系ブラウザで開いてください。')
    return
  }
  // 上書き保存には File ではなくハンドルが要る。getAsFileSystemHandle は drop イベント中に
  // 同期的に呼ぶ必要がある (イベントが終わると items が無効になる) ため、await より前に呼ぶ
  openFile(item.getAsFileSystemHandle())
})

ui.form.addEventListener('submit', async (event) => {
  event.preventDefault()
  const entries = changedEntries(activeInputs().map((input) => {
    return { key: input.name, before: input.defaultValue, after: input.value }
  }))
  if (entries.length === 0) {
    showStatus('変更はありません')
    return
  }
  ui.save.disabled = true
  showStatus('保存中…')
  try {
    const taglib = await taglibReady
    await writeTags(taglib, current.handle, entries)
    // タグだけを書き換えたので音声の解析結果はそのまま使える
    renderTags(current.handle.name, await loadTags(taglib, current.handle))
    showStatus(`保存しました: ${entries.map(([key]) => { return key }).join(', ')}`)
  } catch (error) {
    showStatus(`保存できませんでした: ${error.message}`)
  } finally {
    ui.save.disabled = false
  }
})

ui.measurePeak.addEventListener('click', async () => {
  ui.measurePeak.disabled = true
  showStatus('peak を計算中…')
  try {
    const { peak } = await current.analysis
    inputOf('REPLAYGAIN_TRACK_PEAK').value = formatPeak(peak)
    showStatus('REPLAYGAIN_TRACK_PEAK を計算しました。「保存」で書き込みます')
  } catch (error) {
    showStatus(`peak を計算できませんでした: ${decodeErrorMessage(error)}`)
  } finally {
    ui.measurePeak.disabled = false
  }
})

ui.form.addEventListener('input', () => {
  updateR128Outputs()
  renderChart()
})

// ---- gain の微調整 (▲▼ボタン・矢印キー・ホイール) ----

const GAIN_STEP_DB = 0.1

// 手で入力したときと同じく input イベントを出し、グラフの描き直しなどを走らせる
const stepGain = (input, direction) => {
  const next = stepGainText(input.value, direction * GAIN_STEP_DB)
  if (next === null) {
    return
  }
  input.value = next
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

ui.form.querySelectorAll('button[data-gain-step-for]').forEach((button) => {
  button.addEventListener('click', () => {
    stepGain(inputOf(button.dataset.gainStepFor), Number(button.dataset.direction))
  })
})

ui.form.querySelectorAll('input[data-gain-step]').forEach((input) => {
  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault()
      stepGain(input, event.key === 'ArrowUp' ? 1 : -1)
    }
  })
  // スクロール中に通りがかっただけで値が変わらないよう、フォーカス中だけ反応する (type="number" と同じ)。
  // ページのスクロールを止めるため passive: false にする
  input.addEventListener('wheel', (event) => {
    if (document.activeElement !== input || event.deltaY === 0) {
      return
    }
    event.preventDefault()
    stepGain(input, event.deltaY < 0 ? 1 : -1)
  }, { passive: false })
})

// 移動平均の窓はタグではなく表示の設定なので、保存や「元に戻す」(form の reset) で戻らないよう既定値も更新する
ui.averageSeconds.addEventListener('input', () => {
  ui.averageSeconds.defaultValue = ui.averageSeconds.value
})

// reset イベントは値が戻る前に発火するため、戻った後に表示を更新する
ui.form.addEventListener('reset', () => {
  setTimeout(() => {
    updateR128Outputs()
    renderChart()
  })
})

start()
