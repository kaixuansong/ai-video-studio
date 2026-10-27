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
      select: { id: true, name: true, updatedAt: true },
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

  private async checkAsset(snapshot: ProjectSnapshot) {
    const ids = snapshot.assets?.map(a => a.id) ?? (snapshot.assetId ? [snapshot.assetId] : []);
    // 最多10份素材，逐一检查实际资产，不因为第一个存在就接受整个项目。
    for (const id of ids) {
      const asset = await this.prisma.asset.findUnique({ where: { id } });
      if (!asset || asset.type !== 'video') throw new BadRequestException('项目中的视频素材不存在');
    }
    // 快照入口已限制同一首音乐；分成多段也只查询一次资产。
    const musicId = snapshot.audioClips !== undefined ? snapshot.audioClips[0]?.assetId : snapshot.backgroundAudio?.assetId;
    if (musicId) {
      const audio = await this.prisma.asset.findUnique({ where: { id: musicId } });
      if (!audio || audio.type !== 'audio') throw new BadRequestException('项目中的音频素材不存在');
    }
  }

  async create(body: unknown) {
    const input = parseProjectInput(body);
    await this.checkAsset(input.snapshot);
    return this.prisma.editorProject.create({ data: input });
  }

  async update(id: string, body: unknown) {
    const input = parseProjectInput(body);
    const version = (body as Record<string, unknown>).version;
    if (!Number.isSafeInteger(version) || (version as number) < 1)
      throw new BadRequestException('保存版本无效');
    await this.checkAsset(input.snapshot);
    // 比较与写入在同一条SQL中完成，防止旧标签页覆盖较新的保存。
    const result = await this.prisma.editorProject.updateMany({
      where: { id, version: version as number },
      data: { ...input, version: { increment: 1 } },
    });
    if (result.count !== 1)
      throw new ConflictException('项目已被更新或删除，请重新打开后再编辑');
    // 返回本次写入的版本，不让并发保存后的再次读取冒充本次回执。
    return { id, ...input, version: (version as number) + 1 };
  }
}
