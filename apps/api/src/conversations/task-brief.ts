// 这是持续创作任务的要求快照，不是视频生成任务，也不是执行授权。
export type TaskBrief = {
  version: 1;
  rootTurnId: string; // 首次建立这份任务记忆的轮次ID，不是视频生成任务的taskId。
  revision: number;
  updatedByTurnId: string;
  goal: string;
  goalSourceTurnId: string;
  requirements: { key: string; text: string; sourceTurnId: string }[];
};

export const TASK_UPDATE_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: {
    mode: { type: 'string', enum: ['new', 'continue'], description: '独立的新创作目标用new；补充或修改当前任务用continue。' },
    goal: { anyOf: [{ type: 'null' }, { type: 'object', additionalProperties: false,
      properties: { text: { type: 'string', minLength: 1, maxLength: 500 }, sourceTurnId: { type: 'string', minLength: 1 } },
      required: ['text', 'sourceTurnId'] }], description: '新任务的完整目标及用户消息来源；继续原任务且目标没变时填null。' },
    changes: { type: 'array', maxItems: 16, items: {
      type: 'object', additionalProperties: false,
      properties: {
        key: { type: 'string', minLength: 1, maxLength: 40, description: '要求的稳定名称，例如product、cup、style；修改同一要求时沿用原key。' },
        text: { type: ['string', 'null'], maxLength: 500, description: '用户本次明确新增或替换的要求；明确取消该要求时填null。未改变的要求不要重复提交。' },
        sourceTurnId: { type: 'string', description: '依据的用户消息ID，不能引用助手回复；首次建立记忆可从已给历史补齐。' },
      }, required: ['key', 'text', 'sourceTurnId'],
    } },
  }, required: ['mode', 'goal', 'changes'],
};

export const TASK_BRIEF_RULES = [
  'taskBrief是应用保存的当前有效创作要求；它与最近对话互补，不是执行授权。每个创作工具都要带taskUpdate，与本次动作一起返回，不额外调用摘要工具。',
  '同一产品的补充、换物体或调整运镜用continue；用户开始独立创作目标用new并写完整goal。不确定是否换任务且会影响执行时先澄清，不把同一对话永久绑定成一个任务。',
  'changes只整理本次用户明确新增、替换或取消的要求；未改要求由程序保留。沿用原key替换旧值，不把助手猜测、默认创作设定或画面观察写成用户要求。先方案、暂不生成等限制也要保留，只有用户明确改变才更新。',
  '目标和要求的sourceTurnId必须引用已提供的用户消息。首次建立任务记忆可补齐历史中的用户要求；new任务不得继承无关旧任务的要求。来源引用只用于溯源，不代表获得执行权限。',
  '普通闲聊可直接回复正文；涉及创作要求的澄清用clarify_video并携带taskUpdate。没有taskBrief时用new，goal可写已知目标，缺失关键信息继续澄清。',
  '同一轮恢复或采用图片后，已保存的taskBrief冻结不变，taskUpdate使用continue、goal=null、changes=[]。不要因为继续执行重新开任务；图片与权限由应用状态决定。',
].join('\n');

// 此字段只由下面的入口校验后写入；旧记录没有它，按无任务记忆处理。
export function readTaskBrief(record: unknown): TaskBrief | null {
  const brief = (record as { taskBrief?: TaskBrief } | null)?.taskBrief;
  return brief?.version === 1 ? brief : null;
}

// 模型只给“变化”，程序合并、标记来源和版本，避免模型重写整份要求时漏项。
export function applyTaskUpdate(previous: TaskBrief | null, value: unknown, turnId: string, sourceTurnIds: string[] = [turnId]): TaskBrief {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('缺少有效的任务要求更新');
  const update = value as { mode: unknown; goal: { text: string; sourceTurnId: string } | null; changes: unknown };
  const sources = new Set(sourceTurnIds);
  if (Object.keys(update).sort().join(',') !== 'changes,goal,mode' || !['new', 'continue'].includes(update.mode as string) ||
      update.goal !== null && (typeof update.goal !== 'object' || !update.goal ||
        Object.keys(update.goal).sort().join(',') !== 'sourceTurnId,text' || typeof update.goal.text !== 'string' ||
        !update.goal.text.trim() || update.goal.text.length > 500 || !sources.has(update.goal.sourceTurnId)) ||
      !Array.isArray(update.changes) || update.changes.length > 16) throw new Error('任务要求更新格式错误');
  const changes = update.changes as { key: string; text: string | null; sourceTurnId: string }[];
  const keys = new Set<string>();
  for (const change of changes) {
    if (!change || typeof change !== 'object' || Object.keys(change).sort().join(',') !== 'key,sourceTurnId,text' ||
        typeof change.key !== 'string' || !change.key.trim() || change.key.length > 40 ||
        change.text !== null && (typeof change.text !== 'string' || !change.text.trim() || change.text.length > 500) ||
        keys.has(change.key.trim()) || !sources.has(change.sourceTurnId)) throw new Error('任务要求条目无效、来源不明或重复');
    keys.add(change.key.trim());
  }
  // 一次用户提交只更新一次快照；采用图片、重启或同轮后续决策不改原要求。
  if (previous?.updatedByTurnId === turnId) return previous;
  const base = update.mode === 'continue' ? previous : null;
  if (update.mode === 'continue' && !base) throw new Error('没有可继续的创作任务');
  const goal = update.goal ? update.goal.text.trim() : base?.goal;
  if (!goal) throw new Error('新创作任务缺少目标');
  const requirements = new Map(base?.requirements.map(item => [item.key, item]));
  for (const change of changes) {
    const key = change.key.trim();
    if (change.text === null) requirements.delete(key);
    else requirements.set(key, { key, text: change.text.trim(), sourceTurnId: change.sourceTurnId });
  }
  if (requirements.size > 16) throw new Error('当前任务要求超过16项，请先合并或明确取消旧要求');
  return { version: 1, rootTurnId: base?.rootTurnId ?? turnId, revision: (base?.revision ?? 0) + 1,
    updatedByTurnId: turnId, goal, goalSourceTurnId: update.goal?.sourceTurnId ?? base!.goalSourceTurnId,
    requirements: [...requirements.values()] };
}
