import { computed, onScopeDispose, ref, watch } from 'vue'
import { defineStore } from 'pinia'
import { getVideoTask, observeVideoTasks, type GetVideoTaskResponse, type VideoTaskStatus } from '@/shared/api/videoTasks'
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
type QueryJob = { request: Promise<void> | null }
type PendingRun = { conversationId: string; turnId: string; prompt: string }
export const isActiveVideoTask = (status: VideoTaskStatus) => status === 'queued' || status === 'running'

// 属于当前应用会话，不属于某个对话组件。首次/手动读取走GET，后续进度由全局SSE更新。
export const useVideoTasksStore = defineStore('video-tasks', () => {
  const tasks = ref<Record<string, TrackedVideoTask>>({})
  const jobs = new Map<string, QueryJob>()
  const observing = ref(true)
  const pendingRuns = ref<Record<string, PendingRun>>({})
  let stopEvents: (() => void) | undefined
  const list = computed(() => Object.values(tasks.value))
  // 同一对话可生成多次；任一新结果完成，就给该对话一个标记，不展示独立任务列表。
  const completedConversations = computed(() => new Set(
    list.value.filter(task => task.status === 'succeeded' && task.unread).map(task => task.conversationId),
  ))

  function applyResult(task: TrackedVideoTask, result: GetVideoTaskResponse) {
    task.status = result.status
    task.videoUrl = result.assetId ? getAssetFileUrl(result.assetId) : result.videoUrl ?? ''
    task.duration = result.duration
    task.assetId = result.assetId
    task.errorMessage = result.errorMessage ?? ''
    task.queryError = ''
    if (!isActiveVideoTask(result.status)) task.unread = result.status === 'succeeded'
  }

  watch(() => observing.value ? JSON.stringify([
    list.value.filter(task => isActiveVideoTask(task.status)).map(task => task.taskId).sort(),
    Object.keys(pendingRuns.value).sort(),
  ]) : '[[],[]]', key => {
    stopEvents?.()
    stopEvents = undefined
    const [ids, turnIds] = JSON.parse(key) as [string[], string[]]
    if (!ids.length && !turnIds.length) return
    const subscribed = new Set(ids)
    stopEvents = observeVideoTasks(ids, {
      onTask(result) {
        const task = tasks.value[result.taskId]
        // 旧连接迟到事件、已删除或已取消任务不能重新写入。
        if (!observing.value || !subscribed.has(result.taskId) || !task || !isActiveVideoTask(task.status)) return
        applyResult(task, result)
        if (!isActiveVideoTask(result.status)) {
          stopJob(task.taskId)
          task.isChecking = false
        }
      },
      onRun(turnId, result, active) {
        const source = pendingRuns.value[turnId]
        if (!observing.value || !source) return
        if (result) {
          const task = tasks.value[result.taskId]
          if (!task) {
            tasks.value[result.taskId] = { ...source, taskId: result.taskId, status: result.status,
              videoUrl: '', duration: result.duration, errorMessage: '', queryError: '', isChecking: false, unread: false }
            applyResult(tasks.value[result.taskId]!, result)
          } else if (isActiveVideoTask(task.status)) {
            applyResult(task, result)
          }
        }
        if (result || !active) delete pendingRuns.value[turnId]
      },
      onError(message, taskId) {
        for (const id of subscribed) {
          const task = tasks.value[id]
          if (task && isActiveVideoTask(task.status) && (!taskId || id === taskId)) task.queryError = message
        }
      },
      onOpen() {
        for (const id of subscribed) {
          const task = tasks.value[id]
          if (task) task.queryError = ''
        }
      },
    }, turnIds)
  })

  function trackRun(source: PendingRun) {
    if (list.value.some(task => task.turnId === source.turnId)) return
    observing.value = true
    pendingRuns.value[source.turnId] = source
  }

  function stopJob(id: string) {
    jobs.delete(id) // 已发出的GET可能晚回来；失去这个job身份后不能再写状态。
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
        applyResult(task, result)
      } catch (error) {
        if (jobs.get(task.taskId) === job)
          task.queryError = error instanceof Error ? error.message : '任务查询失败，请重新查询'
        // 查询失败不代表生成失败；SSE仍可恢复状态，也可手动重查。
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
    observing.value = true
    delete pendingRuns.value[source.turnId]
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
    const job: QueryJob = { request: null }
    jobs.set(source.taskId, job)
    return query(task, job)
  }

  function refresh(id: string): Promise<void> {
    const task = tasks.value[id]
    if (!task || (!isActiveVideoTask(task.status) && !task.queryError)) return Promise.resolve()
    const current = jobs.get(id)
    if (current?.request) return current.request
    stopJob(id)
    const job: QueryJob = { request: null }
    jobs.set(id, job)
    return query(task, job)
  }

  function acceptCancellation(id: string) {
    stopJob(id)
    const task = tasks.value[id]
    if (task) Object.assign(task, { status: 'cancelled', isChecking: false, queryError: '', unread: false })
  }
  function forgetTurn(conversationId: string, turnId: string) {
    delete pendingRuns.value[turnId]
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
    observing.value = false
    stopEvents?.()
    stopEvents = undefined
    for (const id of jobs.keys()) stopJob(id)
    for (const task of list.value) task.isChecking = false
  }
  onScopeDispose(stopAll)
  return { tasks, completedConversations, track, trackRun, refresh, acceptCancellation, forgetTurn, markConversationRead, stopAll }
})
