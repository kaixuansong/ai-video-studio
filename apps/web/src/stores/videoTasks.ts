import { computed, onScopeDispose, ref } from 'vue'
import { defineStore } from 'pinia'
import { getVideoTask, type VideoTaskStatus } from '@/shared/api/videoTasks'
import { getAssetFileUrl } from '@/shared/api/assets'

type TaskSource = {
  assetId?: string | null
  taskId: string
  conversationId: string
  turnId: string
  prompt: string
  status: VideoTaskStatus
  videoUrl: string
  duration: number | null
}
export type TrackedVideoTask = TaskSource & {
  errorMessage: string
  queryError: string
  isChecking: boolean
  unread: boolean
}
type QueryJob = { timer: number | null; request: Promise<void> | null }
export const isActiveVideoTask = (status: VideoTaskStatus) => status === 'queued' || status === 'running'

// 属于当前应用会话，不属于某个对话组件。Store只查已有任务，不创建、取消或调用模型。
export const useVideoTasksStore = defineStore('video-tasks', () => {
  const tasks = ref<Record<string, TrackedVideoTask>>({})
  const jobs = new Map<string, QueryJob>() // 定时器/Promise是运行态，不放进工程或持久化JSON。
  const list = computed(() => Object.values(tasks.value).reverse())
  // 同一对话可生成多次；任一新结果完成，就给该对话一个标记，不展示独立任务列表。
  const completedConversations = computed(() => new Set(
    list.value.filter(task => task.status === 'succeeded' && task.unread).map(task => task.conversationId),
  ))

  function stopJob(id: string) {
    const job = jobs.get(id)
    if (job && job.timer !== null) window.clearTimeout(job.timer)
    jobs.delete(id) // 已发出的GET可能晚回来；失去这个job身份后不能再写状态或安排查询。
  }

  function query(task: TrackedVideoTask, job: QueryJob): Promise<void> {
    if (job.request) return job.request // 手动重查与重复注册共用同一在途请求。
    task.isChecking = true
    task.queryError = ''
    job.request = (async () => {
      try {
        const result = await getVideoTask(task.taskId)
        if (jobs.get(task.taskId) !== job) return
        if (result.taskId !== task.taskId) throw new Error('任务查询响应与请求不一致')
        task.status = result.status
        task.videoUrl = result.assetId ? getAssetFileUrl(result.assetId) : result.videoUrl ?? ''
        task.duration = result.duration
        task.assetId = result.assetId
        task.errorMessage = result.errorMessage ?? ''
        if (isActiveVideoTask(task.status)) {
          // 本次GET结束后才等3秒，不用setInterval，慢请求不会互相叠加。
          job.timer = window.setTimeout(() => { job.timer = null; void query(task, job) }, 3000)
        } else {
          task.unread = task.status === 'succeeded'
        }
      } catch (error) {
        if (jobs.get(task.taskId) === job)
          task.queryError = error instanceof Error ? error.message : '任务查询失败，请重新查询'
        // 查询失败不代表生成失败。暂停等待用户重查，不自动生成或无限重试。
      } finally {
        if (jobs.get(task.taskId) === job) {
          task.isChecking = false
          job.request = null
          if (!isActiveVideoTask(task.status) || task.queryError) jobs.delete(task.taskId)
        }
      }
    })()
    return job.request
  }

  function track(source: TaskSource): Promise<void> {
    let task = tasks.value[source.taskId]
    if (task) {
      // 重新读取历史可以拿到更新的终态；不能被旧GET或旧running快照倒退覆盖。
      if (isActiveVideoTask(task.status) && !isActiveVideoTask(source.status)) {
        stopJob(source.taskId)
        Object.assign(task, source, { queryError: '', isChecking: false, unread: source.status === 'succeeded' })
      }
      return jobs.get(source.taskId)?.request ?? Promise.resolve()
    }
    tasks.value[source.taskId] = { ...source, errorMessage: '', queryError: '', isChecking: false, unread: false }
    task = tasks.value[source.taskId]!
    const job: QueryJob = { timer: null, request: null }
    jobs.set(source.taskId, job)
    return query(task, job)
  }

  function refresh(id: string): Promise<void> {
    const task = tasks.value[id]
    if (!task || (!isActiveVideoTask(task.status) && !task.queryError)) return Promise.resolve()
    const current = jobs.get(id)
    if (current?.request) return current.request
    stopJob(id)
    const job: QueryJob = { timer: null, request: null }
    jobs.set(id, job)
    return query(task, job)
  }

  function acceptCancellation(id: string) {
    stopJob(id)
    const task = tasks.value[id]
    if (task) Object.assign(task, { status: 'cancelled', isChecking: false, queryError: '', unread: false })
  }
  function forgetTurn(conversationId: string, turnId: string) {
    for (const task of list.value) {
      if (task.conversationId === conversationId && task.turnId === turnId) {
        stopJob(task.taskId)
        delete tasks.value[task.taskId]
      }
    }
  }
  function markConversationRead(conversationId: string) {
    // 只清除实际查看的对话，不能把其他对话的新结果一起清掉。
    for (const task of list.value) {
      if (task.conversationId === conversationId) task.unread = false
    }
  }
  function stopAll() {
    for (const id of jobs.keys()) stopJob(id)
    for (const task of list.value) task.isChecking = false
  }
  onScopeDispose(stopAll)
  return { tasks, completedConversations, track, refresh, acceptCancellation, forgetTurn, markConversationRead, stopAll }
})
