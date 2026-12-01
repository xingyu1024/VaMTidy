# 01 · 总览与目录结构

## 1. 软件身份

| 项 | 值 | 取证方式 |
|---|---|---|
| 软件名 | Virt-A-Mate（VaM / Virt-A-Mate） | `VaM_EULA.html`、`VaM_Data/app.info` |
| 版权方 | Mesh VR, LLC | `VaM_EULA.html` |
| 应用 ID | `application.generated.unity.vam.exe` | `vrmanifest` |
| 引擎 | Unity **2018.1.9f2**（构建号 `a6cc294b73ee`） | `VaM.exe` / `UnityPlayer.dll` 版本资源 |
| 运行时 | .NET / Mono，CLR `2.0.50727.1433` | `BepInEx/LogOutput.log` |
| 注入框架 | Doorstop **4.5.0** + BepInEx **5.4.23.5** | `.doorstop_version`、`BepInEx.dll` 版本资源 |
| 目标平台 | Windows x64 桌面 + VR（OpenVR / Oculus / SteamVR） | PE 头、`Assets/VaMAssets/SteamVR_Bindings` |
| 内容模型 | `.var` 扩展包（zip 容器），含人物/服装/头发/场景/音效/插件 | 实测解包 |

`VaM_Data/app.info` 内容为两行：`MeshedVR` / `VaM`，即公司名与产品名。

## 2. 目录总览

根目录 **52 个条目**，总体积 **227 GB**，**6465 文件 / 1141 目录**。

| 路径 | 体积 | 文件数 | 用途 |
|---|---|---|---|
| `AddonPackages/` | **208 G** | 4150 | 全部 `.var` 内容扩展包，按作者分目录 |
| `VaM_Data/` | **17 G** | — | Unity 构建产物：Managed 程序集、Plugins、资源包 |
| `Custom/` | **1.5 G** | 700 | 已解压的内容：Atom 资产、服装、头发、脚本、音效 |
| `BepInEx/` | 394 M | 87 | 注入框架本体、配置、插件、翻译 |
| `BrowserProfile/` | 107 M | 414 | 内嵌 CEF 浏览器的用户数据（Cookie、IndexedDB、缓存） |
| `_Trash_20261126/` | 98 M | — | 隔离区（重复文件 + 损坏包） |
| `.workbuddy/` | 54 M | — | 自建整理/审计工具链与记录 |
| `Saves/` | 50 M | 132 | 场景存档、预设、插件数据、动捕 |
| `Mono/` | 3.2 M | — | Mono 运行时（`EmbedRuntime` + `etc`） |
| `_Meta/` | 464 K | 1 | `index.csv` 全库索引 |
| `logs/` | 5.2 K | 3 | 迁移与补丁日志 |
| `Assets/` | 62 K | — | 仅 `VaMAssets/SteamVR_Bindings`（VR 手柄绑定 JSON） |
| `Keys/` | 25 B | 1 | `1.21/key.json` |
| `Cache/` | 空 | 0 | `PackageJSON` / `Textures` / `Videos` 三个空子目录 |
| `Temp/` | 空 | 0 | 空 |
| `AddonPackagesFilePrefs/` | 空 | 0 | 空目录 |
| `AddonPackagesUserPrefs/` | 22 K | 174 | 各插件的 `.prefs` 用户偏好 |
| `BepInEx_Shim_Backup/` | 272 K | — | BepInEx Harmony shim 备份 |

> 体积用 `du -sh` 实测；`VaM_Data/Plugins` 单目录即约 176 MB（内含整套 CEF）。

## 3. 根目录 52 个条目全清单

### 3.1 程序与运行时二进制

| 文件 | 大小 | 类型 | 说明 |
|---|---|---|---|
| `VaM.exe` | 648,704 B | PE32+ GUI x86-64 | 主程序入口，Unity 启动器 |
| `UnityPlayer.dll` | 22,316,968 B | PE32+ GUI x86-64 | Unity 播放器核心 |
| `UnityCrashHandler64.exe` | 1,426,888 B | PE32+ GUI x86-64 | Unity 崩溃处理器（**无版本资源**） |
| `WinPixEventRuntime.dll` | 42,704 B | PE32+ GUI x86-64 | Microsoft PIX 遥测运行时 `1.0.1701.26001` |
| `VaM_Updater.exe` | 1,517,056 B | PE32 **Mono/.Net** 32-bit | 更新器；版本资源实为 **ICSharpCode.SharpZipLib 0.86.0.518** |
| `MHLab.PATCH.dll` | 155,648 B | PE32 **Mono/.Net** 32-bit | `MHLab.PATCH 1.0.0.0`，Copyright 2018 |
| `winhttp.dll` | 26,112 B | PE32+ GUI x86-64 | BepInEx 5 的 HTTP 转发 shim（**版本串 2026-02-08**，说明 BepInEx 为后装） |
| `MVRPlugin_AcidBubbles_Timeline_275__..._0.dll` | **0 B** | 空文件 | **解压失败残留，0 字节，完全无效** |

### 3.2 配置与清单文件

| 文件 | 大小 | 说明 |
|---|---|---|
| `prefs.json` | — | VaM 全局偏好，**101 个键**（详见 03 文档） |
| `config` | 2,456 B | **ASCII 但内容为加密/随机 blob**，单行无换行，无法文本解析 |
| `version` | 23 B | `uIXuoeXO/qx1oQt8vpwEUg==`（Base64，内容不明） |
| `doorstop_config.ini` | 1,460 B | Doorstop 配置，指向 `BepInEx\core\BepInEx.Preloader.dll` |
| `.doorstop_version` | 5 B | `4.5.0` |
| `whitelist_domains.json` | — | 内嵌浏览器白名单：google.com、virtamate.com、sxvr.com、youtube.com、youtu.be、patreon.com、imgur.com |
| `browse_sites.json` | 64 B | 书签：仅 `["Google", "https://google.com"]` |
| `vrmanifest` | — | VR 应用清单，`launch_type: url`，`url: steam://launch/` |
| `changelog.txt` | 338 B | Doorstop 自身变更：4 commits since v5.4.23.4，升级到 4.5.0 |
| `migrate.log` | 45 B | `No files found that need migrating` |
| `VaM_EULA.html` | 65,190 B | 最终用户许可协议（HTML 内嵌 `<pre>`） |

### 3.3 说明文档（第三方 mod）

| 文件 | 说明 |
|---|---|
| `VamDlssNr-README.txt` | VaM DLSS 1.0.3 完整说明（24,659 B） |
| `VamDlssNr-CHANGELOG.md` | 同上变更日志（137,676 B） |
| `VamDlssNr-BUILD-INFO.txt` | 构建信息：build id `1B41E01D`，commit `e223b162…`，打包于 2026-09-08，含三个文件的 SHA-256 |

### 3.4 启动脚本（11 个 `.bat`）

全部为 `START "<标题>" VaM.exe <参数>` 形式：

| 脚本 | 参数 |
|---|---|
| `VaM (Config).bat` | `-show-screen-selector` |
| `VaM (Desktop Mode).bat` | `-vrmode None` |
| `VaM (OpenVR).bat` | `-vrmode OpenVR` |
| `Baseline Benchmark.bat` | `-benchmark BenchmarkBaseline -vrmode None` |
| `CPU Benchmark.bat` | `-benchmark BenchmarkCPU -vrmode None` |
| `CPU High Physics Benchmark.bat` | `-benchmark BenchmarkCPUHighPhysics -vrmode None` |
| `ClothSim Benchmark.bat` | `-benchmark BenchmarkClothSim -vrmode None` |
| `Crypt Benchmark.bat` | `-benchmark BenchmarkCrypt -vrmode None` |
| `GPU Benchmark.bat` | `-benchmark BenchmarkGPU -vrmode None` |
| `Hair Benchmark.bat` | `-benchmark BenchmarkHair -vrmode None` |
| `HairRender Benchmark.bat` | `-benchmark BenchmarkHairRender -vrmode None` |
| `HairSim Benchmark.bat` | `-benchmark BenchmarkHairSim -vrmode None` |

> 共 12 个 `.bat`。**Benchmark 模式共 9 种**，覆盖基线 / CPU / CPU 高物理 /
> 布料 / 加密 / GPU / 头发（整体、渲染、模拟）。

## 4. 一级目录详解

### 4.1 `AddonPackages/` — 内容包仓库（208 GB）

- **586 个子目录**（含根自身计 586，实际作者目录 **583** 个 + 若干功能残留）。
- **4144 个 `.var`**，另有 4 个 `.txt`（`.depend.txt` 下载清单）、
  1 个 `.ziip`（`Dnaddr.Cabernet_v2.ziip`，646 MB，扩展名拼写错误）、
  1 个 `.orig`（`YameteOuji.YmO_240808_Skirt_PocketA.2.var.orig`）。
- 分类规则（据 `.workbuddy/memory/2026-11-26.md`）：`AddonPackages/<作者>/<包名>.var`，
  **不再使用功能目录**（此前试过「按用途分目录」的方案，因误判率 15–30% 已回退）。
- 用途维度不体现在目录上，而体现在 `_Meta/index.csv` 的 `type_guess` 列。

### 4.2 `VaM_Data/` — Unity 构建产物（17 GB）

| 子目录/文件 | 说明 |
|---|---|
| `Managed/` | **152 个文件**，含 `Assembly-CSharp.dll`（VaM 主逻辑）、`MHLab.PATCH.dll`、**62 个 `UnityEngine.*.dll` 模块**、`SteamVR.dll`、`SteamVR_Actions.dll`、`Bass.Net.dll`、`NAudio.dll`、`ICSharpCode.SharpZipLib.dll`、`Mono.Cecil.dll` 等 |
| `Plugins/` | 原生插件 + **整套 CEF 浏览器**（`ZFGameBrowser.exe`、`zf_cef.dll`、`chrome_elf.dll`、`cef.pak`、`icudtl.dat`、`locales/`、`v8_context_snapshot.bin`、`libEGL.dll`、`libGLESv2.dll`、`libmpg123-0.dll`、`bass.dll`、`widevinecdmadapter.dll`），以及 VR 插件（`OVRPlugin.dll`、`OVRLipSync.dll`、`OVRGamepad.dll`、`OVRVoiceMod.dll`、`AudioPluginOculusSpatializer.dll`、`AudioPluginMsHRTF.dll`、`openvr_api.dll`、`ConvexDecompositionDll.dll`、`LeapC.dll`、`MemoryReporter.dll`、`ZFProxyWeb.dll`、`ThirdPartyNotices.txt`） |
| `Resources/` | 3 项：`browser_assets`、`unity default resources`、`unity_builtin_extra` |
| `StreamingAssets/` | 场景资源包（`a_ani`、`a_apt`、`a_cry`、`a_cyb`、`a_drh`、`a_dsb`、`a_faw` … 及对应 `*_mat`），另有 `StandaloneWindows64` 与 `StandaloneWindows64.manifest` |
| `globalgamemanagers` / `globalgamemanagers.assets` | 全局游戏管理器（31 MB assets） |
| `resources.assets` / `resources.assets.resS` | 资源索引（22.8 MB / 25.4 MB） |
| `level0` – `level9` | 10 个场景二进制（`level5` 最大 6.5 MB，其余多为 1–2 MB，`level0` 仅 5.3 KB） |
| `sharedassets0.assets` / `sharedassets1.assets` | 共享资源索引 |
| `app.info` | `MeshedVR` / `VaM` |
| `boot.config` | `gfx-enable-native-gfx-jobs=` / `wait-for-native-debugger=0` |

### 4.3 `Custom/` — 已解压内容（1.5 GB，700 文件）

这是 `.var` 包解压后的落地目录，VaM 运行时从这里读取内容。

| 子目录 | 体积 | 说明 |
|---|---|---|
| `Atom/` | **1.3 G** | Atom 资产（人物、道具、场景件），**116 个二级目录 / 464 文件** |
| `Clothing/` | 138 M | `Female/`、`Male/`、`Neutral/` 三类 |
| `Hair/` | 19 M | `Female/`、`Male/` |
| `Sounds/` | 3.9 M | 音效 |
| `Assets/` | 21 M | `MeshedVR/car_sedan.assetbundle` + jpg |
| `PluginData/` | 544 K | 插件数据 |
| `SubScene/` | 20 K | 子场景 |
| `Images/` | 28 K | 图片 |
| `Scripts/` | 71 K | C# 脚本（`MeshedVR/`、`Blazedust/`、`MMDPlayer/`、`Regguise/` …，含 `.csproj`/`.sln`） |
| `Certificates/` | — | `ZHFX.MMDPlayer313.zc`（64 B）、`private.pfx`（24 B）——**MMDPlayer 的证书文件** |
| `Atom/` 内典型结构 | — | `Custom/Atom/Person/Morphs/<部位>/*.vmi|*.vmb`（变形）、`Custom/Atom/Person/Textures/<名>/*.png` |

> `logs/xxxxx.log` 记录了一次历史故障：插件 `_SB_ZHFX_.ZHFXSBPlugin` 在
> `resetSecurityChecks()` 时因路径 `E:\VAM\Custom\Certificates\ZHFX.MMDPlayer313.zc`
> 不存在而抛 `DirectoryNotFoundException`——说明该插件曾在 `E:\VAM` 下运行，
> 迁移到 `F:\VAM` 后路径失效。

### 4.4 `BepInEx/` — 注入框架（394 MB，87 文件）

```
BepInEx/
├── core/           BepInEx.dll, BepInEx.Preloader.dll, BepInEx.Harmony.dll,
│                   0Harmony.dll, 0Harmony20.dll, Mono.Cecil*.dll,
│                   MonoMod.RuntimeDetour.dll, MonoMod.Utils.dll,
│                   XUnity.Common.dll, HarmonyXInterop.dll（+ 对应 .xml）
├── config/         BepInEx.cfg, AutoTranslatorConfig.ini,
│                   com.virtamate.vamplugins.autoconfirmloadofplugins.cfg,
│                   gravydevsupreme.xunity.resourceredirector.cfg,
│                   uncleburrito.vamdlssnr.cfg
├── plugins/        FasterVaM.dll, RenderToMovie.dll, RenderToVR.dll,
│                   SuperMode.dll, Vectrosity.dll（松散）
│                   VamDlssNr/（含 ngx/、nvngx.dll/ 子目录）
│                   VAMPlugins/AutoConfirmLoadOfPlugins.dll
│                   XUnity.AutoTranslator/、XUnity.ResourceRedirector/
├── patchers/       空目录
├── cache/          chainloader_typeloader.dat, harmony_interop_cache.dat
├── Translation/    zh-CN/Text/*.txt（汉化）、zh-CN/Texture/*.png
└── LogOutput.log   71,129 B 启动日志
```

`BepInEx_Shim_Backup/` 是其备份，仅含 `core/BepInEx.Harmony.dll` 与
`plugins/VamDlssNr/`（2026-08-31 的 shim 快照）。

### 4.5 `BrowserProfile/` — 内嵌浏览器数据（107 MB，414 文件）

CEF（Chromium Embedded）用户目录，证明 VaM 内嵌了一个完整的 Chromium 浏览器
（用于 Hub 浏览、插件下载、网页内容）。含 `Cookies`、`IndexedDB`、
`Local Storage`、`Service Worker`、`blob_storage`、`databases`、`GPUCache`、
`Code Cache`、`QuotaManager`、`Visited Links`、`VideoDecodeStats`、
`Session Storage`、`Cache`。

`LOG` 显示该目录曾在两个盘符间迁移：`E:\VAM\BrowserProfile` → `F:\VAM\BrowserProfile`。

### 4.6 `Saves/` — 存档（50 MB，132 文件）

| 子目录 | 说明 |
|---|---|
| `scene/` | **15 个条目**（`*.json` + `*.jpg` 成对），如 `3p_liu`、`ahegao`、`ahego1_liu` |
| `Empty/full/` | 空场景模板：`舌头上下.json` + `.jpg` |
| `mocap/` | **空** |
| `PluginData/` | **14 个插件数据目录**：`Aeternum`、`AliveCore`、`Blazedust/CUAManager`、`CheesyFX/{BodyLanguage,FlexIt,ShakeIt}`、`Chokaphi/DecalMaker`、`Foost/{CustomCollider,SexyFluids}`、`JayJayWon/BrowserAssist`、`Mestre`、`Naturalis/{BootyMagicPresets,TittyMagicPresets}`、`PluginIdea/{Common,HPVLB}`、`PoseHelper`、`vamstory/backups` |

### 4.7 `_Meta/` — 全库索引

仅一个文件 `index.csv`（474,368 B，**3765 行** = 1 行表头 + **3764 条包记录**）。
列定义与统计见 [04 文档](04-data-inventory-and-stats.md)。

### 4.8 `.workbuddy/` — 自建整理工具链（54 MB）

| 子目录/文件 | 说明 |
|---|---|
| `memory/2026-10-28.md` | 全库审计记录：232 GB / 4269 包 / 3717 唯一包 / 579 作者；清理分级 A–G；关键技术结论 |
| `memory/2026-11-26.md` | 依赖去重与归位记录；**用户偏好：删除前必须询问、优先隔离目录** |
| `duplicate_report.json` | 20 组 MD5 完全重复文件（约 966 MB）明细 |
| `audit/` | 一整套审计脚本与产物：`analyze.py`、`classify.py`、`scan_inside.py`、`scan_meta.py`、`check_deps.py`、`check_translation.py`、`crawl_hub.py`、`repair_meta.py`、`reorganize.py`、`move_plan_*.csv`、`cleanup_candidates.csv`、`dep_report.csv`、`missing_dependencies_full.csv`、`broken_entries.json`、`analysis.json`、`meta.json`、`meta_backup/`、`refs.json`、`pkg_refs.json`、`VaM资源整理方案.md` 等 |
| `backup_20261028/` | 备份：`AutoTranslatorConfig.ini`、`Console.ini`、`Text`、`pkg_fixed`、`plugins_disabled`、`plugins_removed` |

### 4.9 `_Trash_20261126/` — 隔离区（98 MB）

| 路径 | 说明 |
|---|---|
| `manifest.json` | 隔离/归位操作记录：每条含 `action`、`from`、`to`、`size`、`md5`、`reason` |
| `00_Corrupt/YUKINA.YUKINA_NEW_YU_MIN_A.1.var` | 102,235,618 B，**zip CRC/解压错误（invalid distance code）**，已隔离 |

`manifest.json` 中记录的 `action` 有两类：`quarantine_corrupt`（隔离损坏包）与
`classify`（把根目录平铺的包归位到作者子目录）。

### 4.10 其余目录

- **`Mono/`**：`EmbedRuntime/mono.dll`、`MonoPosixHelper.dll`、`etc/mono`。
- **`Keys/1.21/key.json`**：`{ "C91927": "true" }`——25 B 的单一键值。
- **`Cache/`**：`PackageJSON`、`Textures`、`Videos` 三个空子目录。
- **`Assets/VaMAssets/SteamVR_Bindings/`**：SteamVR 手柄绑定 JSON，含
  `actions.json`、`binding_vive.json`、`binding_rift.json`、
  `bindings_oculus_touch.json`、`bindings_knuckles.json`、
  `bindings_holographic_controller.json`、`bindings_vive_controller.json`、
  `bindings_vive_cosmos_controller.json`、`binding_vive_pro.json`、
  `binding_vive_cosmos.json`，以及 6 个 `binding_vive_tracker_*.json`
  （camera / chest / keyboard / left_foot / left_shoulder / right_foot）。
- **`AddonPackagesUserPrefs/`**：174 个 `.prefs`，命名 `作者.插件名.版本.prefs`。
- **`logs/`**：`migrate.log`、`patch.log`（3,822 B）、`xxxxx.log`（前述 MMDPlayer 故障）。
- **`Temp/`、`AddonPackagesFilePrefs/`**：均为空。

## 5. 目录树（一级 + 关键二级）

```
F:\VAM                                    227 GB / 6465 文件 / 1141 目录
├── VaM.exe · UnityPlayer.dll · UnityCrashHandler64.exe
├── VaM_Updater.exe · MHLab.PATCH.dll · winhttp.dll · WinPixEventRuntime.dll
├── MVRPlugin_AcidBubbles_Timeline_..._0.dll        ← 0 字节，无效
├── VamDlssNr-{README.txt,CHANGELOG.md,BUILD-INFO.txt}
├── VaM_EULA.html
├── *.bat ×12                                     启动与 9 种 Benchmark
├── prefs.json · config · version
├── doorstop_config.ini · .doorstop_version(4.5.0)
├── whitelist_domains.json · browse_sites.json · vrmanifest
├── changelog.txt · migrate.log
│
├── AddonPackages/                 208 G  583 作者目录 / 4144 .var
│   ├── <作者>/<包名>.<版本>.var
│   ├── <作者>/<包名>.var.depend.txt         下载清单（仅 4 个）
│   ├── Dnaddr/Dnaddr.Cabernet_v2.ziip       646 M，扩展名拼错
│   └── YameteOuji/...var.orig
├── VaM_Data/                      17 G
│   ├── Managed/      152 文件（Assembly-CSharp.dll + 62 个 UnityEngine 模块）
│   ├── Plugins/      CEF 全套 + Oculus/OpenVR/音频/动捕原生插件
│   ├── Resources/    browser_assets · unity default resources · unity_builtin_extra
│   ├── StreamingAssets/  场景资源包 a_* 与 *_mat
│   ├── globalgamemanagers* · resources.assets* · level0–9 · sharedassets*
│   └── app.info · boot.config
│
├── Custom/                        1.5 G  700 文件（.var 解压落地）
│   ├── Atom/          1.3 G，116 个二级目录
│   ├── Clothing/{Female,Male,Neutral}   138 M
│   ├── Hair/{Female,Male}                19 M
│   ├── Sounds/ Assets/ Scripts/ PluginData/ SubScene/ Images/ Certificates/
│
├── BepInEx/                       394 M
│   ├── core/ · config/ · cache/ · patchers/(空) · Translation/zh-CN/
│   ├── plugins/{FasterVaM,RenderToMovie,RenderToVR,SuperMode,Vectrosity}.dll
│   ├── plugins/VamDlssNr/{VamDlssNrPlugin.dll, vamdlssnr, nvngx.dll/, ngx/}
│   ├── plugins/VAMPlugins/ · XUnity.AutoTranslator/ · XUnity.ResourceRedirector/
│   └── LogOutput.log
│
├── BrowserProfile/                 107 M  CEF 用户数据（Cookie/IndexedDB/SW/缓存）
├── Saves/                          50 M  scene(15) · Empty · mocap(空) · PluginData(14)
├── _Meta/index.csv                 464 K  3764 条包索引
├── _Trash_20261126/                98 M  隔离区 + manifest.json
├── .workbuddy/                     54 M  审计工具链 + memory + backup
├── Mono/ · Keys/1.21/ · Cache/(空) · Temp/(空) · Assets/ · logs/
└── AddonPackagesUserPrefs/  174 .prefs · AddonPackagesFilePrefs/(空)
```
