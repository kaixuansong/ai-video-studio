import { BadGatewayException, BadRequestException, ConflictException, Injectable, InternalServerErrorException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service.js';
import { AssetsService } from '../assets/assets.service.js';
import { readStoredDecision } from './agent-decision.js';
import { spendCredit } from '../auth/credits.js';

// 返回界面需要的执行状态，不返回密钥、Base64、存储路径或完整Provider响应。
export const REFERENCE_IMAGE_SELECT = { turnId: true, status: true, assetId: true, errorMessage: true } as const;

@Injectable()
export class ReferenceImagesService {
  constructor(private readonly prisma: PrismaService, private readonly config: ConfigService, private readonly assets: AssetsService) {}

  async get(conversationId: string, turnId: string) {
    const turn = await this.prisma.creationTurn.findFirst({ where: { id: turnId, conversationId }, select: { referenceImage: { select: REFERENCE_IMAGE_SELECT } } });
    if (!turn) throw new NotFoundException('创作轮次不存在');
    return turn.referenceImage;
  }

  // 仅由用户点击“生成1张参考图”触发；没有从LLM结果或历史GET自动调用。
  async create(conversationId: string, turnId: string, options?: { autonomousExecution: true }) {
    const turn = await this.prisma.creationTurn.findFirst({ where: { id: turnId, conversationId }, include: { run: { select: { status: true } }, referenceImage: { select: REFERENCE_IMAGE_SELECT } } });
    if (!turn) throw new NotFoundException('创作轮次不存在');
    if (turn.referenceImage) return turn.referenceImage;
    if (turn.run && !options?.autonomousExecution) throw new BadRequestException('自主任务的图片由已授权运行执行，请查看本轮进度');
    const decision = readStoredDecision(turn.agentDecision);
    if (turn.mode !== 'agent' || decision?.action !== 'prepare_image' || !turn.assistantContent || turn.executionClaimedAt) {
      throw new BadRequestException('本轮没有可执行的参考图方案');
    }
    const latest = await this.prisma.creationTurn.findFirst({ where: { conversationId, mode: 'agent' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true } });
    if (latest?.id !== turnId) throw new ConflictException('只能生成最新一轮的参考图，请重新提交修改要求');
    const apiKey = this.config.get<string>('ARK_API_KEY');
    const baseUrl = this.config.get<string>('ARK_BASE_URL');
    const model = this.config.get<string>('ARK_IMAGE_MODEL') || 'doubao-seedream-4-0-250828';
    if (!apiKey || !baseUrl) throw new InternalServerErrorException('缺少方舟生图配置');
    const size = { '16:9': '2560x1440', '9:16': '1440x2560', '1:1': '2048x2048' }[turn.ratio];
    if (!size) throw new BadRequestException('不支持该图片比例');
    // 已校验本轮确实是prepare_image，才按有无原图选择图生图/文生图。
    // 复用资产读取：本地URL无法被方舟访问，因此发送Data URL，不复制原资产。
    const sourceImage = turn.firstFrameAssetId
      ? await this.assets.readImageDataUrl(turn.firstFrameAssetId) : undefined;

    // 唯一turnId是数据库防重复点。两实例并发点击也只有一个能取得执行权；
    // 超时、关页或失败均不删除记录，不会因为重发POST再次付费。
    const claimed = await this.prisma.referenceImage.createMany({ data: [{ turnId, model, size }], skipDuplicates: true });
    if (claimed.count === 0) return this.get(conversationId, turnId);
    let response: Response | undefined;
    try {
      await spendCredit('image');
      response = await fetch(`${baseUrl.replace(/\/+$/, '')}/images/generations`, {
        method: 'POST', headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, prompt: decision.imagePrompt, ...(sourceImage ? { image: sourceImage } : {}), size, stream: false,
          sequential_image_generation: 'disabled', response_format: 'b64_json', watermark: true }),
        // 与页面连接分离：关页只停止前端等待，服务端继续保存，不重发创建。
        signal: AbortSignal.timeout(120_000),
      });
      if (!response.ok) {
        // 方舟的具体原因在error.code/message；只存这些字段，不回显整包响应。
        // 网关也可能返回HTML/纯文本：解析失败仍保留HTTP状态，不用JSON异常覆盖原错误。
        const detail = await response.json().catch(() => null) as {
          error?: { code?: unknown; message?: unknown };
        } | null;
        const code = typeof detail?.error?.code === 'string' ? detail.error.code : '';
        const reason = typeof detail?.error?.message === 'string' && detail.error.message.trim()
          ? detail.error.message : '服务未返回可用的结构化错误原因';
        const requestId = response.headers.get('x-request-id') || response.headers.get('x-tt-logid');
        const message = [
          `参考图生成失败（HTTP ${response.status}）`,
          code && `错误码：${code}`,
          `原因：${reason}`,
          requestId && `请求标识：${requestId}`,
        ].filter(Boolean).join('\n');
        // 即使上游错误文本意外包含当前Key，也不能写入历史或显示在页面上。
        throw new BadGatewayException(message.replaceAll(apiKey, '[已隐藏密钥]'));
      }
      const result: unknown = await response.json();
      const items = result && typeof result === 'object' && 'data' in result ? result.data : null;
      if (!Array.isArray(items) || items.length !== 1 || typeof items[0]?.b64_json !== 'string' || !items[0].b64_json) {
        throw new BadGatewayException('生图服务未返回一张有效图片，可能已消耗额度；不会重新生成');
      }
      const bytes = Buffer.from(items[0].b64_json, 'base64');
      // 复用上一切片的签名/10MB校验与文件保存，不新增第二套图片存储。
      const asset = await this.assets.uploadImage({ buffer: bytes, size: bytes.length, originalname: 'AI参考首帧.jpg' });
      return await this.prisma.referenceImage.update({ where: { turnId }, data: { status: 'succeeded', assetId: asset.id }, select: REFERENCE_IMAGE_SELECT });
    } catch (error) {
      // 明确HTTP拒绝和“模型可能已生成、响应/保存不确定”分开。两者都不自动重试。
      return this.prisma.referenceImage.update({ where: { turnId }, data: {
        status: response && !response.ok ? 'failed' : 'unconfirmed',
        errorMessage: error instanceof Error ? error.message : '生图结果待确认，请稍后读取历史',
      }, select: REFERENCE_IMAGE_SELECT });
    }
  }
}
