import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectsService } from './projects.service.js';
import { parseProjectInput } from './project-snapshot.js';
import type { PrismaService } from '../prisma/prisma.service.js';
vi.mock('../prisma/prisma.service.js', () => ({ PrismaService: class {} }));
const db = {
  editorProject: {
    create: vi.fn(),
    findUnique: vi.fn(),
    findMany: vi.fn(),
    updateMany: vi.fn(),
  },
  asset: { findUnique: vi.fn() },
};
const input = () => ({
  name: '小狗短片',
  snapshot: {
    assetId: 'upload-a',
    clips: [
      { id: 'clip-a', assetId: 'upload-a', sourceStart: 1, sourceEnd: 4 },
    ],
    selectedClipId: 'clip-a',
  },
});
const service = new ProjectsService(db as unknown as PrismaService);
beforeEach(() => {
  vi.resetAllMocks();
  db.asset.findUnique.mockResolvedValue({
    id: 'upload-a',
    type: 'video',
    generationTaskId: null,
  });
});

describe('独立编辑项目', () => {
  const multi = () => ({ ...input(), snapshot: { ...input().snapshot, assets: [
    { id: 'upload-a', name: 'A', duration: 5 }, { id: 'upload-b', name: 'B', duration: 8 },
  ], clips: [...input().snapshot.clips, { id: 'clip-b', assetId: 'upload-b', sourceStart: 2, sourceEnd: 8 }] } });
  it('多素材项目检查集合中的每份资产，保存各自的片段引用', async () => {
    await service.create(multi());
    expect(db.asset.findUnique.mock.calls.map(c => c[0].where.id)).toEqual(['upload-a', 'upload-b']);
    expect(db.editorProject.create).toHaveBeenCalledWith({ data: multi() });
  });
  it('第二份资产不存在也不能写入半份项目', async () => {
    db.asset.findUnique.mockResolvedValueOnce({ type: 'video' }).mockResolvedValueOnce(null);
    await expect(service.create(multi())).rejects.toThrow('素材不存在');
    expect(db.editorProject.create).not.toHaveBeenCalled();
  });
  it.each(['duplicate', 'missing', 'range', 'root', 'limit'])(
    '拒绝无效多素材快照：%s', kind => {
      const body = multi();
      if (kind === 'duplicate') body.snapshot.assets.push(body.snapshot.assets[0]!);
      if (kind === 'missing') body.snapshot.clips[1]!.assetId = 'unknown';
      if (kind === 'range') body.snapshot.clips[1]!.sourceEnd = 9;
      if (kind === 'root') body.snapshot.assetId = 'upload-b';
      if (kind === 'limit') body.snapshot.assets = Array.from({ length: 11 }, (_, i) => ({ id: `a${i}`, name: 'A', duration: 8 }));
      expect(() => parseProjectInput(body)).toThrow('无效');
    },
  );
  it('空项目不要求素材或生成任务', async () => {
    const body = {
      name: '空项目',
      snapshot: { assetId: null, clips: [], selectedClipId: null },
    };
    await service.create(body);
    expect(db.asset.findUnique).not.toHaveBeenCalled();
    expect(db.editorProject.create).toHaveBeenCalledWith({ data: body });
  });
  it('上传资产也可保存，保留范围和顺序，不查询生成任务', async () => {
    await service.create(input());
    expect(db.editorProject.create).toHaveBeenCalledWith({ data: input() });
    expect(db.asset.findUnique).toHaveBeenCalledWith({
      where: { id: 'upload-a' },
    });
  });
  it('不同项目按各自ID恢复，不根据源任务或视频覆盖', async () => {
    db.editorProject.findUnique
      .mockResolvedValueOnce({ id: 'a', snapshot: input().snapshot })
      .mockResolvedValueOnce({
        id: 'b',
        snapshot: { ...input().snapshot, clips: [] },
      });
    expect(await service.findOne('a')).toHaveProperty('id', 'a');
    expect(await service.findOne('b')).toHaveProperty('id', 'b');
    expect(
      db.editorProject.findUnique.mock.calls.map((c) => c[0].where.id),
    ).toEqual(['a', 'b']);
  });
  it('保存原子比较版本，回执只确认本次提交', async () => {
    db.editorProject.updateMany.mockResolvedValue({ count: 1 });
    expect(
      await service.update('project-a', { ...input(), version: 2 }),
    ).toEqual({ id: 'project-a', ...input(), version: 3 });
    expect(db.editorProject.updateMany).toHaveBeenCalledWith({
      where: { id: 'project-a', version: 2 },
      data: { ...input(), version: { increment: 1 } },
    });
    expect(db.editorProject.findUnique).not.toHaveBeenCalled();
  });
  it('旧版本不能覆盖新保存，不自动重试', async () => {
    db.editorProject.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      service.update('a', { ...input(), version: 1 }),
    ).rejects.toThrow('已被更新');
    expect(db.editorProject.updateMany).toHaveBeenCalledTimes(1);
  });
  it.each([null, { type: 'audio' }])(
    '素材不存在或类型错误不写项目：%j',
    async (asset) => {
      db.asset.findUnique.mockResolvedValue(asset);
      await expect(service.create(input())).rejects.toThrow('素材不存在');
      expect(db.editorProject.create).not.toHaveBeenCalled();
    },
  );
  it('找不到项目返回明确错误', async () => {
    await expect(service.findOne('missing')).rejects.toThrow('不存在');
  });
  it.each([
    null,
    {},
    { ...input(), name: '' },
    { ...input(), name: 'x'.repeat(81) },
    {
      ...input(),
      snapshot: { ...input().snapshot, selectedClipId: 'missing' },
    },
    {
      ...input(),
      snapshot: {
        ...input().snapshot,
        clips: [...input().snapshot.clips, ...input().snapshot.clips],
      },
    },
    { ...input(), snapshot: { ...input().snapshot, assetId: 'other' } },
    {
      ...input(),
      snapshot: {
        ...input().snapshot,
        clips: [{ ...input().snapshot.clips[0], sourceStart: -1 }],
      },
    },
    {
      ...input(),
      snapshot: {
        ...input().snapshot,
        clips: [{ ...input().snapshot.clips[0], sourceEnd: Infinity }],
      },
    },
    {
      ...input(),
      snapshot: {
        ...input().snapshot,
        clips: [{ ...input().snapshot.clips[0], sourceEnd: 1 }],
      },
    },
  ])('拒绝无效快照：%j', (body) => {
    expect(() => parseProjectInput(body)).toThrow('无效');
  });
});
