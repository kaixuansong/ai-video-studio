import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { EditorAgentService } from './editor-agent.service.js';

@Controller('editor-agent')
export class EditorAgentController {
  constructor(private readonly editorAgent: EditorAgentService) {}

  // 编辑状态目前只在浏览器，不创建Conversation/GenerationTask或新数据库表。
  @Post('trim-proposal')
  @HttpCode(HttpStatus.OK)
  propose(@Body() body: unknown) {
    return this.editorAgent.propose(body);
  }

  @Post('trim-result')
  @HttpCode(HttpStatus.OK)
  summarize(@Body() body: unknown) {
    return this.editorAgent.summarize(body);
  }
}
