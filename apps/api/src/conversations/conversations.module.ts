import { Module } from "@nestjs/common";
import { PrismaModule } from "../prisma/prisma.module.js";
import { ConversationsController } from "./conversations.controller.js";
import { ConversationsService } from "./conversations.service.js";
import { VideoTasksModule } from '../video-tasks/video-tasks.module.js'

@Module({
    imports:[
        PrismaModule,
        VideoTasksModule
    ],
    controllers: [ConversationsController],
    providers: [ConversationsService],
})
export class ConversationsModule {}