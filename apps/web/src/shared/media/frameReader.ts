import { BlobSource, Input, MP4, UrlSource, VideoSampleSink } from 'mediabunny'

export type FrameMetadata = {
  duration: number
  startTimestamp: number
  width: number
  height: number
  codec: string
}

// 实验页和时间线共用的有限取帧能力，不负责播放、项目时间或编辑状态。
export function createFrameReader(source: string | File, onReadError: (error: unknown) => void) {
  const input = new Input({
    formats: [MP4], // 当前只验证短MP4；不支持取帧不代表原生播放器不能播放。
    source:
      typeof source === 'string'
        ? new UrlSource(source, { getRetryDelay: () => null, handleUnhandledError: onReadError })
        : new BlobSource(source, { handleUnhandledError: onReadError }), // 本地读取，不上传。
  })
  let sink: VideoSampleSink | null = null
  let metadata: FrameMetadata | null = null
  let disposed = false

  function dispose() {
    if (disposed) return
    disposed = true
    sink = null
    metadata = null
    // 同时取消文件读取、进行中的 sink 操作，并关闭内部解码器。
    input.dispose()
  }

  async function readMetadata(): Promise<FrameMetadata> {
    if (!(await input.canRead())) throw new Error('无法读取该文件：当前取帧仅支持有效的 MP4。')
    const track = await input.getPrimaryVideoTrack()
    if (!track) throw new Error('该文件没有视频轨道。')
    if (!(await track.canDecode())) {
      throw new Error('当前浏览器不支持这段视频的编码，请使用支持该编码的桌面 Chrome / Edge。')
    }
    const [firstTimestamp, endTimestamp, width, height, codec] = await Promise.all([
      track.getFirstTimestamp(),
      track.computeDuration(),
      track.getDisplayWidth(),
      track.getDisplayHeight(),
      track.getCodec(),
    ])
    // 轨道首帧不一定从 0 秒开始。界面从 0 开始，取帧时再映射回媒体时间。
    const startTimestamp = Math.max(0, firstTimestamp)
    const duration = endTimestamp - startTimestamp
    if (!Number.isFinite(duration) || duration <= 0 || duration > 60) {
      throw new Error('当前取帧仅支持时长大于 0、且不超过 60 秒的短视频。')
    }
    if (
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width <= 0 ||
      height <= 0 ||
      width > 4096 ||
      height > 4096
    ) {
      throw new Error('视频尺寸无效或超出当前取帧的 4096 像素边长限制。')
    }
    if (disposed) throw new Error('素材已关闭。')
    metadata = { duration, startTimestamp, width, height, codec: codec ?? '未知' }
    // 辅助取帧优先软件解码，避免与原生播放器争用硬件解码资源。
    // 这是取帧的偏好提示，不修改浏览器设置，也不替换主播放器。
    sink = new VideoSampleSink(track, { hardwareAcceleration: 'prefer-software' })
    return metadata
  }

  async function getSample(time: number) {
    if (!sink || !metadata || disposed) throw new Error('请先读取有效视频。')
    if (!Number.isFinite(time)) throw new Error('取帧时间必须是有效数字。')
    const clampedTime = Math.max(0, Math.min(time, metadata.duration))
    // 返回目标时刻应展示的帧，不保证帧时间戳恰好等于用户输入的小数。
    // 选择区间终点时返回末帧；调用者用完必须 sample.close()。
    return sink.getSample(metadata.startTimestamp + clampedTime)
  }

  return { readMetadata, getSample, dispose }
}

export type FrameReader = ReturnType<typeof createFrameReader>
