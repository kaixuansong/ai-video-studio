import { BadGatewayException } from '@nestjs/common';

// failed 表示明确未接受；unconfirmed 表示可能已创建，不能自动重发。
export class VideoSubmissionError extends BadGatewayException {
  constructor(readonly outcome: 'failed' | 'unconfirmed', message: string) {
    super(message);
  }
}
