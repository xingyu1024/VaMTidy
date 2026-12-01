# 03 · 配置与文件格式

## 1. 根级配置文件

### 1.1 `prefs.json` — VaM 全局偏好（101 个键）

JSON 对象，**所有值都是字符串**（即使是数字/布尔）。实测 101 键，按功能分组：

#### 首次运行与渲染

| 键 | 值 | 含义 |
|---|---|---|
| `firstTimeUser` | `false` | 非首次运行 |
| `renderScale` | `2` | 渲染缩放 |
| `msaaLevel` | `2` | MSAA 级别 |
| `desktopVsync` | `true` | 桌面端垂直同步 |
| `pixelLightCount` | `4` | 像素灯数量 |
| `shaderLOD` | `High` | 着色器 LOD |
| `smoothPasses` | `4` | 平滑遍数 |
| `mirrorReflections` | `true` | 镜面反射 |
| `realtimeReflectionProbes` | `true` | 实时反射探针 |
| `mirrorToDisplay` | `false` | 不镜像到显示器 |
| `glowEffects` | `High` | 发光效果质量 |

#### 交互与 UI

| 键 | 值 |
|---|---|
| `hideExitButton` | `false` |
| `showTargetsMenuOnlyV2` | `false` |
| `alwaysShowPointersOnTouch` | `true` |
| `hideInactiveTargets` | `false` |
| `showControllersMenuOnly` | `false` |
| `targetAlpha` | `1` |
| `crosshairAlpha` | `0.1` |
| `useMonitorViewOffsetWhenUIOpen` | `true` |
| `overlayUI` | `true` |
| `oculusSwapGrabAndTrigger` | `false` |
| `oculusDisableFreeMove` | `false` |
| `steamVRShowControllers` | `false` |
| `steamVRUseControllerHandPose` | `false` |
| `steamVRPointerAngle` | `45` |
| `fingerInputFactor` | `0.25` |
| `thumbInputFactor` | `0.25` |
| `fingerSpreadOffset` | `-5` |
| `fingerBendOffset` | `10` |
| `thumbSpreadOffset` | `0` |
| `thumbBendOffset` | `10` |
| `monitorUIScale` | `1` |
| `monitorUIYOffset` | `0` |
| `VRUISide` | `Right` |
| `motionControllerAlwaysUseAlternateHands` | `false` |
| `worldUIVRAnchorDistance` | `2` |
| `worldUIVRAnchorHeight` | `0.8` |

#### 物理

| 键 | 值 |
|---|---|
| `physicsRate` | `_60` |
| `physicsUpdateCap` | `1` |
| `physicsHighQuality` | `true` |
| `softBodyPhysics` | `true` |
| `useHeadCollider` | `false` |

> `physicsUpdateCap = 1` + `physicsRate = _60`，意味着每渲染帧最多推进 1 步
> 物理，60 Hz 物理下的真实时间下限是 60 fps——这正是 VaM DLSS 文档中提到的
> 「帧生成可能让物理进入慢动作」的阈值来源。

#### 内存与缓存

| 键 | 值 |
|---|---|
| `optimizeMemoryOnSceneLoad` | `true` |
| `optimizeMemoryOnPresetLoad` | `true` |
| `enableCaching` | `true` |
| `cacheFolder` | `C:\Programs\VAM_Cache` |

> **缓存目录被显式改到 C 盘**，`F:\VAM\Cache\` 下的 `PackageJSON` / `Textures` /
> `Videos` 三个子目录全部为空。

#### 浏览器 / Hub / 插件权限

| 键 | 值 |
|---|---|
| `enableWebBrowser` | `true` |
| `allowNonWhitelistDomains` | `true` |
| `enableWebBrowserProfile` | `true` |
| `enableWebMisc` | `true` |
| `enableHub` | `true` |
| `enableHubDownloader` | `true` |
| `enablePlugins` | `true` |
| `allowPluginsNetworkAccess` | `true` |
| `alwaysAllowPluginsDownloadedFromHub` | `true` |
| `hideDisabledWebMessages` | `true` |
| `termsOfUseAccepted` | `true` |

> `allowNonWhitelistDomains = true` 与 `whitelist_domains.json` 并存：
> 白名单是默认允许集，此键为真时不强制拦截非白名单域。

#### 导航与移动

| 键 | 值 |
|---|---|
| `showHelpOverlay` | `true` |
| `lockHeightDuringNavigate` | `true` |
| `freeMoveFollowFloor` | `true` |
| `disableAllNavigation` | `false` |
| `disableGrabNavigation` | `false` |
| `disableTeleport` | `false` |
| `teleportAllowRotation` | `false` |
| `disableTeleportDuringPossess` | `true` |
| `freeMoveMultiplier` | `1` |
| `grabNavigationPositionMultiplier` | `1` |
| `grabNavigationRotationMultiplier` | `0.5` |
| `showNavigationHologrid` | `true` |
| `hologridTransparency` | `0.01` |
| `oculusThumbstickFunction` | `GrabWorld` |
| `allowPossessSpringAdjustment` | `true` |
| `possessPositionSpring` | `10000` |
| `possessRotationSpring` | `1000` |

#### 截图与其它

| 键 | 值 |
|---|---|
| `loResScreenshotCameraFOV` | `40` |
| `hiResScreenshotCameraFOV` | `40` |
| `allowGrabPlusTriggerHandToggle` | `true` |
| `useLegacyWorldScaleChange` | `false` |
| `onStartupSkipStartScreen` | `false` |
| `autoFreezeAnimationOnSwitchToEditMode` | `false` |

> 剩余键（`useMonitorRigAudioLis…` 等）为音频监听与 VR 相关设置，共 101 键。

### 1.2 `config` — 加密 blob

- 2,456 B，**ASCII 文本但单行、无换行**，内容形如
  `rOKn/lCKTZuN/ooQullQJCle8R4CVxGD7BYYCdnc65d5vd5RB8I2k6LsqPsVnlZU+P4SzgQBinKvcpf0J9MxYkuV7Xg8wRt6Dl66Dz294iZG4H5/QhhPPNIJO7RhtsNXdzi+DkmmwXRBwIMYE/edZUVU/n6r9VjF5ELhH7hLR351Paj1fuE05L1Kea7ZieI+xIFQoIcYRrUXdGqbv3eKPjyRqfDVDE0BGY4cUtbUeDCpsCNa+Ma85UTdIR2WJzYSMioMkxdRXQn5jJFZEwL1/aY+lGLP3rGVe6u5/HEyyGRbSt8II3Fay2gacvXh43BO468CRusTSBMNU32mjm4cfGlnVVstR2Mw019haYB0dmBKjEB+oNEj…`
- 字符集为 Base64 字母表，但**不是标准 Base64 填充**，且无法解码为可读内容。
- **结论**：这是 VaM 的加密/混淆配置文件，**不可文本解析**。
  结合 `version` 文件（`uIXuoeXO/qx1oQt8vpwEUg==`，标准 Base64，23 B）
  与 `Keys/1.21/key.json`（`{"C91927": "true"}`），推测为授权/机器绑定相关数据。
  **未做任何逆向，仅记录其存在与形态。**

### 1.3 白名单与书签

**`whitelist_domains.json`** — 内嵌浏览器允许访问的域：

```json
{
   "sites" : [
      "google.com",
      "virtamate.com",
      "sxvr.com",
      "youtube.com",
      "youtu.be",
      "patreon.com",
      "imgur.com"
   ]
}
```

**`browse_sites.json`** — 书签（仅一条）：

```json
{
   "sites" : [
      ["Google", "https://google.com"]
   ]
}
```

### 1.4 其它根级文件

| 文件 | 内容 |
|---|---|
| `version` | `uIXuoeXO/qx1oQt8vpwEUg==`（Base64，23 B） |
| `vrmanifest` | `{"source":"VaM","applications":[{"app_key":"application.generated.unity.vam.exe","launch_type":"url","url":"steam://launch/","strings":{"en_us":{"name":"VaM"}}}]}` |
| `changelog.txt` | Doorstop 自述：`4 commits since v5.4.23.4`，含 `Bump version number`、`v5: Fix log writer errors for Unity 6 (#1264)`、`Upgrade Doorstop to version 4.5.0 (#1259)`、`Fix for unity 2022.3.62f3 not having get_graphicsDeviceID (#1235)` |
| `migrate.log` | `Report:\nNo files found that need migrating` |
| `doorstop_config.ini` | 见 02 文档 §1 完整列出 |
| `.doorstop_version` | `4.5.0` |
| `VaM_EULA.html` | 65,190 B，`<pre style="white-space: pre-wrap">` 包裹的纯文本 EULA；版权方 **Mesh VR, LLC**；含 Acceptance / License Grant / Termination / **Age Restriction（18 岁以上）** / Notice of Explicit Content 等条款 |

## 2. `.var` 包格式（核心格式）

### 2.1 容器

**`.var` 本质是一个 ZIP 归档**（Python `zipfile` 可直接打开）。
文件名规范：`<作者>.<包名>.<版本>.var`，例如
`AcidBubbles.BlendShapes.2.var`、`2-Balls.Shana.5.var`、
`Dnaddr.美緒Mio_P_v1_25_12_6.1.var`。

### 2.2 内部结构

包内文件**按 VaM 的目录约定原路径展开**，根为 `Custom/` 与 `Saves/`：

**插件型包**（如 `AcidBubbles.BlendShapes.2.var`，6 个条目）：

```
Custom/
Custom/Scripts/
Custom/Scripts/AcidBubbles/
Custom/Scripts/AcidBubbles/BlendShapes/
Custom/Scripts/AcidBubbles/BlendShapes/BlendShapes.cs     (2,399 B)
meta.json                                                  (587 B)
```

**内容型包**（如 `2-Balls.Shana.5.var`，19 个条目）：

```
meta.json
Custom/Atom/Person/Morphs/female/Shana - Head.vmb
Custom/Atom/Person/Morphs/female/Shana - Head.vmi
Custom/Atom/Person/Morphs/female/Shona - Body.vmb
Custom/Atom/Person/Morphs/female/Shona - Body.vmi
Custom/Atom/Person/Morphs/female_genitalia/shana - Genital.vmb
Custom/Atom/Person/Morphs/female_genitalia/shana - Genital.vmi
Custom/Atom/Person/Textures/shana/faceD.png
Custom/Atom/Person/Textures/shana/faceDecal.png
Custom/Atom/Person/Textures/shana/genitalsD.png
Custom/Atom/Person/Textures/shana/limbsD.png
Custom/Atom/Person/Textures/shana/torsoD.png
Custom/Clothing/Female/YameteOuji/YameteOuji_Dress_SummerA/YmO_Dress_SummerA_tex_diffuse_flower1.png
...（继续）
Saves/scene/Shana.json
Saves/scene/Shana.jpg
```

### 2.3 `meta.json` 字段（实测）

**插件型**（`AcidBubbles.BlendShapes.2.var`）：

```json
{
   "licenseType" : "CC BY-SA",
   "creatorName" : "AcidBubbles",
   "packageName" : "BlendShapes",
   "standardReferenceVersionOption" : "Latest",
   "scriptReferenceVersionOption" : "Minimum",
   "description" : "v1.0.1 Allows controlling and animating CustomUnityAsset blendshapes",
   "credits" : "",
   "instructions" : "Add to a CustomUnityAsset that has blend shapes",
   "promotionalLink" : "https://github.com/acidbubbles/vam-cuablendshapes",
   "contentList" : [
      "Custom\\Scripts\\AcidBubbles\\BlendShapes\\BlendShapes.cs"
   ],
   "dependencies" : {
   }
}
```

**内容型**（`2-Balls.Shana.5.var`）额外含 `programVersion`：

```json
{
   "licenseType" : "CC BY-NC",
   "creatorName" : "2-Balls",
   "packageName" : "Shana",
   "standardReferenceVersionOption" : "Latest",
   "scriptReferenceVersionOption" : "Exact",
   "description" : "",
   "credits" : "",
   "instructions" : "",
   "promotionalLink" : "",
   "programVersion" : "1.22.0.3",
   "contentList" : [ "Saves/scene/Shana.json", "..." ],
   "dependencies" : { }
}
```

**字段表**：

| 字段 | 类型 | 说明 |
|---|---|---|
| `licenseType` | string | 许可，实测见 `CC BY`、`CC BY-SA`、`CC BY-NC`、`CC BY-NC-ND`、`CC BY-NC-SA`、`CC BY-ND`、`FC` |
| `creatorName` | string | 作者名，与目录名一致 |
| `packageName` | string | 包名 |
| `standardReferenceVersionOption` | string | `Latest` / 其它 |
| `scriptReferenceVersionOption` | string | `Latest` / `Minimum` / `Exact` |
| `description` | string | 包描述 |
| `credits` | string | 致谢 |
| `instructions` | string | 使用说明 |
| `promotionalLink` | string | 推广链接（Patreon / GitHub） |
| `contentList` | string[] | **包内文件清单，路径用 `\` 分隔**，与 zip 内实际路径对应 |
| `dependencies` | object | 依赖声明，可为空对象 `{}` |
| `programVersion` | string | 内容型包的 VaM 程序版本要求（如 `1.22.0.3`） |

### 2.4 引用与依赖语义（关键）

据 `.workbuddy/memory/2026-10-28.md` 的实测结论：

1. **移动 `.var` 文件是安全的**——VaM 递归扫描子目录，已验证 83 个被引用的包
   位于二级子目录。
2. **重命名 `.var` 会断引用**——引用串格式为
   `作者.包名.版本:/Custom/...`，文件名是引用键的一部分。
3. **`.prefs` 以文件名为键，与路径无关**。

### 2.5 `.depend.txt` — 下载清单

全库仅 **4 个**（`find AddonPackages -maxdepth 2 -name "*.depend.txt"`）：

```
AddonPackages\mapleleaf\mapleleaf.摩托摇V1.1.var.depend.txt
AddonPackages\mapleleaf\mapleleaf.柳神巴拉豆.2.var.depend.txt
```

内容为依赖包清单，每行格式：

```
<包名><版本>                 By: <作者>             License: <许可>  Link: <URL>
```

实测样例：

```
50shades.Cum_pack_of_9.latest                 By: 50shades             License: FC              Link: https://www.patreon.com/posts/cum-pack-of-9-to-29474588
AcidBubbles.Embody.56                         By: AcidBubbles          License: CC BY-SA        Link: https://github.com/acidbubbles/vam-embody
AcidBubbles.Timeline.275                      By: AcidBubbles          License: CC BY-SA        Link: https://github.com/acidbubbles/vam-timeline
Amaimon.Bhaviour.2                            By: Amaimon              License: CC BY
AnythingFashionVR.wool_Tights.latest          By: AnythingFashionVR    License: CC BY-NC-ND     Link: https://www.patreon.com/posts/39729982
```

### 2.6 异常包

| 文件 | 大小 | 问题 |
|---|---|---|
| `Dnaddr/Dnaddr.Cabernet_v2.ziip` | 646,151,262 B | **扩展名拼写错误**（`ziip`），VaM 不会识别为包 |
| `YameteOuji/YameteOuji.YmO_240808_Skirt_PocketA.2.var.orig` | — | `.orig` 备份残留 |
| `YUKINA.YUKINA_NEW_YU_MIN_A.1.var`（已隔离） | 102,235,618 B | **zip CRC/解压错误：invalid distance code** |

## 3. `.vap` — 预设包

- **132 个**，全库分布。
- 实例：`Custom/Atom/UIToggle/Preset_吐舌头.vap`。
- 用途：VaM 的**预设（preset）包**，通常用于保存角色/服装/姿态组合，
  可被 `.var` 包的 `contentList` 引用（如
  `Custom/Clothing/Female/vvvevevvv/Fashionista Pants_03.vap`）。

## 4. `.vam` — 变体/资源包

- **33 个**，全库分布。
- 与 `.vap` 并列的另一种资源容器格式（VaM 的变体/资产包）。

## 5. `.prefs` — 插件用户偏好

**位置**：`AddonPackagesUserPrefs/`，共 **174 个**。

**命名**：`<作者>.<插件名>.<版本>.prefs`

实测样例：

```
14mhz.Plugin-AtomClickTrigger.5.prefs
14mhz.Plugin-AutoFlutterTongue.5.prefs
14mhz.Plugin-IncrementalTrigger.6.prefs
14mhz.Plugin-MeshColliderTongue.5.prefs
14mhz.Plugin-PenetrationCounter.3.prefs
14mhz.Plugin-View2Atom.11.prefs
AcidBubbles.BlendShapes.2.prefs
AcidBubbles.ColliderEditor.38.prefs
AcidBubbles.Embody.60.prefs
AcidBubbles.Embody.61.prefs
AcidBubbles.Glance.23.prefs
AcidBubbles.ImprovedPoV.1.prefs
AcidBubbles.Keybindings.22.prefs
AcidBubbles.RubberLeash.4.prefs
AcidBubbles.SpawnPoint.6.prefs
AcidBubbles.Timeline.283.prefs
AcidBubbles.Timeline.287.prefs
AcidBubbles.Timeline.291.prefs
AcidBubbles.Utilities.7.prefs
Awas.AwasAutoJuice.2.prefs
Blazedust.EmissiveClothingPlus.4.prefs
Blazedust.Script_ColorScale.2.prefs
```

**内容**（固定三键，全部字符串值）：

```json
{
   "pluginsAlwaysEnabled" : "true",
   "pluginsAlwaysDisabled" : "false",
   "ignoreMissingDependencyErrors" : "false"
}
```

> 三个键均为 125 B 文件，说明**当前所有插件偏好都是默认值**。
> **键名以文件名为键，与 `.var` 所在路径无关**（见 02 文档 §5.3）。

**姊妹目录**：`AddonPackagesFilePrefs/` **为空**（0 文件）。

## 6. 场景与贴图格式

### 6.1 场景 `.json`

位置：`Saves/scene/`、`Saves/Empty/full/`，以及 `.var` 包内的 `Saves/scene/*.json`。

**成对出现**：每个场景一个 `.json`（场景数据）+ 一个 `.jpg`（预览图）。

`Saves/scene/` 实测 **15 个条目**：

```
3p_liu.jpg  3p_liu.json
MeshedVR/
Ohrbassmus.jpg  Ohrbassmus.json
ahegao.jpg  ahegao.json
ahego1_liu.jpg  ahego1_liu.json
...
```

`Saves/Empty/full/`：`舌头上下.json` + `舌头上下.jpg`（空场景模板）。

### 6.2 场景 JSON 结构线索

据 `.workbuddy/audit/broken_entries.json`，场景内会引用包内资源，
引用串形如：

```
Custom/Clothing/Female/vvvevevvv/Fashionista Pants_03.vap
```

且该引用带 **CRC-32 校验**——`broken_entries.json` 中记录了
`Bad CRC-32 for file 'Custom/Clothing/Female/vvvevevvv/Fashio...'`，
说明场景文件对引用的资源做了 CRC 校验，包损坏会导致场景加载失败。

### 6.3 贴图

- **PNG**：人物贴图，命名规律 `faceD.png` / `torsoD.png` / `limbsD.png` /
  `genitalsD.png`（`D` 后缀 = diffuse），另有 `faceDecal.png`。
- **JPG**：场景预览图、`Custom/Assets/MeshedVR/car_sedan.jpg`。

## 7. 变形文件 `.vmi` / `.vmb`

位置：`Custom/Atom/Person/Morphs/<部位>/`。

**成对出现**：

| 扩展名 | 说明 |
|---|---|
| `.vmi` | 变形**索引/元数据**（Morph Index） |
| `.vmb` | 变形**数据**（Morph Binary） |

实测路径：

```
Custom/Atom/Person/Morphs/female/Shana - Head.vmi
Custom/Atom/Person/Morphs/female/Shana - Head.vmb
Custom/Atom/Person/Morphs/female/Shona - Body.vmi
Custom/Atom/Person/Morphs/female/Shona - Body.vmb
Custom/Atom/Person/Morphs/female_genitalia/shana - Genital.vmi
Custom/Atom/Person/Morphs/female_genitalia/shana - Genital.vmb
```

**部位目录**：`female`、`male`、`female_genitalia`（推测另有 `male_genitalia`）。

## 8. BepInEx 配置格式

### 8.1 `BepInEx.cfg`

INI 格式，`[段] 键 = 值`，每个键上方带注释块：

```ini
## Enable/disable assembly metadata cache
## Setting type: Boolean
## Default value: true
EnableAssemblyCache = true
```

注释块固定三行：说明、`# Setting type: <类型>`、`# Default value: <默认>`，
枚举型再加 `# Acceptable values: ...`。

**Setting type 种类**（实测）：`Boolean`、`LogChannel`、`LogLevel`、
`ConsoleOutRedirectType`、`MonoModBackend`、`String`、`Int32`、`Single`。

### 8.2 插件 cfg

插件自带 cfg，头部固定：

```ini
## Settings file was created by plugin <插件名> v<版本>
## Plugin GUID: <GUID>
```

实测四个：

| 文件 | 插件 | GUID |
|---|---|---|
| `com.virtamate.vamplugins.autoconfirmloadofplugins.cfg` | Auto Confirm Load Of Plugins v1.2 | `com.virtamate.vamplugins.autoconfirmloadofplugins` |
| `gravydevsupreme.xunity.resourceredirector.cfg` | XUnity Resource Redirector v2.0.0 | `gravydevsupreme.xunity.resourceredirector` |
| `uncleburrito.vamdlssnr.cfg` | VaM DLSS v1.0.3 | `uncleburrito.vamdlssnr` |
| `AutoTranslatorConfig.ini` | XUnity.AutoTranslator | 无 GUID 头 |

### 8.3 汉化文件格式

`BepInEx/Translation/zh-CN/Text/`：

| 文件 | 说明 |
|---|---|
| `_AutoGeneratedTranslations.txt` | 自动生成的翻译 |
| `_Substitutions.txt` | 替换表 |
| `_Preprocessors.txt` | 预处理规则 |
| `_Postprocessors.txt` | 后处理规则 |
| `_A_browserassist.txt`、`_A胸臀物理.txt` 等 | 按插件分文件的汉化 |

`BepInEx/Translation/zh-CN/Texture/` 含 3 张翻译贴图：
`EmptyScene[6E4182C856-11C26BDF15].png`、`HubForUI[5C6F88B87A-BB02AB9D5].png`、
`MegaBrowser[5ED53CD95F-F7DEC2FA63].png`。

## 9. 日志格式

### 9.1 BepInEx 日志（`BepInEx/LogOutput.log`）

```
[<级别>: <域>] <消息>
```

级别实测：`Message`、`Info`、`Warn`、`Error`、`Fatal`。
域实测：`BepInEx`、`XUnity.AutoTranslator`、`VaM DLSS`。

### 9.2 VaM DLSS 日志

分两类文件：

- **`vr_motion.log`**：每秒一行，格式为
  `<时间戳> <模式> mvec: |x|max=… |x|mean=… |y|max=… mean|v|=… nonzero=…/2304 | sr: … | nr: … | skin draw: … | hair: … | maskGated: … | cover: … | vprobe: … | anchor: … | mono …`
  其中 `2304` 为运动向量采样点总数。
- **`ngx/*.log`**：`nvngx.log`、`vdn.log`、`vdn.log.1`、`vdn_fg.log`、
  `nvngx_dlss_310_7_128.log`，为 NVIDIA 库的诊断日志。

### 9.3 其它日志

- `logs/migrate.log`、`logs/patch.log`、`logs/xxxxx.log`（Unity 异常堆栈，
  格式为 Mono 的 `at <方法> [<偏移>] in <文件>:<行>`）。
- `migrate.log`（根目录，与 `logs/migrate.log` 内容相同）。

## 10. 格式汇总表

| 扩展名 | 数量 | 位置 | 本质 |
|---|---|---|---|
| `.var` | **4144** | `AddonPackages/` | **ZIP** 包，含 `meta.json` + `Custom/` `Saves/` 内容 |
| `.vap` | 132 | `Custom/`、包内 | 预设包 |
| `.vam` | 33 | `Custom/`、包内 | 变体/资产包 |
| `.prefs` | 174 | `AddonPackagesUserPrefs/` | JSON，三键插件偏好 |
| `.json` | 多处 | `_Meta/`、`Saves/`、`Custom/Scripts/`、包内 | 场景 / 元数据 / 配置 |
| `.vmi` / `.vmb` | 成对 | `Custom/Atom/Person/Morphs/` | 变形索引 / 变形数据 |
| `.png` | 多处 | `Custom/Atom/Person/Textures/` | 人物贴图 |
| `.jpg` | 多处 | `Saves/scene/`、包内 | 场景预览 |
| `.assetbundle` | 1+ | `Custom/Assets/MeshedVR/` | Unity 资源包 |
| `.txt` | 4 | `AddonPackages/` | `.depend.txt` 下载清单 |
| `.ziip` | 1 | `AddonPackages/Dnaddr/` | **扩展名拼错的包** |
| `.orig` | 1 | `AddonPackages/YameteOuji/` | 备份残留 |
| `.cs` | 多处 | `Custom/Scripts/` | C# 插件源码 |
| `.zc` / `.pfx` | 2 | `Custom/Certificates/` | MMDPlayer 证书 |
