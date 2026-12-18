import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { AssetsService } from '../assets/assets.service.js';
import { VideoTasksService } from './video-tasks.service.js';
import { VideoSubmissionError } from './video-submission-error.js';

vi.mock('../prisma/prisma.service.js', () => ({ PrismaService: class {} }));
vi.mock('../assets/assets.service.js', () => ({ AssetsService: class {} }));

const findUnique = vi.fn();
const create = vi.fn();
const findTask = vi.fn();
const updateTask = vi.fn();
const saveVideo = vi.fn();
const readImage = vi.fn();
const fetchMock = vi.fn();
let service: VideoTasksService;

beforeEach(() => {
  vi.resetAllMocks();
  findUnique.mockResolvedValue({
    id: 'turn-1', mode: 'agent', ratio: '16:9', generationPrompt: '猫在玩球',
  });
  create.mockResolvedValue({ id: 'task-1', status: 'queued' });
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ id: 'provider-1' })));
  const config = { get: (key: string) => ({
    VIDEO_PROVIDER: 'ark', ARK_API_KEY: 'test-only',
    ARK_BASE_URL: 'https://test.invalid', ARK_VIDEO_MODEL: 'doubao-seedance-2-0-mini-260615',
  })[key] };
  service = new VideoTasksService(
    config as ConfigService,
    { creationTurn: { findUnique }, generationTask: { create, findUnique: findTask, update: updateTask } } as unknown as PrismaService,
    { saveGeneratedVideo: saveVideo, readImageDataUrl: readImage } as unknown as AssetsService,
  );
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('全局通知读取已保存的创作状态和版本，不需要视频任务也不触发模型', async () => {
  findUnique.mockResolvedValue({ run: { status: 'needs_input', updatedAt: new Date('2026-11-25T00:00:01.000Z') }, generationTasks: [] });
  expect(await service.getRunTask('turn-1')).toEqual({ task: null, active: false,
    run: { status: 'needs_input', updatedAt: '2026-11-25T00:00:01.000Z' } });
  expect(fetchMock).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
});

it('观察创作轮次只读取已同步的视频进度，不重复查询厂商', async () => {
  findUnique.mockResolvedValue({ run: { status: 'waiting_video', updatedAt: new Date() },
    generationTasks: [{ id: 'video-1', status: 'running', duration: 5, videoUrl: null, asset: null, errorMessage: null }] });
  const snapshot = await service.getRunTask('turn-1');
  expect(snapshot.active).toBe(true);
  expect(snapshot.task).toMatchObject({ taskId: 'video-1', status: 'running' });
  expect(findUnique).toHaveBeenCalledOnce();
  expect(fetchMock).not.toHaveBeenCalled();
});

describe('Agent生成描述绑定', () => {
  it('按选定时长和分辨率请求厂商并保存任务', async () => {
    const settings = { duration: 15, resolution: '720p' } as const;
    await service.create({ prompt: '猫在玩球', ratio: '16:9', settings });
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toMatchObject(settings);
    expect(create).toHaveBeenCalledWith({ data: expect.objectContaining(settings) });
  });
  it.each([3, 5.1, 16])('非法时长 %s 不请求厂商', async duration => {
    await expect(service.create({ prompt: '猫', ratio: '1:1', settings: { duration, resolution: '480p' } })).rejects.toThrow('时长');
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('AI参考图方案确认后使用本轮产物，不用原始输入图片或正文猜地址', async () => {
    findUnique.mockResolvedValue({ id: 'turn-1', mode: 'agent', ratio: '16:9', generationPrompt: '猫在玩球', firstFrameAssetId: null,
      referenceImage: { status: 'succeeded', assetId: 'ai-image' } });
    readImage.mockResolvedValue('data:image/jpeg;base64,/9j/');
    await service.create({ turnId: 'turn-1', prompt: '猫在玩球', ratio: '16:9' }, { agentExecution: true });
    expect(readImage).toHaveBeenCalledExactlyOnceWith('ai-image');
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body).content[1]).toEqual({ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,/9j/' }, role: 'first_frame' });
  });
  it.each(['processing', 'unconfirmed', 'failed'])('参考图%s时禁止悄悄文生视频', async status => {
    findUnique.mockResolvedValue({ id: 'turn-1', mode: 'agent', ratio: '16:9', generationPrompt: '猫在玩球', firstFrameAssetId: null,
      referenceImage: { status, assetId: null } });
    await expect(service.create({ turnId: 'turn-1', prompt: '猫在玩球', ratio: '16:9' }, { agentExecution: true })).rejects.toThrow('参考图尚未就绪');
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it.each(['agent', 'video'])('%s模式把本轮图片真实加入首帧请求，固定4秒和比例', async mode => {
    findUnique.mockResolvedValue({ id: 'turn-1', mode, ratio: '16:9', generationPrompt: '猫在玩球', firstFrameAssetId: 'image-1' });
    readImage.mockResolvedValue('data:image/png;base64,dGVzdA==');
    await service.create({ turnId: 'turn-1', prompt: '猫在玩球', ratio: '16:9' }, { agentExecution: true });
    expect(readImage).toHaveBeenCalledExactlyOnceWith('image-1');
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toMatchObject({
      duration: 4, ratio: '16:9', content: [
        { type: 'text', text: '猫在玩球' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,dGVzdA==' }, role: 'first_frame' },
      ],
    });
  });
  it('没有图片时只传文字', async () => {
    await service.create({ turnId: 'turn-1', prompt: '猫在玩球', ratio: '16:9' }, { agentExecution: true });
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body).content).toEqual([{ type: 'text', text: '猫在玩球' }]);
    expect(readImage).not.toHaveBeenCalled();
  });
  it('新Mini请求与本地记录一致使用480p、4秒，不传旧模型专用参数', async () => {
    await service.create({ turnId: 'turn-1', prompt: '猫在玩球', ratio: '16:9' }, { agentExecution: true });
    const body = JSON.parse(fetchMock.mock.calls[0]![1].body);
    expect(body).toMatchObject({ model: 'doubao-seedance-2-0-mini-260615', resolution: '480p', duration: 4, generate_audio: false });
    for (const key of ['seed', 'camera_fixed', 'draft', 'service_tier', 'frames']) expect(body).not.toHaveProperty(key);
    expect(create).toHaveBeenCalledWith({ data: expect.objectContaining({ duration: 4, resolution: '480p', providerTaskId: 'provider-1' }) });
  });
  it('Mock新任务也显式保存4秒和480p，不沿用数据库旧默认值', async () => {
    const local = new VideoTasksService({ get: () => 'mock' } as unknown as ConfigService,
      { generationTask: { create } } as unknown as PrismaService, {} as AssetsService);
    await local.create({ prompt: '小狗追球', ratio: '9:16' });
    expect(create).toHaveBeenCalledWith({ data: expect.objectContaining({ duration: 4, resolution: '480p' }) });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it.each(['agent', 'video'])('%s新轮次引用旧图A时，只读取该轮保存的A，不查最新产物B', async mode => {
    findUnique.mockResolvedValue({ id: 'continued', mode, ratio: '16:9', generationPrompt: '小狗追球', firstFrameAssetId: 'image-a', referenceImage: null });
    readImage.mockResolvedValue('data:image/png;base64,aW1hZ2UtYQ==');
    await service.create({ turnId: 'continued', prompt: '小狗追球', ratio: '16:9' }, { agentExecution: true });
    expect(findUnique).toHaveBeenCalledTimes(1);
    expect(findUnique.mock.calls[0]![0].where).toEqual({ id: 'continued' });
    expect(readImage).toHaveBeenCalledExactlyOnceWith('image-a');
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body).content[1]).toEqual({ type: 'image_url', role: 'first_frame', image_url: { url: 'data:image/png;base64,aW1hZ2UtYQ==' } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('读取图片失败时不请求Provider、更不降级', async () => {
    findUnique.mockResolvedValue({ id: 'turn-1', mode: 'video', firstFrameAssetId: 'image-1' });
    readImage.mockRejectedValueOnce(new Error('图片已丢失'));
    await expect(service.create({ turnId: 'turn-1', prompt: '猫在玩球', ratio: '16:9' })).rejects.toThrow('图片已丢失');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });
  it.each([
    ['只有普通回复', null, '猫在玩球', '16:9'],
    ['描述被替换', '猫在玩球', '狗在奔跑', '16:9'],
    ['比例被替换', '猫在玩球', '猫在玩球', '9:16'],
  ] as const)('%s时在请求Provider前阻断', async (_label, generationPrompt, prompt, ratio) => {
    findUnique.mockResolvedValue({ id: 'turn-1', mode: 'agent', ratio: '16:9', generationPrompt });
    await expect(service.create({ turnId: 'turn-1', prompt, ratio }, { agentExecution: true })).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('描述和比例匹配时继续走原真实生成链路', async () => {
    await expect(service.create({ turnId: 'turn-1', prompt: '猫在玩球', ratio: '16:9' }, { agentExecution: true }))
      .resolves.toEqual({ taskId: 'task-1', status: 'queued' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('直接视频模式不要求模型生成描述', async () => {
    findUnique.mockResolvedValue({ id: 'turn-1', mode: 'video', ratio: '16:9', generationPrompt: null });
    await expect(service.create({ turnId: 'turn-1', prompt: '用户自行输入的画面', ratio: '16:9' }))
      .resolves.toMatchObject({ taskId: 'task-1' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('普通HTTP入口不能凭有效描述绕过Agent授权及一次性执行', async () => {
    await expect(service.create({ turnId: 'turn-1', prompt: '猫在玩球', ratio: '16:9' }))
      .rejects.toThrow('不能绕过授权和去重');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('视频提交错误可解释且不自动重试', () => {
  const submit = () => service.create({ turnId: 'turn-1', prompt: '猫在玩球', ratio: '16:9' }, { agentExecution: true });

  it('保留明确拒绝的HTTP状态、错误码与请求标识，并脱敏密钥', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: { code: 'ModelNotOpen', message: '模型未开通 test-only' }, secret: '不展示整包' }),
      { status: 403, headers: { 'x-request-id': 'request-123' } }));
    const error = await submit().catch(error => error);
    expect(error).toBeInstanceOf(VideoSubmissionError);
    expect(error.outcome).toBe('failed');
    expect(error.message).toContain('HTTP 403');
    expect(error.message).toContain('ModelNotOpen');
    expect(error.message).toContain('模型未开通 [已隐藏密钥]');
    expect(error.message).toContain('request-123');
    expect(error.message).not.toContain('test-only');
    expect(error.message).not.toContain('不展示整包');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
  });

  it.each([408, 500, 502, 504])('HTTP %s 保留结果不确定，HTML不进入页面', async status => {
    fetchMock.mockResolvedValue(new Response('<html>网关内部信息</html>', { status }));
    await expect(submit()).rejects.toMatchObject({ outcome: 'unconfirmed', message: expect.stringContaining(`HTTP ${status}`) });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
  });

  it('网络超时保持不确定，不记录本地任务或重发', async () => {
    fetchMock.mockRejectedValue(new Error('timeout'));
    await expect(submit()).rejects.toMatchObject({ outcome: 'unconfirmed', message: expect.stringContaining('连接中断或超时') });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
  });

  it.each(['{broken', 'null', '{}', '{"id":123}'])('无效的成功响应 %s 不当成明确失败', async body => {
    fetchMock.mockResolvedValue(new Response(body));
    await expect(submit()).rejects.toMatchObject({ outcome: 'unconfirmed' });
    expect(create).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('外部任务已创建而本地保存失败时，保留外部ID用于核对', async () => {
    create.mockRejectedValue(new Error('数据库连接含敏感信息'));
    const error = await submit().catch(error => error);
    expect(error).toMatchObject({ outcome: 'unconfirmed', message: expect.stringContaining('provider-1') });
    expect(error.message).toContain('本地任务记录保存未确认');
    expect(error.message).not.toContain('数据库连接含敏感信息');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('配置的baseUrl带尾斜线时仍使用正确提交地址', async () => {
    const local = new VideoTasksService({ get: (key: string) => ({
      VIDEO_PROVIDER: 'ark', ARK_API_KEY: 'test-only', ARK_BASE_URL: 'https://test.invalid/api/v3/', ARK_VIDEO_MODEL: 'test-model',
    })[key] } as ConfigService, { generationTask: { create } } as unknown as PrismaService, {} as AssetsService);
    await local.create({ prompt: '猫在玩球', ratio: '16:9' });
    expect(fetchMock.mock.calls[0]![0]).toBe('https://test.invalid/api/v3/contents/generations/tasks');
  });
});

// 仅测试读取任务所需的字段；网络、数据库和转存都用替身，不消耗真实额度。
function storedTask() {
  return {
    id: 'task-1', providerTaskId: 'old-provider-task', provider: 'ark',
    status: 'succeeded', prompt: '猫在玩球', ratio: '16:9', duration: 5,
    resolution: '720p', seed: -1, videoUrl: 'https://test.invalid/video.mp4',
    errorMessage: null, asset: { id: 'asset-1' },
  };
}

describe('已保存任务与方舟进度查询分离', () => {
  it('成功且已有资产时直接返回本地结果，不查旧方舟任务或重复保存', async () => {
    findTask.mockResolvedValue(storedTask());
    // 若错误地查询Provider，就会收到与本次线上现象相同的404。
    fetchMock.mockResolvedValue(new Response('ResourceNotFound', { status: 404 }));

    await expect(service.get('task-1')).resolves.toEqual({
      taskId: 'task-1', status: 'succeeded', source: 'real',
      ratio: '16:9', duration: 5, resolution: '720p', seed: -1,
      videoUrl: 'https://test.invalid/video.mp4', assetId: 'asset-1', errorMessage: null,
    });
    expect(findTask).toHaveBeenCalledWith({
      where: { id: 'task-1' }, include: { asset: { select: { id: true } } },
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(saveVideo).not.toHaveBeenCalled();
    expect(updateTask).not.toHaveBeenCalled();
  });

  it('已有成功资产不依赖providerTaskId或方舟密钥', async () => {
    findTask.mockResolvedValue({ ...storedTask(), providerTaskId: null });
    const configGet = vi.fn();
    const localService = new VideoTasksService(
      { get: configGet } as unknown as ConfigService,
      { generationTask: { findUnique: findTask } } as unknown as PrismaService,
      { saveGeneratedVideo: saveVideo } as unknown as AssetsService,
    );

    await expect(localService.get('task-1')).resolves.toMatchObject({ assetId: 'asset-1' });
    expect(configGet).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['failed', 'cancelled'])('%s终态从本地读取，不因外部记录过期变成502', async status => {
    findTask.mockResolvedValue({
      ...storedTask(), status, asset: null, providerTaskId: null,
      videoUrl: null, errorMessage: status === 'failed' ? '生成失败原因' : null,
    });
    await expect(service.get('task-1')).resolves.toMatchObject({
      taskId: 'task-1', status, assetId: null,
      errorMessage: status === 'failed' ? '生成失败原因' : null,
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(saveVideo).not.toHaveBeenCalled();
    expect(updateTask).not.toHaveBeenCalled();
  });

  it.each(['queued', 'running'])('%s仍然查询方舟并同步进度', async status => {
    const task = { ...storedTask(), status, asset: null, videoUrl: null };
    findTask.mockResolvedValue(task);
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ id: task.providerTaskId, status })));
    updateTask.mockResolvedValue(task);

    await expect(service.get('task-1')).resolves.toMatchObject({ status, assetId: null });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://test.invalid/contents/generations/tasks/old-provider-task',
      { headers: { Authorization: 'Bearer test-only' }, signal: expect.any(AbortSignal) },
    );
    expect(updateTask).toHaveBeenCalledWith({
      where: { id: 'task-1' },
      data: { status, videoUrl: null, errorMessage: null },
      include: { asset: { select: { id: true } } },
    });
    expect(saveVideo).not.toHaveBeenCalled();
  });

  it('运行中首次成功时仍然保存视频并返回资产ID', async () => {
    findTask.mockResolvedValue({ ...storedTask(), status: 'running', asset: null, videoUrl: null });
    fetchMock.mockResolvedValue(new Response(JSON.stringify({
      id: 'old-provider-task', status: 'succeeded',
      content: { video_url: 'https://test.invalid/video.mp4' },
    })));
    updateTask.mockResolvedValue({ ...storedTask(), asset: null });
    saveVideo.mockResolvedValue({ id: 'new-asset' });

    await expect(service.get('task-1')).resolves.toMatchObject({ status: 'succeeded', assetId: 'new-asset' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(saveVideo).toHaveBeenCalledExactlyOnceWith({
      generationTaskId: 'task-1', sourceUrl: 'https://test.invalid/video.mp4',
      name: '猫在玩球', ratio: '16:9', duration: 5,
    });
  });

  it('同步时若发现已有资产，不再次下载文件', async () => {
    findTask.mockResolvedValue({ ...storedTask(), status: 'running', asset: null });
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ status: 'succeeded' })));
    updateTask.mockResolvedValue(storedTask());

    await expect(service.get('task-1')).resolves.toMatchObject({ assetId: 'asset-1' });
    expect(saveVideo).not.toHaveBeenCalled();
  });

  it('成功但未转存时复用本地URL保存，不丢失重试保存的机会', async () => {
    findTask.mockResolvedValue({ ...storedTask(), asset: null });
    saveVideo.mockResolvedValue({ id: 'recovered-asset' });

    await expect(service.get('task-1')).resolves.toMatchObject({ status: 'succeeded', assetId: 'recovered-asset' });
    expect(saveVideo).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(updateTask).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('转存失败时保持生成成功，下一次读取仍可重试转存', async () => {
    findTask.mockResolvedValue({ ...storedTask(), asset: null });
    const failure = new Error('临时视频地址已失效');
    saveVideo.mockRejectedValueOnce(failure).mockResolvedValueOnce({ id: 'retry-asset' });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(service.get('task-1')).resolves.toMatchObject({ status: 'succeeded', assetId: null, errorMessage: null });
    expect(log).toHaveBeenCalledWith('永久保存视频失败', failure);
    await expect(service.get('task-1')).resolves.toMatchObject({ status: 'succeeded', assetId: 'retry-asset' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(updateTask).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('成功但无资产也无源URL时明确返回assetId为空，不伪造地址或重新生成', async () => {
    findTask.mockResolvedValue({ ...storedTask(), asset: null, videoUrl: null });
    await expect(service.get('task-1')).resolves.toMatchObject({ status: 'succeeded', assetId: null, videoUrl: null });
    expect(saveVideo).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('运行中查询失败仍报告上游异常，不把本地任务更新为failed', async () => {
    findTask.mockResolvedValue({ ...storedTask(), status: 'running', asset: null });
    fetchMock.mockResolvedValue(new Response('ResourceNotFound', { status: 404 }));
    await expect(service.get('task-1')).rejects.toThrow('查询方舟视频任务失败：404');
    expect(updateTask).not.toHaveBeenCalled();
    expect(saveVideo).not.toHaveBeenCalled();
  });

  it('运行中缺少providerTaskId仍然阻断，不返回假进度', async () => {
    findTask.mockResolvedValue({ ...storedTask(), status: 'queued', providerTaskId: null, asset: null });
    await expect(service.get('task-1')).rejects.toThrow('方舟任务缺少 Provider 任务 ID');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('本地任务不存在时返回本地404，不查询方舟', async () => {
    findTask.mockResolvedValue(null);
    await expect(service.get('missing')).rejects.toThrow('视频任务不存在');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('空任务编号仍然校验', async () => {
    await expect(service.get('')).rejects.toThrow('ID不能为空');
    expect(findTask).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
