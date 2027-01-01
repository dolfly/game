# 盲玩质检（blind play QA）

对单文件 HTML 游戏产物做「能不能玩」判定，接进生成物的质检环节。判定方是一个**盲玩家**：不给源码、不给游戏上下文，只给可玩入口，用一个无头浏览器页面玩一轮，回报「能玩 / 不能玩 + 具体理由」。

## 三件设计 → 实现映射

| 设计件 | 实现 |
| --- | --- |
| **三层隔离** | ① 源码隔离：脚本只读 `dist/index.html` 一个文件，从不读 `src/`；② 上下文隔离：判定规则是游戏无关的通用规则，不注入任何游戏专有知识；③ 入口唯一化：本地 HTTP 服务只暴露 `/`（即该产物），其余路径（含 `src/`、`textures/` 等）一律 404，非 GET/HEAD 一律 405。 |
| **build digest 绑定** | 判定 JSON 记录 `digest = sha256(产物文件)`。产物一变 digest 即变；配合 `--previous 旧判定.json` 可自动报「判定作废」。 |
| **单一物理工具面** | 全部判定只经**一个**无头浏览器页面完成（一条操作通道），无第二套工具触碰产物。 |

## 「能玩」口径

四条全过才判 `playable`，任一不过即 `unplayable`：

1. `loaded` —— 页面在限定时间内完成加载；
2. `no_runtime_error` —— 观察窗口内无未捕获 JS 异常、无非资源加载的 `console error`（favicon/资源 404 这类 `Failed to load resource` 属资源加载失败，不翻判定，仅记 stderr）；
3. `render_surface` —— 存在尺寸 > 0 的 `<canvas>` 渲染面（非黑屏/未挂载）；
4. `interaction_feedback` —— 空闲画面持续推进，**或**发送一轮代表输入（点击渲染面 + 按下 `W`/`↑`/`Space`/`Enter`）后画面产生变化，即「游戏对一轮核心操作有反馈」。

> 口径说明：游戏不可知的前提下，「输入驱动的变化」无法与「空闲动画」在数学上完全隔离（60fps 动画在任意采样窗口都会变）。因此第 4 条取「空闲推进 **或** 输入后有变化」的并集——既覆盖持续渲染的游戏，也覆盖「静止直到按键」的游戏。若要更严（能玩通一局）或更松（仅能加载），调整第 4 条即可，其余逻辑不变。

## 用法

```bash
# 先构建产物（以 cf-transport-ship 为例）
cd cf-transport-ship && npm install && node build.mjs   # -> dist/index.html

# 盲玩判定（在仓库根，或任意 cwd 给定产物路径）
node qa/blindplay.mjs cf-transport-ship/dist/index.html
node qa/blindplay.mjs cf-transport-ship/dist/index.html --json              # 只输出 JSON
node qa/blindplay.mjs cf-transport-ship/dist/index.html --previous last.json # 校验旧判定是否作废
```

浏览器解析顺序：`--chromium <path>` > 环境变量 `BLINDPLAY_CHROMIUM` > playwright 自带 chromium（`npx playwright install chromium` 装）。找不到浏览器会以退出码 2 报错。

退出码：`0` 能玩 · `1` 不能玩 · `2` 工具错误（缺浏览器 / 产物不存在等）。

## 判定输出

```jsonc
{
  "artifact": "index.html",
  "digest": "sha256:0f3a…",          // 绑定这一版产物
  "verdict": "playable",             // playable | unplayable
  "checks": [ /* 4 项，逐项 pass + detail */ ],
  "reasons": [ "命中：loaded — …", "…" ],
  "duration_ms": 1842,
  "stale_from_previous": false,      // 传 --previous 且 digest 不一致时为 true
  "tool": { "name": "blindplay", "surface": "headless-chromium (single page, single file)" }
}
```

## 自测

```bash
cd qa && npm install && npm test   # node --test 跑纯逻辑单测（无浏览器依赖，CI 上不需 npm install）
```

## CI

仓库 `.github/workflows/ci.yml`（push/PR 到 `main` 触发）提供合并门取证：

- `test` job：`node --test qa/blindplay.test.mjs`（纯逻辑，无浏览器依赖）。
- `build` job：三个游戏各自 `npm ci && node build.mjs`，产物 `dist/index.html` 上传 artifact。

E2E 浏览器判定（带 playwright 的 `blindplay.e2e.test.mjs`）由测试侧 TO 负责，不在本 CI 内（软渲染重 3D 单游戏 40–90s）。

## 局限与后续

- 本脚本只判「能不能玩」的底线（加载、无错、有渲染面、有操作反馈），不判玩法质量 / 画面优劣 / 性能 / 内存泄漏。
- 「输入反馈」为并集口径，见上「口径说明」；单游戏更精确的交互验收（如「按 W 车速上升」）可在其上叠加游戏专用断言。
- 产物路径固定为构建输出 `dist/index.html`；接入流水线时由构建步产 digest，判定步只消费该产物。
