import { authenticatedFetch } from './auth'
import { z } from 'zod'
import { creationRunSchema } from './creationRuns'
export type VideoRatio = '16:9' | '9:16' | '1:1'
export type VideoSettings = { duration: number; resolution: '480p' | '720p' }

const videoTaskStatusSchema = z.enum(['queued', 'running', 'cancelled', 'succeeded', 'failed'])
export type VideoTaskStatus = z.infer<typeof videoTaskStatusSchema>

export type CreateVideoTaskInput = {
  settings?: VideoSettings
  prompt: string
  ratio: VideoRatio
  turnId: string
}

export type CreateVideoTaskResponse = {
  taskId: string
  status: VideoTaskStatus
}
export type GetVideoTaskResponse ={
    taskId:string
    status:VideoTaskStatus
    videoUrl: string | null
    errorMessage: string | null
    duration: number
    assetId: string | null
}
export type CancelVideoTaskResponse = {
  taskId: string
  status: 'cancelled'
}

const videoTaskSchema = z.object({
  taskId: z.string().min(1), status: videoTaskStatusSchema,
  videoUrl: z.string().nullable(), errorMessage: z.string().nullable(), duration: z.number().finite().positive(),
  assetId: z.string().min(1).nullable(),
})
const runUpdateSchema = creationRunSchema.pick({ status: true, updatedAt: true }).extend({
  summaryState: z.enum(['processing', 'completed', 'failed']).optional(),
})
export type CreationRunUpdate = z.infer<typeof runUpdateSchema>
const taskEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('task'), task: videoTaskSchema }),
  z.object({ type: z.literal('run'), turnId: z.string(), task: videoTaskSchema.nullable(), active: z.boolean(), run: runUpdateSchema.nullable() }),
  z.object({ type: z.literal('query_error'), taskId: z.string(), message: z.string() }),
])

// 一个应用级连接接收全部已跟踪任务；EventSource断线后自动重连，服务端重新发送最新状态。
export function observeVideoTasks(taskIds: string[], handlers: {
  onTask: (task: GetVideoTaskResponse) => void
  onError: (message: string, taskId?: string) => void
  onOpen: () => void
  onRun?: (turnId: string, task: GetVideoTaskResponse | null, active: boolean, run: CreationRunUpdate | null) => void
}, turnIds: string[] = []) {
  const query = new URLSearchParams({ ids: taskIds.join(',') })
  if (turnIds.length) query.set('turns', turnIds.join(','))
  const stream = new EventSource(`/api/video-tasks/events?${query}`)
  stream.onopen = handlers.onOpen
  stream.onerror = () => {
    handlers.onError('任务通知连接已断开，正在重连。')
    void fetchCurrentUser().then(user => {
      if (!user) { stream.close(); notifyUnauthorized() }
    }).catch(() => undefined)
  }
  stream.addEventListener('task', event => {
    let data: z.infer<typeof taskEventSchema>
    try { data = taskEventSchema.parse(JSON.parse(event.data)) }
    catch { handlers.onError('任务通知数据不正确，请重新查询。'); return }
    if (data.type === 'task') handlers.onTask(data.task)
    else if (data.type === 'run') handlers.onRun?.(data.turnId, data.task, data.active, data.run)
    else handlers.onError(data.message, data.taskId)
  })
  return () => stream.close()
}

export async function createVideoTask(input: CreateVideoTaskInput): Promise<CreateVideoTaskResponse> {
    const response=await authenticatedFetch('/api/video-tasks',{
        method:'POST',
        headers:{
           'Content-Type': 'application/json',
        },
        body:JSON.stringify(input)
    })
    if(!response.ok){
        const errorText=await response.text()
        throw new Error(
            errorText || `创建视频任务失败：${response.status}`,
        )
    }
    // 创建响应也在HTTP入口校验；缺少有效ID不能被页面当成提交成功。
    return z.object({
      taskId: z.string().min(1), status: videoTaskStatusSchema,
    }).parse(await response.json())
}
export async function getVideoTask(
  taskId: string,
): Promise<GetVideoTaskResponse> {
  const response = await authenticatedFetch(
    `/api/video-tasks/${encodeURIComponent(taskId)}`,
  )

  if (!response.ok) {
    const errorText = await response.text()

    throw new Error(
      errorText || `查询视频任务失败：${response.status}`,
    )
  }

  // 共享跟踪入口不能接受未知状态；失败保留原任务并提示重查，不让错误数据驱动轮询。
  return videoTaskSchema.parse(await response.json())
}
export async function cancelVideoTask(
  taskId: string,
): Promise<CancelVideoTaskResponse> {
  const response = await authenticatedFetch(
    `/api/video-tasks/${encodeURIComponent(taskId)}/cancel`,
    {
      method: 'POST',
    },
  )

  if (!response.ok) {
    const errorText = await response.text()

    throw new Error(
      errorText ||
      `取消视频任务失败：${response.status}`,
    )
  }

  return (
    await response.json()
  ) as CancelVideoTaskResponse
}
import { fetchCurrentUser, notifyUnauthorized } from './auth'
