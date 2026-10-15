import {
  BadRequestException,
  Injectable,
  NotFoundException,
  BadGatewayException,
  ConflictException,
  InternalServerErrorException
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { ConfigService } from '@nestjs/config';
import { VideoTasksService } from '../video-tasks/video-tasks.service.js';

export type CreateConversationInput = {
  prompt: string;
  mode: 'agent' | 'video';
  ratio: '16:9' | '9:16' | '1:1';
};
// 发送给文本模型的一条消息。
type ArkChatMessage = {
  role: 'system' | 'user' | 'assistant';
  content: string;
  reasoning_content?: string;
};

// 这里只描述当前代码会读取的响应字段。
type ArkChatResponse = {
  choices?: {
    finish_reason?: string;
    message?: {
      content?: string | null;
      reasoning_content?: string | null;
    };
  }[];
};


@Injectable()
export class ConversationsService {
  // 只记录当前进程中“哪些对话正在请求模型”。
  // 不是历史缓存，聊天内容仍然保存在数据库。
  private readonly replyingConversations = new Set<string>();

  constructor(private readonly prisma: PrismaService, private readonly videoTasksService: VideoTasksService,private readonly configService: ConfigService,) {}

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
  // 模型对一个对话的回复
  async replyToTurn(conversationId: string, turnId: string){
    // 场景：同一对话的上一次请求还没有结束，又点击了请求。
    if (this.replyingConversations.has(conversationId)) {
      throw new ConflictException('该对话正在回复，请稍候');
    }
    this.replyingConversations.add(conversationId);

    try {
    // 1. 查询该对话的 Agent 文字轮次。
    // 直接视频模式暂不混入这个文字规划上下文。
    const turns = await this.prisma.creationTurn.findMany({
      where: {
        conversationId,
        mode: 'agent',
      },
      orderBy: [
        { createdAt: 'asc' },
        { id: 'asc' },
      ],
      // 当前开发版最多支持20轮，多查一条用于判断是否超限。
      take: 21,
      select: {
        id: true,
        prompt: true,
        ratio: true,
        assistantContent: true,
        assistantReasoningContent: true,
      },
    });

    if (turns.length > 20) {
      throw new BadRequestException(
        '当前版本最多支持20轮Agent对话，请开启新对话',
      );
    }

    const currentTurn = turns.find((turn) => turn.id === turnId);

    // 同时检查轮次是否存在，以及是否属于指定对话。
    if (!currentTurn) {
      throw new NotFoundException('Agent创作轮次不存在');
    }

    // 场景：回复已保存，但前端没有收到响应，又请求了一次。
    // 直接返回已保存的内容，不重复调用模型。保护作用
    if (currentTurn.assistantContent !== null) {
      return {
        turnId: currentTurn.id,
        assistantContent: currentTurn.assistantContent,
      };
    }

    // 只允许回复最新的未回复轮次。
    // 避免修改旧轮次时，把后面用户的回答当成它的历史。
    const latestTurn = turns[turns.length - 1];

    if (latestTurn?.id !== turnId) {
      throw new ConflictException('请对最新一轮内容请求回复');
    }

// 系统说明分为三部分：
// 1. 规划助手如何与用户沟通。
// 2. 当前应用实际接入了哪些能力。
// 3. 哪些事情不能被当作已经执行或已经授权。
//
// 注意：这是帮助模型正确规划，不是执行权限校验。
// 后续真正生成视频时，仍然需要服务端检查参数和批准信息。
const messages: ArkChatMessage[] = [
  {
    role: 'system',
    content: [
      '你是视频创作提示词助手，请用中文回复。',

      // 用户只写一句简单需求，模型负责补充画面细节。
      '结合完整历史对话，将用户的生成需求整理成一段可直接交给视频生成模型的画面描述。',
      '描述主体、场景、动作、光线、风格和镜头运动。',
      '用户继续修改时，输出修改后的完整描述，不要只输出修改的部分。',
      '普通细节可以合理补充，不要反复要求用户提供完整方案。',

      // 这一步只改进画面描述，不让模型控制接口参数。
      '当前应用生成5秒视频，比例使用本轮界面选择。',
      '画面动作应适合在5秒内表现，不在回复中另外指定时长或比例。',
      '如果用户明确要求不同的时长或与界面冲突的比例，先说明限制，不擅自修改需求。',

      // 成功整理后只输出描述，避免把聊天话术传给视频模型。
      '对于明确且可支持的生成需求，只输出画面描述。',
      '不要输出标题、表格、JSON、参数列表或“下面为你生成”等聊天话术。',
      '不要承诺配乐、字幕、参考图生成或尚未接入的剪辑能力。',
      '如果需求不明确或不支持，应简短询问或说明，不能编造生成需求。',
      '你只负责整理描述，不得声称已经提交或完成视频生成。',
    ].join('\n'),
  },
]

    // 3. 按时间顺序恢复“用户 → 模型 → 用户 → 模型”。
    for (const turn of turns) {
      // messages就是传给模型的完整对话内容，这样遍历完后就形成了完整的对话历史内容
      messages.push({
        role: 'user',
        content:
          `${turn.prompt}\n\n` +
          `本轮界面选择的视频比例：${turn.ratio}`,
      });

      // 最新一轮还没有回复，所以只会追加它的 user 消息。
      // 已经回复的轮次追加 assistant
      if (turn.assistantContent !== null) {
        const assistantMessage: ArkChatMessage = {
          role: 'assistant',
          content: turn.assistantContent,
        };

        // 保留当前模型返回的推理字段，不混进正式回复。
        if (turn.assistantReasoningContent !== null) {
          assistantMessage.reasoning_content =
            turn.assistantReasoningContent;
        }

        messages.push(assistantMessage);
      }
    }

    // 简单的开发期输入上限，避免历史无限增长。
    // 字符数不是Token数，后续再做精确预算与摘要。
    const contextLength = messages.reduce(
      (total, message) =>
        total +
        message.content.length +
        (message.reasoning_content?.length ?? 0),
      0,
    );

    if (contextLength > 60_000) {
      throw new BadRequestException(
        '当前对话内容过长，请开启新对话',
      );
    }

    // 4. 读取后端配置，密钥不交给浏览器。
    const apiKey = this.configService.get<string>('ARK_API_KEY');
    const baseUrl = this.configService.get<string>('ARK_BASE_URL');
    const model = this.configService.get<string>('ARK_AGENT_MODEL');

    if (!apiKey || !baseUrl || !model) {
      throw new InternalServerErrorException(
        '缺少文本模型配置，请检查方舟环境变量',
      );
    }

    // 5. 请求文本模型。此处没有调用视频生成接口。
    let response: Response;

    try {
      response = await fetch(
        `${baseUrl.replace(/\/+$/, '')}/chat/completions`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model,
            messages,
            stream: false,
          }),
          signal: AbortSignal.timeout(120_000),
        },
      );
    } catch {
      throw new BadGatewayException(
        '文本模型连接失败或请求超时，本次未自动重试',
      );
    }

    if (!response.ok) {
      throw new BadGatewayException(
        `文本模型请求失败，状态码：${response.status}`,
      );
    }

    let result: ArkChatResponse;

    try {
      result = (await response.json()) as ArkChatResponse;
    } catch {
      throw new BadGatewayException('文本模型返回了无法解析的数据');
    }

    const choice = result?.choices?.[0];
    const content = choice?.message?.content;
    const reasoningContent = choice?.message?.reasoning_content;

    // TypeScript类型声明不会验证网络数据，因此仍要检查。
    // 被截断或没有正式回复的结果，不保存成一次成功回答。
    if (
      choice?.finish_reason !== 'stop' ||
      typeof content !== 'string' ||
      !content.trim()
    ) {
      throw new BadGatewayException(
        '模型没有返回完整的文字回复，本次未保存',
      );
    }

    // 6. 更新原来的轮次，不创建第二条用户消息。
    const updatedTurn = await this.prisma.creationTurn.update({
      where: {
        id: currentTurn.id,
      },
      data: {
        assistantContent: content,
        assistantReasoningContent:
          typeof reasoningContent === 'string'
            ? reasoningContent
            : null,
      },
      select: {
        id: true,
        assistantContent: true,
      },
    });

    // 页面目前只需要正式回复，不需要推理字段。
    return {
      turnId: updatedTurn.id,
      assistantContent: updatedTurn.assistantContent,
    };
  } finally {
    // 成功或失败都释放标记，否则出错后会一直显示“正在回复”。
    this.replyingConversations.delete(conversationId);
  }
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
            assistantContent: true,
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
