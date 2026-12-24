import {
  Injectable,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { PrismaMariaDb } from '@prisma/adapter-mariadb'
import { PrismaClient } from '../generated/prisma/client.js'
import { ForbiddenException } from '@nestjs/common'
import { scopeArgs } from './ownership.js'
import { configureCredits } from '../auth/credits.js'

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  constructor(configService: ConfigService) {
    const databaseUrl = configService.get<string>('DATABASE_URL')

    if (!databaseUrl) {
      throw new Error('缺少 DATABASE_URL 环境变量')
    }

    const adapter = new PrismaMariaDb(databaseUrl)

    super({ adapter })
    const scoped = this.$extends({ client: {
      onModuleInit: () => this.$connect(),
      onModuleDestroy: () => this.$disconnect(),
    }, query: { $allModels: {
      $allOperations({ model, operation, args, query }) {
        return query(scopeArgs(model, operation, args) as typeof args)
      },
    } } })
    configureCredits(async (id, kind) => {
      const field = kind === 'video' ? 'videoCredits' : kind === 'image' ? 'imageCredits' : 'modelCredits'
      await this.$transaction(async tx => {
        const user = await tx.user.findUniqueOrThrow({ where: { id } })
        if (user.role !== 'ADMIN') {
          const result = await tx.user.updateMany({ where: { id, [field]: { gt: 0 } }, data: { [field]: { decrement: 1 } } })
          if (!result.count) throw new ForbiddenException(kind === 'video' ? '该账号的一次视频生成机会已使用' : '该账号的体验额度已用完')
        }
        const budget = await tx.usageBudget.updateMany({
          where: { id: kind, remaining: { gt: 0 } }, data: { remaining: { decrement: 1 } },
        })
        if (!budget.count) throw new ForbiddenException('站点体验额度已用完，请联系管理员')
      })
    })
    return scoped as unknown as PrismaService
  }

  async onModuleInit() {
    await this.$connect()
  }

  async onModuleDestroy() {
    await this.$disconnect()
  }
}
