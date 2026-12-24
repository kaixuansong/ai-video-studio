import { Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { ConfigModule } from '@nestjs/config';
import { VideoTasksModule } from './video-tasks/video-tasks.module.js';
import { PrismaModule } from './prisma/prisma.module.js'
import { ConversationsModule } from './conversations/conversations.module.js'
import { EditorAgentModule } from './editor-agent/editor-agent.module.js';
import { ProjectsModule } from './projects/projects.module.js';
import { AuthModule } from './auth/auth.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal:true,
      envFilePath:'.env'
    }),
    PrismaModule,
    AuthModule,
    VideoTasksModule,
    ConversationsModule,
    EditorAgentModule,
    ProjectsModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
