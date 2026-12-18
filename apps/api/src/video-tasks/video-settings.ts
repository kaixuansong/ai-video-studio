import { BadRequestException } from '@nestjs/common';

export type VideoSettings = { duration: number; resolution: '480p' | '720p' };

export function videoSettings(value: unknown): VideoSettings {
  if (value === undefined) return { duration: 4, resolution: '480p' };
  if (!value || typeof value !== 'object' || !('duration' in value) || !('resolution' in value))
    throw new BadRequestException('请同时选择时长和分辨率');
  const { duration, resolution } = value;
  if (typeof duration !== 'number' || !Number.isInteger(duration) || duration < 4 || duration > 15)
    throw new BadRequestException('视频时长应为 4～15 秒的整数');
  if (resolution !== '480p' && resolution !== '720p')
    throw new BadRequestException('仅支持 480p 或 720p');
  return { duration, resolution };
}
