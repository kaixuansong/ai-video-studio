import { afterEach, expect, it, vi } from 'vitest'
import { createPreviewResources } from '../previewResources'

const signal = () => new AbortController().signal
afterEach(() => vi.unstubAllGlobals())

it('完成文件跨快照复用、LRU按字节淘汰；清工程释放文件和PCM', async () => {
  const fetchFile = vi.fn(async () => new Response('1234'))
  vi.stubGlobal('fetch', fetchFile)
  const resources = createPreviewResources(8, 16)
  const first = await resources.readFile('a', 'video', signal())
  await resources.readFile('b', 'video', signal())
  expect(await resources.readFile('a', 'video', signal())).toBe(first)
  await resources.readFile('c', 'video', signal()) // b最久未访问
  await resources.readFile('b', 'video', signal())
  expect(fetchFile).toHaveBeenCalledTimes(4)
  resources.setPcm('range', [new Float32Array(2), new Float32Array(2)])
  expect(resources.stats).toEqual({ files: 2, fileBytes: 8, audioRanges: 1, pcmBytes: 16 })
  resources.clear()
  expect(resources.stats).toEqual({ files: 0, fileBytes: 0, audioRanges: 0, pcmBytes: 0 })
})

it('失败和工程切换后的晚到结果不入缓存；并发完成不重复计算字节', async () => {
  const fetchFile = vi.fn().mockResolvedValueOnce(new Response('', { status: 503 }))
    .mockImplementation(async () => new Response('1234'))
  vi.stubGlobal('fetch', fetchFile)
  const resources = createPreviewResources(8)
  await expect(resources.readFile('a', 'video', signal())).rejects.toThrow('503')
  await Promise.all([resources.readFile('a', 'video', signal()), resources.readFile('a', 'video', signal())])
  expect(resources.stats.fileBytes).toBe(4)
  let complete!: (response: Response) => void
  fetchFile.mockImplementationOnce(() => new Promise(resolve => { complete = resolve }))
  const old = resources.readFile('b', 'video', signal())
  resources.clear(); complete(new Response('late'))
  await expect(old).rejects.toThrow('工程已切换')
  expect(resources.stats.files).toBe(0)
})
