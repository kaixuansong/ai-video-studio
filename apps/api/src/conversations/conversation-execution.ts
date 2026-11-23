import type { Prisma } from '../generated/prisma/client.js';

// 新消息、旧方案确认和参考图采用共用短期占用，防止同实例的两个页面同时启动。
// 这里只记录正在处理的请求；后台是否仍在执行由数据库判断。
export const conversationRequests = new Map<string, string>();

export const BUSY_CREATION_TURN: Prisma.CreationTurnWhereInput = {
  OR: [
    { run: { is: { status: { in: ['queued', 'running', 'waiting_video'] } } } },
    { generationTasks: { some: { status: { in: ['queued', 'running'] } } } },
    { mode: 'video', generationTasks: { none: {} }, executionError: null },
    { agentDecision: { path: '$.terminalFeedback.state', equals: 'processing' } },
    { agentDecision: { path: '$.submissionFeedback.state', equals: 'processing' } },
    { AND: [
      { agentDecision: { path: '$.kind', equals: 'image_reply' } },
      { OR: [
        { agentDecision: { path: '$.state', equals: 'pending' } },
        { agentDecision: { path: '$.state', equals: 'processing' } },
      ] },
    ] },
  ],
};
