# 盲玩质检 测试计划（DO-901 / TO）

验收标准 → 用例 → 实测结果的对照表。判定逻辑实现见 `blindplay.mjs`，开发单测见 `blindplay.test.mjs`（纯逻辑），本文档与 `blindplay.e2e.test.mjs`（端到端，TO 编写，独立于开发单测）配套。

## 验收标准 → 用例映射

| 验收标准 | 用例 | 所在 |
| --- | --- | --- |
| ① 给一版产物能判「能不能玩」+ 命中/未命中理由 | 正例 anim（playable，exit 0，四检查全命中、4 条「命中：」理由）；负例 throw / nocanvas / static（unplayable，exit 1，对应检查「未命中：」理由） | `blindplay.e2e.test.mjs` A+B 组 |
| ② digest 与产物版本绑定，产物一变判定作废 | 产物追加一行注释 → digest 变 → `--previous` 报 `stale_from_previous: true` + 「判定作废」理由；产物不变 → false | `blindplay.e2e.test.mjs` C 组 |
| 三层隔离（只读产物一个文件、规则游戏无关、唯一入口） | 活边界探测：`/`、`/index.html`（含查询串）200；`/src/**`、穿越 `/../`、`/%2e%2e/`、`//src`、大小写 `/INDEX.HTML`、资产路径一律 404 | 同上 D 组 + 开发单测 |
| 单一物理工具面（只经一个无头页面） | 代码走查 + 全用例只经 CLI 单页通道 | 走查 |
| 错误路径 | 产物不存在 → exit 2；浏览器不可用 → exit 2；`--previous` 垃圾 JSON → 不崩溃 | 同上「错误路径」组 |

## 运行

```bash
node --test qa/blindplay.test.mjs        # 开发单测（纯逻辑，无需浏览器）
node --test qa/blindplay.e2e.test.mjs    # 本套件；无浏览器时浏览器用例自动 skip
BLINDPLAY_CHROMIUM=<chromium路径> node --test qa/blindplay.e2e.test.mjs
```

真实游戏产物（`cf-transport-ship` / `qq-speed` / `pelican-bike` 各自 `node build.mjs` 后）的盲跑判定为发布门人工步骤（软渲染下单个 40–110s），不进常驻套件。

## 实测基线（TO 一手取证，2027-01-01，PR #2 head `e1b8cf4`）

- 开发单测 9/9 通过；本 E2E 套件 10/10 通过（带浏览器）。
- 三个真实游戏产物均判 `playable`（exit 0，四检查全命中）；负例夹具 throw / nocanvas / static 分别命中 `no_runtime_error` / `render_surface` / `interaction_feedback` 未通过项。
- digest 绑定实测：产物变更 → `stale_from_previous: true` + 「判定作废」；未变更 → false。
- 隔离活探测：上表全部路径状态与预期一致。

## 已知问题与建议（详见 DO-901 issue 测试报告）

1. （一般）交互阶段才出现的 `console.error` 不翻转 `no_runtime_error`（补核只认 `pageerror`）：本套件 E 组用例记录现状，修复后需改断言。
2. （建议）favicon / 资源 404 的 `console.error` 若发生在快照前可能误判，机制性 flaky 风险。
3. （建议）浏览器解析顺序实现（env 优先）与 README（`--chromium` 优先）不一致。
