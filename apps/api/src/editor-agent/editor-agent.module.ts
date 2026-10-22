import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module.js';
import { EditorAgentController } from './editor-agent.controller.js';
import { EditorAgentService } from './editor-agent.service.js';

@Module({
  imports: [PrismaModule],
  controllers: [EditorAgentController],
  providers: [EditorAgentService],
})
export class EditorAgentModule {}
