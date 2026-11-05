import { z } from 'zod'
export type VideoRatio = '16:9' | '9:16' | '1:1'

export type VideoTaskStatus =
  | 'queued'
  | 'running'
  | 'cancelled'
  | 'succeeded'
  | 'failed'

export type CreateVideoTaskInput = {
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

export async function createVideoTask(input: CreateVideoTaskInput): Promise<CreateVideoTaskResponse> {
    const response=await fetch('/api/video-tasks',{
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
      taskId: z.string().min(1), status: z.enum(['queued', 'running', 'cancelled', 'succeeded', 'failed']),
    }).parse(await response.json())
}
export async function getVideoTask(
  taskId: string,
): Promise<GetVideoTaskResponse> {
  const response = await fetch(
    `/api/video-tasks/${encodeURIComponent(taskId)}`,
  )

  if (!response.ok) {
    const errorText = await response.text()

    throw new Error(
      errorText || `查询视频任务失败：${response.status}`,
    )
  }

  // 共享跟踪入口不能接受未知状态；失败保留原任务并提示重查，不让错误数据驱动轮询。
  return z.object({
    taskId: z.string().min(1), status: z.enum(['queued', 'running', 'cancelled', 'succeeded', 'failed']),
    videoUrl: z.string().nullable(), errorMessage: z.string().nullable(), duration: z.number().finite().positive(),
    assetId: z.string().min(1).nullable(),
  }).parse(await response.json())
}
export async function cancelVideoTask(
  taskId: string,
): Promise<CancelVideoTaskResponse> {
  const response = await fetch(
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
