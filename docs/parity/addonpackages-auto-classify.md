# AddonPackages 自动分类 —— 可行性与设计

> 状态：**设计与建议，不含代码改动**。实测日 2026-11-30。
> **实施状态（2026-12-01）**：设计与 Q1–Q6 决策已完成，**K-1…K-7 全部落地**（见 §9）。
> 取证：解包本机真实库 `F:/VAM` 的 4,140 个 VAR（路径总量 26 万条目 / 16.4 MB），
> 用 `ilspycmd` 反编译 `VaM_Data/Managed/Assembly-CSharp.dll` 核对 VaM 的扫描与注册逻辑，
> 并用用户自建的 `_Meta/index.csv`（3,764 行人工标注）对拍分类规则。
>
> 配套：[clothing-and-usage-design.md](./clothing-and-usage-design.md)（服饰域）、
> [alignment-plan.md](./alignment-plan.md) A4（清理页标签）、
> `deviations.md` D-25（服饰索引粒度）。

---

## 0. 结论先行

**可以，而且风险很低。** 三条实测证据：

1. VaM 用 `Directory.GetDirectories/GetFiles(packageFolder, "*.var", SearchOption.AllDirectories)`
   递归扫描 `AddonPackages` —— **任意深度的子目录都会被扫到**。
   证据：`MVR.FileManagement/FileManager.cs:420-421`。
2. 包身份只由**文件名**推导：`packagePathToUid()` 先 `Regex.Replace(input, ".*/", "")`
   剥掉全部路径，再按 `.` 拆成 `creator.name.version`。
   证据：同文件 `156-171`。**同一文件放在任何目录下 uid 都不变。**
3. 收藏/隐藏标记按 **package uid** 索引，不是按路径：
   `flagBasePath = "AddonPackagesFilePrefs/" + vp.Uid + "/…"`。
   证据：`VarFileEntry.cs:26-28`、`VarDirectoryEntry.cs:70`。**移动文件不丢状态。**

因此「按类型分到子目录」对 VaM 是**完全透明**的：不改变 uid、不改变扫描结果、不改变收藏。

**但自动分类有两个真实风险**，必须设计对冲：

| 风险 | 实测依据 | 对冲 |
| --- | --- | --- |
| **分类会判错** | 用真实库对拍人工标注，高置信区间的精确率：服装 94.8%、资产 89.9%、插件 89.8%、头发 82.9%、外观 78.0%、变形 100%（样本仅 85 个）。**场景/音效几乎无法判定**（见 §2.4） | 默认只移动置信度 ≥0.8 的包；判不准的**留在原地** |
| **移动是写操作** | 4,140 个文件 / 207.0 GB；默认阈值下方案要动 **2,715 个 / 162.2 GB** | 只走 `fs.moveFiles`（可中断 + 跨卷回退 + 逐条失败上报），先出方案再执行 |

**落地形态（已定）：**

1. **布局两套并列，用户自己选**（§1）：类型优先 / 作者优先，切换即重算方案；
2. **只分析不移动**，用户确认后才执行（§7 Q2）；
3. 低置信度的包**留在原地**，不猜（§7 Q3）；
4. 移动记录落 `AddonPackages/_VaMTidy/categories.json`，支持**一键撤销**（§7 Q5）；
5. 顺带把 157 个作者目录名与 creator 不一致的包修正到位（§7 Q6）。

---

## 1. 目标目录布局（两套并列，由用户在页面上选）

两种布局**实现成本相同、功能等价**，不做「主推/备选」之分：页面上是一个单选组，
切换后立即重新生成方案（纯函数，不落盘、不改文件），选中哪个就用哪个。
初始选中 `类型优先`，仅因为它是多数人第一次整理时更直观的那个。

### 1.1 方案 A：类型优先

```
AddonPackages/
├── Clothing/      <Creator>/<Creator.Name.Version.var>
├── Hair/          <Creator>/...
├── Morphs/        <Creator>/...
├── Appearance/    <Creator>/...
├── Scenes/        <Creator>/...
├── Assets/        <Creator>/...
├── Sounds/        <Creator>/...
├── Plugins/       <Creator>/...
└── _VaMTidy/      categories.json  ← 自己的元数据，不干扰 VaM
```

适合：按用途找东西（「我要找那件衣服」）、按类型整体备份或迁移、按类型统计占用。
代价：想找「某个作者的全部作品」要跨 8 个目录。

### 1.2 方案 B：作者优先

```
AddonPackages/
├── Eros/
│   ├── Clothing/  Eros.Monika.1.var
│   ├── Hair/      ...
│   └── Scenes/    ...
├── VL_13/
│   └── ...
└── _VaMTidy/      categories.json
```

适合：按作者管理（订阅/追更某个作者）、迁移「某个作者的全部作品」、与现有
585 个作者目录的习惯一致。
代价：找某一类要遍历所有作者目录。

### 1.3 两套方案共同的约束

- 作者名一律从**文件名**取，不从现有目录取（见 §1.4）；
- `_VaMTidy/` 放在 `AddonPackages` 根下，两种布局都不变——前缀下划线排序时沉底，
  且实测 585 个作者目录里 **0 个以 `_` 开头**，不会重名；
- 切换布局产生的是**一整套新方案**，不是增量补丁：A→B 或 B→A 都按方案重算，
  已整理过的包不会因为切换而残留半套结构；
- 两种布局下文件名都不变，所以「同一文件两两不重名」（实测 0 例）保证不发生覆盖。

### 1.4 作者名从文件名取，不从现有目录取

实测 **4,140 个包里有 157 个**所在目录与文件名的 creator 段不一致：

```
abc_tits/abc tits.2B_sex1.1.var        ← 目录 abc_tits，creator "abc tits"
```

如果按目录名重建，这种错误结构会被沉淀下去。`parseVarFileName()` 已有的
`creator` 字段是唯一可靠来源。目录名净化规则：Windows 非法字符
`< > : " / \ | ? *` 与控制字符 → `_`，去掉尾部点与空格；空结果回退 `_`。

**命名冲突**：实测 4,140 个文件名**两两不重名**（同名不同目录 = 0），
所以落到同一分类目录下不会有文件名冲突。

---

## 2. 分类规则（可复现）

### 2.1 信号来源：包内条目路径

`meta.json` **不可用作分类依据**，这是实测结论：

| 候选信号 | 实测结果 |
| --- | --- |
| `meta.json` 里的 `type` 字段 | 抽样 200 个包，**0 个**有这个字段 |
| `meta.json` 的 `contentList` | 60/60 个包都有，但大量是 `["Custom","Saves"]` 这种顶层词，不区分内容 |
| **包内条目路径** | 唯一可靠：`Custom/Clothing/**​.vam` 就是服饰，`Custom/Atom/Person/Morphs/**​.vmi` 就是变形 |

条目路径已由 `var.getContent`（`var.getContent` → `readZipEntries`）现成可取，
**不需要新增 IPC 通道，不需要解压**。整库枚举实测 2.7 秒（4,140 包 / 26 万条目）。

### 2.2 信号表

| 信号 | 判定条件（路径，小写 + 正斜杠归一） | 说明 |
| --- | --- | --- |
| `clothItem` | `custom/clothing/**` 且 `.vam` | 服饰物品定义 |
| `hairItem` | `custom/hair/**` 且 `.vam` | 头发物品定义 |
| `morphFile` | 任意位置 `.vmi` / `.vmb` | 变形指纹 |
| `morphUnderMorphs` | `custom/atom/person/morphs/**` | 变形目录 |
| `appearPreset` | `custom/atom/person/{appearance,skin}/**` 且 `.vap` | 外观/皮肤预设 |
| `scene` | `saves/scene/**` 且 `.json`；`saves/person/**`；`custom/subscene/**` | 场景 |
| `asset` | `custom/assets/**`；任意 `.assetbundle` | 资产 |
| `sound` | `custom/{sounds,audio}/**` | 音效 |
| `script` | `custom/scripts/**` 且 `.{cs,dll}` | 插件 |

### 2.3 判定顺序与置信度

按此顺序，命中即停（顺序本身就是优先级）：

| # | 条件 | 分类 | 置信度 |
| --- | --- | --- | --- |
| 1 | `clothItem > 0` | 服装 | ≥2 件 → **1.00**，否则 0.85 |
| 2 | `hairItem > 0` | 头发 | ≥2 件 → **1.00**，否则 0.85 |
| 3 | `asset > scene × 2` | 资产 | ≥3 → **1.00**，否则 0.90 |
| 4 | `script>0` 且 `scene=sound=asset=0` | 插件 | **0.90** |
| 5 | `appearPreset>0` 且 `scene=0` | 外观 | **0.90** |
| 6 | `sound>0` 且 `scene=0` 且 `morph=0` | 音效 | **0.90** |
| 7 | `morph>0` 且 `scene=0` 且 `sound=0` | 变形 | **0.85** |
| 8 | `scene > 0` | 场景 | 0.70 |
| 9 | 其余（`morph`/`sound`/`script` 残留） | 对应类 | 0.60–0.80，**低于默认阈值** |
| — | 无任何信号（**103 个包 / 7.0 GB**） | **不分类** | 0 |

**为什么场景只有 0.70**：实测 599 个被标注为「场景」的包**全部**含 `Saves/scene`，
但同时 49% 含变形目录、42% 含脚本、42% 含音效、29% 含资产——
场景包是**内容合集的垃圾桶**。把它放在最后并压到 0.7，正好让它落在默认阈值之下
（不移动），实测覆盖 1,318 个包 / 37.6 GB。

**变形为什么要求「无场景且无音效」**：357 个被标注为「变形」的包里 356 个有 morph 目录，
但其中 **66% 同时带场景**（作者附带展示场景）；反过来 316 个被标注为「音效」的包
**100% 带场景、34% 带 morph 目录**（演示场景用的表情）。
只用 `morph ≥ scene × N` 会误判——实测该条会放进 326 个包，**只有 46% 是真变形**：
`AlpacaLaps.Raging` 这类动画包是 `scene=1 / morph=10`，倍数再大也判成变形。
收窄到「完全没有场景和音效」后，能对上的 85 个样本全部判对（100%），代价是变形类只捞到 93 个包。
这正是「拿不准就别动」的取舍：**宁可漏，不可错**。

### 2.4 实测精确率（对拍 `_Meta/index.csv` 3,763 行人工标注）

只统计置信度 ≥0.8 且能被 `_Meta/index.csv` 对上的样本，共 **2,452 个**：

| 分类 | 预测数 | 精确率 | 主要误判 |
| --- | --- | --- | --- |
| 服装 | 1,392 | **94.8%** | 场景 18、音效 15 |
| 资产 | 286 | **89.9%** | 插件 22、场景 10 |
| 插件 | 205 | **89.8%** | 变形 21 |
| 头发 | 433 | **82.9%** | 场景 24、资产 20 |
| 外观 | 50 | **78.0%** | 变形 11 |
| 变形 | 85 | **100%** | —（样本小，见 §2.3） |
| 音效 | 1 | 100% | — |
| 场景 | 0 | — | 全部落在阈值下（按设计） |

整体一致率（含低置信度、全部 3,762 行）**74.4%**。

**必须如实说明**：78%–95% 的精确率意味着**每移动 10 个包大约错 1 个**。
错移动不会损坏文件（只是换个目录），但会让用户困惑。所以：

- 出错代价低（可移回、VaM 不受影响、收藏不丢）；
- 但**默认阈值必须存在**，且 UI 要能一键「全部移回原位」。

---

## 3. 会移动多少（真实库实测，与布局选择无关）

按默认 `minConfidence = 0.8`：

| 分类 | 包数 | 占盘 |
| --- | --- | --- |
| 服装 Clothing | **1,432** | **112.6 GB** |
| 资产 Assets | **322** | 27.6 GB |
| 头发 Hair | **445** | 14.3 GB |
| 外观 Appearance | **50** | 5.6 GB |
| 变形 Morphs | **93** | 1.2 GB |
| 插件 Plugins | **372** | 0.9 GB |
| 音效 Sounds | **1** | <0.1 GB |
| **合计移动** | **2,715** | **162.2 GB** |
| **保持不动** | **1,425** | 44.8 GB |

占比：移动 **66%** 的包、**78%** 的体积；不动 **34%** 的包、22% 的体积。

不动的 1,425 个包的构成：

| 原因 | 包数 | 占盘 |
| --- | --- | --- |
| 判为场景（置信度只有 0.70，低于阈值） | **1,318** | 37.6 GB |
| 完全无信号（未分类） | **103** | 7.0 GB |
| 中央目录读不出 | **3** | 0.1 GB |
| 变形但置信度不足 | 1 | <0.1 GB |

**关键结论**：默认阈值下**三分之一的包（44.8 GB）不会被动**，其中 93% 是「场景」——
这恰恰是最容易判错的一类，符合「拿不准就别动」的原则。但按体积看，
**78% 的数据会被移动**（服装一类就 112.6 GB），所以这不是小操作。

---

## 4. 安全设计

### 4.1 移动前

| 检查 | 实现方式 |
| --- | --- |
| 目标在库根内 | 既有 `assertInsideAny(getGameRoots(), …)`（`path-guard.ts`） |
| 磁盘余量 | 跨卷移动会变成「复制 + 删源」，峰值需要目标盘 2× 该类体积（服装一类 112.6 GB）；同盘 `rename` 瞬时完成、零额外空间 |
| 目标已存在 | 实测无重名，但仍需 `fs.checkPathExist` 复核，冲突则跳过并上报 |
| VaM 正在运行 | 运行中 VaM 持有 zip 句柄；实测它以 `FileShare.ReadWrite \| FileShare.Delete` 打开（`VarPackage.cs:473`），**允许移动**，但为稳妥起见建议移动前提示关闭 VaM |
| 源文件被占用 | `moveFileAbortable` 只在 `EXDEV` 时回退；`EPERM/EBUSY` 直接报错，不静默留副本 |

### 4.2 移动中

复用既有 `fs.moveFiles`：
- 可中断（`AbortController` 真正传进 I/O）；
- 跨卷 `EXDEV` 回退「复制 + 删源」；
- 返回 `{done, skipped, aborted, failed[]}`，**逐条失败原因**，UI 必须展示。

### 4.3 移动后对账

写 `AddonPackages/_VaMTidy/categories.json`，记录每次移动：

```json
{ "version": 1, "appliedAt": 1774000000000, "moves": [
  { "from": "F:/VAM/AddonPackages/Eros/Eros.Monika.1.var",
    "to":   "F:/VAM/AddonPackages/Clothing/Eros/Eros.Monika.1.var",
    "category": "clothing", "confidence": 1, "sizeBytes": 980418560 }
] }
```

用途：
1. **一键撤销**（按 `to → from` 反向移动）；
2. 下次分析把已在目标位置的包记为 `already-sorted`，不再出现在待移动清单里；
3. 用户可看「上次整理了哪些」；
4. 记录当时的 `layout`，撤销时按原布局反算——避免用户切换布局后撤销算错路径。

台账同时记布局：

```json
{ "version": 1, "layout": "categoryFirst", "appliedAt": 1774000000000, "moves": [ … ] }
```

`layout` 取值 `categoryFirst`（方案 A）/ `authorFirst`（方案 B）。

### 4.4 不可逆点

**没有**。VAR 是单个文件，移动只改路径；uid / 收藏 / 隐藏 / 依赖全部与路径无关
（§0 三条证据）。唯一副作用是**其他工具**如果硬编码了路径会失效——但本仓自己
的索引都是按库根递归扫描，不受影响。

---

## 5. 页面设计（放清理页新标签）

清理页现有 4 个标签（重复 / 不使用 / 旧版本 / 变形），加第 5 个 **「按类型整理」**：

```
┌─ 按类型整理 ────────────────────────────────────────────┐
│ 目标布局  (•) 类型 → 作者   ( ) 作者 → 类型   [切换即重算]│
│ 移动阈值  [====|----] 0.80   仅移动有把握的包            │
│                                    [开始分析]            │
├──────────────────────────────────────────────────────────┤
│ 将移动 2,715 个包 · 共 162.2 GB                          │
│                                                          │
│ ☑ Clothing   1,432 个  112.6 GB   精确率约 95%  [查看]   │
│ ☑ Plugins      372 个    0.9 GB   精确率约 90%  [查看]   │
│ ☑ Assets       322 个   27.6 GB   精确率约 90%  [查看]   │
│ ☑ Hair         445 个   14.3 GB   精确率约 83%  [查看]   │
│ ☐ Appearance    50 个    5.6 GB   精确率约 78%  [查看]   │
│ ☐ Morphs        93 个    1.2 GB   精确率约 100% [查看]   │
│                                                          │
│ 不移动 1,425 个 / 44.8 GB（场景 1,318 / 未分类 103 / 读不出 3）│
├──────────────────────────────────────────────────────────┤
│ [导出方案 JSON]                          [执行移动]      │
└──────────────────────────────────────────────────────────┘
```

要点：
- **布局是单选组，两者平权**：切换后立刻按新布局重算整份方案，不需要重新扫描
  （分类结果与布局无关，只影响目标路径拼接）；
- **每个分类显示实测精确率**，让用户自己决定哪些类敢移动；
- 初始勾选：服装 / 插件 / 资产 / 头发（精确率 ≥83%）；外观不勾（78%）。
  变形精确率 100% 但**样本只有 85 个**，默认不勾——宁可让用户主动打开，
  也不要在样本不足时替他决定；
- 「查看」展开逐包列表：文件名 · 当前目录 · 目标目录 · 置信度 · 体积 ·
  移动原因（`category` 分类移动 / `author` 仅修目录名）；
- 分析阶段可中断，展示进度（复用既有 `TaskProgress`）；
- 移动完成后给 **「撤销本次」** 按钮（读 `categories.json` 反向移动）；
- **不移动区**单独一栏，写明原因分布：「场景 1,318 · 未分类 103 · 读不出 3」，
  并提供「查看」让用户确认这些确实不该动。

---

## 6. 实施顺序

| 阶段 | 内容 | 依赖 | 风险 |
| --- | --- | --- | --- |
| K-1 | `packages/vam-formats/src/library/classify.ts`：`collectSignals` + `classifySignals` 纯函数 + 单测 | 无 | 低 |
| K-2 | `planClassification`：生成 `{from,to,reason,confidence}` 方案（纯函数） | K-1 | 低 |
| K-3 | 主进程：`var.getContent` 批量取路径 → 出方案（不落盘） | K-2 | 低；4,140 包约 3 秒 |
| K-4 | 清理页第 5 标签：方案表格 + 分类勾选 + 精确率提示 | K-3 | 中（UI） |
| K-5 | 执行：`fs.moveFiles` 分批（每批 ≤200）+ 进度 + 逐条失败展示 | K-4 | **中高**（唯一写操作；本机同盘所以是 `rename`，跨盘用户会走复制，162.2 GB 需预留空间） |
| K-6 | `categories.json` 落盘 + 一键撤销 | K-5 | 中 |
| K-7 | 布局切换（类型优先 / 作者优先）单选组 + 即时重算 | K-2 | 低（纯函数换拼路径） |

**新增 1 条 IPC 通道**（Q4 已定）：`classify.apply`，用于把方案执行 + 台账写入
合并成一次调用（原子性更好，也避免渲染层自己拼 `_VaMTidy/` 路径）。

其余全部复用既有通道：`var.getContent`（取条目路径）/ `fs.moveFiles`（可中断移动）/
`fs.moveFilesAbort` / `fs.checkPathExist`（冲突复核）/ `fs.readDir`（读台账做撤销）。

契约变更明细见 §7.1。

---

## 7. 决策结果

| # | 问题 | 结论 |
| --- | --- | --- |
| Q1 | 目标布局 | **两套并列，用户自选**：类型优先 / 作者优先（§1）。页面单选组，切换即重算，不设默认偏好 |
| Q2 | 是否自动执行 | **只分析不移动**。出方案 → 用户勾选分类 → 点「执行移动」才落盘 |
| Q3 | 低置信度包（场景等） | **留在原地**。不归 `Scenes/`、不归 `Unsorted/`，只在方案里列为「不移动」并给出原因 |
| Q4 | `categories.json` 写入方式 | **新增 1 条通道** `classify.apply`（现基线 179 → 180）。理由见 §7.1 |
| Q5 | 撤销 | **支持**。执行后写台账，一键按 `to → from` 反向移动 |
| Q6 | 157 个错误作者目录 | **一并修正**：`abc_tits/abc tits.X.var` → `<布局>/abc tits/abc tits.X.var` |

### 7.1 为什么 Q4 选「新增通道」而不是复用 `path.saveTextFile`

`path.saveTextFile` 走的是 `dialog.showSaveDialog`（`main/ipc/dialog.ts:60-68`）——
**每次调用都弹系统保存框**，用户要手动选路径。而 `categories.json` 是应用自己的
台账，路径固定为 `<库根>/AddonPackages/_VaMTidy/categories.json`，在整理流程里
每次执行都要写一次。让用户为它选目录既无意义又容易写错位置。

代价是契约基线从 179 变 180，需要同步四处：

1. `packages/contracts/src/channels.ts` 加 `classifyApply: 'classify.apply'`；
2. `packages/contracts/tests/contracts.test.ts` 的 `expect(CHANNEL_COUNT).toBe(179)` → `180`；
3. `apps/desktop/main/ipc/classify.ts` 新建并注册进 `ipc/index.ts`；
4. `apps/desktop/preload/index.ts` 加 `classify: { apply: … }` 白名单方法。

**不做**「写进 electron-store」的替代方案：台账要跟库走（换机器/换库根时一起搬），
放进 `userData/config.json` 会与库脱节。

### 7.2 Q6 的连带影响

修正作者目录会让**任何硬编码了旧路径**的外部工具失效——但这是用户既然选了
「一并修正」就接受的代价，且实测这类路径只在 `AddonPackages/<作者>/` 一层，
VaM 自身不受影响（§0）。方案里会对这 157 个包单独标 `reason: 'author'`，
用户在逐包列表里能看清楚「这次移动只是修目录名，分类其实没变」。

---

## 8. 附：VaM 侧取证依据

以下均为 `ilspycmd` 反编译 `VaM_Data/Managed/Assembly-CSharp.dll` 的直接引用。

```csharp
// MVR.FileManagement/FileManager.cs:420-421 —— 递归扫描，任意子目录都可见
array  = Directory.GetDirectories(packageFolder, "*.var", SearchOption.AllDirectories);
array2 = Directory.GetFiles(packageFolder, "*.var", SearchOption.AllDirectories);

// MVR.FileManagement/FileManager.cs:156-171 —— uid 只取文件名
protected static string packagePathToUid(string vpath)
{
    string input = vpath.Replace('\\', '/');
    input = Regex.Replace(input, "\\.(var|zip)$", string.Empty);
    return Regex.Replace(input, ".*/", string.Empty);     // ← 剥掉全部路径
}
// 然后 text.Split('.') 取 creator / name / version

// MVR.FileManagement/VarFileEntry.cs:26-28 —— 收藏/隐藏按 uid 索引，与路径无关
flagBasePath = "AddonPackagesFilePrefs/" + vp.Uid + "/" + InternalSlashPath + ".";
favPath  = flagBasePath + "fav";
hidePath = flagBasePath + "hide";

// MVRDownloadManager.cs:219 —— 下载直接写 AddonPackages 根，不建子目录
FileManager.MoveFile(text, "AddonPackages/" + fileName);

// MVR.FileManagement/VarPackage.cs:473 —— 文件以共享模式打开，允许外部移动
FileStream file = File.Open(Path, FileMode.Open, FileAccess.Read,
                            FileShare.ReadWrite | FileShare.Delete);
```

补充实测：

| 项 | 值 |
| --- | --- |
| `AddonPackages` 下 VAR 的目录深度 | 4,140 个在作者子目录（深度 1），4 个直接在根 |
| 同名 VAR 文件（不同目录） | **0** |
| 路径最长 | 113 字符（Windows 260 上限无压力） |
| 软链接 | 0 |
| 作者目录名与文件名 creator 一致 | 3,983 / 4,140（157 不一致） |
| 作者目录以 `_` 开头 | 0（可用 `_VaMTidy/` 做自己的元数据目录） |
| 含非 ASCII 作者目录 | 3 个（`凤老师` / `未知` / `爱发电ShaoB`） |
| 中央目录读不出（损坏） | 3 个包 |

---

## 9. 落地记录（2026-12-01）

K-1…K-7 按本设计实现，实际入口与验收如下：

| 阶段 | 落地位置 | 实际行为 |
| --- | --- | --- |
| K-1 | `packages/vam-formats/src/library/classify.ts` | `collectSignals` / `classifySignals`；15 条单测 |
| K-2 | 同文件 `planClassification` | 两套布局、阈值、`already-sorted` / `scene` 跳过、分类精确率 |
| K-3 | `renderer/src/utils/classify-plan.ts` | 经 `api.var.content` 读库内条目，并发 8，模块级按 `filePath+mtime+size` 缓存信号 |
| K-4 | `SweepPage.vue` 第 5 标签 | 只读分析、布局/阈值即时重算、分类勾选、逐包抽屉、导出 JSON |
| K-5 | `main/services/classify/apply.ts` + `main/ipc/classify.ts` | 先 dry-run、再串行移动；绝不覆盖；失败逐条返回；每 20 条推 `push.fs.copyFilesProgress` |
| K-6 | 同上 + `SweepPage.vue` | 成功后写 `_VaMTidy/categories.json`；撤销按 `to → from` 反向移动并刷新索引 |
| K-7 | `SweepPage.vue` | 类型优先 / 作者优先单选，切换只重算纯函数 |

**与设计的实现差异（不影响语义）**：

- K-5 的移动在主进程 `classify.apply` 内串行执行（非渲染层 `fs.moveFiles` 分批）。
  一次最多 20,000 条，逐条失败；这样台账与移动在同一次调用内完成，避免渲染层
  自己拼 `_VaMTidy` 路径。
- 台账记录**最近一次成功移动**的条目，供「撤销本次」使用；再次执行会覆盖上一批。
- 撤销前逐条检查原路径是否被占用；已有文件时拒绝覆盖。部分撤销失败时保留台账，
  再次撤销会跳过源已不存在的条目，直到全部完成或只剩冲突项。
- `classify.apply` 只接受 `<库根>/AddonPackages` 内、文件名一致的 `.var`；
  源/目标均过路径守卫，避免桥接层传入任意路径。

**验证**：`classify.test.ts`（15）、`classify-apply.test.ts`（5）、
`contracts.test.ts`（当时 180；C-3…C-7 后为 181；C-2 后为 182）、E2E `classify-organize.spec.ts`
（真实 Electron：服装出方案 → 作者优先路径 → dry-run → 移动 → 台账 → 撤销）。
