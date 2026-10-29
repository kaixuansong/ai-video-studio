// pause只停止播放，不代表立即释放解码器。切源/离页时明确终止旧资源读取。
export function releaseMedia(media: HTMLMediaElement) {
  media.pause()
  media.removeAttribute('src')
  media.load()
}
