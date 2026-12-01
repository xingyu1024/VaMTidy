# F:\VAM 软件详细分析

> 分析对象：`F:\VAM`（Virt-A-Mate，简称 VaM）安装与运行目录。
> 分析日期：2026-11-30。**本次仅做只读取证与文档记录，未修改任何代码或数据。**
> 所有数字均为当日实测，未使用记忆或推测。

## 这是什么东西

`F:\VAM` 是 **Virt-A-Mate（VaM）** 的完整运行目录——Mesh VR, LLC 出品的
Unity 单机 VR 交互应用。目录本身不是安装包，而是「已安装 + 已长期使用 +
经过人工整理」的运行态：里面既有官方程序与运行时（Unity 2018.1.9f2、
BepInEx 5.4.23.5、CEF 内嵌浏览器），也有用户积累的 4144 个内容扩展包
（`.var`，共约 208 GB）和一套自建的整理/审计工具链（`.workbuddy`）。

**规模**：总体积 **227 GB**，**6465 个文件**，**1141 个目录**。

## 文档索引

| 文件 | 内容 |
|---|---|
| [01-overview-and-layout.md](01-overview-and-layout.md) | 软件身份、目录总览、根目录 52 个条目全清单、14 个一级目录逐一详解、目录树 |
| [02-runtime-and-binaries.md](02-runtime-and-binaries.md) | 启动链（Doorstop → BepInEx → Unity）、全部 PE 二进制的版本取证、BepInEx 配置与实测日志、插件清单、VaM_Data 内部结构、启动参数 |
| [03-config-and-file-formats.md](03-config-and-file-formats.md) | 根级配置文件（`prefs.json` 101 键、`config` 加密 blob、白名单）、`.var`/`.vap`/`.vam`/`.prefs`/`.vmi`/`.vmb`/`.depend.txt` 等全部文件格式、场景与贴图格式 |
| [04-data-inventory-and-stats.md](04-data-inventory-and-stats.md) | `_Meta/index.csv` 列定义与统计、内容类型分布、作者分布、依赖关系、重复与隔离记录、异常条目清单、Custom/Saves/BrowserProfile 明细、已知风险 |

## 核心结论速览

1. **运行时是 Unity 2018.1.9f2**（`VaM.exe` 与 `UnityPlayer.dll` 的版本资源均为
   `2018.1.9.10931241` / `2018.1.9f2_a6cc294b73ee`），x64 PE32+，走
   **Doorstop 4.5.0 → BepInEx 5.4.23.5 → Unity Chainloader** 的注入链。
2. **BepInEx 实际只加载 4 个插件**：AutoConfirmLoadOfPlugins 1.2、
   XUnity.AutoTranslator 5.1.0、XUnity.ResourceRedirector 2.0.0、VaM DLSS 1.0.3。
   另有 5 个松散插件 dll（FasterVaM / RenderToMovie / RenderToVR / SuperMode /
   Vectrosity，均为 2023-02-22）**不在加载列表中**。
3. **内容以 `.var` 包为唯一载体**：本质是 **zip**，内含 `meta.json` 元数据 +
   按 `Custom/`、`Saves/` 原路径展开的内容文件。全库 4144 个 `.var`，
   3764 条索引记录，583 个作者目录。
4. **`.var` 的引用串是 `作者.包名.版本:/Custom/...`**，因此**移动 `.var` 文件安全**
   （VaM 递归扫描子目录），但**重命名 `.var` 会断掉所有引用**。
5. **用户偏好已固化在 `.workbuddy/memory/`**：删除前必须询问、优先隔离目录而非
   永久删除、分类规则为「作者一级目录 + `_Meta/index.csv` 提供用途维度」。
6. **存在已知损坏**：1 个 0 字节的 `MVRPlugin_...dll`、1 个解压损坏被隔离的
   `.var`、`_Meta/index.csv` 中 1 条元数据异常、若干 0 字节/坏 zip 的 `.var`。

## 取证方法

全部为只读操作，未执行任何写入：

- 目录与文件清点：`ls` / `find` / `du`
- 文本配置：`cat` / `head` / `tail`
- 二进制版本资源：直接解析 PE 的 `VS_VERSION_INFO` 资源段（UTF-16 提取）
- `.var` 包结构：Python `zipfile` 读取条目表与 `meta.json`
- 统计聚合：`awk` / Python `csv`
