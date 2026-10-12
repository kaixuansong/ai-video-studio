import {
  Controller,
  Get,
  Param,
  Res,
} from '@nestjs/common'
import type { Response } from 'express'
import { AssetsService } from './assets.service.js'

@Controller('assets')
export class AssetsController {
  constructor(
    private readonly assetsService: AssetsService,
  ) {}

  @Get()
  findAll() {
    return this.assetsService.findAll()
  }

  @Get(':id/file')
  async getFile(
    @Param('id') id: string,
    @Res() response: Response,
  ) {
    const filePath =
      await this.assetsService.getFilePath(id)

    return response.sendFile(filePath)
  }
}