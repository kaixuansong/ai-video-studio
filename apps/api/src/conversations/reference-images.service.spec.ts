import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { AssetsService } from '../assets/assets.service.js';
import { ReferenceImagesService } from './reference-images.service.js';

vi.mock('../prisma/prisma.service.js', () => ({ PrismaService: class {} }));
vi.mock('../assets/assets.service.js', () => ({ AssetsService: class {} }));
const fetchMock = vi.fn();
type ImageState = { turnId: string; status: string; assetId: string | null; errorMessage: string | null };

function fixture() {
  let image: ImageState | null = null;
  const turn = { id: 'turn-1', conversationId: 'c', mode: 'agent', firstFrameAssetId: null as string | null,
    ratio: '16:9', assistantContent: '先生成参考图，再确认视频', executionClaimedAt: null,
    agentDecision: { action: 'prepare_image', intent: 'preview', goalTurnId: 'turn-1', message: '准备首帧', prompt: '小狗追球，镜头缓慢推进', imagePrompt: '一只小狗站在草地上，小球在前方，阳光柔和' } };
  const db = {
    creationTurn: { findFirst: vi.fn(async ({ where }) => where.id ? { ...turn, referenceImage: image } : { id: turn.id }) },
    referenceImage: {
      createMany: vi.fn(async () => {
        if (image) return { count: 0 };
        image = { turnId: turn.id, status: 'processing', assetId: null, errorMessage: null };
        return { count: 1 };
      }),
      update: vi.fn(async ({ data }) => { image = { ...image!, ...data }; return image; }),
    },
  };
  const uploadImage = vi.fn().mockResolvedValue({ id: 'image-a' });
  const readImageDataUrl = vi.fn().mockResolvedValue('data:image/png;base64,b3JpZ2luYWw=');
  const config = { get: (key: string) => ({ ARK_API_KEY: 'test-key', ARK_BASE_URL: 'https://test.invalid/api/v3/' })[key] } as ConfigService;
  const service = new ReferenceImagesService(db as unknown as PrismaService, config, { uploadImage, readImageDataUrl } as unknown as AssetsService);
  return { service, db, turn, uploadImage, readImageDataUrl, config, image: () => image };
}
beforeEach(() => {
  vi.resetAllMocks(); vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockImplementation(async () => new Response(JSON.stringify({ data: [{ b64_json: Buffer.from([255, 216, 255]).toString('base64') }] })));
});
afterEach(() => vi.unstubAllGlobals());

describe('一次一张Seedream视觉提案', () => {
  it.each([['16:9', '2560x1440'], ['9:16', '1440x2560'], ['1:1', '2048x2048']])('比例%s生成%s，图片保存但不创建视频', async (ratio, size) => {
    const f = fixture(); f.turn.ratio = ratio;
    expect(await f.service.create('c', 'turn-1')).toMatchObject({ status: 'succeeded', assetId: 'image-a' });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://test.invalid/api/v3/images/generations');
    expect(JSON.parse(init.body)).toEqual({ model: 'doubao-seedream-4-0-250828', prompt: f.turn.agentDecision.imagePrompt,
      size, stream: false, sequential_image_generation: 'disabled', response_format: 'b64_json', watermark: true });
    expect(f.uploadImage).toHaveBeenCalledWith({ buffer: Buffer.from([255, 216, 255]), size: 3, originalname: 'AI参考首帧.jpg' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('第一次请求未完成时重复POST或另一实例请求，也只有一次付费调用', async () => {
    const f = fixture();
    let finish!: (value: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const first = f.service.create('c', 'turn-1');
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const other = new ReferenceImagesService(f.db as unknown as PrismaService, f.config, {} as AssetsService);
    expect(await other.create('c', 'turn-1')).toMatchObject({ status: 'processing' });
    expect(await other.get('c', 'turn-1')).toMatchObject({ status: 'processing' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    finish(new Response(JSON.stringify({ data: [{ b64_json: '/9j/' }] })));
    await first;
    expect(await other.create('c', 'turn-1')).toMatchObject({ status: 'succeeded' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('先查询均为空的竞态仍由数据库createMany唯一键决定执行权', async () => {
    const f = fixture();
    const results = await Promise.all([f.service.create('c', 'turn-1'), f.service.create('c', 'turn-1')]);
    expect(f.db.referenceImage.createMany).toHaveBeenCalledTimes(2);
    expect(results).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('原图只在图片方案执行时传给Seedream，产物另存，不替换输入引用', async () => {
    const f = fixture();
    f.turn.firstFrameAssetId = 'original-image';
    f.turn.agentDecision.imagePrompt = '把球换成黑白足球，尽量保持小狗和场景不变';
    expect(await f.service.create('c', 'turn-1')).toMatchObject({ status: 'succeeded', assetId: 'image-a' });
    expect(f.readImageDataUrl).toHaveBeenCalledExactlyOnceWith('original-image');
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toMatchObject({
      image: 'data:image/png;base64,b3JpZ2luYWw=', prompt: f.turn.agentDecision.imagePrompt,
    });
    expect(f.turn.firstFrameAssetId).toBe('original-image');
    await f.service.create('c', 'turn-1');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it.each(['mode', 'action', 'latest'])('不满足%s时不占用也不发起生图', async field => {
    const f = fixture();
    f.turn.firstFrameAssetId = 'original-image';
    if (field === 'mode') f.turn.mode = 'video';
    if (field === 'action') f.turn.agentDecision.action = 'prepare_video';
    if (field === 'latest') f.db.creationTurn.findFirst.mockImplementation(async ({ where }) => where.id ? { ...f.turn, referenceImage: null } : { id: 'newer' });
    await expect(f.service.create('c', 'turn-1')).rejects.toThrow();
    expect(f.db.referenceImage.createMany).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(f.readImageDataUrl).not.toHaveBeenCalled();
  });
  it('网络超时记录不确定结果，刷新/重复确认不重发', async () => {
    const f = fixture(); fetchMock.mockRejectedValueOnce(new Error('timeout'));
    expect(await f.service.create('c', 'turn-1')).toMatchObject({ status: 'unconfirmed', assetId: null });
    expect(await f.service.get('c', 'turn-1')).toMatchObject({ status: 'unconfirmed' });
    await f.service.create('c', 'turn-1');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(f.uploadImage).not.toHaveBeenCalled();
  });
  it('HTTP明确拒绝保存failed，不自动降级或重试', async () => {
    const f = fixture(); fetchMock.mockResolvedValueOnce(new Response('quota', { status: 403 }));
    expect(await f.service.create('c', 'turn-1')).toMatchObject({ status: 'failed' });
    await f.service.create('c', 'turn-1');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('404保存具体错误码、原因和请求标识，GET/重复POST只重读，不再请求Provider', async () => {
    const f = fixture();
    const response = new Response(JSON.stringify({ error: {
      code: 'InvalidEndpointOrModel.NotFound', message: 'The model does not exist or you do not have access to it.',
    }, internalDebug: { authorization: 'test-key', prompt: '不应回显的请求参数' } }), {
      status: 404, headers: { 'x-request-id': 'request-404' },
    });
    const readJson = vi.spyOn(response, 'json');
    fetchMock.mockResolvedValueOnce(response);
    const expected = [
      '参考图生成失败（HTTP 404）',
      '错误码：InvalidEndpointOrModel.NotFound',
      '原因：The model does not exist or you do not have access to it.',
      '请求标识：request-404',
    ].join('\n');
    expect(await f.service.create('c', 'turn-1')).toMatchObject({ status: 'failed', assetId: null, errorMessage: expected });
    expect(readJson).toHaveBeenCalledTimes(1);
    expect(await f.service.get('c', 'turn-1')).toMatchObject({ errorMessage: expected });
    expect(await f.service.create('c', 'turn-1')).toMatchObject({ errorMessage: expected });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(f.uploadImage).not.toHaveBeenCalled();
  });
  it('保留响应头中的logid，不把权限限制猜成余额不足', async () => {
    const f = fixture();
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: {
      code: 'InvalidEndpointOrModel.ModelIDAccessDisabled', message: 'Accessing the model via Model ID is not allowed for your account.',
    } }), { status: 404, headers: { 'x-tt-logid': 'log-404' } }));
    const result = await f.service.create('c', 'turn-1');
    expect(result?.errorMessage).toContain('错误码：InvalidEndpointOrModel.ModelIDAccessDisabled');
    expect(result?.errorMessage).toContain('请求标识：log-404');
    expect(result?.errorMessage).not.toContain('额度');
  });
  it('没有请求标识响应头时，仍保留message中已有的Request id', async () => {
    const f = fixture();
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 'InvalidParameter', message: 'Invalid size. Request id: body-request-1' } }), { status: 400 }));
    const result = await f.service.create('c', 'turn-1');
    expect(result?.errorMessage).toContain('原因：Invalid size. Request id: body-request-1');
    expect(result?.errorMessage).not.toContain('请求标识：null');
  });
  it.each(['<html>bad gateway secret-response</html>', '', 'not json', JSON.stringify({ error: { code: 404, message: { secret: 'not-for-ui' } } }), 'null'])(
    '非标准错误响应保留HTTP状态，不回显HTML/原始包，也不误报解析成功：%s', async body => {
      const f = fixture(); fetchMock.mockResolvedValueOnce(new Response(body, { status: 502 }));
      expect(await f.service.create('c', 'turn-1')).toMatchObject({ status: 'failed',
        errorMessage: '参考图生成失败（HTTP 502）\n原因：服务未返回可用的结构化错误原因' });
      expect(f.uploadImage).not.toHaveBeenCalled();
    },
  );
  it('错误文本即使回显当前API Key，也先脱敏再保存', async () => {
    const f = fixture();
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: {
      code: 'AuthenticationError', message: 'Invalid API key test-key; repeated test-key',
    } }), { status: 401 }));
    const result = await f.service.create('c', 'turn-1');
    expect(result?.errorMessage).toContain('Invalid API key [已隐藏密钥]; repeated [已隐藏密钥]');
    expect(JSON.stringify(f.db.referenceImage.update.mock.calls)).not.toContain('test-key');
  });
  it('旧失败记录没有原始详情，保持原值，不为补错误信息而再次调用模型', async () => {
    const f = fixture();
    const oldImage = { turnId: 'turn-1', status: 'failed', assetId: null, errorMessage: '参考图生成失败（404），请检查模型开通、额度和配置' };
    f.db.creationTurn.findFirst.mockResolvedValue({ ...f.turn, referenceImage: oldImage });
    expect(await f.service.create('c', 'turn-1')).toEqual(oldImage);
    expect(await f.service.get('c', 'turn-1')).toEqual(oldImage);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(f.db.referenceImage.update).not.toHaveBeenCalled();
  });
  it.each([{ data: [] }, { data: [{ b64_json: '/9j/' }, { b64_json: '/9j/' }] }, { data: [{ url: 'https://test.invalid/expired.jpg' }] }])('异常返回不伪造成功、不重发也不额外下载URL', async response => {
    const f = fixture(); fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(response)));
    expect(await f.service.create('c', 'turn-1')).toMatchObject({ status: 'unconfirmed' });
    expect(f.uploadImage).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('图片已生成但落盘失败时保留不确定记录，不再调用模型', async () => {
    const f = fixture(); f.uploadImage.mockRejectedValueOnce(new Error('disk full'));
    expect(await f.service.create('c', 'turn-1')).toMatchObject({ status: 'unconfirmed', errorMessage: 'disk full' });
    await f.service.create('c', 'turn-1'); expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('只读历史状态，没有记录也不会生成', async () => {
    const f = fixture(); expect(await f.service.get('c', 'turn-1')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled(); expect(f.db.referenceImage.createMany).not.toHaveBeenCalled();
  });
});
