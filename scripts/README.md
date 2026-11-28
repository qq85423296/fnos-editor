# 项目脚本

## `prototype-smoke.mjs`

基于 Node.js 内置模块和 Chrome DevTools Protocol 的原型浏览器验证，不新增测试框架依赖。

先构建，再执行：

```bash
cd prototype
npm run build
CHROME_PATH=/absolute/path/to/chrome-headless-shell npm run test:browser
```

脚本自动定位项目根目录，启动静态服务与浏览器，覆盖全部关键场景、1440／1024／768／390 宽度、亮暗主题、键盘和主要操作，输出：

- `artifacts/smoke-results.json`
- `artifacts/prototype-*.png`

浏览器必须支持无头 DevTools。本机使用临时官方 Chrome for Testing headless-shell，未加入生产依赖。
