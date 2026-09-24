import { Module } from "@nestjs/common";
import { VideoTasksController } from "./video-tasks.controller.js";
import { VideoTasksService } from "./video-tasks.service.js";
import { PrismaModule } from '../prisma/prisma.module.js'
@Module({
    imports: [PrismaModule],
    controllers:[VideoTasksController],
    providers:[VideoTasksService],
})
export class VideoTasksModule{}
