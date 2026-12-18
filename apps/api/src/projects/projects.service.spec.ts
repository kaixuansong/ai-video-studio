import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectsService } from './projects.service.js';
import { parseProjectInput } from './project-snapshot.js';
import type { PrismaService } from '../prisma/prisma.service.js';
vi.mock('../prisma/prisma.service.js', () => ({ PrismaService: class {} }));
const db = {
  $transaction: (work: (tx: unknown) => unknown) => work(db),
  conversation: { deleteMany: vi.fn() },
  creationTurn: { findFirst: vi.fn() },
  editorProject: {
    deleteMany: vi.fn(),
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
  it('删除按项目ID和版本执行，拒绝旧版本和生成中的项目', async () => {
    db.creationTurn.findFirst.mockResolvedValueOnce({ id: 'active' });
    await expect(service.remove('p', 2)).rejects.toThrow('正在生成');
    expect(db.conversation.deleteMany).not.toHaveBeenCalled();
    db.editorProject.deleteMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 1 });
    await expect(service.remove('p', 2)).rejects.toThrow('已更新');
    await expect(service.remove('p', 3)).resolves.toEqual({ id: 'p' });
    expect(db.editorProject.deleteMany).toHaveBeenLastCalledWith({ where: { id: 'p', version: 3 } });
  });
  it.each([0, .35, 1])('原视频片段音量%j在创建/版本保存中完整保留', async volume => {
    const body = input(); const snapshot = { ...body.snapshot, clips: [{ ...body.snapshot.clips[0]!, volume }] };
    await service.create({ ...body, snapshot });
    expect(db.editorProject.create).toHaveBeenCalledWith({ data: { ...body, snapshot } });
    db.editorProject.updateMany.mockResolvedValue({ count: 1 });
    expect(await service.update('p-volume', { ...body, snapshot, version: 1 })).toEqual({ id: 'p-volume', version: 2, ...body, snapshot });
  });
  it.each([-1, 1.01, NaN, Infinity, null, '0.5'])('非法视频原声音量%j在HTTP入口阻断且不写入', async volume => {
    const body = input();
    await expect(service.create({ ...body, snapshot: { ...body.snapshot, clips: [{ ...body.snapshot.clips[0]!, volume }] } })).rejects.toThrow('无效');
    expect(db.editorProject.create).not.toHaveBeenCalled(); expect(db.asset.findUnique).not.toHaveBeenCalled();
  });
  const music = () => ({ assetId: 'music-1', name: '背景音乐', duration: 8, volume: .5 });
  const audioPieces = () => [{ ...music(), id: 'a1', start: 0, sourceStart: 1, sourceEnd: 3 },
    { ...music(), id: 'a2', start: 2, sourceStart: 5, sourceEnd: 8, volume: .2 }];
  it('同一资产分割多段只检查一次，原JSON接口完整保存和返回片段范围与音量', async () => {
    db.asset.findUnique.mockImplementation(async ({ where }) => ({ type: where.id === 'music-1' ? 'audio' : 'video' }));
    const body = { ...input(), snapshot: { ...input().snapshot, audioClips: audioPieces() } };
    await service.create(body);
    expect(db.editorProject.create).toHaveBeenCalledWith({ data: body });
    expect(db.asset.findUnique.mock.calls.map(c => c[0].where.id)).toEqual(['upload-a', 'music-1']);
    db.editorProject.updateMany.mockResolvedValue({ count: 1 });
    expect(await service.update('p1', { ...body, version: 1 })).toEqual({ id: 'p1', version: 2, ...body });
  });
  it('新数组为空时不复活旧音乐，不查询已移除的资产；旧对象仍可读取', async () => {
    const body = { ...input(), snapshot: { ...input().snapshot, audioClips: [], backgroundAudio: music() } };
    await service.create(body);
    expect(db.asset.findUnique).toHaveBeenCalledOnce();
    expect(db.editorProject.create).toHaveBeenCalledWith({ data: { ...body, snapshot: { ...input().snapshot, audioClips: [] } } });
  });
  it.each([null, { type: 'video' }])('片段数组引用音频不存在或类型错误时不写入：%j', async asset => {
    db.asset.findUnique.mockResolvedValueOnce({ type: 'video' }).mockResolvedValueOnce(asset);
    await expect(service.create({ ...input(), snapshot: { ...input().snapshot, audioClips: audioPieces() } })).rejects.toThrow('音频素材不存在');
    expect(db.editorProject.create).not.toHaveBeenCalled();
  });
  it.each(['duplicate', 'overlap', 'asset', 'duration', 'limit', 'missing-range', 'range', 'volume', 'missing-id', 'not-array'])(
    'HTTP音频数组拒绝%s，不写数据库', async kind => {
      const clips: Record<string, unknown>[] = audioPieces();
      if (kind === 'duplicate') clips[1]!.id = 'a1';
      if (kind === 'overlap') clips[1]!.start = 1.99;
      if (kind === 'asset') clips[1]!.assetId = 'another';
      if (kind === 'duration') clips[1]!.duration = 9;
      if (kind === 'limit') clips.push(...Array.from({ length: 99 }, (_, i) => ({ ...clips[0], id: `extra-${i}`, start: 20 + i * 5 })));
      if (kind === 'missing-range') delete clips[0]!.sourceStart;
      if (kind === 'range') clips[0]!.sourceEnd = 9;
      if (kind === 'volume') clips[0]!.volume = 2;
      if (kind === 'missing-id') delete clips[0]!.id;
      await expect(service.create({ ...input(), snapshot: { ...input().snapshot, audioClips: kind === 'not-array' ? {} : clips } })).rejects.toThrow('无效');
      expect(db.editorProject.create).not.toHaveBeenCalled();
    },
  );
  it('音乐跟随原JSON及版本保存；视频集合与音频引用分开验证', async () => {
    db.asset.findUnique.mockImplementation(async ({ where }) => ({ type: where.id === 'music-1' ? 'audio' : 'video' }));
    const body = { ...input(), snapshot: { ...input().snapshot, backgroundAudio: music() } };
    await service.create(body);
    expect(db.asset.findUnique.mock.calls.map(c => c[0].where.id)).toEqual(['upload-a', 'music-1']);
    expect(db.editorProject.create).toHaveBeenCalledWith({ data: body });
    db.editorProject.updateMany.mockResolvedValue({ count: 1 });
    expect(await service.update('p1', { ...body, version: 1 })).toEqual({ id: 'p1', version: 2, ...body });
    const removed = { ...body, snapshot: { ...body.snapshot, backgroundAudio: null } };
    expect(parseProjectInput(removed)).toEqual(removed);
  });
  it.each([null, { type: 'video' }])('音乐引用不存在或类型错误不保存：%j', async asset => {
    db.asset.findUnique.mockResolvedValueOnce({ type: 'video' }).mockResolvedValueOnce(asset);
    await expect(service.create({ ...input(), snapshot: { ...input().snapshot, backgroundAudio: music() } })).rejects.toThrow('音频素材不存在');
    expect(db.editorProject.create).not.toHaveBeenCalled();
  });
  it.each([{ assetId: '' }, { name: '' }, { duration: 0 }, { duration: Infinity }, { duration: 3601 },
    { volume: -1 }, { volume: 1.01 }, { volume: NaN }, { start: -1 }, { start: null }, { start: 720001 },
    { sourceStart: -1 }, { sourceEnd: 9 }, { sourceStart: 8 }, { sourceStart: 5, sourceEnd: 5 }])('HTTP入口拒绝无效音乐参数：%o', patch => {
    expect(() => parseProjectInput({ ...input(), snapshot: { ...input().snapshot, backgroundAudio: { ...music(), ...patch } } })).toThrow('无效');
  });
  it('音频独立的成片位置和源裁剪范围可以保存，旧音乐JSON不被改写', () => {
    const backgroundAudio = { ...music(), start: 10, sourceStart: 2, sourceEnd: 6 };
    expect(parseProjectInput({ ...input(), snapshot: { ...input().snapshot, backgroundAudio } }).snapshot.backgroundAudio).toEqual(backgroundAudio);
    expect(parseProjectInput({ ...input(), snapshot: { ...input().snapshot, backgroundAudio: music() } }).snapshot.backgroundAudio).toEqual(music());
  });
  const subtitle = () => ({ id: 's1', text: '你好', start: 0, end: 3, fontSize: 36, color: '#ffffff' });
  it('保存字幕归一化位置，旧字幕保持兼容，拒绝无效位置', () => {
    const body = { ...input(), snapshot: { ...input().snapshot, subtitles: [{ ...subtitle(), position: { x: .2, y: .3 } }] } };
    expect(parseProjectInput(body).snapshot.subtitles![0]!.position).toEqual({ x: .2, y: .3 });
    for (const position of [{ x: -1, y: 0 }, { x: 0, y: 1.1 }, { x: Infinity, y: 0 }]) {
      expect(() => parseProjectInput({ ...body, snapshot: { ...body.snapshot, subtitles: [{ ...subtitle(), position }] } })).toThrow('无效');
    }
    expect(parseProjectInput({ ...body, snapshot: { ...body.snapshot, subtitles: [subtitle()] } }).snapshot.subtitles![0]).not.toHaveProperty('position');
  });
  it('原项目JSON接口保存并返回字幕，无需新增表或媒体处理任务', async () => {
    const body = { ...input(), snapshot: { ...input().snapshot, subtitles: [subtitle()] } };
    await service.create(body);
    expect(db.editorProject.create).toHaveBeenCalledWith({ data: body });
    db.editorProject.updateMany.mockResolvedValue({ count: 1 });
    expect(await service.update('p1', { ...body, version: 1 })).toEqual({ id: 'p1', version: 2, ...body });
    // 视频删空后也保留字幕，不用片长变化静默删除用户文字。
    expect(parseProjectInput({ ...body, snapshot: { ...body.snapshot, clips: [], selectedClipId: null } }).snapshot.subtitles).toEqual([subtitle()]);
  });
  it.each([
    { id: '' }, { text: '' }, { text: 'x'.repeat(201) }, { start: -1 }, { start: 3 },
    { end: Infinity }, { end: 720001 }, { fontSize: 11 }, { fontSize: 72.5 }, { color: 'red' },
  ])('HTTP入口拒绝无效字幕：%o', async patch => {
    const body = { ...input(), snapshot: { ...input().snapshot, subtitles: [{ ...subtitle(), ...patch }] } };
    await expect(service.create(body)).rejects.toThrow('无效');
    expect(db.editorProject.create).not.toHaveBeenCalled();
  });
  it('拒绝重复字幕ID和超过100条，不修改原工程', () => {
    const body = input();
    expect(() => parseProjectInput({ ...body, snapshot: { ...body.snapshot, subtitles: [subtitle(), subtitle()] } })).toThrow('无效');
    expect(() => parseProjectInput({ ...body, snapshot: { ...body.snapshot, subtitles: Array.from({ length: 101 }, (_, i) => ({ ...subtitle(), id: `s${i}` })) } })).toThrow('无效');
  });
  it('删除全部片段后保留素材集合，原接口能保存，不把工程清空等同删除资产', async () => {
    const body = { name: '删空工程', snapshot: { assetId: 'upload-a', assets: [{ id: 'upload-a', name: 'A', duration: 5 }], clips: [], selectedClipId: null } };
    await service.create(body);
    expect(db.editorProject.create).toHaveBeenCalledWith({ data: body });
    db.editorProject.updateMany.mockResolvedValue({ count: 1 });
    expect(await service.update('empty', { ...body, version: 1 })).toEqual({ id: 'empty', version: 2, ...body });
    expect(db.asset.findUnique).toHaveBeenCalledWith({ where: { id: 'upload-a' } });
    expect(() => parseProjectInput({ ...body, snapshot: { ...body.snapshot, selectedClipId: 'deleted' } })).toThrow('无效');
  });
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
