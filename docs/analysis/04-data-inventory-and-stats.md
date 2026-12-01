# 04 · 数据清单与统计

## 1. `_Meta/index.csv` — 全库索引

`F:\VAM\_Meta\index.csv`，474,368 B，**3765 行**（1 行表头 + **3764 条包记录**），
UTF-8 **带 BOM**（首行以 `\ufeff` 开头）。

### 1.1 列定义（14 列）

| # | 列名 | 类型 | 说明 |
|---|---|---|---|
| 1 | `current_path` | 路径 | 包的相对路径，**用反斜杠**，形如 `AddonPackages\AcidBubbles\AcidBubbles.BlendShapes.2.var` |
| 2 | `author_dir` | 作者目录名 | 如 `AcidBubbles` |
| 3 | `author_meta` | 作者元数据 | **3750 条非空**（14 条空） |
| 4 | `package` | 包名 | **3763 条非空**（1 条空） |
| 5 | `version` | 版本 | 字符串数字，主为 `1`（2429 条）/`2`（653）/`3`（271）/`4`（108）/`5`（68）/`6`（58）/`7`（33）/`8`（27）/`9`（15）/`12`（11） |
| 6 | `size_MB` | 体积 | 单位 MB，字符串 |
| 7 | `type_guess` | 内容类型 | 用途猜测，见 §2 |
| 8 | `type_conf` | 类型置信度 | `明确` / `倾向` / `默认` / `多重匹配` / `-` |
| 9 | `local_ref_files` | 本地引用文件数 | 包被多少个本地文件引用 |
| 10 | `local_ref_hits` | 本地引用命中数 | 引用命中的总次数 |
| 11 | `depends_on_count` | 依赖数 | 该包声明的依赖数量 |
| 12 | `is_newest` | 是否最新版 | `True` / `False` |
| 13 | `status` | 状态 | `有效` / `元数据异常` |
| 14 | `error` | 错误信息 | 异常原因，正常为空 |

### 1.2 统计汇总

| 指标 | 值 |
|---|---|
| 索引记录总数 | **3764** |
| 作者目录数（`author_dir` 去重） | **583** |
| 状态 `有效` | 3762 |
| 状态 `元数据异常` | **1** |
| `is_newest = True` | 3737 |
| `is_newest = False`（旧版本） | **26** |
| 有本地引用的包（`local_ref_files > 0`） | **342** |
| 有依赖的包（`depends_on_count > 0`） | **1603** |
| `local_ref_files` 合计 | **1035** |
| `local_ref_hits` 合计 | **10021** |
| `depends_on_count` 合计 | **21986** |
| `author_meta` 非空 | 3750 / 3764 |
| `package` 非空 | 3763 / 3764 |

> **平均每个包被 5.7 次引用命中**（10021 / 1753 个有命中的包），
> **平均每个包声明 5.8 个依赖**（21986 / 1603）。

## 2. 内容类型分布（`type_guess`）

| 类型 | 包数 | 总体积 (MB) | 平均 (MB) |
|---|---|---|---|
| **服装** | **1334** | **108,543** | 81.4 |
| **场景** | **599** | 11,116 | 18.6 |
| **资产** | **526** | 51,975 | 98.8 |
| **头发** | **371** | 6,881 | 18.5 |
| **变形** | **357** | 9,986 | 28.0 |
| **音效** | **316** | 5,449 | 17.2 |
| **插件** | **215** | 1,094 | 5.1 |
| **外观** | **45** | 6,287 | 139.7 |
| **无法读取** | **1** | 477 | 477.1 |

**要点**：

- **服装是绝对主体**：1334 个包、**108.5 GB**，占全部包体积的约一半。
- **资产类平均体积最大**（98.8 MB），**外观类单包最大**（139.7 MB）。
- **插件类平均最小**（5.1 MB），因为插件包只含 `.cs` 源码 + `meta.json`。
- 类型由 `.workbuddy/audit/classify.py` 等脚本猜测，`type_conf` 记录置信度。

### 类型置信度（`type_conf`）

| 置信度 | 数量 |
|---|---|
| **明确** | **3537** |
| 倾向 | 128 |
| 默认 | 95 |
| 多重匹配 | 2 |
| `-` | 1（即 `无法读取` 那条） |
| `2.83` | 1 |

> **94% 的包类型判定为「明确」**，128 条「倾向」+ 95 条「默认」为弱判定，
> 2 条「多重匹配」为多类型重叠。

## 3. 作者分布

### 3.1 按包数 Top 15

| 作者 | 包数 | 体积 (MB) |
|---|---|---|
| **Anjbgo** | **175** | 1,411.1 |
| **guru** | **172** | 192.8 |
| **Eros** | **170** | **25,947.5** |
| **VL_13** | 95 | 1,450.6 |
| **vvvevevvv** | 88 | 9,100.1 |
| **abc_tits** | 87 | 1,806.8 |
| **maru01** | 77 | 1,805.1 |
| **VAMSOY** | 73 | 3,258.6 |
| **YameteOuji** | 71 | 1,178.1 |
| **Qing** | 61 | 6,858.8 |
| **AlpacaLaps** | 58 | 1,143.6 |
| **TRASHINATOR** | 58 | 1,489.8 |
| **Archer** | 50 | 8,195.0 |
| **ddaamm** | 43 | 449.0 |
| **Hunting-Succubus** | 40 | 399.9 |

### 3.2 按体积 Top 15

| 作者 | 包数 | 体积 (MB) |
|---|---|---|
| **Eros** | 170 | **25,947.5** |
| **Shadow_Venom** | 33 | **12,488.0** |
| **vvvevevvv** | 88 | 9,100.1 |
| **Archer** | 50 | 8,195.0 |
| **Qing** | 61 | 6,858.8 |
| **Dnaddr** | 32 | 5,972.5 |
| **Farger** | 27 | 3,786.2 |
| **lv** | 12 | 3,610.3 |
| **Riddler** | 18 | 3,306.3 |
| **VAMSOY** | 73 | 3,258.6 |
| **Yep** | 40 | 3,147.7 |
| **starlu** | 20 | 2,902.5 |
| **Xnop73** | 9 | 2,898.7 |
| **Vmax** | 29 | 2,857.7 |
| **WeebU** | 22 | 2,584.1 |

**要点**：

- **Eros 一家独占 25.9 GB**，是全库最大的内容来源（170 个服装包）。
- **Anjbgo 包数最多（175）但体积仅 1.4 GB**——以插件/小工具为主。
- **guru 有 172 个包但只有 193 MB**——典型的「姿势/小道具」类小包。
- **作者数 583**，头部 15 个作者占据绝大多数体积。

## 4. 最大单包 Top 10

| 体积 (MB) | 路径 | 类型 |
|---|---|---|
| **935.13** | `AddonPackages/Eros/Eros.Monika.1.var` | 服装 |
| **899.14** | `AddonPackages/kesuen/TT.梅凝.1.var` | 服装 |
| **811.33** | `AddonPackages/Eros/Eros.fengluan.1.var` | 服装 |
| **802.45** | `AddonPackages/Eros/Eros.BaichiFuren.1.var` | 服装 |
| **788.59** | `AddonPackages/Eros/Eros.凤鸾.1.var` | 服装 |
| **772.02** | `AddonPackages/Eros/Eros.Klgg.1.var` | 服装 |
| **661.37** | `AddonPackages/VAM_SeSe/VAM_SeSe.纯洁新娘-菲儿.1.var` | 服装 |
| **605.95** | `AddonPackages/Eros/Eros.Pure_white_love（纯白之恋）.1.var` | 服装 |
| **600.89** | `AddonPackages/Eros/Eros.夜雨春澜.1.var` | 服装 |
| **586.37** | `AddonPackages/Eros/Eros.The_fairy_of_the_moon.1.var` | 服装 |

> **Top 10 中 9 个来自 Eros**，全部是服装包。单包最大近 1 GB。

## 5. 旧版本（`is_newest = False`，26 个）

这 26 个包存在同作者同包名的更新版本，属**可清理的旧版本候选**：

| 包 | 类型 |
|---|---|
| `AcidBubbles.Embody.60.var` | 插件 |
| `AcidBubbles.Timeline.283.var` | 插件 |
| `AcidBubbles.Timeline.287.var` | 插件 |
| `AshAuryn.Expressions.5.var` | 变形 |
| `AshAuryn.MacGruber_Life13_Modified_Breathing_Driver.6.var` | 变形 |
| `AshAuryn.Sexpressions.5.var` | 变形 |
| `BooMoon.Piercing_pack.1.var` | 服装 |
| `CheesyFX.ShakeIt.40.var` | 变形 |
| `Damarmau.Lilys_Throne.3.var` | 场景 |
| `dessertCloth.mesh_upper_top.1.var` | 服装 |
| `Eosin.HandWristArmMorphs.2.var` | 变形 |
| `everlaster.FloatParamRandomizerEE.6.var` | 插件 |
| `everlaster.Naturalis.54.var` | 变形 |
| `hazmhox.vammoan.22.var` | 插件 |
| `ky1001.Searchlight.12.var` | 插件 |
| `MacGruber.Life.12.var` | 插件 |
| `MacGruber.Life.13.var` | 插件 |
| `Mestre.ExtraAutoGenitalsPlus.3.var` | 场景 |
| `Nickon7777.PoseHelper.6.var` | 插件 |
| `PluginIdea.HPVL.7.var` | 插件 |
| `Redeyes.DiviningCleavageAndNipples.1.var` | 插件 |
| `Regguise.CustomShaderLoader.2.var` | 插件 |
| `Regguise.Shader_Stocking.2.var` | 资产 |
| `Saking55.AutoBulger.6.var` | 变形 |
| `Skynet.OrificeDynamics.11.var` | 插件 |
| `WeebU.My_morphs.4.var` | 变形 |

> 其中 `AcidBubbles.Timeline` 一个包就有 **23 个版本**（据
> `.workbuddy/memory/2026-10-28.md`），是最极端的多版本案例。

## 6. 重复与隔离记录

### 6.1 `.workbuddy/duplicate_report.json`

记录 **20 组 MD5 完全重复**的文件，总浪费约 **966 MB**。
每组含 `size` / `waste` / `paths`（两个路径）。

**重复模式**：同一批包同时存在于 `AddonPackages\` 根目录（平铺）和
`AddonPackages\<作者>\` 子目录（归位后），是历史整理的残留。

代表性条目：

| 大小 (B) | 重复路径对 |
|---|---|
| 315,355,008 | `AddonPackages\Dnaddr.美緒Mio_P_v1_25_12_6.1.var` ↔ `AddonPackages\Dnaddr\Dnaddr.美緒Mio_P_v1_25_12_6.1.var` |
| 203,356,748 | `AddonPackages\Dnaddr.Annie_v1_P_25_5_9.1.var` ↔ `AddonPackages\Dnaddr\Dnaddr.Annie_v1_P_25_5_9.1.var` |
| 170,674,863 | `AddonPackages\Dnaddr.Yu_v2_P_25_5_19.1.var` ↔ `AddonPackages\Dnaddr\Dnaddr.Yu_v2_P_25_5_19.1.var` |
| 97,053,108 | `AddonPackages\RANGO\Rango.舞啪7_舞啪机器人.1.var` ↔ `AddonPackages\Rango.舞啪7_舞啪机器人.1.var` |
| 41,916,585 | `AddonPackages\RANGO\Rango.舞啪8_朴恩熙.1.var` ↔ `AddonPackages\Rango.舞啪8_朴恩熙.1.var` |
| 36,589,339 | `AddonPackages\RANGO\Rango.知.1.var` ↔ `AddonPackages\Rango.知.1.var` |
| 35,171,609 | `AddonPackages\RANGO.Rango舞啪_2.1.var` ↔ `AddonPackages\RANGO\RANGO.Rango舞啪_2.1.var` |
| 27,652,904 | `AddonPackages\RANGO\Rango.囍.1.var` ↔ `AddonPackages\Rango.囍.1.var` |
| 12,418,441 | `AddonPackages\TRASHINATOR.pink_poison_lapdance_extended.10.var` ↔ `AddonPackages\TRASHINATOR\TRASHINATOR.pink_poison_lapdance_extended.10.var` |
| 12,389,346 | `AddonPackages\RANGO\Rango.Rango_舞啪2_重置版.1.var` ↔ `AddonPackages\Rango.Rango_舞啪2_重置版.1.var` |
| 10,581,607 | `AddonPackages\RANGO.舞啪6_BboomBboom.1.var` ↔ `AddonPackages\RANGO\RANGO.舞啪6_BboomBboom.1.var` |
| 8,034,165 | `AddonPackages\RANGO.舞啪5_You_&_Me.1.var` ↔ `AddonPackages\RANGO\RANGO.舞啪5_You_&_Me.1.var` |
| 7,003,849 | `AddonPackages\RANGO.贞椰子之啪.1.var` ↔ `AddonPackages\RANGO\RANGO.贞椰子之啪.1.var` |
| 6,961,134 | `AddonPackages\RANGO.Rango舞啪3_queencard.1.var` ↔ `AddonPackages\RANGO\RANGO.Rango舞啪3_queencard.1.var` |
| 6,896,967 | `AddonPackages\TRASHINATOR.Punishing_Exhibitionist_Body_Language.5.var` ↔ `AddonPackages\TRASHINATOR\TRASHINATOR.Punishing_Exhibitionist_Body_Language.5.var` |
| 6,666,063 | `AddonPackages\RANGO.Rango_摩托摇.1.var` ↔ `AddonPackages\RANGO\RANGO.Rango_摩托摇.1.var` |
| 6,026,598 | `AddonPackages\RANGO.Rango舞啪4_Number_9.1.var` ↔ `AddonPackages\RANGO\RANGO.Rango舞啪4_Number_9.1.var` |
| 4,825,891 | `AddonPackages\RANGO\Rango.Rango_舞啪1_重置版.1.var` ↔ `AddonPackages\Rango.Rango_舞啪1_重置版.1.var` |
| 2,734,166 | `AddonPackages\RANGO.rango_舞啪.1.var` ↔ `AddonPackages\RANGO\RANGO.rango_舞啪.1.var` |
| 6,253 | `AddonPackages\mapleleaf.柳神巴拉豆.1.var.depend.txt` ↔ `AddonPackages\mapleleaf.柳神巴拉豆.2.var.depend.txt` |

> 整理策略（据 `.workbuddy/memory/2026-11-26.md`）：**保留作者子目录版本，
> 删除根目录副本**；**不永久删除，移入隔离目录**；用户确认后才执行。

### 6.2 `_Trash_20261126/manifest.json`

记录隔离与归位操作，每条含 `action` / `from` / `to` / `size` / `md5` / `reason`。

**`quarantine_corrupt`（1 条）**：

| 字段 | 值 |
|---|---|
| from | `F:/VAM/AddonPackages\YUKINA\YUKINA.YUKINA_NEW_YU_MIN_A.1.var` |
| to | `F:/VAM/_Trash_20261126/00_Corrupt\YUKINA.YUKINA_NEW_YU_MIN_A.1.var` |
| size | 102,235,618 |
| md5 | `211771be69398e83b43f72412d8738fd` |
| reason | **`zip CRC/decompress error: invalid distance code`** |

**`classify`（4 条）**：把根目录平铺的 YUKINA 包归位到 `AddonPackages/YUKINA/`：

| 包 | size | md5 | 类型 |
|---|---|---|---|
| `YUKINA.YUKINA_NEW_YU_MIN_A.1.var` | 102,235,618 | `8674353a02666b3e53f3a009b5c3d41c` | 变形 |
| `YUKINA.YUKINA_YU-A_1.2.var` | 73,801,700 | `7cfeb1d75ef022c90248e45b35cd0204` | 变形 |
| `YUKINA.YUKINA_YU_EUN_JI_1_2.1.var` | 102,360,025 | `a6d8a970a6d42c2a8fbb931486bcc0ec` | 变形 |
| `YUKINA.YUKINA_YU_SEOL_A.1.var` | 86,379,663 | `72d8e21a0055985f91d2099a99f30012` | 变形 |

> 归位时发现 `YUKINA_NEW_YU_MIN_A` 解压损坏，已用根目录的完好同名副本替换归位，
> `testzip` 校验通过。**根目录 `.var` 平铺数已归零。**

## 7. 异常条目清单

### 7.1 `_Meta/index.csv` 中的异常

| 路径 | 状态 | 错误 |
|---|---|---|
| `AddonPackages/TSX/TSX.性感小女警.1.var` | **元数据异常** | `JSONDecodeError: Illegal trailing comma` |

该包 477.05 MB，`type_guess = 无法读取`，`type_conf = -`，`package` 字段为空。

### 7.2 `.workbuddy/audit/analysis.json` 的汇总（历史审计）

```json
{
 "总量": {
  "包文件数": 4269,
  "元数据可读": 4237,
  "损坏或无效": 32,
  "包总体积_GB": 212.37,
  "唯一包(作者.包名)": 3717
 }
}
```

**32 个损坏/无效包**的典型原因：

| 原因 | 实例 |
|---|---|
| `JSONDecodeError: Expecting ',' delimiter` | `Amaimon.Bhaviour.2.var`、`AshAuryn.MacGruber_Life13_...6.var`、`Damarmau.Lilys_Throne.3.var` |
| **`BadZipFile: File is not a zip file`**（**0 字节**） | `AshAuryn.AshAuryn_Sexpressions_2_Point_0.5.var`、`Vmax.Bunny_Girl_set.1.var`、`Vmax.XIU_Dress_set.1.var`、`YameteOuji.YameteOuji_Under_BraBasic.1.var` |

### 7.3 `.workbuddy/audit/broken_entries.json`

记录**包内文件 CRC 校验失败**的条目，格式为三元组
`[包路径, 包内文件路径, 错误信息]`：

```
["AddonPackages/vvvevevvv/vvvevevvv.Fashionista Pants.1.var",
 "Custom/Clothing/Female/vvvevevvv/Fashionista Pants_03.vap",
 "Bad CRC-32 for file 'Custom/Clothing/Female/vvvevevvv/Fashio..."]
```

### 7.4 根目录异常文件

| 文件 | 问题 |
|---|---|
| `MVRPlugin_AcidBubbles_Timeline_275__Custom_Scripts_AcidBubbles_Timeline_VamTimeline_AtomAnimation_cslist_b624d16704caf2cbfd97c2f1b65c39d5_0.dll` | **0 字节**，解压失败残留，文件名极长（含完整包名 + 哈希） |
| `AddonPackages/Dnaddr/Dnaddr.Cabernet_v2.ziip` | **646 MB，扩展名拼错**（`ziip`），VaM 不会识别 |
| `AddonPackages/YameteOuji/YameteOuji.YmO_240808_Skirt_PocketA.2.var.orig` | `.orig` 备份残留 |

### 7.5 历史运行故障

`logs/xxxxx.log` 记录 `_SB_ZHFX_.ZHFXSBPlugin` 在 `Awake()` →
`resetSecurityChecks()` 时抛 `DirectoryNotFoundException`，
缺失路径 `E:\VAM\Custom\Certificates\ZHFX.MMDPlayer313.zc`——
**插件硬编码了 `E:\VAM` 路径，迁移到 `F:\VAM` 后失效**（该文件现已存在于
`F:\VAM\Custom\Certificates\`）。

## 8. `Custom/` 明细（1.5 GB，700 文件）

| 子目录 | 体积 | 内容 |
|---|---|---|
| `Atom/` | **1.3 G** | **116 个二级目录 / 464 文件**。含 `Person/`（`Morphs/`、`Textures/`）、道具、场景件等 |
| `Clothing/` | 138 M | `Female/`、`Male/`、`Neutral/` 三个性别分类 |
| `Hair/` | 19 M | `Female/`、`Male/` |
| `Assets/` | 21 M | `MeshedVR/car_sedan.assetbundle` + `car_sedan.jpg` |
| `Sounds/` | 3.9 M | 音效 |
| `PluginData/` | 544 K | 插件数据 |
| `SubScene/` | 20 K | 子场景 |
| `Images/` | 28 K | 图片 |
| `Scripts/` | 71 K | C# 插件源码：`MeshedVR/`（含 `PluginBuilder.csproj`、`.sln`、`Template.cs`）、`Blazedust/CUAManager/`、`MMDPlayer/`、`Regguise/CustomShaderLoader/`，另有 `ExpressionBlushingAndTears_currentSettings.json` |
| `Certificates/` | — | `ZHFX.MMDPlayer313.zc`（64 B）、`private.pfx`（24 B） |

**`Custom/Atom/` 的二级目录实测**（前 40 个）：

```
AnimationPattern  AnimationStep  AptBook01  AptBookShelf  AptChair
AptCoffeeTable    AptJacuzzi     AptLamp     AptPlant      AptPlanter
AptRug            AptSmartTV     AptSofa     AptSpeaker    Button
Capsule           CityScape      CityScapeNight  ClothGrabSphere  CollisionTrigger
Cube              CyberpunkBed   CyberpunkChair  CyberpunkCoffeeTable  CyberpunkComputer
CyberpunkComputerChair  CyberpunkControlScreen  CyberpunkDresser01  CyberpunkLaptop
CyberpunkLight   CyberpunkSofa   CyberpunkTable  CyberpunkTablet  CyberpunkWallLight02
CycleForce        DecoDowntimeChair  DecoDowntimeCoffeeTable  DecoDowntimeSideTable
DecoDowntimeStand  Dildo  DreamHomeTV  DSBR_2TierTable  DSBR_BedPillow
DSBR_Bench        ...
```

> 命名规律：`Apt*` = 公寓家具，`Cyberpunk*` = 赛博朋克系列，`DecoDowntime*` =
> 休息区装饰，`DSBR_*` = 床组系列。

## 9. `Saves/` 明细（50 MB，132 文件）

| 子目录 | 内容 |
|---|---|
| `scene/` | **15 个条目**：`3p_liu`、`Ohrbassmus`、`ahegao`、`ahego1_liu` 等，每个为 `.json` + `.jpg` 成对；另有 `MeshedVR/` 子目录 |
| `Empty/full/` | 空场景模板：`舌头上下.json` + `舌头上下.jpg` |
| `mocap/` | **空** |
| `PluginData/` | **14 个插件数据目录**（见下） |

**`Saves/PluginData/` 的 14 个目录**：

```
Aeternum            AliveCore           animations
Blazedust           （含 CUAManager）   CheesyFX（BodyLanguage / FlexIt / ShakeIt）
Chokaphi            （含 DecalMaker + Decal_Maker_2_Settings.json）
Foost               （CustomCollider / SexyFluids）
JayJayWon           （BrowserAssist）
Mestre              Naturalis（BootyMagicPresets / TittyMagicPresets）
PluginIdea          （Common / HPVLB）
PoseHelper          vamstory（含 backups）
```

## 10. `BrowserProfile/` 明细（107 MB，414 文件）

CEF（Chromium Embedded）用户数据目录，证明 VaM 内嵌完整 Chromium 浏览器。

| 条目 | 说明 |
|---|---|
| `Cookies` / `Cookies-journal` | 20,480 B / 0 B |
| `IndexedDB/`、`Local Storage/`、`Service Worker/`、`blob_storage/`、`databases/` | Web 存储 |
| `Cache/`、`Code Cache/`、`GPUCache/` | 浏览器缓存 |
| `QuotaManager` / `QuotaManager-journal` | 53,248 B / 0 B |
| `Session Storage/` | 会话存储 |
| `Visited Links` | 131,072 B |
| `VideoDecodeStats/` | 视频解码统计 |
| `MANIFEST-000001` | 41 B |
| `CURRENT` | 16 B |
| `LOCK` | 0 B |
| `LOG` / `LOG.old` | 各 210 B，记录 MANIFEST 复用与日志恢复 |
| `000003.log` | 0 B |

**`LOG` 实测内容**（证明盘符迁移）：

```
2026/11/26-01:51:39.320 4818 Reusing MANIFEST F:\VAM\BrowserProfile/MANIFEST-000001
2026/11/26-01:51:39.320 4818 Recovering log #3
2026/11/26-01:51:39.320 4818 Reusing old log F:\VAM\BrowserProfile/000003.log
2026/08/18-22:35:09.611 add0 Reusing MANIFEST E:\VAM\BrowserProfile/MANIFEST-000001
2026/08/18-22:35:09.611 add0 Recovering log #3
2026/08/18-22:35:09.611 add0 Reusing old log E:\VAM\BrowserProfile/000003.log
```

> **2026-08-18 在 `E:\VAM`，2026-11-26 已迁移到 `F:\VAM`**。

## 11. `.workbuddy/` 明细（54 MB）

### 11.1 `memory/`（用户偏好与结论）

**`2026-10-28.md`** — 全库审计记录：

- 全库 **232 GB**，`AddonPackages` **212.37 GB / 4,269 个 `.var` / 3,717 唯一包 / 579 作者**。
- **结构问题**：2,385 个包（115 GB）平铺在 `AddonPackages` 根目录；
  另有 `A_VAM/<作者>/` 与 `F95/` 两套并存；**105/579 作者跨目录分散，61 个包跨目录分散**。
- **291 组同包多版本**（811 文件 / 28.4 GB），最极端 `AcidBubbles.Timeline` **23 个版本**。
- **清理分级**：

| 级别 | 含义 | 数量 | 体积 |
|---|---|---|---|
| A | 确定无效 | 6 个（含 5 个 0 字节） | — |
| B | 元数据损坏 | 6 个 | — |
| C | 仅语法不严格、可加载 | 20 个 | **勿删** |
| D | 精确重复 | 5 对 | 223 MB |
| E | 旧版本未引用 | 495 个 | 14.89 GB（25 个被引用须保留） |
| F | 运行时垃圾 | ~40 MB | — |
| G | 孤立候选 | 2,955 个 | 141 GB（**不可批删**） |

- **关键技术结论**：
  1. **移动 `.var` 安全**（VaM 递归扫描，已验证 83 个被引用的包位于二级子目录）。
  2. **重命名 `.var` 断引用**（引用串为 `作者.包名.版本:/Custom/...`）。
  3. **`.prefs` 以文件名为键、与路径无关**。
- **放弃「用途做一级目录」**：试过入口文件优先 / 字节占比 / 名称线索三种启发式，
  **误判率 15–30%**（Anjbgo 场景包被判音效包、Dnaddr 人物包被判头发包）。
  改为**作者一级 + `_Meta/index.csv` 提供用途维度**。
- **归档策略**：旧版本与待定包移入 `AddonPackages` 之外的 `_Archive_AddonPackages`
  （不在扫描区），可回滚。

**`2026-11-26.md`** — 依赖去重与归位记录：

- 扫描 `F:\VAM\AddonPackages`（**4165 文件 / 约 209 GB**），按 MD5 找出
  **20 组内容完全相同**的重复文件，共约 **966 MB**。
- 用户确认后，按「**保留作者子目录版本、删除根目录副本**」策略，将 20 个重复文件
  分两批移入隔离目录 `F:\VAM\_Trash_20261126\AddonPackages\`，**未永久删除**。
- 复核：`AddonPackages` 剩 **4145 个文件**，重复组为 0；隔离区 20 个文件，
  移动前后大小与 MD5 一致。
- **用户偏好：删除前必须先询问确认，且优先使用隔离目录而非永久删除。**
- 将根目录残留的 **4 个 YUKINA 变形包（约 365 MB）** 按作者归位到 `AddonPackages/YUKINA/`。
- 发现 `YUKINA/YUKINA.YUKINA_NEW_YU_MIN_A.1.var` **解压损坏**（invalid distance code），
  已隔离到 `_Trash_20261126/00_Corrupt/`，并用根目录同名完好副本替换归位。
- **现有分类规则：`AddonPackages/<作者>/<包名>.var`，不再使用功能目录。**

### 11.2 `audit/` 工具链

**脚本**（Python）：

```
analyze.py              scan_inside.py        scan_meta.py
classify.py             check_deps.py         check_translation.py
audit_translation_quality.py   crawl_hub.py    diag_meta.py
fix_asseturl.py         fix_translations.py   make_full_list.py
move_manifest.py → plan_moves.py  reorganize.py  refresh_index.py
repair_meta.py          polish2.py            polish_translations.py
```

**数据产物**：

```
analysis.json           broken_entries.json    dep_missing.json
dep_report.csv          missing_dependencies_full.csv
cleanup_candidates.csv  c_targets.txt           hub_free_index.csv
index.csv               meta.json              meta_backup/
move_plan_author.csv    move_plan_type.csv     pkg_refs.json
refs.json               restored_from_archive.csv  repair_log.csv
inside_progress.log     archived_but_needed.json
VaM资源整理方案.md
```

### 11.3 `backup_20261028/`

```
AutoTranslatorConfig.ini   Console.ini   Text
pkg_fixed                  plugins_disabled   plugins_removed
```

## 12. 已知风险与注意事项

| 风险 | 位置 | 说明 |
|---|---|---|
| **0 字节无效 dll** | 根目录 `MVRPlugin_...dll` | 解压失败残留，可安全删除 |
| **扩展名拼错的包** | `AddonPackages/Dnaddr/Dnaddr.Cabernet_v2.ziip` | 646 MB，VaM 不识别；**改名前需确认内容完好** |
| **解压损坏的包** | `_Trash_20261126/00_Corrupt/` | 已隔离，勿放回 |
| **元数据异常** | `AddonPackages/TSX/TSX.性感小女警.1.var` | 477 MB，`meta.json` 有尾逗号，VaM 可能拒绝加载 |
| **0 字节 / 坏 zip 包** | 多个（`Vmax.*`、`YameteOuji.*`、`AshAuryn.*`） | 0 字节包不可加载，但**被引用的须保留** |
| **硬编码盘符** | `logs/xxxxx.log` | MMDPlayer 插件写死 `E:\VAM`，换盘会报错 |
| **缓存目录不在库内** | `prefs.json → cacheFolder = C:\Programs\VAM_Cache` | `F:\VAM\Cache\` 是空壳，清理时勿误删 C 盘缓存 |
| **BepInEx 未加载的插件** | `BepInEx/plugins/*.dll` 5 个 | 存在但未启用，可能是残留 |
| **旧版本候选** | 26 个 `is_newest = False` | 清理前须确认未被引用（342 个包有本地引用） |
| **旧版本未引用统计** | 495 个 / 14.89 GB | 据 `memory/2026-10-28.md`，其中 25 个被引用须保留 |

## 13. 全库总览数字

| 指标 | 值 |
|---|---|
| 总体积 | **227 GB** |
| 总文件数 | **6465** |
| 总目录数 | **1141** |
| 根目录条目 | **52** |
| `.var` 包数 | **4144** |
| `AddonPackages` 文件数 | 4150 |
| 作者目录数 | 583（索引去重） |
| 索引记录数 | 3764 |
| 唯一包（作者.包名） | 3717（据 audit） |
| `.vap` 预设 | 132 |
| `.vam` 变体 | 33 |
| `.prefs` 插件偏好 | 174 |
| `Saves/scene` 场景 | 15 |
| `Saves/PluginData` 插件数据目录 | 14 |
| BepInEx 实际加载插件 | 4 |
| BepInEx plugins 目录中存在但未加载 | 5 |
| UnityEngine 模块数 | 62 |
| VaM_Data/Managed 文件数 | 152 |
| Unity 版本 | 2018.1.9f2（`a6cc294b73ee`） |
| BepInEx 版本 | 5.4.23.5 |
| Doorstop 版本 | 4.5.0 |
| VaM DLSS 版本 | 1.0.3（build `1B41E01D`） |
