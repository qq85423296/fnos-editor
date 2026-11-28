# API 合约草案

> 日期：2026-11-24  
> 状态：API 草案 v0.1（用于前后端对齐与 PoC；字段可评审，安全语义不得削弱）

## 1. 基本约定

- 基础路径：`/app/<appname>/api/v1`，只能经 fnOS 统一网关访问；
- 传输：JSON UTF-8；大文件内容使用分页／区间接口，不用 Base64 包装整文件；
- 身份：UID 与管理员状态只取网关上下文，客户端不得通过 body、query 或消息指定身份；
- 所有 `rootId`、`fileSessionId`、`draftId` 都是 UID 命名空间内的不透明句柄，不是永久授权凭据；
- 每次文件操作都重验授权根和 UID ACL；
- 写请求要求同源／Origin、CSRF 和业务请求头校验；
- 所有变更请求携带 `requestId`；保存另需 `idempotencyKey`；
- 时间使用 RFC 3339 UTC；字节偏移使用十进制非负整数；
- 错误响应不包含正文、token 或不必要的敏感路径。

## 2. 通用对象

### 2.1 DocumentFormat

```json
{
  "encoding": "UTF-8",
  "bom": false,
  "eol": "LF",
  "finalNewline": true
}
```

`eol` 可为 `LF`、`CRLF`、`CR`、`MIXED`。`encoding` 使用服务端能力列表中的规范名称。

### 2.2 FileMeta

```json
{
  "name": "example.yaml",
  "displayPath": "我的文件/config/example.yaml",
  "size": 2048,
  "modifiedAt": "2026-11-24T02:00:00Z",
  "revision": "rev_opaque_v1",
  "readable": true,
  "writable": true,
  "deletable": false,
  "mode": "edit",
  "maxLineLength": 120
}
```

`mode`：`edit`、`safe-mode`、`viewer`、`binary`。`revision` 为强 ETag 语义，同时在响应 `ETag` 中返回。

### 2.3 Error

```json
{
  "error": {
    "code": "REVISION_CONFLICT",
    "message": "文件已被其他客户端修改",
    "requestId": "req_01J...",
    "details": {
      "currentRevision": "rev_current",
      "currentModifiedAt": "2026-11-24T02:10:00Z"
    }
  }
}
```

## 3. 平台与授权

### 3.1 `GET /platform/capabilities`

返回服务版本、可用编码、编辑阈值、支持的格式与功能开关，不返回 token、内部环境变量或系统敏感路径。

### 3.2 `GET /roots`

返回当前 UID 的授权根：

```json
{
  "items": [
    {
      "rootId": "root_opaque",
      "kind": "directory",
      "displayName": "项目配置",
      "displayPath": "我的文件/config",
      "readable": true,
      "writable": true
    }
  ]
}
```

`kind` 为 `directory` 或 `single-file`。

### 3.3 `POST /roots:resolve`

用于登记并验证**已经完成 SDK 授权**的文件关联或选择器结果：

```json
{
  "requestId": "req_01J...",
  "path": "/vol1/1000/config/example.yaml",
  "source": "file-association"
}
```

`source` 为 `file-association`、`picker`、`authorization-callback`。

该接口**不授予权限**。后端必须验证 UID ACL 和应用实际访问能力；未授权时返回 `AUTHORIZATION_REQUIRED`，由前端调用 `authorizeUserFile` 后再试。不能仅凭此请求把任意路径加入授权根。

### 3.4 `DELETE /roots/{rootId}`

移除当前 UID 的应用内根映射；系统授权的撤销走 fnOS 对应能力。存在未保存草稿时返回 `DRAFT_REQUIRES_CONFIRMATION`，不静默删除草稿。

## 4. 目录与文件会话

### 4.1 `GET /entries?rootId={id}&path={relative}&cursor={cursor}&limit=200`

- `path` 是相对授权根的目录路径，禁止绝对路径与穿越；
- `limit` 有服务端上限，默认 200；
- 返回当前 UID 可读的条目和下一页 cursor；
- `single-file` 根只允许返回其唯一文件，不能借此列举父目录。

响应：

```json
{
  "items": [
    {
      "name": "config",
      "kind": "directory",
      "path": "config",
      "size": null,
      "modifiedAt": "2026-11-24T02:00:00Z",
      "readable": true,
      "writable": true
    }
  ],
  "nextCursor": null
}
```

### 4.2 `POST /file-sessions`

打开文件并创建 UID 绑定的会话句柄：

```json
{
  "requestId": "req_01J...",
  "rootId": "root_opaque",
  "path": "config/example.yaml"
}
```

普通文件响应：

```json
{
  "fileSessionId": "fs_opaque",
  "meta": {
    "name": "example.yaml",
    "displayPath": "我的文件/config/example.yaml",
    "size": 2048,
    "modifiedAt": "2026-11-24T02:00:00Z",
    "revision": "rev_opaque_v1",
    "readable": true,
    "writable": true,
    "deletable": false,
    "mode": "edit",
    "maxLineLength": 120
  },
  "format": {
    "encoding": "UTF-8",
    "bom": false,
    "eol": "LF",
    "finalNewline": true
  },
  "content": "name: example\n",
  "contentEncoding": "UTF-8",
  "draft": null
}
```

`content` 始终是用于前端编辑的 UTF-8 文本，`format` 描述磁盘原格式。大文件响应省略 `content`，改用区间接口。`draft` 存在时包含草稿元数据和内容，但前端必须进入恢复确认而不是直接覆盖原文件状态。

### 4.3 `GET /file-sessions/{id}`

刷新元数据与 revision。默认不重复返回正文；`?includeContent=true` 仅对可完整编辑文件有效。

### 4.4 `GET /file-sessions/{id}/content?offset=0&length=1048576`

- 用于大文件只读分块；
- `offset` 为原始字节偏移，`length` 受服务端上限约束；
- 返回实际字节区间、总大小、revision 和是否到末尾；
- 文本展示如需跨多字节字符边界，由服务端按已确认编码安全处理并返回有效区间；
- revision 改变时返回冲突而不是拼接不同版本的内容。

## 5. 保存与新建

### 5.1 `PUT /file-sessions/{id}/content`

保存原文件：

```json
{
  "requestId": "req_01J...",
  "idempotencyKey": "save_01J...",
  "baseRevision": "rev_opaque_v1",
  "formatIntent": "preserve",
  "format": null,
  "content": "name: updated\n",
  "draftRevision": 18
}
```

- `formatIntent=preserve`：`format` 必须为 `null`，后端使用原格式；
- `formatIntent=convert`：`format` 必须完整提供，表示用户显式转换；
- 普通编辑传输正文为 UTF-8，后端负责转换为目标磁盘编码；
- `draftRevision` 用于保存成功后清理对应草稿，不用于代替 baseRevision；
- 返回 `200` 前必须完成所选保存策略的持久化步骤。

成功响应：

```json
{
  "meta": {
    "revision": "rev_opaque_v2",
    "size": 2056,
    "modifiedAt": "2026-11-24T02:20:00Z"
  },
  "format": {
    "encoding": "UTF-8",
    "bom": false,
    "eol": "LF",
    "finalNewline": true
  },
  "savedAt": "2026-11-24T02:20:00Z",
  "draftDeleted": true,
  "operationId": "save_01J..."
}
```

冲突返回 HTTP `409` 和 `REVISION_CONFLICT`，details 提供 currentRevision、currentModifiedAt 与获取当前内容的方式，不直接删除草稿。

### 5.2 `POST /files`

用于新建或另存为：

```json
{
  "requestId": "req_01J...",
  "idempotencyKey": "create_01J...",
  "rootId": "root_opaque",
  "directoryPath": "config",
  "name": "copy.yaml",
  "overwrite": false,
  "baseRevision": null,
  "format": {
    "encoding": "UTF-8",
    "bom": false,
    "eol": "LF",
    "finalNewline": true
  },
  "content": "name: copy\n"
}
```

默认 `overwrite=false`，此时 `baseRevision=null`。目标存在时返回 `TARGET_EXISTS`；`overwrite=true` 是独立高危操作，必须提供目标当前的 `baseRevision`，并执行相同备份／冲突策略。文件名不能包含路径分隔符、控制字符或穿越段。

### 5.3 明确覆盖冲突版本

不把普通 `PUT` 加一个 `force=true` 作为快捷通道。覆盖流程为：

1. 获取当前文件内容和 currentRevision；
2. 用户查看 Diff 并二次确认；
3. 再次调用保存，使用 currentRevision 作为 baseRevision；
4. 服务端先备份当前版本，再执行保存。

这样可将“有意覆盖当前版本”与“盲覆盖旧版本”区分开。

## 6. 草稿

### 6.1 `PUT /file-sessions/{id}/draft`

```json
{
  "requestId": "req_01J...",
  "baseRevision": "rev_opaque_v1",
  "clientRevision": 18,
  "format": {
    "encoding": "UTF-8",
    "bom": false,
    "eol": "LF",
    "finalNewline": true
  },
  "content": "name: updated\n"
}
```

- 服务端按 UID 与 fileSessionId 隔离；
- clientRevision 小于已接受值时返回当前草稿版本，不回退正文；相等且内容一致时幂等返回；
- 返回 `serverRevision`、`savedAt` 和 `clientRevision`；
- 此接口只保存草稿，不改变磁盘原文件 revision。

### 6.2 `GET /file-sessions/{id}/draft`

返回草稿、原 baseRevision、格式和最后保存时间。若原文件已变化，响应同时携带 `originalChanged=true`，前端必须进入冲突恢复。

### 6.3 `DELETE /file-sessions/{id}/draft`

显式放弃草稿。需携带当前草稿 serverRevision，防止误删另一设备刚写入的新草稿。保存成功时服务端可按 draftRevision 自动清理。

## 7. 恢复与历史（P1 预留）

以下端点在 P1 才启用，首版不得提前暴露空实现：

- `GET /recovery`：列出当前 UID 可见的未决恢复项；
- `POST /recovery/{operationId}:restore`：在 revision 复核后恢复已知良好备份；
- `GET /file-sessions/{id}/versions`：分页历史元数据；
- `GET /file-sessions/{id}/versions/{versionId}/content`：读取历史内容；
- `POST /file-sessions/{id}/versions/{versionId}:restore`：以当前 revision 为条件恢复并生成新版本。

历史内容同样执行 UID ACL、大小限制和敏感副本策略。

## 8. 状态码与业务错误

| HTTP | 业务码 | 含义与前端动作 |
|---:|---|---|
| 400 | `INVALID_ARGUMENT` | 参数／路径格式错误，修正请求 |
| 401 | `UNAUTHENTICATED` | 登录失效，回系统登录；保留本地草稿 |
| 403 | `FORBIDDEN` | UID 权限不足，显示只读／无权限 |
| 403 | `READ_ONLY` | 文件、挂载或策略只读，可另存 |
| 403 | `PATH_OUTSIDE_ROOT` | 路径越出授权根，不重试提权 |
| 404 | `FILE_NOT_FOUND` | 文件或句柄不存在，保留草稿并刷新 |
| 409 | `REVISION_CONFLICT` | 外部版本变化，进入 Diff／另存／明确覆盖 |
| 409 | `TARGET_EXISTS` | 新建／另存目标已存在 |
| 409 | `DRAFT_REVISION_CONFLICT` | 草稿已被其他设备更新 |
| 409 | `DRAFT_REQUIRES_CONFIRMATION` | 删除授权根前须处理未保存草稿 |
| 409 | `IDEMPOTENCY_KEY_REUSED` | 同一幂等键对应了不同负载 |
| 409 | `SAVE_RECOVERY_REQUIRED` | 有未决保存，先进入恢复流程 |
| 410 | `SESSION_EXPIRED` | 句柄失效，通过授权根重新打开，草稿不丢 |
| 412 | `AUTHORIZATION_REQUIRED` | 需调用 SDK 补授权后再试 |
| 413 | `FILE_TOO_LARGE` / `REQUEST_TOO_LARGE` | 降级查看器或缩小请求 |
| 415 | `BINARY_FILE` / `UNSUPPORTED_ENCODING` | 不进入普通文本编辑 |
| 422 | `UNREPRESENTABLE_TEXT` | 目标编码无法表示，未触碰原文件 |
| 429 | `RATE_LIMITED` | 退避重试，草稿防抖不丢失 |
| 500 | `INTERNAL_ERROR` | 提供诊断 requestId，不泄露堆栈 |
| 507 | `DISK_FULL` | 原文件未被主动修改时提示空间不足并导出草稿 |

业务码可扩展，但保存冲突、权限、恢复和编码语义不得被统一成模糊 `500`。

## 9. 幂等与并发规则

- `idempotencyKey` 在 UID＋操作类型范围内唯一；
- 相同键、相同负载返回第一次结果；相同键、不同负载返回 `IDEMPOTENCY_KEY_REUSED`；
- 保存响应可安全重试查询，不因网络超时就立即再次覆盖；
- 同一文件服务端串行提交，客户端多标签仍必须依赖 revision；
- 草稿 clientRevision 只约束草稿，不改变原文件版本；
- 所有比较均基于当前服务端状态，前端时间、文件大小或 mtime 不是最终依据。

## 10. 非目标与版本演进

首版不提供：任意绝对路径读写字段、跨 UID 句柄共享、公开 CORS、独立端口管理 API、任意命令执行、删除整个目录、协同 OT/CRDT 消息协议。

向后兼容新增字段时保持旧字段语义；破坏性格式、revision 或保存契约变化必须升级 `/api/v2`，不能在同一版本静默改变。
