import { z } from 'zod'

const rangeSchema = z.object({ start: z.number().finite(), end: z.number().finite() }).strict()
const snapshotSchema = z
  .object({
    taskId: z.string().min(1).max(200).optional(),
    projectId: z.string().min(1).max(200).optional(),
    assetId: z.string().min(1).max(200),
    duration: z.number().finite().positive().max(3600),
    revision: z
      .number()
      .int()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER - 1),
    range: rangeSchema,
  })
  .strict()
const callSchema = z
  .object({
    id: z.string().trim().min(1).max(200),
    type: z.literal('function'),
    function: z
      .object({ name: z.literal('trim_video'), arguments: z.string().min(1).max(2000) })
      .strict(),
  })
  .strict()
const replySchema = z
  .object({
    snapshot: snapshotSchema,
    message: z.string().trim().min(1).max(8000),
    proposal: z.object({ call: callSchema, range: rangeSchema }).strict().nullable(),
  })
  .strict()

export type TrimRange = z.infer<typeof rangeSchema>
export type EditorSnapshot = z.infer<typeof snapshotSchema>
export type TrimAgentReply = z.infer<typeof replySchema>
export type TrimCall = z.infer<typeof callSchema>
export type TrimRequest = { instruction: string; snapshot: EditorSnapshot }
export type TrimResult = { status: 'applied' | 'unchanged'; range: TrimRange; revision: number }

export function isValidTrimRange(range: TrimRange, duration: number) {
  return (
    Number.isFinite(range.start) &&
    Number.isFinite(range.end) &&
    range.start >= 0 &&
    range.end <= duration &&
    range.start < range.end &&
    range.end - range.start + Number.EPSILON * Math.max(1, duration) * 4 >= Math.min(0.1, duration)
  )
}

export function sameSnapshot(a: EditorSnapshot, b: EditorSnapshot) {
  return (
    a.taskId === b.taskId &&
    a.projectId === b.projectId &&
    a.assetId === b.assetId &&
    a.duration === b.duration &&
    a.revision === b.revision &&
    a.range.start === b.range.start &&
    a.range.end === b.range.end
  )
}

async function postEditorAgent(path: string, body: unknown, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(`/api/editor-agent/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  })
  const data: unknown = await response.json()
  if (!response.ok) {
    const message = data && typeof data === 'object' && 'message' in data ? data.message : null
    throw new Error(typeof message === 'string' ? message : `编辑助手请求失败：${response.status}`)
  }
  return data
}

export async function requestTrimProposal(
  input: TrimRequest,
  signal: AbortSignal,
): Promise<TrimAgentReply> {
  const reply = replySchema.parse(await postEditorAgent('trim-proposal', input, signal))
  // 不把不属于这次请求的快照/参数带进页面；前后端都检查各自边界。
  if (!sameSnapshot(input.snapshot, reply.snapshot)) throw new Error('裁剪建议与请求快照不一致')
  if (reply.proposal) {
    const args = z
      .object({
        start: z.number().finite(),
        end: z.number().finite(),
        message: z.string().trim().min(1).max(800),
      })
      .strict()
      .parse(JSON.parse(reply.proposal.call.function.arguments))
    if (
      !isValidTrimRange(reply.proposal.range, input.snapshot.duration) ||
      args.start !== reply.proposal.range.start ||
      args.end !== reply.proposal.range.end
    ) {
      throw new Error('模型裁剪区间无效')
    }
  }
  return reply
}

export async function summarizeTrimResult(
  input: TrimRequest & { call: TrimCall; result: TrimResult },
  signal: AbortSignal,
) {
  const data = await postEditorAgent('trim-result', input, signal)
  return z
    .object({ message: z.string().trim().min(1).max(8000) })
    .strict()
    .parse(data).message
}
