# VaMTidy — 项目约定

> 唯一入口。读这一份就够，不必翻历史文档。

## 目标

复刻 `F:/vambox-v1.2.2/vambox.exe`（VaM Box **1.2.2**）的功能与界面，做成可独立运行的桌面软件。
**行为等价优先，界面一致性并列**；目标版本锁定 1.2.2，事实一律以本地实测为准。

## 技术栈（与 vambox 1.2.2 一致）

运行时版本来自 `resources/app.asar/package.json` 实表与 `vambox.exe` 内嵌版本串，未臆测。

| 层 | 选型 |
| --- | --- |
| 运行时 | **Electron 35.7.5**（Chromium 134） |
| 渲染框架 | Vue 3.5.25 · **Naive UI** · Pinia 2.3.1 · vue-router 4.6.3 · vue-i18n 10.0.8 |
| 图表 | **ECharts 6.0.0 + vue-echarts 8.0.1**（对齐原版）。趋势洞察用真实 ECharts，tree-shaken 只注册 line/grid/tooltip/legend/dataZoom + canvas，`import * as echarts` 禁用；标签云 `@echarts-x/custom-word-cloud` 仍未引入，字号标签墙自绘（性能计划 P6 变更记录 2026-12-12） |
| 数据 | **Dexie 4.2.1 + IndexedDB**（5 个库，结构与 1.2.2 同构，说明 4）· **electron-store 11.0.2**（主进程配置）· localStorage（剩余少量 UI 状态）· 主进程文件缓存（`var-manifests/`、`clothing-index.json`；**不能叫 `cache/`**，Windows 下与 Chromium `Cache` 同目录） |
| 文件 / 网络 | chokidar 4.0.3 · node-stream-zip 1.15.0 · axios 1.13.2 · electron-log 5.4.3 |
| 工具 | mitt 3.0.1 · nanoid 5.1.6 |
| 桥接 | @electron-toolkit/preload 3.0.2 · @electron-toolkit/utils 3.0.0 |
| 构建 / 测试 | electron-vite · Vite 6 · TypeScript 5.9 · Vitest 3 · Playwright · electron-builder 26 |

四点说明：

1. **不引入** SQLite / better-sqlite3、其它 UI 库或状态管理库。旧仓自研后端已归档，不沿用。
2. **Naive UI** 未列在 asar 生产依赖表，但 renderer bundle 内确认存在（`n-config-provider` 等），故按 bundle 事实锁定。
3. **锁 Electron 35.7.5 是为了对齐 vambox 的 Chromium 134 渲染结果与 Electron API 行为**，让界面/行为对拍不产生系统性偏差，**不是兼容性限制**。本仓无原生模块，构建工具链与 Electron 版本解耦；若要改用最新 Electron，需接受 Chromium 与 Electron API 差异带来的像素/行为偏移。
4. **Dexie 4.2.1 + IndexedDB，结构与 1.2.2 同构**：5 个库
   （`CommonDatabase` v1 / `PackageDatabase` v5 / `DemandDatabase` v4 /
   `PresetDatabase` v3 / `CollectionDatabase` v4）按 asar 内的 schema 字面量
   1:1 建在 `renderer/src/db/schema.ts`，库名/表名/索引串**不得改动**，
   `db-schema.test.ts` 逐字守护。VAR 列表、预设、合集、方案一律从库里查——
   不要再写 `files.slice(0, 500)` 这类现场解析（曾导致大库少列）。
   服饰索引与 VAR 中央目录缓存仍走主进程文件（`clothing-index.json`、
   `var-manifests/`），见 `docs/parity/deviations.md` D-11。

## 目录

```
apps/desktop/main/            主进程
  index.ts                    生命周期入口
  window/                     窗口创建（1200×800 / min 1100×600 / #101014 / webviewTag）
                              导航守卫：外链与 webview attach 走白名单（D-16）
  ipc/                        每个命名空间一个文件；ipcMain.handle 只出现在 ipc/router.ts
  services/                   业务实现（门控替身、服饰、依赖、文件搬运…），可独立测试
    fs-transfer/              可中断复制 / 跨卷移动回退（零 electron 依赖，D-17）
    diff/                     VAR 差异对比（清单缓存取数 + 批量并发，D-21/D-22）
  net/whitelist.ts            出站白名单（hub.virtamate.com / api.github.com / github.com / rsc.cdn77.org 下载 CDN）
  store/                      electron-store 实例与键白名单
  util/path-guard.ts          写操作路径守卫（normalize + relative，禁前缀比较）
  log/                        按模块分域 logger

apps/desktop/preload/         contextBridge 白名单桥，零业务逻辑
  index.ts                    按契约生成 api.* 方法；**只暴露 `api`**，
                              不透传 electron/ipcRenderer（D-16）

apps/desktop/renderer/src/    Vue 3 + Naive UI
  api/                        进程边界唯一出口（只此目录可访问 window.api）
  router/                     5 shell 路由 + 3 分区 + 17 业务叶子 + 17 compat 跳转
  layouts/ShellLayout.vue     侧栏 + 面包屑 + 库根显示
  pages/shell/                loading · hello · bootstrap-{recovery,update,security}
  pages/launch/               start · gameBody · demand · hub · dataStatistics · updates
  pages/resources/            libraryDir · varfile · collection · download ·
                              clothing · sweep · preset · favorites
  pages/more/                 setting · theme · about
  components/common/          PageTitle · PageContainer · AppIcon（自绘 SVG）· SidebarFooter
  stores/app.ts               主题 / 语言 / 库根
  i18n/locales/               zh-CN · en-US（键与 1.2.2 navigation.* 同形）
  theme/                      tokens.css（深色默认 + 浅色覆盖）· naive.ts

packages/contracts/           IPC 契约唯一事实源
  src/channels.ts             188 个 handler + 17 个推送事件
  src/errors.ts               三段式错误码（14 个）
  src/store-keys.ts           27 个自主命名配置键
  src/routes.ts               3 分区 / 17 叶子菜单表
  src/types.ts                跨层域类型

packages/vam-formats/         VaM 格式纯解析（零 electron 依赖）
  src/var-name.ts             VAR 文件名解析 / 格式化 / 版本比较

docs/parity/deviations.md     与 1.2.2 的 73 条刻意差异及理由（D-01…D-73）
docs/parity/membership-paywall.md  1.2.2 付费功能清单与四层授权判定（只读取证）
docs/parity/capability-design.md   付费能力自研设计（P0–P8 已实现）
docs/parity/ui-ux-design.md        界面与视觉设计（令牌实测/5 页布局/优化清单 O-1…O-10 全部落地）
docs/parity/alignment-plan.md      与 1.2.2 未对齐项的清单与执行计划（含工作量/依赖）
docs/parity/performance-plan.md    架构与性能优化清单（含实测数据与验收方式）
docs/parity/clothing-and-usage-design.md  服饰资源设计 + VaM 使用痛点与功能建议（含真实库实测数据）
docs/parity/addonpackages-auto-classify.md  AddonPackages 按类型自动分类的设计、实现与 VaM 侧取证
build/                        图标资源：icon.png（256）+ icon.ico（16–256）
                              由 `node scripts/generate-icon.mjs` 生成，改坐标即可重出
scripts/generate-icon.mjs     自绘图标生成器（零依赖：手写 PNG/ICO 编码 + 4× 超采样）
_archive/                     历史资料（只读，已 gitignore）
```

## 命令

```bash
pnpm install         # 首次（会链接 workspace 包）
pnpm dev             # 启动开发
pnpm typecheck       # 主进程 + preload + packages（tsc）
pnpm typecheck:vue   # 渲染层（vue-tsc）
pnpm lint            # ESLint 9 flat config（eslint.config.mjs）
pnpm format:check    # Prettier 只检查不写入（.prettierrc.mjs）
pnpm test            # Vitest：unit + contract 两个 project
pnpm test:e2e        # Playwright 驱动 Electron（临时 userData）
pnpm build           # electron-vite 三段构建
pnpm dist            # NSIS 安装包
pnpm dist:portable   # 便携版
```

> **`pnpm dist` 需要能访问 GitHub**（下载 Electron 与 NSIS 工具链）。
> 连接被重置时用镜像：
>
> ```bash
> export ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"
> export ELECTRON_BUILDER_BINARIES_MIRROR="https://npmmirror.com/mirrors/electron-builder-binaries/"
> pnpm dist
> ```
>
> 镜像配置**不要**写进仓库的 `.npmrc`（已 gitignore）——它会把 registry
> 指向镜像站，影响其他环境。用环境变量或本地未跟踪的 `.npmrc`。
>
> 打包后核对三项（E2E 跑 `out/`，覆盖不到打包路径，见 D-59）：
> 1. `release/win-unpacked/resources/resources/icon.ico` 存在（窗口图标）；
> 2. `release/win-unpacked/resources/` 下**没有** `elevate.exe`（D-08 合规）；
> 3. 直接启动 `release/win-unpacked/VaMTidy.exe` 能拉起主进程 + GPU + 渲染。

> **CI**（`.github/workflows/ci.yml`）：push / PR 到 `main` 时在 windows-latest
> 上跑 install → typecheck → typecheck:vue → lint → test → build。
> **E2E 不进 CI**（需真实 Electron 窗口、单次 4–5 分钟），提交前本地跑
> `pnpm build && pnpm test:e2e`。
>
> **`format:check` 是 0 基线**（2026-12-10 全仓格式化一次后收口）。
> 提交前请保证 `pnpm format:check` 通过；`*.md` 有意排除（中文混排 +
> 手工对齐的表格，Prettier 会打乱），见 `.prettierignore`。
>
> **模板里不要写多语句内联处理器**：Vue 模板的内联表达式不会自动补分号，
> Prettier 折行时会把 `a(); b()` 变成两行独立语句，编译直接失败
> （`Error parsing JavaScript expression`），而 tsc / vue-tsc / eslint 都不报。
> 抽成方法即可。`tests/contract/template-inline-handler.test.ts` 会拦住这种写法。

> **E2E 跑的是 `out/` 里的构建产物**，不是源码。改完 main/preload/renderer
> 必须先 `pnpm build` 再 `pnpm test:e2e`，否则断言的是上一版行为
> （本轮 review 就因此误判过一次）。
>
> **E2E 的关闭一律走 `tests/e2e/helpers.ts` 的 `shutdownAndCleanup`**。
> 部分 Windows 环境（实时防护、冷启动）上 Electron `app.close()` 会拖几十秒——
> 实测**空白 Electron 应用也要 76 秒**退出。裸 `await app.close()` 会把宿主
> 延迟变成 `worker teardown timeout`，连带让后续用例误报超时。

> **pnpm 11 的构建脚本白名单**：`pnpm-workspace.yaml` 的 `allowBuilds` 值必须是
> **布尔**（`electron: true`）。若写成占位字符串
> （`electron: set this to true or false`，`pnpm approve-builds` 生成的初始态），
> pnpm 会判定为未批准，`pnpm install` 最后以 `ERR_PNPM_IGNORED_BUILDS` **exit 1**
> 结束；而每个 `pnpm <script>` 在启动前都会跑一遍依赖状态检查，于是
> **所有脚本都启动不起来**（报错信息里只有 `pnpm install` 失败，看不到脚本本身的问题）。
> 旧的 `onlyBuiltDependencies` 在 pnpm 11 已被 `allowBuilds` 取代，不要再同时保留两份。

## 实测基线（1.2.2，改动这些数字前先重新取证）

| 项 | 值 | 取证方式 |
| --- | --- | --- |
| asar 内 version | 1.2.2 | 直接解析 asar 头部 package.json |
| asar 大小 | 152,380,631 B | 文件系统 |
| asar 总文件数 | 7,062 | 遍历 asar 树 |
| `dist/` 应用层文件 | 99 | 同上 |
| IPC handler | **182**（原版；本仓 188，+批量对比取消/服饰批量扫描/变形包列表/按需启动同步与清空/导出移动到目录，D-21/D-41/D-49/D-51/D-66） | main bundle 内 `ipcMain["handle"]` 字面量 93 + 常量引用 46（去重后） |
| 推送事件 | **17**（原版；本仓 17 —— 删 `push.session.expired` 后 16，再补 `push.clothing.scanProgress`，D-27/D-49） | preload 内 `ipcRenderer.on` |
| 业务路由 | **17** 叶子 / 3 分区 | renderer 入口 chunk 的 `menuRouteConfig` |
| shell 路由 | 5 | 同上（`/loading` `/hello` `/bootstrap-*`） |
| 隐藏菜单项 | 0 | `HIDDEN_MENU_ITEMS = []` |
| 主进程 logger 域 | 16 | `createLogger("...")` 调用 |

原版基线取自 asar 实测；本仓契约数由 `packages/contracts/tests/contracts.test.ts`
断言守护（handler 188 / 推送 17）。

## 开发约定

1. **契约先行**：新增 IPC 先改 `packages/contracts/src/channels.ts`，再改 main / preload / renderer。
   `CHANNEL_COUNT` 守卫会在数量变化时让测试失败，必须同步更新。
2. `ipcMain.handle` **只能**出现在 `apps/desktop/main/ipc/router.ts`（`handle()` 封装）。
   新增通道在 `main/ipc/<domain>.ts` 里调用 `handle(CHANNEL.xxx, ...)`。
3. `window.api` **只能**在 `renderer/src/api/` 出现；页面一律 `import { api } from '../../api'`。
   **不得**再暴露 `window.electron` / `ipcRenderer` / `process.env`（D-16）。
4. preload 不写业务；渲染层不直接调用 Node API。
5. 写操作（复制/移动/删除/建软链）必须先过 `main/util/path-guard.ts` 的库根校验。
   文件搬运统一走 `services/fs-transfer`（可中断 + 跨卷回退），不要直接用
   `fsPromises.copyFile`（不可中断）或裸 `rename`（跨卷必失败）。
6. 出站请求必须先过 `main/net/whitelist.ts`；不得新增主机而不更新 `ALLOWED_HOSTS` 与对应测试。
   `shell.openExternal` 与 `webview` 挂载同样受白名单约束。
7. 先写测试再实现，`pnpm test` 绿后提交；提交信息用中文简述。
8. 事实以 `F:/vambox-v1.2.2/` 实测为准，不凭记忆、不臆测版本号。
9. 任何与原版的刻意差异必须登记到 `docs/parity/deviations.md`（D-xx 编号）。
10. 渲染层配置键一律用 `STORE_KEY.*`，禁止裸键字符串（`store-keys.test.ts` 守护）。

## 合规边界

- 只读探查 vambox；**不复制**其源码、常量表、加密协议；不移植会员/授权实现。
- 不绕过授权、不连接 `vambox.top` 等服务端。会员与支付相关**只做外观一致的 UI**，功能明确标注未实现（`account:*` 返回 `local: true, serverAvailable: false`）。
- 图标与文案使用自制或自主撰写内容（`components/common/AppIcon.vue` 为自绘 SVG）。
- 不打包第三方提权二进制（原版随包 `elevate.exe` 不引入，D-08）。
- 不实现 `node-machine-id` 之类设备指纹用于授权（已从依赖移除）。

## 当前状态（2026-12-11）

骨架已完成并可运行，界面已按 1.2.2 实测 CSS 全量重做（U10）：

- **契约**：188 通道 / 17 推送 / 14 错误码 / 27 配置键 / 17 路由，全部有测试守护。
- **主进程**：18 个 ipc 模块（另有 `index.ts` 注册入口与 `router.ts` 封装），
  188 条通道**全部注册**（启动日志「契约未覆盖 0 条」）。
- **preload**：白名单桥，**只暴露 `api` 一个命名空间**（D-16；不再透传
  `electron`/`ipcRenderer`/`process.env`）。7 条契约测试守住「无裸字符串通道、
  无 electronAPI 透传」。
- **渲染层**：22 个页面（5 shell + 17 业务）全部可达（E2E 逐条验证）。
  视觉按 `app.asar` 渲染层 CSS 实测重做：顶栏 56px、20px 底部状态条、
  主色下划标题标记、缩略图卡片网格、KPI 卡 + 环图、骨架屏体系。
  开始页已补齐双栏轮播/本地公告、分库根常用文件夹与 JSON 导入导出、
  启动设置（D-65：原版单选文件列表、选点即存），以及顶栏与开始页共用的真实启动逻辑；启动条可区分
  检测中/可启动/无库根/缺失文件并提供直达修复入口（U11、U12、D-20）。
  U13 逐页对拍修正：侧栏/页标题文案对齐原版实测，个性化页重写为「主题色配置」
  单卡（当前色徽章+还原默认+取色器+灰色状态栏开关+10 色预设），顶栏加明暗快捷
  切换，新增 `ui.statusBarGray` 键（D-23 记录外壳/设置页剩余差异）。
  U14 逐页布局对齐：全页移除副标题；关于/库目录/游戏本体/设置四页按原版卡片与
  按钮结构重写（设置依赖模式改三态 radio）；清理页补标签导航（后为五标签）；Var 文件/预设
  补 20/页分页（目录树与合集分组由 U15 补齐，方案管理由 U16 重写；D-24）。
  U15 功能深度补齐：Var 文件页补左侧资源库目录树（按 AddonPackages 相对目录聚合、
  点击过滤、与搜索/分页叠加）；合集标注重写为分组管理器（内置收藏夹/未分组 +
  自定义分组 + 新建合集/全选/批量改组/批量删除，落 `CollectionDatabase`）。
  U16 逐页像素级复核（CDP 连原版读 box/计算样式后逐页校正，D-26）：开始页底部
  操作条改固定通栏 60px、书签形启动按钮 160×72 贴底、标题行并入左栏、轮播固定
  320px；统计卡片头 19/24/20 且无分隔线；Var 卡片贴边 + 5 列 120px 网格 + 名称块
  55px 并显示包内真实缩略图（`var.getThumbnail`，并发 4，只读中央目录）；按需启动
  重写为方案管理器（分组树/已选清单/生成链接/环境检查）；收藏和隐藏重写为筛选下拉
  + 总数/60 页分页 + 多选删除引用文件；服饰补两标签/标签筛选卡/来源树/按 VAR 分组；
  Hub 改 66px 头 + 通栏 webview；更新内容改发布页版式。
  U17 对齐计划收口：A1–A8 / B1–B6 / C1–C6 落地；服饰升级为
  `.vam` 粒度并补「原文」抽屉，自动选择、变形分析、评分标注与趋势、LLM 流式、
  方案/合集备份、差异批量面板全部接入；统计页四标签已按原版会员工作台重排（D-61）。
  底部状态条后台任务段（`backgroundTasks`）按 1.2.2 语义实现：任务标题 + 动态消息、
  成功移除、失败保留、扫描可取消；所有 UI 触发的同步统一走 `runLibrarySync`。
  「点击查看详情」弹窗按原版结构补步骤条、进度、逐包日志表格、重新扫描与
  暂停/继续（批次边界暂停，不丢已写入索引）。
  合集成员：Var 页勾选后批量「加入合集」（选择器内可新建合集/分组），
  合集卡片点击查看成员并逐个移除；关系落 `collectionItemTable`，重复加入幂等。
  Var 富筛选：按合集筛选 + 高级筛选（收藏/隐藏/异常/内容类型）+ 从预设选择 +
  带上依赖导出；导出走主进程目录选择器，源仍过库根守卫，目标允许库外。
  Var 文件页三视图（U18，D-36）：图片/信息/列表切换、排序下拉 + 升降序、
  头卡「共 N 个文件」+ 分页、左栏目录树 `[全部]`/`AddonPackages` 根 + 可折叠、
  类型标签按包内条目路径判定并落 `basePackageTable.category`。
  Var 表格与详情抽屉（U24，D-42）：表格按原版 6 列（勾选/缩略图/名称/类型/大小/状态），
  点行/卡片打开右侧 480 宽详情抽屉（头卡 + 基本信息 + 合集标注 + 操作 + 包内图片 +
  依赖关系六分区；查看内容/直接打开/打开位置/复制路径/加入合集/补全依赖/删除/重新扫描）。
  服饰资源页（U25，D-43）：黄色提醒条、右贴「扫描全部服装」、181+46 连体搜索 +
  女性服装 100 + 种类 150、标签筛选卡（16px 标题 + 原文按钮 + 卡底居中展开开关）、
  220 宽来源树；原文为标签弹窗。
  剩余五页（U26，D-44）：设置改原版三卡（基础设置含无图模式开关 + 精确依赖三态 +
  日志、网络设置线路 A/B、数据管理四颗清空按钮）+ 通用与下载卡 + 恢复默认设置卡；
  无图模式落 `ui.noImageMode`（当时 19 键，现 27 键，以 `STORE_KEY` 为准），启动写 `<html data-no-image>` 由 CSS 统一模糊缩略图；
  游戏本体页接入 `system.checkNtfs` 显示绿色「NTFS 硬盘」标签；库目录 / 个性化 / 关于按实测核对。
  launch 五页复核（U27，D-45）：按需启动补「已自动检查失效引用/已自动同步」徽章 + 卡头
  图标按钮组 + 208+46 连体搜索；更新内容改原版「说明 + 22px 版本号 + GitHub 链接」
  （无卡片，h1 视觉隐藏）；开始 / Hub 一致，统计页按合规本地全量开放（比原版会员限制态完整）。
  二次复核（U28，D-46）：Var 目录树去掉多余计数（行高 30、每级缩进 24）；清理扫描按钮
  文案回到「开始扫描」；收藏空态去掉多余刷新按钮；服饰自研动作收进「更多」下拉
  （补 `common.more` 键，原先渲染成字面量）。
  全页再对拍（U29，D-47）：Var 默认列表视图（D-66 起改为信息视图）、搜索/视图按钮按原版几何；合集首启种子改为与
  1.2.2 同形（「系统内置」system 组含 S/A 级精选·最近发布·收藏夹 + 「示例合集」user 组，
  `utils/collectionSeed.ts`，动态成员按 `dynamicRuleTable` 计算）；服饰搜索行补齐并默认
  「女性服装」；清理「开始自动选择」扫描前可点；按需启动改扁平两栏（列头在卡外、
  「未分组」卡常驻、分组头按组全选、时间下拉 + 独立搜索按钮）。根因：Demand / Clothing /
  Sweep 三页 `NIcon`/`AppIcon`/`NSelect` 未导入，Vue 静默渲染成空元素；新增契约测试
  `template-imports.test.ts` 与 `i18n-keys.test.ts` 守护（后者一次抓出 13 个缺键）。
  Var 列表三处修正：「创建时间」改读 zip 内 `meta.json` 条目时间（原版口径，此前取文件
  birthtime 导致排序错位；清单条目新增 `time`，旧索引按 `metaTimeZip` 标记升级后重解析一次）；
  列表补齐为原版 8 列；抽屉「依赖关系」打开即查 `packageDependencyTable`（此前挂在
  `update:show` 上永不触发），三段折叠面板可展开包名列表。
  字体与控件（U30）：内嵌原版两份 AlibabaPuHuiTi（Regular / ExtraBold），正文 Regular、
  页面大标题 ExtraBold，51 处合成粗体降为 400；类型 tag 12/600 实色、抽屉多标签
  `categoryTypes`（原版 `categoryList` 语义）；依赖列表改 `n-list` 风格（分隔线 + hover +
  「拥有/缺失」状态 tag）。
  合集标注页（U19，D-37）：分组卡纵向堆叠（标题行 新建合集/重命名/删除/折叠）、
  图片视图 6 列 150×188 卡（封面+勾选+类型标签+「···」菜单+计数徽章+名称条）、
  列表视图五列、点卡进详情子视图（头卡+工具卡+成员区，可添加/批量移除）；
  合集补 `description`/`type`/`customThumbnail`/`createdAt`/`exclusive` 非索引字段。
  下载页（U20，D-38）：四标签对齐——包依赖大卡空态 + 「不确定哪些包缺少依赖」内嵌卡；
  指定包下载改左右双栏（Hub 搜索卡 + 结果行「文件名/作者/许可证/大小」+ 添加、
  右「准备下载（N）」卡清空/下载所选/逐条移除）；从本地导入改三步编号卡
  （来源 → 配置扫描 → 确认并导入）；检索缺失依赖按 1.2.2 `MissingDependencies` 重建（D-62）：
  工具条卡（开始扫描/扫描范围/已选 N 个库目录）+ 独立扫描进度卡 + 结果卡
  （搜索弹窗/类型多选/目录树/操作选中(N)/上下分页/全选当前页）+ `calc(100vh-325px)` 大空态，
  三个弹窗（扫描范围勾选即时生效、搜索包名、单包缺失清单可复制/TXT/CSV），
  依赖判定按「显式版本要求同名文件、`latest` 任意版本、`minN` ≥N」，
  「发送到下载模块」以 direct 模式跳到包依赖标签。
  游戏预设页（U21，D-39）：标题行含库根下拉/管理/「需要更新」提醒/扫描预设/刷新；
  两行操作条（搜索 208+46 连体、按目录筛选、仅看缺失依赖；全选/反选/清空 …… 导出/删除）；
  200 宽类型侧栏（图标 + 名称 + 计数、42 高菜单项）；独立头卡（视图分段/排序/升降序/
  已选择 + 计数/分页/跳至）；卡片 181×243、左上勾选、实心分类色标签。
  收藏和隐藏页（U22，D-40）：标题行（库根下拉 + 管理）+ 独立筛选行（200 宽多选）+
  结果卡（左「总数 N」右分页/页大小/「跳至」）；「全选」直接勾选当前筛选结果。
  清理页（U23，D-41）：重复包改「扫描条 + 筛选卡 + 结果卡」三段（筛选差异计数、
  修改容差/选择规则弹窗、自动选择入规则弹窗）；不被需要的包改单卡三步
  （扫描目录/被需要来源/预设依赖 + 开始计算）；旧版本改左结果 + 右「准备删除」
  两栏（一键选择/删除全部）；整理变形补双视图 + Morph 数量阈值 + 可编辑白名单 + 重复变形指纹分组。
  游戏本体页（D-64）按 1.2.2 实测重排，录入/编辑弹窗抽成开始页与本体页共用的
  `GameBodyEditor`；Var 文件页（D-66）补合集多选筛选、设置到…、依赖获取优先级、
  搜索历史与导出/批量删除弹窗，默认图片视图（D-68 修正 D-66）。
  预设页补图片墙与 480 详情抽屉（依赖折叠/复制到/补全依赖/删除）、
  服饰页补 560 详情抽屉、收藏页与清理重复组接入 VAR 详情抽屉；
  包依赖下载统一走下载清单弹窗（方式/路径/I AGREE，D-69）。
  启动链对齐（D-70 移除菜单守卫）：后台任务运行期间不再禁止切页；Hello 两态
  （校验 VaM.exe / 完成向导建常用文件夹并触发首次同步）；恢复页线路选择 + 重试/退出、
  更新页关闭/去下载、安全页关闭。
  重复页容差改 KB 口径（`duplicateGroupType` / `applyDuplicateTolerance`），
  修改容差弹窗 480 双卡：体积容差 + 无结构差异批量标记/撤销（D-71）。
  合集安全（系统合集不可选/不可删、`exclusive` 保留）与 Var/预设/重复页细节
  （D-72）：Var 同步期 2 秒自动刷新、切目录清空勾选并重置分页；预设按依赖数量排序、
  清除筛选、卡片「···」、页大小 60/120/240；重复卡头组数/文件数/两类计数；
  主题色板 key 与 1.2.2 对齐并补中英文 tooltip。
  外壳与主进程收口（D-73）：四层 Provider（含 `NNotificationProvider`）、
  顶栏明暗两态、`render-process-gone`/第二实例日志、i18n 兜底 `zh-CN`；
  locale 代码保留 `zh-CN`/`en-US`（刻意差异）。
- **安全**：CSP 全量指令（`default-src`/`script-src`/`object-src`/`base-uri`/
  `form-action`）、外链与 webview attach 过白名单、权限请求一律拒绝（D-16）。
- **验证**：`tsc` 0 错、`vue-tsc` 0 错、`eslint` 0 错、
  **74 个文件 / 597 条单测/契约测试绿、82 条 E2E 绿**、三段构建成功（2026-12-12）。
  关于页卡片改为不参与纵向收缩（`flex: none`），1100×600 下主体滚动可达、内容不再被裁切；功能亮点列随页宽 `auto-fit`。
  **图表产物体积**：`DataStatisticsPage` chunk 1,413.06 kB（gzip 300,112 B），基线 98,039 B（gzip 16,676 B），ECharts 净增 1,315,020 B（gzip 283,436 B）。

**已实现**（真实可用）：库根管理、目录浏览、VAR 包名解析、zip 元数据与
**包内缩略图读取**、VAR 清单内存/磁盘缓存、ZIP 句柄池、三模式依赖解析（`off/full/fallback`）、
预设 `.vap`/场景 `.json` 扫描与缺失依赖比对、预设卡片缩略图
（同名 `.jpg` → JPEG data URL）、依赖解析会话、预设 refs 文件列表、
更新检查（GitHub API）、主题/语言切换、配置读写、
文件监听（库根 `.var` 变更 → 1 秒节流推送 → 自动重扫索引，见 A-2 接线）、
**可中断的文件复制/移动**（跨卷 EXDEV 回退，D-17）、
**删除统一进系统回收站**（`fs.deleteFile` / `fs.deleteFiles` / `fs.deleteFilesDetailed` /
`preset.delete` 含同名缩略图，D-67）、
软链创建（含分类失败建议）、路径守卫、**递归 VAR 重复扫描与安全清理**
（最新版本默认保留、手动切换、哈希分类、进度/取消、包名保留复核、逐项删除）、
**基础统计聚合**（VAR 数/字节/作者/重复占用/多版本包/大小分布，复用扫描结果；
健康分仅衡量重复占用，D-19）、**VAR 差异对比**（P4：中央目录 size+CRC32
集合 diff，单组 + 批量 ≤500 组、单组失败占位、进度推送；清理页组行「对比」
弹窗支持 A/B 换选/交换/状态筛选/打包差异提示，D-21/D-22）、
**服饰索引**（A7：**`.vam` 粒度**，一份 `.vam` 一条 —— 实测 749 个目录含多份
`.vam`（最多 69 份），按目录合并会丢条目；`displayName` 空则回退目录名/文件名；
性别以 `itemType` 为准；缩略图按同名主干配对；变体按 `<vam 主干>_<变体名>` 归属；
「原文」抽屉经 `var.readText` 读包内文本，1 MB 上限；场景引用按 `internalId`
匹配（服饰页「场景引用」按钮，存在 / 缺失 / 已关闭三分组）；散装
`Custom/Clothing` 单独解析；**跨包同一 uid 在展示层聚合为一条**（变体并集、
`packageCount` / `otherPackages`，同包双性别不合并）。D-25）、
**按需启动方案管理**（方案/分组落 IndexedDB、已选清单、方案包成员选择、
**生成链接 = 真实本地同步**：`link-packages`/`depend`/`link-folders` 整体重建，
自动同步/依赖分目录两个开关，并生成 `VaM.exe -onDemand="…"` 文本；
环境检查走 `system.checkAdmin` / `system.checkNtfs` 真实探测，D-51）、
**收藏和隐藏引用管理**（`.fav/.hide/.prefs` 列举、类型筛选、分页、缩略图列、
删除只动引用文件不动 VAR 本体、按引用文件名反查 VAR 详情抽屉）、
**合集成员管理**（Var 页批量加入、选择器内联新建合集/分组、合集详情移除，
关系落 `collectionItemTable`）、
**Var 富筛选**（合集 / 收藏 / 隐藏 / 异常 / 内容类型；从预设选择；带依赖导出）、
**清理页五标签**（重复 / 不被需要的包 / 旧版本 / 整理变形 / 按类型整理）、
**自动选择**（保存目录 → 剔除待删目录 → 体积偏好 → 路径序兜底，纯函数 + 可解释）、
**变形分析**（只读中央目录：只认 `Custom/Atom/Person/Morphs/`，性别含 genitalia，
`preloadMorphs` 因实测 0 命中而恒为 null）、
**统计评分标注与趋势洞察**（星级落 `varAnnotationTable`；增长趋势按
`basePackageTable.metaCreateTime` 的月份聚合，最近动态按 60 秒合并同类事件，D-61）、
**LLM 调用 / 流式**（端点用户自填，运行时登记进白名单，D-28）、
**下载管线**（A1：Hub 包查询、进程内 HTTP 队列 3 并发/5 次退避重试/Range 续传/
同名同大小跳过/500ms 聚合推送、外部浏览器分批打开；下载后由渲染层强制同步索引；
第三方 CDN 受白名单限制，D-30）、
**缩略图选图与压缩**（B3：`pick-and-compress`，优先封面而非贴图；>512 KB 经
`@jsquash/*` WASM 解码后缩到 256px 长边 + WebP q72，失败/超大回退原图；D-31）、
**AddonPackages 自动分类**（K-1…K-7：两套布局纯函数、清理页第 5 标签只读分析、
预演→执行、`classify.apply` 主进程串行移动并推 20 条聚合进度、台账
`AddonPackages/_VaMTidy/categories.json` + 一键撤销；D-32）、
**服饰深水区**（C-2…C-7：逐变体缩略图 + 变体浏览；跨包 uid 重复、预设使用率、
体积归因、纯贴图覆盖目录、预设→服饰图；五个新标签 +
`clothing.getInsights` / `clothing.getVariants`；D-33）、
**服饰用户标签旁车（P8）**：按 1.2.2 语义写
`<gameRoot>/Custom/Clothing/.../<同名>.prefs`，支持 `replaceBuiltInTags`，
路径守卫 + 临时文件原子写，不修改 VAR 包体。

逐项的「原版做法 / 本仓现状 / 差在哪 / 验收方式 / 工作量」见
`docs/parity/alignment-plan.md`（含批次顺序与需先决策项）。

下一步：按该计划的批次推进，每域先写 parity 测试再实现。
界面侧的数据接入状态已在 `docs/parity/ui-ux-design.md` §13.5 列出；
U16 的实测基线与逐页改动见同文件 §16。
