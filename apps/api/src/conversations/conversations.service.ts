import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { VideoTasksService } from '../video-tasks/video-tasks.service.js';

export type CreateConversationInput = {
  prompt: string;
  mode: 'agent' | 'video';
  ratio: '16:9' | '9:16' | '1:1';
};

@Injectable()
export class ConversationsService {
  constructor(private readonly prisma: PrismaService, private readonly videoTasksService: VideoTasksService,) {}

  private validateInput(input: CreateConversationInput) {
    const prompt = input.prompt?.trim();

    if (!prompt) {
      throw new BadRequestException('创作内容不能为空');
    }

    if (input.mode !== 'agent' && input.mode !== 'video') {
      throw new BadRequestException('不支持该创作模式');
    }

    const supportedRatios = ['16:9', '9:16', '1:1'];

    if (!supportedRatios.includes(input.ratio)) {
      throw new BadRequestException('不支持该视频比例');
    }

    return prompt;
  }

  // 查询 conversations 表的多条记录,用于展示侧边栏列表
  findAll() {
    return this.prisma.conversation.findMany({
      orderBy: {
        updatedAt: 'desc',
      },
      // 只查侧栏需要的字段
      select: {
        id: true,
        title: true,
        updatedAt: true,
      },
    });
  }
  // 新建一个对话，要创建对话和turn，此时turn中的conversationId对应创建对话的id
  create(input: CreateConversationInput) {
    const prompt = this.validateInput(input);
    return this.prisma.conversation.create({
      data: {
        title: prompt.slice(0, 12),
        turns: {
          create: {
            prompt,
            mode: input.mode,
            ratio: input.ratio,
          },
        },
      },
      select: {
        id: true,
        title: true,
        updatedAt: true,
        turns: {
          select: {
            id: true,
            prompt: true,
            mode: true,
            ratio: true,
            createdAt: true,
          },
        },
      },
    });
  }
  // 在一个conversation中继续对话要单独添加对话，那么这个对话对应哪个conversation？此时需要新的
  // 接口，提供conversationId
  async addTurn(conversationId: string, input: CreateConversationInput) {
    const prompt = this.validateInput(input);
    // 根据对话id查询对话，场景数据已被删除场景。
    const existingConversation = await this.prisma.conversation.findUnique({
      where: {
        id: conversationId,
      },
    });
    // 没有找到这个对话id，说明可能被删了，停止执行
    if (!existingConversation) {
      throw new NotFoundException('对话不存在');
    }
    // 创建一条新轮次
    const newTurn = await this.prisma.creationTurn.create({
      data: {
        conversationId,
        prompt,
        mode: input.mode,
        ratio: input.ratio,
      },
    });
    // 更新对话时间，这样最近继续传作的对话可以排到侧栏前面
    await this.prisma.conversation.update({
      where: {
        id: conversationId,
      },
      data: {
        updatedAt: new Date(),
      },
    });
    return newTurn;
  }
  async findOne(conversationId: string) {
    // 用户点击历史记录或者刷新页面，需要根据对话id找回完整对话
    const conversation = await this.prisma.conversation.findUnique({
      where: {
        id: conversationId,
      },
      // 只返回创建页面真正需要的数据
      select: {
        id: true,
        title: true,
        createdAt: true,
        updatedAt: true,
        // 查询这条对话中的全部用户提交
        turns: {
          // 场景：聊天内容必须按照提交时间从上到下显示
          orderBy: {
            createdAt: 'asc',
          },
          select: {
            id: true,
            prompt: true,
            mode: true,
            ratio: true,
            createdAt: true,
            // 查询每次提交产生的视频任务
            generationTasks: {
              // 场景：一次提交可能重新生成多次，
              // 按时间展示不同生成版本
              orderBy: {
                createdAt: 'asc',
              },
              select: {
                id: true,
                status: true,
                ratio: true,
                duration: true,
                resolution: true,
                videoUrl: true,
                errorMessage: true,
                createdAt: true,
                asset: {
                  select: {
                    id: true,
                  },
                },
              },
            },
          },
        },
      },
    });
    // 场景：侧栏里可能保存了已经删除或失效的对话 ID
    if (!conversation) {
      throw new NotFoundException('对话不存在');
    }
    return conversation;
  }
  async deleteTurn(conversationId:string,turnId: string,){
    // 第一步：找到对话中的所有生成任务。
    const turn=await this.prisma.creationTurn.findFirst({
      where:{
        id:turnId,
        conversationId:conversationId
      },
      select:{
        id:true,
        generationTasks:{
          select:{
            id:true,
            status:true
          }
        }
      }
    })
    if (!turn) {
      throw new NotFoundException(
        '创作内容不存在',
      )
    }
    // 检查是一个turn中是否有running中的task
     const hasRunningTask =
      turn.generationTasks.some(
        (task) => task.status === 'running',
      )

    if (hasRunningTask) {
      throw new BadRequestException(
        '该内容还有正在生成的任务，暂时不能删除',
      )
    }
    // 清理目标 Turn 关联的 Provider 任务,也就是调用火山引擎的取消任务接口
    for(const task of turn.generationTasks){
      await this.videoTasksService.removeExternalTask(
        task.id,
      )
    }
    const taskIds = turn.generationTasks.map(
      (task) => task.id,
    )
    // 删除目标 Turn 的任务和目标 Turn。
    // 用事务保证turn和对应的tasks都删掉
    await this.prisma.$transaction([
      // 删除多条数据
      this.prisma.generationTask.deleteMany({
        where:{
          id:{
            in:taskIds
          }
        }
      }),
      this.prisma.creationTurn.delete({
        where:{
          id:turnId
        }
      }),


    ])
  }
}
