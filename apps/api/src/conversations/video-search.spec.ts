import { expect, it } from 'vitest';
import { parseSearchKeywords, rankVideoSources, videoSearchMessages, type SearchableVideo } from './video-search.js';

const call = { id: 'search-1', type: 'function' as const, function: { name: 'find_video', arguments: '{"keywords":[" 小狗 ","追球","小狗"]}' } };
it('检索参数归一化但不猜同义词，拒绝额外资产或对话范围参数', () => {
  expect(parseSearchKeywords(call)).toEqual(['小狗', '追球']);
  expect(() => parseSearchKeywords({ ...call, function: { ...call.function, arguments: '{"keywords":["小狗"],"conversationId":"other"}' } })).toThrow('关键词');
});

it('按命中词数排序，返回空结果及未命中词，不拿无观察素材的名称当画面证据', () => {
  const videos: SearchableVideo[] = [
    { taskId: 'name-only', sourceTurnId: 't1', assetId: 'a1', name: '小狗.mp4', observations: [] },
    { taskId: 'observed', sourceTurnId: 't2', assetId: 'a2', name: '视频素材',
      observations: [{ turnId: 'o2', mode: 'describe', content: '小狗正在追球。' }] },
  ];
  const results = rankVideoSources(videos, ['小狗', '追球']);
  expect(results.map(item => item.taskId)).toEqual(['observed', 'name-only']);
  expect(results[0]!.evidence[0]).toMatchObject({ kind: 'describe', observationTurnId: 'o2' });
  expect(results[1]).toMatchObject({ missingKeywords: ['追球'], evidence: [{ kind: 'name', text: '小狗.mp4' }] });
  expect(rankVideoSources(videos, ['拿铁'])).toEqual([]);
});

it('检索最多返回5个候选，回执使用本轮tool_call_id', () => {
  const videos: SearchableVideo[] = Array.from({ length: 8 }, (_, n) => ({ taskId: `v${n}`, sourceTurnId: 'old',
    assetId: `a${n}`, name: '小狗', observations: [] }));
  const search = { call, keywords: ['小狗'], totalVideos: 8, observedVideos: 0, matches: rankVideoSources(videos, ['小狗']) };
  expect(search.matches).toHaveLength(5);
  expect(videoSearchMessages(search)[1]).toMatchObject({ role: 'tool', tool_call_id: 'search-1' });
});

it('真实拿铁历史摘录的固定对照：补回已有核对能解决覆盖缺口，但不能解决同义词', () => {
  // 来自2026-11-08本地只读检查的名称和核对摘录；ID脱敏，不是人工视频内容标注。
  const name = '生活化咖啡店场景，柔和午后侧逆光。画面近景是一杯桂花燕麦拿铁';
  const before: SearchableVideo[] = [{ taskId: 'latte', sourceTurnId: 'source', assetId: 'asset', name, observations: [] }];
  const after: SearchableVideo[] = [{ ...before[0]!, observations: [{ turnId: 'review', mode: 'describe', source: 'result_review',
    content: '镜头有从杯口斜上方近距离缓缓推进的动作，之后有手入画轻轻转动杯身，奶泡与咖啡缓慢交融，呈现出顺滑的质感；结尾画面定格在手握住杯柄、饮品交融顺滑的状态。' }] }];
  for (const keywords of [['杯柄'], ['转动杯身']]) {
    expect(rankVideoSources(before, keywords)).toEqual([]);
    expect(rankVideoSources(after, keywords)[0]).toMatchObject({ taskId: 'latte', evidence: [expect.objectContaining({ kind: 'result_review' })] });
  }
  expect(rankVideoSources(after, ['旋转杯子'])).toEqual([]); // 已有证据不等于具备语义召回。
});
