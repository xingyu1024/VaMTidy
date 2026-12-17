# 贡献指南

感谢参与 VaMTidy 的开发。提交代码前请阅读以下约定。

## 开发环境

- Node.js ≥ 22.13
- pnpm 11
- Windows 10 / 11

```bash
git clone https://github.com/xingyu1024/VaMTidy.git
cd VaMTidy
pnpm install
pnpm dev
```

## 提交前检查

以下检查必须在本地通过：

```bash
pnpm typecheck
pnpm typecheck:vue
pnpm lint
pnpm format:check
pnpm test
```

- 涉及主进程、preload 或渲染层改动的提交，请先构建再运行端到端测试：

```bash
pnpm build
pnpm test:e2e
```

CI 在 `windows-latest` 上执行类型检查、Lint、格式检查、单元/契约测试与构建。推送 tag 时，CI 会校验 tag 与 `package.json` 版本一致，构建 NSIS 安装包与便携版并发布到 GitHub Releases；手动触发 workflow 可只构建并下载产物，不发布 Release。

## 代码约定

### 契约先行

新增或修改 IPC 通道时，先更新 `packages/contracts/src/channels.ts`，再同步主进程、preload 与渲染层。通道与推送事件数量由契约测试守护，数量变化需同步更新测试。

### 进程边界

- `ipcMain.handle` 只能出现在 `apps/desktop/main/ipc/router.ts`，各业务模块通过 `handle()` 注册。
- `window.api` 只能在 `apps/desktop/renderer/src/api/` 中访问；preload 仅暴露 `api` 命名空间，不暴露 `ipcRenderer` 等底层对象。
- preload 不写业务逻辑，渲染层不直接调用 Node API。

### 文件与网络安全

- 复制、移动、删除、创建软链等写操作必须先经过 `apps/desktop/main/util/path-guard.ts` 的库根校验。
- 文件搬运统一使用 `apps/desktop/main/services/fs-transfer`（可中断，支持跨卷回退）。
- 出站请求必须经过 `apps/desktop/main/net/whitelist.ts`；新增允许的主机需同步更新白名单与测试。

### 配置与界面

- 渲染层配置键统一使用 `packages/contracts/src/store-keys.ts` 中的 `STORE_KEY.*`，禁止裸键字符串。
- Vue 模板中不要写多语句内联处理器，复杂逻辑抽成方法（契约测试会检查）。
- 样式优先使用 `renderer/src/theme/tokens.css` 中的设计令牌。

### 测试

- 新增行为应补充对应的单元测试；涉及 IPC 契约的改动需同步契约测试。
- 测试应确定、隔离，不依赖本机绝对路径；依赖真实资源库的测试在路径不存在时跳过。

## 提交信息

提交信息使用 Conventional Commits 格式，简述使用中文，例如：

```text
feat(varfile): 支持按合集筛选并导出依赖
fix(delete): 删除操作统一进入系统回收站
docs: 补充架构说明
```

## Pull Request

- 保持改动聚焦，避免在同一 PR 中混入无关重构。
- 描述中说明变更内容、验证方式与影响范围。
- 确保所有检查通过，并已更新相关文档与测试。
