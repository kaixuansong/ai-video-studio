import { BadRequestException, Body,Controller,Post,Get,Param,Query,Res } from "@nestjs/common";
import type { Response } from 'express';
import { VideoTasksService } from "./video-tasks.service.js";
import type { CreateVideoTaskInput } from "./video-tasks.service.js";
import { VideoTaskEventsService } from './video-task-events.service.js';
//接收前端的 HTTP 请求，并转发给 Service 层处理。
@Controller('video-tasks')
export class VideoTasksController{
    constructor(private readonly videoTasksService:VideoTasksService,
      private readonly events: VideoTaskEventsService){}

    // 当前应用已登记任务的全局通知，不广播数据库里的所有任务。
    @Get('events')
    streamTasks(@Query('ids') ids: unknown, @Query('turns') turns: unknown, @Res() response: Response) {
      const readIds = (value: unknown) => {
        if (value === undefined || value === '') return [];
        if (typeof value !== 'string' || !/^[\w-]{1,200}(,[\w-]{1,200})*$/.test(value)) {
          throw new BadRequestException('请提供有效的任务或轮次ID');
        }
        return [...new Set(value.split(','))];
      }
      const taskIds = readIds(ids), turnIds = readIds(turns);
      if (!taskIds.length && !turnIds.length || taskIds.length + turnIds.length > 100) {
        throw new BadRequestException('请订阅1～100个任务或轮次');
      }
      response.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      response.setHeader('Cache-Control', 'no-cache, no-transform');
      response.setHeader('X-Accel-Buffering', 'no');
      response.flushHeaders();
      const stop = this.events.observe(taskIds, event => {
        if (!response.destroyed && !response.writableEnded) {
          response.write(`event: task\ndata: ${JSON.stringify(event)}\n\n`);
        }
      }, turnIds);
      const heartbeat = setInterval(() => {
        if (!response.destroyed && !response.writableEnded) response.write(': keepalive\n\n');
      }, 15_000);
      response.once('close', () => { clearInterval(heartbeat); stop(); });
    }

    @Post()
    createVideoTask(@Body() body:CreateVideoTaskInput){
        return this.videoTasksService.create(body)
    }
    @Get(':id')
    getVideoTask(@Param('id') id:string){
        return this.videoTasksService.get(id)
    }
    @Post(':id/cancel')
    cancelVideoTask(@Param('id') id: string) {
    return this.videoTasksService.cancel(id)
    }
}
