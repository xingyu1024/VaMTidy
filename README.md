# VaMTidy

对 [Virt-A-Mate](https://hub.virtamate.com/)（VaM）本地资源库的**索引、体检与治理**桌面工具。

界面与行为以 **VaM Box 1.2.2** 为对齐目标（行为等价优先、界面一致性并列），
Electron + Vue 3 + Naive UI 实现，数据全部落在本地：

- **不使用**任何 VaM Box 的源码、常量表、加密协议或授权实现；
- **不连接** `vambox.top` 等私有服务端，会员/付费能力全部本地自研实现；
- 出站网络只允许 `hub.virtamate.com`、`api.github.com` 与 Hub 附件 CDN。

## 功能概览

| 分区 | 能力 |
| --- | --- |
| 开始 | 库根切换、真实启动、常用文件夹、本地轮播/公告、启动检查 |
| 游戏本体 / 库目录 | 本体探测（NTFS / 桌面模式入口）、多库根管理、目录浏览 |
| 按需启动 | 启动方案/分组管理、包成员选择、**本地同步软链**（`link-packages` / `depend` / `link-folders`）、环境检查 |
| Hub / 更新内容 | 内嵌 Hub 页面、GitHub Releases 更新检查 |
| 数据统计 | VAR 数/体积/作者/重复占用/多版本、大小分布、评分标注、趋势快照 |
| Var 文件 | 索引列表（图片/信息/列表三视图 + 表格）、详情抽屉、富筛选、导出（可带依赖）、收藏/隐藏 |
| 合集标注 | 分组管理、成员增删、封面/描述、备份还原 |
| 下载 | Hub 包查询与下载队列（并发/续传/重试）、本地导入、缺失依赖检索与补全 |
| 服饰资源 | `.vam` 粒度索引、变体浏览、标签筛选、跨包重复检测与聚合、使用率、材质与体积归因、「原文」抽屉 |
| 清理 | 重复包（差异对比 + 批量）、不被需要、旧版本、整理变形、按类型整理（可撤销） |
| 游戏预设 | 扫描、缺失依赖、按目录筛选、导出（可带依赖）、删除 |
| 收藏和隐藏 | `.fav`/`.hide`/`.prefs` 引用管理、缩略图、批量清理 |

完整能力清单与实现边界见 [`AGENTS.md`](AGENTS.md)；
与 1.2.2 的**刻意差异**见 [`docs/parity/deviations.md`](docs/parity/deviations.md)。

## 开发

前置：Node.js ≥ 22.12、pnpm 11。

```bash
pnpm install
pnpm dev            # 开发模式
```

质量门槛（全部必须为 0 错）：

```bash
pnpm typecheck      # 主进程 + preload + packages（tsc）
pnpm typecheck:vue  # 渲染层（vue-tsc）
pnpm lint           # ESLint 9 flat config
pnpm test           # Vitest：unit + contract
```

端到端（**跑的是 `out/` 构建产物**，改完源码要先构建）：

```bash
pnpm build
pnpm test:e2e
```

## 打包

```bash
pnpm dist           # NSIS 安装包（x64）
pnpm dist:portable  # 便携版
```

产物在 `release/`。不做自动更新（仅保留手动检查 GitHub Releases）。

## 数据与隐私

所有索引、方案、合集、评分与快照都保存在本机：

- **IndexedDB**（5 个库，结构与 1.2.2 同构）：包索引、预设、合集、方案、统计；
- **electron-store**（`config.json`）：库根、主题、语言、下载偏好等设置；
- **主进程文件缓存**：`var-manifests/`（VAR 中央目录）与 `clothing-index.json`。

不收集遥测、不上传任何库内数据。

## 合规声明

- 本项目与 Mesh VR / 官方 VaM、以及 VaM Box 的作者均无关联；
- 「VaM」相关名称与资源版权归其各自权利人；
- 会员、支付、授权相关功能**不实现**，界面也不提供购买入口；
- 不打包任何第三方提权二进制（如 `elevate.exe`），软链失败时明确提示原因。

## 许可

[MIT](LICENSE)
