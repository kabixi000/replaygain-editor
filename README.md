# ReplayGain Editor

オーディオファイルの ReplayGain タグを表示・編集し、元のファイルに上書き保存する静的 Web ページ。
タグの読み書きは [taglib-wasm](https://github.com/CharlesWiltgen/TagLib-Wasm) (TagLib の Wasm 版) をブラウザ内で実行して行い、ファイルを外部へ送信しない。

## 使い方

1. 「ファイルを開く」でオーディオファイルを選ぶか、ページ上にドロップする。ドロップでも上書き保存できる (`DataTransferItem.getAsFileSystemHandle()` でハンドルを取るため。複数ドロップしたときは先頭の 1 つだけを開く)
2. 表示された値を書き換える。空欄にするとそのタグを削除する
   - `REPLAYGAIN_TRACK_GAIN` は ▲▼ ボタン、↑↓ キー、ホイール (入力欄にフォーカスがあるときだけ) で 0.1 dB ずつ動かせる。動かすと `+0.10 dB` / `-6.44 dB` の形に書き直され、グラフも描き直す
3. 「保存」で元のファイルに上書きする。「元に戻す」はファイル上の値に戻す

## peak の自動計算

`REPLAYGAIN_TRACK_PEAK` の横の「ファイルから計算」で、ブラウザのデコーダで音声を展開し、全チャンネルの絶対値の最大 (サンプルピーク) を入力欄に入れる。書き込みは「保存」で行う。

- `decodeAudioData` は AudioContext のサンプルレートへリサンプリングし、peak が最大 10% 程度変わる。このため TagLib で読んだ元のサンプルレートでデコードする
- 非可逆圧縮 (MP3 / Vorbis / AAC) と 24bit PCM は ffmpeg で測った値と 6 桁まで一致する
- 16bit 整数 PCM (FLAC / WAV) は ffmpeg より最大 0.003% 大きく出る。Chromium が正のサンプルを 32767 で、負のサンプルを 32768 で割って float にするため
- ALAC は Chrome がデコードできないため計算できない
- ファイル全体を float でメモリに展開する (44.1kHz ステレオで 1 分あたり約 21MB)
- true peak (オーバーサンプリング後の peak) と `REPLAYGAIN_ALBUM_PEAK` は計算しない

## 再生環境と gain の扱い

想定する再生環境は Navidrome 0.61.2 + Feishin 1.17.0 の Web プレイヤーで、Feishin の設定は ReplayGain が track、クリップ防止なし、プリアンプ 0 dB、フォールバック 0 dB。
この環境での gain の流れは次のとおり。

1. Navidrome がスキャン時に TagLib でタグを読み、DB に gain を入れる
   - `REPLAYGAIN_*_GAIN` を優先する。値は最初の `dB` (この大文字小文字のまま) だけを除いて数値にするので、`db` / `DB` と書いた値は読まれない
   - `REPLAYGAIN_*_GAIN` が無ければ `R128_*_GAIN` を 256 で割り、5 dB を足して ReplayGain 相当にする。R128 は -23 LUFS 基準、ReplayGain はおよそ -18 LUFS 基準のため
2. Feishin は再生するファイルのタグを読まず、Navidrome から受け取った gain を Web Audio の GainNode にかける
   - track の gain を使い、無ければ album の gain、どちらも無ければ 0 dB
   - クリップ防止を切っているので peak は使わない

そのため、mpv の lavfi-complex では効かない WAV (`id3 ` チャンク) と Opus (R128) にも gain がかかる。
WAV と Opus が Navidrome に取り込まれていることは、実際の DB とファイルの値を突き合わせて確認した。

タグを保存すると、Navidrome のファイル監視が変更を検知して再スキャンする (フォルダのハッシュに各ファイルのサイズと更新時刻が入っている)。
Feishin のキューは曲のデータを gain ごと保持するため、編集前からキューにある曲は入れ直さないと新しい gain にならない (コードからの推測)。

## RMS の推移グラフ

ファイルを開くと、RMS [dB] を再生時間に沿って描く。
入力欄の gain を書き換えると、上の規則で Feishin がかける gain (`playback.js`) を求め直して描き直す。

RMS の計算は mpv.conf の RMS メーター (lavfi-complex の `[a3]`) と同じにしている (`meter.js`)。

- L/R 別に、過去側 300 ms の矩形窓で二乗平均を取り、`10·log10` で dB にする。基準は raw RMS (フルスケール正弦 = -3 dB)。1/75 秒ごとに値を取る
- 縦軸は mpv のメーターと同じ -24 〜 0 dB で、-9 dB (レッドゾーンの境界) を赤線にする。各ピクセル幅に入る値の最大を描く
- 移動平均線: L/R それぞれについて、300 ms 窓の RMS を電力 (二乗平均) に戻し、中心窓で平均してから dB にした線を太く重ねる。L/R は混ぜない。窓の長さは既定 3 秒で、入力欄で変えられる (0 で非表示)。表示の設定なので、保存や「元に戻す」では戻らない
- 48 kHz の入力では、mpv と同じ ffmpeg のフィルタチェーン (`aeval` → `afir`) の出力と全フレームで一致する
- mpv はメーターの前に 48 kHz へリサンプリングするが、このページは元のサンプルレートのまま計算する。22 kHz 付近の帯域の扱いが違うため、ホワイトノイズで平均 0.14 dB ずれる。音楽ではこの帯域のエネルギーが小さく、ずれは無視できる

## LUFS の推移グラフ

RMS のグラフの下に、ITU-R BS.1770 / EBU R128 の loudness を描く。gain は RMS のグラフと同じ規則 (Feishin + Navidrome) でかける。

- L/R は規格どおり、K 特性をかけた二乗平均を足し合わせて 1 本にする (LUFS の定義なので、RMS のグラフと違って L/R 別にはしない)。3ch 以上のチャンネル重みは BS.1770-4 の表に従う
- momentary (直前 400 ms) を細い線、short-term (直前 3 秒) を太い線で描く。どちらも規格どおり過去側の窓。RMS の移動平均は中心窓なので、short-term は RMS の移動平均より約 1.5 秒遅れて見える
- 点線は曲全体の integrated loudness (絶対ゲート -70 LUFS、相対ゲート -10 LU)、緑線は ReplayGain 2.0 の基準 -18 LUFS。グラフの下に、gain 適用後の integrated と -18 LUFS との差を出す
- 縦軸は -30 〜 0 LUFS (3 LU 間隔)。時間軸は RMS のグラフと同じ 1/75 秒刻みで、左右の余白もそろえている

実装 (`loudness.js` と main.js の `measureLoudness`):

- K 特性フィルタは [@audio/weighting-k](https://www.npmjs.com/package/@audio/weighting-k) 1.3.1 (MIT)。`kWeighting.ms` に 1/75 秒のブロックを先頭から順に渡し、フィルタの状態を引き継ぎながら二乗平均を得る。音声のコピーは作らない
- integrated は [@audio/loudness-lufs](https://www.npmjs.com/package/@audio/loudness-lufs) 1.2.0 (MIT。EBU Tech 3341 のテストベクトルで検証済みとされる)
- ffmpeg の `ebur128` フィルタと比べて、momentary・short-term とも最大差 0.05 LU (ffmpeg の表示の丸め分)、integrated は一致 (-7.1 LUFS)

## 動作環境

- 上書き保存に File System Access API を使うため、Chromium 系ブラウザ (Chrome / Edge / Vivaldi など) でのみ動く
- HTTPS か `localhost` で配信する必要がある (`file://` で開くと ES Modules を読み込めない)
- taglib-wasm 2.4.1、@audio/weighting-k 1.3.1、@audio/loudness-lufs 1.2.0 を jsDelivr から読み込む (後 2 つは `+esm` の ES Modules 版)

ローカルで試すとき:

```sh
python3 -m http.server 8000
# http://localhost:8000/ を開く
```

## 対応フォーマットと編集するタグ

| フォーマット | タグの格納先 | 編集するタグ |
|---|---|---|
| MP3 | ID3v2 の TXXX フレーム | `REPLAYGAIN_TRACK_GAIN` / `_TRACK_PEAK` / `_ALBUM_GAIN` / `_ALBUM_PEAK` |
| FLAC | Vorbis comment | 同上 |
| Ogg Vorbis | Vorbis comment | 同上 |
| Opus | Vorbis comment | `R128_TRACK_GAIN` / `R128_ALBUM_GAIN` (RFC 7845。Q7.8 の整数で、-23 LUFS 基準の dB の 256 倍) |
| M4A (AAC / ALAC) | `----:com.apple.iTunes:replaygain_*` atom | `REPLAYGAIN_*` 4 種 |
| WAV | `id3 ` チャンク (ID3v2) | `REPLAYGAIN_*` 4 種 |

## 保存時に ReplayGain 以外で変わること

保存しても音声データは変わらない (6 形式とも、保存前後でデコード結果の MD5 が一致することを確認済み)。
ただし TagLib がタグを書き直すため、次の変化が起きる。

- MP3: ID3v2.3 のファイルは ID3v2.4 になる (taglib-wasm に保存バージョンを選ぶ API がない)
- FLAC / Ogg / Opus: Vorbis comment のフィールド名が大文字になる (`title` → `TITLE`)。Vorbis comment のフィールド名は大文字小文字を区別しないため、意味は変わらない
- FLAC: PADDING ブロックの大きさが変わることがある
- M4A: 大文字の atom (`----:com.apple.iTunes:REPLAYGAIN_TRACK_GAIN`) は小文字の atom に置き換わる
- WAV: ID3v2 チャンクに加えて INFO チャンクも書き出される

## 制約

- MP3 は ID3v2 の TXXX だけを読み書きする。mp3gain などが書く APEv2 タグの ReplayGain は表示も編集もしない
- 値の形式は入力欄の `pattern` で検査する (gain は `-6.54 dB`、peak は `0.987654` の形)。gain の単位は `dB` だけを受け付ける (Navidrome が `db` / `DB` を読まないため)
- Opus は `R128_*` だけを表示・編集する。Opus に `REPLAYGAIN_*` が付いていると Navidrome はそちらを優先するが、このページでは表示しない

## 実装メモ

- MP3 は PropertyMap (`setProperty` / `setProperties`) を使わず、`getId3v2Frames('TXXX')` / `setId3v2Frames('TXXX', ...)` で TXXX フレームを直接差し替える。PropertyMap を経由すると、`TXXX:comment` が `COMM` として複製されるなど、ReplayGain 以外のフレームも書き換わるため
- MP3 以外は `properties()` から変更後のマップを作り、`setProperties()` で書く。削除はキーを取り除いて表す。`setProperty(key, '')` では WAV の ID3v2 に値が空の TXXX が残るため

## テスト

```sh
node --test
```

純粋関数を検査する。

- `replaygain.js`: 差分の計算、TXXX のエンコードとデコード、PropertyMap の変換、peak
- `meter.js`: RMS の推移、時間軸の目盛り
- `playback.js`: Navidrome と Feishin の gain の規則
