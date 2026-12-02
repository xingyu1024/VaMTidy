# 与 vambox 1.2.2 的刻意差异

本仓目标是与 1.2.2 **行为等价、界面一致**。以下差异是**有意为之**，每条都记录
取舍理由与影响面。除本表所列之外，任何行为偏差都视为缺陷。

取证母体：`F:/vambox-v1.2.2/resources/app.asar`（`package.json` 内 version = 1.2.2，
大小 152,380,631 B，asar 内共 7,062 个文件，其中 `dist/` 应用层 99 个）。

> **尚未对齐的功能缺口**（实现了但假、或压根没实现）不登记在这里，
> 见 [`alignment-plan.md`](./alignment-plan.md)：那里按「原版做法 / 本仓现状 /
> 差在哪 / 验收方式 / 工作量」逐项列出。本文件只收**决定不做**的差异。

---

## D-01 preload 由「全透传」改为「白名单桥」

| | 原版 1.2.2 | 本仓 |
| --- | --- | --- |
| preload 体积 | 15,022 B | 构建产物约 20 KB（含契约内联） |
| 暴露面 | `contextBridge` 暴露 `electron`（含完整 `ipcRenderer`）+ `api` | 暴露 `electron`（toolkit）+ `api`（按契约生成的方法） |
| 可调用通道 | 渲染层可 `invoke` 任意通道（100+） | 只可调用 `api.*` 中声明的方法 |

**理由**：全透传使渲染层可绕过任何 UI 约束直呼文件删除、写配置等敏感通道，
且无法静态校验参数形状。白名单桥让「新增通道必须先进契约」成为硬约束，
并用 `apps/desktop/tests/contract/preload-whitelist.test.ts` 守住。

**影响**：渲染层不能 `window.electron.ipcRenderer.invoke(任意字符串)`。
所有调用改走 `renderer/src/api`。对行为无可观测差异，对扩展性有正面影响。

---

## D-02 业务路由为 17 条，不含 addon / localization

上一轮草案记录「19 条业务路由，含新增 `addon` 页与隐藏 `localization` 页」。
对 1.2.2 母体实测结果与之不符：

```
renderer 入口 chunk（4,869,260 B）内：
  const HIDDEN_MENU_ITEMS = [];        ← 无隐藏项
  menuRouteConfig → 3 分区 / 17 叶子：
    launch    : start, gameBody, demand, hub, dataStatistics, updates
    resources : libraryDir, varfile, collection, download, clothing,
                sweep, preset, favorites
    more      : setting, theme, about
  'navigation.items.addon' / 'navigation.items.localization' 出现次数 = 0
  'translation:' 通道出现次数 = 0
```

结论：`addon` / `localization` 是 **1.2.1** 的形态，1.2.2 已移除。
本仓按 1.2.2 实现 17 条，AGENTS.md 已同步修正。

**影响**：无。若后续需要 `addon` 能力，`sweep` 页已覆盖「附加包清理」语义。

---

## D-03 会员 / 会话 / 门控 / 胶囊全部本地化

原版这四组通道背后是 Ed25519 验签、machine-id 设备指纹、7 天离线宽限、
服务端下发的 `authorizedRouteIds`，以及按功能项切分的页面门控
（`preset-member` / `statistics-member` / `clothing`）。

**完整付费功能清单与四层判定链路**（3 个会员页 + 5 类按次下发的 WASM
胶囊能力、错误码、服务端接口面）见 [`membership-paywall.md`](./membership-paywall.md)。
该文是只读取证记录，不含可复用的密钥或复刻步骤。

**这些能力的自研方案**（分层、缓存、分页、预算、测试对拍、实施顺序）
见 [`capability-design.md`](./capability-design.md)。要点：五项能力全部是
「读 ZIP 元数据/文本 → 纯函数计算」，不需要网络或原版胶囊；其中预设依赖解析
原版本就留有免费明文实现。

**界面与视觉设计**（令牌实测值、5 页布局骨架、状态矩阵、可度量优化点）
见 [`ui-ux-design.md`](./ui-ux-design.md) §13.2：**赞助相关界面一律不做**
（浮层、锁角标、渐变标签、报价入口、演示态赞助链接）。理由是本仓功能本地
全可用，展示购买入口只会让用户误以为需要付费解锁。

本仓按 AGENTS.md 合规边界不实现、不绕过，改为**本地恒放行**：

| 原版通道 | 本仓行为 |
| --- | --- |
| `c:a1`–`c:a7`（会员状态、凭据、会话） | 恒返回 `tier: 'full'`, `signedIn: true`, `source: 'local'` |
| `c:b1`–`c:b2`（引导策略） | 恒返回「无需更新/无需安全检查」 |
| `c:b3`（授权路由） | 返回全量 17 条 route key |
| `c:g1`–`c:g7`（页面门控） | 恒 `unlocked: true`，feature 列表保留原版形状 |
| `c:p1`–`c:p10`（能力胶囊） | 直接可用，返回空/成功占位 |

**影响**：功能全部可用，但**没有**账号、支付、
兑换码、恢复购买的真实行为，也**没有**任何赞助相关界面（见 D-09）。
`account:*` 13 条通道返回 `local: true,
serverAvailable: false` 的明确状态，不伪造成功。

---

## D-04 错误码显式化

原版把内部错误压成公共文案（部分经混淆），渲染层只能靠字符串匹配。
本仓用三段式 `{ code, message, hint }`，`code` 取自 `ERROR_CODE` 枚举（14 个）。

**影响**：错误提示文案不同（自主撰写）；UI 分支可按 `code` 判定，
比原版更可靠。IPC 失败一律走 `{ ok: false, error }` 信封，不抛裸异常。

---

## D-05 网络只允许两个主机

原版实测端点：`http://vambox.top:3000`、`http://159.75.111.154:3000`、
`http://localhost:3000`（私有）、`https://hub.virtamate.com/citizenx/api.php`、
`https://www.vamhub.com/`、`https://api.github.com/...`。

本仓白名单**仅两个**，且强制 https：

- `hub.virtamate.com`（VaM 官方 Hub API，公开只读）
- `api.github.com`（自身 releases 更新检查）

其余一律抛 `host_not_allowed`。见 `main/net/whitelist.ts` 与
`tests/unit/net-whitelist.test.ts`（含后缀拼接攻击用例）。

**影响**：不连原版私有服务端（合规要求）。Hub 页以 `webview` 展示官方站点，
登录与购买在用户浏览器中完成。

---

## D-06 配置键改为正向白名单

原版用 5 个短码键（`s:c1` credential、`s:d1` deviceIdentity、`s:t1` trustedClock、
`s:n1` netLineSelect、`s:a1` asarHashCache）加敏感键黑名单。

本仓只保留 17 个自主命名的用户偏好键（`app.gameRoots`、`ui.theme`、`download.concurrency` …），
写入前校验 `isAllowedKey`，未登记键抛 `invalid_argument`。

**影响**：不兼容原版配置文件（也不需要——不读取原版配置）。
原版授权类键（credential / deviceIdentity / trustedClock / asarHashCache）**不实现**。

---

## D-07 所有写操作过路径守卫

原版 `path:*` 通道对任意路径开放，仅靠 UI 约束。本仓在 main 侧统一守卫：

```
isInside(parent, child)  → normalize + relative 判定
assertInsideAny(roots, path) → 必须落在某个已配置库根内
```

路径判定**禁止字符串前缀比较**（否则 `C:\VaM` 会错误匹配 `C:\VaM2`），
有 13 条测试覆盖，含 `..` 穿越与兄弟目录用例。

**影响**：越界写入被拒绝并返回 `path_outside_root`，附带可执行提示。

---

## D-08 不打包提权程序

原版随包附带 `elevate.exe`（107,520 B，2019 年构建）用于提权创建软链。
本仓不引入第三方提权二进制：软链创建失败时返回 `{ ok: false, reason: 'EPERM' }`，
UI 侧引导用户「改用复制」。

**影响**：未开启开发者模式 / 非管理员时，依赖安装只能走复制（更占空间）。

---

## D-09 账号与支付不实现，且不留赞助界面

`account:*` 13 条通道全部返回本地模式状态，不做真实注册、登录、下单、
支付、兑换码、恢复购买。**界面上不放任何赞助相关内容**：没有赞助浮层、
没有「立即购买/查看定价」、没有会员锁角标、没有渐变会员标签、没有
「了解赞助」链接。原版把内部 feature ID（如 `member-workbench`）当标签
渲染的做法也已移除——那是标识不是文案。

**修订记录**：本条早期版本写的是「保留入口与表单形态」，实施时改为
「完全不留赞助界面」。理由是功能在本地全部可用，展示购买入口会让用户
误以为需要付费才能解锁，反而制造困惑。

**影响**：与原版付费流程不等价（合规要求，不可绕过），且界面比原版少
一组购买入口——这是有意的信息减法，不是缺失。

---

## D-10 路由全量安装，不做动态授权

原版启动后由 `installAuthorizedBusinessRoutes(routeIds)` 动态 `addRoute`，
未授权路由不注册。本仓一次性注册全部 17 条 + 17 条 compat 跳转，
`/section/leaf` 与 `/leaf` 均可直达（与原版 compat 路由形态一致）。

**影响**：不存在「未授权页面 404」的状态。启动顺序仍保留
`/loading` → 无库根则 `/hello` 引导 → 业务页，与原版一致。

---

## D-11 持久化与 1.2.2 同构：Dexie + IndexedDB（2026-11-30 改）

**原版实测**：1.2.2 渲染层用 Dexie 4.2.1（`package.json` 生产依赖
`dexie: ^4.2.1`）+ IndexedDB，共 5 个库：

| 库 | 版本 | 表 | 索引（照抄） |
| --- | --- | --- | --- |
| `CommonDatabase` | v1 | `gameDirectoryTable` / `commonFolderTable` | `id,name,gamePath,vamPath,addonPath,isValid,isTransfer,isNTFS` / `id,name,path,game_id,created_at` |
| `PackageDatabase` | v5 | `addonLibraryTable` / `basePackageTable` / `packagePathTable` / `packageDependencyTable` | `basePackageTable` 为 `++id,fileHash,...,thumbnailPath,[author+packageName]` |
| `DemandDatabase` | v4 | `demandPlanTable` / `demandGroupTable` / `demandUsingPlanTable` | 见 `db/schema.ts` |
| `PresetDatabase` | v3 | `basePresetTable` | `filepath,filename,gameId,type,ext,packages_count,created_at,modified_at,dependencies_loaded` |
| `CollectionDatabase` | v4 | `collectionTable` / `collectionGroupTable` / `collectionItemTable` / `dynamicRuleTable` / `varAnnotationTable` / `tagDefinitionTable` | 见 `db/schema.ts` |

取证：`app.asar` 入口 chunk `dist/renderer/assets/index-DEu1EM7a.js`
（4,869,260 B，由 `dist/renderer/index.html` 的 `<script type="module">` 直接加载），
混淆串按数组还原后得到上述 schema 字面量；磁盘
`%APPDATA%\vambox\IndexedDB\file__0.indexeddb.leveldb\` 共 13 个数据文件、
27,237,416 B，其中只有 `PackageDatabase` 被真正打开过（库名出现 111 次，
其余 4 个 0 次——Dexie 懒打开）。

旧版本条目写的「73 个 renderer chunk、应用层 Dexie 实例化 0 次」是**错的**：
`dist/renderer/assets` 实为 60 个 `.js`，当次扫描漏掉了唯一被加载的入口 chunk，
`strings` 命中的只是 Dexie 自带的 README。

**本仓处理（已改）**：`apps/desktop/renderer/src/db/` 按上表 1:1 建库，
`dexie` 锁 **4.2.1**（与原版同版本，不是 ^4.4）。数据来源换成我们自己的解析，
表结构不做任何「优化」：

| 库 | 写入口 | 说明 |
| --- | --- | --- |
| `CommonDatabase` | `syncGameDirectories` / `saveCommonFolders` | 库根从 electron-store 镜像进来（主进程仍是路径守卫唯一来源）；常用文件夹以 IDB 为正本，electron-store 那份只做一次性迁移 + 镜像回写 |
| `PackageDatabase` | `syncPackageLibrary` | 按 mtime 增量；坏包写 `parsingStatus: 'Failed'` 但**保留行**；磁盘上消失的包连同 path/dependency 行一起删；**每 200 个包提交一次**，状态条 `Database: N` 边扫边涨 |
| `PresetDatabase` | `replacePresets` | 每次重扫整库替换；`dependencies` 存在扩展字段里，供离线算缺口 |
| `CollectionDatabase` | `saveCollections` | 合集/分组/成员三表，成员写 `collectionItemTable`（`[collectionId+varFilename]` 复合索引） |
| `DemandDatabase` | `saveDemand` / `saveUsingPlans` | 方案/分组 + 按库根的「使用中方案」；原版 `demandUsingPlanTable` 已接 |

**同时消掉的旧缺陷**：`VarFilePage` 原先 `files.slice(0, 500)` 现场解析，
**超过 500 个 VAR 的库会少列**；现在列表一律查 `basePackageTable`，E2E 用
520 个包验证总数不再截断。

**仍存的差异**：

| 项 | 原版 | 本仓 |
| --- | --- | --- |
| 索引写入范围 | 只索引 `AddonPackages` 下的 VAR | 同 |
| 服饰缓存 | electron-store 单键 `clothing-items-cache`（14.5 MB 字符串） | `userData/clothing-index.json` 独立文件（D-25） |
| VAR 中央目录缓存 | `packagePathTable.fileHash` 等 | 另有 `userData/cache/manifests/<sha256>.json`（D-11 旧实现保留，供 diff/依赖复用） |
| `addonLibraryTable` | 每个 VAR 库一行 | 只保留当前库根一行 |

**理由**：用户要的是「和 vambox 一样」，那就同一套库、同一套表、同一套版本号——
`%APPDATA%/VaMTidy/IndexedDB` 与 `%APPDATA%/vambox/IndexedDB` 从此同构，
schema 变更也会在两边同样报 `VersionError`，不会出现「本仓能跑、原版打不开」。

**影响**：`userData/IndexedDB/` 现在会被创建（E2E 断言库名与版本）；
`config.json` 不再承载合集/方案/常用文件夹的完整数据，体积回落。

---

## D-12 界面视觉重做（U10）

**原版行为**：1.2.2 的页面视觉由自身 CSS chunk 定义（顶栏 56px、固定 20px
底部状态条、主色下划标题标记、缩略图卡片网格、KPI 卡 + 环图、骨架屏等），
详见 `ui-ux-design.md` §14.1 的实测表。

**本仓处理**：U10（2026-11-24）按实测值重做全部 22 页视觉，令牌、
组件规格与动画时长均照实测落地。以下 4 处为**刻意保留的差异**：

| 项 | 原版 | 本仓 | 理由 |
| --- | --- | --- | --- |
| hello 页插画 | 自带人物插画美术资源 | 自绘图标 + 主色圆底占位 | 合规：不复制原版美术 |
| 内容区滚动 | 整体滚动（工具栏会滚出视野） | 工具栏/底部条常驻，仅主体滚动 | O-1 效率改进 |
| 清理页布局 | 三步同屏需滚动确认 | 左栏选项 + 右区结果 + 常驻汇总 | O-2 降低误删风险 |
| 统计图表 | ECharts 多图 | KPI/环图/占比条，数据来自本地递归扫描 | 静态聚合不引入图表库；趋势与标注已实现（2026-12-01） |

**影响**：用户可感知（观感与信息密度不同），不涉及契约与授权，无合规风险。
两处优化（滚动、清理布局）是既有 U2/U4 决策的延续，已在前文登记。

---

## D-13 外壳布局改为两级菜单（U11）

**原版实测**（2026-11-24，CDP 读取 1.2.2 计算样式，窗口 1184×761）：

| 区域 | 实测值 |
| --- | --- |
| `.app-header` | 通栏 1184×56、`position: sticky`、`-webkit-app-region: drag`；左侧「汉堡 28×28 → logo 16px/700 → 水平菜单」，项高 42、内容 `padding: 0 20px` |
| `.app-sider` | **只渲染当前分区的二级菜单**，160px（折叠 64）、`top: 56px`；项高 42、`padding-left: 32px`、图标 24px、非活动 `opacity .72` |
| 分区切换 | 顶部水平菜单点击即跳到该分区 `defaultChild`，侧栏整段替换 |
| 激活态 | 主色文字 + `::before` 主色 10% 背景（实测 `rgba(255,118,146,.1)`，左内缩 8px、圆角 4px） |
| `.app-content` | `padding: 0`，各页 `.inner-content` 自己给 `24px` |
| `.app-bottom` | 高 20px、**主色实底 + 白字 12px/500** |
| 页面标题 | 32px ExtraBold（`.title-text.fontsize-32`）、下划条 `bottom 6px / 12px 高 / 圆角 12 / opacity .75` |
| 页内卡片 | Naive `n-card`，白底 + **1px 边框 `rgb(239,239,245)`** + 圆角 4px |

**本仓处理**：U11 按上述实测重做外壳与页内版面。

1. 顶栏改为**通栏**，承载汉堡 + Logo + 3 个分区的水平菜单 + 右侧动作；
   弃用「左侧品牌区 + 右侧面包屑顶栏」的两段式。
2. 侧栏改为**只显示当前分区的二级菜单**，宽 160（折叠 64）、项高 42、
   `root-indent 32`；弃用 208px 的三分区折叠树。
3. 底部状态条改为主色实底 + 白字（原为卡片底 + 灰字）。
4. 内容区统一 24px 内边距（原为 20px），由外壳一处提供。
5. 页面标题字号 22px → **32px**，`h1` 语义保留（E2E 与无障碍按 `h1` 找标题）。
6. 新增 `components/common/Panel.vue`：1px 边框 + 圆角 4px 的内容卡片。
   列表页的「工具栏 / 结果区 / 底部条」各自成为一张卡片，修复此前控件
   摊在背景上、版面显得「散」的问题；`SettingsCard` 同步补上边框。
7. 表单页去掉 720px 宽度上限（原版设置/主题/关于/更新均为通栏卡片）。
8. 磁贴网格 `auto-fill` → `auto-fit`，修复单库根时卡片只占半行。

另修复一处既有缺陷：`menu-icons.ts` 原先按**路由名**查图标表（表键是图标名），
导致侧栏图标全部落到 `dot` 兜底、显示成一排小圆点；现改为按 `MenuChild.icon` 取。

**刻意保留的差异**（沿用 D-12 的既有优化，未回退）：

| 项 | 原版 | 本仓 | 理由 |
| --- | --- | --- | --- |
| 内容区滚动 | 整体滚动，工具栏会滚出视野 | 仅主体滚动，工具栏/底部条常驻 | O-1 |
| 清理页布局 | 标签页 + 三块通栏卡片 | 左栏扫描选项 + 右区结果 | O-2 |
| 顶栏右侧动作 | 启动游戏 / 建议 / 主题 / 赞助 | 启动游戏 / 设置 | 不做赞助入口（D-09） |

**影响**：用户可感知（版面结构变化），不涉及契约、IPC 与授权，无合规风险。
`SidebarFooter` 与 `ListPageLayout` 两个组件因新外壳失去引用，已删除。

---

## D-14 无障碍与减少动画偏好

原版界面是本轮的视觉母体，但未把 WCAG AA 对比度、控件状态播报与
`prefers-reduced-motion` 作为本轮复刻目标。本仓在保持既有布局、配色方向与
交互结果不变的前提下，补充以下可访问性处理：

| 项 | 本仓处理 | 影响 |
| --- | --- | --- |
| 浅色主题文字 | 主色文字使用满足 AA 的深色变体；三级文字提高到 60% 黑色透明度 | 文字颜色略有变化，信息与布局不变 |
| 主色填充前景 | 按黑/白对比度自动选择 `--vt-on-primary` | 默认粉色仍为黑字；部分自定义主色会改为白字 |
| 焦点与键盘 | 统一 `:focus-visible` 焦点环；搜索框有可访问名称；卡片/表格切换按钮名称固定，由 `aria-pressed` 表达状态 | 键盘与读屏体验改善 |
| 减少动画 | 响应系统减少动画偏好，停用页面过渡与卡片扫光 | 动效偏好用户的界面保持静态 |
| 自动主题 | `auto` 模式响应系统深浅色变化，Naive 主题与 CSS 令牌同步更新 | 系统切换后即时生效 |

**理由**：可读性、键盘操作与动效偏好属于跨页面的一致体验，不应依赖用户
自行适应低对比度或动态效果。E2E 覆盖 1100×600 / 1600×900 两种尺寸、深浅
主题、内部滚动与真实卡片/表格切换。

**影响**：不涉及菜单、IPC 契约、业务数据或授权；仅文字颜色、焦点反馈、
按钮状态播报与动效策略有可感知差异。

---

## D-15 依赖文本上限与 ZIP64 支持边界

**原版行为**：依赖扫描按包内文本条目读取，本轮未对单条目大小做统一实测上限；
ZIP64 行为不在已取证的 1.2.2 常规 VAR 样本范围内。

**本仓处理**：

- `.json/.vap/.vaj/.clothingplugins` 依赖文本条目与独立预设文件上限为 **8 MB**。
  包内超限条目计入 `skipped` 后继续；独立预设超限返回 `badFormat`，避免把超大文件
  一次性读入渲染进程所依赖的主进程内存。
- 自解析中央目录遇到 ZIP64 哨兵值时明确报错「暂不支持 ZIP64 中央目录」，
  不把 sentinel 当作真实偏移或大小继续读取。

**理由**：8 MB 覆盖常规预设/场景/meta 文本，同时为异常包设置明确的内存边界；
ZIP64 需要额外的扩展记录解析与真实样本对拍，不能靠猜测偏移实现。

**影响**：超过 8 MB 的依赖文本不会被完整扫描；ZIP64 包的清单/依赖读取会失败。
普通非 ZIP64 VAR 与预设不受影响。后续解除限制前需补真实样本与边界测试。

---

## D-16 安全加固：单命名空间桥、真实 CSP、受控外链与 webview

**原版行为**：preload 用 `@electron-toolkit/preload` 同时暴露 `electron` 与 `api`
两个命名空间，前者含完整 `ipcRenderer`（可 invoke 任意通道）与 `process.env`；
渲染层 CSP 只在 `index.html` 声明了 `style-src`（缺 `default-src` 等于其余指令
不设限）；`setWindowOpenHandler` 对任意 scheme 直接 `shell.openExternal`；
`webview` 未做 attach 校验。

**本仓处理**：

| 面 | 处理 |
| --- | --- |
| preload 暴露面 | **只暴露 `api`**。不再引用 `@electron-toolkit/preload`；应用元信息走 `api.app.versions()` |
| CSP | `default-src 'self'` + `script-src 'self'` + `object-src 'none'` + `base-uri 'none'` + `form-action 'none'`；`frame-src` 仅 `https://hub.virtamate.com`；仅保留 `style-src 'unsafe-inline'`（Naive UI CSS-in-JS 所需） |
| 外链 | `will-navigate` / `setWindowOpenHandler` 统一过 `net/whitelist.ts` 的 `isHostAllowed`；非白名单直接拦截并记日志 |
| webview | `will-attach-webview` 校验 origin 仅允许 Hub，并强制删除 `preload`、关闭 `nodeIntegration`、开启 `contextIsolation` 与 `sandbox` |
| 权限 | `setPermissionRequestHandler` 一律拒绝（摄像头/通知/地理位置等） |
| 配置键 | `ui.primaryColor` 登记进 `STORE_KEY`；渲染层禁止裸键字符串（契约测试守护） |

**理由**：白名单桥（D-01）的约束力取决于「渲染层只有 `api` 一个出口」。
只要 `electron` 命名空间在场，一条
`window.electron.ipcRenderer.invoke('account.userRegister')` 就能调用**未桥接**
的通道，D-01 等于失效——这是本轮 review 用运行时探针实测到的（非推测）。

**影响**：渲染层无法再访问 `window.electron` / `process.env`。现有 17 个页面
均未使用它们，无功能回退。`frame-src` 收窄后，hub 页 webview 仍是唯一合法
嵌入目标；若未来要嵌其它站点，必须同步改 `ALLOWED_WEBVIEW_ORIGINS` 与 CSP。
E2E 见 `tests/e2e/security-persistence.spec.ts`（6 条）。

---

## D-17 文件传输语义：可中断、跨卷可移动、删除不谎报

**原版行为**：复制/移动由主进程串行队列执行，取消信号只置标志位、逐文件检查后
中止；`fs:move-files` 直接用 `rename`。

**本仓处理**：

- 复制走 `createReadStream → createWriteStream` 的 `pipeline` + `AbortSignal`，
  每批独立 `AbortController`；取消或失败时删除目标，避免库目录留下残片。
  不使用 `fsPromises.copyFile`——它不接受 signal，开始后无法中断。
- 移动优先 `rename`；仅 `EXDEV`（跨卷）回退为「复制 + 删源」。
  `EPERM`/`EACCES`（文件被 VaM 或杀软占用）不回退，直接报错。
- 删除区分「已删除」与「本来就不存在」：`ENOENT` 返回 `false`，
  `fsDeleteFiles` 额外给出 `missing` 计数。旧实现用 `rm({force:true})`
  把不存在也计入已删。
- preload 补齐 `copyFilesAbort` / `moveFilesAbort` / `deleteFilesDetailed`。

**理由**：`copyFile` 无法中断、`rename` 跨卷必失败、`force:true` 掩盖不存在——
三者都会让「清理/移动」类操作给出与事实不符的结果。

**影响**：`fsCopyFiles` / `fsMoveFiles` 返回 `{ done, skipped, aborted, failed }`
（旧形状是 `{ copied | moved, failed }`），`fsDeleteFiles` 增加 `missing`。
清理页删除调用 `fsDeleteFilesDetailed`，逐项区分成功、不存在与失败；失败项
保留在内存扫描结果中，不会被误报为已删。单测见
`tests/unit/fs-transfer.test.ts`（9 条）。

---

## D-18 清理页首版采用最新版本优先，未实现完整自动选择信号

> **2026-12-01 更新：已撤销**。A5 已实现完整自动选择（保存目录命中 → 剔除待删目录
> → 体积偏好 → 路径序兜底），清理页已接入。

**原版能力**：自动选择综合保存目录命中、删除目录优先级、体积偏好与路径顺序，
属于 `capsule.autoSelect` 的 P5 能力；本轮没有复刻其授权或胶囊实现。

**本仓处理（2026-11-25，用户确认）**：

- 递归扫描当前库根，按小写作者 + 包名归组；可选把同版本副本分开。
- 默认保留数值版本最高者，同版本优先 `.latest`，再按路径稳定排序。
- 每组可手动改选保留项；删除计划只包含组内非保留项并去重。
- 开启依赖复核时，拒绝删除某个作者 + 包名组合的最后一个副本。
- 无法解析的文件名与软链接文件不进入删除组；软链接目录不递归。
- 只有同组文件大小全部一致时才计算 SHA-256；全组哈希一致才标为
  `identical`，否则为 `conflict`。哈希失败按冲突处理并记录问题。
- 删除复用 `fs.deleteFilesDetailed`，逐项返回成功、不存在与失败。

**理由（当时）**：先交付可解释、可取消、可复核的清理闭环；完整 P5 自动选择随后由 A5 补齐（2026-12-01）。
不把「最新版本优先」冒充成原版完整自动选择策略。

**影响**：用户可感知（默认保留规则比完整自动选择简单）；不新增 IPC 通道。
取消后不发布部分结果；扫描问题与跳过软链接数量在页面明确提示。

---

## D-19 统计健康分只衡量重复包占用

**原版行为**：统计页属于会员工作台，综合评分规则未在本仓复刻；
现有证据不足以声称健康分等价。

**本仓处理（2026-11-25）**：

- VAR 总数、总字节、作者数/排行、重复组/副本/占用、多版本包与固定大小分桶，
  均来自清理页共用的递归扫描结果；删除成功后更新同一份内存结果。
- 重复占用按「每组保留最新版本，其余候选均计为可回收」计算，
  不区分 `identical` 与 `conflict`。
- 健康分为 `round(100 × (1 − duplicateBytes / totalSize))`，限制在 0–100；
  空库或总字节为 0 时得 0 分。
- 页面明确说明该分数不代表坏包率、依赖完整性、预设引用或整体可用性。
- 评分标注与趋势洞察已实现（2026-12-01）：星级落 `varAnnotationTable`，趋势快照落独立 `StatisticsDatabase`（D-29）。

**理由**：一个可复核的局部指标优于无依据的综合满分；同时避免用户把
「没有重复包」误解为「依赖完整」。

**影响**：健康分口径与原版不同，用户可感知；基础统计与清理结果保持一致。
扫描仅在内存缓存，不写入 electron-store，避免把大规模清单塞进配置文件。

---

## D-20 开始页采用本地内容，并为翻译目录保留窄只读例外

**原版行为**：开始页包含轮播与公告；常用文件夹中的翻译文本位于
`<游戏本体根>/../zh-CN/Text`，不在 VaM 库根内部。原版内容来自其服务端与随包美术。

**本仓处理（2026-11-25）**：

- 轮播与公告改用 `source: 'local'` 的自主文案和自绘几何视觉；公告已读状态与
  最近刷新时间本地保存，不连接原版私有服务端。
- 常用文件夹允许已登记库根内的目录，以及当前游戏本体根对应的**精确**
  `../zh-CN/Text` 路径。路径先 `normalize + resolve`，再用 `relative` 判等，
  不接受前缀相似路径或该目录的子目录。
- 该例外只服务于常用文件夹登记与打开目录；文件写入、复制、移动、删除和软链
  仍按 D-07 校验库根，翻译目录不获得写操作通道。
- 游戏启动优先使用显式目标、当前库根的自定义设置、实测候选文件；目标必须是
  已登记库根内现有的 `.exe/.bat/.cmd` 常规文件，最终调用 `shell.openPath`，
  不拼接 shell 命令。

**理由**：保持开始页信息架构和翻译目录入口的行为一致，同时不扩大写权限、
不复制原版内容，也不把本地公告冒充成实时服务端公告。

**影响**：公告/轮播不会随原版服务端变化，视觉为自制；翻译目录可登记和打开，
但不能通过本仓文件写通道修改。复用既有 IPC 通道，182 通道基线不变。

---

## D-21 VAR 差异批量更稳健，新增进度推送与取消

**原版行为**：`capsule.varDiffEntriesBatch` 先为全部组构建清单，任一侧
读取失败整批抛错；胶囊会话失败时整批返回 `{ error }`；逐组 diff 失败才以
`{ error }` 占位。批量过程没有进度反馈。

**本仓处理（2026-11-29，P4）**：

- 单组失败（含清单读取失败、非法组形状）一律返回 `{ error }` 占位，
  其余组正常完成，结果顺序与输入一致。
- 组间并发 3，取数走 VAR 清单缓存（原版每次现读中央目录）；
  输出形状与原版一致：`totalA/totalB/fileSizeA/fileSizeB/added/removed/
  modified/unchanged/summary`，明细按 path localeCompare 排序。
- 批量进度复用既有推送 `push.download.message`，载荷
  `{ scope: 'varDiff', done, total }`，推送基线仍 16。
- 校验文案与原版一致：「批量对比列表为空」「单次批量对比组数过多」
  「仅支持对比 .var 文件」；单侧条目上限 50000 与原版相同。
- 服务层支持 AbortSignal 取消（取消不产生部分结果）。2026-12-01 增加
  `capsule.varDiffEntriesBatchCancel`：渲染层每次批量生成 `sessionId`，
  取消后服务层抛 `aborted`，UI 显示「已取消」且不保留半批结果；
  handler 基线因此 182 → 183。**原版批量不可取消**，这是本仓扩展。

**理由**：批量对比中一个坏包不应拖垮整批；进度可见是长任务的基本要求
（ui-ux-design.md O-4）。CRC32 碰撞概率约 2⁻³²，与原版同样接受，
不引入解压对比。

**影响**：单组坏包时用户拿到部分结果而非整批失败（可感知）；
下载页若监听 `download.message` 需按 `scope` 过滤（当前下载页未监听该推送）。

---

## D-22 差异对比入口为组行按钮 + 弹窗内换选 A/B

**原版行为**：清理页组内勾选两个文件后自动对比前两个路径，
结果内嵌在组展开区，切换勾选即重算。

**本仓处理（2026-11-29，P4）**：

- 本仓清理页是「保留项选择」模型（D-18），没有文件多选；
  改为每组行尾「对比」按钮（组内 ≥2 个文件可用），打开差异弹窗。
- 弹窗内 A/B 下拉可换选组内任意两个文件，默认取组内前两个；
  支持一键交换 A/B；换选即重算（与原版 watch 行为一致）。
- 状态文案沿用原版：「仅B有 / 仅A有 / 有修改 / 未变化」，
  筛选下拉与「状态/路径/大小」表格列同构；大小列修改项显示 `A → B`。
- 内容条目全等时：扫描哈希不同（或无哈希但体积不同）提示
  「差异可能来自 ZIP 打包方式」；哈希相同则提示「两包内容完全一致」。
  原版只按「无内容差异」给打包提示，本仓用哈希把「完全一致」分开。
- 批量通道已实现并经 preload 暴露，批量结果面板（B6）已接 UI，支持按状态筛选。

**理由**：保留项模型下多选文件会与「设为保留」点击冲突；弹窗入口
不改变清理主流程，对比语义与原版一致。

**影响**：入口位置与交互可感知；结果字段、排序、上限与原版一致。

---

## D-23 外壳与设置页的剩余刻意差异（U13 对拍）

**原版行为**：顶栏右侧为「启动游戏 / 建议 / 明暗太阳图标 / 赞助」；
设置页分「基础设置（无图模式 / 精确依赖模式 / 日志与诊断）/ 网络设置（选择线路）/
数据管理（清空数据库）」三段。

**本仓处理（2026-11-29，U13）**：

- 顶栏保留「启动游戏 / 明暗切换 / 设置」：明暗太阳图标已对齐原版（点击循环
  dark → light → auto，原版为深浅两态切换，本仓多保留 auto 一档）；
  「建议」反馈入口未放（指向 github.com，不在出站白名单内，见 D-05）；
  「赞助」沿用 D-09 不实现。
- 个性化页已对齐原版「主题色配置」单卡结构（当前色徽章 + 还原默认 +
  取色器 + 底部状态栏灰色背景开关 + 10 色预设），明暗 radio 移到顶栏。
- 设置页按本仓已实现功能重组为「基础设置 / 通用 / 下载 / 数据管理」（U14 进一步
  对齐原版分段）：精确依赖模式改为原版三态 radio（关闭/部分开启/全开，含速度说明），
  恢复默认设置移入「数据管理」。未复刻原版「网络设置（选择线路）」与
  「数据管理（清空数据库）」：前者依赖原版私有服务端（合规边界不连接），后者对应
  原版本地解析数据库（本仓用 electron-store，无独立数据库可清空，恢复默认设置已覆盖）。
  原版「无图模式 / 日志与诊断」本仓无对应实现，未放开关。

**理由**：反馈/赞助/网络线路涉及白名单与合规边界；设置项随本仓真实功能取舍，
不照搬无对应实现的开关。

**影响**：顶栏少两个入口、设置页分区与开关形态可感知；个性化页与主色体系已对齐。

---

## D-24 逐页布局对齐的取舍（U14 对拍）

**原版行为**：各业务页头部仅标题（无副标题）；Var 文件页带左侧资源库目录树 +
富筛选工具栏 + 20/页分页；预设页带库下拉 + 多分类计数 + 分页；清理页为四标签
（重复/不被需要/旧版本/变形；K-4 后本仓为五标签）+ 横向工具栏；按需启动为启动方案管理器（左方案列表 +
右已选方案）；合集标注为分组合集管理器（系统内置/未分组/自定义 + 卡片）。

**本仓处理（2026-11-29，U14）**：

- 头部统一移除副标题，对齐原版「仅标题」布局。
- 关于 / 库目录 / 游戏本体 / 设置四页按原版卡片与按钮结构重写（软件信息卡 + 功能
  亮点六宫格；库目录添加按钮置标题下 + 卡片修改/删除/打开 + VAR 计数 + 有效性徽章；
  游戏本体录入按钮 + 本体卡片 + exe 路径 + 有效性徽章；设置分段 + 三态 radio）。
- 清理页补原版四标签导航（后由 K-4 增为五标签）；首标签保留 O-2 的左选项右结果分栏（可用性刻意差异），
  其余三标签当时为占位（A4/A6 已于 2026-11-30 补齐）。
- Var 文件 / 预设补 20/页底部分页（原版有、本仓此前一次渲染全部）。

**功能深度补齐（2026-11-29，U15）**：

- Var 文件页补左侧「资源库目录」树：按 AddonPackages 下相对目录聚合（含各级祖先
  累计计数），点击目录过滤该目录及其子目录的 VAR，「全部目录」恢复全量；与搜索、
  分页叠加生效。
- 合集标注页重写为分组管理器：左分组栏（内置「收藏夹 / 未分组」+ 用户自定义分组，
  可新建/删除自定义组）+ 右合集卡片 + 新建合集 / 全选 / 批量修改分组 / 批量删除。
  合集与分组落 `CollectionDatabase`（与 1.2.2 同库同表），成员关系写
  `collectionItemTable`；不再用 localStorage。
  原版「系统内置 S/A 级精选 / 最近发布」为会员策展分组，合规不复刻，以自研内置分组对应。

**功能深度补齐（2026-12-01）**：Var 页已补「筛选合集 / 高级筛选 / 从预设选择 /
带上依赖 / 导出」；高级筛选覆盖收藏、隐藏、异常包与内容类型。预设页已有库根下拉与
9 类计数；下载页的预设缺失依赖解析由 B2 完成。合集成员加入/移除见 D-24 更新后的
Var 页与合集详情。

**理由**：布局对齐只复刻有真实数据/功能支撑的结构；无实现的控件不放假按钮误导用户。

**影响**：头部与四页卡片结构、清理标签、两页分页、Var 目录树、合集分组与
Var 富筛选均已对齐；方案管理已由 U16 补齐。

---

## D-25 服饰索引粒度演进（目录粒度 → `.vam` 粒度）

**原版行为**：服饰索引解析包内 `.vam` JSON，以 uid 聚合含变体的索引项
（见 capability-design §6），带 64 MB 分级缓存与 prepareIndex/getCacheMeta/
getCachePage/updateCacheItem 分页接口。

**本仓处理（2026-11-29，P7 首版）**：

- 索引粒度为「服饰物品目录」`Custom/Clothing/<性别>/<作者>/<物品名>/`，仅依赖
  VAR 中央目录路径列表（复用清单缓存），**不读 `.vam` 文本**。实测真实库中不少
  服饰包只含贴图而无 `.vam` 定义文件，目录粒度可覆盖这类包；`.vam` 聚合与变体树
  已由 C-1/C-2 完成（2026-12-01），无 `.vam` 的目录保留回退。
  **量化（2026-11-30 复测 `F:/VAM`）**：4,140 个 VAR 中 **58 个整包不含服饰 `.vam`**，
  另有 **316 处（193 个不同目录）**物品目录只有图片、无 `.vam`/`.vaj`，且在本包内
  **找不到同名物品**——是给别包物品换贴图的覆盖包。这 58 个包是纯 uid 索引会丢掉
  的部分，升级到 uid 粒度时必须保留目录回退路径，见
  `clothing-and-usage-design.md` §1.6。
- 未索引检测比对 VAR 的 size+mtime，包更新后索引过期重新进入待索引列表；
  进入服饰页弹「扫描到未索引的服饰 VAR」（跳过 / 开始索引），逐包 parse 写索引。
- 索引落盘 `userData/clothing-index.json`（独立文件，不进 electron-store，
  避免 64 MB 级数据拖垮 config.json）；分页 20/50/100。
- `ClothingItem` 增加 `name/creator/gender` 显示字段（此前无消费方，不波及既有通道）。
- 缩略图经 `clothing.getThumbnail` 读包内图片（≤4 MB）返回 base64，不解包整包。
- 用户标签已按原版写 `<gameRoot>/Custom/Clothing/.../<同名>.prefs` 旁车，
  **不修改 `.vam`/VAR 包体**；`saveUserTags` 同步索引，重建索引仍从旁车读回。
  空标签且不替换内置标签时删除旁车（1.2.2 语义）。

**理由**：先上有真实数据支撑的目录粒度索引与完整索引主链路；`.vam` 解析需样本
对拍，边界规则不臆测（capability-design §5.3 / Q3）。

**影响**：服饰页可按物品搜索/筛选/打标签；变体树与 `.vam` 级聚合暂缺。

### 更正（2026-11-30，A7 实施时实测推翻粒度假设）

上面「按目录粒度」的写法**已被实测推翻**，保留原文以记录判断变化：

| 实测项 | 值 |
| --- | --- |
| 物品目录（恰好 5 段） | 3,890 |
| 其中含 `.vam` 的目录 | 3,781 |
| **含多份 `.vam` 的目录** | **749**（最多 **69** 份） |
| 无 `.vam` 的目录（纯贴图） | 109 |
| `.vam` 总数 | 7,317 |
| `.vam` 文件名主干 ≠ 目录名 | 3,699 / 7,317 |

**一个目录不等于一件服饰**。`VL_13.Shoe_KIT2.1.var` 的 `Custom/Clothing/Female/VL_13/Sh_KIT/`
装了 69 个鞋部件（`Sh_KIT_Heel_block_25_100.vam` 等），每个都有自己的 `.vab/.vaj/.jpg`。
按目录建索引会把 69 件压成 1 条。

**现在的实现**：

- 索引粒度 = **一份 `.vam` 一条**（`extractVamItems`）；无 `.vam` 的 109 个目录
  回落到目录粒度，整包因此不会消失。
- 显示名优先级：`displayName` → 单件目录用目录名 → 多件目录用 `.vam` 主干。
  （`女祭司/发簪.vam` 单件时显示「女祭司」；`Sh_KIT/` 多件时显示各自文件名。）
- 缩略图按**同名主干**配对（54/54 命中 `Shoe_KIT`），退路是目录内 `thumb`/`preview`，
  再退到第一张。这避免 54 件鞋部件共用一张图。
- `.vap` 变体按 `<vam 主干>_<变体名>` 归属（实测 `Amine 80s Sporty Shorts.vam`
  → `..._Black.vap`），不再按目录归属——按目录会把整包 452 个变体挂到每一件上。
- 性别以 `.vam` 的 `itemType` 为准（实测 105/7,317 个条目路径与 `itemType` 矛盾）。
- 用户标签键改为 `.vam` 路径，同目录多件各存各的。
- 「原文」抽屉经新增通道 `var.readText` 读包内条目，上限 1 MB，超出标 `truncated`。

**仍与原版不同**：原版按 uid 做**跨包聚合**（同一 uid 在多个包时合并为一项，
变体合在一起）。本仓仍按「包 + `.vam`」列条目，重复 uid 在列表里会出现多次。
C-3 已提供跨包重复 uid **检测与标注**（只检测、不合并，D-33）；
跨包聚合本身仍未做。

---

## D-26 逐页像素级复核与真实缩略图（U16，2026-11-30）

**取证方式**：CDP 连原版 1.2.2（`--remote-debugging-port=9222`），在 1200×800、
`primaryColor #00D4AA` 下逐页读 `getBoundingClientRect` + `getComputedStyle`，
并把 17 页 DOM 树（含每层 box/padding/gap/字号）落盘对照；随后同尺寸截本仓
构建产物逐页比对。取证脚本与截图只在 `test-results/probe/`（gitignored）。

**实测到的关键差异与修正**：

- 开始页：原版 `.start-bottom` 为 `position: fixed; bottom: 20px; left/right: 0`
  通栏、`.start-button` `position:absolute; right:40px; bottom:0`，内容盒 120×50
  + `padding 10px 20px` + 2px 虚线底边 = **视觉 160×72**，文字 24px/700、
  hover 时 `scale 1.1`；原版 `inner-content` 有 `padding-bottom: 100px`。
  本仓改为固定通栏条 + 贴底书签按钮（160×72）+ 内容预留 100px，
  并把标题行移入左栏（原版轮播与公告从同一顶部基线开始），轮播固定 320px。
- 统计页：卡片标题条实测 `padding: 19px 24px 20px`、**无分隔线**，内容区
  `0 24px 20px`；本仓同步（此前用 12px/16px + 分隔线）。
- Var 文件页：原版 `grid-card` **无内边距**、缩略图 `padding-top: 90%` 贴边、
  名称块 `padding: 8px` + 两行 `2.8em`、卡片高 176（134 宽 5 列）；
  每张卡片有**包内真实缩略图**。本仓补齐 `var.getThumbnail` 并发 4 拉取
  （只读中央目录 + 单条目，不解包整包）、卡片改贴边、名称块 55px。
- 按需启动：原版是**启动方案管理器**（标题行 + 库根下拉/管理/转移文件 +
  环境检查胶囊；`653:315` 两栏，左「方案列表」（时间/搜索/新建方案分组 +
  分组树），右「已选方案（N）」（生成链接/全部取消 + 空态「在左侧选择方案」））。
  本仓按此重排，方案/分组落 `DemandDatabase`，勾选的「使用中方案」按库根
  写 `demandUsingPlanTable`，环境检查走既有
  `system.checkAdmin`（真实探测，无权限时给退化说明）；生成链接只把
  `VaM.exe -onDemand="…"` 文本写入剪贴板，不注入进程。
- 收藏和隐藏：原版标题行（根下拉 200 + 管理）→「筛选收藏隐藏」多选 →
  结果卡（左「总数 N」、右分页 + 60/页）。本仓按此重排，`管理` 进入多选删除
  模式（只删 `.fav/.hide/.prefs` 引用文件，不动 VAR 本体）。
- 服饰：原版两标签（所有服饰 / 按Var查看）+ 常驻提醒 + 「扫描全部服装」+
  搜索/两个下拉 + 「标签筛选」卡（部位/种类两组复选框、已选计数、清除、展开开关）+
  左「服饰来源」树（`[全部服饰] → 资源库/游戏目录`）+ 右列表。本仓补齐标签
  并集筛选、按 VAR 分组视图、来源树计数与过滤；「原文」按钮涉及包内 `.vam`
  原文展示，随 `.vam` 解析轮次一并实现，本轮不放假控件。
- Hub：原版无可见标题、`hub-header` 66px 仅两个次要按钮（刷新 / 在浏览器中打开），
  webview 通栏铺满、无卡片边框。本仓按此重排（h1 视觉隐藏保留语义）。
- 更新内容：原版为 40px 内边距的发布内容页（无 80px 标题行）。本仓保留 h1
  （E2E/无障碍依赖）但按 22px 呈现，并按原版收窄内边距。

**仍属刻意差异**：

- 开始页轮播美术为自制渐变（不复制原版图片，D-20）；公告正文为自撰内容。
- 底部状态条的 `Database: N` 已对齐原版（同一 `packagePathTable` 口径），
  扫描时同样显示「正在扫描 x/y」；取消按钮已由 B1 补齐（2026-11-30），
  不再记为差异。
- 下载四标签已于 2026-12-01 接真实队列（A1，见 D-30）；服饰「原文」与统计
  「评分标注 / 趋势洞察」已于 2026-11-30 落地（A7 / B5）。

**理由**：以运行中原版的实测几何为准逐页校正，能消掉「看着像、量出来不对」的
累积偏差；只把有真实数据支撑的控件做实。

**影响**：开始页/统计/预览/按需启动/收藏/服饰/Hub/更新六处版面与信息密度对齐；
Var 卡片有真实缩略图；方案管理与引用文件管理成为可用功能。

---

---

## D-27 删除 5 条死通道与 1 条空转推送（C1 / C6）

对照 `app.asar` 的 182 条 handler，本仓有 5 条注册了但**永远返回空值**的通道
（`app.getCacheSize` / `app.getDatabaseSize` / `app.getToken` / `app.getUserInfo` /
`app.getVipStatus` 一类），以及 1 条从未被订阅的推送 `push.session.expired`。
它们既无实现也无消费方，保留只会让「182 → 179」这条契约数字虚高。

处理：**删除**（不是留空实现）。`CHANNEL_COUNT` 182 → 178（删 5 条 +
新增 `fs.readTextFile`），再新增 `var.readText` 后为 **179**；
`PUSH_COUNT` 17 → **16**。

---

## D-28 运行时白名单登记（B4 自建 LLM 端点）

原版 LLM 用 `openai` / `anthropic` / `deepseek` 三个 SDK，实测主机名
**0 命中**——端点是用户自填的。本仓沿用「用户自填」，但出站仍受
`main/net/whitelist.ts` 约束，于是用户填的任何主机都会被拒。

处理：`registerRuntimeHost(host)` 在**用户显式点击「测试连接」或发起调用时**
把该主机加入本次运行期的允许集合，`clearRuntimeHosts()` 在配置变更时清空，
`runtimeHostList()` 供设置页显示。白名单**静态表不变**（`ALLOWED_HOSTS` 仍是
`hub.virtamate.com` / `api.github.com`），运行期集合与它分开判定，进程重启即失效。

**风险**：这是本仓唯一一处「运行时改变出站允许集合」的路径。收紧措施：
只接受 `http(s)`、只接受用户输入的原样主机名（不接受通配/正则）、
不持久化、不随配置迁移。协议上**不强制 https**（用户已明确要求，内网自建端点
常见 http）。

## D-29 趋势快照放独立库（不升 CollectionDatabase 版本）

1.2.2 的 5 个 IndexedDB 库（库名/版本/表/索引串）在本仓逐字复刻，由
`db-schema.test.ts` 守护——目的是两仓的 `IndexedDB` 数据可以互相打开。

趋势快照（B5）是**本仓独有的能力**，1.2.2 没有对应表。起初加在
`CollectionDatabase` 里并升到 v5，测试立刻抓到版本不一致；更严重的是
**Dexie 不支持降级**：一旦本仓把库升到 v5，1.2.2 打开同一个库会直接抛
`VersionError`，用户回退版本就丢数据。

处理：快照表放**独立库** `StatisticsDatabase`（v1，单表
`librarySnapshotTable: 'id,gameRoot,takenAt,[gameRoot+takenAt]'`）。
5 个同构库一个字节都不动，版本守卫保持绿。

**代价**：多一个 IndexedDB 库。可以接受——它是纯附加数据，
清空/重建不影响任何既有功能。

---

## D-30 下载仅放行白名单主机（A1）

原版下载器不做出站限制：初始 URL、`internal_data` 链接与 30x 重定向目标都会直接请求，
只对 `vamhub.com` 追加 Cookie/Referer。本仓复用其队列语义（3 并发、5 次退避重试、
Range 续传、416 删除半截重来、同名同大小跳过、30 秒停滞判定、500ms 聚合推送），
但**初始 URL 与每一跳重定向都过 `main/net/whitelist.ts` 的 `assertHostAllowed`**。
`download.start`（外部浏览器批量打开）同样先过白名单——与 `shell.openExternal`
的既有纪律一致（D-16）。

**可感知**：Hub 返回落在第三方 CDN / 网盘上的 `downloadUrl` 会以
`host_not_allowed` 失败并在界面提示，而不是悄悄尝试；`hub.virtamate.com` 下的
`internal_data` 链接可正常走进程内队列。浏览器分批打开也因此只对白名单主机生效。

**理由**：仓库合规边界与 D-05 要求「出站请求必须先过白名单；新增主机必须同步
`ALLOWED_HOSTS` 与测试」。本轮不擅自扩大允许集合。

**若要放开**：先确认具体 CDN 域名 → 更新 `ALLOWED_HOSTS` 与 `net-whitelist.test.ts`
→ 删除本差异。在此之前，第三方链接需要用户自己在浏览器里打开。

---

## D-31 缩略图选图与压缩（B3）

原版 `var.getThumbnail` 返回包内**第一张** PNG/JPEG 的原始字节。实测这样选出的
常常是贴图（`Eyes_LightBrown.png`、`limbsD.jpg`），且抽样 p90 942 KB、最大 75.7 MB，
列表里既不好看也占内存。

本仓按用户选定的 `pick-and-compress`：

1. **选图**：根目录 `screenshot|thumbnail.*` → 与包同名图 → `Saves/scene/**` →
   根目录图 → 其余图里排除贴图关键词；
2. **压缩**：源图 > 512 KB 时用 `@jsquash/*`（WASM，不是原生模块）解码后缩到
   256px 长边、编码为 WebP q72；≤ 512 KB 原样返回；解码失败或源图 > 32 MB 回退原图；
3. `image.compressThumbnail` 也走同一实现，preload 暴露 `api.image.compressThumbnail`。

**可感知**：卡片缩略图的 `mime` 可能是 `image/webp`、尺寸为 256px；包内原图与
详情/下载内容不变。**合规**：无新增原生依赖、无新增出站主机。

---

## D-32 AddonPackages 自动分类（原版无此功能）

1.2.2 只按 `AddonPackages` 递归扫描，不提供按类型整理（`FileManager.cs:420-421`）。
本仓按 `addonpackages-auto-classify.md` 新增第 5 个清理标签与 `classify.apply`
（契约 179 → 180）：

- 两套布局（类型优先 / 作者优先）为纯函数方案，先 dry-run 再执行；
- 目标已存在绝不覆盖，失败逐条返回；执行进度走既有
  `push.fs.copyFilesProgress`，不新增推送；
- 成功后写 `<库根>/AddonPackages/_VaMTidy/categories.json`，支持按
  `to → from` 一键撤销；原路径被占用时不覆盖；
- 只处理 `AddonPackages` 内、文件名一致的 `.var`，源/目标均过路径守卫。

**理由**：VaM 的包身份只由文件名推导，移动目录不改变 uid / 收藏 / 依赖；
自动分类是原版没有、但能直接降低 4k 包库管理成本的能力。

**可感知**：清理页多一个标签；首次整理后出现台账与「撤销本次整理」按钮。

---

## D-33 服饰深水区（C-3…C-7，原版无对应能力）

原版服饰页只有索引/筛选/标签，不提供跨包去重、使用率、体积归因、材质替换和预设引用图。
本仓按 `clothing-and-usage-design.md` 补：

- `clothing.getInsights`（契约 180 → 181）一次返回五块聚合；
- 索引 schema 2 增加 `sizeBytes` / `textureOnly`；schema 3 增加变体 `thumbnailPath`；纯贴图覆盖目录不再混入服饰总数，
  混合包里的覆盖目录也会保留；
- 变体缩略图按 `.vap` 同名主干配对，索引 schema 3 持久化；变体浏览器 24/页；
- 使用率只扫本地 `Custom/Atom/Person/Clothing` 的 `.vap`，只计 `enabled` 引用；
- 重复 uid 只检测不删除（Q2 未决），同包双性别组只计数；
- 材质替换按路径的 `<作者>/<目录名>` 匹配，不信任 `.vam` 的 `creatorName`；
- 体积归因只读中央目录，给出解压前大小，不提供自动压缩。

**可感知**：服饰页多四个标签；卡片/表格显示使用次数与近似体积；索引首次重建。

---

## D-34 服饰缓存以分页接口为准，getCache/setCache/unloadCache 兼容占位

**原版行为**：服饰索引带 64 MB 分级缓存，`prepareIndex / getCacheMeta /
getCachePage / updateCacheItem / getCache / setCache / unloadCache` 一整套。

**本仓处理**：

- `prepareIndex / getCacheMeta / getCachePage` 为真实现，
  `updateCacheItem` 落用户标签；渲染层只调前三条，`updateCacheItem` 当前无调用方
  （P8 标签走 `clothing.saveUserTags`）。
- `getCache` 恒 `null`，`setCache` / `unloadCache` 恒 `true`：保留通道以维持
  契约形状（当前 183 条基线），渲染层无调用方。
- 持久化改为 `userData/clothing-index.json` 单文件（schema 3，临时文件 + rename），
  索引常驻主进程内存；不做 64 MB 分级缓存，也没有独立的内存卸载步骤。

**理由**：页面按偏移分页读取单个索引文件，整包缓存序列化没有消费方；
再做一级缓存只会多一条与文件缓存并行的状态路径。

**影响**：无用户可感知差异；`getCache/setCache/unloadCache` 不应被当作
持久化 API 依赖。

---

## D-35 界面优化 O-4/O-5/O-6/O-8/O-10 的落地口径

**原版行为**：长任务只有转圈；表格列宽固定；服饰卡片只有 `title` 原生提示；
空态只有「暂无数据」；预设缺失依赖只显示数字。

**本仓处理**：

- **O-4**：`TaskProgress` 覆盖库扫描、分类分析与执行、变形扫描（`morphProgress`）、
  服饰索引（`ClothingIndexModal` 进度条）；批量差异订阅 `push.download.message`
  的 `{ scope: 'varDiff', done, total }`（D-21 的既有推送）显示进度条。
  变形扫描与服饰索引**不可中断**（逐包串行、单包内无中断点），因此 `stoppable=false`。
- **O-5**：`utils/column-widths.ts` 把 naive-ui 的 `onUnstableColumnResize` 宽度按列 key
  落 localStorage（`vamtidy.varfile.columns`），只对 `VarFilePage` 生效。
  保存的是**限制后**宽度（`limitedWidth`），避免回填时越界。
- **O-6**：`ClothingCard.vue` 用 `NPopover :delay="240"` 显示名称/创建者/类型/uid/
  标签/使用率/变体数/体积；浮层挂 body，不被滚动容器裁切。
- **O-8**：空态补动作按钮，但**不与同屏工具条重复**——清理页 old/unused/morph/classify
  的「刷新/开始分析」就在工具条或左栏，空态只说明原因。
- **O-10**：`DepsMissingPopover.vue` 浮层列前 5 个 + 「查看全部」弹窗（完整清单 + 复制）。
  每行最多保留 200 个缺失包名，超出只显示总数（避免大库把 4k 个包名塞进渲染层）。

**理由**：这五条是 `ui-ux-design.md` §6 明示的「等价之上的效率优化」，不影响
与原版的版面结构；唯一可感知差异是多出的进度条/浮层/按钮。

**影响**：无破坏性；列宽与浮层都是纯前端状态，不进契约。

---

## 差异汇总（按影响面排序）

| 编号 | 差异 | 用户可感知 | 合规相关 |
| --- | --- | --- | --- |
| D-03 | 会员/门控本地放行 | 是（功能全可用，无账号） | 是 |
| D-09 | 账号支付不实现、无赞助界面 | 是（少一组购买入口） | 是 |
| D-05 | 网络仅两主机 | 是（私有线路不可用） | 是 |
| D-02 | 17 条路由（无 addon/localization） | 是（少两页） | 否 |
| D-08 | 无提权程序 | 是（软链可能失败） | 否 |
| D-04 | 错误码显式化 | 轻微（文案不同） | 否 |
| D-01 | preload 白名单 | 否 | 否（安全性提升） |
| D-16 | 单命名空间桥 + 真实 CSP + 受控外链/webview | 否 | 否（安全性提升） |
| D-07 | 写操作路径守卫 | 轻微（越界被拒） | 否 |
| D-06 | 配置键自主命名 | 否 | 否 |
| D-10 | 路由全量安装 | 否 | 否 |
| D-11 | 持久化同构：Dexie 4.2.1 + 5 个 IndexedDB 库（同库名/表/版本）；服饰缓存与中央目录缓存另存文件 | 否 | 否 |
| D-12 | 视觉重做保留 4 处刻意差异（取消按钮已补） | 是（观感差异） | 否 |
| D-13 | 外壳改两级菜单（对齐原版结构） | 是（版面结构变化） | 否 |
| D-14 | 无障碍与减少动画偏好 | 是（颜色、焦点与动效） | 否 |
| D-15 | 依赖文本 8 MB 上限、暂不支持 ZIP64 | 是（异常大文本/ZIP64） | 否 |
| D-17 | 传输可中断 / 跨卷回退 / 删除不谎报 | 轻微（返回形状） | 否 |
| D-18 | 已撤销：完整自动选择随 A5 落地（2026-12-01） | 是（保留规则） | 否 |
| D-19 | 统计健康分仅衡量重复包占用 | 是（评分口径） | 否 |
| D-20 | 开始页本地内容 + 翻译目录窄只读例外 | 是（内容/视觉；例外范围） | 是（不连接私有服务端、不复制美术） |
| D-21 | 差异批量单组失败占位 + 进度推送 + 可按 sessionId 取消 | 是（部分结果；进度可见；可取消） | 否 |
| D-22 | 差异入口为组行按钮 + 弹窗换选 | 是（入口与交互） | 否 |
| D-23 | 外壳/设置页剩余差异（反馈入口、设置分区） | 是（入口与分区） | 部分（反馈/网络受白名单与合规约束） |
| D-24 | 逐页布局对齐取舍（头部/四页卡片/清理标签/分页/Var 目录树/合集分组；Var 富筛选与成员管理已补） | 是（版面结构） | 否 |
| D-25 | 服饰索引按 `.vam` 粒度（非 uid 跨包聚合）；变体按主干归属；标签写 `.prefs` 旁车（P8） | 是（重复 uid 不合并） | 否 |
| D-27 | 删除 5 条死通道 + 1 条空转推送（179；后 + classify.apply = 180） | 否 | 否 |
| D-28 | LLM 端点运行时登记进白名单（不持久化、进程级） | 是（首次调用需点测试连接） | 是（出站范围） |
| D-29 | 趋势快照放独立库 StatisticsDatabase（不升同构库版本） | 否 | 否 |
| D-30 | 下载/重定向/浏览器打开仅白名单主机（第三方 CDN 拒绝） | 是（部分下载源不可用） | 是（出站范围） |
| D-31 | 缩略图优先选封面并压成 WebP 256px（原版返回首图原字节） | 是（格式/尺寸变化） | 否 |
| D-32 | AddonPackages 自动分类：dry-run/不覆盖/台账 + 撤销（原版无） | 是（新标签） | 否 |
| D-33 | 服饰 C-3…C-7：重复/使用率/体积/材质/预设图（原版无） | 是（新标签） | 否 |
| D-34 | 服饰缓存以分页接口为准，getCache/setCache/unloadCache 兼容占位 | 否 | 否 |
| D-35 | 界面优化 O-4/O-5/O-6/O-8/O-10（进度/列宽/浮层/空态动作） | 是（多出控件） | 否 |
| D-26 | 逐页像素级复核（固定操作条/卡片密度/缩略图/方案与来源树改为真实实现） | 是（版面与信息密度） | 否 |


