import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../prisma/prisma.service.js';
import { EditorAgentService } from './editor-agent.service.js';
import type { EditorSnapshot } from './editor-agent-tools.js';

vi.mock('../prisma/prisma.service.js', () => ({ PrismaService: class {} }));

const snapshot: EditorSnapshot = {
  taskId: 'task-1',
  assetId: 'asset-1',
  duration: 5,
  revision: 1,
  range: { start: 0, end: 5 },
};
const input = () => ({
  instruction: '只保留第1到第4秒，不要重新生成',
  snapshot: structuredClone(snapshot),
});
const call = (
  name = 'trim_video',
  args: unknown = { start: 1, end: 4, message: '建议保留1到4秒，等待确认。' },
) => ({
  id: 'call-trim-1',
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
});
const fetchMock = vi.fn();
const findUnique = vi.fn();
const assetLookup = vi.fn();
const projectLookup = vi.fn();
let service: EditorAgentService;

function streamReply(
  tool: ReturnType<typeof call> | null,
  text = '',
  includeDone = true,
) {
  const deltas = tool
    ? [
        {
          tool_calls: [
            {
              index: 0,
              id: tool.id,
              type: tool.type,
              function: {
                name: tool.function.name,
                arguments: tool.function.arguments.slice(0, 10),
              },
            },
          ],
        },
        {
          tool_calls: [
            {
              index: 0,
              function: { arguments: tool.function.arguments.slice(10) },
            },
          ],
        },
      ]
    : [{ content: text }];
  const events =
    deltas
      .map(
        (delta) =>
          `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`,
      )
      .join('') +
    `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: tool ? 'tool_calls' : 'stop' }] })}\n\n` +
    (includeDone ? 'data: [DONE]\n\n' : '');
  const bytes = new TextEncoder().encode(events);
  return new Response(
    new ReadableStream({
      start(controller) {
        for (let i = 0; i < bytes.length; i += 7)
          controller.enqueue(bytes.slice(i, i + 7));
        controller.close();
      },
    }),
    { headers: { 'Content-Type': 'text/event-stream' } },
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  findUnique.mockResolvedValue({
    status: 'succeeded',
    asset: { id: 'asset-1', type: 'video' },
  });
  const config: Record<string, string> = {
    ARK_API_KEY: 'test-only',
    ARK_BASE_URL: 'https://test.invalid',
    ARK_AGENT_MODEL: 'test-model',
  };
  service = new EditorAgentService(
    {
      generationTask: { findUnique },
      asset: { findUnique: assetLookup },
      editorProject: { findUnique: projectLookup },
    } as unknown as PrismaService,
    { get: (key: string) => config[key] } as ConfigService,
  );
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('编辑器的受限裁剪工具', () => {
  it('第二份素材属于项目集合，也可以裁剪，不再只检查旧root assetId', async () => {
    const { taskId: _taskId, ...uploaded } = snapshot;
    assetLookup.mockResolvedValue({ id: 'asset-1', type: 'video' });
    projectLookup.mockResolvedValue({ snapshot: { assetId: 'other', assets: [{ id: 'other' }, { id: 'asset-1' }] } });
    fetchMock.mockResolvedValueOnce(streamReply(call()));
    expect((await service.propose({ instruction: input().instruction, snapshot: { ...uploaded, projectId: 'p' } })).proposal).not.toBeNull();
    expect(findUnique).not.toHaveBeenCalled();
  });
  it('不能用兼容root字段绕过新素材集合的成员校验', async () => {
    const { taskId: _taskId, ...uploaded } = snapshot;
    assetLookup.mockResolvedValue({ id: 'asset-1', type: 'video' });
    projectLookup.mockResolvedValue({ snapshot: { assetId: 'asset-1', assets: [{ id: 'other' }] } });
    await expect(service.propose({ instruction: input().instruction, snapshot: { ...uploaded, projectId: 'p' } })).rejects.toThrow('不属于');
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('上传视频没有taskId也可以请求裁剪，不查询生成任务', async () => {
    const { taskId: _taskId, ...uploaded } = snapshot;
    assetLookup.mockResolvedValue({ id: 'asset-1', type: 'video' });
    fetchMock.mockResolvedValueOnce(streamReply(call()));
    expect(
      (
        await service.propose({
          instruction: input().instruction,
          snapshot: uploaded,
        })
      ).proposal,
    ).not.toBeNull();
    expect(findUnique).not.toHaveBeenCalled();
    expect(assetLookup).toHaveBeenCalledWith({ where: { id: 'asset-1' } });
  });
  it('已保存项目按项目/资产校验，而不是要求生成任务', async () => {
    const { taskId: _taskId, ...uploaded } = snapshot;
    assetLookup.mockResolvedValue({ id: 'asset-1', type: 'video' });
    projectLookup.mockResolvedValue({ snapshot: { assetId: 'asset-1' } });
    fetchMock.mockResolvedValueOnce(streamReply(call()));
    await service.propose({
      instruction: input().instruction,
      snapshot: { ...uploaded, projectId: 'project-a' },
    });
    expect(findUnique).not.toHaveBeenCalled();
    expect(projectLookup).toHaveBeenCalledWith({ where: { id: 'project-a' } });
  });
  it('项目引用不匹配时不调用模型', async () => {
    const { taskId: _taskId, ...uploaded } = snapshot;
    assetLookup.mockResolvedValue({ id: 'asset-1', type: 'video' });
    projectLookup.mockResolvedValue({ snapshot: { assetId: 'other' } });
    await expect(
      service.propose({
        instruction: input().instruction,
        snapshot: { ...uploaded, projectId: 'project-a' },
      }),
    ).rejects.toThrow('不属于');
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('只向模型开放trim_video，完整参数校验后返回建议，不执行生成或写库', async () => {
    fetchMock.mockResolvedValueOnce(streamReply(call()));
    const reply = await service.propose(input());
    expect(reply).toMatchObject({
      snapshot,
      proposal: { range: { start: 1, end: 4 }, call: { id: 'call-trim-1' } },
    });
    const request = JSON.parse(fetchMock.mock.calls[0]![1].body);
    expect(
      request.tools.map(
        (tool: { function: { name: string } }) => tool.function.name,
      ),
    ).toEqual(['trim_video']);
    expect(request.tool_choice).toBe('auto');
    expect(JSON.parse(request.messages[1].content)).toEqual(input());
    expect(findUnique).toHaveBeenCalledExactlyOnceWith({
      where: { id: 'task-1' },
      select: { status: true, asset: { select: { id: true, type: true } } },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('目标不明时允许普通追问，不凭空构造裁剪建议', async () => {
    fetchMock.mockResolvedValueOnce(
      streamReply(null, '希望保留哪一段？我无法仅凭元数据判断精彩画面。'),
    );
    expect((await service.propose(input())).proposal).toBeNull();
  });

  it.each([
    ['生成工具', call('generate_video')],
    ['未知工具', call('run_code')],
    ['越界', call('trim_video', { start: 1, end: 6, message: '越界' })],
    [
      '字符串秒数',
      call('trim_video', { start: '1', end: 4, message: '类型错误' }),
    ],
    ['零长度', call('trim_video', { start: 1, end: 1, message: '空' })],
    ['过短', call('trim_video', { start: 1, end: 1.01, message: '过短' })],
    [
      '多余参数',
      call('trim_video', {
        start: 1,
        end: 4,
        message: '多余',
        url: 'https://test.invalid',
      }),
    ],
    ['空解释', call('trim_video', { start: 1, end: 4, message: '' })],
  ])('拒绝%s，不把非法工具当成有效建议', async (_label, tool) => {
    fetchMock.mockResolvedValueOnce(streamReply(tool));
    await expect(service.propose(input())).rejects.toThrow('裁剪建议无效');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('缺少DONE时不能返回已完成建议', async () => {
    fetchMock.mockResolvedValueOnce(streamReply(call(), '', false));
    await expect(service.propose(input())).rejects.toThrow('未完整结束');
  });

  it('关联资产不匹配时在调用模型前拒绝', async () => {
    const body = input();
    body.snapshot.assetId = 'other-asset';
    await expect(service.propose(body)).rejects.toThrow('没有可编辑');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    null,
    {},
    { ...input(), extra: true },
    { ...input(), snapshot: { ...snapshot, duration: Infinity } },
  ])('非法HTTP输入在调用模型前拒绝：%j', async (body) => {
    await expect(service.propose(body)).rejects.toThrow('快照无效');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('实际浏览器回执按原call.id配对回传，结果阶段禁止再调用工具', async () => {
    fetchMock.mockResolvedValueOnce(
      streamReply(null, '编辑器报告已保留1到4秒，可以撤销。'),
    );
    const result = {
      status: 'applied',
      range: { start: 1, end: 4 },
      revision: 2,
    };
    expect(
      await service.summarize({ ...input(), call: call(), result }),
    ).toHaveProperty('message');
    const request = JSON.parse(fetchMock.mock.calls[0]![1].body);
    expect(request.tool_choice).toBe('none');
    expect(request.messages[2]).toEqual({
      role: 'assistant',
      content: null,
      tool_calls: [call()],
    });
    expect(request.messages[3].tool_call_id).toBe('call-trim-1');
    expect(JSON.parse(request.messages[3].content)).toEqual({
      source: 'browser_editor',
      ...result,
      fileModified: false,
    });
  });

  it('回执与建议不一致时拒绝，不能让模型解释伪造的另一段范围', async () => {
    await expect(
      service.summarize({
        ...input(),
        call: call(),
        result: {
          status: 'applied',
          range: { start: 2, end: 4 },
          revision: 2,
        },
      }),
    ).rejects.toThrow('回执无效');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('无变化回执不虚增版本，仍可以说明本次未发生修改', async () => {
    fetchMock.mockResolvedValueOnce(
      streamReply(null, '范围本来就是1到4秒，没有新增修改。'),
    );
    await service.summarize({
      ...input(),
      snapshot: { ...snapshot, range: { start: 1, end: 4 } },
      call: call(),
      result: { status: 'unchanged', range: { start: 1, end: 4 }, revision: 1 },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('结果阶段模型违规返回工具时拒绝，不执行或追加工具', async () => {
    fetchMock.mockResolvedValueOnce(streamReply(call()));
    await expect(
      service.summarize({
        ...input(),
        call: call(),
        result: {
          status: 'applied',
          range: { start: 1, end: 4 },
          revision: 2,
        },
      }),
    ).rejects.toThrow('流异常');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
