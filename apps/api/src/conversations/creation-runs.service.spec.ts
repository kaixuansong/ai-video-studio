import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import type { VideoUnderstandingService } from '../video-tasks/video-understanding.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { ReferenceImagesService } from './reference-images.service.js';
import type { VideoTasksService } from '../video-tasks/video-tasks.service.js';
import { CreationRunsService } from './creation-runs.service.js';
import { requestAgentModel } from './agent-model.js';
import { RUN_POLICY, type ImageReplyRecord } from './creation-run-state.js';
import type { AgentToolRecord } from './agent-tools.js';
import { textEventStore } from '../../test/text-event-store.js';
import type { CreationTextStreams } from './creation-text-streams.js';
import { Prisma } from '../generated/prisma/client.js';
import { conversationRequests } from './conversation-execution.js';
import { getCreationContextBudget } from './model-context.js';
import { BadRequestException } from '@nestjs/common';
import { VideoSubmissionError } from '../video-tasks/video-submission-error.js';

vi.mock('./agent-model.js', () => ({ requestAgentModel: vi.fn() }));
vi.mock('./model-context.js', async importOriginal => ({ ...await importOriginal<typeof import('./model-context.js')>(), getCreationContextBudget: vi.fn() }));
vi.mock('../prisma/prisma.service.js', () => ({ PrismaService: class {} }));
vi.mock('../video-tasks/video-tasks.service.js', () => ({ VideoTasksService: class {} }));
vi.mock('./reference-images.service.js', () => ({ ReferenceImagesService: class {}, REFERENCE_IMAGE_SELECT: {} }));

const services: CreationRunsService[] = [];
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getCreationContextBudget).mockReturnValue({ totalTokens: 20000, outputTokens: 4096,
    historyTokens: 8192, recentTokens: 4096, historyBudgetSource: 'aider-history-v1' });
  vi.mocked(requestAgentModel).mockResolvedValue({ content: '视频已生成并保存，使用了本次确认的参考图。', call: null });
});
afterEach(() => { services.forEach(service => service.onModuleDestroy()); services.length = 0; });
function response(name: 'prepare_image' | 'generate_video' | 'prepare_video', id: string = name) {
  return { content: '', call: { id, type: 'function' as const, function: { name: name === 'prepare_image' ? 'generate_image' : name, arguments: JSON.stringify({
    goalTurnId: 't', message: name === 'prepare_image' ? '准备足球首帧' : '小狗追足球', prompt: '小狗追足球，镜头推进',
    ...(name === 'prepare_image' ? { imagePrompt: '将球换成足球，尽量保留场景和小狗' } : {}),
  }) } } };
}
function fixture(historyTokens?: string) {
  const textStore = textEventStore();
  const run = { turnId: 't', status: 'queued', policy: RUN_POLICY, steps: [] as unknown[], decisionCount: 0,
    stopRequested: false, message: null as string | null, createdAt: new Date(), updatedAt: new Date() };
  const turn = { id: 't', conversationId: 'c', prompt: '生成小狗追足球视频，参考图由你准备', ratio: '16:9',
    firstFrameAssetId: 'original' as string | null, videoReference: null as Prisma.JsonObject | null, assistantContent: null, generationPrompt: null,
    executionClaimedAt: null as Date | null, createdAt: new Date() };
  const storedTurn = { ...turn, agentDecision: null as AgentToolRecord | null };
  let image: { turnId: string; status: string; assetId: string | null; errorMessage: string | null } | null = null;
  const tasks: { id: string; status: string; duration: number; createdAt: Date; asset: { id: string } | null }[] = [];
  const snapshot = () => structuredClone({ ...run, turn: { ...storedTurn, generationTasks: tasks } });
  const db = {
    conversation: {
      findUniqueOrThrow: vi.fn(async () => ({ contextSummary: null as string | null, summaryThroughTurnId: null as string | null,
        summaryVersion: 0, updatedAt: new Date() })),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    creationRun: {
      findUnique: vi.fn(async () => snapshot()), findUniqueOrThrow: vi.fn(async () => snapshot()),
      findMany: vi.fn(async () => [snapshot()]),
      update: vi.fn(async ({ data }) => { Object.assign(run, structuredClone(data)); return snapshot(); }),
      updateMany: vi.fn(async ({ where, data }) => {
        if (where.status && where.status !== run.status || where.stopRequested === false && run.stopRequested) return { count: 0 };
        if (where.decisionCount !== undefined && where.decisionCount !== run.decisionCount ||
            where.steps && JSON.stringify(where.steps.equals) !== JSON.stringify(run.steps)) return { count: 0 };
        Object.assign(run, structuredClone(data)); return { count: 1 };
      }),
    },
    creationTurn: {
      findUniqueOrThrow: vi.fn(async () => structuredClone(storedTurn)),
      findMany: vi.fn(async (_query: unknown): Promise<unknown[]> => [structuredClone(storedTurn)]),
      findFirst: vi.fn(async (query: unknown): Promise<unknown> => {
        const { where } = query as { where: { id?: string | { notIn: string[] } } };
        if (typeof where.id === 'object') return null;
        return structuredClone({ ...storedTurn, run, referenceImage: image, generationTasks: tasks });
      }),
      update: vi.fn(async ({ data }) => { Object.assign(storedTurn, structuredClone(data)); return storedTurn; }),
      updateMany: vi.fn(async ({ where, data }) => {
        const expected = where.agentDecision?.equals === Prisma.DbNull ? null : where.agentDecision?.equals;
        if (where.executionClaimedAt === null && storedTurn.executionClaimedAt ||
            where.agentDecision && JSON.stringify(expected) !== JSON.stringify(storedTurn.agentDecision)) return { count: 0 };
        Object.assign(storedTurn, structuredClone(data)); return { count: 1 };
      }),
    },
    asset: { findUnique: vi.fn(async (): Promise<{ id: string } | null> => ({ id: 'video-asset' })) },
  };
  const images = { create: vi.fn(async () => {
    image = { turnId: 't', status: 'succeeded', assetId: 'new-image', errorMessage: null }; return image;
  }) };
  const videos = {
    create: vi.fn(async () => { tasks.push({ id: 'video-task', status: 'queued', duration: 5, createdAt: new Date(), asset: null }); return { taskId: 'video-task', status: 'queued' }; }),
    get: vi.fn(async (): Promise<{ status: string; errorMessage: string | null }> => { tasks[0]!.status = 'succeeded'; tasks[0]!.asset = { id: 'video-asset' }; return { status: 'succeeded', errorMessage: null }; }),
  };
  const config = { get: (key: string) => ({ ARK_API_KEY: 'test', ARK_BASE_URL: 'https://test.invalid',
    ARK_AGENT_MODEL: 'test-model', ARK_AGENT_HISTORY_TOKENS: historyTokens })[key] };
  const videoUnderstanding = { listSources: vi.fn().mockResolvedValue([]), getSourceVideoContext: vi.fn(), executeTool: vi.fn(), executeImageTool: vi.fn(), analyze: vi.fn() };
  const service = new CreationRunsService({ ...db, $transaction: async (work: (tx: typeof db) => Promise<unknown>) => work(db) } as unknown as PrismaService, config as ConfigService,
    images as unknown as ReferenceImagesService, videos as unknown as VideoTasksService,
    videoUnderstanding as unknown as VideoUnderstandingService, textStore as unknown as CreationTextStreams);
  services.push(service);
  return { run, turn: storedTurn, db, images, videos, service, tasks, videoUnderstanding, textStore };
}

it.each([
  [new VideoSubmissionError('failed', 'HTTP 403：模型未开通，请检查模型权限。'), 'failed'],
  [new VideoSubmissionError('unconfirmed', '连接超时，结果待确认。'), 'unconfirmed'],
  [new BadRequestException('参考图尚未就绪，不能生成视频'), 'failed'],
  [new Error('数据库密码不应回显'), 'unconfirmed'],
] as const)('视频提交异常 %s 保留正确状态，读取和重新启动均不重发', async (error, status) => {
  const f = fixture();
  vi.mocked(requestAgentModel).mockResolvedValueOnce(response('generate_video'));
  f.videos.create.mockRejectedValueOnce(error);
  f.service.start('t');
  await vi.waitFor(() => expect(f.run.status).toBe(status));
  const expected = error instanceof Error && !(error instanceof VideoSubmissionError) && !(error instanceof BadRequestException)
    ? '视频提交或状态保存异常，结果待确认，不会自动重发。' : error.message;
  expect(f.run.message).toBe(expected);
  expect(f.run.steps[0]).toMatchObject({ status, error: expected });
  expect(f.turn.executionClaimedAt).toBeInstanceOf(Date);
  expect(f.videos.create).toHaveBeenCalledTimes(1);
  expect((await f.service.snapshot('c', 't')).run.message).toBe(expected);
  f.service.start('t');
  await vi.waitFor(() => expect(f.db.creationRun.updateMany.mock.calls.length).toBeGreaterThan(1));
  expect(f.videos.create).toHaveBeenCalledTimes(1);
});

it('创作不再提供视频检索工具，旧检索记录不作为本轮工具结果回放', async () => {
  const f = fixture();
  f.videoUnderstanding.listSources.mockResolvedValue([{ taskId: 'recent', assetId: 'recent-asset' }]);
  f.turn.agentDecision = { videoSearch: { call: { id: 'old-search' }, matches: [] } } as unknown as AgentToolRecord;
  vi.mocked(requestAgentModel).mockResolvedValueOnce(response('prepare_video'));
  f.service.start('t');
  await vi.waitFor(() => expect(f.run.status).toBe('needs_input'));
  const [, messages, , , tools] = vi.mocked(requestAgentModel).mock.calls[0]!;
  expect(tools!.some(tool => tool.function.name === 'find_video')).toBe(false);
  expect(tools!.some(tool => tool.function.name === 'understand_video')).toBe(true);
  expect(messages.some(message => message.tool_call_id === 'old-search')).toBe(false);
  expect(f.run.decisionCount).toBe(1);
  const snapshot = await f.service.snapshot('c', 't');
  expect(snapshot.run).not.toHaveProperty('videoSearch');
  expect(f.images.create).not.toHaveBeenCalled(); expect(f.videos.create).not.toHaveBeenCalled();
});

it('引用旧视频的观察固定进入本轮上下文，来源超出前20条仍可理解', async () => {
  const f = fixture();
  f.turn.videoReference = { sourceTaskId: 'old-task', sourceTurnId: 'old-turn', prompt: '原拿铁方案', ratio: '16:9', firstFrameAssetId: null };
  const sourceVideoContext = { taskId: 'old-task', source: { sourceTurnId: 'old-turn', assetId: 'old-asset', name: '拿铁视频' },
    observations: [{ turnId: 'review-turn', mode: 'describe', source: 'result_review', question: '结尾画面是什么？', content: '结尾手握杯柄。' }] };
  f.videoUnderstanding.getSourceVideoContext.mockResolvedValue(sourceVideoContext);
  f.db.creationTurn.findMany.mockResolvedValue([{ id: 'recent', prompt: '旧讨论', assistantContent: '旧方案', agentDecision: null }]);
  vi.mocked(requestAgentModel).mockResolvedValueOnce(response('prepare_video'));
  f.service.start('t');
  await vi.waitFor(() => expect(f.run.status).toBe('needs_input'));
  const messages = vi.mocked(requestAgentModel).mock.calls[0]![1];
  const facts = messages.filter(m => m.role === 'user').map(m => JSON.parse(m.content!));
  expect(facts.find(item => item.sourceVideoContext)?.sourceVideoContext).toEqual(sourceVideoContext);
  expect(facts.find(item => item.videoSources)?.videoSources).toContainEqual({ taskId: 'old-task', ...sourceVideoContext.source });
  expect(f.turn.agentDecision?.contextUsage?.omittedHistoryTurns).toBe(0);
  expect(f.videoUnderstanding.getSourceVideoContext).toHaveBeenCalledExactlyOnceWith('c', 'old-task');
  const snapshot = await f.service.snapshot('c', 't');
  expect(snapshot.run.sourceVideoContext).toEqual(sourceVideoContext);
  expect(f.videoUnderstanding.getSourceVideoContext).toHaveBeenCalledOnce();
  expect(f.run.decisionCount).toBe(1); expect(f.videoUnderstanding.analyze).not.toHaveBeenCalled();
  expect(f.images.create).not.toHaveBeenCalled(); expect(f.videos.create).not.toHaveBeenCalled();
});

it('采用新图恢复时使用已保存的引用观察，不重新查询，也不把旧视频当新图观察', async () => {
  const f = fixture();
  f.turn.videoReference = { sourceTaskId: 'old-task', sourceTurnId: 'old-turn' };
  const sourceVideoContext = { taskId: 'old-task', source: { sourceTurnId: 'old-turn', assetId: 'old-asset', name: '旧拿铁' },
    observations: [{ turnId: 'old-observation', mode: 'describe', content: '旧视频是透明杯' }] };
  f.turn.agentDecision = { sourceVideoContext } as unknown as AgentToolRecord;
  f.run.steps = [{ call: response('prepare_image').call, action: 'prepare_image', text: '新图', status: 'succeeded', assetId: 'new-image', approvedAt: new Date().toISOString() }];
  vi.mocked(requestAgentModel).mockResolvedValueOnce(response('prepare_video'));
  f.service.start('t');
  await vi.waitFor(() => expect(f.run.status).toBe('needs_input'));
  const messages = vi.mocked(requestAgentModel).mock.calls[0]![1];
  const facts = messages.filter(m => m.role === 'user').map(m => JSON.parse(m.content!));
  expect(facts.find(item => item.currentImageAssetId)?.currentImageAssetId).toBe('new-image');
  expect(facts.find(item => item.sourceVideoContext)?.sourceVideoContext.source.assetId).toBe('old-asset');
  expect(messages[0]!.content).toContain('不代表已看过当前首帧或新生成视频');
  expect(f.videoUnderstanding.getSourceVideoContext).not.toHaveBeenCalled();
  expect(f.images.create).not.toHaveBeenCalled(); expect(f.videos.create).not.toHaveBeenCalled();
});

it('已保存摘要和近期原文进入上下文，工具不再携带taskUpdate', async () => {
  const f = fixture();
  f.turn.prompt = '杯子改成白色陶瓷杯，其他不变，先给方案';
  f.db.conversation.findUniqueOrThrow.mockResolvedValueOnce({ contextSummary: '新品拿铁生活感视频，不要硬广告。',
    summaryThroughTurnId: 'old', summaryVersion: 1, updatedAt: new Date() });
  f.db.creationTurn.findFirst.mockResolvedValueOnce({ id: 'old', createdAt: new Date(0) });
  vi.mocked(requestAgentModel).mockResolvedValueOnce(response('prepare_video'));
  f.service.start('t');
  await vi.waitFor(() => expect(f.run.status).toBe('needs_input'));
  const input = vi.mocked(requestAgentModel).mock.calls[0]![1];
  expect(input[1]!.content).toContain('不要硬广告');
  expect(f.turn.agentDecision).not.toHaveProperty('taskBrief');
  const tools = vi.mocked(requestAgentModel).mock.calls[0]![4]!;
  expect(JSON.stringify(tools)).not.toContain('taskUpdate');
  expect((await f.service.snapshot('c', 't')).run).not.toHaveProperty('taskBrief');
  expect(requestAgentModel).toHaveBeenCalledTimes(1);
  expect(f.run.decisionCount).toBe(1);
  expect(f.images.create).not.toHaveBeenCalled(); expect(f.videos.create).not.toHaveBeenCalled();
});

it('超预算先更新摘要，再用摘要和近期原文决策，摘要不占创作决策次数', async () => {
  const f = fixture();
  f.db.creationTurn.findMany.mockResolvedValueOnce([f.turn,
    { ...f.turn, id: 'recent', prompt: '近期描述'.repeat(100), assistantContent: null },
    { ...f.turn, id: 'old', prompt: '更早描述'.repeat(6000), assistantContent: null },
  ]);
  vi.mocked(requestAgentModel).mockResolvedValueOnce({ content: '较早讨论了小狗的外观，用户希望自然风格。', call: null })
    .mockResolvedValueOnce(response('prepare_video'));
  f.service.start('t');
  await vi.waitFor(() => expect(f.run.status).toBe('needs_input'));
  expect(f.turn.agentDecision?.contextUsage).toMatchObject({ selectedHistoryTurnIds: ['recent'], omittedHistoryTurns: 0,
    reservedOutputTokens: 4096, estimator: 'deepseek-char-estimate-v1' });
  const call = vi.mocked(requestAgentModel).mock.calls[1]!;
  expect(call[5]).toBe(4096);
  expect(call[1].some(message => message.content?.includes('更早描述'))).toBe(false);
  expect(call[1].filter(message => message.role === 'user' && message.content?.includes(f.turn.prompt))).toHaveLength(1);
  expect(call[1][1]!.content).toContain('用户希望自然风格');
  expect(f.db.conversation.updateMany).toHaveBeenCalledOnce();
  expect(f.run.decisionCount).toBe(1);
  expect(requestAgentModel).toHaveBeenCalledTimes(2);
  expect(f.videos.create).not.toHaveBeenCalled();
});

it('必要上下文超限在请求模型前停止，不消耗决策次数或生成视频', async () => {
  const f = fixture(); f.turn.prompt = '很长的任务'.repeat(20_000);
  f.service.start('t');
  await vi.waitFor(() => expect(f.run.status).toBe('failed'));
  expect(f.run.message).toContain('无法在预算内完整保留');
  expect(f.run.decisionCount).toBe(0);
  expect(requestAgentModel).not.toHaveBeenCalled(); expect(f.videos.create).not.toHaveBeenCalled();
});

it('模型返回真实usage时随决策记录，和请求前估算值分开保存', async () => {
  const f = fixture();
  vi.mocked(requestAgentModel).mockResolvedValueOnce({ ...response('prepare_video'),
    usage: { promptTokens: 2345, completionTokens: 120, totalTokens: 2465 } });
  f.service.start('t');
  await vi.waitFor(() => expect(f.run.status).toBe('needs_input'));
  expect(f.turn.agentDecision?.contextUsage).toMatchObject({ actualInputTokens: 2345,
    estimator: 'deepseek-char-estimate-v1', reservedOutputTokens: 4096,
    historyBudgetTokens: 8192, recentHistoryTargetTokens: 4096, historyBudgetSource: 'aider-history-v1', historyBudgetExceeded: false });
  expect(f.turn.agentDecision?.contextUsage?.estimatedInputTokens).toBeTypeOf('number');
});

it('部署配置传入预算策略，来源和历史占用随正式决策保存', async () => {
  const f = fixture('16384');
  vi.mocked(getCreationContextBudget).mockReturnValueOnce({ totalTokens: 1048576, outputTokens: 4096,
    historyTokens: 16384, recentTokens: 8192, historyBudgetSource: 'configured' });
  vi.mocked(requestAgentModel).mockResolvedValueOnce(response('prepare_video'));
  f.service.start('t');
  await vi.waitFor(() => expect(f.run.status).toBe('needs_input'));
  expect(getCreationContextBudget).toHaveBeenCalledWith('test-model', '16384');
  expect(f.turn.agentDecision?.contextUsage).toMatchObject({ inputBudgetTokens: 1044480,
    historyBudgetTokens: 16384, recentHistoryTargetTokens: 8192, historyBudgetSource: 'configured' });
});

it('新目标不要求模型分类或更新任务记忆，空历史不额外调用摘要', async () => {
  const f = fixture();
  f.db.creationTurn.findMany.mockResolvedValueOnce([]);
  vi.mocked(requestAgentModel).mockResolvedValueOnce(response('prepare_video'));
  f.service.start('t');
  await vi.waitFor(() => expect(f.run.status).toBe('needs_input'));
  expect(f.db.creationTurn.findMany).toHaveBeenCalledOnce();
  expect(f.db.creationTurn.findMany.mock.calls[0]![0]).toMatchObject({ take: 50 });
  expect(f.turn.agentDecision).not.toHaveProperty('taskBrief');
  expect(f.db.conversation.updateMany).not.toHaveBeenCalled();
  expect(requestAgentModel).toHaveBeenCalledOnce();
});

it('模型按关键词回查原文后获得配对回执，下一次决策仍计入原上限', async () => {
  const f = fixture();
  f.db.creationTurn.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([
    { id: 'old-detail', prompt: '使用白瓷杯', assistantContent: '旧拿铁方案', agentDecision: null },
  ]);
  const call = { id: 'load-old', type: 'function' as const, function: { name: 'read_creation_history', arguments: '{"query":"白瓷杯"}' } };
  const reply = response('prepare_video');
  vi.mocked(requestAgentModel).mockResolvedValueOnce({ content: '', call }).mockResolvedValueOnce(reply);
  f.service.start('t');
  await vi.waitFor(() => expect(f.run.status).toBe('needs_input'));
  const second = vi.mocked(requestAgentModel).mock.calls[1]!;
  expect(second[1]).toContainEqual({ role: 'assistant', content: null, tool_calls: [call] });
  expect(second[1].find(m => m.tool_call_id === 'load-old')?.content).toContain('旧拿铁方案');
  expect(second[4]!.some(tool => tool.function.name === 'read_creation_history')).toBe(false);
  expect(f.run.decisionCount).toBe(2);
  expect(f.turn.agentDecision).not.toHaveProperty('taskBrief');
  expect(f.images.create).not.toHaveBeenCalled(); expect(f.videos.create).not.toHaveBeenCalled();
});

it('最后一次决策不提供历史读取工具，模型越界请求也不会读取或增加次数', async () => {
  const f = fixture();
  f.run.decisionCount = 3;
  vi.mocked(requestAgentModel).mockResolvedValueOnce({ content: '', call: { id: 'read-last', type: 'function',
    function: { name: 'read_creation_history', arguments: '{}' } } });
  f.service.start('t');
  await vi.waitFor(() => expect(f.run.status).toBe('stopped'));
  expect(vi.mocked(requestAgentModel).mock.calls[0]![4]!.some(tool => tool.function.name === 'read_creation_history')).toBe(false);
  expect(f.db.creationTurn.findMany).toHaveBeenCalledOnce();
  expect(f.run.decisionCount).toBe(4);
  expect(requestAgentModel).toHaveBeenCalledOnce();
});

it('多轮补充保留对话角色，助手旧建议不混入用户需求或重复发送', async () => {
  const f = fixture();
  f.turn.prompt = '新品是一杯桂花燕麦拿铁，想突出桂花香和顺滑口感。其他你来安排。';
  f.turn.firstFrameAssetId = null;
  const previousReply = '新品是宠物用品吗？你补充后我先给方案，暂不生成。';
  // 数据库按时间倒序返回；发给模型时应恢复为“用户→助手→用户补充”。
  f.db.creationTurn.findMany.mockResolvedValueOnce([
    { ...f.turn, referenceImage: null, generationTasks: [] },
    { id: 'previous', prompt: '店里上了新品，想发条视频，但不想像硬广告。',
      assistantContent: previousReply, agentDecision: null, firstFrameAssetId: null,
      videoReference: null, referenceImage: null, generationTasks: [] },
  ]);
  vi.mocked(requestAgentModel).mockResolvedValueOnce({ content: '新的创作回复', call: null });
  f.service.start('t');
  await vi.waitFor(() => expect(f.run.status).toBe('needs_input'));
  const messages = vi.mocked(requestAgentModel).mock.calls[0]![1];
  // 只检查规则确实发给模型；固定返回不能证明模型一定会选对工具。
  expect(messages[0]!.content).toContain('缺少非关键创作偏好不等于目标不清');
  expect(messages[0]!.content).toContain('执行意图结合完整对话判断');
  expect(messages[0]!.content).toContain('用户明确只讨论、先看方案或等待确认的限制仍优先');
  const tools = vi.mocked(requestAgentModel).mock.calls[0]![4]!;
  expect(tools.find(tool => tool.function.name === 'clarify_video')!.function.description)
    .toContain('可默认的偏好不单独阻塞');
  const history = messages.slice(1, 4);
  expect(history.map(message => message.role)).toEqual(['user', 'assistant', 'user']);
  expect(JSON.parse(history[0]!.content!).prompt).toContain('不想像硬广告');
  expect(history[1]!.content).toBe(previousReply);
  expect(JSON.parse(history[2]!.content!).prompt).toBe(f.turn.prompt);
  expect(messages.filter(message => message.content?.includes(previousReply))).toHaveLength(1);
  expect(messages.filter(message => message.role === 'user')
    .every(message => !Object.hasOwn(JSON.parse(message.content!), 'assistantContent'))).toBe(true);
  expect(f.images.create).not.toHaveBeenCalled();
  expect(f.videos.create).not.toHaveBeenCalled();
});

it('自主图片理解消费原预算，观察回交后继续方案，不自动生成或历史重放', async () => {
  const f = fixture();
  const call = { id: 'look-image', type: 'function' as const, function: { name: 'understand_image', arguments: '{"question":"图里有什么？"}' } };
  f.videoUnderstanding.executeImageTool.mockImplementation(async (_conversation, _turn, _previous, _call, _asset, beforeRead) => {
    await beforeRead();
    const observation = { state: 'completed', call, assetId: 'original', question: '图里有什么？', content: '小狗和橙色球' };
    const record = { imageObservation: observation }; Object.assign(f.turn, { agentDecision: record });
    return { record, observation };
  });
  vi.mocked(requestAgentModel).mockResolvedValueOnce({ content: '', call }).mockResolvedValueOnce(response('prepare_video'));
  f.service.start('t');
  await vi.waitFor(() => expect(f.run.status).toBe('needs_input'));
  expect(f.run.decisionCount).toBe(3);
  expect(f.videoUnderstanding.executeImageTool).toHaveBeenCalledExactlyOnceWith('c', 't', null, call, 'original', expect.any(Function));
  expect(vi.mocked(requestAgentModel).mock.calls[1]![1].some(m => m.role === 'tool' && m.content?.includes('橙色球'))).toBe(true);
  expect(f.images.create).not.toHaveBeenCalled(); expect(f.videos.create).not.toHaveBeenCalled();
  expect((await f.service.snapshot('c', 't')).imageObservation?.content).toBe('小狗和橙色球');
  expect(f.videoUnderstanding.executeImageTool).toHaveBeenCalledOnce();
});

it('自主Agent按需理解后继续回复，理解调用计入原预算且不创建视频', async () => {
  const f = fixture();
  f.videoUnderstanding.listSources.mockResolvedValue([{ taskId: 'old-video' }]);
  const call = { id: 'read-1', type: 'function' as const, function: { name: 'understand_video',
    arguments: JSON.stringify({ taskId: 'old-video', mode: 'describe', question: '小狗在做什么？' }) } };
  f.videoUnderstanding.executeTool.mockImplementation(async (_conversation, _turn, _previous, _call, _sources, _selected, beforeRead) => {
    await beforeRead();
    return { record: {}, observation: {
      state: 'completed', call, taskId: 'old-video', mode: 'describe', question: '小狗在做什么？', content: '小狗正在追球。', assetId: 'old-asset',
    } };
  });
  vi.mocked(requestAgentModel).mockResolvedValueOnce({ content: '', call }).mockResolvedValueOnce({ content: '画面中的小狗正在追球。', call: null });
  f.service.start('t');
  await vi.waitFor(() => expect(f.run.status).toBe('needs_input'));
  expect(f.run.decisionCount).toBe(3);
  expect(f.videoUnderstanding.executeTool).toHaveBeenCalledTimes(1);
  expect(f.turn.assistantContent).toContain('小狗正在追球');
  expect(f.videos.create).not.toHaveBeenCalled();
  expect(vi.mocked(requestAgentModel).mock.calls[1]![1].some(message => message.role === 'tool' && message.content?.includes('小狗正在追球'))).toBe(true);
});

it('剩余两次调用时可复用观察再决策，未命中则停止而不超额理解', async () => {
  const call = { id: 'cached-image', type: 'function' as const, function: { name: 'understand_image', arguments: '{"question":"图里有什么？"}' } };
  const hit = fixture(); hit.run.decisionCount = 2;
  hit.videoUnderstanding.executeImageTool.mockResolvedValue({ record: {}, observation: {
    state: 'completed', call, assetId: 'original', question: '图里有什么？', content: '小狗和足球', reusedFromTurnId: 'old',
  } });
  vi.mocked(requestAgentModel).mockResolvedValueOnce({ content: '', call }).mockResolvedValueOnce(response('prepare_video'));
  hit.service.start('t');
  await vi.waitFor(() => expect(hit.run.status).toBe('needs_input'));
  expect(hit.run.decisionCount).toBe(4);
  expect(vi.mocked(requestAgentModel).mock.calls[1]![1].some(m => m.role === 'tool' && m.content?.includes('reusedFromTurnId'))).toBe(true);

  const miss = fixture(); miss.run.decisionCount = 2;
  miss.videoUnderstanding.executeImageTool.mockImplementation(async (_conversation, _turn, _previous, _call, _asset, beforeRead) => {
    await beforeRead(); throw new Error('不应进入真实读取');
  });
  vi.mocked(requestAgentModel).mockResolvedValueOnce({ content: '', call });
  miss.service.start('t');
  await vi.waitFor(() => expect(miss.run.status).toBe('stopped'));
  expect(miss.run.decisionCount).toBe(3); expect(miss.run.message).toContain('不足以理解素材');
  expect(miss.images.create).not.toHaveBeenCalled(); expect(miss.videos.create).not.toHaveBeenCalled();
});

it('自主规划先持久化文字，完整决策前不执行，读取日志不重启模型', async () => {
  const f = fixture(); let append!: (text: string) => void | Promise<void>; let finish!: (reply: ReturnType<typeof response>) => void;
  vi.mocked(requestAgentModel).mockImplementationOnce(async (_config, _messages, _tools, onDelta) => {
    append = onDelta!; await append('小狗'); return new Promise(resolve => { finish = resolve; });
  });
  f.service.start('t'); await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
  const snapshot = await f.service.textSnapshot('t');
  expect(snapshot).toMatchObject({ type: 'snapshot', draft: { text: '小狗', phase: 'planning' } });
  await append('追球'); expect(f.images.create).not.toHaveBeenCalled(); expect(f.videos.create).not.toHaveBeenCalled();
  expect(await f.textStore.openReader('t', new AbortController().signal).readAfter(snapshot.id)).toMatchObject([{ type: 'delta', text: '追球' }]);
  finish(response('prepare_image'));
  await vi.waitFor(() => expect(f.run.status).toBe('awaiting_image_approval'));
  expect((await f.textStore.openReader('t', new AbortController().signal).readAfter(snapshot.id)).at(-1)).toMatchObject({ type: 'end', phase: 'planning' });
  expect(f.images.create).toHaveBeenCalledTimes(1); expect(requestAgentModel).toHaveBeenCalledTimes(1);
});

it('自主收尾边接收边展示，只有完整结果才保存为正式说明', async () => {
  const f = fixture(); let append!: (text: string) => void | Promise<void>; let finish!: (reply: { content: string; call: null }) => void;
  vi.mocked(requestAgentModel).mockResolvedValueOnce(response('generate_video'))
    .mockImplementationOnce((_config, _messages, _tools, onDelta) => {
      append = onDelta!; return new Promise(resolve => { finish = resolve; });
    });
  f.service.start('t'); await vi.waitFor(() => expect(requestAgentModel).toHaveBeenCalledTimes(2));
  await append('视频已'); await append('保存。');
  expect(f.run.status).toBe('completed'); expect((await f.service.snapshot('c', 't')).resultSummary).toBeNull();
  expect(f.textStore.rows.filter(event => event.type === 'delta' && event.phase === 'summary')).toHaveLength(2);
  finish({ content: '视频已保存。', call: null });
  await vi.waitFor(() => expect(f.turn.agentDecision?.terminalFeedback?.state).toBe('completed'));
  await vi.waitFor(() => expect(f.textStore.rows.at(-1)).toMatchObject({ type: 'end', phase: 'summary' }));
  expect((await f.service.snapshot('c', 't')).resultSummary).toBe('视频已保存。');
  expect(f.run.decisionCount).toBe(2); expect(f.videos.create).toHaveBeenCalledTimes(1);
});

function imageReplyFixture() {
  const f = fixture(); f.run.status = 'awaiting_image_approval'; f.run.decisionCount = 1;
  f.run.steps = [{ call: response('prepare_image').call, action: 'prepare_image', status: 'succeeded', text: '参考图', assetId: 'new-image' }];
  const reply = { id: 'reply', conversationId: 'c', prompt: '就用这张图，按原方案生成视频', assistantContent: null as string | null,
    agentDecision: { kind: 'image_reply', state: 'pending', targetTurnId: 't' } as ImageReplyRecord };
  const target = () => ({ ...f.turn, run: f.run, referenceImage: { turnId: 't', status: 'succeeded', assetId: 'new-image', errorMessage: null }, generationTasks: [] });
  f.db.creationTurn.findFirst.mockImplementation(async query => {
    const { where } = query as { where: { id?: string | { notIn: string[] } } };
    if (typeof where.id === 'object') return null;
    return where.id === 'reply' ? structuredClone(reply) : structuredClone(target());
  });
  f.db.creationTurn.findMany.mockImplementation(async () => [structuredClone(target())]);
  const originalUpdate = f.db.creationTurn.updateMany.getMockImplementation()!;
  f.db.creationTurn.updateMany.mockImplementation(async query => {
    if (query.where.id !== 'reply') return originalUpdate(query);
    if (JSON.stringify(query.where.agentDecision.equals) !== JSON.stringify(reply.agentDecision)) return { count: 0 };
    Object.assign(reply, structuredClone(query.data)); return { count: 1 };
  });
  const resume = vi.spyOn(f.service, 'start').mockImplementation(() => {});
  return { ...f, reply, target, resume };
}
const confirmReply = { content: '', call: { id: 'confirm-call', type: 'function' as const,
  function: { name: 'confirm_reference_image', arguments: '{}' } } };

it('文字确认继续原运行，复用采用入口，计入原次数且重读不重复识别', async () => {
  const f = imageReplyFixture(); vi.mocked(requestAgentModel).mockResolvedValueOnce(confirmReply);
  await f.service.replyToImage('c', 'reply', vi.fn());
  expect(f.run.status).toBe('queued'); expect(f.run.decisionCount).toBe(2);
  expect(f.resume).toHaveBeenCalledExactlyOnceWith('t');
  expect(f.reply.assistantContent).toContain('继续原任务');
  expect(f.reply.agentDecision).toMatchObject({ state: 'completed', targetTurnId: 't', assetId: 'new-image', call: confirmReply.call });
  expect(vi.mocked(requestAgentModel).mock.calls[0]![4]![0]!.function.name).toBe('confirm_reference_image');
  await f.service.replyToImage('c', 'reply', vi.fn());
  expect(requestAgentModel).toHaveBeenCalledTimes(1); expect(f.resume).toHaveBeenCalledTimes(1);
  expect(f.images.create).not.toHaveBeenCalled(); expect(f.videos.create).not.toHaveBeenCalled();
});

it('文字确认中评价不执行，多图无目标先追问，超限不请求模型', async () => {
  const f = imageReplyFixture(); f.reply.prompt = '这张挺好看';
  vi.mocked(requestAgentModel).mockResolvedValueOnce({ content: '感谢反馈。需要生成时请明确确认采用并生成。', call: null });
  await f.service.replyToImage('c', 'reply', vi.fn());
  expect(f.run.status).toBe('awaiting_image_approval'); expect(f.resume).not.toHaveBeenCalled();
  const ambiguous = imageReplyFixture();
  ambiguous.reply.agentDecision.targetTurnId = null;
  ambiguous.db.creationTurn.findMany.mockResolvedValueOnce([ambiguous.target(), { ...ambiguous.target(), id: 'other' }]);
  await ambiguous.service.replyToImage('c', 'reply', vi.fn());
  expect(ambiguous.reply.assistantContent).toContain('明确选择'); expect(ambiguous.run.decisionCount).toBe(1);
  const limited = imageReplyFixture(); limited.run.decisionCount = 4;
  await limited.service.replyToImage('c', 'reply', vi.fn());
  expect(limited.reply.assistantContent).toContain('上限'); expect(limited.resume).not.toHaveBeenCalled();
  const lastSlot = imageReplyFixture(); lastSlot.run.decisionCount = 3;
  await lastSlot.service.replyToImage('c', 'reply', vi.fn());
  expect(lastSlot.reply.assistantContent).toContain('原采用按钮'); expect(lastSlot.run.decisionCount).toBe(3);
  expect(requestAgentModel).toHaveBeenCalledTimes(1);
});

it('文字确认识别失败保留占用和原待采用图，不自动重试', async () => {
  const f = imageReplyFixture(); vi.mocked(requestAgentModel).mockRejectedValueOnce(new Error('timeout'));
  await f.service.replyToImage('c', 'reply', vi.fn());
  await f.service.replyToImage('c', 'reply', vi.fn());
  expect(f.reply.agentDecision.state).toBe('failed'); expect(f.run.decisionCount).toBe(2);
  expect(f.run.status).toBe('awaiting_image_approval'); expect(requestAgentModel).toHaveBeenCalledTimes(1);
  expect(f.resume).not.toHaveBeenCalled();
  const interrupted = imageReplyFixture(); interrupted.reply.agentDecision.state = 'processing'; interrupted.run.decisionCount = 2;
  interrupted.db.creationTurn.findMany.mockResolvedValueOnce([interrupted.reply]);
  await interrupted.service.onModuleInit();
  expect(interrupted.reply.agentDecision.state).toBe('failed'); expect(interrupted.reply.assistantContent).toContain('被中断');
  expect(interrupted.resume).not.toHaveBeenCalled(); expect(requestAgentModel).toHaveBeenCalledTimes(1);
});

it('文字确认识别期间原任务停止，迟到的确认不能恢复它', async () => {
  const f = imageReplyFixture(); let finish!: (value: typeof confirmReply) => void;
  vi.mocked(requestAgentModel).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const pending = f.service.replyToImage('c', 'reply', vi.fn());
  await vi.waitFor(() => expect(requestAgentModel).toHaveBeenCalledTimes(1));
  f.run.status = 'stopped'; f.run.stopRequested = true;
  finish(confirmReply); await pending;
  expect(f.run.status).toBe('stopped'); expect(f.resume).not.toHaveBeenCalled();
  expect(f.reply.assistantContent).toContain('状态已变化');
});

it('同对话另一轮仍在执行时，不能通过采用旧图并行启动；失败会释放请求占用', async () => {
  const f = fixture();
  vi.mocked(requestAgentModel).mockResolvedValueOnce(response('prepare_image'));
  f.service.start('t');
  await vi.waitFor(() => expect(f.run.status).toBe('awaiting_image_approval'));
  const read = f.db.creationTurn.findFirst.getMockImplementation()!;
  f.db.creationTurn.findFirst.mockImplementation(async query => {
    const { where } = query as { where: { id?: string | { notIn: string[] } } };
    return typeof where.id === 'object' ? { id: 'other-turn' } : read(query);
  });
  await expect(f.service.confirmImage('c', 't', 'new-image')).rejects.toThrow('等待本轮结束');
  expect(f.run.status).toBe('awaiting_image_approval');
  expect(f.videos.create).not.toHaveBeenCalled();
  expect(conversationRequests.has('c')).toBe(false);
  conversationRequests.set('c', 'new-turn');
  try {
    await expect(f.service.confirmImage('c', 't', 'new-image')).rejects.toThrow('当前对话正在处理');
    expect(conversationRequests.get('c')).toBe('new-turn');
  } finally {
    conversationRequests.delete('c');
  }
});

it('自主生图无需额外许可，采用真实新图后继续视频，重复确认不重放', async () => {
  const f = fixture();
  vi.mocked(requestAgentModel).mockResolvedValueOnce(response('prepare_image')).mockResolvedValueOnce(response('generate_video'));
  f.service.start('t'); f.service.start('t');
  await vi.waitFor(() => expect(f.run.status).toBe('awaiting_image_approval'));
  expect(f.videos.create).not.toHaveBeenCalled();
  expect(requestAgentModel).toHaveBeenCalledTimes(1);
  f.run.createdAt = new Date(Date.now() - 24 * 60 * 60_000); // 隔天确认也不消耗视频等待时限。
  await f.service.confirmImage('c', 't', 'new-image');
  await f.service.confirmImage('c', 't', 'new-image');
  await vi.waitFor(() => expect(f.turn.agentDecision?.terminalFeedback?.state).toBe('completed'));
  expect(f.run.status).toBe('completed');
  expect(f.images.create).toHaveBeenCalledExactlyOnceWith('c', 't', { autonomousExecution: true });
  const messages = vi.mocked(requestAgentModel).mock.calls[1]![1];
  expect(messages.some(item => item.role === 'tool' && item.content?.includes('new-image'))).toBe(true);
  expect(messages.some(item => item.role === 'user' && item.content?.includes('acceptedImageAssetId'))).toBe(true);
  expect(f.videos.create).toHaveBeenCalledTimes(1);
  expect(f.turn.firstFrameAssetId).toBe('original');
  expect(f.run.decisionCount).toBe(3);
  const result = await f.service.snapshot('c', 't');
  expect(result.run.steps.map(step => step.assetId)).toEqual(['new-image', 'video-asset']);
  expect(result.run.steps[0]!.approvedAt).toEqual(expect.any(String));
  expect(JSON.stringify(result.run)).not.toContain('arguments');
  expect(result.resultSummary).toContain('视频已生成并保存');
  expect(vi.mocked(requestAgentModel).mock.calls[2]![2]).toBe(false);
  const toolResult = vi.mocked(requestAgentModel).mock.calls[2]![1].find(item => item.role === 'tool')!;
  expect(JSON.parse(toolResult.content!)).toMatchObject({ taskStatus: 'succeeded', assetId: 'video-asset', firstFrameAssetId: 'new-image' });
  f.service.start('t'); await new Promise(resolve => setTimeout(resolve, 0));
  expect(requestAgentModel).toHaveBeenCalledTimes(3);
});

it('收尾失败不影响成功视频，不重试说明，读取历史不请求模型', async () => {
  const f = fixture();
  vi.mocked(requestAgentModel).mockResolvedValueOnce(response('generate_video')).mockRejectedValueOnce(new Error('timeout'));
  f.service.start('t');
  await vi.waitFor(() => expect(f.turn.agentDecision?.terminalFeedback?.state).toBe('failed'));
  expect(f.run.status).toBe('completed'); expect(f.run.decisionCount).toBe(2);
  const saved = await f.service.snapshot('c', 't');
  expect(saved.task?.assetId).toBe('video-asset'); expect(saved.resultSummaryError).toContain('不会自动重试');
  await f.service.snapshot('c', 't'); await f.service.onModuleInit();
  expect(requestAgentModel).toHaveBeenCalledTimes(2); expect(f.videos.create).toHaveBeenCalledTimes(1);
});

function resultReadCall() {
  return { content: '', call: { id: 'review-current', type: 'function' as const, function: { name: 'understand_video',
    arguments: JSON.stringify({ taskId: 'video-task', mode: 'describe', question: '小狗是否追足球？' }) } } };
}
it('自主结果核对按原预算逐次占用，直接视频加核对总计4次，历史不重放', async () => {
  const f = fixture();
  f.videoUnderstanding.analyze.mockResolvedValueOnce({ assetId: 'video-asset', content: '小狗在追足球。' });
  vi.mocked(requestAgentModel).mockResolvedValueOnce(response('generate_video')).mockResolvedValueOnce(resultReadCall())
    .mockResolvedValueOnce({ content: '追足球要求符合，依据是实际画面。', call: null });
  f.service.start('t');
  await vi.waitFor(() => expect(f.turn.agentDecision?.terminalFeedback?.state).toBe('completed'));
  expect(f.run.decisionCount).toBe(4); expect(f.run.status).toBe('completed');
  expect(f.videoUnderstanding.analyze).toHaveBeenCalledOnce(); expect(requestAgentModel).toHaveBeenCalledTimes(3);
  expect(vi.mocked(requestAgentModel).mock.calls[2]![2]).toBe(false);
  const saved = await f.service.snapshot('c', 't');
  expect(saved.resultReview?.content).toBe('小狗在追足球。');
  await f.service.snapshot('c', 't'); await f.service.onModuleInit();
  expect(requestAgentModel).toHaveBeenCalledTimes(3); expect(f.videos.create).toHaveBeenCalledOnce();
});
it('自主结果核对预算不足时不开放读取，不静默扩大4次上限', async () => {
  const f = fixture(); f.run.decisionCount = 1;
  vi.mocked(requestAgentModel).mockResolvedValueOnce(response('generate_video'));
  f.service.start('t');
  await vi.waitFor(() => expect(f.turn.agentDecision?.terminalFeedback?.state).toBe('completed'));
  expect(vi.mocked(requestAgentModel).mock.calls[1]![2]).toBe(false);
  expect(f.videoUnderstanding.analyze).not.toHaveBeenCalled(); expect(f.run.decisionCount).toBe(3);
  expect((await f.service.snapshot('c', 't')).resultReview).toMatchObject({ state: 'skipped', reason: expect.stringContaining('预算不足') });
});
it('自主结果核对进行中停止，保留已到达观察但不继续请求判断或重新生成', async () => {
  const f = fixture(); let finish!: (value: { assetId: string; content: string }) => void;
  f.videoUnderstanding.analyze.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }));
  vi.mocked(requestAgentModel).mockResolvedValueOnce(response('generate_video')).mockResolvedValueOnce(resultReadCall());
  f.service.start('t');
  await vi.waitFor(() => expect(f.videoUnderstanding.analyze).toHaveBeenCalledOnce());
  await f.service.stop('c', 't');
  finish({ assetId: 'video-asset', content: '小狗在追足球。' });
  await vi.waitFor(() => expect(f.turn.agentDecision?.terminalFeedback?.state).toBe('completed'));
  expect(f.run.status).toBe('stopped'); expect(f.run.decisionCount).toBe(3);
  expect(requestAgentModel).toHaveBeenCalledTimes(2); expect(f.videos.create).toHaveBeenCalledOnce();
  expect((await f.service.snapshot('c', 't')).resultReview?.content).toBe('小狗在追足球。');
});
it('模型调用次数用尽后只显示程序结果，不额外调用收尾模型', async () => {
  const f = fixture(); f.run.decisionCount = 3;
  vi.mocked(requestAgentModel).mockResolvedValueOnce(response('generate_video'));
  f.service.start('t');
  await vi.waitFor(() => expect(f.turn.agentDecision?.terminalFeedback?.state).toBe('failed'));
  expect(f.run.status).toBe('completed'); expect(f.run.decisionCount).toBe(4);
  expect((await f.service.snapshot('c', 't')).resultSummaryError).toContain('上限');
  expect(requestAgentModel).toHaveBeenCalledTimes(1);
});

it('失败视频只反馈真实错误并禁用工具，不把说明失败当作视频重试', async () => {
  const f = fixture();
  vi.mocked(requestAgentModel).mockResolvedValueOnce(response('generate_video')).mockResolvedValueOnce({ content: '任务失败，服务返回内容审核未通过；没有重新生成。', call: null });
  f.videos.get.mockImplementationOnce(async () => { f.tasks[0]!.status = 'failed'; return { status: 'failed', errorMessage: '内容审核未通过' }; });
  f.db.asset.findUnique.mockResolvedValueOnce(null);
  f.service.start('t');
  await vi.waitFor(() => expect(f.turn.agentDecision?.terminalFeedback?.state).toBe('completed'));
  expect(f.run.status).toBe('failed'); expect(f.videos.create).toHaveBeenCalledTimes(1);
  const call = vi.mocked(requestAgentModel).mock.calls[1]!;
  expect(call[2]).toBe(false);
  expect(call[1].find(item => item.role === 'tool')!.content).toContain('内容审核未通过');
  expect(call[1][0]!.content).toContain('不猜测额度');
});

it('收尾处理中重启结束等待而不重发，旧回执也不能覆盖中断提示', async () => {
  const f = fixture(); let finish!: (reply: { content: string; call: null }) => void;
  vi.mocked(requestAgentModel).mockResolvedValueOnce(response('generate_video'))
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  f.service.start('t');
  await vi.waitFor(() => expect(f.turn.agentDecision?.terminalFeedback?.state).toBe('processing'));
  expect(f.run.status).toBe('completed');
  expect((await f.service.snapshot('c', 't')).resultSummaryState).toBe('processing');
  await f.service.onModuleInit();
  expect(f.turn.agentDecision?.terminalFeedback?.state).toBe('failed');
  finish({ content: '迟到说明', call: null }); await new Promise(resolve => setTimeout(resolve, 0));
  expect((await f.service.snapshot('c', 't')).resultSummaryError).toContain('被中断');
  expect(requestAgentModel).toHaveBeenCalledTimes(2); expect(f.run.decisionCount).toBe(2);
});

it('有原图但无改图需求时直接视频，不自动增加生图', async () => {
  const f = fixture(); vi.mocked(requestAgentModel).mockResolvedValueOnce(response('generate_video'));
  f.service.start('t'); await vi.waitFor(() => expect(f.run.status).toBe('completed'));
  expect(f.images.create).not.toHaveBeenCalled(); expect(f.videos.create).toHaveBeenCalledTimes(1);
});

it('只看方案时停在需补充状态，不执行付费生成', async () => {
  const f = fixture(); vi.mocked(requestAgentModel).mockResolvedValueOnce(response('prepare_video'));
  f.service.start('t'); await vi.waitFor(() => expect(f.run.status).toBe('needs_input'));
  expect(f.images.create).not.toHaveBeenCalled(); expect(f.videos.create).not.toHaveBeenCalled();
});

it('图片结果不确定时暂停，不继续视频也不重发图片', async () => {
  const f = fixture(); vi.mocked(requestAgentModel).mockResolvedValueOnce(response('prepare_image'));
  f.images.create.mockResolvedValueOnce({ turnId: 't', status: 'unconfirmed', assetId: null, errorMessage: 'timeout' });
  f.service.start('t'); await vi.waitFor(() => expect(f.run.status).toBe('unconfirmed'));
  expect(f.videos.create).not.toHaveBeenCalled(); expect(f.images.create).toHaveBeenCalledTimes(1);
});

it('停止发生在生图等待中时保留产物但不开始视频', async () => {
  const f = fixture(); vi.mocked(requestAgentModel).mockResolvedValueOnce(response('prepare_image'));
  let release!: (value: { turnId: string; status: string; assetId: string; errorMessage: null }) => void;
  f.images.create.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  f.service.start('t'); await vi.waitFor(() => expect(f.images.create).toHaveBeenCalledTimes(1));
  await f.service.stop('c', 't');
  release({ turnId: 't', status: 'succeeded', assetId: 'new-image', errorMessage: null });
  await vi.waitFor(() => expect(f.run.status).toBe('stopped'));
  expect(f.videos.create).not.toHaveBeenCalled(); expect(requestAgentModel).toHaveBeenCalledTimes(1);
});

it('图片额度已用后再次请求改图会停止，不执行第二次', async () => {
  const f = fixture(); vi.mocked(requestAgentModel).mockResolvedValueOnce(response('prepare_image', 'first'))
    .mockResolvedValueOnce(response('prepare_image', 'second'));
  f.service.start('t'); await vi.waitFor(() => expect(f.run.status).toBe('awaiting_image_approval'));
  await f.service.confirmImage('c', 't', 'new-image');
  await vi.waitFor(() => expect(f.run.status).toBe('stopped'));
  expect(f.images.create).toHaveBeenCalledTimes(1); expect(f.run.message).toContain('次数上限');
});

it('待采用图片在读取和重启后仍暂停，错误图片不能恢复，停止后确认不执行', async () => {
  const f = fixture(); vi.mocked(requestAgentModel).mockResolvedValueOnce(response('prepare_image'));
  f.service.start('t'); await vi.waitFor(() => expect(f.run.status).toBe('awaiting_image_approval'));
  await f.service.snapshot('c', 't');
  await f.service.onModuleInit();
  expect(f.run.status).toBe('awaiting_image_approval');
  await expect(f.service.confirmImage('c', 't', 'other-image')).rejects.toThrow('本轮实际生成');
  await f.service.stop('c', 't');
  await f.service.confirmImage('c', 't', 'new-image');
  expect(f.run.status).toBe('stopped');
  expect(requestAgentModel).toHaveBeenCalledTimes(1);
  expect(f.images.create).toHaveBeenCalledTimes(1); expect(f.videos.create).not.toHaveBeenCalled();
});

it('视频创建回执不确定时保留占用，不再尝试创建', async () => {
  const f = fixture(); vi.mocked(requestAgentModel).mockResolvedValueOnce(response('generate_video'));
  f.videos.create.mockRejectedValueOnce(new Error('timeout'));
  f.service.start('t'); await vi.waitFor(() => expect(f.run.status).toBe('unconfirmed'));
  expect(f.turn.executionClaimedAt).toBeInstanceOf(Date);
  f.service.start('t'); await new Promise(resolve => setTimeout(resolve, 0));
  expect(f.videos.create).toHaveBeenCalledTimes(1);
});

it('重启只恢复已知视频查询，创建回执不确定不重放', async () => {
  const f = fixture(); f.run.status = 'waiting_video';
  f.tasks.push({ id: 'known-task', status: 'queued', duration: 5, createdAt: new Date(), asset: null });
  await f.service.onModuleInit(); await vi.waitFor(() => expect(f.run.status).toBe('completed'));
  expect(f.videos.get).toHaveBeenCalledWith('known-task'); expect(f.videos.create).not.toHaveBeenCalled();
  expect(requestAgentModel).not.toHaveBeenCalled();
  const interrupted = fixture(); interrupted.run.status = 'running';
  interrupted.run.steps.push({ call: response('prepare_image').call, action: 'prepare_image', text: '生图中', status: 'running' });
  await interrupted.service.onModuleInit();
  expect(interrupted.run.status).toBe('unconfirmed'); expect(interrupted.images.create).not.toHaveBeenCalled();
  expect((await interrupted.service.snapshot('c', 't')).run.steps[0]!.status).toBe('unconfirmed');
});
