import 'dotenv/config';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { PrismaService } from '../dist/prisma/prisma.service.js';
import { hashPassword } from '../dist/auth/auth-crypto.js';

const db = new PrismaService(new ConfigService());
try {
  const admin = await db.user.findUniqueOrThrow({ where: { id: 'bootstrap-admin' } });
  if (admin.passwordHash !== 'DISABLED_RUN_BOOTSTRAP') {
    console.log('管理员已初始化，未重置密码。');
  } else {
    const password = randomBytes(24).toString('base64url');
    // 写入本机凭据文件后才激活账号；不输出密码、不覆盖已有文件。
    await writeFile('.local-admin.json', JSON.stringify({ username: admin.username, password }, null, 2), { flag: 'wx', mode: 0o600 });
    await db.user.update({ where: { id: admin.id }, data: { passwordHash: hashPassword(password) } });
    console.log('管理员已初始化。凭据保存在 apps/api/.local-admin.json，请安全保存后移出服务器。');
  }
} finally { await db.$disconnect(); }
