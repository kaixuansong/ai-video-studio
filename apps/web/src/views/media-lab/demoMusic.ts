// 实验用低音量WAV，不是产品配乐，也不调用音乐模型。
// 每秒换频率，便于验证源裁剪：取源1秒以后，应从660Hz开始而不是220Hz。
export function makeDemoMusic(): Blob {
  const rate = 48000, samples = rate * 5
  const data = new ArrayBuffer(44 + samples * 2), view = new DataView(data)
  const word = (offset: number, text: string) => [...text].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)))
  word(0, 'RIFF'); view.setUint32(4, data.byteLength - 8, true); word(8, 'WAVEfmt ')
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true)
  view.setUint16(32, 2, true); view.setUint16(34, 16, true)
  word(36, 'data'); view.setUint32(40, samples * 2, true)
  const frequencies = [220, 660, 880, 1100, 1320]
  for (let i = 0; i < samples; i++) {
    const frequency = frequencies[Math.floor(i / rate)]!
    view.setInt16(44 + i * 2, Math.round(Math.sin(i * 2 * Math.PI * frequency / rate) * 1600), true)
  }
  return new Blob([data], { type: 'audio/wav' })
}
