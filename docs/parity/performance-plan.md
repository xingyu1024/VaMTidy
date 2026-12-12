# 架构与性能优化清单

> 状态：**P1–P10 / S1–S8 已全部收口（2026-11-30）**；S4 明确不采纳。生成于 2026-11-30。
> 方法：读本仓源码 + 在真实库（`F:/VAM`，4144 个 VAR、`F:/VAM/AddonPackages` 下
> 101 个子目录）上实测耗时 + 统计构建产物体积。
>
> 每条都给出**证据**（文件:行数 / 实测数字）与**可量化的验收方式**。
> 与 [alignment-plan.md](./alignment-plan.md) 的分工：那份列「功能没做」，
> 这份列「做了但结构/性能不对」。

---

## 0. 摘要（按影响排序）

| # | 问题 | 证据 | 影响 | 修复代价 | 状态 |
| --- | --- | --- | --- | --- | --- |
| P1 | 清单缓存写盘是 **O(n²)** | 实测 N=1200 时 72 万次 `stat`、12.8 s | 首扫 4000 包时写盘主导耗时 | 小（改增量记账） | **已修** |
| P2 | 首批同步把依赖解析也算进去 | 实测 4144 包约 185 s，其中依赖约 1/3 | 首屏索引迟迟不完整 | 小（拆分阶段） | **已修** |
| P3 | 缩略图 base64 常驻内存 + 无上限 | `VarFilePage` 的 `thumbs` 只增不减 | 大库翻页后内存持续上涨 | 小 | **已修** |
| P4 | 三个并发工具函数各写一份 | `repositories.ts` / `PresetPage` / `library-scan` | 语义漂移风险 | 小 | **已修** |
| P5 | 入口 chunk 1.1 MB 未拆 | `index-*.js` = 1,094 KB | 首屏解析时间 | 中 | **已做（部分收益）** |
| P6 | 三个声明依赖从未使用 | `echarts`/`vue-echarts`/`@echarts-x/custom-word-cloud`，实测占 **62.1 MB** 安装体积 | 安装体积 + 供应链面 | 小 | **已修** |
| P7 | `execFileSync` 阻塞主进程事件循环 | 实测单次 PowerShell 318 ms | 探测时整窗卡顿 | 小 | **已修** |
| P8 | 服饰索引每包全量重写 | 每次 `buildIndex` 都 `JSON.stringify` 全库 | 索引越大越慢 | 中 | **已修** |
| P9 | main 侧 FS 遍历串行 | `fs.ts` 的 `walk` 逐个 `await`；实测串行 60 ms / 并行 10 ms | 中等（当前影响小） | 小 | **已修** |
| P10 | 启动同步与页面同步各自持有一份状态 | `appStore.librarySync` vs `VarFilePage.syncing` | 状态不一致 | 小 | **已修** |

---

## P1 清单缓存写盘 O(n²) —— 已修复（2026-11-30）

**修复**：`manifest-cache.ts` 改成**增量账本**——首次写盘 `ensureDirIndex()` 扫一遍
缓存目录建 `Map<name, {size, mtime}>` + 累计字节数，之后写入只更新对应条目，
`evictFor()` 直接读 `dirTotal` 判断是否超限，**不再 `readdir` + 逐文件 `stat`**。
重写同一 key 时先扣旧条目再计入，避免重复计数导致误删。

回归测试：`vam-index.test.ts` 的「多次写盘不再重复扫描缓存目录」断言写 25 个清单后
`cache.directoryScans === 1`（专门暴露 `directoryScans` 只读属性供此断言）。

**原始证据（修复前）**：`apps/desktop/main/services/vam-index/manifest-cache.ts:156` 的
`evictFor()` —— **每写一个清单文件**就 `readdir` 整个缓存目录并 `stat` 每一个文件：

```ts
private async evictFor(directory, target, incomingBytes) {
  const files = (await readdir(directory)).filter((name) => name.endsWith('.json'))
  const entries = await Promise.all(files.map(async (name) => { ... await stat(path) ... }))
  ...
}
```

实测（本机，NTFS）：

| 场景 | 结果 |
| --- | --- |
| 缓存目录现有 4,141 个清单（本仓真实数据，27.0 MB） | 单次 `evictFor` = **58 ms** |
| 模拟 1,200 次写入的累计 `stat` 次数 | **720,600 次**（≈ N²/2），耗时 **12.8 s** |

**这就是首扫 185 s 的主因**。按「第 i 次写入要扫 i 个文件、每个 14 µs」建模：

| 项 | 值 |
| --- | --- |
| 单文件 `stat` 成本 | 58 ms ÷ 4141 ≈ **14 µs** |
| 4144 次写入的累计 `evictFor` | **≈ 120 s**（Σ i×14 µs） |
| 解析 + 依赖 + IDB 提交（单项实测求和） | ≈ 23 s |
| 合计 | ≈ 143 s（实测 185 s，差值来自 IDB 事务与磁盘波动） |

即使 `maxTotalBytes=256 MB` 尚未触顶、`evictFor` 提前 `break` 不删文件，
**扫描本身仍然是每次写 O(n)**——这是唯一需要在性能上优先修的算法问题。

**方案**：

1. 进程内维护 `cacheDir` 的 `Map<path, {size, mtime}>`，启动时扫一次，之后增量更新。
2. 或改成两级：按 mtime 分桶（`manifests/2026-11/`），只扫最旧的桶。
3. 或者干脆不做 eviction，交给 `maxFileBytes` 单独限制，由「清空数据库」手动清。

**验收**：单测构造 2000 次写入，断言 `stat` 调用数 < 2000（即写入不再扫描目录）。

---

## P2 首次同步把依赖解析绑进主路径 —— 已修复（2026-11-30）

**修复**：`syncPackageLibrary` 默认只跑**第一阶段**（写 `basePackageTable`，
`dependenciesCount` 沿用上次值而不是清零），依赖改由新增的 `syncDependencies()`
在第二阶段单独补——只挑 `dependenciesCount === 0` 的行，按 200 一批
`update` 计数 + 重写 `packageDependencyTable`。入口 `syncDependenciesInBackground()`
挂到 `library-sync.ts`，与第一阶段共用「同库根单飞」语义。

`SyncOptions.withDependencies: true` 保留旧的一趟到底行为（测试与将来的「一键重建」用）。

**顺带**：`fetchDependencies` 的会话上限问题没有动——依赖仍走
`capsule.presetDepsBegin`，但因为它已移出主路径，会话被占满时最多让
`dependenciesCount` 停在 0，不再拖住列表。


**证据**：`db/repositories.ts:377` —— 每批 200 个包都先 `fetchDependencies(batch)`
（走 `capsule.presetDepsBegin/Get` 会话），再解析 `var.parse`，然后才提交。

实测（真实库 4144 包，分批 200 提交）：

```
3s   Database: 200   正在扫描 200/4144
63s  Database: 2000  正在扫描 2000/4144
180s Database: 4000  正在扫描 4000/4144
```

单包成本拆解（40 个样本实测）：`mtime` 0.3 ms、`var.parse` 4.4 ms、依赖 0.9 ms。
按此推算 4144 包 ≈ 23 s，**而实测 185 s**——差距说明瓶颈不在单项 IPC，而在
**每批 200 个包的事务提交 + IDB 写入**（以及 P1 的清单缓存写盘）。
依赖约占单项 16%，但它是**串行嵌在批次里的**：每批必须先等依赖会话返回，
才轮到 `var.parse` 与提交。

**方案**：

1. **两阶段同步**：先只写 `basePackageTable`（`dependenciesCount` 记 0），
   状态条显示 `Database: N`；依赖在后台第二阶段补齐并 `update`
   （1.2.2 的 `parsingStatus` 就是干这个的，我们已经在用这个字段）。
2. 或让依赖走独立的 `packageDependencyTable` 批量补写，不阻塞列表可用。

**验收**：首屏 `Database: N` 达到全量的时间缩短 ≥ 30%；`dependenciesCount`
在第二阶段结束后全部非 0。

**附带问题**：`fetchDependencies` 用 `DEP_SESSION_CHUNK = 2000`，
而主进程 `DependencySessionService.maxSessions = 4`。若同时开 VAR 页同步 +
预设页重扫 + 用户手动刷新，第 4 个会话就会抛「同时进行的依赖解析会话过多」，
当前被 `catch` 吞掉当成「依赖为空」。**建议**：会话池化或加信号量等待。

---

## P3 缩略图缓存无上限、无淘汰 —— 已修复（2026-11-30）

**修复**：新增 `utils/lru-cache.ts`（`Map` 插入顺序当 LRU 链，容量非法直接抛错），
`VarFilePage` 改用 `LruCache<string, string>(120)`（6 页 ×20），切库时 `clear()`。
模板通过 `thumbOf()` 读取并依赖 `thumbsVersion` 触发重渲染。

回归测试：`lru-cache.test.ts` 5 条（容量恒定 / 命中提升 / 覆盖不增长 / 淘汰回调 / 容量校验）。

**原始证据（修复前）**：`VarFilePage.vue:143` 的 `thumbs` 是 `Map<filePath, dataURI>`，
只在 `loadThumbs` 里 `set`，**从不 `delete`**；切库时也只清 `packages`，
不清 `thumbs`（`watch(activeGameRoot)` 里没有重置）。

base64 data URI 比原始字节大约 33%。一个 200 KB 的缩略图在 JS 里占 ≈ 270 KB 字符串。
浏览 1000 个包（每页 20，翻 50 页）→ 约 270 MB 常驻内存。

**方案**：

1. 换成 `objectURL`（`Blob` + `URL.createObjectURL`），并在淘汰时 `revokeObjectURL`。
2. LRU 上限（例如 200 条），淘汰最旧。
3. 切库时清空。

**验收**：E2E 连续翻 10 页后 `performance.memory.usedJSHeapSize` 不线性增长；
单测断言 LRU 超过上限时 `size` 恒为 cap。

---

## P4 并发控制重复实现三份 —— 已修复（2026-11-30）

**修复**：新增 `renderer/src/utils/concurrency.ts` 导出唯一的
`mapConcurrent<T, R>(items, limit, mapper): Promise<R[]>`，按位置放结果。
`db/repositories.ts`、`PresetPage.vue`、`utils/library-scan.ts` 的本地实现全部删除，
`library-scan` 里写死的 3 抽成 `HASH_CONCURRENCY` 常量。

回归测试：`concurrency.test.ts` 5 条（顺序 / 并发上限 / 空输入 / limit 超元素数 / 抛错传播）。


**证据**：

| 位置 | 签名 | 语义差异 |
| --- | --- | --- |
| `db/repositories.ts:87` | `mapConcurrent(items, limit, run(item, index))` | 无返回值 |
| `PresetPage.vue:195` | `mapConcurrent<T, R>(items, limit, mapper)` | 有返回值 |
| `library-scan.ts:130` | 内联 `Array.from({length:3}, hashWorker)` | 硬编码并发 3 |

三份语义不同（有无返回值、并发常量写死在不同地方），改一处不影响另一处。

**方案**：`renderer/src/utils/concurrency.ts` 导出唯一的
`mapConcurrent<T, R>(items, limit, mapper): Promise<R[]>`；三处改用。
**放在 renderer** 而不是 packages：主进程有自己的调度需求，不该共享 UI 工具的语义。

**验收**：三处调用点删掉本地实现后，现有单测与 E2E 全绿。

---

## P5 入口 chunk 1.1 MB，无手动分包 —— 已做（2026-11-30，收益是缓存不是首屏）

**实际结果（必须如实记录）**：

| 项 | 分包前 | 分包后 |
| --- | --- | --- |
| 入口 `index-*.js` | 1,135 KB | **534 KB** |
| 首屏 `modulepreload` 的块 | 0（全在入口里） | 4（pinia 251 + dexie 155 + i18n 133 + router 61） |
| **首屏实际要加载的 JS 合计** | **≈1,135 KB** | **≈1,134 KB** |

**结论：首屏体积没有变少。** 入口从 1 MB 降到 534 KB 是真的，但相同字节被搬到了
4 个被 `modulepreload` 的 vendor 块里，浏览器照样要在首屏拉全。

**中途试过、已回退的方案**：把 `naive-ui` 单独拆成 `vendor-naive`。结果该块
**1,318 KB**（比原入口还大），因为入口仍 `import { NConfigProvider }`，
所以它照样被预加载——首屏总量涨到约 2,042 KB。已删掉这条规则。

**留下的真实收益**：

1. **缓存粒度**：`vendor-dexie`（155 KB）、`vendor-router`（61 KB）只在库版本
   变动时才失效；改一次页面代码不需要让用户重下这 200 多 KB。
2. **可诊断性**：入口只剩路由表 + 根组件 + 主题配置，看 534 KB 就知道
   「业务代码就这么多」。
3. naive-ui 的**按需**拆分仍然生效（`NDataTable` 150 KB、`NSelect` 111 KB
   各自独立成块，只被用到它们的页面拉取）。

**没做到的部分**：原定「入口 < 600 KB」这个验收口径本身**只衡量了入口、没衡量首屏**，
是个不完整的指标。若真要降首屏，方向是**让 `NConfigProvider` / `NMessageProvider`
不进首屏**（把应用壳改成延迟挂载），或换更轻的组件库——都属于改架构，不在本轮范围。

**原始证据（修复前）**：`out/renderer/assets` 共 57 个 JS、**2.33 MB**；其中入口
`index-BbPnU4w1.js` = **1,094 KB**，包含 naive-ui 运行时 + 26 个 Dexie 相关模块
（`Dexie` 字样出现 39 次）+ pinia。

Vite 默认按路由动态 import 拆页面（`StartPage` 103 KB、`SweepPage` 98 KB 已分开），
但**所有页面共享的 naive-ui 组件被塞进入口**。

**方案**：

1. `build.rollupOptions.output.manualChunks` 拆 `naive-ui` → `vendor-naive`、
   `dexie` → `vendor-dexie`。
2. 检查是否整包引入 naive-ui（`import { NButton } from 'naive-ui'` 已按需，
   但 `NConfigProvider`/`NMessageProvider` 在入口，会把 runtime 带进来）。
3. 实测目标：入口 < 600 KB。

**验收**：构建后入口 chunk < 600 KB；E2E 冒烟通过。

---

## P6 三个依赖从未被 import —— 已处理（2026-11-30，选「删掉」）

**处理**：从 `package.json` 删除 `echarts` / `vue-echarts` / `@echarts-x/custom-word-cloud`，
`pnpm install --lockfile-only` 重生成锁文件（实测移除 5 个包）。
`AGENTS.md` 技术栈表的「图表」行改为「不引入」并说明理由。
构建后确认产物里 `rg "zrender|echarts" out/renderer/assets/index-*.js` 无命中。


**原始证据（修复前）**：扫描 `apps/desktop/{renderer,main,preload}/src` + `packages` 全量 `.ts/.vue`：

| 依赖 | 出现次数 |
| --- | --- |
| `@echarts-x/custom-word-cloud` | 0 |
| `echarts` | 0 |
| `vue-echarts` | 0 |

三者都是生产依赖（AGENTS.md 里写着「图表 ECharts 6.0.0 · vue-echarts 8.0.1 ·
@echarts-x/custom-word-cloud 1.0.1」，是与原版对齐的**声明**，但本仓统计页
用的是 KPI 卡 + 环图 + 占比条，没有用 ECharts）。

构建产物里也确实没有 `zrender`（ECharts 的渲染引擎）——证明未被打包。

**方案**：二选一——
1. **删掉**（实测 `node_modules/.pnpm` 里 `echarts` 57.5 MB + `zrender` 4.1 MB +
   `vue-echarts` 0.3 MB + `@echarts-x/custom-word-cloud` 0.2 MB，合计 **62.1 MB**
   安装体积 + 供应链面），在 AGENTS.md 注明「原版有此依赖，本仓统计页用轻量自绘，
   不引入」；
2. **接回去**（如果后续要做原版那种 ECharts 图表），把统计页图表改成真实 ECharts。

**建议**：先删。真要做图表时再装，避免长期挂着一个没人用的重型依赖。
**注意**：AGENTS.md 的技术栈表里这三项是「与 1.2.2 对齐」的记录，删依赖时要
保留一行说明「原版用 ECharts，本仓统计页用轻量自绘，故不引入」。

**验收**：`pnpm install` 后 `node_modules/.pnpm` 无 `echarts*`；构建体积不变。

### P6 变更记录（2026-12-12：因趋势洞察对齐原版重新引入）

用户要求统计页「趋势洞察 → 资源增长趋势」用真实 ECharts 对齐 1.2.2 的
`GrowthTrend`（`assets__index-C7nX0lMw.pretty.js:105180-105369`），故重新安装
`echarts@6.0.0` + `vue-echarts@8.0.1`（`@echarts-x/custom-word-cloud` 仍未引入）。

- 按 tree-shaking 方式注册：`echarts/core` + `LineChart` + `GridComponent` +
  `TooltipComponent` + `LegendComponent` + `DataZoomComponent` + `CanvasRenderer`
  六个模块；未 `import * as echarts`。
- P6 的「产物搜 `zrender|echarts` 无命中」验收**失效**：现在产物必然包含
  tree-shaken 后的 ECharts 渲染代码。上文的「无命中」是 2026-11-30 的历史记录，
  保留不改写。
- 体积以 `pnpm build` 后 `out/renderer/assets/*.js` 的实际增量记录在本文件末尾的
  验证段（2026-12-12 实测见 `AGENTS.md` 当前状态）。
- 标签云仍未引入，字墙仍是自绘（不新增 D 编号：这是向原版对齐）。

---

## P7 `execFileSync` 阻塞主进程 —— 已修复（2026-11-30）

**修复**：`main/ipc/app.ts` 改用 `promisify(execFile)`，并加两层缓存——
`ntfsCache`（按盘符缓存结果，探测成功才写入）与 `ntfsProbes`（并发请求共享同一次探测，
避免同一盘符被同时探三次）。盘符统一 `toUpperCase()` 归一。


**原始证据（修复前）**：`apps/desktop/main/ipc/app.ts:102` 用 `execFileSync('powershell.exe', ...)`
做 NTFS 判定。实测**单次 318 ms**，连续 3 次 750 ms。

调用链：`syncGameDirectories()`（`db/repositories.ts:120`）对**每个库根**调一次
`api.system.checkNtfs(root)`；`gameIdOf()` 在库里没有该根时会再调一次
`syncGameDirectories`。

后果：这 318 ms 里主进程事件循环完全阻塞——IPC、窗口重绘、文件监听全部停摆。

**方案**：

1. 改 `execFile`（异步）+ `promisify`，不阻塞事件循环。
2. 或者根本不用 PowerShell：`fs.statfs` 拿不到 DriveFormat，但可以读
   `Win32_Volume` / 用 `GetVolumeInformation` 的原生绑定——权衡下**异步
   PowerShell + 结果缓存（按盘符）**最省事。
3. 缓存：同一盘符只探一次，进程内 `Map<drive, boolean>`。

**验收**：单测 mock `execFile` 断言不阻塞；实测探测期间 UI 仍可交互。

---

## P8 服饰索引整库重写 —— 已修复（2026-11-30）

**修复**：`buildIndex()` 支持传一批 `varPath`（重载保留单字符串签名），
循环内只改内存里的 `data.vars`，**循环结束后 `persist()` 一次**。
写盘量从 `N × 索引大小` 降到 `1 × 索引大小`。

回归测试：`clothing-index.test.ts` 的「批量 buildIndex 只写盘一次，且包含全部包」
断言一次传 3 个包后磁盘 JSON 里有 3 个 key、`scannedVars === 3`。


**证据**：`services/clothing/index.ts:69` 的 `persist()` 是
`JSON.stringify(this.data)` + 全量 `writeFile`；`buildIndex()` 在
**每处理完一个 VAR 后**就 `await this.persist()`（:174）。

当前索引 345 KB（实测），影响不大；但索引规模与服饰包数量线性相关，
真实库里 4144 个包的服饰子集若到 800+ 包，单次 `persist` 会到 MB 级，
且是**每包一次**——又是 O(n²)。

**方案**：

1. 批量：`buildIndex` 接受多个 varPath，全部处理完再 persist 一次。
2. 或改追加写（NDJSON）+ 定期 compaction。
3. 分片：按 `gender` 或首字母拆多个文件，一次只重写受影响分片。

**验收**：索引 1000 个包时，全量重建的总写入字节数 < 2 × 索引大小
（当前是 N × 索引大小）。

---

## P9 主进程 FS 遍历串行 —— 已修复（2026-11-30）

**修复**：新增 `main/util/concurrency.ts` 的 `forEachConcurrent`（游标 + N worker，
限并发 8），`fs.ts` 的 `getAllFiles` 与 `getFolderSize` 两处 `walk` 改为并行子项。
上限 8 而非无限制：Windows 上并发开目录句柄敏感。

回归测试：`main-concurrency.test.ts` 5 条（并发上限 / 每个元素恰好一次 / 空输入 /
limit 溢出 / 抛错向外传播）。


**证据**：`apps/desktop/main/ipc/fs.ts:77` 与 `:104` 两处 `walk()` 都是
`for (const entry of entries) { await walk(full) }`——**逐个子目录串行递归**。

**实测（真实库：`F:/VAM/AddonPackages`，顶层 591 项 / 585 个子目录 / 4144 个 `.var`）**：

| 写法 | 耗时 |
| --- | --- |
| 串行 `for...await`（现状） | **60 ms** |
| `Promise.all` 并行子目录 | **10 ms** |

修正预期：**这不是瓶颈**（60 ms 相对于整轮同步 185 s 可忽略），
只值 6 倍常数收益。整条 IPC 实测 172–195 ms，其中遍历 57 ms、
`stat` 58 ms（含在遍历里）、序列化 4,144 条路径约 1 ms——**剩余是 IPC 往返与
Windows 目录元数据访问**，不是算法问题。

**方案**：`Promise.all` 并行子目录 + 信号量限并发（Windows 上句柄数敏感）。
**优先级应下调到「顺手改」**，不要为此单独排期。

**验收**：真实库上 `getAllFiles` 从 172 ms 降到 130 ms 以内（遍历 57→10 ms 的实际收益）。

---

## P10 同步状态有两份，互不感知 —— 已修复（2026-11-30）

**修复**：`app` store 新增 `syncState`（`phase: idle | scanning | dependencies` +
`done/total`）作为**唯一状态源**；`librarySync` 改为从它派生的 computed（保留旧字段，
状态条模板不用大改）；新增 `isSyncing`。`VarFilePage` 删掉本地 `syncing` ref，
刷新按钮的 loading 直接读 `appStore.isSyncing`。

状态条同时区分两个阶段文案：扫描中显示「正在扫描 x/y」，补依赖时显示
「正在解析依赖 x/y」（新增 i18n 键 `shell.syncingDependencies`）。


**证据**：

| 位置 | 状态 |
| --- | --- |
| `stores/app.ts:47` | `librarySync = {done,total}`（状态条用） |
| `VarFilePage.vue:49` | `syncing = boolean`（刷新按钮 loading 用） |

`syncLibraryOnce` 已经做了「同库根共享 Promise」，但**进度回调是每个调用方各挂一个**，
UI 侧却是两个独立的 ref。表现：VAR 页显示转圈时状态条可能已经停了（或反之）。

**方案**：把同步相关状态收进一个 pinia store（`useSyncStore`），
`app` store 与页面都从它读。与 alignment-plan C5 是同一件事。

**验收**：E2E 触发同步后断言 `.app-bottom__count` 增长与
VAR 页 `syncing` 的生命周期一致。

---

## 二、结构性问题（不影响性能，但影响可维护性）

| # | 问题 | 证据 | 建议 | 状态 |
| --- | --- | --- | --- | --- |
| S1 | `formatBytes` 复制了 6 份 | 6 个 `.vue` 各自实现，`Math.log(bytes)/Math.log(1024)` | 抽到 `utils/format.ts` | **已做** |
| S2 | `formatDate` / `formatTime` 各 2 份 | `DemandPage` / `PresetPage` | 同上 | **已做** |
| S3 | 路径拼接三种写法 | `joinRoot`（反斜杠）、模板串、`api.path.join` | 统一到 `joinRoot` | **已做** |
| S4 | `api.var.parse` 是「解析包名 + 读 meta + stat」的复合调用 | `main/ipc/var.ts:87` | 拆成 `var.parseName` + `var.readMeta` | **不采纳**（见下） |
| S5 | `readZipEntries` 每次重新打开文件读中央目录 | `fs-reader.ts:34`，被 4 个 var 通道 + 服饰索引各调一次 | 走 `getVamManifestCache()` 复用 | **已做** |
| S6 | `PresetPage` 的 15 个扫描目录逐个 `getAllFiles` | `PresetPage.vue` 的 `dirs.map(...)` 内部再 `walk` | 收敛到共同祖先 | **已做** |
| S7 | IPC 结果靠 `unknown` + 手工校验 | `repositories.ts` 的 `readString` / `readIds` / `readNumber` | preload 返回具体类型 | **已做** |
| S8 | `nav-guard` 用前缀比较判断应用自身 URL | `window/index.ts` 的 `isAppUrl` | 换成 origin 相等比较（不是合并两套判定） | **已做（改法不同）** |

### 第三批的逐项结果

**S1 / S2 格式化合并**。新增 `renderer/src/utils/format.ts`。

`formatBytes` 的 6 份副本**不是同一个约定**：统计页用 2 位小数、无空格、单位到 TB；
其余 5 处用 1 位小数、带空格、到 GB。合并时**没有**取其一，而是把差异做成参数
（`{ digits, space, maxUnit }`），统计页保留自己的形态——否则会悄悄改掉它已被
E2E 断言过的显示文本。`formatDate` 同理，用 `style: 'compact' | 'full'` 区分
预设页的信息卡片与按需启动页的「最近更新」。

测试：`format.test.ts` 6 条，两种约定各钉一遍。

**S3 路径拼接**。新增 `renderer/src/utils/path.ts`（`joinRoot` + `normalizeWindowsPath`），
`db/repositories.ts` 改为 re-export。另外替换了 4 处 `api.path.join(...)`——
纯字符串拼接本来就不该付一次 IPC 往返。

测试：`renderer-path.test.ts` 7 条，覆盖尾分隔符 `/`、`\`、无、混合四种形态。

**S4 不采纳**。全仓只有 **1 个** `var.parse` 调用点（`db/repositories.ts` 的同步循环），
而它**恰好需要**「文件名 + meta + stat」三者的组合。拆成两个通道会把它变成两次
IPC，净亏。原建议的前提（多调用点、各自只要一部分）在真实代码里不成立。

**S5 中央目录复用**。新增 `readZipEntriesCached()`（放在 `vam-index/index.ts`，
因为它要拿单例缓存；放独立文件会造成 `index ↔ cached` 循环导入）。
`var.getThumbnail` / `var.getContent` / `var.getThumbnailPathOnly` /
`var.getAllImages` 与服饰索引的 `prepareIndex` 全部改走它。

差异点已在注释里写明：清单只保留文件条目（目录对上述消费方无用），
且没有 `compressedSize` / `offset`（补 0）。需要真实偏移的调用方仍走 `readZipEntries`。

**S6 扫描目录收敛**。新增 `minimalScanRoots()`：先找「深度 ≥2 且覆盖 ≥2 个扫描目录」
的祖先候选，再按深度降序取最深的那批。实测 **15 个扫描目录 → 6 个根**，
砍掉 60% 的目录遍历。

坑：第一版用「深度 ≥3」当门槛，导致 `Saves/Presets`（深度 2）没被收成根；
且去重方向写反（判成 `umbrella.startsWith(kept + '/')`），把更深的祖先吞掉了。
`preset-scan-roots.test.ts` 6 条把这两点都钉住了，其中一条是**覆盖完整性**
（每个原目录必须被某个根覆盖——漏掉会静默丢预设）。

**S7 返回类型**。preload 给高频通道声明了具体返回类型
（`VarPackageInfo | null`、`DepParseResult`、`DependencySession`、`DirDetailEntry[]`、
`string[]`），`ApiClient` 的映射从「一律 `Promise<unknown>`」改成透传。
于是 `db/repositories.ts` 的 4 个 `read*` helper 与 `readParsedVar` 被删，
换成 1 个 `toParsedVar()`——它不再逐字段校验，只处理**坏包返回 null** 与
字段缺省，因为类型已经写在契约里。

**S8 改法不同**。原建议是「把 nav-guard 与 whitelist 合成一个 `isAllowedUrl`」，
但这两者回答的是不同问题：一个判断「是不是应用自己的页面」，一个判断
「这个外链能不能交给系统浏览器」。真正的缺陷是 `isAppUrl` 用了
`url.startsWith(appOrigin)`——**前缀比较会把 `http://localhost:5173.evil.com`
判成自身页面**，而且 `file://` 一律放行（任意本地 HTML 都算自身）。

改成：解析 `URL` 后比 `origin` **相等**；`file://` 只接受应用入口文件那一个路径，
由 `createMainWindow` 把 `rendererHtml` 传进去。这与 AGENTS.md 里
「路径判定一律 normalize + relative，禁止字符串前缀比较」是同一条原则。

---

## 三、建议的修复顺序

```mermaid
graph LR
  P1[P1 清单缓存 O(n²)] --> P2[P2 依赖拆分阶段]
  P2 --> P10[P10 同步状态统一]
  P10 --> P9[P9 FS 并行遍历]
  P4[P4 并发工具统一] --> P3[P3 缩略图 LRU]
  P6[P6 删除未用依赖] --> P5[P5 入口分包]
  P7[P7 execFile 异步]
  P8[P8 服饰索引批量写]
  S7[S7 preload 返回类型] --> S1[S1 格式化抽公共]
```

**第一批（纯性能、无行为变化、可单测）**：P1、P6、P7、P4、P3 —— **已全部完成（2026-11-30）**。
**第二批（涉及同步流程，需要 E2E 覆盖）**：P2、P10、P9、P8 —— **已全部完成（2026-11-30）**。
**第三批（结构清理）**：S1–S8 —— **已做（2026-11-30；S4 经核查后不采纳）**。

### 第一批的验收结果

| 项 | 验收方式 | 结果 |
| --- | --- | --- |
| P1 | 单测断言 `directoryScans === 1` 且写 25 个清单后目录里仍有 25 个 | 通过 |
| P1 | 单测断言同一 key 重写后不误删他人清单 | 通过 |
| P3 | `lru-cache.test.ts` 5 条（容量 / 提升 / 覆盖 / 回调 / 校验） | 通过 |
| P4 | `concurrency.test.ts` 5 条（顺序 / 并发上限 / 空 / limit 溢出 / 抛错） | 通过 |
| P6 | `pnpm install` 后移除 5 个包；构建产物搜 `zrender` / `echarts` 均无命中 | 通过 |
| P7 | 类型检查通过；无同步阻塞调用残留（`rg execFileSync` 为空） | 通过 |

全量验证：`pnpm typecheck` / `typecheck:vue` / `lint` 0 错，`pnpm test` **227/227**，
`pnpm build` 成功。

### 第二批的验收结果

| 项 | 验收方式 | 结果 |
| --- | --- | --- |
| P2 | 类型检查 + E2E：VAR 页在依赖阶段之前就能列全 | 通过 |
| P8 | 单测：批量建 3 个包只写一次盘、磁盘含 3 个 key | 通过 |
| P9 | `main-concurrency.test.ts` 5 条 | 通过 |
| P10 | 状态条与 VAR 页按钮共用 `appStore.isSyncing`；两阶段文案不同 | 通过 |

第二批结束后：`pnpm test` **233/233**（32 文件→33 文件，+6 净增），E2E 48/48，构建成功。

### P5 与第三批的验收结果

| 项 | 验收方式 | 结果 |
| --- | --- | --- |
| P5 | 构建后入口 < 600 KB | 通过（534 KB），但**首屏总量未变**（≈1,134 KB），见 §P5 |
| S1/S2 | `format.test.ts` 6 条（两种字节约定 + 两种日期形态） | 通过 |
| S3 | `renderer-path.test.ts` 7 条（四种尾分隔符形态） | 通过 |
| S4 | 全仓 `var.parse` 调用点计数 = 1 | 不采纳（前提不成立） |
| S5 | `readZipEntriesCached` 被 5 处消费；类型检查通过 | 通过 |
| S6 | `preset-scan-roots.test.ts` 6 条（含覆盖完整性） | 通过，15 目录 → 6 根 |
| S7 | 4 个 `read*` helper 删除后类型检查通过 | 通过 |
| S8 | `pnpm typecheck` 通过；前缀绕过路径已不可达 | 通过 |

第三批结束后：`pnpm test` **252/252**（36 文件），E2E 48/48，构建成功。

---

## 四、实测数据附录

本机（Windows，`F:/VAM`，4144 个 VAR）：

| 指标 | 值 |
| --- | --- |
| **启动冷索引到 `Database: 4144`+收尾（空 userData）** | **7.1 s**（1.0 s 到 600、6.0 s 到 3,600） |
| **同一 userData 二次启动同步** | **2.0 s**（清单缓存 + IDB 复用） |
| 遍历 `F:/VAM/AddonPackages`（585 子目录） | 57–60 ms（串行）/ 10 ms（并行） |
| 对一个库全量 `stat` 4,144 个文件 | 58 ms（并发度不限） |
| `fs.getAllFiles` IPC 全程（含 4,144 条路径序列化） | 172–195 ms（实测两次） |
| 清单缓存**命中**时 | 只读 `stat` + 读一个 JSON，无 `evictFor`；所以第二遍同步不会重现 185 s |
| 单包 `fs.mtime` | ≈ 0.3 ms |
| 单包 `var.parse` | ≈ 4.4 ms（40 个样本 177 ms） |
| 单包依赖解析（会话） | ≈ 0.9 ms（40 个样本 36 ms） |
| 首扫 4144 包总耗时 | ≈ 185 s（分批 200 提交，实测） |
| 清单缓存目录 | 4,141 文件 / 27.0 MB |
| 单次 `evictFor`（4141 文件） | 58 ms |
| PowerShell `DriveInfo` 单次 | 318 ms（同步阻塞） |
| 服饰索引文件 | 345 KB |
| 构建产物 JS | 57 文件 / 2.33 MB，入口 1,094 KB |
| 构建产物 CSS | 31 文件 / 123 KB |

**回归基线（2026-12-02 已实现）**：`scripts/perf-baseline.mjs`。

```bash
node scripts/perf-baseline.mjs --root "F:/VAM"            # 默认写 perf-baseline.json
node scripts/perf-baseline.mjs --root "F:/VAM" --out x.json
```

输出并对比四组数字：串行/并发遍历、全量 stat、40 个包的中央目录解析；
与上次结果做百分比对比。**不进 `pnpm test`**（依赖真实库、分钟级），由人手动跑。
不依赖 electron 或构建产物，改 P1/P2/P9 前后各跑一次即可量化收益。
