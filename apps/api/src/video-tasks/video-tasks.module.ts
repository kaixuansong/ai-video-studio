import { Module } from "@nestjs/common";
import { VideoTasksController } from "./video-tasks.controller.js";
import { VideoTasksService } from "./video-tasks.service.js";
import { PrismaModule } from '../prisma/prisma.module.js'
import { AssetsModule } from '../assets/assets.module.js'
@Module({
    imports: [PrismaModule,AssetsModule],
    controllers:[VideoTasksController],
    providers:[VideoTasksService],
    // 允许 ConversationsService 使用任务清理能力
    exports: [VideoTasksService],
})
export class VideoTasksModule{}
