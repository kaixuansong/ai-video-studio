import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../prisma/prisma.service.js';
import { readFile, stat } from 'node:fs/promises';
import { VideoUnderstandingService } from './video-understanding.service.js';

vi.mock('../prisma/prisma.service.js', () => ({ PrismaService: class {} }));
vi.mock('node:fs/promises', () => ({ stat: vi.fn(), readFile: vi.fn() }));
const findUnique = vi.fn();
const findAsset = vi.fn();
const findObservation = vi.fn();
const provider = vi.fn();
const config = { get: (key: string) => ({ ARK_API_KEY: 'test-secret', ARK_BASE_URL: 'https://example.test/api/v3',
  ARK_VIDEO_UNDERSTANDING_MODEL: 'doubao-seed-2-0-lite-260428' })[key] };
let service: VideoUnderstandingService;
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('fetch', provider);
  findObservation.mockResolvedValue(null);
  service = new VideoUnderstandingService({ generationTask: { findUnique }, asset: { findUnique: findAsset } } as unknown as PrismaService, config as unknown as ConfigService);
  findUnique.mockResolvedValue({ status: 'succeeded', kind: 'video', asset: { id: 'asset-1', type: 'video', storageKey: 'videos/saved.mp4' } });
  vi.mocked(stat).mockResolvedValue({ size: 12 } as Awaited<ReturnType<typeof stat>>);
  vi.mocked(readFile).mockResolvedValue(Buffer.from('actual mp4'));
  provider.mockResolvedValue(Response.json({ choices: [{ finish_reason: 'stop', message: { content: '小狗正在追球。' } }] }));
});
afterEach(() => vi.unstubAllGlobals());

describe('原视频理解', () => {
  it('引用上下文只查明确任务，固定最多两份完整观察并保留问题，不重新读取媒体', async () => {
    const findTasks = vi.fn().mockResolvedValue([{ id: 'latte-task', turnId: 'latte-turn', asset: { id: 'latte', name: '拿铁' } }]);
    const findTurns = vi.fn().mockResolvedValue(Array.from({ length: 3 }, (_, n) => ({ id: `review-${n}`, agentDecision: { terminalFeedback: {
      review: { state: 'completed', taskId: 'latte-task', assetId: 'latte', question: `问题${n}`, content: `完整观察${n}` },
    } } })));
    const instance = new VideoUnderstandingService({ generationTask: { findMany: findTasks }, creationTurn: { findMany: findTurns } } as unknown as PrismaService, config as unknown as ConfigService);
    const result = await instance.getSourceVideoContext('c', 'latte-task');
    expect(findTasks.mock.calls[0]![0].where).toEqual({ id: 'latte-task', turn: { conversationId: 'c' }, status: 'succeeded', kind: 'video', asset: { type: 'video' } });
    expect(result.source).toEqual({ sourceTurnId: 'latte-turn', assetId: 'latte', name: '拿铁' });
    expect(result.observations).toHaveLength(2);
    expect(result.observations[0]).toMatchObject({ question: '问题0', content: '完整观察0', source: 'result_review' });
    expect(provider).not.toHaveBeenCalled(); expect(readFile).not.toHaveBeenCalled();
  });

  it('引用来源已不可用与来源尚无观察分开表示，不回退其他任务', async () => {
    const findTasks = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: 'task', turnId: 'turn', asset: { id: 'asset', name: '视频' } }]);
    const findTurns = vi.fn().mockResolvedValue([]);
    const instance = new VideoUnderstandingService({ generationTask: { findMany: findTasks }, creationTurn: { findMany: findTurns } } as unknown as PrismaService, config as unknown as ConfigService);
    expect(await instance.getSourceVideoContext('c', 'deleted')).toEqual({ taskId: 'deleted', source: null, observations: [] });
    expect(findTurns).not.toHaveBeenCalled();
    expect(await instance.getSourceVideoContext('c', 'task')).toMatchObject({ taskId: 'task', source: { assetId: 'asset' }, observations: [] });
    expect(findTasks).toHaveBeenCalledTimes(2); expect(provider).not.toHaveBeenCalled();
  });

  it('内容检索限定本对话成功视频，连接实际资产与成功观察、复用记录不重复加权，不读取媒体', async () => {
    const findTasks = vi.fn().mockResolvedValue([{ id: 'old-task', turnId: 'old-turn', asset: { id: 'a', name: '素材.mp4' } }]);
    const observation = { state: 'completed', assetId: 'a', mode: 'describe', content: '小狗追球。' };
    const findTurns = vi.fn().mockResolvedValue([
      { id: 'copy', agentDecision: { videoObservation: { ...observation, reusedFromTurnId: 'original' } } },
      { id: 'original', agentDecision: { videoObservation: observation } },
      { id: 'other-asset', agentDecision: { videoObservation: { ...observation, assetId: 'unrelated' } } },
    ]);
    const instance = new VideoUnderstandingService({ generationTask: { findMany: findTasks }, creationTurn: { findMany: findTurns } } as unknown as PrismaService, config as unknown as ConfigService);
    const call = { id: 'search', type: 'function' as const, function: { name: 'find_video', arguments: '{"keywords":["追球"]}' } };
    const result = await instance.findVideos('c', call);
    expect(findTasks.mock.calls[0]![0].where).toEqual({ turn: { conversationId: 'c' }, status: 'succeeded', kind: 'video', asset: { type: 'video' } });
    expect(findTasks.mock.calls[0]![0].take).toBeUndefined();
    expect(findTurns.mock.calls[0]![0].where).toEqual({ conversationId: 'c', OR: [
      { agentDecision: { path: '$.videoObservation.state', equals: 'completed' } },
      { agentDecision: { path: '$.terminalFeedback.review.state', equals: 'completed' } },
    ] });
    expect(result).toMatchObject({ totalVideos: 1, observedVideos: 1, matches: [{ taskId: 'old-task', assetId: 'a',
      evidence: [{ kind: 'describe', text: '小狗追球。', observationTurnId: 'original' }] }] });
    expect(provider).not.toHaveBeenCalled(); expect(readFile).not.toHaveBeenCalled();
  });

  it('成功结果核对可用于检索，但失败观察、失败核对和错绑任务资产不能成为依据', async () => {
    const findTasks = vi.fn().mockResolvedValue([{ id: 'latte-task', turnId: 'latte-turn', asset: { id: 'latte', name: '桂花拿铁' } }]);
    const review = { state: 'completed', taskId: 'latte-task', assetId: 'latte', content: '结尾手握杯柄。' };
    const findTurns = vi.fn().mockResolvedValue([
      { id: 'valid', agentDecision: { videoObservation: { state: 'failed', assetId: 'latte', content: '杯柄：失败正文不能用' }, terminalFeedback: { review } } },
      { id: 'failed', agentDecision: { terminalFeedback: { review: { ...review, state: 'failed', content: '杯柄：失败正文不能用' } } } },
      { id: 'wrong-task', agentDecision: { terminalFeedback: { review: { ...review, taskId: 'unrelated', content: '杯柄：错绑任务不能用' } } } },
      { id: 'wrong-asset', agentDecision: { terminalFeedback: { review: { ...review, assetId: 'unrelated', content: '杯柄：错绑资产不能用' } } } },
    ]);
    const instance = new VideoUnderstandingService({ generationTask: { findMany: findTasks }, creationTurn: { findMany: findTurns } } as unknown as PrismaService, config as unknown as ConfigService);
    const call = { id: 'search-review', type: 'function' as const, function: { name: 'find_video', arguments: '{"keywords":["杯柄"]}' } };
    const result = await instance.findVideos('c', call);
    expect(result.observedVideos).toBe(1);
    expect(result.matches[0]!.evidence).toEqual([{ kind: 'result_review', text: '结尾手握杯柄。', observationTurnId: 'valid' }]);
    expect(provider).not.toHaveBeenCalled(); expect(readFile).not.toHaveBeenCalled();
  });

  it('同图同问题成功观察复用，但使用本轮call且保留最初来源，不调用理解模型', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const beforeRead = vi.fn();
    const instance = new VideoUnderstandingService({ asset: { findUnique: findAsset },
      creationTurn: { updateMany, findFirst: findObservation } } as unknown as PrismaService, config as unknown as ConfigService);
    findAsset.mockResolvedValue({ id: 'chosen', type: 'image', storageKey: 'images/chosen.png' });
    findObservation.mockResolvedValue({ id: 'previous-turn', agentDecision: { imageObservation: {
      state: 'completed', call: { id: 'old-call' }, assetId: 'chosen', question: '球是什么颜色？',
      model: 'doubao-seed-2-0-lite-260428', observationVersion: 1, content: '橙色球',
      observedAt: '2026-11-08T01:00:00.000Z', reusedFromTurnId: 'original-turn',
    } } });
    const call = { id: 'new-call', type: 'function' as const,
      function: { name: 'understand_image', arguments: JSON.stringify({ question: '  球是什么颜色？  ' }) } };
    const { observation } = await instance.executeImageTool('c', 't', null, call, 'chosen', beforeRead);
    expect(observation).toMatchObject({ state: 'completed', call, content: '橙色球', reusedFromTurnId: 'original-turn' });
    expect(findObservation).toHaveBeenCalledWith({ where: { conversationId: 'c', id: { not: 't' }, AND: [
      { agentDecision: { path: '$.imageObservation.state', equals: 'completed' } },
      { agentDecision: { path: '$.imageObservation.assetId', equals: 'chosen' } },
      { agentDecision: { path: '$.imageObservation.question', equals: '球是什么颜色？' } },
      { agentDecision: { path: '$.imageObservation.model', equals: 'doubao-seed-2-0-lite-260428' } },
      { agentDecision: { path: '$.imageObservation.observationVersion', equals: 1 } },
    ] }, orderBy: { createdAt: 'desc' }, select: { id: true, agentDecision: true } });
    expect(updateMany).toHaveBeenCalledTimes(2);
    expect(beforeRead).not.toHaveBeenCalled(); expect(provider).not.toHaveBeenCalled();
  });

  it('视频复用键区分描述与转写，仍校验当前成功资产并记录新的工具回执', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const instance = new VideoUnderstandingService({ generationTask: { findUnique },
      creationTurn: { updateMany, findFirst: findObservation } } as unknown as PrismaService, config as unknown as ConfigService);
    findObservation.mockResolvedValue({ id: 'old', agentDecision: { videoObservation: {
      state: 'completed', call: { id: 'old-call' }, taskId: 'old-task', assetId: 'asset-1',
      mode: 'transcribe', question: '说了什么？', content: '你好', observedAt: '2026-11-08T01:00:00Z',
      model: 'doubao-seed-2-0-lite-260428', observationVersion: 1,
    } } });
    const call = { id: 'new-call', type: 'function' as const, function: { name: 'understand_video',
      arguments: JSON.stringify({ taskId: 'task-1', mode: 'transcribe', question: '说了什么？' }) } };
    const result = await instance.executeTool('c', 't', null, call, [{ taskId: 'task-1' }]);
    expect(result.observation).toMatchObject({ taskId: 'task-1', call, content: '你好', reusedFromTurnId: 'old' });
    expect(findObservation.mock.calls[0]![0].where.AND).toContainEqual({ agentDecision: { path: '$.videoObservation.mode', equals: 'transcribe' } });
    expect(findUnique).toHaveBeenCalledOnce(); expect(provider).not.toHaveBeenCalled();
  });

  it('未命中先预留理解预算，成功保存复用所需元信息；预算不足不占用或读取', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const beforeRead = vi.fn(async () => { expect(provider).not.toHaveBeenCalled(); });
    const instance = new VideoUnderstandingService({ generationTask: { findUnique },
      creationTurn: { updateMany, findFirst: findObservation } } as unknown as PrismaService, config as unknown as ConfigService);
    const call = { id: 'new-call', type: 'function' as const, function: { name: 'understand_video',
      arguments: JSON.stringify({ taskId: 'task-1', mode: 'describe', question: '新的问题' }) } };
    const result = await instance.executeTool('c', 't', null, call, [{ taskId: 'task-1' }], undefined, beforeRead);
    expect(result.observation).toMatchObject({ state: 'completed', model: 'doubao-seed-2-0-lite-260428', observationVersion: 1 });
    expect(result.observation.observedAt).toBeTypeOf('string');
    expect(beforeRead).toHaveBeenCalledOnce(); expect(provider).toHaveBeenCalledOnce();
    updateMany.mockClear(); provider.mockClear();
    await expect(instance.executeTool('c', 'another-turn', null, call, [{ taskId: 'task-1' }], undefined,
      async () => { throw new Error('预算不足'); })).rejects.toThrow('预算不足');
    expect(updateMany).not.toHaveBeenCalled(); expect(provider).not.toHaveBeenCalled();
  });

  it('图片理解绑定程序选择的图片，先保存占用，发送实际图片并拒绝重复读取', async () => {
    const states: string[] = [];
    const updateMany = vi.fn(async ({ data }) => { states.push(data.agentDecision.imageObservation.state); return { count: 1 }; });
    const instance = new VideoUnderstandingService({ asset: { findUnique: findAsset }, creationTurn: { updateMany, findFirst: findObservation } } as unknown as PrismaService, config as unknown as ConfigService);
    findAsset.mockResolvedValue({ id: 'chosen-image', type: 'image', storageKey: 'images/chosen.png' });
    const call = { id: 'look-image', type: 'function' as const, function: { name: 'understand_image', arguments: '{"question":"球是什么颜色？"}' } };
    provider.mockImplementationOnce(async (_url, init) => {
      expect(states).toEqual(['processing']);
      const body = JSON.parse(init.body);
      expect(body.messages[1].content[0]).toEqual({ type: 'image_url', image_url: { url: `data:image/png;base64,${Buffer.from('actual mp4').toString('base64')}` } });
      expect(body.tools).toBeUndefined();
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: '橙色球。' } }] });
    });
    const result = await instance.executeImageTool('c', 't', null, call, 'chosen-image');
    expect(result.observation).toMatchObject({ assetId: 'chosen-image', state: 'completed', content: '橙色球。' });
    expect(states).toEqual(['processing', 'completed']);
    await expect(instance.executeImageTool('c', 't', result.record, call, 'chosen-image')).rejects.toThrow('不会自动重试');
    expect(provider).toHaveBeenCalledOnce();
  });
  it('图片理解拒绝模型换图和无图调用；读取失败保留失败回执，不重发', async () => {
    const call = { id: 'look-image', type: 'function' as const, function: { name: 'understand_image', arguments: '{"question":"看看","assetId":"other"}' } };
    await expect(service.executeImageTool('c', 't', null, call, 'chosen')).rejects.toThrow('参数');
    call.function.arguments = '{"question":"看看"}';
    await expect(service.executeImageTool('c', 't', null, call, null)).rejects.toThrow('参考图');
    expect(provider).not.toHaveBeenCalled();
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const instance = new VideoUnderstandingService({ asset: { findUnique: findAsset }, creationTurn: { updateMany, findFirst: findObservation } } as unknown as PrismaService, config as unknown as ConfigService);
    findAsset.mockResolvedValue({ id: 'chosen', type: 'image', storageKey: 'images/chosen.png' });
    provider.mockResolvedValueOnce(Response.json({ error: { message: 'not available' } }, { status: 503 }));
    const result = await instance.executeImageTool('c', 't', null, call, 'chosen');
    expect(result.observation.state).toBe('failed');
    expect(result.observation.error).toContain('图片理解失败');
    expect(provider).toHaveBeenCalledOnce();
  });
  it('编辑器直接读取上传资产，不要求存在生成任务，同样发送真实视频', async () => {
    findAsset.mockResolvedValue({ id: 'upload-1', type: 'video', storageKey: 'videos/upload.mp4' });
    expect(await service.analyzeAsset('upload-1', '只分析原素材第5到10秒')).toMatchObject({ assetId: 'upload-1', content: '小狗正在追球。' });
    expect(findUnique).not.toHaveBeenCalled();
    expect(JSON.parse(provider.mock.calls[0]![1].body).messages[1].content[1].text).toContain('原素材第5到10秒');
  });
  it('执行前保存processing，失败回执也保存，旧记录不能再次读取媒体', async () => {
    const states: string[] = [];
    const updateMany = vi.fn(async ({ data }) => {
      states.push(data.agentDecision.videoObservation.state);
      return { count: 1 };
    });
    const instance = new VideoUnderstandingService({ generationTask: { findUnique }, creationTurn: { updateMany, findFirst: findObservation } } as unknown as PrismaService, config as unknown as ConfigService);
    const call = { id: 'call-1', type: 'function' as const, function: { name: 'understand_video',
      arguments: JSON.stringify({ taskId: 'task-1', mode: 'describe', question: '小狗在做什么？' }) } };
    provider.mockImplementationOnce(async () => {
      expect(states).toEqual(['processing']);
      return Response.json({ error: { message: '模型未开通' } }, { status: 404 });
    });
    const result = await instance.executeTool('c', 't', null, call, [{ taskId: 'task-1' }]);
    expect(states).toEqual(['processing', 'failed']);
    expect(result.observation.error).toContain('模型未开通');
    await expect(instance.executeTool('c', 't', result.record, call, [{ taskId: 'task-1' }])).rejects.toThrow('不会自动重试');
    expect(provider).toHaveBeenCalledTimes(1);
  });
  it('模型工具不能跨对话或违背明确来源，非法参数也不触发读取', async () => {
    const call = { id: 'call-1', type: 'function' as const, function: { name: 'understand_video',
      arguments: JSON.stringify({ taskId: 'other-video', mode: 'describe', question: '看一下' }) } };
    await expect(service.executeTool('c', 't', null, call, [{ taskId: 'my-video' }])).rejects.toThrow('本对话');
    await expect(service.executeTool('c', 't', null, call, [{ taskId: 'other-video' }], 'selected-video')).rejects.toThrow('来源选择');
    call.function.arguments = '{}';
    await expect(service.executeTool('c', 't', null, call, [])).rejects.toThrow('参数无效');
    expect(provider).not.toHaveBeenCalled();
    expect(findUnique).not.toHaveBeenCalled();
  });
  it('只读指定成功资产，实际MP4进入模型，不发送原生成提示词、不提供执行工具', async () => {
    const result = await service.analyze('task-1', { mode: 'describe', question: '  什么时候开始追球？  ' });
    expect(findUnique).toHaveBeenCalledWith({ where: { id: 'task-1' }, include: { asset: true } });
    const request = JSON.parse(provider.mock.calls[0]![1].body);
    expect(request.model).toBe('doubao-seed-2-0-lite-260428');
    expect(request.tools).toBeUndefined();
    expect(request.messages[1].content[0]).toEqual({ type: 'video_url', video_url: { url: 'data:video/mp4;base64,YWN0dWFsIG1wNA==', fps: 2 } });
    expect(result).toMatchObject({ taskId: 'task-1', assetId: 'asset-1', content: '小狗正在追球。', question: '什么时候开始追球？' });
  });
  it('转写约束明确无讲话不编造，不把画面描述当讲话', async () => {
    await service.analyze('task-1', { mode: 'transcribe', question: '' });
    const request = JSON.parse(provider.mock.calls[0]![1].body);
    expect(request.messages[0].content).toContain('只转写');
    expect(request.messages[0].content).toContain('没有可辨认的人声');
  });
  it('非法输入、未完成任务和超限文件都在模型调用前拒绝', async () => {
    findUnique.mockResolvedValueOnce({ status: 'running', kind: 'video', asset: null });
    await expect(service.analyze('task-1', { mode: 'describe', question: '' })).rejects.toThrow('成功视频');
    vi.mocked(stat).mockResolvedValueOnce({ size: 21 * 1024 * 1024 } as Awaited<ReturnType<typeof stat>>);
    await expect(service.analyze('task-1', { mode: 'describe', question: '' })).rejects.toThrow('20MB');
    expect(provider).not.toHaveBeenCalled();
    expect(readFile).not.toHaveBeenCalled();
  });
  it('上游404保留原因且脱敏，不自动重试；截断正文不能冒充完整结果', async () => {
    provider.mockResolvedValueOnce(Response.json({ error: { code: 'NotFound', message: 'test-secret unavailable' } }, { status: 404 }));
    await expect(service.analyze('task-1', { mode: 'describe', question: '' })).rejects.toThrow('HTTP 404） NotFound：[已隐藏密钥] unavailable');
    expect(provider).toHaveBeenCalledTimes(1);
    provider.mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: 'length', message: { content: '半截' } }] }));
    await expect(service.analyze('task-1', { mode: 'describe', question: '' })).rejects.toThrow('完整有效');
  });
  it('同一视频并发只提交一次，结束后释放占用', async () => {
    let finish!: (response: Response) => void;
    provider.mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve; }));
    const pending = service.analyze('task-1', { mode: 'describe', question: '' });
    await vi.waitFor(() => expect(provider).toHaveBeenCalledOnce());
    await expect(service.analyze('task-1', { mode: 'transcribe', question: '' })).rejects.toThrow('正在分析');
    finish(Response.json({ choices: [{ finish_reason: 'stop', message: { content: '完成' } }] }));
    await pending;
    await service.analyze('task-1', { mode: 'describe', question: '' });
    expect(provider).toHaveBeenCalledTimes(2);
  });
});
