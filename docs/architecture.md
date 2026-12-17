# 架构说明

## 总览

VaMTidy 是基于 Electron 的桌面应用，分为三层：

```text
renderer (Vue 3)  ──window.api──▶  preload (contextBridge)  ──IPC──▶  main (Node.js)
      │                                                                    │
      ├─ Pinia / vue-router / i18n                                         ├─ 业务服务
      ├─ Dexie (IndexedDB)                                                 ├─ 文件与网络
      └─ 组件与页面                                                         └─ electron-store
```

- **主进程**：窗口生命周期、IPC 路由、文件系统访问、网络请求、日志与后台任务。
- **preload**：按契约生成白名单桥，仅暴露 `api` 命名空间。
- **渲染层**：页面与交互、状态管理、IndexedDB 持久化与主题渲染。

## 目录结构

```text
apps/desktop/
  main/
    index.ts              生命周期入口
    window/               窗口创建与导航守卫
    ipc/                  按领域拆分的 IPC handler，router.ts 统一封装 handle()
    services/             业务实现（VAR 索引、依赖、差异、服饰、清理、下载等）
    net/whitelist.ts      出站网络白名单
    store/                electron-store 配置
    util/path-guard.ts    写操作路径守卫
    log/                  分模块日志
  preload/
    index.ts              contextBridge 白名单桥
  renderer/src/
    api/                  进程边界唯一出口
    router/               路由与菜单映射
    layouts/              外壳布局
    pages/                业务页面
    components/           通用与业务组件
    stores/               Pinia 状态
    db/                   IndexedDB schema、仓储与同步逻辑
    i18n/                 中英文文案
    theme/                设计令牌与 Naive UI 主题
    utils/                纯函数工具
  tests/
    unit/                 Vitest 单元测试
    contract/             契约与模板静态检查
    e2e/                  Playwright 端到端测试
packages/
  contracts/              IPC 通道、错误码、配置键、路由与共享类型
  vam-formats/            VAR 文件名、ZIP 中央目录、依赖、分类、统计等纯解析
```

## IPC 契约

`packages/contracts` 是跨进程契约的唯一事实源：

- `channels.ts`：188 个 IPC handler 与 17 个推送事件；
- `errors.ts`：三段式错误（`code` / `message` / `hint`）；
- `store-keys.ts`：27 个 electron-store 配置键；
- `routes.ts`：3 个分区与 17 个业务路由；
- `types.ts`：跨层共享类型。

新增通道的流程：先在 `channels.ts` 声明，再在 `main/ipc/<domain>.ts` 通过 `handle()` 注册，随后补充 preload 与渲染层调用，并同步契约测试。

## 数据存储

### IndexedDB（Dexie）

渲染层使用 5 个数据库：

| 数据库 | 版本 | 用途 |
| --- | --- | --- |
| `CommonDatabase` | 1 | 库目录与常用文件夹 |
| `PackageDatabase` | 5 | VAR 元数据、路径与依赖索引 |
| `DemandDatabase` | 4 | 按需启动方案与分组 |
| `PresetDatabase` | 3 | 游戏预设索引 |
| `CollectionDatabase` | 4 | 合集、分组与成员关系 |

库名、表名、版本与索引串属于持久化契约，结构变化必须提供迁移。

### 主进程存储

- `electron-store`：库根、主题、语言、下载偏好等配置。
- `var-manifests/`：VAR 中央目录清单缓存。
- `clothing-index.json`：服饰索引缓存。

## 安全边界

- 渲染进程启用上下文隔离，preload 仅暴露白名单 `api`。
- 页面设置 CSP，禁止未授权脚本与外部资源加载。
- 外链打开、webview 挂载与出站请求均经过白名单校验。
- 写操作经过 `path-guard` 校验库根范围；删除进入系统回收站。
- 文件复制/移动使用可中断的 `fs-transfer`，跨卷时自动回退。
- 安装包不包含第三方提权二进制；软链创建失败时返回明确原因。

## 构建与测试

- `electron-vite` 分别构建 `main`、`preload`、`renderer` 到 `out/`。
- `electron-builder` 生成 NSIS 安装包与便携版到 `release/`。
- Vitest 覆盖单元测试与契约测试；Playwright 驱动 Electron 运行 E2E（针对 `out/` 产物，需先构建）。
- CI 在 Windows 上执行安装、类型检查、Lint、格式检查、测试与构建。
