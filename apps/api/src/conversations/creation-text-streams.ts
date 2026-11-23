import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import type { RunTextEvent, RunTextPhase, RunTextStore, TextEventReader } from './creation-run-text.js';

// 同一条原子操作完成：追加事件、推进草稿快照及游标、刷新短期保留时间。
// 这样新页面读到的草稿与事件ID始终处在同一个进度。
const APPEND_EVENT = `
local kind, phase, text = ARGV[1], ARGV[2], ARGV[3]
if kind == 'delta' and redis.call('EXISTS', KEYS[2]) == 0 then
  return redis.error_reply('Creation text cache expired during generation')
end
local draft = ''
if kind == 'delta' then draft = (redis.call('HGET', KEYS[2], 'text') or '') .. text end
local id = redis.call('XADD', KEYS[1], '*', 'type', kind, 'phase', phase, 'text', text)
redis.call('HSET', KEYS[2], 'id', id, 'phase', kind == 'end' and '' or phase, 'text', draft)
redis.call('EXPIRE', KEYS[1], ARGV[4])
redis.call('EXPIRE', KEYS[2], ARGV[4])
return id
`;

@Injectable()
export class CreationTextStreams implements RunTextStore, OnModuleDestroy {
  private readonly logger = new Logger(CreationTextStreams.name);
  private readonly redis: Redis;
  private readonly readers = new Set<Redis>();
  private readonly ttl: number;

  constructor(config: ConfigService) {
    this.ttl = Number(config.get<string>('CREATION_STREAM_TTL_SECONDS') ?? 3600);
    if (!Number.isInteger(this.ttl) || this.ttl < 1) throw new Error('CREATION_STREAM_TTL_SECONDS 必须为正整数');
    this.redis = new Redis(config.get<string>('REDIS_URL') ?? 'redis://127.0.0.1:6379', {
      lazyConnect: true, connectTimeout: 3000, maxRetriesPerRequest: 1,
      // XADD回执不确定时不自动重发同一写入，避免不同ID携带重复正文。
      autoResendUnfulfilledCommands: false,
    });
    this.redis.on('error', () => this.logger.warn('Redis文字缓存连接异常，请检查REDIS_URL和Redis服务。'));
  }

  private keys(turnId: string) {
    const prefix = `aivideo:creation:{${turnId}}`;
    return [`${prefix}:events`, `${prefix}:text`] as const;
  }

  async append(turnId: string, phase: RunTextPhase, type: 'draft' | 'delta' | 'end', text = '') {
    const [events, snapshot] = this.keys(turnId);
    return await this.redis.eval(APPEND_EVENT, 2, events, snapshot, type, phase, text, this.ttl) as string;
  }

  async snapshot(turnId: string): Promise<RunTextEvent & { type: 'snapshot' }> {
    const [, key] = this.keys(turnId);
    const [id, phase, text] = await this.redis.hmget(key, 'id', 'phase', 'text');
    return { type: 'snapshot', turnId, id: id ?? '0-0',
      draft: phase ? { phase: phase as RunTextPhase, text: text ?? '' } : null };
  }

  async canResume(turnId: string, cursor: string) {
    if (cursor === '0-0') return true;
    const [key] = this.keys(turnId);
    return (await this.redis.xrange(key, cursor, cursor, 'COUNT', 1)).length > 0;
  }

  openReader(turnId: string, signal: AbortSignal): TextEventReader {
    // BLOCK会占用连接；每条SSE使用独立连接，不阻塞共享生产者的XADD。
    const reader = this.redis.duplicate();
    reader.on('error', () => {}); // 读取错误由控制器断开SSE，交由前端重连。
    this.readers.add(reader);
    const close = () => {
      signal.removeEventListener('abort', close);
      this.readers.delete(reader);
      reader.disconnect();
    };
    signal.addEventListener('abort', close, { once: true });
    if (signal.aborted) close();
    const [key] = this.keys(turnId);
    return {
      close,
      readAfter: async (cursor: string): Promise<RunTextEvent[]> => {
        // 有积压立即返回；追上后由Redis等待新事件，不再250ms轮询MySQL。
        const result = await reader.xread('COUNT', 100, 'BLOCK', 15_000, 'STREAMS', key, cursor);
        return (result?.[0]?.[1] ?? []).map(([id, fields]) => {
          const values = Object.fromEntries(Array.from({ length: fields.length / 2 }, (_, i) => [fields[i * 2]!, fields[i * 2 + 1]!]));
          const base = { id, turnId, phase: values.phase as RunTextPhase };
          return values.type === 'end' ? { ...base, type: 'end' as const }
            : { ...base, type: values.type as 'draft' | 'delta', text: values.text! };
        });
      },
    };
  }

  onModuleDestroy() {
    for (const reader of this.readers) reader.disconnect();
    this.readers.clear();
    this.redis.disconnect();
  }
}
