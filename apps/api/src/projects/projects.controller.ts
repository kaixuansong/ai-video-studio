import { Body, Controller, Get, Param, Post, Put } from '@nestjs/common';
import { ProjectsService } from './projects.service.js';

@Controller('projects')
export class ProjectsController {
  constructor(private readonly projects: ProjectsService) {}
  @Get() list() {
    return this.projects.list();
  }
  @Get(':id') get(@Param('id') id: string) {
    return this.projects.findOne(id);
  }
  @Post() create(@Body() body: unknown) {
    return this.projects.create(body);
  }
  @Put(':id') update(@Param('id') id: string, @Body() body: unknown) {
    return this.projects.update(id, body);
  }
}
