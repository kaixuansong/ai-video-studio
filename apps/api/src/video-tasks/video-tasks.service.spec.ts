import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { AssetsService } from '../assets/assets.service.js';
import { VideoTasksService } from './video-tasks.service.js';

vi.mock('../prisma/prisma.service.js', () => ({ PrismaService: class {} }));
vi.mock('../assets/assets.service.js', () => ({ AssetsService: class {} }));

const findUnique = vi.fn();
const create = vi.fn();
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
    ARK_BASE_URL: 'https://test.invalid', ARK_VIDEO_MODEL: 'test-model',
  })[key] };
  service = new VideoTasksService(
    config as ConfigService,
    { creationTurn: { findUnique }, generationTask: { create } } as unknown as PrismaService,
    {} as AssetsService,
  );
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => vi.unstubAllGlobals());

describe('Agent生成描述绑定', () => {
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
