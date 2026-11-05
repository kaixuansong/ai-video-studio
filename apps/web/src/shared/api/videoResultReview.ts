import { z } from 'zod'

// 普通回复和自主进度共用回包校验，区分“任务成功”和“画面已核对”。
export const videoResultReviewSchema = z.object({
  state: z.enum(['processing', 'completed', 'failed', 'skipped']), taskId: z.string().min(1),
  assetId: z.string().min(1).optional(), question: z.string().min(1).max(500).optional(),
  content: z.string().min(1).max(8000).optional(), error: z.string().max(1000).optional(), reason: z.string().optional(),
}).refine(value => value.state !== 'completed' || !!value.assetId && !!value.content, '核对完成缺少实际观察')
export type VideoResultReview = z.infer<typeof videoResultReviewSchema>
