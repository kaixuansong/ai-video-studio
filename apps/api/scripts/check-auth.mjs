// 仅创建带随机标识的临时测试记录；不请求任何模型，不启动后台任务。
import 'dotenv/config';
import assert from 'node:assert/strict';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../dist/prisma/prisma.service.js';
import { requestUser } from '../dist/auth/request-user.js';
import { spendCredit } from '../dist/auth/credits.js';
const db = new PrismaService(new ConfigService());
const suffix = Date.now().toString();
const ids = ['check-a-' + suffix, 'check-b-' + suffix];
let charged = false;
try {
  for (const id of ids) await db.user.create({ data: { id, username: id, passwordHash: 'disabled' } });
  const conversation = await requestUser.run({ id: ids[0] }, async () => await db.conversation.create({ data: { title: 'isolation-check' } }));
  assert.equal(conversation.ownerId, ids[0]);
  await requestUser.run({ id: ids[1] }, async () => {
    assert.equal(await db.conversation.findUnique({ where: { id: conversation.id } }), null);
    assert.equal((await db.conversation.findMany()).length, 0);
    assert.equal((await db.conversation.updateMany({ where: { id: conversation.id }, data: { title: 'not-allowed' } })).count, 0);
    assert.equal((await db.conversation.deleteMany({ where: { id: conversation.id } })).count, 0);
    await db.$transaction(async tx => assert.equal(await tx.conversation.findUnique({ where: { id: conversation.id } }), null));
  });
  const results = await Promise.allSettled(Array.from({ length: 12 }, () => spendCredit('video', ids[0])));
  const count = results.filter(r => r.status === 'fulfilled').length;
  charged = count > 0;
  assert.equal(count, 1);
  assert.equal((await db.user.findUniqueOrThrow({ where: { id: ids[0] } })).videoCredits, 0);
  const legacy = {};
  for (const model of ['conversation', 'asset', 'editorProject', 'generationTask']) {
    legacy[model] = await db[model].count({ where: { ownerId: 'bootstrap-admin' } });
  }
  console.log('PASS: 账号隔离、事务内隔离、并发12次只扣1次；管理员历史记录数量', legacy);
} finally {
  if (charged) await db.usageBudget.update({ where: { id: 'video' }, data: { remaining: { increment: 1 } } });
  await db.conversation.deleteMany({ where: { ownerId: { in: ids } } });
  await db.user.deleteMany({ where: { id: { in: ids } } });
  await db.$disconnect();
}
