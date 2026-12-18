import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getEditorProject, getEditorProjectList, getSnapshotAssets, getSnapshotAudioClips, projectSnapshotSchema, saveEditorProject } from '../editorProjects'
import { uploadEditorVideo, uploadEditorAudio } from '../assets'
const fetchMock = vi.fn<typeof fetch>()
const input = () => ({ name: '草稿', snapshot: { assetId: 'asset-a', clips: [{ id: 'c1', assetId: 'asset-a', sourceStart: 1, sourceEnd: 4 }], selectedClipId: 'c1' } })
beforeEach(() => { vi.resetAllMocks(); vi.stubGlobal('fetch', fetchMock) })
afterEach(() => vi.unstubAllGlobals())
describe('编辑项目与上传协议', () => {
  it.each([0, .35, 1])('片段原声音量%j通过原JSON保存和读取，0不丢失', async volume => {
    const body = input(), snapshot = { ...body.snapshot, clips: [{ ...body.snapshot.clips[0]!, volume }] }
    fetchMock.mockResolvedValueOnce(Response.json({ id: 'p', version: 1, name: body.name, snapshot }))
    expect((await saveEditorProject({ ...body, snapshot })).snapshot.clips[0]!.volume).toBe(volume)
    expect(JSON.parse(fetchMock.mock.calls[0]![1]!.body as string).snapshot.clips[0].volume).toBe(volume)
  })
  it.each([-1, 1.01, NaN, Infinity, null, '0.5'])('HTTP片段原声拒绝非法音量%j', volume => {
    const body = input()
    expect(projectSnapshotSchema.safeParse({ ...body.snapshot, clips: [{ ...body.snapshot.clips[0]!, volume }] }).success).toBe(false)
  })
  it('旧工程无原声音量字段时读取不改写JSON', () => {
    expect(projectSnapshotSchema.parse(input().snapshot)).toEqual(input().snapshot)
  })
  const audio = () => ({ id: 'a1', assetId: 'music', name: '音乐', duration: 300, volume: .5, start: 1, sourceStart: 60, sourceEnd: 65 })
  it('音频片段数组完整保存，旧对象读时转换，明确的空数组不复活旧音乐', () => {
    const snapshot = { ...input().snapshot, audioClips: [audio(), { ...audio(), id: 'a2', start: 6, sourceStart: 65, sourceEnd: 70 }] }
    expect(projectSnapshotSchema.parse(snapshot).audioClips).toEqual(snapshot.audioClips)
    const backgroundAudio = { assetId: 'music', name: '旧音乐', duration: 8, volume: .5 }
    expect(getSnapshotAudioClips({ backgroundAudio })).toEqual([{ ...backgroundAudio, id: 'legacy-audio-music', start: 0, sourceStart: 0, sourceEnd: 8 }])
    expect(getSnapshotAudioClips({ audioClips: [], backgroundAudio })).toEqual([])
    expect(getSnapshotAudioClips({})).toEqual([])
  })
  it.each([{ id: '' }, { start: -1 }, { sourceEnd: 301 }, { sourceStart: 65 }, { volume: 1.1 }])('音频片段入口拒绝非法参数%o', patch => {
    expect(projectSnapshotSchema.safeParse({ ...input().snapshot, audioClips: [{ ...audio(), ...patch }] }).success).toBe(false)
  })
  it.each(['duplicate', 'overlap', 'asset', 'duration', 'limit'])('音频单轨约束：%s', kind => {
    const clips = [audio(), { ...audio(), id: 'a2', start: 6 }]
    if (kind === 'duplicate') clips[1]!.id = 'a1'
    if (kind === 'overlap') clips[1]!.start = 5.9
    if (kind === 'asset') clips[1]!.assetId = 'another'
    if (kind === 'duration') clips[1]!.duration = 301
    if (kind === 'limit') clips.push(...Array.from({ length: 99 }, (_, i) => ({ ...audio(), id: `extra-${i}`, start: 20 + i * 5 })))
    expect(projectSnapshotSchema.safeParse({ ...input().snapshot, audioClips: clips }).success).toBe(false)
  })
  it('背景音乐可保存，旧快照无字段仍可读；null表示删除引用', () => {
    const backgroundAudio = { assetId: 'music-1', name: '音乐', duration: 8, volume: .5 }
    expect(projectSnapshotSchema.parse({ ...input().snapshot, backgroundAudio }).backgroundAudio).toEqual(backgroundAudio)
    expect(projectSnapshotSchema.parse(input().snapshot).backgroundAudio).toBeUndefined()
    expect(projectSnapshotSchema.parse({ ...input().snapshot, backgroundAudio: null }).backgroundAudio).toBeNull()
  })
  it.each([{ volume: -1 }, { volume: 1.1 }, { duration: 0 }, { duration: 3601 }, { assetId: '' },
    { start: -1 }, { start: null }, { start: 720001 }, { sourceStart: -1 }, { sourceStart: 8 },
    { sourceEnd: 9 }, { sourceStart: 5, sourceEnd: 5 }, { sourceStart: 6, sourceEnd: 5 }])('音乐协议拒绝%o', patch => {
    expect(projectSnapshotSchema.safeParse({ ...input().snapshot, backgroundAudio: {
      assetId: 'music', name: '音乐', duration: 8, volume: .5, ...patch,
    } }).success).toBe(false)
  })
  it('音频独立位置与源范围在原项目接口中完整保留', () => {
    const backgroundAudio = { assetId: 'music', name: '音乐', duration: 300, volume: .5,
      start: 2, sourceStart: 60, sourceEnd: 65 }
    expect(projectSnapshotSchema.parse({ ...input().snapshot, backgroundAudio }).backgroundAudio).toEqual(backgroundAudio)
  })
  it('音频上传走独立multipart入口，失败不返回伪资产', async () => {
    const file = new File(['RIFF0000WAVE'], 'music.wav', { type: 'audio/wav' })
    fetchMock.mockResolvedValueOnce(Response.json({ id: 'music-1' }))
    expect(await uploadEditorAudio(file)).toEqual({ id: 'music-1' })
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/assets/upload-audio')
    expect((fetchMock.mock.calls[0]![1]!.body as FormData).get('file')).toBe(file)
    expect(fetchMock.mock.calls[0]![1]!.headers).toBeUndefined()
    fetchMock.mockResolvedValueOnce(Response.json({ message: '音频格式无效' }, { status: 400 }))
    await expect(uploadEditorAudio(file)).rejects.toThrow('格式无效')
  })
  it('空音频和超过20MB的文件不发请求', async () => {
    await expect(uploadEditorAudio(new File([], 'empty.mp3'))).rejects.toThrow('大小')
    const file = new File(['x'], 'large.wav')
    Object.defineProperty(file, 'size', { value: 21 * 1024 * 1024 })
    await expect(uploadEditorAudio(file)).rejects.toThrow('大小')
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it('有素材但零片段的工程可保存读取，不强制生成默认片段', async () => {
    const body = { name: '删空工程', snapshot: { assetId: 'asset-a', assets: [{ id: 'asset-a', name: 'A', duration: 5 }], clips: [], selectedClipId: null } }
    fetchMock.mockResolvedValueOnce(Response.json({ id: 'empty', version: 1, ...body }))
    expect((await saveEditorProject(body)).snapshot).toEqual(body.snapshot)
    expect(fetchMock.mock.calls[0]![1]?.method).toBe('POST')
    expect(projectSnapshotSchema.safeParse({ ...body.snapshot, selectedClipId: 'deleted' }).success).toBe(false)
  })
  const multi = () => ({ ...input().snapshot, assets: [
    { id: 'asset-a', name: 'A', duration: 5 }, { id: 'asset-b', name: 'B', duration: 8 },
  ], clips: [...input().snapshot.clips, { id: 'c2', assetId: 'asset-b', sourceStart: 2, sourceEnd: 8 }] })
  it('多素材快照按各自素材校验；旧快照仍可读取成单素材集合', () => {
    expect(projectSnapshotSchema.parse(multi()).clips).toHaveLength(2)
    expect(getSnapshotAssets(projectSnapshotSchema.parse(input().snapshot))).toEqual([
      { id: 'asset-a', name: '视频素材', duration: null },
    ])
  })
  it.each(['duplicate', 'missing', 'range', 'root', 'limit'])(
    '多素材边界校验：%s', kind => {
      const s = multi()
      if (kind === 'duplicate') s.assets.push(s.assets[0]!)
      if (kind === 'missing') s.clips[1]!.assetId = 'unknown'
      if (kind === 'range') s.clips[1]!.sourceEnd = 8.1
      if (kind === 'root') s.assetId = 'asset-b'
      if (kind === 'limit') s.assets = Array.from({ length: 11 }, (_, i) => ({ id: `a${i}`, name: 'A', duration: 8 }))
      expect(projectSnapshotSchema.safeParse(s).success).toBe(false)
    },
  )
  it('首次保存POST不携带任务ID；再次PUT只更新该项目和版本', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ id: 'p1', version: 1, ...input() })).mockResolvedValueOnce(Response.json({ id: 'p1', version: 2, ...input() }))
    await saveEditorProject(input())
    await saveEditorProject(input(), { id: 'p1', version: 1 })
    expect(fetchMock.mock.calls[0]).toEqual(['/api/projects', expect.objectContaining({ method: 'POST', body: JSON.stringify(input()) })])
    expect(fetchMock.mock.calls[1]).toEqual(['/api/projects/p1', expect.objectContaining({ method: 'PUT', body: JSON.stringify({ ...input(), version: 1 }) })])
  })
  it('按项目ID读取并编码地址，不读取生成任务', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ id: 'p/a', version: 1, ...input() }))
    expect((await getEditorProject('p/a')).snapshot).toEqual(input().snapshot)
    expect(fetchMock).toHaveBeenCalledWith('/api/projects/p%2Fa', { signal: undefined })
  })
  it('读取工程透传取消信号，不新建请求或写入工程', async () => {
    const controller = new AbortController()
    fetchMock.mockResolvedValueOnce(Response.json({ id: 'p1', version: 1, ...input() }))
    await getEditorProject('p1', controller.signal)
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith('/api/projects/p1', { signal: controller.signal })
  })
  it('版本冲突显示服务端信息，不自动重试', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ message: '项目已被更新' }, { status: 409 }))
    await expect(saveEditorProject(input(), { id: 'p', version: 1 })).rejects.toThrow('已被更新')
    expect(fetchMock).toHaveBeenCalledOnce()
  })
  it('不存在的项目返回错误，不伪装空项目', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ message: '项目不存在' }, { status: 404 }))
    await expect(getEditorProject('missing')).rejects.toThrow('不存在')
  })
  it('拒绝无效顺序快照与不属于当前素材的片段', () => {
    const s = input().snapshot
    expect(projectSnapshotSchema.safeParse({ ...s, clips: [...s.clips, ...s.clips] }).success).toBe(false)
    expect(projectSnapshotSchema.safeParse({ ...s, assetId: 'another' }).success).toBe(false)
    expect(projectSnapshotSchema.safeParse({ ...s, selectedClipId: 'missing' }).success).toBe(false)
  })
  it('空项目可以恢复且列表有独立项目ID', async () => {
    fetchMock.mockResolvedValueOnce(Response.json([{ id: 'p', name: '项目', version: 2, updatedAt: '2026-10-23' }]))
    expect(await getEditorProjectList()).toHaveLength(1)
    expect(projectSnapshotSchema.parse({ assetId: null, clips: [], selectedClipId: null })).toHaveProperty('assetId', null)
  })
  it('上传使用multipart，让浏览器设置边界，不携带taskId', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ id: 'uploaded' }))
    const file = new File(['video'], 'a.mp4')
    expect(await uploadEditorVideo(file)).toEqual({ id: 'uploaded' })
    const [url, options] = fetchMock.mock.calls[0]!
    expect(url).toBe('/api/assets/upload-video')
    expect(options?.headers).toBeUndefined()
    expect((options!.body as FormData).get('file')).toBe(file)
  })
  it('空文件不发请求，上传失败不返回伪造资产', async () => {
    await expect(uploadEditorVideo(new File([], 'a.mp4'))).rejects.toThrow('大小')
    expect(fetchMock).not.toHaveBeenCalled()
    fetchMock.mockResolvedValueOnce(Response.json({ message: '视频容器无效' }, { status: 400 }))
    await expect(uploadEditorVideo(new File(['bad'], 'a.mp4'))).rejects.toThrow('容器无效')
  })
})
