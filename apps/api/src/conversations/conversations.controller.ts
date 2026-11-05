import { Controller,Get ,Body,Post,Param,Delete,HttpCode,HttpStatus } from "@nestjs/common";
import { ConversationsService } from "./conversations.service.js";
import type { CreateConversationInput } from './conversations.service.js'
import { Headers, Res, HttpException } from '@nestjs/common';
import type { Response } from 'express';
import { ReferenceImagesService } from './reference-images.service.js';
import { CreationRunsService } from './creation-runs.service.js';

@Controller('conversations')
export class ConversationsController{
    constructor(private readonly conversationsService:ConversationsService, private readonly referenceImages: ReferenceImagesService,
      private readonly creationRuns: CreationRunsService){}

    @Get(':conversationId/turns/:turnId/run')
    getRun(@Param('conversationId') conversationId: string, @Param('turnId') turnId: string) {
      return this.creationRuns.snapshot(conversationId, turnId);
    }

    @Get(':conversationId/turns/:turnId/run/events')
    async streamRunText(@Param('conversationId') conversationId: string, @Param('turnId') turnId: string, @Res() response: Response) {
      // 入口检查归属。连接只读取文字，不启动/恢复任何模型或生成任务。
      await this.creationRuns.snapshot(conversationId, turnId);
      if (response.destroyed) return;
      response.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      response.setHeader('Cache-Control', 'no-cache, no-transform');
      response.setHeader('X-Accel-Buffering', 'no');
      response.flushHeaders();
      const stop = this.creationRuns.observeText(turnId, event => {
        if (!response.destroyed && !response.writableEnded) response.write(`event: text\ndata: ${JSON.stringify(event)}\n\n`);
      });
      // 注释心跳不会进入业务事件；关闭页面只清订阅和心跳，不取消后台工作。
      const heartbeat = setInterval(() => {
        if (!response.destroyed && !response.writableEnded) response.write(': keepalive\n\n');
      }, 15_000);
      response.once('close', () => { clearInterval(heartbeat); stop(); });
    }

    @Post(':conversationId/turns/:turnId/run/stop')
    @HttpCode(HttpStatus.OK)
    stopRun(@Param('conversationId') conversationId: string, @Param('turnId') turnId: string) {
      return this.creationRuns.stop(conversationId, turnId);
    }

    @Post(':conversationId/turns/:turnId/run/confirm-image')
    @HttpCode(HttpStatus.OK)
    confirmRunImage(@Param('conversationId') conversationId: string, @Param('turnId') turnId: string, @Body('assetId') assetId: unknown) {
      return this.creationRuns.confirmImage(conversationId, turnId, assetId);
    }

    @Post(':conversationId/turns/:turnId/image')
    @HttpCode(HttpStatus.OK)
    createReferenceImage(@Param('conversationId') conversationId: string, @Param('turnId') turnId: string) {
      return this.referenceImages.create(conversationId, turnId);
    }

    @Get(':conversationId/turns/:turnId/image')
    getReferenceImage(@Param('conversationId') conversationId: string, @Param('turnId') turnId: string) {
      return this.referenceImages.get(conversationId, turnId);
    }

    @Get()
    findAll(){
        return this.conversationsService.findAll()
    }
    @Post()
    create(@Body() body: CreateConversationInput) {
        return this.conversationsService.create(body)
    }
    @Post(':id/turns')
    addTurn(@Param('id')id:string,@Body()body:CreateConversationInput){
        return this.conversationsService.addTurn(id,body)
    }
    @Get(':id')
    findOne(@Param('id') id: string){
        return this.conversationsService.findOne(id)
    }
    @Delete(':conversationId/turns/:turnId')
    @HttpCode(HttpStatus.NO_CONTENT)
    // 这是 状态码装饰器，强制接口返回 204 No Content。对于 DELETE 操作，通常客户端只需要知道“删除成功了”即可。
//      既然数据已经被删了，再返回被删的数据既浪费流量，也没有意义。
//      这是 RESTful API 的最佳实践。
    async deleteTurn(@Param('conversationId') conversationId: string,@Param('turnId') turnId: string,
    ) {
        await this.conversationsService.deleteTurn(
            conversationId,
            turnId,
        )
    }
    // 仅用于用户主动确认方案；自动生成由replyToTurn在后端完成。
    @Post(':conversationId/turns/:turnId/generate')
    @HttpCode(HttpStatus.OK)
    confirmGeneration(
      @Param('conversationId') conversationId: string,
      @Param('turnId') turnId: string,
    ) {
      return this.conversationsService.confirmGeneration(conversationId, turnId);
    }
    // 只总结数据库里的真实终态，不接受客户端传来的成功/失败，不创建视频。
    @Post(':conversationId/turns/:turnId/result')
    @HttpCode(HttpStatus.OK)
    summarizeResult(
      @Param('conversationId') conversationId: string,
      @Param('turnId') turnId: string,
    ) {
      return this.conversationsService.summarizeResult(conversationId, turnId);
    }
 @Post(':conversationId/turns/:turnId/reply')
@HttpCode(HttpStatus.OK)
async replyToTurn(
  @Param('conversationId') conversationId: string,
  @Param('turnId') turnId: string,
  @Headers('accept') accept: string | undefined,
  @Res() response: Response,
) {
  // Apifox可使用JSON查看完整结果；页面沿用SSE连接。
  if (!accept?.includes('text/event-stream')) {
    const reply = await this.conversationsService.replyToTurn(
      conversationId,
      turnId,
      () => {}, // 只等待完整结果，不逐段发送。
    );

    response.status(HttpStatus.OK).json(reply);
    return;
  }

  let disconnected = false;

  const markDisconnected = () => {
    // 浏览器关闭，只停止发送。
    // Service 仍继续读取模型回复并保存。
    disconnected = true;
  };
// 浏览器关闭，response 触发 'close' 事件
  response.on('close', markDisconnected);

  // 统一发送一个 SSE 事件。
  const sendEvent = (
    event: 'delta' | 'done' | 'error',
    data: unknown,
  ) => {
    if (
      disconnected ||
      response.destroyed ||
      response.writableEnded
    ) {
      return;
    }

    try {
      // SSE 使用空行分隔事件。
      // JSON.stringify 会处理正文中的换行等字符。
      response.write(
        `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
      );
    } catch {
      // 浏览器发送失败，不应打断 Service 的保存流程。
      disconnected = true;
    }
  };

  try {
    response.status(HttpStatus.OK);

    response.setHeader(
      'Content-Type',
      'text/event-stream; charset=utf-8',
    );
    response.setHeader(
      'Cache-Control',
      'no-cache, no-transform',
    );
    response.setHeader('X-Accel-Buffering', 'no');

    // 先发送响应头，客户端随后持续接收正文。// 立即发送响应头，不等 body
    response.flushHeaders();
      // 调用 Service，传入真实的 onDelta
    const reply = await this.conversationsService.replyToTurn(
      conversationId,
      turnId,

      // 这就是 Service 中 onDelta 对应的函数。
      // Service 每调用一次，就向浏览器发送一段正文。
      (text) => {
        sendEvent('delta', {
          turnId,
          text,
        });
      },
    );

    // await 返回时，Service 已保存完整回复。
    // 已保存的历史回复也可以直接返回 done。
    // 此时reply中是turnId和完整的回复正文
    sendEvent('done', reply);
  } catch (error) {
    console.error('Agent 回复失败', error);

    // 流已经开始，通过 error 事件通知客户端。
    sendEvent('error', {
      turnId,
      message:
        error instanceof HttpException
          ? error.message
          : 'Agent 回复异常，请稍后查看历史记录',
    });
  } finally {
    response.off('close', markDisconnected);

    if (!response.destroyed && !response.writableEnded) {
      response.end();
    }
  }
}
}
