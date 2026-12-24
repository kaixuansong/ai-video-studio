import 'dotenv/config';
import { createRequire } from 'node:module';
import { writeFile, mkdir } from 'node:fs/promises';
const require = createRequire(import.meta.url);
const mariadb = createRequire(require.resolve('@prisma/adapter-mariadb'))('mariadb');
const url = new URL(process.env.DATABASE_URL);
const connection = await mariadb.createConnection({ host: url.hostname, port: +(url.port || 3306),
  user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), database: url.pathname.slice(1) });
try {
  const tables = ['users', 'conversations', 'creation_turns', 'creation_runs', 'generation_tasks', 'assets', 'editor_projects'];
  await connection.beginTransaction();
  const data = {};
  for (const table of tables) data[table] = await connection.query('SELECT * FROM ' + table);
  await connection.commit();
  await mkdir('.local-backups', { recursive: true });
  const path = '.local-backups/auth-' + Date.now() + '.json';
  await writeFile(path, JSON.stringify(data, (_, value) => typeof value === 'bigint' ? String(value) : value), { flag: 'wx', mode: 0o600 });
  console.log('已备份业务记录：' + path);
} finally { await connection.end(); }
