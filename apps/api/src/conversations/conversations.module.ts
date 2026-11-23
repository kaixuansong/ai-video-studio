import { Module } from "@nestjs/common";
import { PrismaModule } from "../prisma/prisma.module.js";
import { ConversationsController } from "./conversations.controller.js";
import { ConversationsService } from "./conversations.service.js";
import { VideoTasksModule } from '../video-tasks/video-tasks.module.js'
import { AssetsModule } from '../assets/assets.module.js'
import { ReferenceImagesService } from './reference-images.service.js'
import { CreationRunsService } from './creation-runs.service.js'
import { CreationTextStreams } from './creation-text-streams.js'

@Module({
    imports:[
        PrismaModule,
        VideoTasksModule,
        AssetsModule
    ],
    controllers: [ConversationsController],
    providers: [ConversationsService, ReferenceImagesService, CreationRunsService, CreationTextStreams],
})
export class ConversationsModule {}
