# VaMTidy

<p align="center">
  <a href="https://github.com/xingyu1024/VaMTidy/actions/workflows/ci.yml"><img src="https://github.com/xingyu1024/VaMTidy/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/xingyu1024/VaMTidy/releases/latest"><img src="https://img.shields.io/github/v/release/xingyu1024/VaMTidy" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License"></a>
  <img src="https://img.shields.io/badge/platform-Windows-0078D4" alt="Platform Windows">
</p>

VaMTidy 是一款面向 [Virt-A-Mate](https://hub.virtamate.com/)（VaM）本地资源库的桌面管理工具，提供资源索引、依赖分析、重复清理、服饰管理、预设管理与统计等能力。基于 Electron + Vue 3 构建，所有数据保存在本机，不收集遥测，也不上传库内数据。

## 功能特性

- **资源库管理**：多库根配置与切换、目录浏览、游戏本体探测、启动检查与常用文件夹。
- **VAR 索引**：递归扫描 `.var` 包，解析 `meta.json`、中央目录与包内缩略图，提供图片 / 信息 / 列表三视图与详情抽屉。
- **依赖分析**：解析包依赖关系，支持缺失依赖检索、批量补全与依赖解析模式切换。
- **按需启动**：启动方案与分组管理、成员选择、本地同步软链（`link-packages` / `depend` / `link-folders`）及环境检查。
- **清理工具**：重复包扫描与差异对比、不被需要的包、旧版本、整理变形、按类型整理（支持撤销）。
- **服饰资源**：以 `.vam` 为粒度建立索引，支持变体浏览、标签筛选、跨包重复检测、使用率与体积归因。
- **游戏预设**：`.vap` / `.json` 预设扫描、缺失依赖提示、缩略图、导出（可带依赖）与删除。
- **合集与收藏**：合集分组管理、成员维护、备份还原；`.fav` / `.hide` / `.prefs` 引用管理。
- **下载与导入**：Hub 包查询、下载队列（并发、续传、重试）、本地导入与缺失依赖补全。
- **数据统计**：VAR 数量、体积、作者分布、重复占用、多版本统计与增长趋势图。
- **其他**：主题与语言切换、无图模式、LLM 自定义端点、GitHub Releases 更新检查。

## 技术栈

| 层 | 选型 |
| --- | --- |
| 运行时 | Electron 35.7.5（Chromium 134） |
| 渲染框架 | Vue 3 · Naive UI · Pinia · vue-router · vue-i18n |
| 图表 | ECharts 6 · vue-echarts |
| 数据存储 | Dexie（IndexedDB）· electron-store |
| 文件与网络 | chokidar · node-stream-zip · axios · electron-log |
| 构建与测试 | electron-vite · Vite 6 · TypeScript 5.9 · Vitest 3 · Playwright · electron-builder |

## 快速开始

前置要求：

- Node.js ≥ 22.12
- pnpm 11
- Windows 10 / 11（主要构建与运行平台）

```bash
pnpm install
pnpm dev
```

常用命令：

| 命令 | 说明 |
| --- | --- |
| `pnpm dev` | 启动开发模式 |
| `pnpm build` | 构建主进程、preload 与渲染层产物到 `out/` |
| `pnpm typecheck` | 类型检查（主进程 + preload + packages） |
| `pnpm typecheck:vue` | 渲染层类型检查（vue-tsc） |
| `pnpm lint` | ESLint 检查 |
| `pnpm format:check` | Prettier 格式检查 |
| `pnpm test` | 运行单元测试与契约测试（Vitest） |
| `pnpm test:e2e` | 运行 Electron 端到端测试（需先 `pnpm build`） |
| `pnpm dist` | 构建 Windows NSIS 安装包（输出到 `release/`） |
| `pnpm dist:portable` | 构建 Windows 便携版 |

## 项目结构

```text
.
├─ apps/desktop/
│  ├─ main/            Electron 主进程：窗口、IPC 路由、业务服务、网络白名单、日志
│  ├─ preload/         contextBridge 白名单桥，仅暴露 api 命名空间
│  ├─ renderer/        Vue 3 渲染层：页面、组件、状态管理、IndexedDB、主题与国际化
│  └─ tests/           单元测试、契约测试与 Playwright E2E
├─ packages/
│  ├─ contracts/       IPC 契约唯一事实源：通道、错误码、配置键、路由与共享类型
│  └─ vam-formats/     VaM 格式纯解析：VAR 文件名、ZIP 中央目录、依赖、分类与统计
├─ docs/               架构文档
├─ scripts/            图标生成与性能基线脚本
├─ build/              打包用图标资源
└─ .github/            CI 工作流
```

更详细的模块划分与数据流见 [`docs/architecture.md`](docs/architecture.md)。

## 数据与隐私

所有索引、方案、合集、评分与快照均保存在本机：

- **IndexedDB**（5 个库）：包索引、预设、合集、启动方案、统计；
- **electron-store**（`config.json`）：库根、主题、语言、下载偏好等设置；
- **主进程文件缓存**：`var-manifests/`（VAR 中央目录）与 `clothing-index.json`。

出站网络请求统一经过白名单，仅允许访问 `hub.virtamate.com`、`api.github.com`、`github.com` 与 `rsc.cdn77.org`；用户自行配置的 LLM 端点在运行时临时加入白名单。应用不收集遥测，不上传任何库内数据。

## 贡献

欢迎提交 Issue 与 Pull Request。开发约定、检查项与提交流程见 [`CONTRIBUTING.md`](CONTRIBUTING.md)。

## 许可

本项目基于 [MIT License](LICENSE) 开源。

## 免责声明

本项目与 Mesh VR / Virt-A-Mate 官方无关联。「Virt-A-Mate」及相关名称与资源版权归其各自权利人所有。
