import { describe, expect, it, vi } from 'vitest';
import { EditorGenerationsService } from './editor-generations.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { VideoTasksService } from '../video-tasks/video-tasks.service.js';
vi.mock('../prisma/prisma.service.js', () => ({ PrismaService: class {} }));

function setup() {
  const turn = { id: 'g1', conversationId: 'c1', generationPrompt: '小狗追球', ratio: '16:9',
    firstFrameAssetId: null, executionClaimedAt: null, executionError: null, generationTasks: [] };
  const prisma = {
    conversation: { upsert: vi.fn().mockResolvedValue({ id: 'c1' }) },
    creationTurn: { create: vi.fn().mockResolvedValue(turn), findMany: vi.fn().mockResolvedValue([turn]),
      findFirst: vi.fn().mockResolvedValue(turn), updateMany: vi.fn().mockResolvedValue({ count: 1 }), update: vi.fn() },
    editorProject: { findUnique: vi.fn().mockResolvedValue({ id: 'p1' }) },
  };
  const videos = { create: vi.fn().mockResolvedValue({ taskId: 't1', status: 'queued' }) };
  const service = new EditorGenerationsService(prisma as unknown as PrismaService, videos as unknown as VideoTasksService);
  return { prisma, videos, service };
}
describe('项目内生成片段', () => {
  it('指定成功来源按项目读取，冻结真实方案到新记录，旧结果不覆盖也不自动生成', async () => {
    const { service, prisma, videos } = setup();
    prisma.creationTurn.findFirst.mockResolvedValueOnce({ id: 'old-generation', firstFrameAssetId: 'image-a', generationTasks: [
      { id: 'old-task', prompt: '小狗在草地追球，写实风格', ratio: '9:16', asset: { id: 'old-video', type: 'video' } },
    ] });
    const reference = await service.readSource('p1', 'old-generation');
    expect(reference).toEqual({ sourceTurnId: 'old-generation', sourceTaskId: 'old-task',
      prompt: '小狗在草地追球，写实风格', ratio: '9:16', firstFrameAssetId: 'image-a' });
    expect(prisma.creationTurn.findFirst.mock.calls[0][0].where).toEqual({ id: 'old-generation', conversation: { editorProjectId: 'p1' } });
    expect(prisma.creationTurn.findFirst.mock.calls[0][0].select.generationTasks.where).toEqual({ kind: 'video', status: 'succeeded' });
    const proposal = { kind: 'generate_video' as const, prompt: '动画小狗在草地慢跑追球', ratio: '9:16' as const,
      message: '等待确认', call: { id: 'new-call', type: 'function' as const, function: { name: 'generate_video', arguments: '{}' } } };
    await service.prepare('p1', '改成动画慢跑', proposal, reference, 'image-a');
    expect(prisma.creationTurn.create).toHaveBeenCalledWith({ data: expect.objectContaining({ videoReference: reference, generationPrompt: proposal.prompt, firstFrameAssetId: 'image-a' }) });
    expect(prisma.creationTurn.update).not.toHaveBeenCalled();
    expect(videos.create).not.toHaveBeenCalled();
    prisma.creationTurn.findFirst.mockResolvedValueOnce(null);
    await expect(service.readSource('other-project', 'old-generation')).rejects.toThrow('本项目');
    prisma.creationTurn.findFirst.mockResolvedValueOnce({ id: 'old-generation', firstFrameAssetId: null, generationTasks: [] });
    await expect(service.readSource('p1', 'old-generation')).rejects.toThrow('已保存成功');
  });
  it('准备和恢复只保存/读取建议，不创建视频；结果按项目隔离', async () => {
    const { service, prisma, videos } = setup();
    const proposal = { kind: 'generate_video' as const, prompt: '小狗追球', ratio: '16:9' as const, message: '等待确认',
      call: { id: 'call1', type: 'function' as const, function: { name: 'generate_video', arguments: '{}' } } };
    expect(await service.prepare('p1', '生成结尾', proposal, null, 'image-a')).toBe('g1');
    expect(prisma.conversation.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { editorProjectId: 'p1' } }));
    expect(prisma.creationTurn.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      generationPrompt: '小狗追球', firstFrameAssetId: 'image-a', agentDecision: { kind: 'editor_generation', call: proposal.call },
    }) });
    prisma.creationTurn.findMany.mockResolvedValueOnce([{ id: 'g1', firstFrameAssetId: 'image-a', generationTasks: [] }]);
    expect((await service.list('p1'))[0].firstFrameAssetId).toBe('image-a');
    expect(prisma.creationTurn.findMany.mock.calls[0][0].where).toEqual({ conversation: { editorProjectId: 'p1' } });
    expect(videos.create).not.toHaveBeenCalled();
  });
  it('确认只消费一次数据库占用，使用已保存参数；不能跨项目提交', async () => {
    const { service, prisma, videos } = setup();
    prisma.creationTurn.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    await Promise.all([service.submit('p1', 'g1', { consent: 'single_video_5s' }), service.submit('p1', 'g1', { consent: 'single_video_5s' })]);
    expect(videos.create).toHaveBeenCalledExactlyOnceWith({ turnId: 'g1', prompt: '小狗追球', ratio: '16:9' }, { agentExecution: true });
    expect(prisma.creationTurn.findFirst.mock.calls[0][0].where).toEqual({ id: 'g1', conversation: { editorProjectId: 'p1' } });
    prisma.creationTurn.findFirst.mockResolvedValueOnce(null);
    await expect(service.submit('other', 'g1', { consent: 'single_video_5s' })).rejects.toThrow('本项目');
    expect(videos.create).toHaveBeenCalledTimes(1);
  });
  it('提交失败保留占用，不自动重试；缺少确认不执行', async () => {
    const { service, prisma, videos } = setup();
    videos.create.mockRejectedValueOnce(new Error('网络中断'));
    await expect(service.submit('p1', 'g1', {})).rejects.toThrow('明确确认');
    await service.submit('p1', 'g1', { consent: 'single_video_5s' });
    expect(prisma.creationTurn.update).toHaveBeenCalledWith({ where: { id: 'g1' }, data: { executionError: expect.stringContaining('待确认') } });
    expect(prisma.creationTurn.updateMany.mock.calls[0][0].data.executionClaimedAt).toBeInstanceOf(Date);
    expect(videos.create).toHaveBeenCalledTimes(1);
  });
});
