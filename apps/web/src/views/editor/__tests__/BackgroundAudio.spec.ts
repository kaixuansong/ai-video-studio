import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import BackgroundAudio from '../BackgroundAudio.vue'

let page: VueWrapper | undefined
afterEach(() => { page?.unmount(); page = undefined; vi.restoreAllMocks() })
const track = () => ({ id: 'audio-1', assetId: 'music-1', name: '音乐', duration: 8, volume: .8,
  start: 0, sourceStart: 0, sourceEnd: 8 })
async function open(playing = false, time: number | null = 1) {
  page = mount(BackgroundAudio, { props: { clips: [track()], time, playing, projectDuration: 5 } })
  const media = page.get('audio').element as HTMLAudioElement
  let paused = true
  Object.defineProperties(media, {
    duration: { configurable: true, value: 8 },
    paused: { configurable: true, get: () => paused },
    currentTime: { configurable: true, writable: true, value: 0 },
  })
  const play = vi.spyOn(media, 'play').mockImplementation(() => { paused = false; return Promise.resolve() })
  const pause = vi.spyOn(media, 'pause').mockImplementation(() => { paused = true })
  return { view: page, media, play, pause }
}

describe('音频素材时间与成片时间映射', () => {
  it('跨片段按播放头选择源范围与音量，空白静音，后段恢复；不重建audio节点', async () => {
    const { view, media, play } = await open(true, 1)
    const clips = [
      { ...track(), id: 'left', start: 0, sourceStart: 1, sourceEnd: 3, volume: .2 },
      { ...track(), id: 'right', start: 4, sourceStart: 5, sourceEnd: 8, volume: .7 },
    ]
    await view.setProps({ clips, projectDuration: 7 })
    await view.get('audio').trigger('loadedmetadata')
    expect(media.currentTime).toBe(2)
    expect(media.volume).toBe(.2)
    await view.setProps({ time: 2 }) // 左段右端不包含在内。
    expect(media.paused).toBe(true)
    await view.setProps({ time: 3 })
    expect(play).toHaveBeenCalledOnce()
    await view.setProps({ time: 4 })
    expect(media.currentTime).toBe(5)
    expect(media.volume).toBe(.7)
    expect(play).toHaveBeenCalledTimes(2)
    expect(view.get('audio').element).toBe(media)
    await view.setProps({ time: 7 })
    expect(media.paused).toBe(true)
  })
  it('相邻切口归右段，删除后当前位置变空白立即暂停，撤销后可恢复', async () => {
    const { view, media } = await open(true, 2)
    const clips = [{ ...track(), id: 'left', sourceEnd: 2, volume: .2 },
      { ...track(), id: 'right', start: 2, sourceStart: 5, sourceEnd: 8, volume: 0 }]
    await view.setProps({ clips })
    await view.get('audio').trigger('loadedmetadata')
    expect(media.currentTime).toBe(5)
    expect(media.volume).toBe(0)
    expect(media.paused).toBe(false)
    await view.setProps({ clips: [clips[0]!] })
    expect(media.paused).toBe(true)
    await view.setProps({ clips })
    expect(media.paused).toBe(false)
    expect(media.volume).toBe(0)
  })
  it('有位置/入点/出点的片段只在自身覆盖范围播放，跳转映射到正确素材秒数', async () => {
    const { view, media, play, pause } = await open(true, 2)
    await view.setProps({ clips: [{ ...track(), start: 3, sourceStart: 2, sourceEnd: 7 }], projectDuration: 12 })
    await view.get('audio').trigger('loadedmetadata')
    expect(play).not.toHaveBeenCalled()
    await view.setProps({ time: 3 })
    expect(media.currentTime).toBe(2)
    expect(play).toHaveBeenCalledOnce()
    await view.setProps({ time: 6 })
    expect(media.currentTime).toBe(5)
    await view.setProps({ time: 8 })
    expect(pause).toHaveBeenCalled()
    expect(media.paused).toBe(true)
    await view.setProps({ time: 4, playing: false })
    expect(media.currentTime).toBe(3)
    expect(media.paused).toBe(true)
  })
})

describe('背景音乐消费成片时间，不拥有独立作品时钟', () => {
  it('暂停下重复canplay/seeked不重复定位，避免seek→canplay→seek循环', async () => {
    const { view, media } = await open(false, 1)
    const seek = vi.fn<(value: number) => void>()
    let position = 0
    Object.defineProperty(media, 'currentTime', { configurable: true, get: () => position, set: (value: number) => { position = value; seek(value) } })
    await view.get('audio').trigger('loadedmetadata')
    await view.get('audio').trigger('canplay')
    await view.get('audio').trigger('seeked')
    expect(seek).toHaveBeenCalledExactlyOnceWith(1)
  })
  it('异步定位未完成不反复写时间或播放，seeked后允许小进度差再启动', async () => {
    const { view, media, play } = await open(true, 1.5)
    let position = 0, seeking = false
    const seek = vi.fn<(value: number) => void>(value => { position = value; seeking = true })
    Object.defineProperties(media, {
      currentTime: { configurable: true, get: () => position, set: seek },
      seeking: { configurable: true, get: () => seeking },
    })
    await view.get('audio').trigger('loadedmetadata')
    expect(play).not.toHaveBeenCalled()
    await view.setProps({ time: 1.52 })
    expect(seek).toHaveBeenCalledExactlyOnceWith(1.5)
    seeking = false
    await view.get('audio').trigger('seeked')
    expect(play).toHaveBeenCalledOnce()
    expect(seek).toHaveBeenCalledOnce()
  })
  it('元数据到达前不播放；就绪后定位成片时间并应用音量', async () => {
    const { view, media, play } = await open(true, 2.5)
    expect(play).not.toHaveBeenCalled()
    await view.get('audio').trigger('loadedmetadata')
    expect(media.currentTime).toBe(2.5)
    expect(media.volume).toBe(.8)
    expect(play).toHaveBeenCalledOnce()
    expect(view.get('audio').attributes('src')).toBe('/api/assets/music-1/file')
  })
  it('暂停和跳转立即对齐，缓冲结束后从最新成片位置恢复，不从0重播', async () => {
    const { view, media, play, pause } = await open(true)
    await view.get('audio').trigger('loadedmetadata')
    await view.setProps({ playing: false, time: 2.8 })
    expect(media.currentTime).toBe(2.8)
    expect(pause).toHaveBeenCalled()
    await view.setProps({ time: 3.2 })
    expect(media.currentTime).toBe(3.2)
    await view.setProps({ playing: true })
    expect(play).toHaveBeenCalledTimes(2)
  })
  it('播放中小漂移不反复seek，明显漂移才纠正；音量0合法且不增加play调用', async () => {
    const { view, media, play } = await open(true)
    await view.get('audio').trigger('loadedmetadata')
    const seek = vi.fn<(value: number) => void>()
    let position = 1
    Object.defineProperty(media, 'currentTime', { configurable: true, get: () => position, set: (value: number) => { position = value; seek(value) } })
    await view.setProps({ time: 1.05 })
    expect(seek).not.toHaveBeenCalled()
    await view.setProps({ time: 1.5 })
    expect(seek).toHaveBeenCalledExactlyOnceWith(1.5)
    await view.setProps({ clips: [{ ...track(), volume: 0 }] })
    expect(media.volume).toBe(0)
    expect(play).toHaveBeenCalledOnce()
  })
  it.each([null, -1, 5, 6, 8])('无有效成片位置或到片尾%s时停止，不循环', async time => {
    const { view, play, pause } = await open(true, time)
    await view.get('audio').trigger('loadedmetadata')
    expect(play).not.toHaveBeenCalled()
    expect(pause).toHaveBeenCalled()
  })
  it('音乐短于成片时，音乐结束即停止；作品回到前面可以重新播放', async () => {
    const { view, play, pause } = await open(true, 3)
    await view.setProps({ clips: [{ ...track(), duration: 2, sourceEnd: 2 }] })
    await view.get('audio').trigger('loadedmetadata')
    expect(play).not.toHaveBeenCalled()
    expect(pause).toHaveBeenCalled()
    await view.setProps({ time: .5 })
    expect(play).toHaveBeenCalledOnce()
  })
  it('play失败只提示，timeupdate不自动反复重试；下一次明确播放才重试', async () => {
    const { view, play } = await open(true)
    play.mockRejectedValueOnce(new Error('blocked'))
    await view.get('audio').trigger('loadedmetadata')
    await flushPromises()
    expect(view.text()).toContain('视频仍可预览')
    await view.setProps({ time: 1.2 })
    expect(play).toHaveBeenCalledOnce()
    await view.setProps({ playing: false })
    await view.setProps({ playing: true })
    expect(play).toHaveBeenCalledTimes(2)
    expect(view.find('.audio-playback-error').exists()).toBe(false)
  })
  it('未完成play期间不重复启动，暂停后旧失败不污染当前提示', async () => {
    const { view, play } = await open(true)
    let reject!: (error: Error) => void
    play.mockImplementationOnce(() => new Promise<void>((_, fail) => { reject = fail }))
    await view.get('audio').trigger('loadedmetadata')
    await view.setProps({ time: 1.01 })
    expect(play).toHaveBeenCalledOnce()
    await view.setProps({ playing: false })
    reject(new Error('old play'))
    await flushPromises()
    expect(view.find('.audio-playback-error').exists()).toBe(false)
  })
  it.each([0, Infinity, 3601])('拒绝无效实际音频时长%s', async duration => {
    const { view, media, play } = await open(true)
    Object.defineProperty(media, 'duration', { configurable: true, value: duration })
    await view.get('audio').trigger('loadedmetadata')
    expect(view.text()).toContain('读取失败')
    expect(play).not.toHaveBeenCalled()
  })
  it('解码失败/卸载暂停音频，不依赖父播放器仍在页面', async () => {
    const { view, play, pause } = await open(true)
    await view.get('audio').trigger('loadedmetadata')
    await view.get('audio').trigger('error')
    expect(view.text()).toContain('工程内容仍保留')
    await view.setProps({ playing: false })
    await view.setProps({ playing: true })
    expect(play).toHaveBeenCalledOnce()
    pause.mockClear()
    view.unmount(); page = undefined
    expect(pause).toHaveBeenCalledOnce()
  })
})
