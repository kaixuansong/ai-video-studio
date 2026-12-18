import {
  Controller,
  Delete,
  Get,
  Param,
  Res,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { AssetsService } from './assets.service.js';

@Controller('assets')
export class AssetsController {
  constructor(private readonly assetsService: AssetsService) {}

  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.assetsService.removeVideo(id);
  }

  @Get()
  findAll() {
    return this.assetsService.findAll();
  }

  @Post('upload-video')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 100 * 1024 * 1024, files: 1, fields: 0 },
    }),
  )
  uploadVideo(
    @UploadedFile()
    file?: {
      buffer: Buffer;
      originalname: string;
      size: number;
    },
  ) {
    return this.assetsService.uploadVideo(file);
  }

  @Get(':id/file')
  async getFile(@Param('id') id: string, @Res() response: Response) {
    const filePath = await this.assetsService.getFilePath(id);

    return response.sendFile(filePath);
  }

  @Post('upload-audio')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 20 * 1024 * 1024, files: 1, fields: 0 } }))
  uploadAudio(@UploadedFile() file?: { buffer: Buffer; originalname: string; size: number }) {
    return this.assetsService.uploadAudio(file);
  }

  @Post('upload-image')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 0 } }))
  uploadImage(@UploadedFile() file?: { buffer: Buffer; originalname: string; size: number }) {
    return this.assetsService.uploadImage(file);
  }
}
