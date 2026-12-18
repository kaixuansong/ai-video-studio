import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { VideoTasksService } from '../video-tasks/video-tasks.service.js';
import { videoSettings } from '../video-tasks/video-settings.js';
import type { parseEditorCall } from './editor-agent-tools.js';

type GenerationProposal = Extract<ReturnType<typeof parseEditorCall>, { kind: 'generate_video' }>;
export type EditorGenerationReference = {
  sourceTaskId: string; sourceTurnId: string; prompt: string; ratio: string; firstFrameAssetId: string | null;
};

@Injectable()
export class EditorGenerationsService {
  constructor(private readonly prisma: PrismaService, private readonly videos: VideoTasksService) {}

  // 模型建议先落库；生成按钮只提交ID，不能临时替换提示词、比例或项目。
  async prepare(projectId: string, instruction: string, proposal: GenerationProposal, reference: EditorGenerationReference | null = null, firstFrameAssetId: string | null = null) {
    const conversation = await this.prisma.conversation.upsert({
      where: { editorProjectId: projectId }, update: {},
      create: { editorProjectId: projectId, title: '编辑器片段创作' },
    });
    const turn = await this.prisma.creationTurn.create({ data: {
      conversationId: conversation.id, mode: 'agent', prompt: instruction,
      ratio: proposal.ratio, generationPrompt: proposal.prompt, assistantContent: proposal.message,
      // 首帧与提示词一起固定到本条建议；确认入口不再接收输入框的当前图片。
      firstFrameAssetId,
      // 保留真实编辑器工具请求，不伪造对话页的goalTurnId或授权。
      agentDecision: { kind: 'editor_generation', call: proposal.call },
      // 复用原videoReference保存来源快照；新结果不依赖旧卡片一直存在。
      ...(reference ? { videoReference: reference } : {}),
    } });
    return turn.id;
  }

  async readSource(projectId: string, turnId: string): Promise<EditorGenerationReference> {
    const turn = await this.prisma.creationTurn.findFirst({
      where: { id: turnId, conversation: { editorProjectId: projectId } },
      select: { id: true, firstFrameAssetId: true, generationTasks: {
        where: { kind: 'video', status: 'succeeded' }, orderBy: { createdAt: 'desc' }, take: 1,
        select: { id: true, prompt: true, ratio: true, asset: { select: { id: true, type: true } } },
      } },
    });
    const task = turn?.generationTasks[0];
    if (!turn || !task || task.asset?.type !== 'video')
      throw new NotFoundException('本项目中没有这条已保存成功视频的生成方案');
    // 只引用实际生成参数，不取“最近一条”，不读取/理解视频画面。
    return { sourceTurnId: turn.id, sourceTaskId: task.id, prompt: task.prompt, ratio: task.ratio, firstFrameAssetId: turn.firstFrameAssetId };
  }

  async list(projectId: string) {
    const project = await this.prisma.editorProject.findUnique({ where: { id: projectId }, select: { id: true } });
    if (!project) throw new NotFoundException('编辑项目不存在');
    const turns = await this.prisma.creationTurn.findMany({
      where: { conversation: { editorProjectId: projectId } }, orderBy: { createdAt: 'desc' },
      include: { generationTasks: { orderBy: { createdAt: 'desc' }, take: 1, include: { asset: { select: { id: true } } } } },
    });
    return turns.map(turn => ({
      id: turn.id, conversationId: turn.conversationId, prompt: turn.generationPrompt,
      ratio: turn.ratio, claimed: turn.executionClaimedAt !== null, error: turn.executionError,
      reference: turn.videoReference ?? null,
      firstFrameAssetId: turn.firstFrameAssetId,
      task: turn.generationTasks[0] ? {
        id: turn.generationTasks[0].id, status: turn.generationTasks[0].status,
        assetId: turn.generationTasks[0].asset?.id ?? null, duration: turn.generationTasks[0].duration, resolution: turn.generationTasks[0].resolution,
        error: turn.generationTasks[0].errorMessage,
      } : null,
    }));
  }

  async submit(projectId: string, turnId: string, body: unknown) {
    if (!body || typeof body !== 'object' || !('consent' in body) ||
      Object.keys(body).some(key => key !== 'consent' && key !== 'settings') ||
      body.consent !== ('settings' in body ? 'single_video_selected' : 'single_video_4s'))
      throw new BadRequestException('请明确确认本次视频生成');
    const settings = 'settings' in body ? videoSettings(body.settings) : undefined;
    const turn = await this.prisma.creationTurn.findFirst({
      where: { id: turnId, conversation: { editorProjectId: projectId } },
    });
    if (!turn || !turn.generationPrompt) throw new NotFoundException('本项目的生成建议不存在');
    // 与原Agent执行共用同一数据库占用字段。超时也不清占用，防止重复付费。
    const claimed = await this.prisma.creationTurn.updateMany({
      where: { id: turnId, executionClaimedAt: null }, data: { executionClaimedAt: new Date() },
    });
    if (claimed.count === 1) {
      try {
        await this.videos.create({ turnId, prompt: turn.generationPrompt, ratio: turn.ratio as GenerationProposal['ratio'],
          ...(settings ? { settings } : {}) }, { agentExecution: true });
      } catch {
        await this.prisma.creationTurn.update({ where: { id: turnId }, data: {
          executionError: '生成提交失败或结果待确认，不会自动再次提交；原工程未改变。',
        } });
      }
    }
    return this.list(projectId);
  }
}
