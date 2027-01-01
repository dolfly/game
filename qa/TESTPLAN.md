# 盲玩质检 + 根导航页 测试计划（DO-901 / TO）

验收标准 → 用例 → 实测结果的对照表。判定逻辑实现见 `blindplay.mjs`，开发单测见 `blindplay.test.mjs` / `nav.test.mjs`（纯逻辑），本文档与 `blindplay.e2e.test.mjs`、`nav.e2e.test.mjs`（端到端，TO 编写，独立于开发单测）配套。

## 验收标准 → 用例映射

| 验收标准 | 用例 | 所在 |
| --- | --- | --- |
| ① 给一版产物能判「能不能玩」+ 命中/未命中理由 | 正例 anim（playable，exit 0，四检查全命中、4 条「命中：」理由）；负例 throw / nocanvas / static（unplayable，exit 1，对应检查「未命中：」理由） | `blindplay.e2e.test.mjs` A+B 组 |
| ② digest 与产物版本绑定，产物一变判定作废 | 产物追加一行注释 → digest 变 → `--previous` 报 `stale_from_previous: true` + 「判定作废」理由；产物不变 → false | `blindplay.e2e.test.mjs` C 组 |
| 三层隔离（只读产物一个文件、规则游戏无关、唯一入口） | 活边界探测：`/`、`/index.html`（含查询串）200；`/src/**`、穿越 `/../`、`/%2e%2e/`、`//src`、大小写 `/INDEX.HTML`、资产路径一律 404；非 GET/HEAD 一律 405 | 同上 D 组 + 开发单测 |
| 单一物理工具面（只经一个无头页面） | 代码走查 + 全用例只经 CLI 单页通道 | 走查 |
| 错误路径 | 产物不存在 → exit 2；浏览器不可用 → exit 2；`--previous` 垃圾 JSON → 不崩溃 | 同上「错误路径」组 |

## 运行

```bash
node --test qa/blindplay.test.mjs        # 开发单测（纯逻辑，无需浏览器）
node --test qa/blindplay.e2e.test.mjs    # 本套件；无浏览器时浏览器用例自动 skip
BLINDPLAY_CHROMIUM=<chromium路径> node --test qa/blindplay.e2e.test.mjs
```

真实游戏产物（`cf-transport-ship` / `qq-speed` / `pelican-bike` 各自 `node build.mjs` 后）的盲跑判定为发布门人工步骤（软渲染下单个 40–110s），不进常驻套件。

## 实测基线（TO 一手取证，2027-01-01，PR #2 head `5d7cfa6`）

- 开发单测 12/12 通过（含无 `node_modules` 环境，对齐 CI test job）；本 E2E 套件 10/10 通过（带浏览器）。
- 三个真实游戏产物均判 `playable`（exit 0，四检查全命中；qq-speed 交互期 2 条资源 404 落 stderr「不翻判定」栏）；负例夹具 throw / nocanvas / static 分别命中 `no_runtime_error` / `render_surface` / `interaction_feedback` 未通过项；`late-console-error` 夹具判 `unplayable`（交互期非资源 console.error 翻判定）。
- digest 绑定实测：产物变更 → `stale_from_previous: true` + 「判定作废」；未变更 → false。
- 隔离活探测：上表全部路径状态与预期一致；`--chromium` 优先级双向实测（flag 有效 + env 无效 → 成功；flag 无效 + env 有效 → exit 2）。

## 已闭环问题（2027-01-01 `5d7cfa6` 修复，TO 复验通过）

1. ~~交互阶段才出现的 `console.error` 不翻转 `no_runtime_error`~~ → 已修：非资源 console.error 全窗口翻判定，本套件 E 组回归用例守护。
2. ~~favicon/资源 404 console.error 快照前误判风险~~ → 已修：`Failed to load resource` 类归「资源加载失败」，只记录不翻判定。
3. ~~浏览器解析顺序实现与 README 不一致~~ → 已对齐 `--chromium` 优先；~~`POST /` 返回产物~~ → 非 GET/HEAD 一律 405。

## 根导航页（2027-01-01 增量，dolfly 需求：根 `index.html` 导航三款游戏）

| 验收点 | 用例 | 所在 |
| --- | --- | --- |
| 根 `index.html` 静态导航、零外部依赖 | 外部引用扫描（href/src/http(s)/@import/script/link 全空）+ 浏览器实渲染（3 卡片、无 pageerror） | 本文件记录；开发单测 nav.test.mjs |
| 部署布局 `fnnas/game/` 下导航可达 | 镜像布局起服务：根页 200；逐一跟随卡片链接 → 各游戏页 200 且含 canvas；链接形态断言（相对路径、直达 `/index.html`、无 scheme/绝对路径） | `nav.e2e.test.mjs` |
| 浏览器点卡跳转 | 点击第一张卡 → 落到 pelican-bike 游戏页且存在 canvas | TO 实测记录（一次性脚本，未入库） |

## 遗留建议（不阻断）

- `stale_from_previous: true` 时退出码仍跟随 playable（0）：流水线消费方须读字段；或后续考虑 stale 独立退出码。
- 观察：cf-transport-ship 的 canvas 检测为 300x150（属性默认值，游戏靠 CSS 拉伸），不影响判定（>0 即过）。
- 部署提示：导航页链接为相对路径 `./<游戏>/index.html`，以 `…/game`（无尾斜杠）访问时相对解析依赖服务器重定向到 `…/game/`；发布后由 KO/PO 实测确认。
