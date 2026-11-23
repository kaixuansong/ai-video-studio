import type { RunTextEvent, RunTextStore } from '../src/conversations/creation-run-text.js';

// 仅测试使用的有序流替身；生产使用Redis，不访问用户数据库或模型。
export function textEventStore() {
  const rows: RunTextEvent[] = [];
  const snapshots = new Map<string, RunTextEvent & { type: 'snapshot' }>();
  const store: RunTextStore = {
    async append(turnId, phase, type, text = '') {
      const id = `${rows.length + 1}-0`;
      rows.push(type === 'end' ? { id, turnId, type, phase } : { id, turnId, type, phase, text });
      const previous = snapshots.get(turnId)?.draft;
      snapshots.set(turnId, { id, turnId, type: 'snapshot', draft: type === 'end' ? null
        : { phase, text: type === 'draft' ? '' : (previous?.text ?? '') + text } });
      return id;
    },
    async snapshot(turnId) { return structuredClone(snapshots.get(turnId) ?? { id: '0-0', turnId, type: 'snapshot', draft: null }); },
    async canResume(turnId, cursor) { return cursor === '0-0' || rows.some(event => event.turnId === turnId && event.id === cursor); },
    openReader(turnId, _signal) {
      return { close() {}, async readAfter(cursor) {
        return rows.filter(event => event.turnId === turnId && Number(event.id.split('-')[0]) > Number(cursor.split('-')[0])).slice(0, 100);
      } };
    },
  };
  return { ...store, rows };
}
