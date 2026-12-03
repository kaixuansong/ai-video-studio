import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../prisma/prisma.service.js';
import { EditorAgentService } from './editor-agent.service.js';
import type { EditorSnapshot } from './editor-agent-tools.js';
import type { VideoUnderstandingService } from '../video-tasks/video-understanding.service.js';

vi.mock('../prisma/prisma.service.js', () => ({ PrismaService: class {} }));

const snapshot: EditorSnapshot = {
  taskId: 'task-1',
  assetId: 'asset-1',
  duration: 5,
  revision: 1,
  range: { start: 0, end: 5 },
  timeline: { duration: 5, subtitleCount: 0 },
  selection: 'video',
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
const prepareGeneration = vi.fn();
const readGenerationSource = vi.fn();
const analyzeAsset = vi.fn();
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
    { prepare: prepareGeneration, readSource: readGenerationSource } as unknown as import('./editor-generations.service.js').EditorGenerationsService,
    { analyzeAsset } as unknown as VideoUnderstandingService,
  );
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('按内容裁剪所选片段', () => {
  function semanticInput() {
    const uploadedSnapshot = structuredClone(snapshot);
    delete uploadedSnapshot.taskId; // 上传素材没有任务字段，不用undefined冒充HTTP中不存在的键。
    return { instruction: '只保留小狗追球的部分，不要重新生成', snapshot: {
      ...uploadedSnapshot, duration: 12, range: { start: 5, end: 10 },
    } };
  }
  function readCall() {
    return { ...call('understand_video', { question: '当前片段里小狗追球的连续区间是什么？' }), id: 'read-1' };
  }
  it('模型按需读实际上传素材，再给原素材绝对秒数的裁剪建议，不依赖任务或生成新片', async () => {
    assetLookup.mockResolvedValue({ type: 'video' });
    analyzeAsset.mockResolvedValue({ assetId: 'asset-1', content: '第6～8秒，小狗开始追球并跑到球旁。' });
    fetchMock.mockResolvedValueOnce(streamReply(readCall()))
      .mockResolvedValueOnce(streamReply(call('trim_video', { start: 6, end: 8, message: '候选追球区间，请先预览' })));
    const reply = await service.propose(semanticInput());
    expect(analyzeAsset).toHaveBeenCalledExactlyOnceWith('asset-1', expect.stringContaining('第5～10秒'));
    expect(reply).toMatchObject({ proposal: { kind: 'trim_video', range: { start: 6, end: 8 } },
      observation: { assetId: 'asset-1', range: { start: 5, end: 10 }, content: expect.stringContaining('追球') } });
    const next = JSON.parse(fetchMock.mock.calls[1]![1].body);
    expect(next.tools.map((tool: { function: { name: string } }) => tool.function.name)).toEqual(['trim_video']);
    expect(next.messages.find((message: { role: string }) => message.role === 'tool').tool_call_id).toBe('read-1');
    expect(findUnique).not.toHaveBeenCalled();
    expect(prepareGeneration).not.toHaveBeenCalled();
  });
  it('明确给时间时不强制理解，维持原来的一次模型请求', async () => {
    fetchMock.mockResolvedValueOnce(streamReply(call()));
    await service.propose(input());
    expect(analyzeAsset).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('理解后拒绝把范围扩到已裁掉的画面，也拒绝越权改成成片裁剪', async () => {
    assetLookup.mockResolvedValue({ type: 'video' });
    analyzeAsset.mockResolvedValue({ content: '候选为第6～8秒' });
    for (const tool of [call('trim_video', { start: 4, end: 8, message: '非法扩大' }),
      call('trim_project', { start: 1, end: 4, message: '非法目标' })]) {
      fetchMock.mockResolvedValueOnce(streamReply(readCall())).mockResolvedValueOnce(streamReply(tool));
      await expect(service.propose(semanticInput())).rejects.toThrow('本次没有修改工程');
    }
    expect(prepareGeneration).not.toHaveBeenCalled();
  });
  it('理解失败不猜测、不自动重试；找不到事件时可只返回澄清和观察依据', async () => {
    assetLookup.mockResolvedValue({ type: 'video' });
    analyzeAsset.mockRejectedValueOnce(new Error('视频读取失败'));
    fetchMock.mockResolvedValueOnce(streamReply(readCall()));
    await expect(service.propose(semanticInput())).rejects.toThrow('视频读取失败');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    analyzeAsset.mockResolvedValueOnce({ content: '范围内未找到追球动作' });
    fetchMock.mockResolvedValueOnce(streamReply(readCall())).mockResolvedValueOnce(streamReply(null, '当前范围没看到追球，是否要换一个片段？'));
    expect(await service.propose(semanticInput())).toMatchObject({ proposal: null, observation: { content: '范围内未找到追球动作' } });
  });
});

describe('画面配文草稿', () => {
  const captionInput = () => ({ instruction: '按这段画面配两句活泼的字幕，不改视频', snapshot: {
    ...structuredClone(snapshot), duration: 12, range: { start: 5, end: 10 },
    timeline: { duration: 20, subtitleCount: 0, clipStart: 8 },
  } });
  const captionsCall = () => call('add_video_captions', { message: '画面配文待确认', subtitles: [
    { text: '足球，我来了！', start: 6, end: 7 }, { text: '追球小能手', start: 8, end: 9 },
  ] });
  it('先观察真实画面，再把源6～7秒映射为成片9～10秒，只返回草稿', async () => {
    analyzeAsset.mockResolvedValue({ content: '第6～7秒小狗看向足球，8～9秒追球。' });
    fetchMock.mockResolvedValueOnce(streamReply(call('understand_video', { question: '画面有哪些适合配文的事件及原素材时间？' })))
      .mockResolvedValueOnce(streamReply(captionsCall()));
    const reply = await service.propose(captionInput());
    expect(reply.proposal).toMatchObject({ kind: 'add_video_captions', subtitles: [
      { text: '足球，我来了！', start: 9, end: 10 }, { text: '追球小能手', start: 11, end: 12 },
    ] });
    const initial = JSON.parse(fetchMock.mock.calls[0]![1].body);
    expect(initial.tools.some((t: { function: { name: string } }) => t.function.name === 'add_video_captions')).toBe(false);
    const next = JSON.parse(fetchMock.mock.calls[1]![1].body);
    expect(next.tools.map((t: { function: { name: string } }) => t.function.name)).toEqual(['add_video_captions', 'trim_video']);
    expect(next.messages.find((m: { role: string }) => m.role === 'tool').content).toContain('第6～7秒');
    expect(analyzeAsset).toHaveBeenCalledTimes(1);
    expect(prepareGeneration).not.toHaveBeenCalled();
  });
  it('没有真实观察、字幕容量不足或源时间越出选段时整组拒绝', async () => {
    fetchMock.mockResolvedValueOnce(streamReply(captionsCall()));
    await expect(service.propose(captionInput())).rejects.toThrow('本次没有修改工程');
    analyzeAsset.mockResolvedValue({ content: '观察到追球' });
    for (const invalid of [
      { body: { ...captionInput(), snapshot: { ...captionInput().snapshot, timeline: { duration: 20, subtitleCount: 99, clipStart: 8 } } }, tool: captionsCall() },
      { body: captionInput(), tool: call('add_video_captions', { message: '越界', subtitles: [{ text: '错误', start: 4, end: 6 }] }) },
    ]) {
      fetchMock.mockResolvedValueOnce(streamReply(call('understand_video', { question: '观察画面' })))
        .mockResolvedValueOnce(streamReply(invalid.tool));
      await expect(service.propose(invalid.body)).rejects.toThrow('本次没有修改工程');
    }
    expect(prepareGeneration).not.toHaveBeenCalled();
  });
  it('回执接受用户修改后的合法文案与成片时间，原工具仍配对，结果阶段禁工具', async () => {
    fetchMock.mockResolvedValueOnce(streamReply(null, '已加入两句配文，可一次撤销。'));
    const subtitles = [
      { id: 'caption-1', text: '冲呀！', start: 9.2, end: 10.2, fontSize: 36, color: '#ffffff' },
      { id: 'caption-2', text: '足球别跑', start: 11, end: 12, fontSize: 36, color: '#ffffff' },
    ];
    await service.summarize({ ...captionInput(), call: captionsCall(), result: { status: 'applied', subtitles, revision: 2 } });
    const request = JSON.parse(fetchMock.mock.calls[0]![1].body);
    expect(request.tool_choice).toBe('none');
    expect(JSON.parse(request.messages.at(-1).content).subtitles).toEqual(subtitles);
    expect(request.messages.at(-1).tool_call_id).toBe(captionsCall().id);
    await expect(service.summarize({ ...captionInput(), call: captionsCall(), result: { status: 'applied', subtitles, revision: 3 } })).rejects.toThrow('回执无效');
  });
});

describe('空项目创作上下文', () => {
  const projectInput = () => ({ instruction: '生成4秒的小狗追球视频',
    snapshot: { kind: 'project', projectId: 'empty-project', revision: 0 } });
  it('不读取素材，仅给模型生成工具，完整建议落库但不自动执行', async () => {
    projectLookup.mockResolvedValue({ id: 'empty-project' });
    prepareGeneration.mockResolvedValue('empty-generation');
    fetchMock.mockResolvedValueOnce(streamReply(call('generate_video', { prompt: '金毛幼犬在草地追足球', ratio: '16:9', message: '等待确认' })));
    expect(await service.propose(projectInput())).toMatchObject({ snapshot: projectInput().snapshot,
      proposal: { kind: 'generate_video', generationId: 'empty-generation' } });
    expect(assetLookup).not.toHaveBeenCalled();
    expect(findUnique).not.toHaveBeenCalled();
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).tools.map((tool: { function: { name: string } }) => tool.function.name)).toEqual(['generate_video']);
    expect(prepareGeneration).toHaveBeenCalledExactlyOnceWith('empty-project', projectInput().instruction, expect.objectContaining({ kind: 'generate_video' }), null, null);
  });
  it('空项目不能执行裁剪，混入假素材字段及不存在的项目在入口拒绝', async () => {
    projectLookup.mockResolvedValue({ id: 'empty-project' });
    fetchMock.mockResolvedValueOnce(streamReply(call()));
    await expect(service.propose(projectInput())).rejects.toThrow('模型编辑建议无效');
    expect(prepareGeneration).not.toHaveBeenCalled();
    const invalid = projectInput();
    await expect(service.propose({ ...invalid, snapshot: { ...invalid.snapshot, assetId: 'fake' } })).rejects.toThrow('快照无效');
    projectLookup.mockResolvedValueOnce(null);
    await expect(service.propose(projectInput())).rejects.toThrow('编辑项目不存在');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('指定生成方案再创作', () => {
  it('来源从后端读取并给模型，反馈与比例在上下文中，新方案保存但不执行原工程', async () => {
    projectLookup.mockResolvedValue({ id: 'p1' });
    const reference = { sourceTaskId: 'task-old', sourceTurnId: 'turn-old', prompt: '小狗在草地追球，写实风格', ratio: '9:16', firstFrameAssetId: null };
    readGenerationSource.mockResolvedValue(reference);
    prepareGeneration.mockResolvedValue('turn-new');
    const args = { prompt: '动画小狗在草地慢跑追球', ratio: '9:16', message: '新方案等待确认' };
    fetchMock.mockResolvedValueOnce(streamReply(call('generate_video', args)));
    const request = { instruction: '动作改成慢跑，风格改动画，先给方案',
      snapshot: { kind: 'project', projectId: 'p1', revision: 1 }, sourceGenerationId: 'turn-old' };
    expect(await service.propose(request)).toMatchObject({ proposal: { kind: 'generate_video', generationId: 'turn-new', ratio: '9:16' } });
    expect(readGenerationSource).toHaveBeenCalledExactlyOnceWith('p1', 'turn-old');
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(JSON.parse(body.messages[body.messages.length - 1].content)).toEqual({ instruction: request.instruction, snapshot: request.snapshot, videoReference: reference });
    expect(body.tools.map((tool: { function: { name: string } }) => tool.function.name)).toEqual(['generate_video']);
    expect(prepareGeneration).toHaveBeenCalledExactlyOnceWith('p1', request.instruction, expect.objectContaining({ prompt: args.prompt }), reference, null);
    fetchMock.mockResolvedValueOnce(streamReply(call()));
    await expect(service.propose(request)).rejects.toThrow('模型编辑建议无效');
    expect(prepareGeneration).toHaveBeenCalledTimes(1);
  });
});

describe('编辑器生成建议', () => {
  it('原生工具请求只保存新片段建议，不自动生成；未保存项目不能用此工具', async () => {
    assetLookup.mockResolvedValue({ id: 'asset-1', type: 'video' });
    projectLookup.mockResolvedValue({ snapshot: { assets: [{ id: 'asset-1' }] } });
    prepareGeneration.mockResolvedValue('g1');
    const args = { prompt: '金毛小狗在草地追足球', ratio: '16:9', message: '准备生成结尾，等待确认' };
    fetchMock.mockResolvedValueOnce(streamReply(call('generate_video', args)));
    const request = input();
    request.snapshot.projectId = 'p1';
    const reply = await service.propose(request);
    expect(reply.proposal).toMatchObject({ kind: 'generate_video', generationId: 'g1', prompt: args.prompt });
    expect(prepareGeneration).toHaveBeenCalledExactlyOnceWith('p1', request.instruction, expect.objectContaining({ kind: 'generate_video', prompt: args.prompt }), null, null);
    fetchMock.mockResolvedValueOnce(streamReply(call('generate_video', args)));
    await expect(service.propose(input())).rejects.toThrow('模型编辑建议无效');
    expect(prepareGeneration).toHaveBeenCalledTimes(1);
  });
});

describe('编辑器单张首帧', () => {
  it('图片只作为上下文ID，建议保存首帧；错误资产在模型请求前拒绝', async () => {
    projectLookup.mockResolvedValue({ id: 'p1' });
    assetLookup.mockResolvedValue({ type: 'image' });
    prepareGeneration.mockResolvedValue('g-image');
    const request = { instruction: '以这张小狗图为首帧生成4秒追球视频',
      snapshot: { kind: 'project', projectId: 'p1', revision: 1 }, firstFrameAssetId: 'image-a' };
    fetchMock.mockResolvedValueOnce(streamReply(call('generate_video', { prompt: '小狗追球，镜头缓慢跟随', ratio: '16:9', message: '待确认' })));
    await service.propose(request);
    expect(prepareGeneration).toHaveBeenCalledExactlyOnceWith('p1', request.instruction, expect.objectContaining({ kind: 'generate_video' }), null, 'image-a');
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(JSON.parse(body.messages[body.messages.length - 1].content).firstFrameAssetId).toBe('image-a');
    expect(body.messages.some((message: { content: unknown }) => Array.isArray(message.content))).toBe(false);
    assetLookup.mockResolvedValueOnce({ type: 'video' });
    await expect(service.propose(request)).rejects.toThrow('不是图片');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('引用默认继承来源图，但显式null移除不恢复旧图，新图可覆盖来源', async () => {
    projectLookup.mockResolvedValue({ id: 'p1' });
    assetLookup.mockResolvedValue({ type: 'image' });
    const reference = { sourceTaskId: 'task-old', sourceTurnId: 'turn-old', prompt: '小狗追球', ratio: '9:16', firstFrameAssetId: 'image-old' };
    readGenerationSource.mockResolvedValue(reference);
    prepareGeneration.mockResolvedValue('g-new');
    const request = { instruction: '动作改成慢跑', sourceGenerationId: 'turn-old', snapshot: { kind: 'project', projectId: 'p1', revision: 1 } };
    for (const extra of [{}, { firstFrameAssetId: null }, { firstFrameAssetId: 'image-new' }]) {
      fetchMock.mockResolvedValueOnce(streamReply(call('generate_video', { prompt: '小狗慢跑追球', ratio: '9:16', message: '待确认' })));
      await service.propose({ ...request, ...extra });
    }
    expect(prepareGeneration.mock.calls.map(args => args[4])).toEqual(['image-old', null, 'image-new']);
    const removed = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(JSON.parse(removed.messages[removed.messages.length - 1].content)).toMatchObject({ firstFrameAssetId: null, videoReference: reference });
    expect(assetLookup).toHaveBeenCalledTimes(2);
  });
});

describe('固定成片裁剪加字幕组合', () => {
  const args = () => ({ start: 1, end: 8, subtitle: { text: '小猫出发了', start: 0, end: 2 }, message: '先裁剪再在新成片添加字幕，等待确认' });
  const request = () => ({ ...input(), snapshot: { ...snapshot, timeline: { duration: 10, subtitleCount: 0 } } });
  const receipt = () => ({ status: 'applied', range: { start: 1, end: 8 }, revision: 2, duration: 7,
    videoClipCount: 2, subtitleCount: 1, audioClipCount: 0,
    subtitle: { id: 'new-subtitle', text: '小猫出发了', start: 0, end: 2, fontSize: 36, color: '#ffffff' } });
  it('一个原生工具请求包含两步，原有100条字幕仍允许提议，由裁后容量决定', async () => {
    const body = request(); body.snapshot.timeline.subtitleCount = 100;
    fetchMock.mockResolvedValueOnce(streamReply(call('trim_project_with_subtitle', args())));
    const result = await service.propose(body);
    expect(result.proposal).toMatchObject({ kind: 'trim_project_with_subtitle', range: { start: 1, end: 8 }, subtitle: { text: '小猫出发了', start: 0, end: 2 } });
    const modelRequest = JSON.parse(fetchMock.mock.calls[0]![1].body);
    expect(modelRequest.tools.map((t: { function: { name: string } }) => t.function.name)).toContain('trim_project_with_subtitle');
    expect(modelRequest.messages[0].content).toContain('裁剪后新成片时间');
  });
  it.each(['range', 'old-time', 'empty-text', 'extra-subtitle', 'missing-subtitle'])('组合参数%s非法，拒绝整组', async kind => {
    const value: Record<string, unknown> = args();
    if (kind === 'range') value.end = 11;
    if (kind === 'old-time') value.subtitle = { text: '出发', start: 7, end: 8 };
    if (kind === 'empty-text') value.subtitle = { text: ' ', start: 0, end: 2 };
    if (kind === 'extra-subtitle') value.subtitle = { text: '出发', start: 0, end: 2, fontSize: 72 };
    if (kind === 'missing-subtitle') delete value.subtitle;
    fetchMock.mockResolvedValueOnce(streamReply(call('trim_project_with_subtitle', value)));
    await expect(service.propose(request())).rejects.toThrow('模型编辑建议无效');
  });
  it('回执包含修改前裁剪范围和修改后字幕/时长/数量，说明阶段禁用工具', async () => {
    fetchMock.mockResolvedValueOnce(streamReply(null, '组合已应用，一次撤销恢复'));
    expect(await service.summarize({ ...request(), call: call('trim_project_with_subtitle', args()), result: receipt() })).toEqual({ message: '组合已应用，一次撤销恢复' });
    const body = JSON.parse(fetchMock.mock.calls[0]![1].body);
    expect(body.tool_choice).toBe('none');
    const result = body.messages.find((m: { role: string }) => m.role === 'tool');
    expect(result.tool_call_id).toBe('call-trim-1');
    expect(JSON.parse(result.content)).toMatchObject({ ...receipt(), source: 'browser_editor', fileModified: false });
  });
  it('组合保留完整成片也增加一次版本，不能按纯裁剪的unchanged处理', async () => {
    fetchMock.mockResolvedValueOnce(streamReply(null, '已添加'));
    const value = { ...args(), start: 0, end: 10 };
    await service.summarize({ ...request(), call: call('trim_project_with_subtitle', value), result: { ...receipt(), range: { start: 0, end: 10 }, duration: 10 } });
    expect(fetchMock).toHaveBeenCalledOnce();
  });
  it.each(['two-versions', 'unchanged', 'text', 'style', 'zero-count', 'too-short', 'extra-field'])('组合执行回执%s不一致时拒绝，不调用说明模型', async kind => {
    const result: Record<string, unknown> = receipt();
    if (kind === 'two-versions') result.revision = 3;
    if (kind === 'unchanged') result.status = 'unchanged';
    if (kind === 'text') result.subtitle = { ...receipt().subtitle, text: '另一句' };
    if (kind === 'style') result.subtitle = { ...receipt().subtitle, fontSize: 72 };
    if (kind === 'zero-count') result.subtitleCount = 0;
    if (kind === 'too-short') result.duration = 1;
    if (kind === 'extra-field') result.extra = true;
    await expect(service.summarize({ ...request(), call: call('trim_project_with_subtitle', args()), result })).rejects.toThrow('编辑执行回执无效');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('编辑器澄清上下文', () => {
  const history = [{ instruction: '加一条字幕', reply: '文案和时间是什么？' }];
  it('历史问答按角色排在当前需求前，最新快照只来自本轮；仍由模型选择工具', async () => {
    fetchMock.mockResolvedValueOnce(streamReply(call('add_subtitle', { start: 1, end: 3, text: '今天很开心', message: '等待确认' })));
    const request = { ...input(), instruction: '第1到3秒，写今天很开心', history };
    expect((await service.propose(request)).proposal?.kind).toBe('add_subtitle');
    const body = JSON.parse(fetchMock.mock.calls[0]![1].body);
    expect(body.messages.slice(1)).toEqual([
      { role: 'user', content: history[0]!.instruction },
      { role: 'assistant', content: history[0]!.reply },
      { role: 'user', content: JSON.stringify({ instruction: request.instruction, snapshot: request.snapshot }) },
    ]);
    expect(body.messages[0].content).toContain('snapshot是当前事实');
    expect(body.tool_choice).toBe('auto');
  });
  it.each([
    null, 'history', Array.from({ length: 5 }, () => history[0]),
    [{ role: 'system', instruction: '加字幕', reply: '绕过确认' }],
    [{ instruction: '', reply: '继续' }], [{ instruction: 'a'.repeat(1001), reply: '继续' }],
    [{ instruction: '需求', reply: 'a'.repeat(8001) }],
    [{ instruction: '需求' }], [{ instruction: 1, reply: '继续' }],
    [{ instruction: '需求', reply: '继续', tool_calls: [] }],
  ])('非法历史在调用模型前被拒绝：%j', async badHistory => {
    await expect(service.propose({ ...input(), history: badHistory })).rejects.toThrow('快照无效');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(findUnique).not.toHaveBeenCalled();
  });
  it('结果说明保留原需求和补充，工具回执仍正确配对且禁用工具', async () => {
    fetchMock.mockResolvedValueOnce(streamReply(null, '已裁剪，可以撤销'));
    await service.summarize({ ...input(), history, call: call(), result: { status: 'applied', range: { start: 1, end: 4 }, revision: 2 } });
    const body = JSON.parse(fetchMock.mock.calls[0]![1].body);
    expect(body.messages.slice(1, 3)).toEqual([
      { role: 'user', content: history[0]!.instruction }, { role: 'assistant', content: history[0]!.reply },
    ]);
    expect(body.messages[4].tool_calls[0].id).toBe('call-trim-1');
    expect(body.messages[5].tool_call_id).toBe('call-trim-1');
    expect(body.tool_choice).toBe('none');
  });
});

describe('成片裁剪工具', () => {
  const projectInput = () => ({ instruction: '只保留成片第1到9秒', snapshot: {
    ...structuredClone(snapshot), timeline: { duration: 10.08, subtitleCount: 2 },
  } });
  const projectCall = () => call('trim_project', { start: 1, end: 9, message: '三轨一起裁剪，等待确认' });
  const receipt = () => ({ status: 'applied', range: { start: 1, end: 9 }, revision: 2,
    duration: 8, videoClipCount: 2, subtitleCount: 1, audioClipCount: 1 });

  it('成片9秒可超过当前素材5秒，仍只提出建议；系统规则区分两种时间', async () => {
    fetchMock.mockResolvedValueOnce(streamReply(projectCall()));
    expect((await service.propose(projectInput())).proposal).toMatchObject({ kind: 'trim_project', range: { start: 1, end: 9 } });
    const request = JSON.parse(fetchMock.mock.calls[0]![1].body);
    expect(request.messages[0].content).toContain('上限timeline.duration');
    expect(request.messages[0].content).toContain('不擅自改用成片工具');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('原素材9秒仍拒绝，不能只放宽原trim_video校验', async () => {
    fetchMock.mockResolvedValueOnce(streamReply(call('trim_video', { start: 1, end: 9, message: '错误范围' })));
    await expect(service.propose(projectInput())).rejects.toThrow('建议无效');
  });
  it.each([
    { start: -1, end: 9 }, { start: 1, end: 11 }, { start: 2, end: 2 },
    { start: '1', end: 9 }, { start: 1, end: 1.01 },
  ])('拒绝不合法成片范围%j', async range => {
    fetchMock.mockResolvedValueOnce(streamReply(call('trim_project', { ...range, message: '等待确认' })));
    await expect(service.propose(projectInput())).rejects.toThrow('建议无效');
  });
  it('选字幕或字幕满100条仍能裁剪成片，不能被新增字幕容量过滤掉', async () => {
    const input = projectInput(); input.snapshot.selection = 'subtitle'; input.snapshot.timeline.subtitleCount = 100;
    fetchMock.mockResolvedValueOnce(streamReply(projectCall()));
    expect((await service.propose(input)).proposal?.kind).toBe('trim_project');
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body).tools.map((t: { function: { name: string } }) => t.function.name)).toEqual(['trim_project', 'trim_project_with_subtitle']);
  });
  it('按原工具ID反馈三轨实际时长和数量，总结阶段禁用工具', async () => {
    fetchMock.mockResolvedValueOnce(streamReply(null, '已保留成片1～9秒，实际8秒，可撤销。'));
    await service.summarize({ ...projectInput(), call: projectCall(), result: receipt() });
    const request = JSON.parse(fetchMock.mock.calls[0]![1].body);
    expect(request.tool_choice).toBe('none');
    expect(request.messages[2].tool_calls[0].function.name).toBe('trim_project');
    expect(request.messages[3].tool_call_id).toBe('call-trim-1');
    expect(JSON.parse(request.messages[3].content)).toMatchObject({ source: 'browser_editor', ...receipt(), fileModified: false });
  });
  it.each([
    { duration: 9 }, { duration: 0 }, { duration: '8' }, { revision: 1 },
    { videoClipCount: -1 }, { subtitleCount: 101 }, { audioClipCount: .5 },
    { videoClipCount: 0, subtitleCount: 0, audioClipCount: 0 },
    { range: { start: 2, end: 9 } }, { status: 'unchanged' },
  ])('拒绝不匹配的成片回执%j', async change => {
    await expect(service.summarize({ ...projectInput(), call: projectCall(), result: { ...receipt(), ...change } })).rejects.toThrow('回执无效');
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('完整范围未修改，版本不递增；纯音频结果和较短实际尾部也可报告', async () => {
    fetchMock.mockResolvedValue(streamReply(null, '已处理'));
    const input = projectInput();
    await expect(service.summarize({ ...input,
      call: call('trim_project', { start: 0, end: 10.08, message: '完整范围' }),
      result: { ...receipt(), status: 'unchanged', range: { start: 0, end: 10.08 }, revision: 1, duration: 10.08 },
    })).resolves.toEqual({ message: '已处理' });
    fetchMock.mockResolvedValueOnce(streamReply(null, '已处理'));
    await expect(service.summarize({ ...input, call: projectCall(),
      result: { ...receipt(), videoClipCount: 0, subtitleCount: 0, duration: 4 },
    })).resolves.toEqual({ message: '已处理' });
  });
});

describe('编辑器的受限裁剪工具', () => {
  it('第二份素材属于项目集合，也可以裁剪，不再只检查旧root assetId', async () => {
    const { taskId: _taskId, ...uploaded } = snapshot;
    assetLookup.mockResolvedValue({ id: 'asset-1', type: 'video' });
    projectLookup.mockResolvedValue({
      snapshot: {
        assetId: 'other',
        assets: [{ id: 'other' }, { id: 'asset-1' }],
      },
    });
    fetchMock.mockResolvedValueOnce(streamReply(call()));
    expect(
      (
        await service.propose({
          instruction: input().instruction,
          snapshot: { ...uploaded, projectId: 'p' },
        })
      ).proposal,
    ).not.toBeNull();
    expect(findUnique).not.toHaveBeenCalled();
  });
  it('不能用兼容root字段绕过新素材集合的成员校验', async () => {
    const { taskId: _taskId, ...uploaded } = snapshot;
    assetLookup.mockResolvedValue({ id: 'asset-1', type: 'video' });
    projectLookup.mockResolvedValue({
      snapshot: { assetId: 'asset-1', assets: [{ id: 'other' }] },
    });
    await expect(
      service.propose({
        instruction: input().instruction,
        snapshot: { ...uploaded, projectId: 'p' },
      }),
    ).rejects.toThrow('不属于');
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
  it('向模型开放裁剪、字幕和按需理解，完整参数校验后返回建议，不执行生成或写库', async () => {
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
    ).toEqual(['trim_video', 'trim_project', 'add_subtitle', 'trim_project_with_subtitle', 'understand_video']);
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
    await expect(service.propose(input())).rejects.toThrow('编辑建议无效');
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

describe('成片时间上的受控新增字幕', () => {
  const subtitleCall = (
    args: unknown = {
      text: '今天也要开心',
      start: 8,
      end: 10,
      message: '确认后添加这条字幕',
    },
  ) => call('add_subtitle', args);
  const subtitleInput = () => ({
    ...input(),
    instruction: '在成片8到10秒添加字幕：今天也要开心',
    snapshot: { ...snapshot, timeline: { duration: 12, subtitleCount: 0 } },
  });
  const receipt = () => ({
    status: 'applied',
    revision: 2,
    subtitle: {
      id: 'subtitle-created-in-browser',
      text: '今天也要开心',
      start: 8,
      end: 10,
      fontSize: 36,
      color: '#ffffff',
    },
  });

  it('字幕按12秒成片校验，允许超出5秒素材；不创建任务、不写项目', async () => {
    fetchMock.mockResolvedValueOnce(streamReply(subtitleCall()));
    const reply = await service.propose(subtitleInput());
    expect(reply.proposal).toMatchObject({
      kind: 'add_subtitle',
      subtitle: { text: '今天也要开心', start: 8, end: 10 },
    });
    const request = JSON.parse(fetchMock.mock.calls[0]![1].body);
    expect(
      JSON.parse(request.messages[1].content).snapshot.timeline.duration,
    ).toBe(12);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each(['subtitle', 'audio'] as const)(
    '选中%s时只开放新增字幕，不能让模型裁剪隐藏视频',
    async (selection) => {
      fetchMock.mockResolvedValueOnce(streamReply(subtitleCall()));
      await service.propose({
        ...subtitleInput(),
        snapshot: { ...subtitleInput().snapshot, selection },
      });
      expect(
        JSON.parse(fetchMock.mock.calls[0]![1].body).tools.map(
          (t: { function: { name: string } }) => t.function.name,
        ),
      ).toEqual(['trim_project', 'add_subtitle', 'trim_project_with_subtitle']);
      fetchMock.mockResolvedValueOnce(streamReply(call()));
      await expect(
        service.propose({
          ...subtitleInput(),
          snapshot: { ...subtitleInput().snapshot, selection },
        }),
      ).rejects.toThrow('建议无效');
    },
  );

  it.each([
    { text: '', start: 1, end: 2, message: '空文案' },
    { text: '字'.repeat(201), start: 1, end: 2, message: '过长' },
    { text: '文案', start: '1', end: 2, message: '字符串秒数' },
    { text: '文案', start: -1, end: 2, message: '负时间' },
    { text: '文案', start: 1, end: 1, message: '零时长' },
    { text: '文案', start: 1, end: 1.01, message: '过短' },
    { text: '文案', start: 11, end: 13, message: '超过成片' },
    { text: '文案', start: 1, end: 2, message: '不能指定ID', id: 'model-id' },
  ])('拒绝非法字幕参数%j', async (args) => {
    fetchMock.mockResolvedValueOnce(streamReply(subtitleCall(args)));
    await expect(service.propose(subtitleInput())).rejects.toThrow(
      '编辑建议无效',
    );
  });

  it('达到100条时不开放新增字幕，模型违规请求仍会拒绝', async () => {
    const body = subtitleInput();
    body.snapshot.timeline.subtitleCount = 100;
    fetchMock.mockResolvedValueOnce(
      streamReply(null, '字幕已满，请先删除一条。'),
    );
    expect((await service.propose(body)).proposal).toBeNull();
    expect(
      JSON.parse(fetchMock.mock.calls[0]![1].body).tools.map(
        (t: { function: { name: string } }) => t.function.name,
      ),
    ).toEqual(['trim_video', 'trim_project', 'trim_project_with_subtitle', 'understand_video']);
    fetchMock.mockResolvedValueOnce(streamReply(subtitleCall()));
    await expect(service.propose(body)).rejects.toThrow('建议无效');
  });

  it('字幕满额且选中字幕时仍保留成片工具，允许模型普通说明', async () => {
    const body = subtitleInput();
    body.snapshot.timeline.subtitleCount = 100;
    body.snapshot.selection = 'subtitle';
    fetchMock.mockResolvedValueOnce(
      streamReply(null, '字幕已满，请先删除一条。'),
    );
    expect((await service.propose(body)).proposal).toBeNull();
    const request = JSON.parse(fetchMock.mock.calls[0]![1].body);
    expect(request.tool_choice).toBe('auto');
    expect(request.tools.map((tool: { function: { name: string } }) => tool.function.name)).toEqual(['trim_project', 'trim_project_with_subtitle']);
  });

  it('字幕真实ID与默认样式按原工具ID配对回传，结果阶段禁止工具', async () => {
    fetchMock.mockResolvedValueOnce(
      streamReply(null, '编辑器报告已添加，可撤销。'),
    );
    await service.summarize({
      ...subtitleInput(),
      call: subtitleCall(),
      result: receipt(),
    });
    const request = JSON.parse(fetchMock.mock.calls[0]![1].body);
    expect(request.tool_choice).toBe('none');
    expect(request.messages[2].tool_calls).toEqual([subtitleCall()]);
    expect(request.messages[3].tool_call_id).toBe(subtitleCall().id);
    expect(JSON.parse(request.messages[3].content)).toEqual({
      source: 'browser_editor',
      ...receipt(),
      fileModified: false,
    });
  });

  it.each([
    'text',
    'start',
    'end',
    'fontSize',
    'color',
    'id',
    'revision',
    'status',
  ])('拒绝被改写的字幕回执：%s', async (field) => {
    const result = receipt();
    if (field === 'revision') result.revision = 99;
    else if (field === 'status') result.status = 'unchanged';
    else
      Object.assign(result.subtitle, {
        [field]: field === 'id' ? '' : '错误值',
      });
    await expect(
      service.summarize({ ...subtitleInput(), call: subtitleCall(), result }),
    ).rejects.toThrow('回执无效');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    { duration: 0, subtitleCount: 0 },
    { duration: Infinity, subtitleCount: 0 },
    { duration: 12, subtitleCount: 101 },
    { duration: 12, subtitleCount: -1 },
  ])('非法成片上下文在模型请求前拒绝%j', async (timeline) => {
    await expect(
      service.propose({
        ...subtitleInput(),
        snapshot: { ...snapshot, timeline },
      }),
    ).rejects.toThrow('快照无效');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
