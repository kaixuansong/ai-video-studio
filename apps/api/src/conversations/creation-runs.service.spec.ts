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
import type { RunTextEvent } from './creation-run-text.js';

vi.mock('./agent-model.js', () => ({ requestAgentModel: vi.fn() }));
vi.mock('../prisma/prisma.service.js', () => ({ PrismaService: class {} }));
vi.mock('../video-tasks/video-tasks.service.js', () => ({ VideoTasksService: class {} }));
vi.mock('./reference-images.service.js', () => ({ ReferenceImagesService: class {}, REFERENCE_IMAGE_SELECT: {} }));

const services: CreationRunsService[] = [];
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requestAgentModel).mockResolvedValue({ content: '视频已生成并保存，使用了本次确认的参考图。', call: null });
});
afterEach(() => { services.forEach(service => service.onModuleDestroy()); services.length = 0; });
function response(name: 'prepare_image' | 'generate_video' | 'prepare_video', id: string = name) {
  return { content: '', call: { id, type: 'function' as const, function: { name: name === 'prepare_image' ? 'generate_image' : name, arguments: JSON.stringify({
    goalTurnId: 't', message: name === 'prepare_image' ? '准备足球首帧' : '小狗追足球', prompt: '小狗追足球，镜头推进',
    ...(name === 'prepare_image' ? { imagePrompt: '将球换成足球，尽量保留场景和小狗' } : {}),
  }) } } };
}
function fixture() {
  const run = { turnId: 't', status: 'queued', policy: RUN_POLICY, steps: [] as unknown[], decisionCount: 0,
    stopRequested: false, message: null as string | null, createdAt: new Date(), updatedAt: new Date() };
  const turn = { id: 't', conversationId: 'c', prompt: '生成小狗追足球视频，参考图由你准备', ratio: '16:9',
    firstFrameAssetId: 'original' as string | null, videoReference: null, assistantContent: null, generationPrompt: null,
    executionClaimedAt: null as Date | null, createdAt: new Date() };
  const storedTurn = { ...turn, agentDecision: null as AgentToolRecord | null };
  let image: { turnId: string; status: string; assetId: string | null; errorMessage: string | null } | null = null;
  const tasks: { id: string; status: string; duration: number; createdAt: Date; asset: { id: string } | null }[] = [];
  const snapshot = () => structuredClone({ ...run, turn: { ...storedTurn, generationTasks: tasks } });
  const db = {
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
      findFirst: vi.fn(async (_query: unknown): Promise<unknown> => structuredClone({ ...storedTurn, run, referenceImage: image, generationTasks: tasks })),
      update: vi.fn(async ({ data }) => { Object.assign(storedTurn, structuredClone(data)); return storedTurn; }),
      updateMany: vi.fn(async ({ where, data }) => {
        if (where.executionClaimedAt === null && storedTurn.executionClaimedAt ||
            where.agentDecision && JSON.stringify(where.agentDecision.equals) !== JSON.stringify(storedTurn.agentDecision)) return { count: 0 };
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
  const config = { get: (key: string) => ({ ARK_API_KEY: 'test', ARK_BASE_URL: 'https://test.invalid', ARK_AGENT_MODEL: 'test-model' })[key] };
  const videoUnderstanding = { listSources: vi.fn().mockResolvedValue([]), executeTool: vi.fn(), executeImageTool: vi.fn(), analyze: vi.fn() };
  const service = new CreationRunsService({ ...db, $transaction: async (work: (tx: typeof db) => Promise<unknown>) => work(db) } as unknown as PrismaService, config as ConfigService,
    images as unknown as ReferenceImagesService, videos as unknown as VideoTasksService,
    videoUnderstanding as unknown as VideoUnderstandingService);
  services.push(service);
  return { run, turn: storedTurn, db, images, videos, service, tasks, videoUnderstanding };
}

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
  f.videoUnderstanding.executeImageTool.mockImplementation(async () => {
    const observation = { state: 'completed', call, assetId: 'original', question: '图里有什么？', content: '小狗和橙色球' };
    const record = { imageObservation: observation }; Object.assign(f.turn, { agentDecision: record });
    return { record, observation };
  });
  vi.mocked(requestAgentModel).mockResolvedValueOnce({ content: '', call }).mockResolvedValueOnce(response('prepare_video'));
  f.service.start('t');
  await vi.waitFor(() => expect(f.run.status).toBe('needs_input'));
  expect(f.run.decisionCount).toBe(3);
  expect(f.videoUnderstanding.executeImageTool).toHaveBeenCalledExactlyOnceWith('c', 't', null, call, 'original');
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
  f.videoUnderstanding.executeTool.mockResolvedValue({ record: {}, observation: {
    state: 'completed', call, taskId: 'old-video', mode: 'describe', question: '小狗在做什么？', content: '小狗正在追球。', assetId: 'old-asset',
  } });
  vi.mocked(requestAgentModel).mockResolvedValueOnce({ content: '', call }).mockResolvedValueOnce({ content: '画面中的小狗正在追球。', call: null });
  f.service.start('t');
  await vi.waitFor(() => expect(f.run.status).toBe('needs_input'));
  expect(f.run.decisionCount).toBe(3);
  expect(f.videoUnderstanding.executeTool).toHaveBeenCalledTimes(1);
  expect(f.turn.assistantContent).toContain('小狗正在追球');
  expect(f.videos.create).not.toHaveBeenCalled();
  expect(vi.mocked(requestAgentModel).mock.calls[1]![1].some(message => message.role === 'tool' && message.content?.includes('小狗正在追球'))).toBe(true);
});

it('自主规划流式草稿先展示，完整决策前不执行，退订不重启模型', async () => {
  const f = fixture(); let append!: (text: string) => void; let finish!: (reply: ReturnType<typeof response>) => void;
  vi.mocked(requestAgentModel).mockImplementationOnce((_config, _messages, _tools, onDelta) => {
    append = onDelta!; append('小狗'); return new Promise(resolve => { finish = resolve; });
  });
  f.service.start('t'); await vi.waitFor(() => expect(requestAgentModel).toHaveBeenCalledTimes(1));
  const events: RunTextEvent[] = []; const stop = f.service.observeText('t', event => events.push(event));
  expect(events[0]).toMatchObject({ type: 'draft', text: '小狗', phase: 'planning' });
  append('追球'); expect(f.images.create).not.toHaveBeenCalled(); expect(f.videos.create).not.toHaveBeenCalled();
  stop(); const latest: RunTextEvent[] = []; f.service.observeText('t', event => latest.push(event));
  expect(latest[0]).toMatchObject({ type: 'draft', text: '小狗追球' });
  finish(response('prepare_image'));
  await vi.waitFor(() => expect(f.run.status).toBe('awaiting_image_approval'));
  expect(latest.at(-1)).toMatchObject({ type: 'end', phase: 'planning' });
  expect(f.images.create).toHaveBeenCalledTimes(1); expect(requestAgentModel).toHaveBeenCalledTimes(1);
});

it('自主收尾边接收边展示，只有完整结果才保存为正式说明', async () => {
  const f = fixture(); let append!: (text: string) => void; let finish!: (reply: { content: string; call: null }) => void;
  vi.mocked(requestAgentModel).mockResolvedValueOnce(response('generate_video'))
    .mockImplementationOnce((_config, _messages, _tools, onDelta) => {
      append = onDelta!; return new Promise(resolve => { finish = resolve; });
    });
  const events: RunTextEvent[] = []; f.service.observeText('t', event => events.push(event));
  f.service.start('t'); await vi.waitFor(() => expect(requestAgentModel).toHaveBeenCalledTimes(2));
  append('视频已'); append('保存。');
  expect(f.run.status).toBe('completed'); expect((await f.service.snapshot('c', 't')).resultSummary).toBeNull();
  expect(events.filter(event => event.type === 'delta' && event.phase === 'summary')).toHaveLength(2);
  finish({ content: '视频已保存。', call: null });
  await vi.waitFor(() => expect(f.turn.agentDecision?.terminalFeedback?.state).toBe('completed'));
  expect(events.at(-1)).toMatchObject({ type: 'end', phase: 'summary' });
  expect((await f.service.snapshot('c', 't')).resultSummary).toBe('视频已保存。');
  expect(f.run.decisionCount).toBe(2); expect(f.videos.create).toHaveBeenCalledTimes(1);
});

function imageReplyFixture() {
  const f = fixture(); f.run.status = 'awaiting_image_approval'; f.run.decisionCount = 1;
  f.run.steps = [{ call: response('prepare_image').call, action: 'prepare_image', status: 'succeeded', text: '参考图', assetId: 'new-image' }];
  const reply = { id: 'reply', conversationId: 'c', prompt: '就用这张图，按原方案生成视频', assistantContent: null as string | null,
    agentDecision: { kind: 'image_reply', state: 'pending', targetTurnId: 't' } as ImageReplyRecord };
  const target = () => ({ ...f.turn, run: f.run, referenceImage: { turnId: 't', status: 'succeeded', assetId: 'new-image', errorMessage: null }, generationTasks: [] });
  f.db.creationTurn.findFirst.mockImplementation(async query => (query as { where: { id: string } }).where.id === 'reply' ? structuredClone(reply) : structuredClone(target()));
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
