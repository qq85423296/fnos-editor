# fnOS 阶段 0 真机 PoC 操作单

日期：2026-11-25  
状态：0.13.19 审核修复签名 x86／ARM 包已生成。注册包名保持 `com.qq85423296.fnos-editor`，公开网关和图标 URL 统一为 `/app/com-qq85423296-fnos-editor`；最终 FPK 静态验收及 x86 本地 Socket 请求通过，设备安装与 ARM 实机待验证。13 张真实商店截图已整理。

## 上架与更新申请

正式上架或版本更新通过[飞牛开发者中心](https://developer.fnnas.com/console)上传最终签名 FPK，并按[官方上架流程](https://developer.fnnas.com/docs/quick-started/publish-application/)完成解析、审核和发布。提交前必须完成真机验证、签名和发布检查，未签名调试包不得直接申请上架；审核通过后仍需单独执行发布上线。

## 1. 前置条件

- 最好使用专用 fnOS 测试设备，不存放重要个人或业务数据；
- 保留现有“万能编辑器”，不卸载、不停止、不覆盖其配置；
- 使用独立 CLI profile `editor-poc`，不复用其他授权；
- 先确认目标设备架构和存储空间，再选对应 FPK。

## 2. 当前产物

- `build/x86/fnos-editor.fpk`：x86_64，本机未签名调试包；
- `build/arm/fnos-editor.fpk`：ARM64，本机未签名调试包。

这两个包用于验证工程链路，不是上架版本。正式分发必须补签名、审核和完整 PoC。

## 3. 授权与预检

已执行：

1. 完成独立 `editor-poc` OAuth，UID 1000，token 与 refresh token 已持久化；
2. `app install-fpk build/x86/fnos-editor.fpk --volume-id 3 --dry-run --yes` 通过；
3. 安装到 `/vol3`，`manualInstall=true`，未停用或卸载现有万能编辑器；
4. 注册桌面入口、统一网关和 20 种文件类型，`micro_app=true`；
5. 专用样本目录 `tests/poc-fixtures` 已授权给应用；
6. 停止／启动验证通过，应用日志确认 Socket 关闭、重新监听与 PID 更新。

真机页面：`http://127.0.0.1:5666/app/fnos-editor/`。

## 4. 必做真机验证

1. 应用安装、启动、状态、停止、重启与残留 Socket；
2. 文件关联＋统一网关＋微应用，中文、空格、`#`、`&`、`+`、Emoji 路径；
3. 用户 A 与用户 B 的目录授权、UID ACL、单文件授权与撤销；
4. symlink、路径穿越、只读挂载、硬链接和外部 SMB 修改；
5. UTF-8/BOM、UTF-16LE/BE、GB18030、LF/CRLF、末尾换行；
6. 所有者、组、模式、ACL/xattr 和 inode 在两类保存策略下的变化；
7. 备份失败、磁盘满、保存中终止、启动恢复和虚假成功防护；
8. iframe、独立浏览器、移动 WebView 的关键状态；
9. 升级保留配置／草稿／恢复备份，卸载保留／删除选择；
10. x86／ARM、签名、篡改包、同键／异键升级。

## 5. 证据记录

每项只记录实际结果、设备／系统版本、请求 ID 和必要的脱敏日志。未执行项保持“未验证”，不得用本机 mock 集成测试替代真机结果。
