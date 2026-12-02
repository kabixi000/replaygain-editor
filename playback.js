// 再生時にかかる gain を、Navidrome 0.61.2 + Feishin 1.17.0 (Web プレイヤー) と同じ規則で求める純粋な関数群。
//
// Navidrome (model/metadata の Gain / mapGain):
//   REPLAYGAIN_*_GAIN を優先し、最初の "dB" (大文字小文字はこのとおり) だけを除いて数値にする。
//   無ければ R128_*_GAIN (Q7.8 の整数) を 256 で割り、5dB を足して ReplayGain 相当にする。
// Feishin (web-player.tsx の calculateReplayGain、track モード):
//   track の gain → 無ければ album の gain → 無ければ fallback (0dB)。
//   clip を無効にしているので peak による上限はかけない。

// R128 は -23 LUFS 基準、ReplayGain はおよそ -18 LUFS 基準。Navidrome はこの差を 5dB として足す
export const R128_TO_REPLAYGAIN_OFFSET_DB = 5

// Go の strconv.ParseFloat が受け付ける 10 進表記 (inf / nan / 16 進は扱わない)
const DECIMAL = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/

// Navidrome が REPLAYGAIN_*_GAIN を読むときの規則。読めなければ null
export const navidromeGainDb = (text) => {
  const value = text.replace('dB', '').trim()
  return DECIMAL.test(value) ? Number(value) : null
}

// Navidrome が R128_*_GAIN を ReplayGain 相当の dB にするときの規則 (strconv.Atoi)。読めなければ null
export const navidromeR128Db = (text) => {
  return /^[+-]?\d+$/.test(text) ? Number(text) / 256 + R128_TO_REPLAYGAIN_OFFSET_DB : null
}

// values はタグ名 → 入力値 (無いタグは省略か空文字)。
// 戻り値の source は gain の出どころ (タグ名)。どのタグからも読めなければ null で、gain は 0dB
export const feishinGain = (values) => {
  const read = (key, parse) => {
    const db = parse(values[key] ?? '')
    return db === null ? null : { db, source: key }
  }
  return read('REPLAYGAIN_TRACK_GAIN', navidromeGainDb)
    ?? read('R128_TRACK_GAIN', navidromeR128Db)
    ?? read('REPLAYGAIN_ALBUM_GAIN', navidromeGainDb)
    ?? read('R128_ALBUM_GAIN', navidromeR128Db)
    ?? { db: 0, source: null }
}

export const formatDb = (db) => {
  return `${db >= 0 ? '+' : ''}${db.toFixed(2)} dB`
}

// R128 の入力欄の横に出す説明。整数でなければ空文字
export const r128Description = (text) => {
  const db = navidromeR128Db(text.trim())
  if (db === null) {
    return ''
  }
  return `= ${formatDb(db - R128_TO_REPLAYGAIN_OFFSET_DB)} (-23 LUFS 基準) → Feishin では ${formatDb(db)}`
}

// gain の入力値を deltaDb だけ動かした文字列を返す (▲▼ボタン・矢印キー・ホイールでの微調整用)。
// 空欄は 0dB から動かす。読めない文字列なら null (書き換えない)。浮動小数の誤差は小数 2 桁で丸める
export const stepGainText = (text, deltaDb) => {
  const db = text.trim() === '' ? 0 : navidromeGainDb(text.trim())
  if (db === null) {
    return null
  }
  // + 0 で -0 を 0 にそろえる
  return formatDb(Math.round((db + deltaDb) * 100) / 100 + 0)
}
