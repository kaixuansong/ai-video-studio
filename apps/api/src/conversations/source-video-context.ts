export type SourceVideoObservation = {
  turnId: string;
  mode: 'describe' | 'transcribe';
  content: string;
  question?: string;
  observedAt?: string;
  source?: 'result_review';
};

// 用户明确选择的视频：保留身份和少量完整观察，不依赖近期历史窗口。
export type SourceVideoContext = {
  taskId: string;
  source: { sourceTurnId: string; assetId: string; name: string } | null;
  observations: SourceVideoObservation[];
};

export function readSourceVideoContext(record: unknown): SourceVideoContext | null {
  return record && typeof record === 'object' && 'sourceVideoContext' in record ? record.sourceVideoContext as SourceVideoContext : null;
}
