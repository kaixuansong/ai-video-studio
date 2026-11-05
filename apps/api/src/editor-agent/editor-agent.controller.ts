import { Body, Controller, Get, Param, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { EditorAgentService } from './editor-agent.service.js';
import { EditorGenerationsService } from './editor-generations.service.js';

@Controller('editor-agent')
export class EditorAgentController {
  constructor(private readonly editorAgent: EditorAgentService, private readonly generations: EditorGenerationsService) {}

  @Get('projects/:projectId/generations')
  generationsForProject(@Param('projectId') projectId: string) {
    return this.generations.list(projectId);
  }

  @Post('projects/:projectId/generations/:turnId')
  generate(@Param('projectId') projectId: string, @Param('turnId') turnId: string, @Body() body: unknown) {
    return this.generations.submit(projectId, turnId, body);
  }

  // 编辑建议不写工程；生成建议保存到项目创作记录，确认后才创建真实视频任务。
  @Post('proposal')
  @HttpCode(HttpStatus.OK)
  propose(@Body() body: unknown) {
    return this.editorAgent.propose(body);
  }

  @Post('result')
  @HttpCode(HttpStatus.OK)
  summarize(@Body() body: unknown) {
    return this.editorAgent.summarize(body);
  }
}
