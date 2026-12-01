# 02 · 运行时与二进制取证

## 1. 启动链

`VaM.exe` 并非直接跑 Unity，而是经过 **Doorstop → BepInEx → Unity** 三层：

```
VaM.exe (PE32+ x64, 648 KB)
   │
   ├─ 读取 .doorstop_version = 4.5.0
   ├─ 读取 doorstop_config.ini
   │      [General] enabled = true
   │      target_assembly = BepInEx\core\BepInEx.Preloader.dll
   │      redirect_output_log = false
   │      boot_config_override = (空)
   │      ignore_disable_switch = false
   │      [UnityMono] dll_search_path_override = (空)
   │                debug_enabled = false / debug_address = 127.0.0.1:10000
   │                debug_suspend = false
   │
   ├─ 加载 BepInEx.Preloader.dll（Preloader 阶段）
   │      1 patcher method，1 patcher plugin
   │      Patching [UnityEngine.CoreModule] with [BepInEx.Chainloader]
   │
   ├─ Chainloader 接管，扫描 BepInEx\plugins\
   │      4 plugins to load
   │      ① VAMPlugins: Auto Confirm Load Of Plugins 1.2
   │      ② XUnity Auto Translator 5.1.0
   │      ③ XUnity Resource Redirector 2.0.0
   │      ④ VaM DLSS 1.0.3
   │
   └─ 进入 Unity 2018.1.9f2（UnityEngine.CoreModule.dll）
```

`BepInEx/config/BepInEx.cfg` 中 `[Preloader.Entrypoint]` 指定了注入点：
`Assembly = UnityEngine.CoreModule.dll`、`Type = Application`、`Method = .cctor`
——即在 Unity 的 `Application` 类型的静态构造函数上挂载 Chainloader。

**`redirect_output_log = false`**，所以 Unity 自身输出不重定向到
`output_log.txt`；实际日志由 BepInEx 写 `BepInEx/LogOutput.log`。

## 2. PE 二进制版本取证

方法：直接解析 PE 的 `VS_VERSION_INFO` 资源段（UTF-16）。

| 二进制 | 类型 | FileVersion | ProductVersion | 其他 |
|---|---|---|---|---|
| `VaM.exe` | PE32+ GUI x64 | `2018.1.9.10931241` | `2018.1.9.10931241` | `Unity Version = 2018.1.9f2_a6cc294b73ee`；Translation `040904b0` |
| `UnityPlayer.dll` | PE32+ GUI x64 | `2018.1.9.10931241` | `2018.1.9.10931241` | `Unity Version = 2018.1.9f2_a6cc294b73ee` |
| `UnityCrashHandler64.exe` | PE32+ GUI x64 | — | — | **无 VS_VERSION_INFO 资源段** |
| `WinPixEventRuntime.dll` | PE32+ GUI x64 | `1.0.1701.26001` | `1.0.170126001` | CompanyName `Microsoft Corporation`，ProductName `PIX`，Comments `PIX_master_1701.26001` |
| `VaM_Updater.exe` | PE32 **Mono/.Net 32-bit** | `0.86.0.518` | `0.86.0` | **CompanyName `ICSharpCode.net`，FileDescription `SharpZipLib for .NET Framework 2.0`，ProductName `#ZipLibrary`，InternalName/OriginalFilename `ICSharpCode.SharpZipLib.dll`** |
| `MHLab.PATCH.dll` | PE32 **Mono/.Net 32-bit** | `1.0.0.0` | `1.0.0.0` | ProductName `MHLab.PATCH`，InternalName/OriginalFilename `MHLab.PATCH.dll`，LegalCopyright `Copyright © 2018` |
| `winhttp.dll` | PE32+ GUI x64 | — | — | 26,112 B，**BepInEx 5 的 HTTP 转发 shim**（文件时间 2026-02-08，后装） |
| `BepInEx/core/BepInEx.dll` | .NET | `5.4.23.5` | `5.4.23.5+57f1fb859bd4d0264cd2a59074d0e96c6a492a33` | CompanyName `BepInEx`，FileDescription `Unity plugin injection framework`，LegalCopyright `Copyright © Bepis 2018` |

### 关键解读

1. **`VaM_Updater.exe` 的版本资源是 SharpZipLib，不是 VaM 自己的版本号**——
   它是一个基于 `ICSharpCode.SharpZipLib 0.86.0.518`（.NET Framework 2.0）
   打包的自更新器，作者没有替换版本资源。**不能据此推断 VaM 版本。**
2. **`VaM.exe` 与 `UnityPlayer.dll` 的 FileVersion 就是 Unity 版本号**
   （`2018.1.9.10931241`），两者一致，且 `Unity Version` 串明确指向
   `2018.1.9f2_a6cc294b73ee`。**VaM 本体没有独立的版本号资源。**
3. **`MHLab.PATCH.dll` 是 32-bit Mono 程序集，版本 1.0.0.0，Copyright 2018**，
   存在于根目录与 `VaM_Data/Managed/` 两处——它是 VaM 的运行时补丁程序集，
   与 BepInEx 体系并行存在。
4. **`winhttp.dll` 的时间戳（2026-02-08）晚于其它程序文件（2025-06-09）**，
   佐证 BepInEx 5 是后装的第三方注入框架，不是 VaM 原生组件。

## 3. BepInEx 配置全量

`BepInEx/config/BepInEx.cfg`（5,673 B）实际生效的关键项：

| 段 | 键 | 值 |
|---|---|---|
| `[Caching]` | `EnableAssemblyCache` | `true` |
| `[Chainloader]` | `HideManagerGameObject` | `false` |
| `[Harmony.Logger]` | `LogChannels` | `Warn, Error` |
| `[Logging]` | `UnityLogListening` | `true` |
| | `LogConsoleToUnityLog` | `false` |
| | `PreloaderConsoleOutRedirection` | `true` |
| `[Logging.Console]` | `Enabled` | `false` |
| | `PreventClose` | `false` |
| | `ShiftJisEncoding` | `false` |
| | `StandardOutType` | `Auto` |
| `[Logging.Disk]` | `WriteUnityLog` | `false` |
| | `AppendLog` | `false` |
| | `Enabled` | `true` |
| | `LogLevels` | `Fatal, Error, Message, Info` |
| | `DisplayedLogLevel` | `Info` |
| `[Preloader]` | `ApplyRuntimePatches` | `true` |
| | `HarmonyBackend` | `auto` |
| | `DumpAssemblies` | `false` |
| | `LoadDumpedAssemblies` | `false` |
| | `BreakBeforeLoadAssemblies` | `false` |
| | `ShimHarmonySupport` | `false` |
| `[Preloader.Entrypoint]` | `Assembly` | `UnityEngine.CoreModule.dll` |
| | `Type` | `Application` |
| | `Method` | `.cctor` |

**要点**：控制台关闭、磁盘日志开启且**不追加**（每次启动覆盖）、
Harmony 后端自动、不 dump 补丁后程序集、`ShimHarmonySupport = false`
（意味着存在 shim 备份——即 `BepInEx_Shim_Backup/`）。

## 4. 实测启动日志（`BepInEx/LogOutput.log`，71,129 B）

启动头部（原样关键行）：

```
[Message:   BepInEx] BepInEx 5.4.23.5 - VaM (6/9/2025 2:05:55 AM)
[Info   :   BepInEx] Running under Unity v2018.1.9.10931241
[Info   :   BepInEx] CLR runtime version: 2.0.50727.1433
[Info   :   BepInEx] Supports SRE: True
[Info   :   BepInEx] System platform: Bits64, Windows
[Message:   BepInEx] Preloader started
[Info   :   BepInEx] Loaded 1 patcher method from [BepInEx.Preloader 5.4.23.5]
[Info   :   BepInEx] 1 patcher plugin loaded
[Info   :   BepInEx] Patching [UnityEngine.CoreModule] with [BepInEx.Chainloader]
[Message:   BepInEx] Preloader finished
[Message:   BepInEx] Chainloader ready / started
[Info   :   BepInEx] 4 plugins to load
[Info   :   BepInEx] Loading [VAMPlugins: Auto Confirm Load Of Plugins 1.2]
[Info   :   BepInEx] Loading [XUnity Auto Translator 5.1.0]
[Info  :XUnity.AutoTranslator] Loaded XUnity.AutoTranslator into Unity [2018.1.9f2] game.
[Info   :   BepInEx] Loading [XUnity Resource Redirector 2.0.0]
[Info   :   BepInEx] Loading [VaM DLSS 1.0.3]
[Info   :  VaM DLSS] [vdn] VaM DLSS 1.0.3 build 1B41E01D (this install computes 41AEEEF4 -- BepInEx retargeted the assembly)
[Info   :   BepInEx] Chainloader startup complete
```

**注意**：日志日期 `6/9/2025`（美式格式 = 2025-06-09），与 `VaM.exe` 文件时间
一致，说明 BepInEx 目录在 2025-06-09 那次启动时被整体写入。

### VaM DLSS 在日志中的运行细节（节选）

- `gizmo scale corrected for upscaling (2 sites)`
- `panel pointer routing patched -- the panel answers the mouse pass only`
- 渲染目标重建：`render targets rebuilt at 2560x1440 -- first frame`
- 输入探测：`inputs (MonitorRig): motionVectors=yes depth=2560x1440 depthTextureMode=Depth, MotionVectors`
- 源格式：`source: 2560x1440 format=ARGBHalf sRGB=False msaa=2 | screen=2560x1440 | activeColorSpace=Linear | cameraHDR=True | targetTexture=none`
- `DLSS session up (model 2)` / `DLSS feature: render 2560x1440 -> out 2560x1440 (DLAA)`
- 场景切换：`scene cut -- discarding DLSS and NR temporal history`
- 皮肤重扫开销：`spike 5.8ms (baseline 0.1ms) during: skin rescan (scene sweep)`，
  最差出现 `spike 769.6ms (baseline 32.5ms)`
- 头发运动向量：按发型逐个记录粒子数/顶点数/纹理坐标数，
  如 `ddaamm:ponytail2 mid base particles=48320 (stride 56) mesh verts=755 idx=4176`
- 控制掩码覆盖率：`maskGated: L skin 9.3% cloth 34.8% box=[120,1280)x[0,1440)`

## 5. 插件清单

### 5.1 BepInEx 实际加载的 4 个（据启动日志）

| 插件 | 版本 | 配置文件 | 说明 |
|---|---|---|---|
| VAMPlugins: Auto Confirm Load Of Plugins | 1.2 | `com.virtamate.vamplugins.autoconfirmloadofplugins.cfg` | 自动确认加载插件，`Allow Setting = Automatically Allow`，`Activate Plugins = true` |
| XUnity Auto Translator | 5.1.0 | `AutoTranslatorConfig.ini` | 汉化。`Language=zh-CN`、`FromLanguage=en`、`EnableUGUI/NGUI/TextMeshPro=True`、`EnableIMGUI=False`、`EnableFairyGUI=True`、`ReloadTranslationsOnFileChange=True`、`EnableSilentMode=True` |
| XUnity Resource Redirector | 2.0.0 | `gravydevsupreme.xunity.resourceredirector.cfg` | 资源重定向，GUID `gravydevsupreme.xunity.resourceredirector`，诊断项全 `false` |
| VaM DLSS | 1.0.3 | `uncleburrito.vamdlssnr.cfg`（35,295 B） | DLSS + 神经渲染 + 帧生成，GUID `uncleburrito.vamdlssnr` |

### 5.2 BepInEx/plugins 中存在但**未加载**的 5 个松散插件

| 文件 | 大小 | 时间戳 |
|---|---|---|
| `FasterVaM.dll` | 83,968 B | 2023-02-22 |
| `RenderToMovie.dll` | 93,696 B | 2023-02-22 |
| `RenderToVR.dll` | 93,184 B | 2023-02-22 |
| `SuperMode.dll` | 258,048 B | 2023-02-22 |
| `Vectrosity.dll` | 121,856 B | 2023-02-22 |

> 启动日志明确是 `4 plugins to load`，这 5 个不在其中。
> BepInEx.cfg 中也没有显式 `DisabledPlugins` 段——**它们是被放置在
> `plugins/` 根下但未被识别/未被启用**（BepInEx 只扫描直接子目录中的
> 程序集，根下的 dll 需要 BepInEx 5 的特定加载规则才会被拾取）。

### 5.3 VaM 自有插件体系（`.var` 内的插件包）

与 BepInEx 插件是**两套独立体系**。VaM 插件以 `.var` 包形式存在于
`AddonPackages/`，解压后落到 `Custom/Scripts/`，并通过
`AddonPackagesUserPrefs/<作者>.<插件名>.<版本>.prefs` 保存用户偏好。

实测 `.prefs` 内容固定三键：

```json
{
   "pluginsAlwaysEnabled" : "true",
   "pluginsAlwaysDisabled" : "false",
   "ignoreMissingDependencyErrors" : "false"
}
```

全库 **174 个 `.prefs`**，覆盖 `14mhz`、`AcidBubbles`、`Awas`、`Blazedust` 等作者。

### 5.4 VaM_Data/Plugins 中的原生插件

| 类别 | 文件 |
|---|---|
| **CEF 浏览器（内嵌 Chromium）** | `ZFGameBrowser.exe`、`zf_cef.dll`、`chrome_elf.dll`、`cef.pak`、`cef_100_percent.pak`、`cef_200_percent.pak`、`cef_extensions.pak`、`devtools_resources.pak`、`icudtl.dat`、`locales/`、`natives_blob.bin`、`snapshot_blob.bin`、`v8_context_snapshot.bin`、`libEGL.dll`、`libGLESv2.dll`、`libOni.dll`、`libmpg123-0.dll`、`d3dcompiler_43.dll`、`d3dcompiler_47.dll`、`bass.dll`、`widevinecdmadapter.dll`、`ZFProxyWeb.dll` |
| **Oculus** | `OVRPlugin.dll`、`OVRLipSync.dll`、`OVRGamepad.dll`、`OVRVoiceMod.dll`、`AudioPluginOculusSpatializer.dll` |
| **OpenVR / SteamVR** | `openvr_api.dll` |
| **空间音频** | `AudioPluginMsHRTF.dll` |
| **物理 / 交互** | `ConvexDecompositionDll.dll`、`LeapC.dll`（Leap Motion）、`MemoryReporter.dll` |
| **其他** | `ThirdPartyNotices.txt` |

## 6. VaM DLSS 1.0.3 完整结构

### 6.1 构建信息（`VamDlssNr-BUILD-INFO.txt`）

```
VamDlssNr 1.0.3
build id   1B41E01D
commit     e223b162a7cbd92f35d1932e7af0b173000c8e92
tree       clean
packaged   2026-09-08 15:00:26 UTC

SHA-256:
  0E4C1D271F31C5B39FF574BB09436AB72A7DF59081248EC2701F9D0BDD01C294  VamDlssNrPlugin.dll
  70E6667C9BCD22C23B6D8A0EA3882702DEC18BA4FC0BE4136EE859AF25474041  VamDlssNr.dll
  127F574465A7BD38B49157E3BCBDD4D8D52862149288D2AB2B1F38CE70195AE3A  vamdlssnr
```

`BepInEx/plugins/VamDlssNr/build-id.txt` 内容为 `1B41E01D`，与之对应。

### 6.2 目录内文件（实测）

| 路径 | 大小 | 说明 |
|---|---|---|
| `VamDlssNrPlugin.dll` | 271,872 B | BepInEx 插件主程序集（2026-10-28） |
| `vamdlssnr` | 13,033 B | 启动器/加载脚本（2026-09-07） |
| `build-id.txt` | 8 B | `1B41E01D` |
| `vr_motion.log` | 39,797 B | VR 运动向量实测日志 |
| `nvngx.dll/VamDlssNr.dll` | 315,904 B | **注意：目录名 `nvngx.dll` 是刻意要求的**——神经渲染库会校验调用方路径必须含 `nvngx.dll` 字样，否则静默拒绝 |
| `ngx/nvngx_dlss.dll` | 58,977,904 B | DLSS 库 |
| `ngx/nvngx_dlssg.dll` | 7,597,616 B | DLSS-G（帧生成）库 |
| `ngx/nvngx_dlssnr.dll` | 165,840,496 B | 神经渲染库，**单文件覆盖 Turing/Ampere/Ada/Blackwell 四代** |
| `ngx/nvngx_dlssnr_ada.dll` | 165,840,496 B | 与上一文件**大小完全相同**（Ada 专用旧版，已被合并版取代） |
| `ngx/nvngx.log` | 10,614 B | 神经渲染库日志 |
| `ngx/vdn.log` / `vdn.log.1` | 32,853 / 32,752 B | 诊断日志 |
| `ngx/vdn_fg.log` | 101,194 B | 帧生成诊断日志 |
| `ngx/nvngx_dlss_310_7_128.log` | 4,539 B | DLSS 版本探测日志 |

### 6.3 三项功能（据 README）

1. **DLSS（DLAA / 超分辨率）**：默认 DLAA（原生分辨率抗锯齿）。可选
   Quality / Balanced / Performance / Ultra Performance 降分辨率渲染后重建；
   模型可选 DLSS 3（CNN）、DLSS 4（transformer）、DLSS 4.5（默认）。
2. **Neural Rendering（DLSS 5 细节合成，皮肤感知）**：可切换 Style 与三项强度；
   支持 **Per-region control** 六区域控制掩码（HEAD / TORSO / LIMBS / GENITALS /
   CLOTHING / SCENE），每区域三个滑块（intensity / tone / structure），
   并提供边缘柔化（默认 12 px）。
3. **Frame Generation（帧生成，仅桌面）**：**必须在帧率低于刷新率时才生效**
   （需开 VSync 或手动限帧），否则静默不工作。支持多帧倍率（RTX 40 系可解锁至 4x，
   50 系原生支持），**VR 下不启用**（由 VR 合成器负责时序）。

### 6.4 VR 支持

- DLSS 与 Neural Rendering **在 VR 中按单眼工作**，每只眼独立特征与时序历史。
- 仅支持 **single-pass stereo**，其它模式会被检测并跳过。
- Oculus / Link 上支持头显内超分辨率；**SteamVR 及无法安全安装 hook 的场景
  退化为头显原生分辨率的 DLAA**。
- 帧生成**仅桌面**。

### 6.5 配置项（`uncleburrito.vamdlssnr.cfg`，35,295 B）

含诊断开关：`UpscalePersistentTarget`、`ZeroMotionVectors`、`InjectTestMotion`、
`MVecScaleMode`（0–2）、`MVecScaleMultiplier`（0–4）等，用于定位运动向量
接入问题。完整配置项数量多，均为带中文注释的诊断开关。

## 7. VaM_Data/Managed 程序集构成（152 文件）

### 7.1 VaM 自有程序集

`Assembly-CSharp.dll`（VaM 主逻辑）、`Assembly-UnityScript.dll`、
`MHLab.PATCH.dll`、`RTTypeModel.dll`、`SteamVR.dll`、`SteamVR_Actions.dll`。

### 7.2 第三方 / 辅助程序集

`Bass.Net.dll`、`NAudio.dll`、`ICSharpCode.SharpZipLib.dll`、
`Mono.Cecil.dll`、`Mono.Data.Tds.dll`、`Mono.Posix.dll`、`Mono.Security.dll`、
`Mono.WebBrowser.dll`、`Boo.Lang.dll`、`System.*.dll`（Configuration / Core /
Data / Drawing / EnterpriseServices / Runtime.Serialization / Security /
Transactions / Windows.Forms / Xml）、`Accessibility.dll`。

### 7.3 Unity 模块（**62 个 `UnityEngine.*.dll`**）

AIModule、ARModule、AccessibilityModule、AnimationModule、AssetBundleModule、
AudioModule、BaselibModule、ClothModule、CloudWebServicesModule、ClusterInputModule、
ClusterRendererModule、CoreModule、CrashReportingModule、DirectorModule、
FacebookModule、GameCenterModule、GridModule、HotReloadModule、IMGUIModule、
ImageConversionModule、InputModule、JSONSerializeModule、Networking、
ParticleSystemModule、ParticlesLegacyModule、PerformanceReportingModule、
Physics2DModule、PhysicsModule、ScreenCaptureModule、SharedInternalsModule、
SpatialTracking、SpatialTrackingModule、SpriteMaskModule、SpriteShapeModule、
StyleSheetsModule、SubstanceModule、TLSModule、TerrainModule、TerrainPhysicsModule、
TextRenderingModule …（完整 62 个）

> `HotReloadModule` 的存在说明该构建启用了 Unity 的热重载能力。

## 8. 启动参数与运行模式

据 12 个 `.bat` 反推，`VaM.exe` 支持的命令行参数：

| 参数 | 取值 | 用途 |
|---|---|---|
| `-vrmode` | `None` / `OpenVR` | 选择 VR 模式；`None` 为桌面模式 |
| `-show-screen-selector` | — | 显示屏幕选择器（配置入口） |
| `-benchmark` | `BenchmarkBaseline`、`BenchmarkCPU`、`BenchmarkCPUHighPhysics`、`BenchmarkClothSim`、`BenchmarkCrypt`、`BenchmarkGPU`、`BenchmarkHair`、`BenchmarkHairRender`、`BenchmarkHairSim` | 9 种基准测试，均配合 `-vrmode None` |

**Benchmark 覆盖维度**：基线、CPU、CPU 高物理、布料模拟、加密（`Crypt`）、
GPU、头发整体 / 头发渲染 / 头发模拟。

## 9. 运行环境痕迹

| 痕迹 | 位置 | 说明 |
|---|---|---|
| 盘符迁移 | `BrowserProfile/LOG`、`logs/xxxxx.log` | 曾从 `E:\VAM` 迁移到 `F:\VAM`；`LOG` 中 `E:\VAM\BrowserProfile/MANIFEST-000001` 为旧路径 |
| 缓存目录指向 | `prefs.json` → `cacheFolder = "C:\Programs\VAM_Cache"` | 用户显式把缓存放在 C 盘，**不在** `F:\VAM\Cache`（后者三个子目录全空） |
| 汉化 | `BepInEx/Translation/zh-CN/Text/*.txt` | 含 `_AutoGeneratedTranslations.txt`、`_Substitutions.txt`、`_Preprocessors.txt`、`_Postprocessors.txt` 及多个插件汉化文件；Texture 目录含 3 张翻译贴图 |
| 证书 | `Custom/Certificates/ZHFX.MMDPlayer313.zc`、`private.pfx` | MMDPlayer 插件的证书，曾在 `E:\VAM` 下因路径不存在报错 |
| 隔离操作 | `_Trash_20261126/manifest.json` | 2026-11-26 的重复文件去重与 YUKINA 包归位 |
