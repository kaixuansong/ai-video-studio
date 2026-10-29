import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, writeFile, unlink } from 'node:fs/promises';
import { AssetsService } from './assets.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';
vi.mock('../prisma/prisma.service.js', () => ({ PrismaService: class {} }));
vi.mock('node:fs/promises', () => ({
  mkdir: vi.fn(),
  writeFile: vi.fn(),
  unlink: vi.fn(),
}));
const create = vi.fn();
const findMany = vi.fn();
const service = new AssetsService({
  asset: { create, findMany },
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
