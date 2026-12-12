# 与 vambox 1.2.2 未对齐项清单（只列计划）

> 状态：**计划文档，不含代码改动**。生成于 2026-11-30。
> 依据：`app.asar` 实测（入口 chunk `index-DEu1EM7a.js`、`dist/main/index.js`、
> `dist/preload/index.js`、29 个 CSS chunk）+ 本仓源码逐项比对。
> 每项都标注：原版怎么做的、本仓现状、差在哪、验收方式、工作量。
>
> 相关文档：`deviations.md`（已登记差异）、`capability-design.md`（能力设计）、
> `ui-ux-design.md`（视觉基线）。
>
> **阅读方式（2026-12-01 校正）**：下文各节的「本仓现状 / 差在哪 / 计划」是
> **开工前快照**（2026-11-30）；A/B/C 三项均已在 2026-11-30–12-01 落地，
> 完成记录见同节的「已实现 / 落地 / 完成情况」，总览以第 0 节状态表与
> 第 F 节现状核对表为准。

---

## 0. 一页纸总览

| # | 项 | 类型 | 用户可感知 | 预估 | 状态 |
| --- | --- | --- | --- | --- | --- |
| A1 | 下载管线（8 条 invoke + 14 条推送） | 功能缺失 | 强 | 大（3–5 天） | **已完成**（白名单内，D-30） |
| A2 | 预设写操作（删除 / 导出 / 复制带包） | 功能缺失（按钮无效） | 强 | 中（1 天） | **已完成** |
| A3 | 收藏 / 隐藏的写入（`pref:set*` `pref:remove*`） | 功能缺失 | 中 | 小（0.5 天） | **已完成** |
| A4 | 清理页三个标签（不被需要 / 旧版本 / 变形） | 功能缺失 | 强 | 大（3–4 天，含 P6 探测） | **已完成**（old/unused；变形归 A6） |
| A5 | 自动选择（P5） | 功能缺失 | 中 | 中（2 天） | **已完成** |
| A6 | 变形分析（P6） | 功能缺失 | 中 | 大（先探测再定） | **已完成**（实测修正 3 条假设） |
| A7 | 服饰 `.vam` 解析 / 变体树 / 「原文」 | 功能缺失 | 中 | 大（3 天） | **已完成**（见下文实测修正） |
| A8 | 设置页「清空数据库」 | 功能缺失 | 中 | 小（0.5 天） | **已完成** |
| B1 | 状态条 `[取消]` 按钮 | 交互缺失 | 弱 | 小（0.5 天） | **已完成** |
| B2 | 依赖完整性扫描（下载页「检索缺失依赖」） | 功能缺失 | 中 | 中（1–2 天） | **已完成** |
| B3 | 缩略图压缩 | 依赖解码库 | 弱 | 小 | **已完成**（WASM WebP 256px，D-31） |
| B4 | LLM 调用 / 流式 | 功能缺失 | 弱 | 中（1 天） | **已完成** |
| B5 | 统计「评分标注 / 趋势洞察」 | 功能缺失 | 中 | 中（2 天） | **已完成** |
| B6 | 差异批量结果的 UI 消费 | 接线缺失 | 弱 | 小（1 天） | **已完成** |
| C1 | 五个 `app.get*` 空通道 | 死通道 | 无 | 小 | **已完成**（删除，D-27） |
| C2 | 备份（方案 / 合集）导入导出 | 功能缺失 | 中 | 小（1 天） | **已完成** |
| C3 | `systemCheckAdmin` 恒 false | 假实现 | 中 | 小（0.5 天） | **已完成** |
| C4 | `systemIsDarkMode` / `systemCheckVarExist` 恒值 | 假实现 | 弱 | 小 | **已完成** |
| C5 | 启动同步只在渲染层、无持久 worker | 架构差异 | 弱 | 中 | **按最小改动完成**（状态已统一，不搬主进程） |
| C6 | 17 条推送只有 2 条真在用，其余 15 条从不发出 | 契约空转 | 无 | 小 | **已完成**（A1 接线；16 条全有发送点，删 `session.expired`，D-27） |
| D1 | 顶栏「建议」反馈入口 | 合规限制 | 弱 | 不做（D-05） | 不做 |
| D2 | 会员 / 赞助界面 | 合规限制 | 弱 | 不做（D-09） | 不做 |

**批次建议**：先做 A2/A3/A8/C3/C4/B1（都是半天级、用户能立刻感知），
再按 A1 → A4/A6 → A5 → A7 推进大件。A1 与 A7 互不依赖，可并行。

> **2026-12-01 更新**：A1–A8、B1–B6、C1–C6 全部完成；
> P8 标签旁车已落地；`clothing-and-usage-design.md` C-2…C-7 已落地。
> `addonpackages-auto-classify.md` K-1…K-7 已落地。
> 合集成员管理已补：Var 页批量「加入合集」+ 选择器内联新建合集/分组 +
> 合集详情查看/移除；复用 `collectionItemTable`，未新增通道或表。
> Var 富筛选已补（2026-12-01）：合集/收藏/隐藏/异常/内容类型、从预设选择、
> 带依赖导出；导出复用既有 `fs.copyFilesDialog` 通道，未新增 handler。

---

## A. 整块功能缺失

### A1 下载管线（最大缺口）

**原版**：`dist/preload/index.js` 的 `DOWNLOAD_IPC_CHANNELS` 共 22 个名字——
8 个 invoke（`getDownloadInfo` / `browserDownloadStart|Pause|Resume|Stop|Skip` /
`cancelDownload` / `downloadVarFiles`）+ 14 个推送（`browserBatchDownloaded`、
`browser-countdown-tick`、`browser-download-complete`、`download-progress-message`、
`download-percent`、`download-eta`、`download-speed`、`download-filename`、
`download-progress-index`、`download-index-success`、`download-index-failed`、
`download-finished`、`download-retrying`、`download-skipped`）。
实测流程（**不是** `will-download`）：`browserDownloadStart` 用
`shell.openExternal` 按批次打开 Hub 链接（默认 5 个/15 秒），真下载由外部浏览器完成；
进程内下载走 `downloadVarFiles` —— axios 流式 GET、3 并发、5 次重试、Range 续传、
30 秒停滞判定、500ms 聚合推送（percent / speed(KB/s) / eta / filename / message），
完成后由渲染层写包索引。

**本仓现状**：8 条通道全部已注册，但 `download.start` 抛 `not_implemented`、
其余 7 条是 `() => true` / `{started:0}`；14 条推送无一实现；preload 只订阅了
3 条（`downloadPercent` / `downloadFinished` / `downloadSkipped`），且无人发。
`DownloadPage` 四标签里只有「包依赖下载」有真实空态。

**差在哪**：

1. 没有下载队列与并发/限速（`downloadConcurrency`、`downloadSpeedLimitKBps`
   两个配置键已存在但没人读）。
2. 没有真正的 HTTP 下载队列（原版也不接管 `will-download`）。
3. 推送契约 17 条里有 15 条从未发出（`PUSH_COUNT` 守卫生效，但语义为空）。
4. 下载完成的包没有写入 `PackageDatabase`（应复用 `syncLibraryOnce`）。

**计划**：

| 步 | 内容 | 验收 |
| --- | --- | --- |
| 1 | 主进程 `services/download/queue.ts`：并发上限、限速、取消、5 次退避重试 | 单测：并发不超限、取消后不再发推送 |
| 2 | HTTP 队列 → 发 percent/speed/eta/filename/message 推送 | 单测：假 HTTP 流断言进度、落盘、重试与重定向 |
| 3 | 完成后写 `PackageDatabase` + 刷新 `Database: N` | 渲染层在 `downloadFinished` 后 `syncLibraryOnce(force)` |
| 4 | 渲染层订阅推送，四标签接真实队列 | 指定包下载 / 本地导入 / 缺失依赖补包 |
| 5 | 白名单边界 | 初始 URL 与每次重定向都过 `assertHostAllowed` |

**落地（2026-12-01）**：

- 新增 `services/download/{queue,hub,browser-batch}.ts`；
  `ipc/download.ts` 从替身改为真实实现，preload 补全 8 个方法 + 14 个推送订阅。
- 队列语义按原版实测：3 并发、5 次重试（1s→10s 退避）、Range 续传、416 删除半截
  重来、同名同大小跳过、30 秒无数据判停滞、10 秒建连超时、500ms 聚合推送。
  额外读取本仓既有的 `download.concurrency` / `download.speedLimitKBps` 配置。
- `download.getInfo` 对齐 `citizenx/api.php` 的 `findPackages`，查不到的包返回
  全 `"null"` 占位；`download.start` = 外部浏览器批量打开（批次 + 倒计时推送）。
- 渲染层：指定包名 → Hub 解析 → 进程内下载或浏览器分批；本地 `.var` 复制进
  `AddonPackages`；缺失依赖清单可直接解析下载；完成后强制同步库索引。
- 测试：`download-service.test.ts` 14 条（并发、跳过、重试、取消、重定向白名单、
  文件名解析、Hub 文件名优先、Hub 同意 Cookie、浏览器批次、Hub 占位）。E2E 未加：
  本地 HTTP 服务不在白名单内，按第 5 步的安全选择不放开。

**风险 / 决策**：出站白名单（D-05）允许 `hub.virtamate.com` / `api.github.com`，
以及 Hub 下载 303 跳转后的附件 CDN `rsc.cdn77.org`（见 D-30）。Hub 返回其它
第三方 CDN / 网盘链接时仍会以 `host_not_allowed` 失败，并在界面显式报错。
若后续确需更多下载源，必须先改 `ALLOWED_HOSTS` 与其契约测试，单独决策。

---

### A2 预设页三个按钮点了没反应

**原版**：`preset:delete-preset` / `preset:copy-preset` /
`preset:copy-presets-packages` / `preset:copy-preset-dialog` 四条主进程通道。

**本仓现状**：通道都在，但 `preset.delete` / `preset.copy` 返回 `false`、
`presetCopyWithDialog` 返回 `null`；**渲染层「导出」「删除」两个按钮连 `@click`
都没有**（`PresetPage.vue:450-455`），是纯装饰。

**计划**：

1. 主进程实现 `preset.delete`（经 `assertInsideAny` + 回收站语义）、
   `preset.copy`（`fs-transfer` 可中断复制）、`preset.copyWithDialog`（源对话框）。
2. 渲染层接三个按钮 + 二次确认 + 结果提示。
3. 复制时同步复制包内引用的 VAR（原版 `copy-presets-packages` 的语义）。

**验收**：E2E 造 3 个 `.vap` → 选中 1 个 → 导出到临时目录 → 文件存在且内容一致；
删除 → 文件消失且列表少一行。

**已实现（2026-11-30）**：

- `preset.delete`：过 `assertInsideAny` 后 `rm`，返回 `{deleted,total}` 或 `false`。
- `preset.copy`：走 `copyFileAbortable`（流式可中断），**同名 `.jpg`/`.png` 缩略图
  一并复制**——预设没有缩略图在列表里就是空壳。
- `preset.copyPackages`：复制预设本身 + 统计引用包数（`creator.packageName:/…`
  形态的字符串去重计数）。**不搬 VAR 本体**：那会移动数百 MB 并可能破坏原库依赖，
  属于「导出作品集」，超出本轮范围。
- `preset.copyWithDialog`：弹目录选择框返回路径（取消返回 `null`）。
- 渲染层「导出」「删除」两个按钮原本**连 `@click` 都没有**，现已接线 + 二次确认
  + 部分失败提示 + 删除后本地移除行。

**2026-12-09 修正（对齐原版 `PresetService` 实测）**：

原版两条通道的目标目录与返回形状此前理解错了，已按 asar 实测改正：

| 通道 | 原版行为 | 本仓（改正后） |
| --- | --- | --- |
| `preset.copy` | 复制到 `<target>/presets-export/`，缩略图同名 | 同左（此前直接写 `<target>/`） |
| `preset.copyPackages` | 把传入文件复制到 `<target>/presets-export/dependencies/`，全成功 `true` / 任一失败 `false` | 同左（此前复制预设本体、返回计数对象） |

目标目录不再过库根守卫（导出本来就要能写到库外），**源**仍受 `assertInsideAny` 约束。
目录布局抽到 `main/services/preset/export-paths.ts` 并单测，E2E 断言导出后
`presets-export/` 内同时出现 `.vap` 与 `.jpg`。

---

### A3 收藏 / 隐藏只能看，不能改

**原版**：`PREF_IPC_CHANNELS` 共 13 条：`get-all-list`、`get-thumbnail`、`set-pref`、
`set-pref-list`、`remove-pref`、`remove-pref-list`、`get-var-prefs`、`clear-empty`、
`clear-empty-all`、`remove-var-pref-all`、`remove-pref-absolute-paths`、
`remove-pref-absolute-path`、`open-prefs-dir`。

**本仓现状**：读的两条真实现（`prefGetAllList` / `prefGetVarPrefs`），
写的一律 `() => true` / `0`；**preload 根本没暴露写方法**（只有 `allList` /
`varPrefs` / `openDir`），所以 UI 想调也调不到。

**计划**：

1. 主进程实现 `.fav/.hide/.prefs` 的行级增删（纯文本，一行一个 VAR 文件名），
   写前过 `assertInsideAny`。
2. preload 暴露 `pref.set/setList/remove/removeList/clearEmpty/removeVarPrefAll`。
3. VAR 卡片加「收藏 / 隐藏」星标按钮；收藏页支持「加入 / 移出」而非只能删文件。
4. `prefGetThumbnail` 补实现（从 `.fav` 对应 VAR 读包内图）。

**2026-12-09 全部补齐**：第 4 项与两条绝对路径清理通道均已实现——

- `pref.getThumbnail`：从 `.fav`/`.hide` 路径反推包名，在已配置库根的 `AddonPackages`
  下找同名 VAR 并读包内缩略图（60s 路径缓存）；
- `pref.removePrefAbsolutePaths` / `removePrefAbsolutePath`：按绝对路径删引用文件，
  再自底向上清理空父目录（到 `AddonPackagesFilePrefs` 为止）；
- 收藏页新增缩略图列（按当前页并发 4 拉取，缺图回落星标图标）；
- E2E `round-trip.spec.ts` 覆盖「VAR 页点星标 → 写出 `.fav` → 收藏页出现该包 → 取消后消失」。

**验收**：单测覆盖「重复写入不产生重复行」「删完空文件自动清理」；
E2E 在 VAR 页点星标 → 收藏页出现该包。

**已实现（2026-11-30）** —— 按实测语义重做，与本文原假设不同：

反编译 `FileEntry.SetFavorite` / `SetHidden` + `VarFileEntry` 的 `flagBasePath`
后确认：`.fav` / `.hide` 是**空文件**（`File.Exists()` 即状态），**不是**「一行一个
文件名」的列表；`.prefs` 是 JSON。本文原先的描述是错的。

落地：

- `main/ipc/pref.ts` 新增 `writePrefFile()`：`on=true` 建空文件 / 保留既有 `.prefs`，
  `on=false` 删文件；`clearEmptyFlags()` 清 0 字节标记。
- `pref.set/setList/remove/removeList/clearEmpty/clearEmptyAll/removeVarPrefAll`
  全部接真实现（原先一律 `() => true`）。
- `PrefKind` 类型从主进程移到 `packages/contracts/src/types.ts`——preload 与渲染层
  都要按这个字面量调用，留在 main 里会被 preload 反向依赖。
- preload 暴露 `pref.set/setList/remove/removeList/clearEmpty/clearEmptyAll/removeVarPrefAll`。
- VAR 卡片加星标按钮（右下角，悬停显现）+ **表格视图也加收藏列**（否则切到表格
  就找不到入口）；进页面读一次 `.fav` 目录建本地集合，点击即时反馈、写失败回滚。

---

### A4 清理页三个标签是占位

**原版**：四个标签各有独立扫描——
`duplicate`（重复包）/ `unused`（不被需要）/ `old`（旧版本）/ `morph`（变形）。

**本仓现状**：只有 `duplicate` 真实现；其余三个命中
`<EmptyState :description="t('pages.sweep.tabNotReady')" />`。

**差在哪**：

- `unused` 需要「哪些包没被任何预设/场景引用」→ 依赖 `PresetDatabase` 的
  依赖集合求差（`dependencies` 已在索引里，可直接算）。
- `old` 需要「同包名的非最新版本」→ `basePackageTable` 已能算，属接线缺失。
- `morph` 依赖 A6。

**计划**：先做 `old`（纯查询，半天），再做 `unused`（半天），`morph` 等 A6。

**验收**：E2E 造 3 个同名不同版本 → `old` 标签列出 2 个可删项；
造「无任何预设引用」的包 → `unused` 标签列出它。

### A4 完成情况（2026-11-30，old / unused）

- `db/repositories.ts` 新增 `findStaleVersions` / `findUnusedPackages`（纯读，
  不触发磁盘扫描，也不用解包）。
  - `old`：按 `creator.packageName` 分组，版本**按数值比较**（`10 > 9`；非整数
    版本回落字符串比较，不会因 `Number('latest')` 是 NaN 把历史脏数据全判成旧）。
  - `unused`：`packageDependencyTable` 里**被引用**（`dependency` 列）即算被需要。
    方向容易搞反（`filename` 是引用方），单测里专门有一条「方向反了会列出全部包」的回归守卫。
- 清理页两个标签各自接线：切标签即加载一次，也可手动刷新；`old` 显示「版本列表
  （保留最新）」+ 每个旧版文件行，`unused` 按体积降序列出并汇总可回收空间。
- **`unused` 的口径有意收窄**：只算「被已入库预设引用」，不含场景引用
  （场景引用扫描属 A7/C-5 范围）。所以标签文案写的是「没有被预设引用的包」，
  不会把一个只被场景用到的包说成「不需要」。
- 5 条单测（含版本数值序与依赖方向两条回归守卫）。

---

### A5 自动选择（capability-design P5）

**原版**：`capsule.autoSelect` 按「保存目录 / 删除目录 / 体积偏好」给出保留建议。

**本仓现状**：`handle(CHANNEL.capsuleAutoSelect, () => [])`，
清理页只有「最新版本优先 + 手动切换」（D-18）。

**计划**：按 `capability-design.md` §4.2 实现 `autoselect/rank.ts` 纯函数
（`saveMatched` 优先 → 容量 → 路径序兜底），再接到清理页「自动选择」按钮。
**需先确认** §11 Q1 的策略顺序。

### A5 完成情况（2026-11-30）

- `packages/vam-formats/src/autoselect/rank.ts`：`rankAutoSelect` / `assignPathSortRanks`，
  纯函数零 IO，9 条单测覆盖 §4.2 的每一步（含「先裁剪再比容量」这条易被改回去的顺序）。
- `capsule.autoSelect` 由 `() => []` 改为真实现：**统一重算 `pathSortRank`**
  （调用方跨批给的名次不可比，跨批比较会让结果随组顺序漂移），过滤缺 `path` 的候选。
  只返回「要保留的路径」，不返回待删列表（§4.3）。
- 清理页侧栏新增自动选择卡：保存目录 / 删除目录（可增删，落 localStorage）、
  体积偏好三态、是否处理冲突组。跑完就地改写各组 `keeperPath` 并勾选，用户再确认删除。
- 通道级语义 4 条单测 + 1 条 E2E（保存目录改写保留项 + 偏好跨页保留）。

---

### A6 变形分析（P6）

**原版**：`capsule.morph.*` + `var.scanMorphFingerprints` + `var.hashMorphVmb`。

**本仓现状**：全部返回 `[]` / `null` / `{sessionId:''}`。

**计划**：按 `capability-design.md` §5.3 —— **先写只观测脚本**，拿真实库样本
（`.vmi` / `.vmb` / `meta.json` 的组合）跑出规则，再实现分类函数。
**不要照文档写死规则**（文档已明确标注风险为高）。

### A6 完成情况（2026-11-30）

先跑了 4 个只观测脚本（扫描全库 4,137 个可打开 VAR），**设计稿 3 条假设被推翻**：

| 设计稿 §5.3 | 实测 | 改成 |
| --- | --- | --- |
| 路径含 `/morphs/` 即算变形 | **184 个文件误判**：`Custom/Scripts/CheesyFX/ShakeIt/src/morphs/pp/`（180）、`Saves/.../Import/morphs/female/`（4） | 只认 `custom/atom/person/morphs/` 前缀 |
| 性别只有 female / male | 还有 `female_genitalia`（1,312）、`male_genitalia`（448），另 83 个作者自定义子目录 + 51 个直接放根下 | genitalia 归对应性别，其余归 `other` |
| `meta.json` 有 `preloadMorphs` | **1,206 个 meta.json 里 0 个有该字段** | `preloadMorphs` 恒返回 `null`（不拿默认值冒充结论），UI 显示「—」 |

新增实测基线（`F:/VAM`）：

| 项 | 值 |
| --- | --- |
| 可打开 VAR / 含变形 | 4,137 / 1,204 |
| `.vmi` / `.vmb` | 28,278 / 28,280（单边仅 2 例） |
| 变形条目性别分布（文件级） | female 47,068 / male 10,178 / other 5,091 |
| 纯变形包（只有 morphs + meta.json） | **82** |
| `.vmi` 体积中位数 / p90 / 最大 | 7,003 / 105,323 / 124,905 字节 |

实现：

- `vam-formats/morph/classify.ts`：`classifyMorphPath` / `listMorphItems` /
  `summarizeMorphs`，18 条单测（含 3 条「设计稿被推翻」的回归守卫）。
- `main/services/morph/session.ts`：会话式 analyze/list（路径必须在 `begin` 集合内，
  按 `size+mtime` 缓存），10 条单测。
- `main/services/morph/scan.ts` + `var.scanMorphFingerprints`：
  列出含变形的包（只读中央目录条目名，限并发 8）。
- `capsule.morph.begin/analyze/list/end` 由占位改为真实现。
- 清理页「整理变形」标签：结果卡按包列出（缩略图 / 分类 / 纯变形包标记 / 变形数），
  「查看变形」弹窗看条目明细。
- E2E：纯变形包有标记、混合包没有、成对 `.vmi`/`.vmb` 只列一条、
  无变形的包不出现。

**已做（2026-12-09）**：`.vmb` 哈希 `var.hashMorphVmb` 已实现——按需读单条目算
SHA-1，条目缺失/坏包返回 `null`；清理页重复变形只读 CRC32+size 指纹分组，
「完全相同」组可在详情弹窗按需「深度校验」，与原版 `MorphDuplicateService`
同口径。扫描不解压 `.vmb`，单次出现的包仍只读中央目录。新增
`morph-duplicates.test.ts` 4 条：指纹筛选、跨包同内容哈希一致、异内容不同、
坏包不抛错。

---

### A7 服饰 `.vam` 解析 / 变体树 / 「原文」

**原版**：`ClothingParseService.parseClothing` 解压读 `.vam` JSON，按 uid 聚合
变体（`variants[].vapFilePath`），并支持 `parsePrefsFile` 读用户标签。

**本仓现状**：索引按「物品目录」粒度，**不读 `.vam`**（D-25）；
`clothingParseCustom` 抛 `not_implemented`；服饰页「原文」按钮未放。

**计划**：

1. `services/clothing/vam.ts`：解 `.vam` JSON → `{ uid, variants[], tags[] }`。
2. 索引条目从「目录」升级到「uid + 变体」，保留目录粒度作为 fallback
   （真实库里有只含贴图的包，D-25 已记录）。
3. 服饰页加「原文」抽屉（只读展示 `.vam` 文本）。
4. `clothingParseCustom`（游戏目录下的散装服饰）与
   `scanForeignScene` / `matchForeignScene`（场景引用匹配）。

**验收**：抽样 30 个真实服饰包，对比「目录粒度条目数」与「uid 条目数」；
E2E 造含两变体的 `.vam` → 列表出现 2 个变体且可来回切换。

### A7 完成情况（2026-11-30）

已交付：

| 项 | 实现 |
| --- | --- |
| `.vam` 解析 | `vam-formats/clothing.ts` 的 `parseVamMetadata`（uid/itemType/displayName/creatorName/tags/uidKey/gender） |
| 条目粒度 | `extractVamItems` —— **一份 `.vam` 一条**；无 `.vam` 目录回落 `extractClothingItems` |
| 变体归属 | `listVariantEntries(entries, vamPath)` 按 `<vam 主干>_<变体名>` |
| 索引接入 | `ClothingIndexService.buildIndex` 读 `.vam`（`MAX_VAM_BYTES=64KB`，单条失败跳过） |
| 场景引用 | `services/clothing/custom.ts` 的 `parseSceneClothingRefs` / `matchSceneClothing`（按 `internalId`，非包路径） |
| 散装服饰 | `parseLooseClothing`（游戏目录 `Custom/Clothing`，与 VAR 索引分开） |
| 「原文」抽屉 | 新通道 `var.readText`（包内条目，1 MB 上限）+ `ClothingPage` 的 `NDrawer` |
| 身份查询 | `ClothingIndexService.knownUidKeys()` 供场景匹配 |

**实测推翻的计划假设**（原文保留在上方，作为判断记录）：

1. 计划写「索引条目从目录升级到 uid + 变体」。实际**不能是 uid**：一个目录可有
   **69 份 `.vam`**（`VL_13.Shoe_KIT2.1.var`），且同 uid 跨包（850 键有副本）时
   按 uid 合并会隐藏用户实际拥有的文件。粒度取 `.vam`，跨包聚合留 C-3。
2. 计划写「保留目录粒度作为 fallback」。实际需要的 fallback 范围比预期小得多：
   **109 个目录**（不是先前记录的 316 处）没有 `.vam`。
3. 变体归属不是「目录下所有 `.vap`」，而是 `<vam 主干>_*`。按目录算会把
   452 个变体挂到每一件上。
4. 缩略图必须按同名主干配对（`Shoe_KIT` 54/54 命中），否则多件目录共图。

**新增实测基线**（`F:/VAM`，2026-11-30）：

| 项 | 值 |
| --- | --- |
| 物品目录（5 段） | 3,890 |
| 含 `.vam` 的目录 / 无 `.vam` 的目录 | 3,781 / 109 |
| 含多份 `.vam` 的目录 / 最多 | 749 / 69 |
| `.vam` 总数 | 7,317 |
| `.vam` 主干 ≠ 目录名 | 3,699 |
| 游戏目录散装 `.vam` | 16（0 个 `.vap`） |

**已补**（2026-12-01）：跨包 uid 聚合与重复检测（C-3）、按预设计算使用率（C-4）、
`.vap` 变体的缩略图预览、场景引用在 UI 上的入口（服饰页「场景引用」按钮 +
库内存在 / 缺失 / 场景内已关闭三分组弹窗）。

---

### A8 设置页「清空数据库」其实没实现

**原版**：`clearPackageDatabase()` + `clearPresetsDatabase()` +
`clearDemandDatabase()` + `clearCollectionDatabase()`，配
「立即清空并重扫」确认框（实测文案：「…依赖和索引数据，然后…确定继续？」）。

**本仓现状**：设置页这段的按钮是 `@click="appStore.hydrate()"`
——**hydrate 是读配置，什么都没清**；文案还写着「本仓无独立解析数据库」
（现在是错的，我们已经有 5 个 IndexedDB 库）。

**计划**：

1. `db/repositories.ts` 已有 `clearPackageIndex()`，再补
   `clearPresetIndex` / `clearCollections` / `clearDemand`（或一个 `clearAllDatabases`）。
2. 设置页三段式：清空包索引（并触发重扫）/ 清空预设 / 清空合集与方案。
3. 修正 `pages.setting.dataManagementHint` 文案（现在与事实相反）。

**验收**：E2E 点清空 → `Database: N` 归零 → 自动重扫后回到原值。

**已实现（2026-11-30）**：

- `repositories.ts` 补 `clearPresetIndex` / `clearDemandIndex` / `clearCollections`。
  **坑**：Dexie 的 `transaction()` 最多接受 5 个表参数，合集有 6 张表，
  必须拆成两个事务（清空本身幂等，不需要跨表原子性）。
- 设置页三段式：清空包索引（清完自动 `startLibrarySync(true)` 重扫）/
  清空预设索引 / 清空合集与方案；各自二次确认 + 结果提示。
- `pages.setting.dataManagementHint` 文案改掉——原写着「本仓无独立解析数据库」，
  与「已有 5 个 IndexedDB 库」直接矛盾。

---

## B. 部分实现 / 接线缺失

### B1 状态条缺「取消」按钮

原版 `Database: N │ 正在扫描 1686/4055 │ [取消]`；本仓已有前两段
（`appStore.librarySync`），`syncPackageLibrary` 也接受 `AbortSignal`，
只差 UI 传 signal。

**验收**：E2E 扫描中途点取消 → 计数停止增长且提示已取消。

**已实现（2026-11-30）**：`library-sync.ts` 的每轮同步持有一个 `AbortController`，
新增 `cancelLibrarySync(root)` / `canCancelLibrarySync(root)`；
`syncLibraryOnce` 把 signal 透传给 `syncPackageLibrary`（它本来就在批次边界检查）。
状态条在扫描阶段显示下划线「取消」（20px 高的条里不用按钮底）；
store 增加 `syncCanceled`，取消后跳过依赖阶段并刷新计数——
**已完成的包保留在库里**，与 1.2.2 语义一致。

---

### B2 「检索缺失依赖」无数据源

（历史问题，已修复；下方「已实现」为准）`DownloadPage` 的 `missing` 标签有完整 UI
（左检索区 + 右 360px 侧栏），但最初 `missingDeps` 永远是空数组，`pickVar` 只弹「未实现」。

**原计划（已被下方实现取代，保留作决策记录）**：用
`capsule.presetDepsBegin/Get` 解析用户选的包/预设 → 与 `PackageDatabase` 的
`filename` 集合求差 → 填 `missingDeps`。这一步不需要新通道，半天可完成。

**已实现（2026-11-30）**：`analyzeMissingDeps()` 走完四步——选预设 →
`presetDepsBegin/Get` 收集引用 → 与 `queryPackages()` 的
`creator.packageName` 集合（小写归一，任一版本即算满足）求差 → 写入 `missingDeps`。
「导出缺失清单」按钮接 `path.saveTextFile`。

**取舍**：一次只选**一个**文件。契约里没有 `pathSelectFiles`（多选文件），
新增会动当前 182 通道基线与守卫；单选已够「我手上这个预设缺什么」这个主场景。

**2026-12-10 复核（取代上面的单选流程）**：`检索缺失依赖` 改为对扫描范围内的
**所有包**做完整性检查：读取 `packageDependencyTable` 的依赖串，按包名主干与
`queryPackages()` 的已安装集合求差，结果按包分组（包名 / 缺失数 / 详情），
支持搜索、全选/全不选、逐包勾选、导出 Excel（CSV）与发送到下载模块。
`包依赖下载` 的「添加包 / 添加预设」改用页内选择器（`VarPickerModal` /
`PresetPickerModal`），选完在标签内展示分析结果，不再走系统文件选择器。
见 `deviations.md` D-38；2026-12-11 由 D-62 按原版 `MissingDependencies` 重建。

---

### B3 缩略图压缩

**已完成（2026-12-01，用户选定 pick-and-compress）**。

- `services/thumbnails/index.ts`：`@jsquash/*`（WASM，非原生模块）解码 PNG/JPEG →
  256px 长边 → WebP q72；WASM 显式 `WebAssembly.compile` 后注入，避开 Node 下
  `fetch(file://)` 失败。
- `services/thumbnails/var-thumbnail.ts`：`var.getThumbnail` 先用
  `pickThumbnailEntry` 选封面（根 `screenshot|thumbnail` → 同名图 →
  `Saves/scene` → 根目录图 → 排除贴图关键词），>512 KB 才压缩；
  解码失败/超大（>32 MB）回退原图。
- `image.compressThumbnail` 从 `not_implemented` 改为真实实现；preload 暴露
  `api.image.compressThumbnail`。
- `ThumbnailResult.mime` 增加 `image/webp`，压缩结果带 `width/height`。
- 测试：`thumbnail-compress.test.ts` 9 条（选图优先级、PNG→WebP WASM 链路、
  64px 不放大、坏图回退、真实 ZIP 集成）；E2E 探针确认卡片 `src` 为
  `data:image/webp`（探针已删）。

**取舍**：不引入 `sharp`（保持无原生模块）；`@jsquash/*` 早已在依赖表中，
无新增依赖与出站请求。差异见 D-31。

---

### B4 LLM 调用 / 流式

`llm.testConnection` 真实现（只校验 https + 白名单），
`llm.callApi` / `callApiStream` / `testConnectionStream` 抛 `not_implemented`。

**计划**：实现非流式调用（`fetch` + 超时 + 失败分类），流式用
`ReadableStream` 逐块推送。**注意**：用户自填端点仍需过 `assertHostAllowed`，
这意味着白名单要支持「运行时追加用户显式配置的主机」——需要先确认这条
是否算合规例外。

---

### B5 统计页两个标签是占位

`DataStatisticsPage` 四标签：`overview` / `resources` 真数据，
`ratings`（评分标注）/ `trends`（趋势洞察）是占位。

**计划**：

- `ratings`：需要「人工评分记录」→ 可落 `CollectionDatabase.varAnnotationTable`
  （schema 已有 `filename, rating, updatedAt`，现在完全没用）。
- `trends`：需要跨时间快照 → 定期把 `Database: N` 与体积写进一张历史表。

**验收**：给 3 个包打分 → 重启后仍在；趋势验收已由 D-61 改为按 `metaCreateTime` 月份聚合。

### B5 完成情况（2026-11-30；趋势快照方案已被 D-61 撤回）

- **评分标注**：复用 `collectionDatabase.varAnnotationTable`（schema 里早有、一直没用），
  新增 `loadVarRatings` / `saveVarRating`。`rating <= 0` 是**删除记录**而不是存 0
  —— 存 0 会让「已评分数」把它算进去。读时过滤 0/越界/NaN 历史脏值。
  统计页显示平均星、1–5 星分布条、可搜索表格，星级可原地改。
- **趋势洞察**（已由 D-61 撤回）：原实现是每次扫描成功写一条快照
  （`total` / `bytes` / `duplicateBytes` / `creators`），相同则不写；
  D-61 起改为按 `basePackageTable.metaCreateTime` 的月份聚合，不再存快照。
- **快照放独立库** `StatisticsDatabase`（已由 D-61 撤回）：当时没有给
  `CollectionDatabase` 加表升版本，原因见 D-29；该库与写入逻辑已随 D-61 移除。
- 5 条单测（`ratings-trends.test.ts`：`<=0` 删除、钳位、脏值过滤、主干匹配、空文件名；
  统计四标签计算见 `statistics-model.test.ts`）。

---

### B6 差异批量结果没有 UI 消费

`capsule.varDiffEntriesBatch` 已实现并有单测，但页面不用它
（清理页只能一组一组看）。原版有「按差异筛选分组」。

**计划**：清理页工具栏加「批量对比所选组」→ 结果表 + 按状态筛选。
纯前端接线，一天内完成。

**已实现（2026-11-30）**：新增 `components/sweep/BatchDiffPanel.vue`，
挂在清理页重复标签下方（有组时显示）。一次对比全部可对比组（上限 500，
与主进程 `MAX_DIFF_BATCH_PAIRS` 一致），每组取前两个文件；
结果按「内容有差异 / 仅打包差异 / 完全一致 / 对比失败」四态分类并可筛选。
单组失败以 `{error}` 返回，不打断其余组。

**已补（2026-12-01）**：`capsule.varDiffEntriesBatchCancel` + 渲染层每次批量生成
`sessionId`；面板加「取消对比」，取消后显示「已取消」且不保留半批结果
（服务层抛 `aborted`）。原版批量不可取消，见 D-21。

---

## C. 假实现 / 死通道

### C1 五个 `app.get*` 通道从未被调用

`app.getCatalogItems` / `getFolderTree` / `getVarContent` / `getFilePrefs` /
`getDirectoryItems`——主进程一律返回 `[]`，preload 没暴露，渲染层零调用。

**建议**：确认它们在 1.2.2 的实际用途后二选一——实现，或从契约里删掉
（**删通道要同步 `CHANNEL_COUNT=182` 与契约测试**）。

**已处理（2026-11-30）**：**删除**。这 5 条从来没有消费方、也没有实现意图，
保留只会让契约数字虚高。`CHANNEL_COUNT` 182 → 178；随后新增
`fs.readTextFile` 与 `var.readText` 两条实通道，后为 **179**；K-5 新增
`classify.apply`，现为 **180**。
`PUSH_COUNT` 17 → 16（同期删掉从不发出的 `push.session.expired`）。见 D-27。

---

### C2 方案 / 合集备份导入导出

`backup.demand.save|open`、`backup.collection.save|open` 返回
`false` / `null`。常用文件夹的版本已完整实现（可作模板）。

**计划**：复用 `serializeCommonFolders` 的形状，把
`CollectionDatabase` / `DemandDatabase` 导出成 JSON + 导入合并。

**已处理（2026-11-30）**：`renderer/src/utils/backup.ts` 提供
`serializeCollectionBackup` / `parseCollectionBackup` / `serializeDemandBackup` /
`parseDemandBackup`；合集页与按需启动页各加「导出 / 导入」按钮，经
`path.saveTextFile` 落盘、`path.selectFile` + `fs.readTextFile` 读回。
导入按 id 合并（重复导入不产生重复项），格式错误抛 `BackupFormatError` 并给出原因。
**仍在渲染层**：数据本来就在 IndexedDB 里，主进程拿不到，搬下去只能靠大段 IPC 往返。

---

### C3 `systemCheckAdmin` 恒 false

**原版实测**（`dist/main/index.js`）：

```js
powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass \
  -Command "[bool]([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)"
// 失败则回退 fltmc.exe：status 0 → true，5 → false，其它/null
```

**本仓现状**：`() => false`，于是「按需启动」的环境检查**永远报管理员未启用**。

**计划**：照抄上面的判定（`execFileSync` 传参，不拼命令行），
并把 `null`（探测失败）与 `false`（确定非管理员）分开返回。

**已实现（2026-11-30）**：`execFile`（异步，不阻塞事件循环，与性能计划 P7 同批）
+ 进程内缓存 + 并发去重。返回 **`boolean | null`** 三态；
`DemandPage` 只在 `admin === false` 时报问题——探测失败时骗用户去提权比不提示更糟。

---

### C4 `systemIsDarkMode` / `systemCheckVarExist`

- `systemIsDarkMode` 恒 `true` → 应读 `nativeTheme.shouldUseDarkColors`。
- `systemCheckVarExist` 恒 `false` → 应查目录下是否有 `.var`。

都是几行改动。**注意**：`varfile` 目前不消费后者，先接再改。

**已实现（2026-11-30）**：`system.isDarkMode` 改读 `nativeTheme.shouldUseDarkColors`；
`system.checkVarExist` 改成真读 `<dir>/AddonPackages` 下一层是否有 `.var`
（与原版语义一致：问的是「这是不是一个 VaM 安装目录」，不是「整库有没有包」）。

---

### C5 索引同步只在渲染层

1.2.2 的 `startInitialPackageSync()` 在主进程语义里，且有 `backgroundTasks`
队列（可并行多个任务、可取消、状态条统一渲染）。

本仓在 `appStore.hydrate()` 里触发渲染层同步：窗口关闭即中断，
且「扫描中」状态不跨页共享（VAR 页自己又有一份 `syncing`）。

**计划**：把队列状态提到 pinia 的独立 store（`useSyncStore`），
VAR 页/状态条/清理页共用一份；如需跨窗口存续再考虑下沉主进程。

### C5 完成情况（2026-11-30 基线，2026-12-01 补状态条任务）

用户选了这一项，但核查后**原始问题已经不存在**：

- 计划里说的「VAR 页自己又有一份 `syncing`」在 P10 就删掉了。现在全仓只有
  `appStore.syncState`（`phase: idle | scanning | dependencies`）这一份进度，
  VAR 页 `isSyncing` 读它、取消按钮读 `syncCanceled`；状态条任务由同一轮
  同步写入 `backgroundTasks`。
  已用 `rg 'syncing'` 全仓确认没有第二处私有标志。
- 「状态提到独立 store」没做，因为没有必要：`syncState` 已在 app store 里，
  再拆一个 `useSyncStore` 只会多一层跳转。状态条与 VAR 页共用同一实例
  （pinia 单例），跨路由天然一致。
- **2026-12-01 补状态条任务段**：`appStore.backgroundTasks` 按 1.2.2 的
  `addOrUpdateBackgroundTask` / `updateBackgroundTask` 语义按 id 合并，
  成功后移除、失败保留；所有 UI 触发的同步（启动、VAR 刷新、下载完成、
  清理/分类后）统一走 `runLibrarySync`，任务与页面的 `isSyncing` 读同一轮。
  批次序号保证切库/重扫时旧批次收尾不会覆盖或删掉新任务。
- **2026-12-01 补「点击查看详情」弹窗**：按 1.2.2 的 `ScanDetailModal` 结构
  做步骤条（遍历库目录 / 解析与索引 / 完成）、进度、状态、错误/跳过、当前项和
  逐包日志表格（状态/文件/信息，最近 500 条）；「重新扫描」走清空包索引 +
  全量重扫；「暂停/继续」在批次边界生效，暂停期间同步 Promise 保持挂起，
  恢复后接着写索引，不丢已完成的批次。

**没做、且明确记录为不做**：把同步循环搬到主进程。理由：
1. 单窗口应用，窗口关掉应用就退出，主进程没有「比渲染层活得更久」的场景；
2. 搬运后每次进度更新都要走 IPC（当前扫描 4,140 个包会产生数千次进度事件），
   而现在的实现是渲染层内同步调用，零 IPC；
3. 原版「可跨窗口共享的背景任务队列」是多窗口架构的产物；本仓只做渲染层
   单窗口任务列表，不做跨窗口共享/关窗续跑。

如果将来要做**多窗口**或**窗口关闭后继续扫描**，再按计划下沉主进程，
届时状态形状（`phase/done/total/current`）与推送通道可原样复用。

---

### C6 推送事件大面积空转

17 条推送里真正会发出的只有 2 条：`push.fs.watcherEvents`（文件监听）和
`push.download.message`（差异批量进度复用），其余 15 条从不发出。

preload 只暴露 3 条订阅（`download.percent` / `finished` / `skipped`），
而主进程从未发过这三条——**订阅了也没有事件**。`push.fs.copyFilesProgress`、
`push.session.expired` 既不发也不订。

**计划**：A1 落地时一并接线；`copyFilesProgress` 可由
`services/fs-transfer` 的进度回调直接推；`session.expired` 在本仓无会话语义，
可考虑从契约里删（要同步 `PUSH_COUNT=17`）。

**已完成（2026-12-01，随 A1）**：

- 14 条下载推送由 `ipc/download.ts` 在队列事件上发出（500ms 聚合；
  percent / speed / eta / filename / message / retrying / skipped / finished 等）。
- `push.fs.copyFilesProgress` 由分类执行（`ipc/classify.ts`）发出；
  `push.fs.watcherEvents` 由文件监听（`ipc/watcher.ts`）发出。
- `push.session.expired` 已从契约删除，`PUSH_COUNT` 17 → 16（D-27）；
  契约里 17 条推送均有发送点（新增服饰扫描进度），preload 订阅与主进程发送逐条对应。

**2026-12-09 补齐**：`push.fs.watcherEvents` 此前虽然「会发出」，但**没有订阅方**——
preload 未暴露 `fs.watch*` 与 `onWatcherEvents`，渲染层零调用，主进程也没人注册库根，
整条链路是死的（用户拖入 `.var` 后界面不更新）。现已接通：

- preload 暴露 `fs.watchPaths / addWatchPath / removeWatchPath / onWatcherEvents`；
- store 在 `hydrate` 与库根增删时调 `fs.watchPaths`（重置语义），收到事件后
  2 秒防抖触发 `runLibrarySync`（正在扫描时跳过）；
- 主进程按原版语义过滤：只上报 `.var`，忽略 `link-packages/`、`link-folders/`、
  `depend/`，按路径去重后 1 秒节流成批推送；过滤规则抽到
  `services/watch/filter.ts` 并单测（9 条）；
- E2E `audit-alignment.spec.ts` 造外部写入 → 状态条 `Database: N` 自动 +1。

---

## D. 明确不做（合规）

| 项 | 依据 |
| --- | --- |
| 顶栏「建议」反馈入口（指向 github.com） | 出站白名单只允许固定主机，不含 github.com，D-05 |
| 会员徽章 / 赞助入口 / 购买引导 | 合规边界，D-09 |
| 从原版复制美术资源、加密协议、授权逻辑 | AGENTS.md 合规边界 |

---

## E. 建议执行顺序

```mermaid
graph LR
  subgraph 第一批[第一批：无需决策]
    A2[A2 预设写操作]
    A3[A3 收藏写入]
    A8[A8 清空数据库]
    C3[C3 checkAdmin]
    C4[C4 系统探测]
    C5[C5 同步状态统一]
    B1[B1 取消按钮]
    B2[B2 缺失依赖]
    B6[B6 差异批量 UI]
  end
  subgraph 第二批[第二批：大件]
    C6[C6 推送接线] --> A1[A1 下载管线]
    A6[A6 变形探测] --> A4[A4 清理三标签]
    A4 --> A5[A5 自动选择]
    A7[A7 服饰 .vam]
    B5[B5 统计标注与趋势]
  end
  A3 --> A8
  C5 --> B1
  A2 --> A3
  B3[B3 缩略图压缩] -.需决策.-> A1
  B4[B4 LLM] -.需决策.-> A1
```

**第一批（可直接开工，无需决策）**：A2、A3、A8、C3、C4、C5、B1、B2、B6。
合计约 5–6 天，覆盖「按钮点了没反应」「环境检查永远报错」「清空数据库是假的」
三类最刺眼的不一致。

**第一批进度（2026-11-30）**：A2、A3、A8、C3、C4、B1、B2、B6 **已完成**；C5 已按最小改动完成。

**第二批**：C6 接线 → A1（下载）、A4 的 `old`/`unused` 两标签、A7、B5。

**仍需决策 / 待开工**：A/B/C 三批已全部收口；服饰 C-2…C-7 与
AddonPackages 自动分类 K-1…K-7 已完成。剩余项只有已登记的刻意差异
（`deviations.md` D-xx）与兼容占位通道（D-34），不再是功能缺口。

---

## F. 现状核对表（避免重复劳动）

已对齐、不要再改的：

| 能力 | 状态 |
| --- | --- |
| IndexedDB 5 库 / 表 / 版本 / 索引串 | 与 1.2.2 逐字一致，`db-schema.test.ts` 守护 |
| 状态条 `Database: N` + 后台任务段 | 已对齐（B1 取消按钮 + 2026-12-01 任务列表/详情弹窗） |
| 启动期索引同步 | 已实现（分批提交，边扫边涨） |
| VAR 列表无 500 上限 | 已修，E2E 用 520 个包验证 |
| 依赖解析三态（off/full/fallback） | 真实现 |
| VAR 差异对比（单组 + 批量） | 真实现（批量结果已接 UI，B6；支持取消） |
| 预设扫描 + 依赖缺口 | 真实现（A2 写操作已补） |
| 预设卡片缩略图 | 真实现（同名 `.jpg` → JPEG data URL，原版语义） |
| 服饰索引（`.vam` 粒度 + 变体） | 真实现（标签旁车 P8；跨包 uid 只检测不合并） |
| 场景引用检查 | 真实现（选场景 JSON → 按 internalId 分存在 / 缺失 / 已关闭） |
| 下载管线（Hub / 队列 / 续传 / 浏览器批次） | 真实现（白名单内，D-30） |
| 缩略图选图与压缩 | 真实现（WebP 256px，D-31） |
| LLM 调用 / 流式 | 真实现（端点自填，D-28） |
| 统计评分标注 / 趋势洞察 | 真实现（B5，D-29） |
| AddonPackages 自动分类 | 真实现（K-1…K-7，D-32） |
| 常用文件夹备份导入导出 | 真实现 |
| 文件搬运（可中断 / 跨卷回退） | 真实现 |
| 路径守卫 / 出站白名单 / CSP | 真实现 |
| 主题 / 语言 / 主色 / 状态条灰底 | 真实现 |
| 应用图标（自绘 + 生成脚本） | 已完成 |
