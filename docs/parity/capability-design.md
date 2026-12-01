# 付费能力自研设计（预设依赖 / 差异 / 自动选择 / 变形 / 服饰索引）

> 状态：**P0–P8 已实现**（P0–P3 2026-11-24；P4 2026-11-29；P5 自动选择、P6 变形分析、
> P7 服饰 `.vam` 2026-11-30；P8 标签 `.prefs` 旁车 2026-12-01）。
>
> 已落地：纯函数 ZIP 中央目录解析与 `EntryReader`、VAR 清单内存/磁盘缓存、
> ZIP 句柄池、`off/full/fallback` 依赖解析、会话与三态设置、预设页真实扫描、
> VAR 差异对比（单组 + 批量 + 清理页对比弹窗，D-21/D-22）、自动选择（P5）、
> 变形分析（P6）、服饰 `.vam` 索引与「原文」抽屉（P7）、用户标签 `.prefs`
> 旁车读写（P8）。
> 直接预设文件支持 `.vap/.json/.vaj/.clothingplugins`；依赖文本上限 8 MB，
> ZIP64 中央目录暂不支持，见 `deviations.md` D-15。
>
> 依据：`docs/parity/membership-paywall.md` §4.5 / §4.6 记录的输入输出契约，
> 以及本仓已有骨架（`packages/vam-formats`、`main/ipc/var.ts`、`main/services/access`）。
>
> 方法边界（沿用取证结论）：全部实现均**独立编写**，不获取/解密/反编译原版
> WASM 胶囊；只对齐「同样的输入 → 同样的输出语义」。

---

## 0. 一页纸摘要

| 项 | 结论 |
| --- | --- |
| 实现共性 | 5 项能力**全部**是「读 ZIP 元数据/文本 → 纯函数计算 → 结构化结果」，零网络、零原生依赖 |
| 分层原则 | 解析进 `vam-formats`（零 electron）；编排进 `main/services`；IPC 只做形状转换 |
| 首做项 | 预设依赖解析（原版本就免费且规则已知），可立刻落地 |
| 最大风险 | 变形分析的边界判定与服饰 `.vam` 的异常写法，**必须样本对拍** |
| 性能上限 | 单次批量 ≤ 500 组；ZIP 句柄池 ≤ 8；索引分页 200 条/页 |
| 新增通道 | **0 条**。复用既有 `capsule.*` / `clothing.*` / `var.*` / `settings.*` |
| 需要修的契约债 | `dependencies.preciseMode: boolean` → 三态 `off/full/fallback`（见 §7） |

---

## 1. 共同底座

五项能力共享同一套「取数 → 计算 → 缓存」骨架，先把它抽出来，避免五套重复实现。

### 1.1 三层分层

```
packages/vam-formats/src/         纯函数，零 electron、零 IO 之外的副作用
  zip/central-dir.ts              中央目录解析（已有雏形在 main/ipc/var.ts，需下沉）
  zip/entry-reader.ts             单条目读取接口（由 main 注入实现）
  deps/extract.ts                 包名抽取规则（纯字符串处理）
  deps/normalize.ts               版本归一 / 去重 / 排序
  diff/entry-diff.ts              两侧条目集合 diff
  autoselect/rank.ts              组内择优（纯函数，输入已结构化）
  morph/classify.ts               变形特征判定
  clothing/index-build.ts         .vam JSON → 索引记录

apps/desktop/main/services/       编排：并发、缓存、进度、取消
  vam-index/                      VAR 清单缓存（path/size/mtime → entries）
  deps/                           依赖解析服务（含 progress 推送）
  diff/                           VAR 差异服务
  autoselect/                     自动选择服务
  morph/                          变形分析服务
  clothing/                       服饰索引服务 + 分页缓存

apps/desktop/main/ipc/            只有 handle() + 入参校验 + 形状映射
```

**硬约束**：`vam-formats` 不得 `import 'electron'` / `node:fs`。
需要读文件时由调用方传入 `EntryReader` 接口：

```ts
export interface EntryReader {
  /** 列出条目（name / size / crc / isDir） */
  list(): Promise<ZipEntryInfo[]>
  /** 读单条目原始字节 */
  read(name: string): Promise<Buffer>
  /** 读单条目 UTF-8 文本，超过 maxBytes 抛错 */
  readText(name: string, maxBytes: number): Promise<string>
  close(): Promise<void>
}
```

这样纯逻辑可以在 Vitest 里用内存假对象跑，不需要真实 VAR 文件。

### 1.2 VAR 清单缓存（所有能力的共同输入）

差异对比、自动选择、依赖解析、变形分析都只需要「条目名 + size + crc」，
不需要解压内容。所以先做一层清单缓存：

```ts
interface VarManifest {
  filePath: string
  fileSize: number
  fileMtimeMs: number
  entries: { path: string; size: number; crc: number }[]  // 已剔除目录
  builtAt: number
}
```

缓存键：`sha256(filePath)`；失效条件：`fileSize` 或 `fileMtimeMs` 变化。
存储：**不落 electron-store**（条目数量级可达数万，会把 config.json 撑爆）。
落 `userData/cache/manifests/<hash>.json`，单文件上限 8 MB，超过则不缓存
（该 VAR 条目异常多，直接现算）。总容量上限 256 MB，LRU 淘汰。

读取进度：单次 `readZipEntries` 是 O(条目数)，万级条目约几十毫秒；
批量扫描时按 `downloadConcurrency`（默认 3）串行分组，避免打开过多句柄。

### 1.3 ZIP 句柄池

现有 `main/ipc/var.ts` 每次都 `new StreamZip.async(...)` 再 `close()`，
批量场景会反复打开同一文件。设计一个池：

```ts
interface ZipPool {
  acquire(path: string): Promise<EntryReader>   // 引用计数
  release(reader: EntryReader): void
}
```

- 上限 8 个同时打开的句柄（可配）。
- 同一路径共享同一 reader（引用计数），并发读同包不重复打开。
- `release` 计数归零后延迟 2s 关闭，避免扫描时反复开关。
- 池满时排队，不抛错；`AbortSignal` 可中断排队。

### 1.4 已核实的依赖能力（写码前的可行性确认）

| 假设 | 核实结果 |
| --- | --- |
| `node-stream-zip` 能拿到 CRC32 | **能**。`ZipEntry.crc` 在类型声明里存在（`node_stream_zip.d.ts`），差异对比可直接用，无需自己解 EOCD 拿 CRC |
| 中央目录可自解析 | 能。`main/ipc/var.ts` 已有可用实现（EOCD → 中央目录），只是要下沉 |
| 版本与基线一致 | **不一致**：`package.json` 声明 `^1.15.0`，实际装的是 **1.16.0**（AGENTS.md 基线写 1.15.0）。不影响本设计（API 未变），但若要严格对齐基线需改锁文件 |

> 第二个问题不在本轮范围，但记录在此，避免后续误以为实际依赖是 1.15.0。
> 若决定对齐，单独一轮改 `pnpm-lock`，不要混在能力实现里。

---

## 2. 预设依赖解析（首做）

### 2.1 为什么先做

原版 `getDependencies` 的三条路径全部在明文里，且**默认模式（fallback）本身就是免费的**。
规则已完整抄录在 `membership-paywall.md` §4.6，属于「照着语义重写」。

### 2.2 三种模式（对齐 1.2.2 语义）

| 模式 | 输入 | 行为 | 用途 |
| --- | --- | --- | --- |
| `off` | 仅 meta.json | 没读到依赖就返回 `[]` | 最快，接受漏报 |
| `fallback` | meta.json 优先 | meta 有 `dependencies` 就用正则；否则退到 `full` | **默认** |
| `full` | 解包全文 | 扫 meta 的 dependencies 段 + 所有 `.json/.vap/.vaj/.clothingplugins` | 最准，最慢 |

### 2.3 抽取规则（两套，都要实现）

**A. 文本正则（沿用原版语义，自己写实现）**

```
1. 定位 '"dependencies"'，从该处截到文本末尾（找不到则整段）
2. 全局匹配 /[^"\r\n/]+?\.[^"\r\n/]+?\.(\d+|latest|min\d+)/g
3. 剔除「按 . 分段后每段都是纯数字」的伪匹配（如 1.2.3）
4. 去重（保持首次出现顺序）
```

**B. 结构化扫描（full 模式）**

```
1. meta.json 若含 "dependencies"：取该键到 "customOptions" 之间的片段
   （没有 customOptions 则到末尾），交给规则 A
2. 其余 .json/.vap/.vaj/.clothingplugins 条目逐个读文本，用
   /"([^"\r\n]+?\.[^"\r\n]+?\.(\d+|latest|min\d+)):(\/[^"\r\n]*)"/gi
   捕获，并排除：
     - 含 self:/ 的写法
     - 值形如 :true / :false 的布尔项
     - 同一行出现 ≥2 个 ":/"（说明是多层路径而非包引用）
     - 名字段本身含冒号
3. 受 `StreamZip` 非线程安全约束，当前实现按清单顺序逐条读取；不同包之间并发，
   同一包的不同扫描模式也串行（见 §2.7）。
```

**C. 统一后处理**

```
1. dropRedundantVersions：
   同一包名（去掉最后一段版本）若同时存在 latest 或 minN 与具体数字版本，
   丢弃具体数字版本，只留 latest/minN
2. 排除自身：与当前 VAR 文件名（去 .var、去末段版本）相同的项
3. 空白归一后再比较一次（原版有 \s+ 去除逻辑）
4. 按 localeCompare(sensitivity: 'base') 排序
```

### 2.4 结果形状

```ts
interface DepParseResult {
  /** 依赖的包标识（creator.name.version 或 creator.name.latest） */
  dependencies: string[]
  /** 实际使用的模式，便于 UI 显示 */
  mode: 'off' | 'full' | 'fallback'
  /** 是否用了 meta 快路径 */
  viaMeta: boolean
  /** full 模式下扫描过的条目数 */
  scannedEntries: number
  /** 读失败但被跳过的条目（不阻断整体） */
  skipped: { path: string; reason: string }[]
}
```

`skipped` 是新增的：原版静默 `console.error` 后继续，但 UI 无法解释
「为什么少了某个依赖」。这里显式返回，让页面能提示「N 个条目读取失败」。

### 2.5 通道映射

既有 `capsule.presetDeps.begin / get / end` 保持签名，语义从「胶囊会话」
改为「解析会话」：

- `begin(paths[])` → `{ sessionId, total, mode }`
- `get(sessionId, path)` → `DepParseResult`（逐条拉取，便于进度条）
- `end(sessionId)` → `{ ok: true }`

会话内存态：`Map<sessionId, { paths: Set<string>; createdAt: number }>`；
30 分钟无活动自动回收。**不再有 ops 配额**（那是胶囊的商业约束，
本地实现没有理由限制用户），但保留「目标必须在本次 begin 的集合内」的校验，
防止渲染层拿 sessionId 越界读任意路径。

### 2.6 结果缓存与失效

同一 VAR 反复解析（例如用户改完标签回列表）不应重复解包。缓存键：

```
sha256( filePath + '\n' + fileSize + '\n' + fileMtimeMs + '\n' + mode )
```

当前实现以规范化路径、`size`、`mtimeMs`、`mode` 拼接作为内存键；Windows 下
路径比较不区分大小写。语义与上面的复合键一致，不额外做一次 SHA-256。

- 内存 LRU，上限 **2 000 条**；条目只存 `dependencies` 与统计字段，
  不存原始文本。
- 文件 `mtime` 或 `size` 变 → 自动 miss，无需显式失效。
- 切换 `mode` → 键不同，天然不串味（`off` 的空结果不会污染 `full`）。
- **不落盘**：依赖结果很小但变化频繁，落盘收益低且要处理脏数据。

### 2.7 会话与并发总约束（本节适用于全部五项）

| 约束 | 值 | 理由 |
| --- | --- | --- |
| 同时活跃会话数 | ≤ 4 | 每个会话持有一个路径集合，防内存泄漏 |
| 单会话路径数 | ≤ 50 000 | 与原版同量级 |
| 空转回收 | 30 min | 用户切页忘关时不常驻 |
| 单包并发读 | 1（同包串行） | `StreamZip` 非线程安全 |
| 跨包并发 | 3（可配） | 对齐下载并发默认值 |
| 取消 | `AbortSignal` | 用户点「停止」要能立刻停，不留半写状态 |

取消语义：已完成的条目保留在缓存里（它们是对的），未开始的直接放弃，
不产生部分结果对象。

---

## 3. VAR 差异对比

### 3.1 纯函数

```ts
type DiffStatus = 'added' | 'removed' | 'modified'

interface EntryKey { path: string; size: number; crc: number }

function diffEntries(a: EntryKey[], b: EntryKey[]): {
  unchanged: number
  added: { path: string; sizeB: number; crcB: number }[]
  removed: { path: string; sizeA: number; crcA: number }[]
  modified: { path: string; sizeA: number; sizeB: number; crcA: number; crcB: number }[]
}
```

规则（与原版 ABI 表达的一致）：

```
按 path 建两表
  只在 A → removed
  只在 B → added
  都在且 (sizeA !== sizeB || crcA !== crcB) → modified
  都在且 size/crc 全等 → unchanged 计数 +1
三类结果各自按 path localeCompare 排序
```

### 3.2 关键取舍：不要按「解压后内容」比

原版只比 `size + crc`（ZIP 中央目录自带 CRC32），**不解压**。
这决定了性能量级：两个 2 GB 的 VAR 对比只需要读中央目录。
本仓沿用该策略，并在结果里明确 `crc` 来源，避免被误解为「文件哈希」。

若要更强的等价判定（例如同 size 同 crc 但实际内容被换），那是 CRC32
碰撞问题，概率约 2⁻³²，原版也接受。**不引入解压对比**，否则批量对比不可用。

### 3.3 批量

`capsule.varDiffEntriesBatch` 接收 `[pathA, pathB][]`：

- 上限 500 组（与原版一致）。
- 逐组建清单 → 计算；组间并发 3。
- 单组失败不整体失败，返回 `{ error }` 占位（原版也是这样）。

### 3.4 进度

批量时通过既有推送 `push.download.progressIndex` 派发组序号不合适
（语义是下载）。设计上加一条**复用现有** `push.download.message` 传
`{ scope: 'varDiff', done, total }`，避免新增推送通道触发契约计数变更。
若后续认为污染下载语义，再单独评估新增推送（需同步 `PUSH_COUNT`）。

---

## 4. 自动选择

### 4.1 输入语义（来自 ABI）

每组是一批「互相重复」的文件，需要挑一个保留、其余删除。每个候选带 5 个信号：

| 信号 | 来源 | 语义 |
| --- | --- | --- |
| `saveMatched` | 路径是否在某保存目录下 | 命中保存目录 → 倾向保留 |
| `deletePriority` | 在删除目录列表中的序号 | 越小越该删；不在列表 = 65535（不删） |
| `sizePreference` | 全局设置 | `none` / `largest` / `smallest` |
| `pathSortRank` | 全部候选路径字典序名次 | 稳定 tie-break |
| `includeConflict` | 全局开关 | 是否处理 `conflict` 类型组 |

### 4.2 决策顺序（本项目定义，需与用户确认）

原版只给了信号，没给权重。我们要定一个**可解释**的顺序，而不是黑箱打分：

```
1. 组类型 == conflict 且 !includeConflict → 整组跳过（不选不删）
2. 候选集裁剪（按优先级）：
   a. 若组内存在 saveMatched 的候选 → 只保留这些
   b. 若存在 deletePriority === 65535（不在删除目录）的候选 → 只保留这些
   c. 若以上都为空集 → 用全组
3. 容量偏好（作用于裁剪后的候选集）：
   largest  → 保留 size 最大
   smallest → 保留 size 最小
   none     → 跳过
4. tie-break：size 相同或 none 时，取 pathSortRank 最小（字典序更前）
5. 仍并列 → 不可能：pathSortRank 由「全部候选路径去重后排序」生成，
   每条路径一个唯一名次（同一路径不会在组内出现两次）
```

关键修正：**裁剪与容量是两步，不是并列条件**。若把「删除目录优先」
与「sizePreference」写成同级打分，`largest` 会选出体积最大但在删除目录里的
文件，与用户「优先保留不在待删目录的」直觉相反。所以先裁剪再选容量。

`none` 且裁剪后仍多选时，用 `pathSortRank` 兜底——保证每组**必有一个**结果，
不会出现「自动选择跑完还剩 3 个重复」。

返回：`{ selected: string[] }`（每组一个绝对路径）。

**为什么不用加权评分**：加权分需要解释「为什么删这个留那个」，
用户点「自动选择」后必须能看懂理由。顺序规则可以用一句话复述。
代价是表达力弱于评分，但原版也没有暴露权重，等价性无法验证，
所以选可解释性。

### 4.3 安全约束

- 只返回**被选中保留**的路径，绝不返回「待删除」列表——删除动作由渲染层
  已有的清理流程执行，`capsule.autoSelect` 不碰文件系统。
- 返回前校验每个路径都在输入集合内（防止越界，原版也这么做）。
- 组数 ≤ 10 000、总项数 ≤ 100 000（原版同量级）。

---

## 5. 变形分析

### 5.1 判定输入

只有两样东西：**ZIP 条目名** + **meta.json 文本**。不读 `.vmi`/`.vmb` 内容。

### 5.2 输出语义

```ts
interface MorphSummary {
  morphCount: number          // 变形条目数
  preloadMorphs: boolean      // meta 声明预加载
  isMorphOnly: boolean        // 整包是否只有变形、无其他资源
}

interface MorphItem {
  name: string        // 变形名（去扩展名）
  relPath: string     // 包内相对路径
  gender: 'female' | 'male' | 'other'
  size: number
}
```

### 5.3 判定规则（本项目定义）

```
路径前缀（大小写不敏感，统一 toLowerCase 后判断）
  custom/atom/person/morphs/female/**  → gender = female
  custom/atom/person/morphs/male/**    → gender = male
  其他含 /morphs/                       → other
  都不含                                → 不计入变形项

morphCount（按「一对记一」规则）
  以 .vmi 为主键计数：
    有 .vmi → 计 1（配对的 .vmb 不再计）
    只有 .vmb → 计 1
    都没有 → 0
  说明：成对时只算一次，单边也认，避免「只有 vmb 的包显示 0 个变形」

preloadMorphs
  仅当 meta.json 里该字段明确为 true 时为 true。
  字段缺失、为 false、为字符串数组等一律 false。
  （不推断「场景引用了该变形」，因为那需要反查 Saves/，代价高且易错）

isMorphOnly
  所有非目录条目都落在 morphs 范围内，
  且不存在 custom/clothing、custom/hair、saves/scene 等资源目录
```

**已按保守假设定死、但仍需样本验证的 4 点**：

| # | 本文采用的假设 | 若样本证伪，改哪里 |
| --- | --- | --- |
| 1 | `.vmi` 优先、单 `.vmb` 也计 1 | 只改 `morphCount` 的计数函数 |
| 2 | `preloadMorphs` 只认 `=== true` | 只改 `preloadMorphs` 的取值判断 |
| 3 | 路径判断统一小写比较 | 只改路径归一函数 |
| 4 | 含 morphology 之外资源即 `isMorphOnly = false` | 只改 `isMorphOnly` 的白名单 |

设计上把这 4 处**各自收在一个小函数里**，就是为了让样本对拍后的修正
只影响一处、不动结构。探测脚本（`probe/morph`，不入仓）输出的是
「每个 VAR 的条目分布 + meta 关键字段」，再用人眼确认哪些假设要改。

> 为什么不直接照原版：原版把这些判定放在加密 WASM 里，看不到规则；
> 本文的假设是**从 VaM 公开目录约定 + ABI 字段名反推**的，必须实测收口。

### 5.4 通道映射

`capsule.morph.begin / analyze / list / end` 语义保留：

- `begin(paths[])` → `{ sessionId }`
- `analyze(sessionId, varPath)` → `MorphSummary`
- `list(sessionId, varPath)` → `MorphItem[]`
- `end(sessionId)` → `{ ok: true }`

---

## 6. 服饰索引

> **实施状态（2026-12-01）**：C-1 已把索引粒度从「服饰物品目录」升级为
> **一份 `.vam` 一条**（无 `.vam` 的目录回退目录粒度），读取包内 JSON 的
> `uid` / `itemType` / `displayName` / `tags`；变体按 `<vam 主干>_<变体名>` 归属，
> 变体缩略图与浏览器由 C-2 接通。跨包同 `uid` **只检测不合并**（C-3），
> 与「原版按 uid 聚合」仍然不同（D-25 / D-33）。分页 / 搜索 / 性别筛选 /
> 缩略图 / 标签旁车均已可用；缓存通道的简化见 D-34。

### 6.1 输入输出

输入：条目路径清单 + 每个 `.vam` 的 JSON 文本。
输出：一条记录含 `vamFilePath / name / uid / displayName / creatorName /
tags / gender / files{vam,vaj,vab,jpg} / variants[]`。

### 6.2 索引构建规则

```
1. 遍历条目，挑出 .vam（大小写不敏感）
2. 读每个 .vam 的 JSON；解析失败 → 记 skipped，不中断
3. 聚合：以 uid 为主键（无 uid 时退化为 vamFilePath）
4. 变体：.vam 内嵌 variants[] 或同目录同名 .vap 归入主项
5. tags：字符串数组，去重、trim、忽略空串
6. gender：Female/Male 显式字段，否则按衣服路径猜（不确定则 Unknown）
7. 缩略图：同目录同名 .jpg > 条目内 _thumb.jpg > 第一条图片
```

> 规则 3 是原版行为。本仓因一个目录可含多份 `.vam`（实测最多 69 份），
> 改为以 `varPath + internalPath` 为条目主键，`uid` 只用于跨包重复检测
> （D-25、D-33）。

### 6.3 缓存与分页

原版缓存上限 **64 MB**、有 `prepareIndex / getCacheMeta / getCachePage /
updateCacheItem` 一套分页接口。

**先解决一处语义冲突**：契约里已有 `ClothingItem`（`VarPackageInfo` 同级），
它的粒度是「**一件服饰**」（`internalPath` + `category` + `builtinTags`）；
而胶囊输出的是「**一个 .vam 聚合项**」（含 `uid`/`displayName`/`variants[]`）。
两者不是同一层，不能互相替代：

| 类型 | 粒度 | 用途 |
| --- | --- | --- |
| 既有 `ClothingItem` | 单件服饰（包内路径） | 列表展示、打标签 |
| 新增 `ClothingIndexItem` | 单个 `.vam`（含变体） | 索引构建、分页、变体树 |

`ClothingIndexItem.variants[]` 的每一项在展示层展开成 `ClothingItem`
（`internalPath` 取 `vapFilePath`）。**不改既有 `ClothingItem` 形状**，
避免波及已实现的列表与标签通道。

```ts
interface ClothingIndexItem {
  vamFilePath: string
  name: string
  uid: string
  displayName: string
  creatorName: string
  tags: string[]
  gender: 'Female' | 'Male' | 'Unknown'
  files: { vam: string; vaj?: string; vab?: string; jpg?: string }
  variants: { name: string; vapFilePath: string; thumbnailPath?: string }[]
}
```

分页接口设计：

```ts
interface ClothingCachePayload {
  schemaVersion: 1
  scannedAt: number
  items: ClothingIndexItem[]
}

getCachePage({ offset, limit })  // limit 默认 200，上限 500
getCacheMeta()                   // { total, scannedAt, userTags[], otherTags[] }
```

实现版本已升至 **schema 3**（C-2 增加变体 `thumbnailPath`；C-5/C-6 增加 `sizeBytes` / `textureOnly`）；
schema 1 读取时保留条目与用户标签、强制重建，见 `clothing-and-usage-design.md` §9。

存储位置：`userData/clothing-index.json`，**不入 electron-store**
（64 MB 级数据会拖垮 config.json 的读写）。写入用「临时文件 + rename」
保证原子性；读取时校验 `schemaVersion` 与 JSON 可解析，失败则丢弃重建。

本仓实现（D-34）：

- `prepareIndex / getCacheMeta / getCachePage` 为真实现；分页在内存中对已加载索引
  切片，`getCachePage` 支持关键词 / 标签 / 性别 / 纯贴图过滤，页大小上限 100。
- `updateCacheItem` 只把用户标签写回单条并落盘（`ClothingIndexService.updateTags`）；
  页面当前走 `clothing.saveUserTags`，不调该通道。
- `getCache` 恒 `null`，`setCache` / `unloadCache` 恒 `true`：渲染层只调
  `prepareIndex / getCacheMeta / getCachePage`，这三个通道保留契约形状，
  不作为可依赖的持久化 API。
- 持久化是单个 JSON 文件 `userData/clothing-index.json`（schema 3），
  不做 64 MB 分级缓存或内存卸载；写入用临时文件 + rename，`clearCache` 删文件。

### 6.4 用户标签写入（P8，已实现）

**取证纠正（2026-12-01）**：1.2.2 的 `saveUserTags(gameRootPath, vamFilePath,
userTags, replaceBuiltInTags)` **不写回 `.vam`**。它把虚拟 `.vam` 路径换成同名
`.prefs`，落在 `<gameRoot>/Custom/Clothing/...` 下；VAR 内的服饰也一样，**不改
VAR 包体**。实测旁车格式：

```json
{ "replaceBuiltInTags": "false", "userTags": "bdsm" }
```

`readClothingPrefs` 在建索引/扫散装服饰时读取旁车；`replaceBuiltInTags` 为 true
时内置标签不参与筛选。空标签且不替换内置标签时删除旁车（与原版一致）。

安全实现：

1. `resolveClothingPrefsPath` 只接受 `Custom/Clothing` 下的**相对 `.vam` 路径**；
   绝对路径、盘符、UNC、`..` 越界一律拒绝。
2. IPC 再要求库根来自 `getGameRoots()`；多库根时按 VAR 实际所在根定位。
3. 写入用同目录临时文件 + `rename`，失败不截断旧旁车；没有改包，不需要
   `.vam` 备份/回滚，也没有 ZIP 重打包风险。
4. 索引里的 `userTags` / `replaceBuiltInTags` 同步更新并落盘；重建索引仍从
   `.prefs` 读回。

> 本仓签名按索引身份扩展为
> `saveUserTags(gameRootPath, varPath, internalPath, userTags, replaceBuiltInTags)`，
> 由索引把 `varPath+internalPath` 解析到 `.vam`；不改变原版旁车文件语义。

---

## 7. 已修复的契约债

### 7.1 依赖扫描模式：boolean → 三态（已实现）

原状：

```ts
// packages/contracts/src/store-keys.ts
preciseDependenciesMode: 'dependencies.preciseMode'   // boolean
// 设置页：NSwitch 开关
```

1.2.2 实际是三态 `off | full | fallback`，且 `true` 会被归一成 `full`、
其他值归一成 `fallback`。三态 vs 二态**行为不等价**：
`off` 意味着「读不到就返回空」，boolean 表达不了。

设计变更（**需先改契约再过测试**）：

```ts
export const DEPENDENCY_SCAN_MODE = ['off', 'full', 'fallback'] as const
export type DependencyScanMode = (typeof DEPENDENCY_SCAN_MODE)[number]

// store key 保持不变，类型改为 string，默认 'fallback'
dependenciesPreciseMode: 'dependencies.preciseMode'
```

迁移：读到 `true` → `full`，`false` → `fallback`（与原版 `normalizeDependencyScanMode`
一致），无需改键名，避免用户设置丢失。

UI：`NSwitch` → `NSelect`（三选项），文案沿用现有 i18n 键并补 `off` 一项。

### 7.2 `settings.setPreciseDependenciesMode`（已实现）

原状：

```ts
handle(CHANNEL.settingsSetPreciseDependenciesMode, () => true)
```

只返回 `true`，**既不写 store，也不通知任何服务**。而设置页
（`pages/more/SettingPage.vue:52`）走的是 `api.store.set('dependencies.preciseMode', …)`，
也就是说这条通道目前没人调用、调用了也没效果。

当前实现：handler 校验三态后写 store；设置页统一调用该通道。依赖会话在
`begin` 时读取最新模式，不需要额外的服务通知或写入钩子。

### 7.3 `capsule.*` 通道语义要写进注释

这些通道名带「capsule」，但本仓实现是本地算法。建议在
`packages/contracts/src/channels.ts` 该组上方补注释：

```
// 原版 vambox 1.2.2 通过服务端下发加密 WASM 胶囊执行这些能力。
// 本仓为独立本地实现，通道名保留以维持 UI 契约稳定；
// 不存在任何解密、验签或服务端交互。见 docs/parity/membership-paywall.md §4.5。
```

避免后来者误以为要接胶囊服务。

---

## 8. 测试策略

### 8.1 纯函数单测（不需要真实文件）

| 模块 | 用例要点 |
| --- | --- |
| `deps/extract` | 含 `latest` / `min30` / 多点包名 / 伪匹配 `1.2.3` / `self:/` / 布尔值 / 多层路径 |
| `deps/normalize` | latest 与数字版本共存时丢数字；排除自身包名；大小写与空白归一；排序稳定 |
| `diff/entry-diff` | 只有 added / 只有 removed / 同 size 不同 crc → modified / 全等 → unchanged / 空集 |
| `autoselect/rank` | 单 saveMatched / 多 saveMatched / 全无 saveMatched / deletePriority 分层 / largest / smallest / tie-break / conflict 跳过 |
| `morph/classify` | 女/男/未知路径；`.vmi` 单边；isMorphOnly 正反例 |
| `clothing/index-build` | 无 uid 退化键；variants 挂载；tags 去重；缩略图优先级 |

全部用内存 `EntryReader` 假实现，纳入 `pnpm test` 的 unit project。

### 8.2 样本对拍（关键）

单测只能保证「符合我写的规则」，不能保证「符合原版」。所以需要一层
**观测脚本**（不入仓，放仓外 `probe/`）：

```
1. 从本机 VaM 库抽样：每个能力 20~30 个 VAR（含边界：无 meta、坏 zip、
   缺 uid、单 .vmi、多语言 tags）
2. 对每个样本记录本仓输出 与 原版输出（原版侧只记录 UI 呈现的结果，
   不导出胶囊）
3. 差异用「字段级 diff」表格列出，逐条判断是「我们的 bug」还是
   「原版边界特殊行为」
```

约定：**原版结果只作参照，不是真理**。遇到原版明显 bug（例如把合法
包名判成依赖）记录到 `docs/parity/deviations.md`，不自愿复刻。

### 8.3 性能基线（写进测试断言）

| 场景 | 目标 | 算法依据 |
| --- | --- | --- |
| 单 VAR 读中央目录（1 万条目） | < 150 ms | 顺序读约 0.5 MB 中央目录 + 解析 |
| 500 组差异对比（每组 1 千条目，**全部命中清单缓存**） | < 30 s | 1000 个 manifest 读盘 + 50 万条 map 查找 |
| 500 组差异对比（**全部未命中**，需现场读 ZIP） | 不设硬目标，按 1000 × 150 ms ÷ 句柄池并发估算 | 首次扫描必然慢，UI 须有进度 |
| 单 VAR 依赖解析（full 模式，含 200 个 json） | < 3 s | 200 次解压读 + 正则 |
| 服饰索引 500 个 VAR | < 60 s | 只读 `.vam` 文本，不读图片 |
| 清单缓存命中 | < 5 ms | 内存命中，不读盘 |

> 这两行差异要写清：**缓存命中与未命中不是一个量级**。承诺 30 s 的前提是
> 二次对比（用户改完清理策略再跑一次），首次对比不做秒级承诺，
> 只保证有进度、可取消。避免把「首次全量扫描」当性能回归。

---

## 9. 实施顺序（每步「测试先行」）

| 序 | 内容 | 前置 | 风险 |
| --- | --- | --- | --- |
| P0 | ZIP 中央目录下沉到 `vam-formats` + `EntryReader` 接口 + 内存假实现 | 无 | 低 |
| P1 | 清单缓存 + 句柄池（含 LRU 与上限） | P0 | 低 |
| P2 | 依赖解析三模式 + 单测 | P1 | **低**（规则已知） |
| P3 | 三态配置契约变更 + 设置页 `NSelect` | 无 | 低（需同步测试） |
| P4 | VAR 差异对比 + 批量 + 单测 | P1 | 低 |
| P5 | 自动选择 + 单测 | P1 | 中（策略需用户确认） |
| P6 | 变形分析：先写「只观测」探测，跑样本定规则，再实现 | P1 | **高** |
| P7 | 服饰索引（只读）：构建 + 分页 + 缓存落盘 | P1 | 中 |
| P8 | 服饰标签 `.prefs` 旁车 + 原子写（不改包体） | P7 | 低 |

P2/P4 可以在同一轮完成；P6 必须先做样本探测，不要直接照本设计写死规则。

---

## 10. 明确不做

| 不做 | 理由 |
| --- | --- |
| 还原胶囊的加密/验签/配额 | 合规边界；本地实现无商业约束，无理由保留 ops 上限 |
| 解压对比 VAR 内容 | 性能不可接受，原版也用 CRC32 |
| 把索引塞进 electron-store | 64 MB 级数据会拖垮 config.json |
| 自动删除文件 | `autoSelect` 只给保留项，删除仍走既有清理流程 |
| 猜测变形/服饰边界规则后写死 | 先探测后实现，见 §5.3 |
| 新增 IPC 通道 | 现基线 182 条（2026-12-01，含 `classify.apply`、`clothing.getInsights` 与 `clothing.getVariants`）；无关通道仍不新增 |

---

## 11. 待用户决策

| # | 问题 | 默认建议 |
| --- | --- | --- |
| Q1 | 自动选择的决策顺序（§4.2：先按保存/删除目录裁剪，再比容量，最后按路径序兜底）是否接受 | 接受；可解释性优先 |
| Q2 | 依赖扫描三态改造是否同意动契约与设置页 | 同意；否则 `off` 语义无法表达 |
| Q3 | 服饰标签写回是否要做 | 原版只写 `.prefs` 旁车，不改包体；做（P8 已落地） |
| Q4 | 批量进度复用 `push.download.message` 还是新增推送 | 复用；避免改 `PUSH_COUNT` |

**决策结果（2026-12-01）**：Q1/Q2 已采纳并落地（P5/P3）；Q4 选择复用
`push.download.message`（P4/B6）；Q3 经只读取证确认无包体写入风险，P8 已落地。

四项都不阻塞 P0/P1/P2：底座与依赖解析可以先做，等 Q1/Q2 定了再做 P3/P5。
Q3 已转为 P8 实现；Q4 只在做批量进度时需要答。

---

## 12. 本轮产出与下一步

**已产出**（仅文档，零代码改动）：

- 本文档：分层、契约、数据模型、缓存与预算、测试策略、实施顺序、待决策项。
- `membership-paywall.md`：付费功能清单与四层判定（上一轮）。
- 两处交叉引用：`deviations.md` D-03、`AGENTS.md` 文档索引。

**下一步（等确认后）**：从 P0 开始，按「先写测试再实现」推进；
第一个可交付节点是 P0+P1+P2 —— 依赖解析在默认 `fallback` 模式下能给出
与 1.2.2 同语义的结果，并且有单测覆盖边界。

**配套设计**：这五项能力在界面上的落点、状态与视觉规范见
[`ui-ux-design.md`](./ui-ux-design.md)（§5 逐页布局）。能力实现与
UI 可以并行：能力侧先出服务层函数，UI 侧先按空态/加载态搭壳。

**本轮未做**：没有修改任何 `.ts` / `.vue` / 契约文件，没有新增通道，
没有改 `pnpm-lock`。

**后续实施更新（2026-11-25）**：清理页已交付独立的重复包闭环——递归扫描、
最新版本默认保留、手动切换、SHA-256 相同/冲突分类、取消、包名保留复核与
逐项安全删除；统计页复用同一扫描结果展示基础聚合。该闭环**不等于 P5 自动选择**，
§4 的保存/删除目录裁剪和体积偏好已随 A5 落地（2026-11-30）。差异口径见 `deviations.md`
D-18/D-19，下一批可从 P4 VAR 差异或 P5 完整自动选择继续。

**P4 实施更新（2026-11-29）**：VAR 差异对比已落地——

- `vam-formats/src/diff/entry-diff.ts`：纯函数集合 diff（§3.1 规则 +
  单侧 50000 条上限 + 重复 path 末条为准），12 条单测。
- `main/services/diff/`：单组与批量编排；清单缓存取数、组间并发 3、
  单组失败 `{ error }` 占位（含清单读取失败，比原版更稳健）、进度回调、
  AbortSignal 取消，11 条单测。
- IPC：`capsule.varDiffEntries / varDiffEntriesBatch` 接线；批量进度复用
  `push.download.message`（`{ scope: 'varDiff', done, total }`）；
  preload 暴露 `api.capsule.varDiffEntries*`。通道数不变（182/17）。
- UI：清理页组行「对比」按钮 → `VarDiffModal`（A/B 换选、交换、
  状态筛选、打包差异提示），3 条 E2E（真实 ZIP 字节链路）。
- 刻意差异登记为 D-21（批量稳健性 + 进度推送）与 D-22（入口交互）。
- 批量结果的 UI 消费已由 B6 补齐（2026-11-30，`BatchDiffPanel`）；
  IPC 批量取消通道已于 2026-12-01 接通（`capsule.varDiffEntriesBatchCancel`，D-21）。
  P8 标签旁车已于 2026-12-01 落地；服饰 C-2…C-7 已于 2026-12-01 落地。
