import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module.js';
import { EditorAgentController } from './editor-agent.controller.js';
import { EditorAgentService } from './editor-agent.service.js';
import { EditorGenerationsService } from './editor-generations.service.js';
import { VideoTasksModule } from '../video-tasks/video-tasks.module.js';

@Module({
  imports: [PrismaModule, VideoTasksModule],
  controllers: [EditorAgentController],
  providers: [EditorAgentService, EditorGenerationsService],
})
export class EditorAgentModule {}
