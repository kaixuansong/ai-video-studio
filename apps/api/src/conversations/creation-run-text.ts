export type RunTextPhase = 'planning' | 'summary';
export type RunTextEvent =
  | { type: 'draft' | 'delta'; turnId: string; phase: RunTextPhase; text: string }
  | { type: 'end'; turnId: string; phase: RunTextPhase };

// 只管理页面文字，不调用模型/工具、不保存执行状态。
// 仅缓存正在生成的草稿，供稍晚连接的页面补齐前缀；模型结束即清理。
export class CreationRunText {
  private readonly drafts = new Map<string, { phase: RunTextPhase; text: string }>();
  private readonly listeners = new Map<string, Set<(event: RunTextEvent) => void>>();

  begin(turnId: string, phase: RunTextPhase) {
    const draft = { phase, text: '' };
    this.drafts.set(turnId, draft);
    this.publish(turnId, { type: 'draft', turnId, ...draft });
    return (text: string) => {
      // 离开当前模型阶段/服务关闭后的迟到片段不再显示。
      if (this.drafts.get(turnId) !== draft) return;
      draft.text += text;
      this.publish(turnId, { type: 'delta', turnId, phase, text });
    };
  }

  end(turnId: string, phase: RunTextPhase) {
    if (this.drafts.get(turnId)?.phase !== phase) return;
    this.drafts.delete(turnId);
    this.publish(turnId, { type: 'end', turnId, phase });
  }

  observe(turnId: string, listener: (event: RunTextEvent) => void) {
    const listeners = this.listeners.get(turnId) ?? new Set();
    this.listeners.set(turnId, listeners);
    const stop = () => {
      listeners.delete(send);
      if (!listeners.size) this.listeners.delete(turnId);
    };
    const send = (event: RunTextEvent) => {
      try { listener(event); }
      catch { stop(); } // 展示连接异常不能中断已经授权的后台执行。
    };
    listeners.add(send);
    const draft = this.drafts.get(turnId);
    if (draft) send({ type: 'draft', turnId, ...draft });
    return stop;
  }

  clear() { this.drafts.clear(); this.listeners.clear(); }

  private publish(turnId: string, event: RunTextEvent) {
    for (const listener of this.listeners.get(turnId) ?? []) listener(event);
  }
}
