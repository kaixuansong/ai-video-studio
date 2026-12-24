import { BadRequestException, Injectable, NotFoundException, type NestInterceptor, type ExecutionContext, type CallHandler } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { Observable } from 'rxjs';
import { requestUser } from './request-user.js';
import type { AuthenticatedRequest } from './auth.guard.js';

@Injectable()
export class OwnershipInterceptor implements NestInterceptor {
  constructor(private readonly prisma: PrismaService) {}
  private async authorize(req: AuthenticatedRequest) {
    const tasks: Promise<unknown>[] = [];
    const check = (model: string, id: unknown) => {
      if (typeof id !== 'string' || !id) return;
      const query = model === 'asset' ? this.prisma.asset.findUnique({ where: { id }, select: { id: true } })
        : model === 'project' ? this.prisma.editorProject.findUnique({ where: { id }, select: { id: true } })
        : model === 'turn' ? this.prisma.creationTurn.findUnique({ where: { id }, select: { id: true } })
        : model === 'conversation' ? this.prisma.conversation.findUnique({ where: { id }, select: { id: true } })
        : this.prisma.generationTask.findUnique({ where: { id }, select: { id: true } });
      tasks.push(query.then(row => { if (!row) throw new NotFoundException('资源不存在或无权访问'); }));
    };
    const walk = (obj: unknown, parent = '') => {
      if (!obj || typeof obj !== 'object') return;
      if (Array.isArray(obj)) { for (const item of obj) walk(item, parent); return; }
      for (const [key, value] of Object.entries(obj)) {
        if (/^(assetId|firstFrameAssetId|confirmImageAssetId|musicAssetId|audioAssetId)$/.test(key) || key === 'id' && parent === 'assets') check('asset', value);
        else if (/^(projectId|editorProjectId)$/.test(key)) check('project', value);
        else if (/^(turnId|sourceTurnId|imageReplyTurnId)$/.test(key)) check('turn', value);
        else if (key === 'conversationId') check('conversation', value);
        else if (/^(taskId|sourceTaskId)$/.test(key)) check('task', value);
        else walk(value, key);
      }
    };
    walk(req.body); walk(req.params);
    const root = req.path.split('/').filter(Boolean)[0];
    if (req.params.id) check(root === 'projects' ? 'project' : root === 'assets' ? 'asset' : root === 'conversations' ? 'conversation' : 'task', req.params.id);
    if (root === 'video-tasks') {
      const taskIds = [...new Set(String(req.query.ids ?? '').split(',').filter(Boolean))];
      const turnIds = [...new Set(String(req.query.turns ?? '').split(',').filter(Boolean))];
      if (taskIds.length + turnIds.length > 100) {
        throw new BadRequestException('请订阅1～100个任务或轮次');
      }
      for (const id of taskIds) {
        if (!/^[\w-]{1,200}$/.test(id)) throw new BadRequestException('请提供有效的任务或轮次ID');
        check('task', id);
      }
      for (const id of turnIds) {
        if (!/^[\w-]{1,200}$/.test(id)) throw new BadRequestException('请提供有效的任务或轮次ID');
        check('turn', id);
      }
    }
    await Promise.all(tasks);
  }
  intercept(context: ExecutionContext, next: CallHandler) {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const user = req.user;
    if (!user) return next.handle();
    return new Observable(subscriber => requestUser.run({ id: user.id }, () => {
      let subscription: { unsubscribe(): void } | undefined;
      void this.authorize(req).then(() => {
        if (!subscriber.closed) subscription = next.handle().subscribe(subscriber);
      }).catch(error => subscriber.error(error));
      return () => subscription?.unsubscribe();
    }));
  }
}
