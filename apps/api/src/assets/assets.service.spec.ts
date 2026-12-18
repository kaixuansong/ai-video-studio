import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, writeFile, unlink, readFile } from 'node:fs/promises';
import { AssetsService } from './assets.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';
vi.mock('../prisma/prisma.service.js', () => ({ PrismaService: class {} }));
vi.mock('node:fs/promises', () => ({
  mkdir: vi.fn(),
  writeFile: vi.fn(),
  unlink: vi.fn(),
  readFile: vi.fn(),
}));
const create = vi.fn();
const findMany = vi.fn();
const findUnique = vi.fn();
const service = new AssetsService({
  asset: { create, findMany, findUnique },
} as unknown as PrismaService);
const mp4 = () => ({
  originalname: '../../猫.mp4',
  size: 12,
  buffer: Buffer.from([0, 0, 0, 12, 102, 116, 121, 112, 105, 115, 111, 109]),
});
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(mkdir).mockResolvedValue(undefined);
  vi.mocked(writeFile).mockResolvedValue();
  vi.mocked(unlink).mockResolvedValue();
  create.mockResolvedValue({ id: 'upload-a' });
});

describe('资产库删除', () => {
  const remove = vi.fn();
  const project = vi.fn();
  const tx = { asset: { findUnique, delete: remove }, editorProject: { findFirst: project } };
  const library = new AssetsService({ $transaction: (work: (db: typeof tx) => unknown) => work(tx) } as unknown as PrismaService);
  const video = { type: 'video', storageKey: 'videos/upload-a.mp4' };
  it('拦截项目引用、创作记录和非法路径', async () => {
    findUnique.mockResolvedValueOnce(video).mockResolvedValueOnce({ ...video, generationTask: { turnId: 't' } })
      .mockResolvedValueOnce({ ...video, storageKey: 'videos/../x.mp4' });
    project.mockResolvedValueOnce({ name: '剪辑A' });
    await expect(library.removeVideo('a')).rejects.toThrow('剪辑A');
    await expect(library.removeVideo('b')).rejects.toThrow('创作记录');
    await expect(library.removeVideo('c')).rejects.toThrow('路径');
    expect(remove).not.toHaveBeenCalled();
    expect(unlink).not.toHaveBeenCalled();
  });
  it('只清理选中且无引用的视频', async () => {
    findUnique.mockResolvedValueOnce(video);
    await expect(library.removeVideo('a')).resolves.toEqual({ id: 'a' });
    expect(remove).toHaveBeenCalledExactlyOnceWith({ where: { id: 'a' } });
    expect(unlink).toHaveBeenCalledOnce();
  });
});

describe('首帧图片资产', () => {
  it.each([
    ['png', Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])],
    ['jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0])],
    ['webp', Buffer.from('RIFF0000WEBP')],
  ])('按签名保存%s，不创建生成任务', async (extension, buffer) => {
    await service.uploadImage({ originalname: '../../首帧.jpg', size: buffer.length, buffer });
    expect(create).toHaveBeenCalledWith({ data: {
      name: '../../首帧.jpg', type: 'image', mimeType: `image/${extension}`,
      storageKey: expect.stringMatching(new RegExp(`^images/upload-[\\w-]+\\.${extension}$`)),
    } });
    expect(writeFile).toHaveBeenCalledWith(expect.any(String), buffer);
  });
  it.each([undefined, { ...mp4(), size: 0 }, { ...mp4(), size: 11 * 1024 * 1024 }, mp4()])(
    '无文件、超限或伪装文件拒绝写入', async file => {
      await expect(service.uploadImage(file)).rejects.toThrow();
      expect(writeFile).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
    },
  );
  it('数据库失败回收本次图片', async () => {
    create.mockRejectedValueOnce(new Error('db unavailable'));
    await expect(service.uploadImage({ originalname: 'a.jpg', size: 3, buffer: Buffer.from([255, 216, 255]) }))
      .rejects.toThrow('db unavailable');
    expect(unlink).toHaveBeenCalledWith(vi.mocked(writeFile).mock.calls[0]![0]);
  });
  it('只读取本地图片资产并编码Data URL，不请求外部地址', async () => {
    findUnique.mockResolvedValue({ type: 'image', mimeType: 'image/png', storageKey: 'images/test.png' });
    vi.mocked(readFile).mockResolvedValue(Buffer.from('image bytes'));
    expect(await service.readImageDataUrl('image-1')).toBe('data:image/png;base64,aW1hZ2UgYnl0ZXM=');
    expect(readFile).toHaveBeenCalledWith(expect.stringContaining('test.png'));
  });
  it.each([null, { type: 'video' }, { type: 'audio' }])('不存在或类型不符时禁止读取', async asset => {
    findUnique.mockResolvedValue(asset);
    await expect(service.readImageDataUrl('bad')).rejects.toThrow('不是图片资产');
    expect(readFile).not.toHaveBeenCalled();
  });
  it('图片文件缺失不能静默降级为文生视频', async () => {
    findUnique.mockResolvedValue({ type: 'image', storageKey: 'images/gone.png', mimeType: 'image/png' });
    vi.mocked(readFile).mockRejectedValueOnce(new Error('ENOENT'));
    await expect(service.readImageDataUrl('gone')).rejects.toThrow('ENOENT');
  });
});
describe('上传素材不依赖生成任务', () => {
  it.each(['小猫玩球.mp4', 'café.mp4', 'video.mp4', '🎬演示.mp4'])('正常文件名不被误转换：%s', async name => {
    await service.uploadVideo({ ...mp4(), originalname: name });
    expect(create.mock.calls[0]![0].data.name).toBe(name);
  });
  it('上传入口先还原中文再截长度，音视频复用同一规则', async () => {
    const name = 'E2E 三轨保存恢复 1793103615558.mp4';
    await service.uploadVideo({ ...mp4(), originalname: Buffer.from(name).toString('latin1') });
    expect(create.mock.calls[0]![0].data.name).toBe(name);
    const audioName = '背景音乐.wav';
    await service.uploadAudio({ originalname: Buffer.from(audioName).toString('latin1'), size: 12, buffer: Buffer.from('RIFF0000WAVE') });
    expect(create.mock.calls[1]![0].data.name).toBe(audioName);
  });
  it('读取旧资产只修正可还原名称，不删除音频、不改写原记录', async () => {
    const brokenName = Buffer.from('三轨保存恢复.mp4').toString('latin1');
    const rows = [{ id: 'v', type: 'video', name: brokenName }, { id: 'a', type: 'audio', name: '音乐.wav' }];
    findMany.mockResolvedValue(rows);
    expect(await service.findAll()).toEqual([
      { id: 'v', type: 'video', name: '三轨保存恢复.mp4' }, rows[1],
    ]);
    expect(rows[0]!.name).toBe(brokenName);
    expect(create).not.toHaveBeenCalled();
    expect(writeFile).not.toHaveBeenCalled();
  });
  it('不完整的历史UTF-8字节保持原值，不用替代字符破坏原名称', async () => {
    const name = Buffer.from([0xe4, 0xb8]).toString('latin1') + '.mp4';
    findMany.mockResolvedValue([{ id: 'v', name }]);
    expect((await service.findAll())[0]!.name).toBe(name);
  });
  it.each([
    ['ID3', 'audio/mpeg', 'mp3'], ['RIFF0000WAVE', 'audio/wav', 'wav'],
  ])('上传音频%s保存为独立资产，复用文件访问，不伪造任务', async (header, mime, ext) => {
    const buffer = Buffer.from(header + 'payload');
    await service.uploadAudio({ originalname: '../../music.wav', size: buffer.length, buffer });
    const data = create.mock.calls[0]![0].data;
    expect(data.type).toBe('audio');
    expect(data.mimeType).toBe(mime);
    expect(data.storageKey).toMatch(new RegExp(`^audio/upload-[\\w-]+\\.${ext}$`));
    expect(data.generationTaskId).toBeUndefined();
    expect(writeFile).toHaveBeenCalledWith(expect.any(String), buffer);
  });
  it('无ID3的MPEG音频帧头也可识别，ADTS头不能冒充MP3', async () => {
    await service.uploadAudio({ originalname: 'a.mp3', size: 4, buffer: Buffer.from([0xff, 0xfb, 0x90, 0x00]) });
    expect(create).toHaveBeenCalledOnce();
    await expect(service.uploadAudio({ originalname: 'bad.mp3', size: 4, buffer: Buffer.from([0xff, 0xf1, 0x50, 0x00]) })).rejects.toThrow('内容无效');
  });
  it.each([undefined, { ...mp4(), size: 0 }, { ...mp4(), size: 21 * 1024 * 1024 }, mp4(),
    { ...mp4(), buffer: Buffer.from('fake.mp3') }])('音频拒绝无效输入，不写文件：%j', async file => {
    await expect(service.uploadAudio(file)).rejects.toThrow();
    expect(writeFile).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });
  it('音频数据库写入失败只清理本次文件', async () => {
    create.mockRejectedValueOnce(new Error('db unavailable'));
    await expect(service.uploadAudio({ originalname: 'a.wav', size: 12, buffer: Buffer.from('RIFF0000WAVE') })).rejects.toThrow('db unavailable');
    expect(unlink).toHaveBeenCalledWith(vi.mocked(writeFile).mock.calls[0]![0]);
  });
  it('使用随机安全文件名，持久化成功后创建无任务资产', async () => {
    expect(await service.uploadVideo(mp4())).toEqual({ id: 'upload-a' });
    const data = create.mock.calls[0]![0].data;
    expect(data.generationTaskId).toBeUndefined();
    expect(data.storageKey).toMatch(/^videos\/upload-[\w-]+\.mp4$/);
    expect(data.mimeType).toBe('video/mp4');
    expect(writeFile).toHaveBeenCalledTimes(1);
  });
  it('WebM也不伪造任务', async () => {
    await service.uploadVideo({
      originalname: 'a.webm',
      size: 4,
      buffer: Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
    });
    expect(create.mock.calls[0]![0].data.mimeType).toBe('video/webm');
  });
  it.each([
    undefined,
    { ...mp4(), size: 0 },
    { ...mp4(), size: 101 * 1024 * 1024 },
    { ...mp4(), buffer: Buffer.from('not an mp4') },
  ])('无效上传不写文件：%j', async (file) => {
    await expect(service.uploadVideo(file)).rejects.toThrow();
    expect(writeFile).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });
  it('数据库失败清理本次写入文件，不保留半份资产', async () => {
    create.mockRejectedValue(new Error('db unavailable'));
    await expect(service.uploadVideo(mp4())).rejects.toThrow('db unavailable');
    expect(unlink).toHaveBeenCalledWith(vi.mocked(writeFile).mock.calls[0]![0]);
  });
});
