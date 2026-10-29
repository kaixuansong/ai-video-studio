import { z } from 'zod'
import type { Subtitle } from './editorProjects'

const rangeSchema = z.object({ start: z.number().finite(), end: z.number().finite() }).strict()
const subtitleInputSchema = z.object({ text: z.string().trim().min(1).max(200), start: z.number().finite(), end: z.number().finite() }).strict()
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
    timeline: z.object({ duration: z.number().finite().positive().max(720000),
      subtitleCount: z.number().int().min(0).max(100) }).strict(),
    selection: z.enum(['video', 'subtitle', 'audio']),
  })
  .strict()
const callSchema = z
  .object({
    id: z.string().trim().min(1).max(200),
    type: z.literal('function'),
    function: z
      .object({ name: z.enum(['trim_video', 'trim_project', 'add_subtitle', 'trim_project_with_subtitle']), arguments: z.string().min(1).max(2000) })
      .strict(),
  })
  .strict()
const replySchema = z
  .object({
    snapshot: snapshotSchema,
    message: z.string().trim().min(1).max(8000),
    proposal: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('trim_video'), call: callSchema, range: rangeSchema }).strict(),
      z.object({ kind: z.literal('trim_project'), call: callSchema, range: rangeSchema }).strict(),
      z.object({ kind: z.literal('add_subtitle'), call: callSchema,
        subtitle: subtitleInputSchema }).strict(),
      z.object({ kind: z.literal('trim_project_with_subtitle'), call: callSchema,
        range: rangeSchema, subtitle: subtitleInputSchema }).strict(),
    ]).nullable(),
  })
  .strict()

export type TrimRange = z.infer<typeof rangeSchema>
export type EditorSnapshot = z.infer<typeof snapshotSchema>
export type EditorAgentReply = z.infer<typeof replySchema>
export type EditorCall = z.infer<typeof callSchema>
// 只携带未执行阶段的问答；不允许客户端在历史里伪造system或tool消息。
export type ClarificationTurn = { instruction: string; reply: string }
export const MAX_CLARIFICATION_TURNS = 4
export type EditorRequest = { instruction: string; snapshot: EditorSnapshot; history?: ClarificationTurn[] }
export type SubtitleInput = Pick<Subtitle, 'text' | 'start' | 'end'>
export type TrimResult = { status: 'applied' | 'unchanged'; range: TrimRange; revision: number }
export type ProjectTrimResult = TrimResult & {
  duration: number; videoClipCount: number; subtitleCount: number; audioClipCount: number
}
export type ProjectSubtitleResult = ProjectTrimResult & { status: 'applied'; subtitle: Subtitle }
export type EditorResult = TrimResult | ProjectTrimResult | ProjectSubtitleResult | { status: 'applied'; subtitle: Subtitle; revision: number }

export function isValidTrimRange(range: TrimRange, duration: number, minimum = Math.min(0.1, duration)) {
  return (
    Number.isFinite(range.start) &&
    Number.isFinite(range.end) &&
    range.start >= 0 &&
    range.end <= duration &&
    range.start < range.end &&
    range.end - range.start + Number.EPSILON * Math.max(1, duration) * 4 >= minimum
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
    a.range.end === b.range.end &&
    a.timeline.duration === b.timeline.duration &&
    a.timeline.subtitleCount === b.timeline.subtitleCount &&
    a.selection === b.selection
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

export async function requestEditorProposal(
  input: EditorRequest,
  signal: AbortSignal,
): Promise<EditorAgentReply> {
  const reply = replySchema.parse(await postEditorAgent('proposal', input, signal))
  // 不把不属于这次请求的快照/参数带进页面；前后端都检查各自边界。
  if (!sameSnapshot(input.snapshot, reply.snapshot)) throw new Error('编辑建议与请求快照不一致')
  if (reply.proposal) {
    const proposal = reply.proposal
    const args = z
      .object({
        start: z.number().finite(),
        end: z.number().finite(),
        message: z.string().trim().min(1).max(800),
        ...(proposal.kind === 'add_subtitle' ? { text: z.string().trim().min(1).max(200) } : {}),
        ...(proposal.kind === 'trim_project_with_subtitle' ? { subtitle: subtitleInputSchema } : {}),
      })
      .strict()
      .parse(JSON.parse(proposal.call.function.arguments))
    const range = proposal.kind === 'add_subtitle' ? proposal.subtitle : proposal.range
    const duration = proposal.kind === 'trim_video' ? input.snapshot.duration : input.snapshot.timeline.duration
    // 上面的动态Schema已完成运行时校验；这里补充其组合分支的静态类型。
    const subtitleArgs = args.subtitle as SubtitleInput | undefined
    if (
      proposal.call.function.name !== proposal.kind ||
      !isValidTrimRange(range, duration) || args.start !== range.start || args.end !== range.end ||
      (proposal.kind === 'trim_video' && input.snapshot.selection !== 'video') ||
      (proposal.kind === 'add_subtitle' && (input.snapshot.timeline.subtitleCount >= 100 || args.text !== proposal.subtitle.text)) ||
      (proposal.kind === 'trim_project_with_subtitle' && (
        !isValidTrimRange(proposal.subtitle, range.end - range.start) ||
        subtitleArgs!.text !== proposal.subtitle.text || subtitleArgs!.start !== proposal.subtitle.start || subtitleArgs!.end !== proposal.subtitle.end))
    ) {
      throw new Error('模型编辑区间无效或工具参数不一致')
    }
  }
  return reply
}

export async function summarizeEditorResult(
  input: EditorRequest & { call: EditorCall; result: EditorResult },
  signal: AbortSignal,
) {
  const data = await postEditorAgent('result', input, signal)
  return z
    .object({ message: z.string().trim().min(1).max(8000) })
    .strict()
    .parse(data).message
}
