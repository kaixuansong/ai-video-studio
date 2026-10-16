import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { VideoTasksService } from '../video-tasks/video-tasks.service.js';
import { ConversationsService } from './conversations.service.js';
import type { AgentDecision } from './agent-decision.js';
import { readToolRecord, type AgentToolCall, type AgentToolRecord } from './agent-tools.js';

vi.mock('../prisma/prisma.service.js', () => ({ PrismaService: class {} }));
vi.mock('../video-tasks/video-tasks.service.js', () => ({ VideoTasksService: class {} }));

type TestTurn = {
  id: string; conversationId: string; mode: string; prompt: string; ratio: string;
  assistantContent: string | null; generationPrompt: string | null;
  agentDecision: AgentDecision | AgentToolRecord | null; generationConsent: boolean;
  executionClaimedAt: Date | null; executionError: string | null;
  generationTasks: { id: string; status: string; errorMessage?: string | null; asset?: { id: string } | null }[];
};
function newTurn(id = 'turn-1', overrides: Partial<TestTurn> = {}): TestTurn {
  return {
    id, conversationId: 'conversation-1', mode: 'agent', prompt: '生成猫的视频', ratio: '16:9',
    assistantContent: null, generationPrompt: null, agentDecision: null,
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
      : { message: value.message, goalTurnId: value.goalTurnId, prompt: value.prompt }),
  } };
}
function respondNative(call: AgentToolCall, finish = 'tool_calls', includeDone = true) {
  fetchMock.mockImplementation(async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.tool_choice === 'none') return streamResponse([{ content: '已根据真实任务结果整理说明。' }]);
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
        (where.agentDecision && JSON.stringify(where.agentDecision.equals) !== JSON.stringify(turn.agentDecision))) return { count: 0 };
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
    { get: (key: string) => values[key] } as ConfigService);
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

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

  it('工具参数不当作正文转发，即使参数已收齐也要等正常结束后才执行', async () => {
    const stream = controlledStream();
    fetchMock.mockResolvedValueOnce(stream.response)
      .mockResolvedValueOnce(streamResponse([{ content: '视频任务已提交' }]));
    const onDelta = vi.fn();
    const reply = service.replyToTurn('conversation-1', 'turn-1', onDelta);
    const call = nativeCall();
    stream.delta({ tool_calls: [{ index: 0, ...call }] });
    // 后续正文抵达，证明前面的工具参数已经经过解析，但还没收到结束标记。
    stream.delta({ content: '正在准备生成请求' });
    await vi.waitFor(() => expect(onDelta).toHaveBeenCalledExactlyOnceWith('正在准备生成请求'));
    expect(updateMany).not.toHaveBeenCalled();
    expect(createVideo).not.toHaveBeenCalled();

    stream.finish('tool_calls');
    expect((await reply).task?.taskId).toBe('task-1');
    expect(createVideo).toHaveBeenCalledTimes(1);
    expect(onDelta).toHaveBeenCalledTimes(1);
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
  it('首次请求只有用户需求，没有决策、任务或历史工具结果', async () => {
    respond(decision({ action: 'reply', intent: 'discuss', message: '你好！', prompt: null, goalTurnId: null }));
    await service.replyToTurn('conversation-1', 'turn-1', vi.fn());
    const body = JSON.parse(fetchMock.mock.calls[0]![1].body);
    expect(body.messages.map((message: { role: string }) => message.role)).toEqual(['system', 'user']);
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
      .toEqual(['generate_video', 'prepare_video', 'clarify_video']);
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
      { create: createVideo } as unknown as VideoTasksService, {} as ConfigService);
    await Promise.all([service.confirmGeneration('conversation-1', 'turn-1'),
      other.confirmGeneration('conversation-1', 'turn-1')]);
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
      { create: createVideo } as unknown as VideoTasksService, {} as ConfigService);
    await other.confirmGeneration('conversation-1', 'turn-2');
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
    expect(body.tool_choice).toBe('none');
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
      { create: createVideo } as unknown as VideoTasksService, { get: (key: string) => values[key] } as ConfigService);
    await Promise.all([service.summarizeResult('conversation-1', 'turn-1'), other.summarizeResult('conversation-1', 'turn-1')]);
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
