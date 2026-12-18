import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { isDeepStrictEqual } from 'node:util';
import { VideoTasksService } from './video-tasks.service.js';

type TaskSnapshot = Awaited<ReturnType<VideoTasksService['get']>>;
type TaskEvent = { type: 'task'; task: TaskSnapshot }
  | ({ type: 'run'; turnId: string } & Awaited<ReturnType<VideoTasksService['getRunTask']>>)
  | { type: 'query_error'; taskId: string; message: string };
type Listener = (event: TaskEvent) => void;
type Watcher = { listeners: Set<Listener>; timer?: ReturnType<typeof setTimeout>; event?: TaskEvent };

// 更新时间只用于客户端判断新旧，单独变化时不重复推送。
function progress(event: TaskEvent) {
  return event.type === 'run' ? { ...event, run: event.run?.status, summary: event.run?.summaryState } : event;
}

// 一个任务只保留一条查询循环；多个页面共用结果，不启动任何生成。
@Injectable()
export class VideoTaskEventsService implements OnModuleDestroy {
  private readonly watchers = new Map<string, Watcher>();

  constructor(private readonly videos: VideoTasksService) {}

  observe(taskIds: string[], send: Listener, turnIds: string[] = []) {
    const keys = [...taskIds, ...turnIds.map(id => `turn:${id}`)];
    for (const id of keys) {
      const existing = this.watchers.get(id);
      if (existing) {
        existing.listeners.add(send);
        if (existing.event) send(existing.event);
      } else {
        const watcher: Watcher = { listeners: new Set([send]) };
        this.watchers.set(id, watcher);
        void this.refresh(id, watcher);
      }
    }
    return () => {
      for (const id of keys) {
        const watcher = this.watchers.get(id);
        if (!watcher) continue;
        watcher.listeners.delete(send);
        if (!watcher.listeners.size) {
          clearTimeout(watcher.timer);
          this.watchers.delete(id);
        }
      }
    };
  }

  private async refresh(id: string, watcher: Watcher) {
    let active = true;
    let event: TaskEvent;
    try {
      if (id.startsWith('turn:')) {
        const result = await this.videos.getRunTask(id.slice(5));
        event = { type: 'run', turnId: id.slice(5), ...result };
        // 视频出现后仍观察本轮，才能通知后续收尾或失败，而不只跟踪视频状态。
        active = result.active;
      } else {
        const task = await this.videos.get(id);
        event = { type: 'task', task };
        active = task.status === 'queued' || task.status === 'running';
      }
    } catch {
      event = { type: 'query_error', taskId: id, message: '任务进度暂不可用，正在重新查询。' };
    }
    if (this.watchers.get(id) !== watcher) return;
    const changed = !watcher.event || !isDeepStrictEqual(progress(watcher.event), progress(event));
    watcher.event = event;
    if (changed) for (const send of watcher.listeners) send(event);
    // 浏览器断开只释放观察；已提交的远端生成及自主创作不受影响。
    if (active && this.watchers.get(id) === watcher) {
      watcher.timer = setTimeout(() => { void this.refresh(id, watcher); }, 3000);
    }
  }

  onModuleDestroy() {
    for (const watcher of this.watchers.values()) clearTimeout(watcher.timer);
    this.watchers.clear();
  }
}
