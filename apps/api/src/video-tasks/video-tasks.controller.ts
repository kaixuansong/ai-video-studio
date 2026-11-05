import { Body,Controller,Post,Get,Param } from "@nestjs/common";
import { VideoTasksService } from "./video-tasks.service.js";
import type { CreateVideoTaskInput } from "./video-tasks.service.js";
//接收前端的 HTTP 请求，并转发给 Service 层处理。
@Controller('video-tasks')
export class VideoTasksController{
    constructor(private readonly videoTasksService:VideoTasksService){}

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
