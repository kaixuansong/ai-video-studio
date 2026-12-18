import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { VideoTasksService } from '../video-tasks/video-tasks.service.js';
import { ConversationsService } from './conversations.service.js';
import type { AgentDecision } from './agent-decision.js';
import { readToolRecord, type AgentToolCall, type AgentToolRecord } from './agent-tools.js';
import type { CreationRunsService } from './creation-runs.service.js';
import { Prisma } from '../generated/prisma/client.js';
import type { VideoUnderstandingService } from '../video-tasks/video-understanding.service.js';

vi.mock('../prisma/prisma.service.js', () => ({ PrismaService: class {} }));
vi.mock('../video-tasks/video-tasks.service.js', () => ({ VideoTasksService: class {} }));

type TestTurn = {
  id: string; conversationId: string; mode: string; prompt: string; ratio: string;
  firstFrameAssetId: string | null;
  videoReference?: unknown;
  referenceImage?: { turnId: string; status: string; assetId: string | null; errorMessage: string | null } | null;
  assistantContent: string | null; generationPrompt: string | null;
  agentDecision: AgentDecision | AgentToolRecord | null; generationConsent: boolean;
  executionClaimedAt: Date | null; executionError: string | null;
  generationTasks: { id: string; status: string; errorMessage?: string | null; asset?: { id: string } | null }[];
};
function newTurn(id = 'turn-1', overrides: Partial<TestTurn> = {}): TestTurn {
  return {
    id, conversationId: 'conversation-1', mode: 'agent', prompt: '生成猫的视频', ratio: '16:9',
    assistantContent: null, generationPrompt: null, agentDecision: null, firstFrameAssetId: null,
    generationConsent: true, executionClaimedAt: null, executionError: null,
    generationTasks: [], ...overrides,
  };
}
const decision = (overrides: Partial<AgentDecision> = {}): AgentDecision => ({
  action: 'generate_video', intent: 'execute', message: '为你制作小猫玩球短片。',
  prompt: '小猫在客厅玩球', goalTurnId: 'turn-1', ...overrides,
});
let turns: TestTurn[];
const fetchMock = vi.fn();
const createVideo = vi.fn();
const updateMany = vi.fn();
const videoUnderstanding = { listSources: vi.fn(), executeTool: vi.fn(), executeImageTool: vi.fn(), analyze: vi.fn() };
let service: ConversationsService;
let prisma: { creationTurn: {
  findMany: ReturnType<typeof vi.fn>; findUnique: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>; updateMany: ReturnType<typeof vi.fn>;
} };

function streamResponse(deltas: unknown[], finish = 'stop', includeDone = true) {
  const frames = deltas.map((delta, index) =>
    'data: ' + JSON.stringify({ choices: [{ delta, finish_reason: index === deltas.length - 1 ? finish : null }] }) + '\n\n',
  ).join('') + (includeDone ? 'data: [DONE]\n\n' : '');
  const bytes = new TextEncoder().encode(frames);
  return new Response(new ReadableStream({
    start(controller) {
      // 中文字节、JSON字段与SSE事件都可能跨块，不据半截数据执行。
      for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.slice(i, i + 7));
      controller.close();
    },
  }), { headers: { 'Content-Type': 'text/event-stream' } });
}

// 手动分开发送片段和结束标记，验证“流还没结束，页面就已经收到正文”。
function controlledStream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const response = new Response(new ReadableStream<Uint8Array>({
    start(value) { controller = value; },
  }), { headers: { 'Content-Type': 'text/event-stream' } });
  const send = (text: string) => controller.enqueue(new TextEncoder().encode(text));
  return {
    response,
    delta(delta: unknown, finish: string | null = null) {
      send('data: ' + JSON.stringify({ choices: [{ delta, finish_reason: finish }] }) + '\n\n');
    },
    finish(reason = 'stop') {
      this.delta({}, reason);
      send('data: [DONE]\n\n');
      controller.close();
    },
    close() { controller.close(); },
  };
}
function nativeCall(value = decision()): AgentToolCall {
  return { id: 'call-test', type: 'function', function: {
    name: value.action === 'reply' ? 'clarify_video' : value.action,
    arguments: JSON.stringify(value.action === 'reply'
      ? { message: value.message, goalTurnId: value.goalTurnId, intent: value.intent }
      : { message: value.message, goalTurnId: value.goalTurnId, prompt: value.prompt,
        ...(value.action === 'prepare_image' ? { imagePrompt: value.imagePrompt } : {}) }),
  } };
}
function respondNative(call: AgentToolCall, finish = 'tool_calls', includeDone = true) {
  fetchMock.mockImplementation(async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.tool_choice === 'none' || body.tools?.length === 1 && body.tools[0].function.name === 'understand_video')
      return streamResponse([{ content: '已根据真实任务结果整理说明。' }]);
    const args = call.function.arguments;
    return streamResponse([
      { tool_calls: [{ index: 0, id: call.id, type: call.type, function: { name: call.function.name, arguments: args.slice(0, 13) } }] },
      { tool_calls: [{ index: 0, function: { arguments: args.slice(13) } }] },
    ], finish, includeDone);
  });
}
function respond(value: AgentDecision, finish = 'stop', includeDone = true) {
  if (value.action === 'reply' && value.intent === 'discuss') {
    fetchMock.mockImplementation(async () => streamResponse([{ content: value.message }], finish, includeDone));
  } else {
    respondNative(nativeCall(value), finish === 'stop' ? 'tool_calls' : finish, includeDone);
  }
}
beforeEach(() => {
  vi.resetAllMocks();
  videoUnderstanding.listSources.mockResolvedValue([]);
  turns = [newTurn()];
  prisma = { creationTurn: {
    // 每次查询返回独立快照，避免共享对象引用掩盖跨实例的条件更新竞态。
    findMany: vi.fn(async ({ where }) => structuredClone(turns.filter(turn =>
      turn.conversationId === where.conversationId && turn.mode === where.mode))),
    findUnique: vi.fn(async ({ where }) => structuredClone(turns.find(turn => turn.id === where.id) ?? null)),
    update: vi.fn(async ({ where, data }) => {
      const turn = turns.find(item => item.id === where.id)!;
      Object.assign(turn, data); return turn;
    }),
    updateMany,
  } };
  // 模拟有条件的原子更新；两个实例共享状态，不让每次抢占都假成功。
  updateMany.mockImplementation(async ({ where, data }) => {
    const turn = turns.find(item => item.id === where.id);
    if (!turn || (where.executionClaimedAt === null && turn.executionClaimedAt !== null) ||
        (where.assistantContent === null && turn.assistantContent !== null) ||
        (where.agentDecision && JSON.stringify(where.agentDecision.equals === Prisma.DbNull ? null : where.agentDecision.equals) !== JSON.stringify(turn.agentDecision))) return { count: 0 };
    Object.assign(turn, data); return { count: 1 };
  });
  createVideo.mockImplementation(async input => {
    turns.find(turn => turn.id === input.turnId)!.generationTasks.push({ id: 'task-1', status: 'queued' });
    return { taskId: 'task-1', status: 'queued' };
  });
  const values: Record<string, string> = {
    ARK_API_KEY: 'test-only', ARK_BASE_URL: 'https://test.invalid', ARK_AGENT_MODEL: 'test-model',
  };
  service = new ConversationsService(prisma as unknown as PrismaService,
    { create: createVideo } as unknown as VideoTasksService,
    { get: (key: string) => values[key] } as ConfigService, {} as CreationRunsService, videoUnderstanding as unknown as VideoUnderstandingService);
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('Agent按需理解视频', () => {
  it('图片理解由模型选择，真实观察交回规划并保存，重复回复不重读', async () => {
    turns[0]!.firstFrameAssetId = 'image-selected';
    const call: AgentToolCall = { id: 'look-image', type: 'function', function: { name: 'understand_image', arguments: '{"question":"图里有什么？"}' } };
    videoUnderstanding.executeImageTool.mockImplementation(async () => {
      const observation = { state: 'completed', call, assetId: 'image-selected', question: '图里有什么？', content: '小狗和橙色球。' };
      const record = { imageObservation: observation }; turns[0]!.agentDecision = record as unknown as TestTurn['agentDecision'];
      return { record, observation };
    });
    fetchMock.mockResolvedValueOnce(streamResponse([{ tool_calls: [{ index: 0, ...call }] }], 'tool_calls'))
      .mockResolvedValueOnce(streamResponse([{ content: '可以让图中的小狗追球，保留当前首帧。' }]));
    const reply = await service.replyToTurn('conversation-1', 'turn-1', vi.fn());
    expect(reply.imageObservation?.content).toContain('橙色球');
    expect(videoUnderstanding.executeImageTool).toHaveBeenCalledExactlyOnceWith('conversation-1', 'turn-1', null, call, 'image-selected');
    const first = JSON.parse(fetchMock.mock.calls[0]![1].body);
    expect(first.tools.some((t: { function: { name: string } }) => t.function.name === 'understand_image')).toBe(true);
    const next = JSON.parse(fetchMock.mock.calls[1]![1].body);
    expect(next.messages.some((m: { role: string; content: string }) => m.role === 'tool' && m.content.includes('橙色球'))).toBe(true);
    expect(next.tools.some((t: { function: { name: string } }) => t.function.name === 'understand_image')).toBe(false);
    await service.replyToTurn('conversation-1', 'turn-1', vi.fn());
    expect(fetchMock).toHaveBeenCalledTimes(2); expect(createVideo).not.toHaveBeenCalled();
  });
  const call: AgentToolCall = { id: 'read-video-1', type: 'function', function: { name: 'understand_video',
    arguments: JSON.stringify({ taskId: 'source-video', mode: 'transcribe', question: '视频里说了什么？' }) } };
  function observed(state: 'completed' | 'failed' = 'completed') {
    videoUnderstanding.listSources.mockResolvedValue([{ taskId: 'source-video', assetId: 'asset-source', sourceTurnId: 'old', name: '原视频' }]);
    videoUnderstanding.executeTool.mockImplementation(async () => {
      const observation = { state, call, taskId: 'source-video', mode: 'transcribe', question: '视频里说了什么？',
        ...(state === 'completed' ? { assetId: 'asset-source', content: '欢迎来到公园。' } : { error: '模型不可用' }) };
      const record = { videoObservation: observation };
      turns[0]!.agentDecision = record as unknown as TestTurn['agentDecision'];
      return { record, observation };
    });
    fetchMock.mockImplementationOnce(async () => streamResponse([{ tool_calls: [{ index: 0, ...call }] }], 'tool_calls'));
    fetchMock.mockImplementationOnce(async () => streamResponse([{ content: state === 'completed' ? '视频中的原话是：欢迎来到公园。' : '本次读取失败，不能判断实际讲话。' }]));
  }
  it('用户只提出目标，由模型选择转写，再把真实回执交回Agent；历史重读不再执行', async () => {
    turns[0]!.prompt = '视频里的人说了什么？';
    observed();
    const reply = await service.replyToTurn('conversation-1', 'turn-1', vi.fn());
    expect(reply.assistantContent).toContain('欢迎来到公园');
    expect(videoUnderstanding.executeTool).toHaveBeenCalledExactlyOnceWith('conversation-1', 'turn-1', null, call, expect.any(Array), undefined);
    const first = JSON.parse(fetchMock.mock.calls[0]![1].body);
    expect(first.tools.some((tool: { function: { name: string } }) => tool.function.name === 'understand_video')).toBe(true);
    const next = JSON.parse(fetchMock.mock.calls[1]![1].body);
    expect(next.messages.find((message: { role: string }) => message.role === 'tool').content).toContain('欢迎来到公园');
    expect(next.tools.some((tool: { function: { name: string } }) => tool.function.name === 'understand_video')).toBe(false);
    await service.replyToTurn('conversation-1', 'turn-1', vi.fn());
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(createVideo).not.toHaveBeenCalled();
    expect((turns[0]!.agentDecision as unknown as { videoObservation: { state: string } }).videoObservation.state).toBe('completed');
  });
  it('有可读视频也不强制理解：模型直接沟通时只有原来的一次请求', async () => {
    videoUnderstanding.listSources.mockResolvedValue([{ taskId: 'source-video' }]);
    respond({ action: 'reply', intent: 'discuss', message: '可以把文字方案改得更简短。', prompt: null, goalTurnId: null });
    await service.replyToTurn('conversation-1', 'turn-1', vi.fn());
    expect(videoUnderstanding.executeTool).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('理解失败也给Agent真实失败回执，但禁止据此继续生成或重试理解', async () => {
    observed('failed');
    const reply = await service.replyToTurn('conversation-1', 'turn-1', vi.fn());
    expect(reply.assistantContent).toContain('读取失败');
    expect(JSON.parse(fetchMock.mock.calls[1]![1].body).tool_choice).toBe('none');
    expect(createVideo).not.toHaveBeenCalled();
    expect(videoUnderstanding.executeTool).toHaveBeenCalledTimes(1);
  });
});

it('历史接口保留参考图回复类型，不向页面暴露内部决策记录', async () => {
  const db = { conversation: { findUnique: vi.fn().mockResolvedValue({
    id: 'conversation-1', turns: [
      { ...newTurn('reply'), agentDecision: { kind: 'image_reply', state: 'completed', targetTurnId: 'original' }, run: null },
      { ...newTurn('ordinary'), run: null },
    ],
  }) } };
  const instance = new ConversationsService(db as unknown as PrismaService, {} as VideoTasksService,
    {} as ConfigService, {} as CreationRunsService, videoUnderstanding as unknown as VideoUnderstandingService);
  const history = await instance.findOne('conversation-1');
  expect(history.turns.map(turn => turn.isImageReply)).toEqual([true, false]);
  expect(history.turns[0]).not.toHaveProperty('agentDecision');
});

describe('首帧图片随用户轮次持久化', () => {
  function inputService(image: { type: string } | null = { type: 'image' }) {
    const db = {
      asset: { findUnique: vi.fn().mockResolvedValue(image) },
      conversation: { create: vi.fn().mockResolvedValue({ id: 'conversation-1', turns: [{ id: 'turn-1' }] }), findUnique: vi.fn().mockResolvedValue({ id: 'conversation-1', turns: [] }), update: vi.fn() },
      creationTurn: { create: vi.fn().mockResolvedValue({ id: 'turn-1' }) },
    };
    const runner = { start: vi.fn() };
    return { db, runner, instance: new ConversationsService(db as unknown as PrismaService, {} as VideoTasksService, {} as ConfigService, runner as unknown as CreationRunsService, videoUnderstanding as unknown as VideoUnderstandingService) };
  }
  const input = { autonomyConsent: 'one_image_one_video_4s', prompt: '让图片动起来', mode: 'agent', ratio: '16:9', firstFrameAssetId: 'image-a' } as const;
  it('同一对话串行：数据库中有未结束轮次时拒绝新增，不启动模型或生成', async () => {
    const { db, instance, runner } = inputService();
    db.conversation.findUnique.mockResolvedValueOnce({ id: 'conversation-1', turns: [{ id: 'busy-turn' }] });
    await expect(instance.addTurn('conversation-1', input)).rejects.toThrow('等待本轮结束');
    expect(db.creationTurn.create).not.toHaveBeenCalled(); expect(runner.start).not.toHaveBeenCalled();
    const filter = db.conversation.findUnique.mock.calls[0]![0].select.turns.where.OR;
    expect(filter).toContainEqual({ run: { is: { status: { in: ['queued', 'running', 'waiting_video'] } } } });
    expect(filter).toContainEqual({ generationTasks: { some: { status: { in: ['queued', 'running'] } } } });
    expect(filter).toContainEqual({ agentDecision: { path: '$.terminalFeedback.state', equals: 'processing' } });
  });
  it('同一对话检查和保存期间也串行，不同对话可提交；失败后释放占用', async () => {
    const { db, instance } = inputService();
    let finish!: (value: { type: string }) => void;
    db.asset.findUnique.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const first = instance.addTurn('conversation-1', input);
    await expect(instance.addTurn('conversation-1', input)).rejects.toThrow('等待本轮结束');
    await expect(instance.addTurn('conversation-2', input)).resolves.toMatchObject({ id: 'turn-1' });
    finish({ type: 'image' }); await first;
    db.conversation.findUnique.mockResolvedValueOnce(null);
    await expect(instance.addTurn('conversation-1', input)).rejects.toThrow('对话不存在');
    await expect(instance.addTurn('conversation-1', input)).resolves.toMatchObject({ id: 'turn-1' });
  });
  it('文字确认消息不创建运行或新生成许可，不能偷带换图/新授权', async () => {
    const { db, instance, runner } = inputService();
    await instance.addTurn('conversation-1', { prompt: '就用这张图生成', mode: 'agent', ratio: '16:9', imageReply: true, replyImageTurnId: 'original' });
    const data = db.creationTurn.create.mock.calls[0]![0].data;
    expect(data).toMatchObject({ generationConsent: false, firstFrameAssetId: null,
      agentDecision: { kind: 'image_reply', state: 'pending', targetTurnId: 'original' } });
    expect(data).not.toHaveProperty('run'); expect(runner.start).not.toHaveBeenCalled();
    await expect(instance.addTurn('conversation-1', { ...input, imageReply: true })).rejects.toThrow('不能同时');
    await expect(instance.addTurn('conversation-1', { prompt: '采用', mode: 'agent', ratio: '16:9', imageReply: true, generationConsent: 'single_video_4s' })).rejects.toThrow('不能同时');
  });
  it('Agent新请求缺明确范围授权时拒绝创建', async () => {
    const { db, instance } = inputService();
    await expect(instance.create({ ...input, autonomyConsent: undefined })).rejects.toThrow('明确授权');
    expect(db.conversation.create).not.toHaveBeenCalled();
  });
  it('自主授权与轮次一起保存固定额度，创建后启动且不沿用手动权限', async () => {
    const { db, instance, runner } = inputService();
    db.conversation.create.mockResolvedValueOnce({ id: 'conversation-1', turns: [{ id: 'turn-1' }] });
    await instance.create({ ...input, autonomyConsent: 'one_image_one_video_4s', generationConsent: 'single_video_4s' });
    expect(db.conversation.create.mock.calls[0]![0].data.turns.create).toMatchObject({ generationConsent: false,
      run: { create: { policy: { maxImages: 1, maxVideos: 1, maxDecisions: 4, duration: 4 }, steps: [] } } });
    expect(runner.start).toHaveBeenCalledExactlyOnceWith('turn-1');
  });
  it('新对话和追加轮次均保存相同资产引用，不复制图片内容', async () => {
    const { db, instance } = inputService();
    await instance.create(input);
    expect(db.conversation.create.mock.calls[0]![0].data.turns.create.firstFrameAssetId).toBe('image-a');
    await instance.addTurn('conversation-1', input);
    expect(db.creationTurn.create.mock.calls[0]![0].data.firstFrameAssetId).toBe('image-a');
  });
  it('移除图片保存null，不从数据库隐式找上一张', async () => {
    const { db, instance } = inputService();
    await instance.create({ ...input, firstFrameAssetId: null });
    expect(db.conversation.create.mock.calls[0]![0].data.turns.create.firstFrameAssetId).toBeNull();
    expect(db.asset.findUnique).not.toHaveBeenCalled();
  });
  it.each([null, { type: 'video' }, { type: 'audio' }])('无效引用不创建对话或轮次', async image => {
    const { db, instance } = inputService(image);
    await expect(instance.create(input)).rejects.toThrow('不是图片资产');
    await expect(instance.addTurn('conversation-1', input)).rejects.toThrow('不是图片资产');
    expect(db.conversation.create).not.toHaveBeenCalled();
    expect(db.creationTurn.create).not.toHaveBeenCalled();
  });
});

describe('自主参考图反馈迭代', () => {
  const input = { prompt: '球换成足球，其它尽量不变', mode: 'agent', ratio: '16:9', firstFrameAssetId: 'source-image',
    sourceImageTurnId: 'old-turn', autonomyConsent: 'one_image_one_video_4s' } as const;
  function fixture() {
    const source = { id: 'old-turn', generationPrompt: '小狗追球，镜头缓慢推进，午后暖光',
      run: { status: 'awaiting_image_approval', stopRequested: false }, referenceImage: { status: 'succeeded', assetId: 'source-image' } };
    const persisted: unknown[] = [];
    const runner = { start: vi.fn() };
    const db = {
      asset: { findUnique: vi.fn().mockResolvedValue({ type: 'image' }) },
      conversation: { findUnique: vi.fn().mockResolvedValue({ id: 'conversation-1', turns: [] }), update: vi.fn() },
      creationTurn: {
        findFirst: vi.fn(async (_query: unknown): Promise<typeof source | null> => structuredClone(source)),
        create: vi.fn(async ({ data }) => { const saved = { id: 'new-turn', ...data }; persisted.push(saved); return saved; }),
      },
      creationRun: { updateMany: vi.fn(async ({ data }) => { Object.assign(source.run, data); return { count: 1 }; }) },
    };
    // 模拟事务的提交/回滚边界，不触碰真实数据库。
    const transaction = vi.fn(async (work: (tx: typeof db) => Promise<unknown>) => {
      const before = structuredClone(source.run);
      try { return await work(db); }
      catch (error) { Object.assign(source.run, before); persisted.length = 0; throw error; }
    });
    const instance = new ConversationsService({ ...db, $transaction: transaction } as unknown as PrismaService,
      {} as VideoTasksService, {} as ConfigService, runner as unknown as CreationRunsService, videoUnderstanding as unknown as VideoUnderstandingService);
    return { db, source, persisted, runner, instance, transaction };
  }
  it('从指定轮次取实际图片和视频要求，原子停止旧流程并保存新授权，提交后才启动', async () => {
    const f = fixture();
    const saved = await f.instance.addTurn('conversation-1', input);
    expect(f.db.creationTurn.findFirst.mock.calls[0]![0]).toMatchObject({ where: { id: 'old-turn', conversationId: 'conversation-1' } });
    expect(saved).toMatchObject({ firstFrameAssetId: 'source-image', generationConsent: false,
      run: { create: { policy: { maxImages: 1, maxVideos: 1, maxDecisions: 4 }, steps: [] } } });
    expect(saved.prompt).toContain(f.source.generationPrompt);
    expect(saved.prompt).toContain(input.prompt);
    expect(f.source.run).toMatchObject({ status: 'stopped', stopRequested: true });
    expect(f.runner.start).toHaveBeenCalledExactlyOnceWith('new-turn');
    expect(f.runner.start.mock.invocationCallOrder[0]).toBeGreaterThan(f.db.conversation.update.mock.invocationCallOrder[0]!);
    expect(fetchMock).not.toHaveBeenCalled(); expect(createVideo).not.toHaveBeenCalled();
  });
  it('没有新授权、引用不属于本对话或换了图片时拒绝，不停止原运行', async () => {
    const f = fixture();
    await expect(f.instance.addTurn('conversation-1', { ...input, autonomyConsent: undefined })).rejects.toThrow('明确授权');
    f.db.creationTurn.findFirst.mockResolvedValueOnce(null);
    await expect(f.instance.addTurn('conversation-1', input)).rejects.toThrow('不可修改');
    await expect(f.instance.addTurn('conversation-1', { ...input, firstFrameAssetId: 'other-image' })).rejects.toThrow('不可修改');
    expect(f.source.run.status).toBe('awaiting_image_approval'); expect(f.persisted).toHaveLength(0);
    expect(f.runner.start).not.toHaveBeenCalled();
  });
  it('与采用图片发生状态冲突时回滚新轮次，不启动新生成', async () => {
    const f = fixture(); f.db.creationRun.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(f.instance.addTurn('conversation-1', input)).rejects.toThrow('状态已变化');
    expect(f.persisted).toHaveLength(0); expect(f.source.run.status).toBe('awaiting_image_approval');
    expect(f.runner.start).not.toHaveBeenCalled();
  });
});

describe('引用成功视频的方案快照', () => {
  const input = { autonomyConsent: 'one_image_one_video_4s', prompt: '镜头再近一点，先给方案', mode: 'agent', ratio: '9:16', firstFrameAssetId: null, sourceTaskId: 'source-a' } as const;
  const snapshot = { sourceTaskId: 'source-a', sourceTurnId: 'old-a', prompt: '原视频实际使用的生成描述', ratio: '16:9', firstFrameAssetId: 'ai-frame' };
  function fixture() {
    const db = {
      asset: { findUnique: vi.fn().mockResolvedValue({ type: 'image' }) },
      conversation: { findUnique: vi.fn().mockResolvedValue({ id: 'conversation-1', turns: [] }), update: vi.fn(), create: vi.fn() },
      generationTask: { findFirst: vi.fn().mockResolvedValue({ id: 'source-a', prompt: snapshot.prompt, ratio: '16:9',
        turn: { id: 'old-a', firstFrameAssetId: 'uploaded-frame', referenceImage: { status: 'succeeded', assetId: 'ai-frame' } } }) },
      creationTurn: { create: vi.fn(async ({ data }) => ({ id: 'new-turn', ...data })) },
    };
    const instance = new ConversationsService(db as unknown as PrismaService, {} as VideoTasksService, {} as ConfigService, { start: vi.fn() } as unknown as CreationRunsService, videoUnderstanding as unknown as VideoUnderstandingService);
    return { db, instance };
  }
  it('只查本对话成功video，冻结任务实际prompt，不相信客户端伪造的快照', async () => {
    const { db, instance } = fixture();
    const spoofed = { ...input, videoReference: { prompt: '客户端伪造的原方案' } };
    const saved = await instance.addTurn('conversation-1', spoofed);
    expect(db.generationTask.findFirst.mock.calls[0]![0].where).toEqual({ id: 'source-a', kind: 'video', status: 'succeeded', turn: { conversationId: 'conversation-1' } });
    expect(saved).toMatchObject({ id: 'new-turn', prompt: input.prompt, videoReference: snapshot, firstFrameAssetId: null, ratio: '9:16', generationConsent: false });
    expect(createVideo).not.toHaveBeenCalled(); expect(fetchMock).not.toHaveBeenCalled();
  });
  it.each(['另一对话', '未成功', '不是视频', '已删除'])('%s的来源在查询边界不可见时拒绝，不保存或执行', async () => {
    const { db, instance } = fixture(); db.generationTask.findFirst.mockResolvedValueOnce(null);
    await expect(instance.addTurn('conversation-1', input)).rejects.toThrow('不属于当前对话或尚未成功');
    expect(db.creationTurn.create).not.toHaveBeenCalled(); expect(fetchMock).not.toHaveBeenCalled();
  });
  it('来源无AI首帧时冻结原上传图，当前轮次仍允许显式换图', async () => {
    const { db, instance } = fixture();
    db.generationTask.findFirst.mockResolvedValueOnce({ id: 'source-a', prompt: snapshot.prompt, ratio: '16:9',
      turn: { id: 'old-a', firstFrameAssetId: 'uploaded-frame', referenceImage: null } });
    const saved = await instance.addTurn('conversation-1', { ...input, firstFrameAssetId: 'new-frame' });
    expect(saved).toMatchObject({ firstFrameAssetId: 'new-frame', videoReference: { firstFrameAssetId: 'uploaded-frame' } });
  });
  it('新对话和直接生成模式不能偷带引用', async () => {
    const { db, instance } = fixture();
    await expect(instance.create(input)).rejects.toThrow('当前已有对话');
    await expect(instance.addTurn('conversation-1', { ...input, mode: 'video' })).rejects.toThrow('只支持Agent模式');
    expect(db.generationTask.findFirst).not.toHaveBeenCalled(); expect(db.creationTurn.create).not.toHaveBeenCalled();
  });
  it.each(['', ' ', 1, 'x'.repeat(101)])('来源ID%j非法时在入口拒绝', async sourceTaskId => {
    const { db, instance } = fixture();
    await expect(instance.addTurn('conversation-1', { ...input, sourceTaskId: sourceTaskId as string })).rejects.toThrow('有效任务ID');
    expect(db.generationTask.findFirst).not.toHaveBeenCalled();
  });
  it('旧来源不在历史时，仍根据新轮次保存的快照给出方案，不执行生成', async () => {
    turns = [newTurn('turn-1', { prompt: input.prompt, videoReference: snapshot, generationConsent: false })];
    respond(decision({ action: 'prepare_video', intent: 'preview', prompt: '镜头更近的新方案' }));
    expect((await service.replyToTurn('conversation-1', 'turn-1', vi.fn())).action).toBe('prepare_video');
    const messages = JSON.parse(fetchMock.mock.calls[0]![1].body).messages;
    expect(JSON.parse(messages[1].content).videoReference).toEqual(snapshot);
    expect(messages[0].content).toContain('不是视频画面');
    expect(createVideo).not.toHaveBeenCalled();
  });
  it('新引用不能借用来源旧目标，即使首帧和比例相同也拒绝', async () => {
    turns[0]!.assistantContent = '来源旧方案';
    turns[0]!.agentDecision = decision();
    turns.push(newTurn('continued', { videoReference: snapshot }));
    respond(decision());
    await expect(service.replyToTurn('conversation-1', 'continued', vi.fn())).rejects.toThrow('模型决策解析失败');
    expect(createVideo).not.toHaveBeenCalled(); expect(updateMany).not.toHaveBeenCalled();
  });
  it('明确生成且引用新目标时只执行新轮次，原目标不被占用或覆盖', async () => {
    turns[0]!.assistantContent = '原方案'; turns[0]!.generationPrompt = '旧描述';
    turns.push(newTurn('continued', { videoReference: snapshot, prompt: '按新要求生成视频' }));
    respond(decision({ goalTurnId: 'continued' }));
    expect((await service.replyToTurn('conversation-1', 'continued', vi.fn())).task?.taskId).toBe('task-1');
    expect(createVideo).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ turnId: 'continued' }), { agentExecution: true });
    expect(turns[0]!.executionClaimedAt).toBeNull(); expect(turns[0]!.generationPrompt).toBe('旧描述');
  });
});

describe('正文实时转发与正式结果边界', () => {
  it('结束前逐段转发正文，不提前落库；结束后不重复追加全文', async () => {
    const stream = controlledStream();
    fetchMock.mockResolvedValueOnce(stream.response);
    const onDelta = vi.fn();
    const reply = service.replyToTurn('conversation-1', 'turn-1', onDelta);

    stream.delta({ content: '一只橘猫' });
    await vi.waitFor(() => expect(onDelta).toHaveBeenCalledExactlyOnceWith('一只橘猫'));
    expect(turns[0]!.assistantContent).toBeNull();
    expect(updateMany).not.toHaveBeenCalled();

    stream.delta({ content: '在玩球' });
    await vi.waitFor(() => expect(onDelta.mock.calls).toEqual([['一只橘猫'], ['在玩球']]));
    expect(createVideo).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();

    stream.finish();
    expect((await reply).assistantContent).toBe('一只橘猫在玩球');
    expect(turns[0]!.assistantContent).toBe('一只橘猫在玩球');
    expect(onDelta).toHaveBeenCalledTimes(2);
    expect(createVideo).not.toHaveBeenCalled();
  });

  it('正文已经显示但缺少正常结束标记时，不保存正式结果或执行任务', async () => {
    const stream = controlledStream();
    fetchMock.mockResolvedValueOnce(stream.response);
    const onDelta = vi.fn();
    const rejection = expect(service.replyToTurn('conversation-1', 'turn-1', onDelta))
      .rejects.toThrow('未完整结束');
    stream.delta({ content: '尚未写完的回复' });
    await vi.waitFor(() => expect(onDelta).toHaveBeenCalledWith('尚未写完的回复'));
    stream.close();
    await rejection;
    expect(updateMany).not.toHaveBeenCalled();
    expect(createVideo).not.toHaveBeenCalled();

    // 失败后释放本轮处理锁，可以重新请求；不会因为展示过草稿就当作已保存。
    respond(decision({ action: 'reply', intent: 'discuss', message: '完整回复', prompt: null, goalTurnId: null }));
    expect((await service.replyToTurn('conversation-1', 'turn-1', vi.fn())).assistantContent).toBe('完整回复');
  });

  it('只转发工具的文字草稿，不转发JSON；即使参数已收齐也等正常结束才执行', async () => {
    const stream = controlledStream();
    fetchMock.mockResolvedValueOnce(stream.response)
      .mockResolvedValueOnce(streamResponse([{ content: '视频任务已提交' }]));
    const onDelta = vi.fn();
    const reply = service.replyToTurn('conversation-1', 'turn-1', onDelta);
    const call = nativeCall();
    stream.delta({ tool_calls: [{ index: 0, ...call }] });
    // 后续正文抵达，证明前面的工具参数已经经过解析，但还没收到结束标记。
    stream.delta({ content: '正在准备生成请求' });
    await vi.waitFor(() => expect(onDelta.mock.calls).toEqual([['小猫在客厅玩球'], ['\n\n正在准备生成请求']]));
    expect(updateMany).not.toHaveBeenCalled();
    expect(createVideo).not.toHaveBeenCalled();

    stream.finish('tool_calls');
    expect((await reply).task?.taskId).toBe('task-1');
    expect(createVideo).toHaveBeenCalledTimes(1);
    expect(onDelta).toHaveBeenCalledTimes(2);
  });

  it.each(['prepare_image', 'prepare_video', 'generate_video', 'clarify_video'])('%s没有content时也在结束前转发文字，不提前保存或执行', async name => {
    const stream = controlledStream();
    fetchMock.mockResolvedValueOnce(stream.response)
      .mockResolvedValueOnce(streamResponse([{ content: '任务已提交' }]));
    const onDelta = vi.fn();
    const pending = service.replyToTurn('conversation-1', 'turn-1', onDelta);
    const field = name === 'prepare_image' ? 'imagePrompt' : name === 'clarify_video' ? 'message' : 'prompt';
    const args: Record<string, string> = { [field]: '一只小狗在草地上', message: '请确认方案', goalTurnId: 'turn-1' };
    if (name === 'clarify_video') { args.message = '一只小狗在草地上'; args.intent = 'preview'; }
    else { args.prompt ??= '小狗在草地上奔跑'; }
    const json = JSON.stringify(args);
    const split = json.indexOf('小狗');
    stream.delta({ tool_calls: [{ index: 0, id: 'call-stream', type: 'function', function: { name, arguments: json.slice(0, split) } }] });
    await vi.waitFor(() => expect(onDelta).toHaveBeenCalledExactlyOnceWith('一只'));
    stream.delta({ tool_calls: [{ index: 0, function: { arguments: json.slice(split, split + 2) } }] });
    await vi.waitFor(() => expect(onDelta.mock.calls).toEqual([['一只'], ['小狗']]));
    expect(updateMany).not.toHaveBeenCalled();
    expect(createVideo).not.toHaveBeenCalled();
    stream.delta({ tool_calls: [{ index: 0, function: { arguments: json.slice(split + 2) } }] });
    await vi.waitFor(() => expect(onDelta.mock.calls.flat().join('')).toBe('一只小狗在草地上'));
    expect(updateMany).not.toHaveBeenCalled();
    stream.finish('tool_calls');
    const result = await pending;
    expect(result.assistantContent).toBeTruthy();
    expect(onDelta.mock.calls.flat().join('')).toBe('一只小狗在草地上');
    expect(createVideo).toHaveBeenCalledTimes(name === 'generate_video' ? 1 : 0);
  });

  it('工具文字已展示但流被截断时，不落库、不生成', async () => {
    const stream = controlledStream();
    fetchMock.mockResolvedValueOnce(stream.response);
    const onDelta = vi.fn();
    const failed = expect(service.replyToTurn('conversation-1', 'turn-1', onDelta)).rejects.toThrow('未完整结束');
    stream.delta({ tool_calls: [{ index: 0, id: 'call-cut', type: 'function', function: { name: 'generate_video', arguments: '{"prompt":"小狗追球' } }] });
    await vi.waitFor(() => expect(onDelta).toHaveBeenCalledExactlyOnceWith('小狗追球'));
    stream.close();
    await failed;
    expect(updateMany).not.toHaveBeenCalled();
    expect(createVideo).not.toHaveBeenCalled();
  });

  it('工具文字已展示但最终目标校验失败时，仍不落库或执行', async () => {
    const stream = controlledStream();
    fetchMock.mockResolvedValueOnce(stream.response);
    const onDelta = vi.fn();
    const failed = expect(service.replyToTurn('conversation-1', 'turn-1', onDelta)).rejects.toThrow('模型决策解析失败');
    const call = nativeCall(decision({ goalTurnId: '不存在的目标' }));
    stream.delta({ tool_calls: [{ index: 0, ...call }] });
    await vi.waitFor(() => expect(onDelta).toHaveBeenCalledExactlyOnceWith('小猫在客厅玩球'));
    stream.finish('tool_calls');
    await failed;
    expect(updateMany).not.toHaveBeenCalled();
    expect(createVideo).not.toHaveBeenCalled();
  });

  it('页面展示回调异常不阻止后台保存，也不重试模型或生成', async () => {
    respond(decision({ action: 'reply', intent: 'discuss', message: '后台完整回复', prompt: null, goalTurnId: null }));
    const reply = await service.replyToTurn('conversation-1', 'turn-1', () => {
      throw new Error('浏览器连接已关闭');
    });
    expect(reply.assistantContent).toBe('后台完整回复');
    expect(turns[0]!.assistantContent).toBe('后台完整回复');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(createVideo).not.toHaveBeenCalled();
  });
});

describe('明确决策与执行权限', () => {
  it('有原图时允许prepare_image准备修改方案，但不执行图片或视频生成', async () => {
    turns[0]!.firstFrameAssetId = 'original-image';
    respond(decision({ action: 'prepare_image', intent: 'preview', imagePrompt: '把球换成黑白足球，尽量保持小狗和场景不变' }));
    const reply = await service.replyToTurn('conversation-1', 'turn-1', vi.fn());
    expect(reply).toMatchObject({ action: 'prepare_image', referenceImage: null, task: null });
    expect(turns[0]!.firstFrameAssetId).toBe('original-image');
    expect(fetchMock).toHaveBeenCalledTimes(1); // 只有文本模型，没有Seedream调用。
    expect(createVideo).not.toHaveBeenCalled();
    await expect(service.confirmGeneration('conversation-1', 'turn-1')).rejects.toThrow('先生成并查看参考图');
  });
  it('prepare_image仅保存静态首帧与动作方案，不调用任何视频生成；无图不能绕过确认', async () => {
    respond(decision({ action: 'prepare_image', intent: 'preview', imagePrompt: '小猫坐在红球旁，午后客厅' }));
    const reply = await service.replyToTurn('conversation-1', 'turn-1', vi.fn());
    expect(reply).toMatchObject({ action: 'prepare_image', imagePrompt: '小猫坐在红球旁，午后客厅', referenceImage: null });
    expect(createVideo).not.toHaveBeenCalled();
    await expect(service.confirmGeneration('conversation-1', 'turn-1')).rejects.toThrow('先生成并查看参考图');
    expect(createVideo).not.toHaveBeenCalled();
  });
  it('参考图成功后仍不自动生成，明确点击视频按钮只提交一次', async () => {
    turns[0] = newTurn('turn-1', { assistantContent: '参考图方案', generationPrompt: '小猫玩球',
      agentDecision: decision({ action: 'prepare_image', intent: 'preview', imagePrompt: '小猫坐在球前' }),
      referenceImage: { turnId: 'turn-1', status: 'succeeded', assetId: 'ai-image', errorMessage: null } });
    expect((await service.replyToTurn('conversation-1', 'turn-1', vi.fn())).task).toBeNull();
    expect(createVideo).not.toHaveBeenCalled();
    await service.confirmGeneration('conversation-1', 'turn-1');
    await service.confirmGeneration('conversation-1', 'turn-1');
    expect(createVideo).toHaveBeenCalledTimes(1);
  });
  it('首次请求只有用户需求，没有决策、任务或历史工具结果', async () => {
    respond(decision({ action: 'reply', intent: 'discuss', message: '你好！', prompt: null, goalTurnId: null }));
    await service.replyToTurn('conversation-1', 'turn-1', vi.fn());
    const body = JSON.parse(fetchMock.mock.calls[0]![1].body);
    expect(body.messages.map((message: { role: string }) => message.role)).toEqual(['system', 'user', 'user']);
    expect(JSON.parse(body.messages[2].content)).toEqual({ videoSources: [] });
    expect(JSON.parse(body.messages[1].content)).toMatchObject({
      turnId: 'turn-1', prompt: '生成猫的视频',
      previousDecision: null, executionResult: null, executionClaimedAt: null,
    });
    expect(createVideo).not.toHaveBeenCalled();
  });

  it('问候只回复，不执行；不向页面泄露JSON片段', async () => {
    respond(decision({ action: 'reply', intent: 'discuss', message: '你好！', prompt: null, goalTurnId: null }));
    const onDelta = vi.fn();
    const reply = await service.replyToTurn('conversation-1', 'turn-1', onDelta);
    expect(reply.action).toBe('reply');
    expect(reply.task).toBeNull();
    expect(createVideo).not.toHaveBeenCalled();
    expect(onDelta).toHaveBeenCalledExactlyOnceWith('你好！');
    const body = JSON.parse(fetchMock.mock.calls[0]![1].body as string);
    expect(body.response_format).toBeUndefined();
    expect(body.tool_choice).toBe('auto');
    expect(body.tools.map((tool: { function: { name: string } }) => tool.function.name))
      .toEqual(['prepare_image', 'generate_video', 'prepare_video', 'clarify_video']);
  });
  it('明确生成由后端执行一次，返回真实taskId', async () => {
    respond(decision());
    const reply = await service.replyToTurn('conversation-1', 'turn-1', vi.fn());
    expect(reply.task).toEqual({ taskId: 'task-1', status: 'queued' });
    expect(reply.executionState).toBe('submitted');
    expect(createVideo).toHaveBeenCalledExactlyOnceWith(
      { turnId: 'turn-1', prompt: '小猫在客厅玩球', ratio: '16:9' }, { agentExecution: true });
    expect(turns[0]!.executionClaimedAt).toBeInstanceOf(Date);
    const record = readToolRecord(turns[0]!.agentDecision)!;
    expect(record.call.id).toBe('call-test');
    expect(record.call.function.name).toBe('generate_video');
    // 新记录不再保存任务状态副本；下面检查发给模型的真实查询结果。
    expect(record).not.toHaveProperty('result');
    const feedbackRequest = JSON.parse(fetchMock.mock.calls[1]![1].body);
    expect(feedbackRequest.tool_choice).toBe('none');
    expect(feedbackRequest.messages).toContainEqual(expect.objectContaining({
      role: 'assistant', tool_calls: [record.call],
    }));
    const toolMessage = feedbackRequest.messages.find((item: { role: string }) => item.role === 'tool');
    expect(toolMessage.tool_call_id).toBe(record.call.id);
    expect(JSON.parse(toolMessage.content)).toMatchObject({ taskId: 'task-1', taskStatus: 'queued' });
  });
  it('先看方案不执行，主动确认后只执行一次', async () => {
    respond(decision({ action: 'prepare_video', intent: 'preview' }));
    const reply = await service.replyToTurn('conversation-1', 'turn-1', vi.fn());
    expect(reply.action).toBe('prepare_video');
    expect(createVideo).not.toHaveBeenCalled();
    await service.confirmGeneration('conversation-1', 'turn-1');
    await service.confirmGeneration('conversation-1', 'turn-1');
    expect(createVideo).toHaveBeenCalledTimes(1);
  });
  it('模型选择生成但应用未记录范围告知时，降为方案确认', async () => {
    turns[0]!.generationConsent = false;
    respond(decision());
    expect((await service.replyToTurn('conversation-1', 'turn-1', vi.fn())).action).toBe('prepare_video');
    expect(createVideo).not.toHaveBeenCalled();
  });
  it('明确生成的目标补充风格后可延续执行，不重复确认', async () => {
    turns[0]!.agentDecision = decision({ action: 'reply', prompt: null, message: '希望什么主体？' });
    turns[0]!.assistantContent = '希望什么主体？';
    turns.push(newTurn('turn-2', { prompt: '动画小猫玩球' }));
    respond(decision());
    const reply = await service.replyToTurn('conversation-1', 'turn-2', vi.fn());
    expect(reply.task?.taskId).toBe('task-1');
    expect(turns[0]!.executionClaimedAt).not.toBeNull();
    expect(turns[1]!.executionClaimedAt).not.toBeNull();
  });
  it('同一张首帧可随澄清延续，模型只收到图片ID而非文件或看图结果', async () => {
    turns[0]!.firstFrameAssetId = 'image-a';
    turns[0]!.agentDecision = decision({ action: 'reply', prompt: null, message: '怎么动起来？' });
    turns[0]!.assistantContent = '怎么动起来？';
    turns.push(newTurn('turn-2', { prompt: '镜头缓慢推进', firstFrameAssetId: 'image-a' }));
    respond(decision());
    expect((await service.replyToTurn('conversation-1', 'turn-2', vi.fn())).task?.taskId).toBe('task-1');
    const messages = JSON.parse(fetchMock.mock.calls[0]![1].body).messages;
    expect(messages.filter((item: { role: string; content: string }) => item.role === 'user' && JSON.parse(item.content).turnId)
      .map((item: { content: string }) => JSON.parse(item.content).firstFrameAssetId)).toEqual(['image-a', 'image-a']);
    expect(messages[0].content).toContain('你只收到图片ID');
  });
  it('最新产物是B时，新轮次显式选A，模型上下文和执行仍绑定新轮次的A', async () => {
    turns = ['a', 'b'].map(id => newTurn(id, { assistantContent: `参考图${id}`,
      generationConsent: false,
      agentDecision: decision({ action: 'prepare_image', intent: 'preview', goalTurnId: id, imagePrompt: `静态图${id}` }),
      referenceImage: { turnId: id, status: 'succeeded', assetId: `image-${id}`, errorMessage: null } }));
    turns.push(newTurn('continued', { firstFrameAssetId: 'image-a', prompt: '用选中的A生成视频' }));
    respond(decision({ goalTurnId: 'continued' }));
    await service.replyToTurn('conversation-1', 'continued', vi.fn());
    const messages = JSON.parse(fetchMock.mock.calls[0]![1].body).messages;
    const facts = messages.filter((item: { role: string }) => item.role === 'user')
      .map((item: { content: string }) => JSON.parse(item.content));
    expect(facts[1].referenceImage.assetId).toBe('image-b');
    expect(facts[2].firstFrameAssetId).toBe('image-a');
    expect(createVideo).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ turnId: 'continued' }), { agentExecution: true });
    expect(turns[0]!.executionClaimedAt).toBeNull();
    expect(turns[1]!.executionClaimedAt).toBeNull();
  });
  it.each(['image-b', null])('替换/移除首帧%s后不能借用旧图授权', async firstFrameAssetId => {
    turns[0]!.firstFrameAssetId = 'image-a';
    turns[0]!.agentDecision = decision({ action: 'reply', prompt: null });
    turns[0]!.assistantContent = '追问';
    turns.push(newTurn('turn-2', { firstFrameAssetId }));
    respond(decision());
    await expect(service.replyToTurn('conversation-1', 'turn-2', vi.fn())).rejects.toThrow('决策解析失败');
    expect(createVideo).not.toHaveBeenCalled();
    expect(turns.every(turn => turn.executionClaimedAt === null)).toBe(true);
  });
  it('预览目标补充风格后仍保持待确认', async () => {
    turns[0]!.agentDecision = decision({ action: 'prepare_video', intent: 'preview' });
    turns[0]!.assistantContent = '先看方案';
    turns.push(newTurn('turn-2', { prompt: '动画风格' }));
    respond(decision({ action: 'prepare_video', intent: 'preview' }));
    expect((await service.replyToTurn('conversation-1', 'turn-2', vi.fn())).action).toBe('prepare_video');
    expect(createVideo).not.toHaveBeenCalled();
  });
  it('不能借用预览目标ID取得自动执行权限', async () => {
    turns[0]!.agentDecision = decision({ action: 'prepare_video', intent: 'preview' });
    turns[0]!.assistantContent = '看方案';
    turns.push(newTurn('turn-2'));
    respond(decision());
    await expect(service.replyToTurn('conversation-1', 'turn-2', vi.fn())).rejects.toThrow('决策解析失败');
    expect(createVideo).not.toHaveBeenCalled();
  });
  it('已经占用的目标不能被后续偏好再次执行', async () => {
    turns[0]!.agentDecision = decision();
    turns[0]!.assistantContent = '原目标';
    turns[0]!.executionClaimedAt = new Date();
    turns.push(newTurn('turn-2'));
    respond(decision());
    expect((await service.replyToTurn('conversation-1', 'turn-2', vi.fn())).executionState).toBe('unconfirmed');
    expect(createVideo).not.toHaveBeenCalled();
  });
  it('旧有效描述可手动确认，普通旧正文不可执行', async () => {
    turns[0]!.assistantContent = '普通旧回复';
    await expect(service.confirmGeneration('conversation-1', 'turn-1')).rejects.toThrow('没有完整');
    turns[0]!.generationPrompt = '旧版有效描述';
    await service.confirmGeneration('conversation-1', 'turn-1');
    expect(createVideo).toHaveBeenCalledTimes(1);
  });
  it('重发reply只读保存结果，不再次调用模型或生成', async () => {
    respond(decision());
    await service.replyToTurn('conversation-1', 'turn-1', vi.fn());
    await service.replyToTurn('conversation-1', 'turn-1', vi.fn());
    expect(fetchMock).toHaveBeenCalledTimes(2); // 决策一次，提交结果说明一次。
    expect(createVideo).toHaveBeenCalledTimes(1);
  });
  it('两个服务实例并发确认同一目标，也仅一次生成', async () => {
    turns[0]!.assistantContent = '方案';
    turns[0]!.generationPrompt = '猫玩球';
    turns[0]!.agentDecision = decision({ action: 'prepare_video', intent: 'preview' });
    const other = new ConversationsService(prisma as unknown as PrismaService,
      { create: createVideo } as unknown as VideoTasksService, {} as ConfigService, {} as CreationRunsService, videoUnderstanding as unknown as VideoUnderstandingService);
    const results = await Promise.allSettled([service.confirmGeneration('conversation-1', 'turn-1'),
      other.confirmGeneration('conversation-1', 'turn-1')]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(result => result.status === 'rejected')).toHaveLength(1);
    expect(createVideo).toHaveBeenCalledTimes(1);
  });
  it('已有旧任务但没有新版占用标记时，也不能再创建任务', async () => {
    Object.assign(turns[0]!, {
      assistantContent: '原方案', generationPrompt: '猫在玩球',
      generationTasks: [{ id: 'old-task', status: 'succeeded' }],
    });
    const reply = await service.confirmGeneration('conversation-1', 'turn-1');
    expect(reply.task?.taskId).toBe('old-task');
    expect(createVideo).not.toHaveBeenCalled();
  });
  it('澄清目标刚被占用、当前轮次尚未标记时，并发确认也不能另拿一次额度', async () => {
    Object.assign(turns[0]!, {
      assistantContent: '希望什么风格？',
      agentDecision: decision({ action: 'reply', prompt: null }),
    });
    turns.push(newTurn('turn-2', {
      assistantContent: '方案', generationPrompt: '猫在玩球', agentDecision: decision(),
    }));
    let release!: () => void;
    let entered!: () => void;
    const waiting = new Promise<void>(resolve => { entered = resolve; });
    prisma.creationTurn.update.mockImplementationOnce(async args => {
      entered();
      await new Promise<void>(resolve => { release = resolve; });
      const turn = turns.find(item => item.id === args.where.id)!;
      Object.assign(turn, args.data);
      return turn;
    });
    const first = service.confirmGeneration('conversation-1', 'turn-2');
    await waiting;
    const other = new ConversationsService(prisma as unknown as PrismaService,
      { create: createVideo } as unknown as VideoTasksService, {} as ConfigService, {} as CreationRunsService, videoUnderstanding as unknown as VideoUnderstandingService);
    await expect(other.confirmGeneration('conversation-1', 'turn-2')).rejects.toThrow('该对话正在处理');
    expect(createVideo).not.toHaveBeenCalled();
    release();
    await first;
    expect(createVideo).toHaveBeenCalledTimes(1);
    expect(turns[1]!.executionError).toBeNull();
  });
  it('原执行目标中间转为预览后，不允许跳回旧授权自动生成', async () => {
    Object.assign(turns[0]!, {
      assistantContent: '希望什么风格？',
      agentDecision: decision({ action: 'reply', prompt: null }),
    });
    turns.push(newTurn('turn-2', {
      assistantContent: '先看方案',
      agentDecision: decision({ action: 'prepare_video', intent: 'preview', goalTurnId: 'turn-2' }),
    }));
    turns.push(newTurn('turn-3'));
    respond(decision());
    await expect(service.replyToTurn('conversation-1', 'turn-3', vi.fn())).rejects.toThrow('决策解析失败');
    expect(createVideo).not.toHaveBeenCalled();
  });
  it('提交超时保留占用与错误，重发和确认均不再次付费', async () => {
    createVideo.mockRejectedValue(new Error('timeout'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    respond(decision());
    const reply = await service.replyToTurn('conversation-1', 'turn-1', vi.fn());
    expect(reply.executionState).toBe('unconfirmed');
    expect(reply.executionError).toContain('不会自动重试');
    await service.confirmGeneration('conversation-1', 'turn-1');
    expect(createVideo).toHaveBeenCalledTimes(1);
    log.mockRestore();
  });
  it('保存决策但未执行的状态，重读不会自动补执行', async () => {
    Object.assign(turns[0]!, { assistantContent: '保存的描述', generationPrompt: '猫玩球', agentDecision: decision() });
    expect((await service.replyToTurn('conversation-1', 'turn-1', vi.fn())).executionState).toBe('idle');
    expect(createVideo).not.toHaveBeenCalled();
  });
  it.each([
    ['参数不是JSON', 'generate_video', '{broken'],
    ['缺少参数', 'generate_video', JSON.stringify({ message: '猫玩球' })],
    ['未知工具', 'delete_video', nativeCall().function.arguments],
    ['未知目标', 'generate_video', nativeCall(decision({ goalTurnId: 'foreign-turn' })).function.arguments],
    ['多余参数', 'generate_video', JSON.stringify({ ...JSON.parse(nativeCall().function.arguments), duration: 30 })],
    ['空描述', 'generate_video', nativeCall(decision({ prompt: null })).function.arguments],
  ])('%s明确报决策错误，不伪装为需求不全', async (_label, name, args) => {
    respondNative({ ...nativeCall(), function: { name, arguments: args } });
    await expect(service.replyToTurn('conversation-1', 'turn-1', vi.fn())).rejects.toThrow('决策解析失败');
    expect(createVideo).not.toHaveBeenCalled();
    expect(turns[0]!.assistantContent).toBeNull();
  });
  it('只有自然语言画面描述时只作为回复，不猜测为已授权工具', async () => {
    respond(decision({ action: 'reply', intent: 'discuss', message: '一只小猫在玩球', prompt: null, goalTurnId: null }));
    const reply = await service.replyToTurn('conversation-1', 'turn-1', vi.fn());
    expect(reply.action).toBe('reply');
    expect(reply.generationPrompt).toBeNull();
    expect(createVideo).not.toHaveBeenCalled();
  });
  it.each(['length', 'content_filter'])('以%s结束不保存或执行', async finish => {
    respond(decision(), finish);
    await expect(service.replyToTurn('conversation-1', 'turn-1', vi.fn())).rejects.toThrow('未完整结束');
    expect(createVideo).not.toHaveBeenCalled();
  });
  it('没有DONE不执行，且失败后释放运行锁', async () => {
    respond(decision(), 'stop', false);
    await expect(service.replyToTurn('conversation-1', 'turn-1', vi.fn())).rejects.toThrow();
    respond(decision({ action: 'reply', intent: 'discuss', prompt: null, goalTurnId: null }));
    await expect(service.replyToTurn('conversation-1', 'turn-1', vi.fn())).resolves.toMatchObject({ action: 'reply' });
    expect(createVideo).not.toHaveBeenCalled();
  });

  it('原生工具调用与结果可在下一轮成对回放，不重新执行历史工具', async () => {
    respond(decision({ action: 'prepare_video', intent: 'preview' }));
    await service.replyToTurn('conversation-1', 'turn-1', vi.fn());
    turns.push(newTurn('turn-2', { prompt: '你能解释一下吗' }));
    respond(decision({ action: 'reply', intent: 'discuss', prompt: null, goalTurnId: null }));
    await service.replyToTurn('conversation-1', 'turn-2', vi.fn());
    const body = JSON.parse(fetchMock.mock.calls[1]![1].body);
    const toolMessage = body.messages.find((item: { role: string }) => item.role === 'tool');
    expect(toolMessage.tool_call_id).toBe('call-test');
    expect(JSON.parse(toolMessage.content).status).toBe('awaiting_approval');
    expect(createVideo).not.toHaveBeenCalled();
  });

  it('未知轮次或未结束任务不能请求终态总结', async () => {
    respond(decision());
    await service.replyToTurn('conversation-1', 'turn-1', vi.fn());
    const count = fetchMock.mock.calls.length;
    await expect(service.summarizeResult('conversation-1', 'foreign')).rejects.toThrow('不存在');
    await expect(service.summarizeResult('conversation-1', 'turn-1')).rejects.toThrow('尚未结束');
    expect(fetchMock).toHaveBeenCalledTimes(count);
    expect(createVideo).toHaveBeenCalledTimes(1);
  });

  it('生成后按需核对本次真实视频，保存观察和说明，重复读取结果不重跑模型', async () => {
    respond(decision()); await service.replyToTurn('conversation-1', 'turn-1', vi.fn());
    turns[0]!.generationTasks[0] = { id: 'task-1', status: 'succeeded', asset: { id: 'asset-1' } };
    const call = { id: 'post-read', type: 'function', function: { name: 'understand_video',
      arguments: JSON.stringify({ taskId: 'task-1', mode: 'describe', question: '小猫是否在客厅玩球？' }) } };
    videoUnderstanding.analyze.mockResolvedValueOnce({ taskId: 'task-1', assetId: 'asset-1', content: '小猫在客厅，球在身边但没有明显玩球动作。' });
    fetchMock.mockResolvedValueOnce(streamResponse([{ tool_calls: [{ index: 0, ...call }] }], 'tool_calls'))
      .mockResolvedValueOnce(streamResponse([{ content: '场景符合；玩球动作无法判断，未重新生成。' }]));
    const reply = await service.summarizeResult('conversation-1', 'turn-1');
    expect(reply.resultReview).toMatchObject({ state: 'completed', taskId: 'task-1', assetId: 'asset-1', content: expect.stringContaining('没有明显玩球') });
    expect(reply.resultSummary).toContain('无法判断');
    expect(videoUnderstanding.analyze).toHaveBeenCalledExactlyOnceWith('task-1', { mode: 'describe', question: expect.stringContaining('生成猫的视频') });
    expect(JSON.parse(fetchMock.mock.calls.at(-1)![1].body).tool_choice).toBe('none');
    await service.summarizeResult('conversation-1', 'turn-1'); await service.replyToTurn('conversation-1', 'turn-1', vi.fn());
    expect(videoUnderstanding.analyze).toHaveBeenCalledOnce(); expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(createVideo).toHaveBeenCalledOnce();
  });
  it('结果核对的观察先保存，后续说明失败仍保留观察和成功视频，不重新读取', async () => {
    respond(decision()); await service.replyToTurn('conversation-1', 'turn-1', vi.fn());
    turns[0]!.generationTasks[0] = { id: 'task-1', status: 'succeeded', asset: { id: 'asset-1' } };
    videoUnderstanding.analyze.mockResolvedValueOnce({ assetId: 'asset-1', content: '小猫正在玩球。' });
    fetchMock.mockResolvedValueOnce(streamResponse([{ tool_calls: [{ index: 0, id: 'read-once', type: 'function', function: {
      name: 'understand_video', arguments: JSON.stringify({ taskId: 'task-1', mode: 'describe', question: '核对玩球动作' }),
    } }] }], 'tool_calls')).mockRejectedValueOnce(new Error('说明超时'));
    const reply = await service.summarizeResult('conversation-1', 'turn-1');
    expect(reply.resultSummaryState).toBe('failed'); expect(reply.resultReview?.content).toBe('小猫正在玩球。');
    expect(reply.task?.status).toBe('succeeded');
    await service.summarizeResult('conversation-1', 'turn-1');
    expect(videoUnderstanding.analyze).toHaveBeenCalledOnce(); expect(createVideo).toHaveBeenCalledOnce();
  });
  it.each(['succeeded', 'failed', 'cancelled'])('真实终态%s回填模型，只总结一次且不再次生成', async status => {
    respond(decision());
    await service.replyToTurn('conversation-1', 'turn-1', vi.fn());
    turns[0]!.generationTasks[0] = { id: 'task-1', status,
      asset: status === 'succeeded' ? { id: 'asset-1' } : null,
      errorMessage: status === 'failed' ? '额度不足' : null };
    const reply = await service.summarizeResult('conversation-1', 'turn-1');
    expect(reply.resultSummaryState).toBe('completed');
    expect(reply.resultSummary).toBe('已根据真实任务结果整理说明。');
    const body = JSON.parse(fetchMock.mock.calls[2]![1].body);
    expect(body.tool_choice).toBe(status === 'succeeded' ? 'auto' : 'none');
    const result = JSON.parse(body.messages.find((item: { role: string }) => item.role === 'tool').content);
    expect(result.taskStatus).toBe(status);
    expect(result.assetId).toBe(status === 'succeeded' ? 'asset-1' : null);
    await service.summarizeResult('conversation-1', 'turn-1');
    await service.replyToTurn('conversation-1', 'turn-1', vi.fn());
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(createVideo).toHaveBeenCalledTimes(1);
  });

  it('旧JSON含过期result仍能条件更新，总结只相信当前任务和资产', async () => {
    respond(decision());
    await service.replyToTurn('conversation-1', 'turn-1', vi.fn());
    const record = readToolRecord(turns[0]!.agentDecision)!;
    // 模拟清理前保存的 JSON。读取时保留原对象，数据库 equals 才能匹配旧记录。
    turns[0]!.agentDecision = Object.assign({}, record, {
      result: { status: 'submitted', taskId: 'stale-task', taskStatus: 'failed', error: '旧错误' },
    });
    turns[0]!.generationTasks[0] = {
      id: 'task-1', status: 'succeeded', errorMessage: null, asset: { id: 'asset-1' },
    };

    const reply = await service.summarizeResult('conversation-1', 'turn-1');
    expect(reply.resultSummaryState).toBe('completed');
    const body = JSON.parse(fetchMock.mock.calls[2]![1].body);
    const toolMessage = body.messages.find((message: { role: string }) => message.role === 'tool');
    expect(JSON.parse(toolMessage.content)).toMatchObject({
      status: 'submitted', taskId: 'task-1', taskStatus: 'succeeded', error: null, assetId: 'asset-1',
    });
    await service.summarizeResult('conversation-1', 'turn-1');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(createVideo).toHaveBeenCalledTimes(1);
  });

  it('总结阶段模型违规再请求工具时，不执行、保留视频、不自动重试', async () => {
    respond(decision());
    await service.replyToTurn('conversation-1', 'turn-1', vi.fn());
    turns[0]!.generationTasks[0]!.status = 'succeeded';
    fetchMock.mockImplementation(async () => streamResponse([
      { tool_calls: [{ index: 0, ...nativeCall() }] },
    ], 'tool_calls'));
    const reply = await service.summarizeResult('conversation-1', 'turn-1');
    expect(reply.resultSummaryState).toBe('failed');
    expect(reply.resultSummaryError).toContain('结果已保留');
    expect(reply.task?.status).toBe('succeeded');
    await service.summarizeResult('conversation-1', 'turn-1');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(createVideo).toHaveBeenCalledTimes(1);
  });

  it('提交后的文字总结请求失败，不把已提交视频变成失败', async () => {
    respond(decision());
    const fetchImplementation = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url, init) => {
      if (JSON.parse(init.body).tool_choice === 'none') throw new Error('summary timeout');
      return fetchImplementation(url, init);
    });
    const reply = await service.replyToTurn('conversation-1', 'turn-1', vi.fn());
    expect(reply.task).toEqual({ taskId: 'task-1', status: 'queued' });
    expect(reply.executionError).toBeNull();
    expect(readToolRecord(turns[0]!.agentDecision)?.submissionFeedback?.state).toBe('failed');
    await service.confirmGeneration('conversation-1', 'turn-1');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(createVideo).toHaveBeenCalledTimes(1);
  });

  it('两个实例同时总结终态，数据库条件更新只允许一次模型请求', async () => {
    respond(decision());
    await service.replyToTurn('conversation-1', 'turn-1', vi.fn());
    turns[0]!.generationTasks[0]!.status = 'succeeded';
    const values: Record<string, string> = { ARK_API_KEY: 'test-only', ARK_BASE_URL: 'https://test.invalid', ARK_AGENT_MODEL: 'test-model' };
    const other = new ConversationsService(prisma as unknown as PrismaService,
      { create: createVideo } as unknown as VideoTasksService, { get: (key: string) => values[key] } as ConfigService, {} as CreationRunsService, videoUnderstanding as unknown as VideoUnderstandingService);
    const results = await Promise.allSettled([service.summarizeResult('conversation-1', 'turn-1'), other.summarizeResult('conversation-1', 'turn-1')]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(result => result.status === 'rejected')).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(createVideo).toHaveBeenCalledTimes(1);
  });

  it('并行工具调用在执行前整体拒绝', async () => {
    fetchMock.mockImplementation(async () => streamResponse([
      { tool_calls: [{ index: 0, ...nativeCall() }, { index: 1, ...nativeCall(), id: 'call-second' }] },
    ], 'tool_calls'));
    await expect(service.replyToTurn('conversation-1', 'turn-1', vi.fn())).rejects.toThrow('流异常');
    expect(createVideo).not.toHaveBeenCalled();
    expect(turns[0]!.assistantContent).toBeNull();
  });

  it('缺少调用ID时拒绝执行', async () => {
    respondNative({ ...nativeCall(), id: '' });
    await expect(service.replyToTurn('conversation-1', 'turn-1', vi.fn())).rejects.toThrow('决策解析失败');
    expect(createVideo).not.toHaveBeenCalled();
  });

  it('模型重复使用历史调用ID时拒绝，不覆盖原方案', async () => {
    respond(decision({ action: 'prepare_video', intent: 'preview' }));
    await service.replyToTurn('conversation-1', 'turn-1', vi.fn());
    turns.push(newTurn('turn-2'));
    respond(decision({ goalTurnId: 'turn-2' }));
    await expect(service.replyToTurn('conversation-1', 'turn-2', vi.fn())).rejects.toThrow('决策解析失败');
    expect(turns[1]!.assistantContent).toBeNull();
    expect(createVideo).not.toHaveBeenCalled();
  });
});

it('整条创作记录只允许删除普通对话，拦截运行中的任务并保留视频资产', async () => {
  const tx = {
    conversation: { findFirst: vi.fn().mockResolvedValue({ id: 'c' }), delete: vi.fn() },
    creationTurn: { findFirst: vi.fn().mockResolvedValueOnce({ id: 'busy' }) },
    generationTask: { deleteMany: vi.fn() },
  };
  const db = { $transaction: (work: (db: typeof tx) => Promise<void>) => work(tx) };
  const local = new ConversationsService(db as unknown as PrismaService, {} as VideoTasksService,
    {} as ConfigService, {} as CreationRunsService, {} as VideoUnderstandingService);
  await expect(local.deleteConversation('c')).rejects.toThrow('正在执行');
  expect(tx.conversation.delete).not.toHaveBeenCalled();
  expect(tx.generationTask.deleteMany).not.toHaveBeenCalled();
  await local.deleteConversation('c');
  expect(tx.conversation.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'c', editorProjectId: null } }));
  expect(tx.generationTask.deleteMany).toHaveBeenCalledWith({ where: { turn: { conversationId: 'c' }, asset: null } });
  expect(tx.conversation.delete).toHaveBeenCalledWith({ where: { id: 'c' } });
});

it('删除轮次时同事务清除摘要并推进版本，不改变对话排序时间', async () => {
  const db = {
    creationTurn: { findFirst: vi.fn().mockResolvedValue({ id: 'old', run: null, referenceImage: null, generationTasks: [] }), delete: vi.fn().mockResolvedValue({ id: 'old' }) },
    generationTask: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    $executeRaw: vi.fn().mockResolvedValue(1),
    $transaction: vi.fn(async operations => Promise.all(operations)),
  };
  const local = new ConversationsService(db as unknown as PrismaService, {} as VideoTasksService,
    {} as ConfigService, {} as CreationRunsService, {} as VideoUnderstandingService);
  await local.deleteTurn('conversation-1', 'old');
  expect(db.$transaction).toHaveBeenCalledWith(expect.arrayContaining([expect.any(Promise)]));
  expect(db.$transaction.mock.calls[0]![0]).toHaveLength(3);
  const [sql, id] = db.$executeRaw.mock.calls[0]!;
  expect(Array.from(sql).join('')).toContain('contextSummary = NULL');
  expect(Array.from(sql).join('')).toContain('summaryVersion = summaryVersion + 1');
  expect(Array.from(sql).join('')).not.toContain('updatedAt');
  expect(id).toBe('conversation-1');
});
