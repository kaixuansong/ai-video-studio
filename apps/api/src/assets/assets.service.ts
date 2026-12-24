import {
  BadGatewayException,
  ConflictException,
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { mkdir, writeFile, unlink, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { isUtf8 } from 'node:buffer';
import { PrismaService } from '../prisma/prisma.service.js';

// multipart 普通 filename 被按 Latin-1 读取时，中文的 UTF-8 字节会变成乱码。
// 只还原能完整解码的字节；正常中文和非 UTF-8 的重音字符保持原样。
function normalizeAssetName(name: string) {
  if ([...name].some(char => char.charCodeAt(0) > 255)) return name;
  const bytes = Buffer.from(name, 'latin1');
  return isUtf8(bytes) ? bytes.toString('utf8') : name;
}

export type SaveGeneratedVideoInput = {
  generationTaskId: string;
  sourceUrl: string;
  name: string;
  ratio: string;
  duration: number;
};

@Injectable()
export class AssetsService {
  constructor(private readonly prisma: PrismaService) {}

  async uploadImage(file?: { buffer: Buffer; originalname: string; size: number }) {
    if (!file || !file.size || file.size > 10 * 1024 * 1024) {
      throw new BadRequestException('请选择不超过10MB的JPG、PNG或WebP图片');
    }
    // 入口识别文件签名，而不是相信浏览器传来的 MIME 或扩展名。
    // 尺寸/可显示性由浏览器检查，最终可生成性仍由视频服务校验。
    const b = file.buffer;
    const png = b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const jpeg = b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    const webp = b.length >= 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP';
    if (!png && !jpeg && !webp) throw new BadRequestException('图片内容必须是JPG、PNG或WebP');
    const extension = png ? 'png' : jpeg ? 'jpeg' : 'webp';
    const storageKey = `images/upload-${randomUUID()}.${extension}`;
    const path = join(process.cwd(), 'storage', storageKey);
    await mkdir(join(process.cwd(), 'storage', 'images'), { recursive: true });
    await writeFile(path, b);
    try {
      return await this.prisma.asset.create({ data: {
        name: normalizeAssetName(file.originalname).slice(0, 80) || '首帧图片',
        type: 'image', storageKey, mimeType: `image/${extension}`,
      } });
    } catch (error) {
      // 文件已写入而数据库失败，只回收本次上传，不删除已有资产。
      await unlink(path).catch(() => undefined);
      throw error;
    }
  }

  async readImageDataUrl(assetId: string) {
    const asset = await this.prisma.asset.findUnique({ where: { id: assetId } });
    if (!asset || asset.type !== 'image') throw new BadRequestException('首帧图片不存在或不是图片资产');
    // localhost 的相对地址无法被方舟访问；读取自己保存的文件发送 Data URL，
    // 不让前端提供任意远程 URL，也不把图片二进制塞进 MySQL。
    const bytes = await readFile(join(process.cwd(), 'storage', asset.storageKey));
    return `data:${asset.mimeType};base64,${bytes.toString('base64')}`;
  }

  async uploadVideo(file?: {
    buffer: Buffer;
    originalname: string;
    size: number;
  }) {
    if (!file || !file.size || file.size > 100 * 1024 * 1024) {
      throw new BadRequestException('请选择不超过100MB的MP4或WebM视频');
    }
    // 不信任扩展名/MIME。这里只识别容器签名，不声称已经解码验证内容。
    const mp4 =
      file.buffer.length >= 12 &&
      file.buffer.toString('ascii', 4, 8) === 'ftyp';
    const webm =
      file.buffer.length >= 4 &&
      file.buffer.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
    if (!mp4 && !webm)
      throw new BadRequestException('仅支持MP4或WebM容器，文件内容无效');
    const storageKey = `videos/upload-${randomUUID()}.${mp4 ? 'mp4' : 'webm'}`;
    const path = join(process.cwd(), 'storage', storageKey);
    await mkdir(join(process.cwd(), 'storage', 'videos'), { recursive: true });
    await writeFile(path, file.buffer);
    try {
      // generationTaskId留空：上传文件是资产，不是生成任务。
      return await this.prisma.asset.create({
        data: {
          name: normalizeAssetName(file.originalname).slice(0, 80) || '上传视频',
          type: 'video',
          storageKey,
          mimeType: mp4 ? 'video/mp4' : 'video/webm',
        },
      });
    } catch (error) {
      await unlink(path).catch(() => undefined);
      throw error;
    }
  }

  async saveGeneratedVideo(input: SaveGeneratedVideoInput) {
    // 同一个生成任务已经保存过，就不要重复下载
    const existingAsset = await this.prisma.asset.findUnique({
      where: {
        generationTaskId: input.generationTaskId,
        ownerId: (await this.prisma.generationTask.findUniqueOrThrow({
          where: { id: input.generationTaskId }, select: { ownerId: true },
        })).ownerId,
      },
    });

    if (existingAsset) {
      return existingAsset;
    }

    let response: Response;

    try {
      response = await fetch(input.sourceUrl);
    } catch {
      throw new BadGatewayException('下载生成视频失败');
    }

    if (!response.ok) {
      throw new BadGatewayException(`下载生成视频失败：${response.status}`);
    }

    const fileName = `${input.generationTaskId}.mp4`;
    const storageKey = `videos/${fileName}`;

    const videoDirectory = join(process.cwd(), 'storage', 'videos');

    const filePath = join(videoDirectory, fileName);

    // storage/videos 不存在时自动创建
    await mkdir(videoDirectory, {
      recursive: true,
    });

    // 当前视频较短，先使用容易理解的方式写入文件
    const videoBuffer = Buffer.from(await response.arrayBuffer());

    await writeFile(filePath, videoBuffer);

    // 文件保存成功后，再记录到数据库
    return this.prisma.asset.create({
      data: {
        name: input.name.trim().slice(0, 30) || '未命名视频',
        type: 'video',
        storageKey,
        mimeType: response.headers.get('content-type') || 'video/mp4',
        ratio: input.ratio,
        duration: input.duration,
        generationTaskId: input.generationTaskId,
      },
    });
  }

  async uploadAudio(file?: { buffer: Buffer; originalname: string; size: number }) {
    if (!file || !file.size || file.size > 20 * 1024 * 1024) {
      throw new BadRequestException('请选择不超过20MB的MP3或WAV音频');
    }
    // 检查文件签名，不相信扩展名。这里只识别格式，能否解码仍由浏览器验证。
    const b = file.buffer;
    const mp3 = b.length >= 4 && (b.toString('ascii', 0, 3) === 'ID3' ||
      (b[0] === 0xff && (b[1]! & 0xe0) === 0xe0 && (b[1]! & 0x06) !== 0));
    const wav = b.length >= 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WAVE';
    if (!mp3 && !wav) throw new BadRequestException('仅支持MP3或WAV，文件内容无效');
    const storageKey = `audio/upload-${randomUUID()}.${mp3 ? 'mp3' : 'wav'}`;
    const path = join(process.cwd(), 'storage', storageKey);
    await mkdir(join(process.cwd(), 'storage', 'audio'), { recursive: true });
    await writeFile(path, b);
    try {
      return await this.prisma.asset.create({ data: {
        name: normalizeAssetName(file.originalname).slice(0, 80) || '背景音乐', type: 'audio', storageKey,
        mimeType: mp3 ? 'audio/mpeg' : 'audio/wav',
      } });
    } catch (error) {
      await unlink(path).catch(() => undefined);
      throw error;
    }
  }

  async removeVideo(id: string) {
    const key = await this.prisma.$transaction(async tx => {
      const asset = await tx.asset.findUnique({ where: { id }, include: { generationTask: true } });
      if (!asset || asset.type !== 'video') throw new NotFoundException('视频不存在');
      if (!/^videos\/[\w-]+\.(mp4|webm)$/.test(asset.storageKey)) throw new BadRequestException('视频存储路径异常');
      const project = await tx.editorProject.findFirst({
        where: { OR: [
          { snapshot: { path: '$.assetId', equals: id } },
          { snapshot: { path: '$.assets', array_contains: [{ id }] } },
          { snapshot: { path: '$.clips', array_contains: [{ assetId: id }] } },
        ] }, select: { name: true },
      });
      if (project) throw new ConflictException(`「${project.name}」仍在使用该视频，请先从项目移除并保存`);
      if (asset.generationTask?.turnId) throw new ConflictException('该视频仍关联创作记录，请先处理对应的对话轮次或编辑项目');
      await tx.asset.delete({ where: { id } });
      if (asset.generationTaskId) await tx.generationTask.delete({ where: { id: asset.generationTaskId } });
      return asset.storageKey;
    }, { isolationLevel: 'Serializable' });
    // 数据库提交后再清理文件，事务回滚不会导致原素材丢失。
    try {
      await unlink(join(process.cwd(), 'storage', key));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.error('视频文件清理失败', key, error);
        return { id, warning: '资产记录已删除，服务器文件清理失败' };
      }
    }
    return { id };
  }

  async findAll() {
    const assets = await this.prisma.asset.findMany({
      orderBy: {
        createdAt: 'desc',
      },
      select: {
        id: true,
        name: true,
        type: true,
        mimeType: true,
        ratio: true,
        duration: true,
        createdAt: true,
      },
    });
    // 兼容此前已保存的乱码名称，只修正响应，不批量改写旧资产或文件。
    return assets.map(asset => ({ ...asset, name: normalizeAssetName(asset.name) }));
  }

  async getFilePath(assetId: string) {
    const asset = await this.prisma.asset.findUnique({
      where: {
        id: assetId,
      },
      select: {
        storageKey: true,
      },
    });

    if (!asset) {
      throw new NotFoundException('资产不存在');
    }

    return join(process.cwd(), 'storage', asset.storageKey);
  }
}
