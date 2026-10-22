import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { requestTrimProposal, summarizeTrimResult, type TrimRequest } from '../editorAgent'

const input: TrimRequest = {
  instruction: '保留第1到第4秒',
  snapshot: {
    taskId: 'task-1',
    assetId: 'asset-1',
    duration: 5,
    revision: 1,
    range: { start: 0, end: 5 },
  },
}
function reply() {
  return {
    snapshot: structuredClone(input.snapshot),
    message: '等待用户确认',
    proposal: {
      range: { start: 1, end: 4 },
      call: {
        id: 'call-trim-1',
        type: 'function' as const,
        function: {
          name: 'trim_video' as const,
          arguments: JSON.stringify({ start: 1, end: 4, message: '建议保留1到4秒' }),
        },
      },
    },
  }
}
const fetchMock = vi.fn()
beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => vi.unstubAllGlobals())

describe('编辑器Agent接口边界', () => {
  it('发送当前快照、真实用户输入和AbortSignal，只接收已校验的裁剪建议', async () => {
    fetchMock.mockResolvedValueOnce(Response.json(reply()))
    const signal = new AbortController().signal
    expect((await requestTrimProposal(input, signal)).proposal?.range).toEqual({ start: 1, end: 4 })
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      '/api/editor-agent/trim-proposal',
      expect.objectContaining({
        method: 'POST',
        signal,
        body: JSON.stringify(input),
      }),
    )
  })

  it('返回其他素材/版本的建议时拒绝', async () => {
    const data = reply()
    data.snapshot.revision++
    fetchMock.mockResolvedValueOnce(Response.json(data))
    await expect(requestTrimProposal(input, new AbortController().signal)).rejects.toThrow(
      '快照不一致',
    )
  })

  it('工具参数与展示区间不一致时拒绝', async () => {
    const data = reply()
    data.proposal.range.start = 2
    fetchMock.mockResolvedValueOnce(Response.json(data))
    await expect(requestTrimProposal(input, new AbortController().signal)).rejects.toThrow(
      '区间无效',
    )
  })

  it('工具名不是trim_video时拒绝，不执行任意工具', async () => {
    const data = reply()
    fetchMock.mockResolvedValueOnce(
      Response.json({
        ...data,
        proposal: {
          ...data.proposal,
          call: {
            ...data.proposal.call,
            function: { ...data.proposal.call.function, name: 'generate_video' },
          },
        },
      }),
    )
    await expect(requestTrimProposal(input, new AbortController().signal)).rejects.toThrow()
  })

  it('普通澄清允许proposal为空，不伪造参数', async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({ snapshot: input.snapshot, message: '希望保留哪一段？', proposal: null }),
    )
    expect((await requestTrimProposal(input, new AbortController().signal)).proposal).toBeNull()
  })

  it('结果说明失败保留明确错误，不把HTTP失败当成成功文本', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ message: '文本模型超时' }, { status: 502 }))
    await expect(
      summarizeTrimResult(
        {
          ...input,
          call: reply().proposal.call,
          result: { status: 'applied', range: { start: 1, end: 4 }, revision: 2 },
        },
        new AbortController().signal,
      ),
    ).rejects.toThrow('文本模型超时')
  })
})
