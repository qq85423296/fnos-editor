import type { FileItem, FileTreeNode, ScenarioId, Settings } from '../types';

const compose = `services:
  app:
    image: ghcr.io/example/media-server:1.6.2
    container_name: media-server
    restart: unless-stopped
    ports:
      - "8096:8096"
    environment:
      - TZ=Asia/Shanghai
      - PUID=1000
      - PGID=1000
    volumes:
      - ./config:/config
      - /vol1/media:/media:ro
    depends_on:
      - redis
    networks:
      - media-net

  redis:
    image: redis:7-alpine
    container_name: media-cache
    restart: unless-stopped
    command: redis-server --appendonly yes
    volumes:
      - ./redis:/data
    networks:
      - media-net

networks:
  media-net:
    driver: bridge
`;

const markdown = `# 飞牛编辑器

一个专注于 **可靠保存** 的 NAS 文本与代码编辑器。

## 本次迭代

- [x] 文件关联与授权目录
- [x] 多标签与 Markdown 预览
- [ ] 历史版本与差异比较
- [ ] 大日志分块查看

## 保存原则

> 原文件发生变化时，先比较，再决定是否覆盖。

### 快捷键

| 操作 | Windows / Linux | macOS |
| --- | --- | --- |
| 保存 | Ctrl + S | ⌘ + S |
| 快速打开 | Ctrl + P | ⌘ + P |
| 查找 | Ctrl + F | ⌘ + F |

\`\`\`bash
# 在开发环境启动原型
pnpm dev
\`\`\`

文档与版本记录见 [飞牛开放平台](https://developer.fnnas.com/)。
`;

const nginx = `server {
    listen 80;
    listen [::]:80;
    server_name nas.local;

    # 统一应用网关
    location /app/editor/ {
        proxy_pass http://unix:/var/apps/editor/target/app.sock:/;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
    }

    location / {
        return 302 /app/editor/;
    }
}
`;

const settings = `{
  "editor.fontSize": 14,
  "editor.tabSize": 2,
  "editor.wordWrap": "off",
  "files.encoding": "utf8",
  "files.eol": "\\n",
  "files.autoSave": "off",
  "history.enabled": true,
  "history.maxEntries": 20
}
`;

const env = `# 合成演示文件，不包含真实凭据
APP_ENV=development
APP_PORT=8080
APP_TIMEZONE=Asia/Shanghai
DATABASE_URL=\${DATABASE_URL}
`;

const log = Array.from({ length: 120 }, (_, index) => {
  const line = index + 1;
  const level = line % 17 === 0 ? 'WARN' : line % 31 === 0 ? 'ERROR' : 'INFO';
  return `2026-11-24 10:${String(Math.floor(line / 2)).padStart(2, '0')}:${String(line % 60).padStart(2, '0')}.${String(100 + line).slice(0, 3)} [${level}] worker=${(line % 4) + 1} request=file-${String(1000 + line)} offset=${line * 4096} status=complete`;
}).join('\n');

export const files: Record<string, FileItem> = {
  compose: {
    id: 'compose',
    name: 'docker-compose.yml',
    path: '/我的文件/docker/docker-compose.yml',
    language: 'yaml',
    content: compose,
    encoding: 'UTF-8',
    eol: 'LF',
    revision: 18,
    size: '743 B',
    modified: '今天 10:42',
  },
  notes: {
    id: 'notes',
    name: 'README.md',
    path: '/我的文件/文档/README.md',
    language: 'markdown',
    content: markdown,
    encoding: 'UTF-8',
    eol: 'LF',
    revision: 7,
    size: '1.2 KiB',
    modified: '今天 09:18',
  },
  nginx: {
    id: 'nginx',
    name: 'nginx.conf',
    path: '/我的文件/系统配置/nginx.conf',
    language: 'nginx',
    content: nginx,
    encoding: 'UTF-8',
    eol: 'LF',
    revision: 12,
    size: '612 B',
    modified: '昨天 22:16',
  },
  settings: {
    id: 'settings',
    name: 'settings.json',
    path: '/我的文件/docker/settings.json',
    language: 'json',
    content: settings,
    encoding: 'UTF-8',
    eol: 'LF',
    revision: 4,
    size: '288 B',
    modified: '昨天 20:03',
  },
  env: {
    id: 'env',
    name: '.env.example',
    path: '/我的文件/docker/.env.example',
    language: 'text',
    content: env,
    encoding: 'UTF-8',
    eol: 'LF',
    revision: 3,
    size: '196 B',
    modified: '11 月 22 日',
  },
  binary: {
    id: 'binary',
    name: 'firmware.bin',
    path: '/我的文件/日志/firmware.bin',
    language: 'text',
    content: '07 46 4C 46 02 01 01 00 00 00 00 00 00 00 00 00',
    encoding: '二进制',
    eol: 'LF',
    revision: 2,
    size: '4.2 MiB',
    modified: '11 月 21 日',
    readOnly: true,
  },
  log: {
    id: 'log',
    name: 'media-server.log',
    path: '/我的文件/日志/media-server.log',
    language: 'log',
    content: log,
    encoding: 'UTF-8',
    eol: 'LF',
    revision: 42,
    size: '18.4 MiB',
    modified: '正在更新',
    readOnly: true,
    large: true,
  },
};

export const fileTree: FileTreeNode[] = [
  {
    id: 'docker', name: 'docker', path: '/我的文件/docker', type: 'folder',
    children: [
      { id: 'compose-node', name: 'docker-compose.yml', path: files.compose.path, type: 'file', fileId: 'compose' },
      { id: 'settings-node', name: 'settings.json', path: files.settings.path, type: 'file', fileId: 'settings' },
      { id: 'env-node', name: '.env.example', path: files.env.path, type: 'file', fileId: 'env' },
    ],
  },
  {
    id: 'docs', name: '文档', path: '/我的文件/文档', type: 'folder',
    children: [
      { id: 'notes-node', name: 'README.md', path: files.notes.path, type: 'file', fileId: 'notes' },
    ],
  },
  {
    id: 'config', name: '系统配置', path: '/我的文件/系统配置', type: 'folder',
    children: [
      { id: 'nginx-node', name: 'nginx.conf', path: files.nginx.path, type: 'file', fileId: 'nginx' },
    ],
  },
  {
    id: 'logs', name: '日志', path: '/我的文件/日志', type: 'folder',
    children: [
      { id: 'log-node', name: 'media-server.log', path: files.log.path, type: 'file', fileId: 'log' },
      { id: 'binary-node', name: 'firmware.bin', path: files.binary.path, type: 'file', fileId: 'binary' },
    ],
  },
];

export const defaultSettings: Settings = {
  theme: 'light',
  fontSize: 14,
  wordWrap: false,
  lineNumbers: true,
  autoDraft: true,
  history: true,
};

export const scenarioLabels: Record<ScenarioId, string> = {
  normal: '标准编辑',
  firstRun: '首次目录授权',
  empty: '空工作区',
  loading: '文件加载中',
  readError: '读取失败',
  readonly: '只读权限',
  offline: '离线编辑',
  draft: '草稿恢复',
  conflict: '外部修改冲突',
  largeFile: '大文件安全模式',
  saveError: '保存失败',
  draftSaveError: '草稿保存失败',
  draftConflict: '草稿基线冲突',
  binary: '不支持二进制',
  markdown: 'Markdown 分屏',
  search: '查找与替换',
  settings: '编辑器设置',
  shortcuts: '快捷键指南',
};

export const languageLabels: Record<FileItem['language'], string> = {
  yaml: 'YAML',
  markdown: 'Markdown',
  nginx: 'NGINX',
  json: 'JSON',
  log: 'Log',
  text: 'Plain Text',
};
