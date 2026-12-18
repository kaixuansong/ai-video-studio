import {
  ConflictException,
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { parseProjectInput, type ProjectSnapshot } from './project-snapshot.js';

@Injectable()
export class ProjectsService {
  constructor(private readonly prisma: PrismaService) {}

  list() {
    return this.prisma.editorProject.findMany({
      select: { id: true, name: true, version: true, updatedAt: true },
      orderBy: { updatedAt: 'desc' },
      take: 100,
    });
  }

  async findOne(id: string) {
    const project = await this.prisma.editorProject.findUnique({
      where: { id },
    });
    if (!project) throw new NotFoundException('编辑项目不存在');
    return project;
  }

  async remove(id: string, version: number) {
    return this.prisma.$transaction(async tx => {
      const active = await tx.creationTurn.findFirst({
        where: { conversation: { editorProjectId: id }, OR: [
          // 从占用生成名额到厂商返回任务 ID 之间，任务表还没有记录。
          { executionClaimedAt: { not: null }, executionError: null, generationTasks: { none: {} } },
          { generationTasks: { some: { status: { in: ['queued', 'running'] } } } },
        ] },
        select: { id: true },
      });
      if (active) throw new ConflictException('项目中还有视频正在生成，请稍后再删除');
      // 项目专属的建议随项目删除；任务的 turnId 外键置空，视频资产保留。
      await tx.conversation.deleteMany({ where: { editorProjectId: id } });
      const result = await tx.editorProject.deleteMany({ where: { id, version } });
      if (!result.count) throw new ConflictException('项目已更新或删除，请刷新后重试');
      return { id };
    }, { isolationLevel: 'Serializable' });
  }

  private async checkAsset(snapshot: ProjectSnapshot, db: Pick<PrismaService, 'asset'>) {
    const ids = snapshot.assets?.map(a => a.id) ?? (snapshot.assetId ? [snapshot.assetId] : []);
    // 最多10份素材，逐一检查实际资产，不因为第一个存在就接受整个项目。
    for (const id of ids) {
      const asset = await db.asset.findUnique({ where: { id } });
      if (!asset || asset.type !== 'video') throw new BadRequestException('项目中的视频素材不存在');
    }
    // 快照入口已限制同一首音乐；分成多段也只查询一次资产。
    const musicId = snapshot.audioClips !== undefined ? snapshot.audioClips[0]?.assetId : snapshot.backgroundAudio?.assetId;
    if (musicId) {
      const audio = await db.asset.findUnique({ where: { id: musicId } });
      if (!audio || audio.type !== 'audio') throw new BadRequestException('项目中的音频素材不存在');
    }
  }

  async create(body: unknown) {
    const input = parseProjectInput(body);
    // 素材引用存于 JSON 中；校验和保存必须与资产删除互斥。
    return this.prisma.$transaction(async tx => {
      await this.checkAsset(input.snapshot, tx);
      return tx.editorProject.create({ data: input });
    }, { isolationLevel: 'Serializable' });
  }

  async update(id: string, body: unknown) {
    const input = parseProjectInput(body);
    const version = (body as Record<string, unknown>).version;
    if (!Number.isSafeInteger(version) || (version as number) < 1)
      throw new BadRequestException('保存版本无效');
    const result = await this.prisma.$transaction(async tx => {
      await this.checkAsset(input.snapshot, tx);
      return tx.editorProject.updateMany({
        where: { id, version: version as number },
        data: { ...input, version: { increment: 1 } },
      });
    }, { isolationLevel: 'Serializable' });
    if (result.count !== 1)
      throw new ConflictException('项目已被更新或删除，请重新打开后再编辑');
    // 返回本次写入的版本，不让并发保存后的再次读取冒充本次回执。
    return { id, ...input, version: (version as number) + 1 };
  }
}
