// ReplayGain 関連タグの定義と、タグ値の変換を行う純粋な関数群。
// ファイル I/O と DOM 操作は main.js 側に置く。

// key はファイル上のタグ名、property は taglib-wasm の properties() が返すキー名
const FIELDS = Object.freeze([
  { key: 'REPLAYGAIN_TRACK_GAIN', property: 'replayGainTrackGain' },
  { key: 'REPLAYGAIN_TRACK_PEAK', property: 'replayGainTrackPeak' },
  { key: 'REPLAYGAIN_ALBUM_GAIN', property: 'replayGainAlbumGain' },
  { key: 'REPLAYGAIN_ALBUM_PEAK', property: 'replayGainAlbumPeak' },
  // Opus は RFC 7845 により REPLAYGAIN_* ではなく R128_* (Q7.8 固定小数点、-23 LUFS 基準) を使う
  { key: 'R128_TRACK_GAIN', property: 'r128TrackGain' },
  { key: 'R128_ALBUM_GAIN', property: 'r128AlbumGain' },
])

const PROPERTY_BY_KEY = Object.freeze(Object.fromEntries(FIELDS.map(({ key, property }) => {
  return [key, property]
})))

export const REPLAYGAIN_KEYS = Object.freeze(FIELDS.slice(0, 4).map(({ key }) => { return key }))
export const R128_KEYS = Object.freeze(FIELDS.slice(4).map(({ key }) => { return key }))

// format は taglib-wasm の getFormat() の値 (MP3 / FLAC / OGG / OPUS / MP4 / WAV など)
export const keysForFormat = (format) => {
  return format === 'OPUS' ? R128_KEYS : REPLAYGAIN_KEYS
}

// 編集前後の値を比べ、変更のあったタグだけを [key, value] で返す。value が空文字ならタグの削除を表す
export const changedEntries = (fields) => {
  return fields
    .map(({ key, before, after }) => {
      return { key, before: before.trim(), after: after.trim() }
    })
    .filter(({ before, after }) => {
      return before !== after
    })
    .map(({ key, after }) => {
      return [key, after]
    })
}

// ---- peak の計算 ----

// 全チャンネルの絶対値の最大 (サンプルピーク。1.0 がフルスケール)。
// 数千万サンプルを走査するホットパスなので、関数内に閉じたループで書く
export const samplePeak = (channels) => {
  let peak = 0
  for (const samples of channels) {
    for (let i = 0; i < samples.length; i += 1) {
      const amplitude = Math.abs(samples[i])
      if (amplitude > peak) {
        peak = amplitude
      }
    }
  }
  return peak
}

export const formatPeak = (peak) => {
  return peak.toFixed(6)
}

// ---- taglib-wasm の PropertyMap (MP3 以外) ----

export const valuesFromProperties = (properties, keys) => {
  return Object.fromEntries(keys.map((key) => {
    return [key, properties[PROPERTY_BY_KEY[key]]?.[0] ?? '']
  }))
}

// properties() の結果に編集を適用した新しいマップを返す。
// 削除はキーを取り除いて表す (setProperty(key, '') では WAV の ID3v2 に空のフレームが残るため)
export const applyToProperties = (properties, entries) => {
  return entries.reduce((acc, [key, value]) => {
    const property = PROPERTY_BY_KEY[key]
    const rest = Object.fromEntries(Object.entries(acc).filter(([name]) => {
      return name !== property
    }))
    return value === '' ? rest : { ...rest, [property]: [value] }
  }, properties)
}

// ---- ID3v2 TXXX フレーム (MP3) ----
// フレーム本体の構造: [文字コード 1 byte][説明][終端][値]
// 文字コード 0: ISO-8859-1、1: BOM 付き UTF-16、2: UTF-16BE、3: UTF-8。UTF-16 の終端は 2 byte

const isWide = (encoding) => {
  return encoding === 1 || encoding === 2
}

const decoderLabel = (encoding, bytes) => {
  if (encoding === 1) {
    return bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-16le'
  }
  return ['latin1', 'utf-16le', 'utf-16be', 'utf-8'][encoding] ?? 'latin1'
}

const decodeText = (encoding, bytes) => {
  return new TextDecoder(decoderLabel(encoding, bytes)).decode(bytes)
}

// start 以降で最初の終端の位置。見つからなければ末尾
const findTerminator = (bytes, start, width) => {
  const count = Math.max(0, Math.floor((bytes.length - start) / width))
  const index = Array.from({ length: count }, (_, i) => { return start + i * width })
    .find((i) => {
      return bytes.subarray(i, i + width).every((byte) => { return byte === 0 })
    })
  return index ?? bytes.length
}

export const decodeTxxx = (body) => {
  const encoding = body[0]
  const width = isWide(encoding) ? 2 : 1
  const descriptionEnd = findTerminator(body, 1, width)
  const valueStart = Math.min(descriptionEnd + width, body.length)
  const valueEnd = findTerminator(body, valueStart, width)
  return {
    description: decodeText(encoding, body.subarray(1, descriptionEnd)),
    value: decodeText(encoding, body.subarray(valueStart, valueEnd)),
  }
}

// TagLib は ID3v2.4 で保存するため、UTF-8 (文字コード 3) で書く
export const encodeTxxx = (description, value) => {
  const encoder = new TextEncoder()
  return Uint8Array.from([3, ...encoder.encode(description), 0, ...encoder.encode(value)])
}

// 説明の大文字小文字は区別しない (replaygain_track_gain と書くツールもある)
export const valuesFromTxxx = (bodies, keys) => {
  const frames = bodies.map(decodeTxxx)
  return Object.fromEntries(keys.map((key) => {
    const frame = frames.find(({ description }) => { return description.toUpperCase() === key })
    return [key, frame?.value ?? '']
  }))
}

// 編集対象のタグに当たる TXXX をすべて除き、空でない値だけを新しいフレームとして足す
export const applyToTxxx = (bodies, entries) => {
  const keys = new Set(entries.map(([key]) => { return key }))
  const kept = bodies.filter((body) => {
    return !keys.has(decodeTxxx(body).description.toUpperCase())
  })
  const added = entries
    .filter(([, value]) => { return value !== '' })
    .map(([key, value]) => { return encodeTxxx(key, value) })
  return [...kept, ...added]
}
