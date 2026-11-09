import { readStoredDecision, type AgentDecision } from './agent-decision.js';
import { readToolRecord, type AgentChatMessage, type ToolResult } from './agent-tools.js';
import { readVideoObservation, readImageObservation, videoObservationMessages } from '../video-tasks/video-understanding.service.js';
import { resultReviewMessages } from './video-result-summary.js';
import type { HistoryGroup } from './context-budget.js';
import { readVideoSearch, videoSearchMessages } from './video-search.js';

// 只消费调用方刚查询的事实；不查数据库、不调用模型或执行工具。
type ContextTurn = {
  id: string; prompt: string; ratio: string; generationConsent: boolean;
  executionClaimedAt: Date | null; executionError: string | null;
  assistantContent: string | null; agentDecision: unknown;
  firstFrameAssetId: string | null;
  videoReference?: unknown;
  referenceImage?: { turnId: string; status: string; assetId: string | null; errorMessage: string | null } | null;
  generationTasks: {
    id: string; status: string; errorMessage?: string | null;
    asset?: { id: string } | null;
  }[];
};

// 两种运行模式共用观察回放，读取中的记录不是已完成的工具结果。
export function buildObservationMessages(record: unknown): AgentChatMessage[] {
  const search = readVideoSearch(record);
  return [...(search ? videoSearchMessages(search) : []), ...[readVideoObservation(record), readImageObservation(record)]
    .flatMap(observation => observation && observation.state !== 'processing' ? videoObservationMessages(observation) : [])];
}

// 新创作历史按完整轮次分组，保留工具请求和回执的配对；当前轮另作必要上下文，避免重复发送。
export function buildCreationHistory<T extends { id: string; assistantContent: string | null; agentDecision: unknown }>(
  newestFirst: T[], currentTurnId: string,
): HistoryGroup[] {
  return newestFirst.filter(item => item.id !== currentTurnId).reverse().map(item => {
    const { agentDecision, assistantContent, ...context } = item;
    const messages: AgentChatMessage[] = [{ role: 'user', content: JSON.stringify(context) },
      ...buildObservationMessages(agentDecision),
      ...resultReviewMessages(readToolRecord(agentDecision)?.terminalFeedback?.review)];
    if (assistantContent) messages.push({ role: 'assistant', content: assistantContent });
    return { turnId: item.id, messages };
  });
}

function toolResultFor(turn: ContextTurn, decision: AgentDecision): ToolResult {
  const task = turn.generationTasks[0];
  // “工具提交成功”与“视频生成成功”分开：后者只看taskStatus。
  let status: ToolResult['status'] = 'not_executed';
  if (task) status = 'submitted';
  else if (turn.executionClaimedAt) status = 'submission_uncertain';
  else if (decision.action === 'prepare_video' || decision.action === 'prepare_image') status = 'awaiting_approval';
  else if (decision.action === 'reply') status = 'awaiting_user_input';
  return {
    status,
    taskId: task?.id ?? null, taskStatus: task?.status ?? null,
    error: turn.executionError ?? task?.errorMessage ?? null,
  };
}

export function buildHistoryMessages(turns: ContextTurn[]): AgentChatMessage[] {
  // 每次使用调用方刚查询的轮次快照，重新构造消息；不查询数据库，也不执行工具。
  const messages: AgentChatMessage[] = [];
  for (const turn of turns) {
    // 首次请求时 record 为 null、task 为 undefined，这是正常的“尚未执行”。
    const record = readToolRecord(turn.agentDecision);
    const task = turn.generationTasks[0];

    // 用户原始需求 + 程序记录的当前事实。没有任务就明确传 null，不伪造 queued。
    messages.push({
      role: 'user',
      content: JSON.stringify({
        turnId: turn.id,
        prompt: turn.prompt,
        ratio: turn.ratio,
        firstFrameAssetId: turn.firstFrameAssetId,
        referenceImage: turn.referenceImage ?? null,
        videoReference: turn.videoReference ?? null,
        generationConsent: turn.generationConsent,
        executionClaimedAt: turn.executionClaimedAt,
        previousDecision: readStoredDecision(turn.agentDecision),
        executionResult: task ? {
          taskId: task.id,
          status: task.status,
          assetId: task.asset?.id ?? null,
          error: task.errorMessage ?? null,
        } : null,
      }),
    });

    messages.push(...buildObservationMessages(turn.agentDecision));
    if (record) {
      // 先回放模型曾提出的请求，再提供同 ID 的处理结果；不是再次执行历史工具。
      messages.push({
        role: 'assistant',
        content: record.content || null,
        tool_calls: [record.call],
      });
      messages.push({
        role: 'tool',
        tool_call_id: record.call.id,
        content: JSON.stringify({
          // 根据本次任务快照计算；不读取旧 JSON.result，避免复读过期状态。
          ...toolResultFor(turn, record.decision),
          assetId: task?.asset?.id ?? null,
          note: record.call.function.name === 'prepare_video' && task
            ? '方案准备后，用户通过应用确认按钮提交了这个任务。' : null,
        }),
      });
    }

    // 展示回复和最终说明属于对话历史；首次请求时都没有，就不会添加。
    if (turn.assistantContent !== null) {
      messages.push({ role: 'assistant', content: turn.assistantContent });
    }
    messages.push(...resultReviewMessages(record?.terminalFeedback?.review));
    if (record?.terminalFeedback?.text) {
      messages.push({ role: 'assistant', content: record.terminalFeedback.text });
    }
  }
  return messages;
}

