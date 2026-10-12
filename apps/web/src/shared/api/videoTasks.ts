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
    return (await response.json()) as CreateVideoTaskResponse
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

  return (await response.json()) as GetVideoTaskResponse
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