import {
  BadGatewayException,
  Injectable,
  NotFoundException
} from '@nestjs/common'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PrismaService } from '../prisma/prisma.service.js'

export type SaveGeneratedVideoInput = {
  generationTaskId: string
  sourceUrl: string
  name: string
  ratio: string
  duration: number
}

@Injectable()
export class AssetsService {
  constructor(private readonly prisma: PrismaService) {}

  async saveGeneratedVideo(
    input: SaveGeneratedVideoInput,
  ) {
    // 同一个生成任务已经保存过，就不要重复下载
    const existingAsset =
      await this.prisma.asset.findUnique({
        where: {
          generationTaskId: input.generationTaskId,
        },
      })

    if (existingAsset) {
      return existingAsset
    }

    let response: Response

    try {
      response = await fetch(input.sourceUrl)
    } catch {
      throw new BadGatewayException('下载生成视频失败')
    }

    if (!response.ok) {
      throw new BadGatewayException(
        `下载生成视频失败：${response.status}`,
      )
    }

    const fileName = `${input.generationTaskId}.mp4`
    const storageKey = `videos/${fileName}`

    const videoDirectory = join(
      process.cwd(),
      'storage',
      'videos',
    )

    const filePath = join(videoDirectory, fileName)

    // storage/videos 不存在时自动创建
    await mkdir(videoDirectory, {
      recursive: true,
    })

    // 当前视频较短，先使用容易理解的方式写入文件
    const videoBuffer = Buffer.from(
      await response.arrayBuffer(),
    )

    await writeFile(filePath, videoBuffer)

    // 文件保存成功后，再记录到数据库
    return this.prisma.asset.create({
      data: {
        name:
          input.name.trim().slice(0, 30) ||
          '未命名视频',
        type: 'video',
        storageKey,
        mimeType:
          response.headers.get('content-type') ||
          'video/mp4',
        ratio: input.ratio,
        duration: input.duration,
        generationTaskId:
          input.generationTaskId,
      },
    })
  }

async findAll() {
  return this.prisma.asset.findMany({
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
  })
}

async getFilePath(assetId: string) {
  const asset = await this.prisma.asset.findUnique({
    where: {
      id: assetId,
    },
    select: {
      storageKey: true,
    },
  })

  if (!asset) {
    throw new NotFoundException('资产不存在')
  }

  return join(
    process.cwd(),
    'storage',
    asset.storageKey,
  )
}
}