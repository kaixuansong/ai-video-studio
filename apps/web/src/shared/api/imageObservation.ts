import { z } from 'zod'

// 仅消费展示字段，不把模型工具请求暴露成前端执行入口。
export const imageObservationSchema = z.object({
  state: z.enum(['processing', 'completed', 'failed']), assetId: z.string().min(1),
  question: z.string(), content: z.string().optional(), error: z.string().optional(),
  reusedFromTurnId: z.string().optional(), observedAt: z.string().optional(),
})
export type ImageObservation = z.infer<typeof imageObservationSchema>
