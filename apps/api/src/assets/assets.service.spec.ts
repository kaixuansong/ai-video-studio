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
const service = new AssetsService({
  asset: { create },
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
