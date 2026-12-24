import { ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { requestUser } from './request-user.js';
export type CreditKind = 'video' | 'image' | 'model';
let charge: ((ownerId: string, kind: CreditKind) => Promise<void>) | undefined;
export function configureCredits(fn: NonNullable<typeof charge>) { charge = fn; }
export async function spendCredit(kind: CreditKind, ownerId = requestUser.getStore()?.id) {
  if (!charge && process.env.NODE_ENV === 'test') return;
  if (!ownerId) throw new UnauthorizedException('生成任务缺少用户归属');
  if (!charge) throw new ServiceUnavailableException('额度服务未就绪');
  await charge(ownerId, kind);
}
