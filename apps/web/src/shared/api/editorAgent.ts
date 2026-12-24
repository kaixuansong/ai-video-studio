import { authenticatedFetch } from './auth'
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
      subtitleCount: z.number().int().min(0).max(100), clipStart: z.number().finite().nonnegative().optional() }).strict(),
    selection: z.enum(['video', 'subtitle', 'audio']),
  })
  .strict()
const projectCreationSnapshotSchema = z.object({
  kind: z.literal('project'), projectId: z.string().trim().min(1).max(200),
  revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER - 1),
}).strict()
const callSchema = z
  .object({
    id: z.string().trim().min(1).max(200),
    type: z.literal('function'),
    function: z
      .object({ name: z.enum(['generate_video', 'trim_video', 'trim_project', 'add_subtitle', 'add_video_captions', 'trim_project_with_subtitle']), arguments: z.string().min(1).max(6000) })
      .strict(),
  })
  .strict()
const generationProposalSchema = z.object({ kind: z.literal('generate_video'), call: callSchema,
  generationId: z.string().min(1), prompt: z.string().trim().min(1).max(4000),
  ratio: z.enum(['16:9', '9:16', '1:1']) }).strict()
const replySchema = z
  .object({
    snapshot: snapshotSchema,
    message: z.string().trim().min(1).max(8000),
    observation: z.object({ assetId: z.string().min(1), range: rangeSchema, content: z.string().min(1).max(8000) }).strict().optional(),
    proposal: z.discriminatedUnion('kind', [
      generationProposalSchema,
      z.object({ kind: z.literal('trim_video'), call: callSchema, range: rangeSchema }).strict(),
      z.object({ kind: z.literal('trim_project'), call: callSchema, range: rangeSchema }).strict(),
      z.object({ kind: z.literal('add_subtitle'), call: callSchema,
        subtitle: subtitleInputSchema }).strict(),
      z.object({ kind: z.literal('add_video_captions'), call: callSchema,
        subtitles: z.array(subtitleInputSchema).min(1).max(3) }).strict(),
      z.object({ kind: z.literal('trim_project_with_subtitle'), call: callSchema,
        range: rangeSchema, subtitle: subtitleInputSchema }).strict(),
    ]).nullable(),
  })
  .strict()

export type TrimRange = z.infer<typeof rangeSchema>
export type EditorSnapshot = z.infer<typeof snapshotSchema>
export type ProjectCreationSnapshot = z.infer<typeof projectCreationSnapshotSchema>
export type EditorContext = EditorSnapshot | ProjectCreationSnapshot
export type EditorAgentReply = z.infer<typeof replySchema>
type EditorCall = z.infer<typeof callSchema>
// 只携带未执行阶段的问答；不允许客户端在历史里伪造system或tool消息。
export type ClarificationTurn = { instruction: string; reply: string }
export const MAX_CLARIFICATION_TURNS = 4
export type EditorRequest = { instruction: string; snapshot: EditorSnapshot; history?: ClarificationTurn[]; sourceGenerationId?: string; firstFrameAssetId?: string | null }
export type SubtitleInput = Pick<Subtitle, 'text' | 'start' | 'end'>
export type TrimResult = { status: 'applied' | 'unchanged'; range: TrimRange; revision: number }
export type ProjectTrimResult = TrimResult & {
  duration: number; videoClipCount: number; subtitleCount: number; audioClipCount: number
}
export type ProjectSubtitleResult = ProjectTrimResult & { status: 'applied'; subtitle: Subtitle }
export type EditorResult = TrimResult | ProjectTrimResult | ProjectSubtitleResult | { status: 'applied'; subtitle: Subtitle; revision: number }
  | { status: 'applied'; subtitles: Subtitle[]; revision: number }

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

export function sameSnapshot(a: EditorContext, b: EditorContext) {
  if ('kind' in a || 'kind' in b) {
    return 'kind' in a && 'kind' in b && a.projectId === b.projectId && a.revision === b.revision
  }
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
    a.timeline.clipStart === b.timeline.clipStart &&
    a.selection === b.selection
  )
}

async function postEditorAgent(path: string, body: unknown, signal: AbortSignal): Promise<unknown> {
  const response = await authenticatedFetch(`/api/editor-agent/${path}`, {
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
  if (reply.observation && (reply.observation.assetId !== input.snapshot.assetId ||
    reply.observation.range.start !== input.snapshot.range.start || reply.observation.range.end !== input.snapshot.range.end ||
    reply.proposal && reply.proposal.kind !== 'add_video_captions' && (reply.proposal.kind !== 'trim_video' || reply.proposal.range.start < input.snapshot.range.start || reply.proposal.range.end > input.snapshot.range.end))) {
    throw new Error('视频观察与所选片段不一致')
  }
  if (reply.proposal) {
    const proposal = reply.proposal
    if (proposal.kind === 'generate_video') {
      validateGenerationProposal(proposal, input.snapshot.projectId)
      return reply
    }
    if (proposal.kind === 'add_video_captions') {
      const args = z.object({ subtitles: z.array(subtitleInputSchema).min(1).max(3),
        message: z.string().trim().min(1).max(800) }).strict().parse(JSON.parse(proposal.call.function.arguments))
      if (!reply.observation || proposal.call.function.name !== proposal.kind ||
        !areValidCaptionDrafts(proposal.subtitles, input.snapshot) || args.subtitles.length !== proposal.subtitles.length ||
        args.subtitles.some((source, index) => {
          const mapped = proposal.subtitles[index]!
          return !isValidTrimRange(source, input.snapshot.range.end) || source.start < input.snapshot.range.start ||
            source.text !== mapped.text || input.snapshot.timeline.clipStart! + (source.start - input.snapshot.range.start) !== mapped.start ||
            input.snapshot.timeline.clipStart! + (source.end - input.snapshot.range.start) !== mapped.end
        })) throw new Error('画面字幕与视频观察或时间映射不一致')
      return reply
    }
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

// HTTP回包和可编辑草稿使用同一条业务规则：仅当前片段、按序、不重叠、整组容量合法。
export function areValidCaptionDrafts(subtitles: SubtitleInput[], snapshot: EditorSnapshot) {
  const start = snapshot.timeline.clipStart
  if (snapshot.selection !== 'video' || start === undefined || subtitles.length < 1 || subtitles.length > 3 ||
    snapshot.timeline.subtitleCount + subtitles.length > 100) return false
  const end = start + (snapshot.range.end - snapshot.range.start)
  let previousEnd = start
  return end <= snapshot.timeline.duration && subtitles.every(subtitle => {
    const valid = typeof subtitle.text === 'string' && !!subtitle.text.trim() && subtitle.text.length <= 200 &&
      isValidTrimRange(subtitle, end) && subtitle.start >= previousEnd
    previousEnd = subtitle.end
    return valid
  })
}

// 两种上下文复用同一生成参数校验，不把新片段建议当作已执行编辑。
function validateGenerationProposal(proposal: z.infer<typeof generationProposalSchema>, projectId?: string) {
  const args = z.object({ prompt: z.string().trim().min(1).max(4000),
    ratio: z.enum(['16:9', '9:16', '1:1']), message: z.string().trim().min(1).max(800) })
    .strict().parse(JSON.parse(proposal.call.function.arguments))
  if (!projectId || proposal.call.function.name !== 'generate_video' ||
    args.prompt !== proposal.prompt || args.ratio !== proposal.ratio)
    throw new Error('生成建议与项目或工具参数不一致')
}

// 与素材编辑共用HTTP入口，仅回包类型更窄：空项目不允许出现裁剪或字幕工具。
export async function requestProjectCreationProposal(
  input: { instruction: string; snapshot: ProjectCreationSnapshot; history: ClarificationTurn[]; sourceGenerationId?: string; firstFrameAssetId?: string | null },
  signal: AbortSignal,
) {
  const reply = z.object({ snapshot: projectCreationSnapshotSchema,
    message: z.string().trim().min(1).max(8000), proposal: generationProposalSchema.nullable() })
    .strict().parse(await postEditorAgent('proposal', input, signal))
  if (!sameSnapshot(input.snapshot, reply.snapshot)) throw new Error('创作建议与请求的项目不一致')
  if (reply.proposal) validateGenerationProposal(reply.proposal, input.snapshot.projectId)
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
