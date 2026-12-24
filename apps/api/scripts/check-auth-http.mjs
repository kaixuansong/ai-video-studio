import 'reflect-metadata';
import 'dotenv/config';
import assert from 'node:assert/strict';
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { AuthModule } from '../dist/auth/auth.module.js';
import { ProjectsModule } from '../dist/projects/projects.module.js';
import { PrismaService } from '../dist/prisma/prisma.service.js';
import { hashPassword } from '../dist/auth/auth-crypto.js';

class CheckModule {}
Module({ imports: [ConfigModule.forRoot({ isGlobal: true }), AuthModule, ProjectsModule] })(CheckModule);
// 不导入创作模块，不运行恢复任务，不可能调用真实模型。
const app = await NestFactory.create(CheckModule, { logger: false });
const db = new PrismaService(new ConfigService());
const id = 'http-check-' + Date.now();
let cookie;
try {
  await db.user.create({ data: { id, username: id, passwordHash: hashPassword('test-only-password') } });
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();
  const login = await fetch(base + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: id, password: 'test-only-password' }) });
  assert.equal(login.status, 200);
  cookie = login.headers.get('set-cookie').split(';')[0];
  const projects = await fetch(base + '/projects', { headers: { cookie } });
  assert.equal(projects.status, 200);
  assert.deepEqual(await projects.json(), []);
  const legacy = await db.editorProject.findFirst({ where: { ownerId: 'bootstrap-admin' } });
  if (legacy) {
    const denied = await fetch(base + '/projects/' + legacy.id, { headers: { cookie } });
    assert.equal(denied.status, 404);
  }
  const logout = await fetch(base + '/auth/logout', { method: 'POST', headers: { cookie } });
  assert.equal(logout.status, 200);
  const revoked = await fetch(base + '/projects', { headers: { cookie } });
  assert.equal(revoked.status, 401);
  console.log('PASS: 真实HTTP登录、列表隔离、外部工程404、退出后旧Cookie失效');
} finally {
  await app.close();
  await db.user.deleteMany({ where: { id } });
  await db.$disconnect();
}
