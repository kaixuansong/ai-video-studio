import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getEditorProject, getEditorProjectList, getSnapshotAssets, projectSnapshotSchema, saveEditorProject } from '../editorProjects'
import { uploadEditorVideo } from '../assets'
const fetchMock = vi.fn<typeof fetch>()
const input = () => ({ name: '草稿', snapshot: { assetId: 'asset-a', clips: [{ id: 'c1', assetId: 'asset-a', sourceStart: 1, sourceEnd: 4 }], selectedClipId: 'c1' } })
beforeEach(() => { vi.resetAllMocks(); vi.stubGlobal('fetch', fetchMock) })
afterEach(() => vi.unstubAllGlobals())
describe('编辑项目与上传协议', () => {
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
    expect(fetchMock).toHaveBeenCalledWith('/api/projects/p%2Fa', undefined)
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
    fetchMock.mockResolvedValueOnce(Response.json([{ id: 'p', name: '项目', updatedAt: '2026-10-23' }]))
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
