import { expect, it, vi } from 'vitest';
import { buildHistoryMessages, buildObservationMessages } from './agent-context.js';
import { CREATION_TOOLS, readToolRecord, toolDecision } from './agent-tools.js';

vi.mock('../prisma/prisma.service.js', () => ({ PrismaService: class {} }));

const call = { id: 'call-1', type: 'function' as const,
  function: { name: 'prepare_video', arguments: JSON.stringify({
    prompt: '小狗追球', message: '方案', goalTurnId: 'turn-1',
  }) } };
function turn(): Parameters<typeof buildHistoryMessages>[0][number] {
  return { id: 'turn-1', prompt: '小狗追球', ratio: '16:9', firstFrameAssetId: 'image-1',
    generationConsent: false, executionClaimedAt: null, executionError: null,
    assistantContent: null, agentDecision: null, generationTasks: [] };
}

it('首次只有需求和事实，没有任务就不伪造任务或工具结果', () => {
  const input = turn();
  const messages = buildHistoryMessages([input]);
  expect(messages).toHaveLength(1);
  expect(JSON.parse(messages[0]!.content!)).toMatchObject({
    turnId: input.id, firstFrameAssetId: 'image-1', executionResult: null, previousDecision: null,
  });
  expect(input.generationTasks).toEqual([]);
});

it('按相同调用ID回放最新任务事实，不复读旧JSON结果，也不修改原快照', () => {
  const input = turn();
  input.agentDecision = { version: 1, call, content: '',
    decision: { action: 'prepare_video', intent: 'preview', message: '方案', prompt: '小狗追球', goalTurnId: input.id },
    result: { taskStatus: 'running' }, submissionFeedback: null, terminalFeedback: null };
  input.generationTasks = [{ id: 'task-1', status: 'succeeded', asset: { id: 'video-1' } }];
  const before = structuredClone(input);
  const messages = buildHistoryMessages([input]);
  expect(messages[1]).toMatchObject({ role: 'assistant', tool_calls: [call] });
  expect(messages[2]).toMatchObject({ role: 'tool', tool_call_id: call.id });
  expect(JSON.parse(messages[2]!.content!)).toMatchObject({
    status: 'submitted', taskStatus: 'succeeded', assetId: 'video-1',
  });
  expect(input).toEqual(before);
});

it('回放完成和失败的观察，跳过读取中记录，保持视频和图片的调用配对', () => {
  const video = { state: 'failed', call, error: '读取失败' };
  const image = { state: 'completed', call: { ...call, id: 'read-image' }, content: '黑白足球' };
  const messages = buildObservationMessages({ videoObservation: video, imageObservation: image });
  expect(messages.filter(m => m.role === 'tool').map(m => m.tool_call_id)).toEqual([call.id, 'read-image']);
  expect(messages[1]!.content).toContain('读取失败');
  expect(buildObservationMessages({ imageObservation: { ...image, state: 'processing' } })).toEqual([]);
  expect(buildObservationMessages(null)).toEqual([]);
});

it('旧工具记录仍可读取，保留原JSON用于条件更新；新调用不接受已删除的记忆协议', () => {
  const legacyCall = { ...call, function: { ...call.function,
    arguments: JSON.stringify({ ...JSON.parse(call.function.arguments), taskUpdate: { mode: 'continue', changes: [] } }) } };
  const record = { version: 1, call: legacyCall, content: '', taskBrief: { goal: '旧任务' },
    decision: { action: 'prepare_video', intent: 'preview', message: '方案', prompt: '小狗追球', goalTurnId: 'turn-1' },
    submissionFeedback: null, terminalFeedback: null };
  const before = structuredClone(record);
  expect(readToolRecord(record)).toBe(record);
  expect(record).toEqual(before);
  expect(() => toolDecision(legacyCall)).toThrow('未知工具或参数');
  expect(JSON.stringify(CREATION_TOOLS)).not.toContain('taskUpdate');
});
