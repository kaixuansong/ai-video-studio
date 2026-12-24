// 明确人工授权后才运行。仅一次文本调用，提供原工具定义但绝不执行工具。
import 'dotenv/config';
import { ConfigService } from '@nestjs/config';
import { access, mkdir, writeFile } from 'node:fs/promises';
import { PrismaService } from '../dist/prisma/prisma.service.js';
import { requestUser } from '../dist/auth/request-user.js';
import { requestAgentModel } from '../dist/conversations/agent-model.js';
import { CREATION_TOOLS } from '../dist/conversations/agent-tools.js';

if (!process.argv.includes('--confirm-paid-text')) throw new Error('需要明确批准一次付费文本调用，再传入 --confirm-paid-text');
try {
  await access('../../docs/measurements/real-text-stream.json');
  throw new Error('已存在真实采样，请直接回放，禁止重复付费采样');
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

const prompt = `请为一家社区咖啡馆设计一条60秒短视频的完整创作方案。
目标：吸引附近年轻人周末到店。风格：温暖、自然、有生活感，避免夸张宣传。
素材：咖啡制作、店内环境、顾客交流和甜品特写。
请用Markdown输出：1.主题、目标人群和叙事思路；2.分镜表格（时间、画面、运镜、旁白、字幕）；
3.三种开场及适用场景；4.完整旁白、字幕、配乐和剪辑节奏建议；5.拍摄清单和注意事项。
全文约1500～2000个中文字，内容完整具体，不向我追问。本次仅提供文字方案，不生成图片或视频，不调用任何工具。`;
const db = new PrismaService(new ConfigService());
const events = [];
const start = performance.now();
try {
  const admin = await db.user.findUniqueOrThrow({ where: { id: 'bootstrap-admin' } });
  const result = await requestUser.run({ id: admin.id }, () => requestAgentModel({
    apiKey: process.env.ARK_API_KEY, baseUrl: process.env.ARK_BASE_URL, model: process.env.ARK_AGENT_MODEL,
  }, [{ role: 'system', content: '你是视频创作工作台助手。用户要求文字方案时直接提供文字方案，不执行生成。' },
    { role: 'user', content: prompt }], true, text => {
      if (text) events.push({ time: performance.now() - start, text });
  }, CREATION_TOOLS, 4096));
  if (!events.length) throw new Error('没有取得文字增量，不执行工具或自动重试');
  const path = '../../docs/measurements/real-text-stream.json';
  await mkdir('../../docs/measurements', { recursive: true });
  await writeFile(path, JSON.stringify({
    capturedAt: new Date().toISOString(), model: process.env.ARK_AGENT_MODEL,
    prompt, events, content: events.map(e => e.text).join(''), usage: result.usage,
    returnedTool: result.call?.function.name ?? null, elapsedMs: performance.now() - start,
  }, null, 2), { flag: 'wx' });
  console.log(JSON.stringify({ model: process.env.ARK_AGENT_MODEL, events: events.length,
    characters: events.map(e => e.text).join('').length,
    streamMs: Math.round(events.at(-1).time - events[0].time), returnedTool: result.call?.function.name ?? null,
    output: path, usage: result.usage }));
} finally { await db.$disconnect(); }
