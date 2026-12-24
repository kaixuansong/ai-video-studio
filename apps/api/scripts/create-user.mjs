import 'dotenv/config';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'node:crypto';
import { PrismaService } from '../dist/prisma/prisma.service.js';
import { hashPasswordAsync } from '../dist/auth/auth-crypto.js';

const USERNAME_PATTERN = /^[\u4e00-\u9fa5a-zA-Z0-9_-]{3,24}$/;

function printUsage() {
  console.log('用法: node scripts/create-user.mjs <用户名> [密码] [--video=1] [--image=1] [--model=20]');
  console.log('说明: 不传密码时自动生成 16 位随机密码；默认分配 1 次视频、1 次图片、20 次文本/理解额度。');
}

function parseNonNegativeInt(raw, name) {
  if (!/^\d+$/.test(raw)) {
    throw new Error(`${name} 必须为非负整数`);
  }
  return Number(raw);
}

const args = process.argv.slice(2);
if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
  printUsage();
  process.exit(args.length === 0 ? 1 : 0);
}

const positional = [];
let videoCredits = 1;
let imageCredits = 1;
let modelCredits = 20;

for (const arg of args) {
  if (arg.startsWith('--video=')) {
    videoCredits = parseNonNegativeInt(arg.slice('--video='.length), '--video');
  } else if (arg.startsWith('--image=')) {
    imageCredits = parseNonNegativeInt(arg.slice('--image='.length), '--image');
  } else if (arg.startsWith('--model=')) {
    modelCredits = parseNonNegativeInt(arg.slice('--model='.length), '--model');
  } else if (arg.startsWith('--')) {
    console.error(`不支持的参数: ${arg}`);
    printUsage();
    process.exit(1);
  } else {
    positional.push(arg);
  }
}

const username = (positional[0] ?? '').trim();
const providedPassword = positional[1];
const password = providedPassword ?? randomBytes(12).toString('base64url');

if (!USERNAME_PATTERN.test(username)) {
  console.error('用户名须为 3～24 位中英文、数字、下划线或短横线');
  process.exit(1);
}
if (password.length < 6 || password.length > 64) {
  console.error('密码长度须为 6～64 位');
  process.exit(1);
}

const db = new PrismaService(new ConfigService());
try {
  const existing = await db.user.findUnique({ where: { username }, select: { id: true } });
  if (existing) {
    console.error(`用户名「${username}」已存在`);
    process.exit(1);
  }
  const created = await db.user.create({
    data: {
      username,
      passwordHash: await hashPasswordAsync(password),
      role: 'USER',
      videoCredits,
      imageCredits,
      modelCredits,
    },
    select: { id: true, username: true, role: true, videoCredits: true, imageCredits: true, modelCredits: true },
  });
  console.log('已创建体验账号：');
  console.log(`  用户名: ${created.username}`);
  console.log(`  密码:   ${password}${providedPassword ? '' : '（自动随机生成）'}`);
  console.log(`  额度:   视频 ${created.videoCredits} 次 / 图片 ${created.imageCredits} 次 / 文本与理解 ${created.modelCredits} 次`);
} catch (error) {
  if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') {
    console.error(`用户名「${username}」已存在`);
    process.exit(1);
  }
  throw error;
} finally {
  await db.$disconnect();
}
