export type RunTextPhase = 'planning' | 'summary';
export type RunTextDraft = { phase: RunTextPhase; text: string };
export type RunTextEvent = { id: string; turnId: string } & (
  | { type: 'draft' | 'delta'; phase: RunTextPhase; text: string }
  | { type: 'end'; phase: RunTextPhase }
  | { type: 'snapshot'; draft: RunTextDraft | null; expired?: boolean }
);

export type TextEventReader = { readAfter(cursor: string): Promise<RunTextEvent[]>; close(): void };
export interface RunTextStore {
  append(turnId: string, phase: RunTextPhase, type: 'draft' | 'delta' | 'end', text?: string): Promise<string>;
  snapshot(turnId: string): Promise<RunTextEvent & { type: 'snapshot' }>;
  canResume(turnId: string, cursor: string): Promise<boolean>;
  openReader(turnId: string, signal: AbortSignal): TextEventReader;
}

// 阶段归属只存在本进程；短期展示事件由Redis保存，正式回复仍由业务服务写MySQL。
export class CreationRunText {
  private readonly stages = new Map<string, { phase: RunTextPhase }>();

  constructor(private readonly store: RunTextStore) {}

  async begin(turnId: string, phase: RunTextPhase) {
    const stage = { phase };
    this.stages.set(turnId, stage);
    await this.append(turnId, phase, 'draft', '');
    return async (text: string) => {
      if (this.stages.get(turnId) !== stage) return;
      // 短期事件写入Redis，不逐片段写MySQL；失败不继续执行新工具。
      await this.append(turnId, phase, 'delta', text);
    };
  }

  async end(turnId: string, phase: RunTextPhase) {
    if (this.stages.get(turnId)?.phase !== phase) return;
    this.stages.delete(turnId);
    await this.append(turnId, phase, 'end');
  }

  private append(turnId: string, phase: RunTextPhase, type: 'draft' | 'delta' | 'end', text?: string) {
    return this.store.append(turnId, phase, type, text);
  }

  snapshot(turnId: string) { return this.store.snapshot(turnId); }
  canResume(turnId: string, cursor: string) { return this.store.canResume(turnId, cursor); }
  openReader(turnId: string, signal: AbortSignal) { return this.store.openReader(turnId, signal); }

  clear() { this.stages.clear(); }
}
