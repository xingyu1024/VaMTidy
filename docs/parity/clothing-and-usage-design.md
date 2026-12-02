# 服饰资源设计 + VaM 使用痛点与功能建议

> 状态：**设计与建议文档，不含代码改动**。实测日 2026-11-30。
> **实施状态（2026-12-02）**：C-1、C-2、C-3…C-7 全部完成；§4.2 包内容速览与
> §4.6 本地散装盘点已接入 UI（`ClothingCard` / `ClothingLooseModal`，见 §10）；
> C-2 的变体归属、
> 逐变体缩略图与变体浏览器已落地（见 §9）；P8 标签 `.prefs` 旁车已落地。
> 取证方式：直接扫描本机真实 VaM 库 `F:/VAM`，逐个解包读 `AddonPackages/**/*.var` 内的
> 中央目录与 `.vam` / `.vaj` / `.vap` 真实内容，并读取 `Custom/` 下的散装资产与
> `Custom/Atom/Person/Clothing/` 的 68 个服装预设。**表中每个数字都可由 §8 的命令复现。**
>
> 配套文档：
> - [alignment-plan.md](./alignment-plan.md) **A7**（服饰 `.vam` 解析 / 变体树）——实施批次与工作量口径以 A7 为准，本文只定义数据模型、页面与优先级。
> - [capability-design.md](./capability-design.md) **§6**（服饰索引的输入输出、构建规则、缓存与分页、用户标签写入）。
> - [performance-plan.md](./performance-plan.md)（索引分批提交与扫描吞吐）。
> - `deviations.md` **D-25**（`.vam` 粒度索引与本文 uid 跨包聚合设计的差异）。

---

## 0. 一页纸结论

**服饰是库里最大的一块，也是最缺工具的一块。**

| 实测事实 | 数字 |
| --- | --- |
| 服装类 VAR 占用 | **106.0 GB**（`_Meta` 分类口径；`_Meta` 未覆盖全量，磁盘实测 207.0 GB） |
| 含 `Custom/Clothing/` 条目的 VAR | **1,490 / 4,140**（36%）；其中 1,432 个含 `.vam` |
| 服饰物品条目（`.vam`） | **7,341 个**；`.vaj` 7,341、`.vab` 7,342 |
| 性别（按 `.vam` 的 `itemType`） | Female **6,768** / Male **573**；**105 个条目路径与 `itemType` 不一致** |
| distinct uid（区分大小写） | **5,915** |
| distinct uid（大小写不敏感） | **5,908**（7 例只差大小写，见 §1.4） |
| 重复条目总数 | 7,341 条目 − 5,908 键 = **1,433** 份多余条目 |
| 其中「同包内」重复 | **170 个 uid 键 / 170 份**，其中 **151 例是同一件衣服的 Female+Male 双登记**（无浪费） |
| 其中「跨包」重复 | **680 个 uid 键 / 1,161 份多余**（真浪费，可删整包） |
| 包内变体（`.vap`） | **12,711** 个，分布在 **715** 个包；单目录最多 **452** 个 |
| 本地服装预设 | **68** 个，引用 **500** 个不同 internalId；**3 个 uid 在库内不存在** |
| 服饰被预设使用率 | **8.5%**（500 / 5,908 个身份）→ **91.5% 从未被任何预设引用** |
| `tags` 为空 | **74%**（5,439 / 7,341） |
| 只有贴图、无 `.vam`/`.vaj` 的物品目录 | **316 处 / 193 个不同目录**，**全部在本包内找不到对应物品** |
| 整个包没有任何服饰 `.vam` | **58 个包**（纯贴图/覆盖包） |
| 含 >20 MB 单条目的 VAR | **976 个**，这些超大条目解压 **114.3 GB** / 占盘 **75.7 GB** |
| 最大单条目 / 最大包 | 107.3 MB（`TIFA/Face.png`）/ 935 MB（`Eros.Monika.1.var`） |
| 一个 VAR 内含多件服饰 | **963 个包**；最多 103 件（`cotyounoyume.ExpressionBlushingAndTears.37.var`） |
| 本地散装服饰 | `Custom/Clothing` 只有 16 个 `.vam`、0 个 `.vap` |

**四条判断**：
1. **用户不知道库里有什么**——`tags` 74% 为空，91.5% 的服饰没被任何预设引用；VaM 原生服饰浏览按目录树 + 文件名组织（[INFERENCE]：本地未对原版 UI 做按钮级取证，但 `.vam` 里没有任何可供检索的语义字段，这一点由 §1.1 的字段实测支撑）。
2. **用户不知道什么是重复的**——850 个 uid 键有副本，其中 680 个跨包、多出 1,161 份；VaM 不报错，还有 7 例只是大小写不同。
3. **用户看不到层级**——一个包最多装 103 件衣服，一个物品目录最多带 **452** 个变体，现有列表只显示包名。
4. **体积失控不可见**——976 个包占盘 75.7 GB（解压 114.3 GB），单张 PNG 解压后达 107 MB，用户无法归因。

---

## 1. 服饰领域的数据模型

### 1.1 真实文件结构（实测）

一个服饰物品目录（VAR 内或 `Custom/Clothing` 下）：

```
Custom/Clothing/Female/<作者>/<物品目录>/
  <name>.vam      元数据（JSON，实测 150–200 B）
  <name>.vaj      装配清单（components / storables）
  <name>.vab      二进制网格+材质（体积主体，单件可达数百 MB）
  <name>.jpg      缩略图
  texture/*.png   贴图
  *.vap           变体预设（颜色/材质），可选，可多个
```

`.vam` 实测内容（真实样本，未改写）：

```json
{ "itemType":"ClothingFemale", "uid":"AWG:valent_crystal_xiehougen",
  "displayName":"", "creatorName":"AWG", "tags":"", "isRealItem":"true" }
```

**实测约束**：
- `uid` 是全局身份 `作者:物品名`；`.vam` **没有独立性别字段**。
- `itemType` 是 `ClothingFemale` / `ClothingMale`，**与路径 93% 一致**（105/7,341 不一致，见 §1.3）。
- `displayName` 大量为 `""` → UI 必须回退目录名。
- `tags` 是字符串 `""` 而非空数组，74% 为空 → **不可作为筛选主依据**。
- `isRealItem` 只在部分包出现 → **不可作为判据**。
- 包→物品是 1:N：963 个包含 ≥2 件，最多 103 件。
- 物品→变体是 1:N：12,711 `.vap` / 7,341 `.vam` ≈ 1.73 个变体/物品。
- 3 个 VAR 中央目录读不出（损坏或加密），扫描需容错。
- **84 个 `.vaj` 是畸形 JSON**（数组元素间缺逗号，集中在 `VL_13` 的 22 个包），
  `JSON.parse` 直接抛错；`.vam` 全部 7,341 个都可解析。因此索引必须：
  1. `.vam` 解析失败时用目录名兜底（不中断整包）；
  2. `.vaj` 解析失败时 `componentCount` 置空（**不要把整个物品丢弃**）——
     部件数只是展示字段，物品本身仍可用。

### 1.2 现有设计（D-25 首版）与缺口

现按「物品目录」建索引：一条 = `Custom/Clothing/<性别>/<作者>/<物品>/`。

| 缺口 | 后果 |
| --- | --- |
| 不读 `.vam` | 无 uid → 无法识别「不同包名、同一 uid」的重复 |
| 不读 `.vaj` | 不知道部件数（实测 7,341 个 `.vaj` 中 7,257 个可解析，平均 **4** 个 `components`、最多 15 个） |
| 不读 `.vap` | 12,711 个变体完全不可见 |
| 目录粒度误判贴图目录 | 316 处纯贴图目录会被当成独立服饰 |
| 性别靠路径 | 105 个条目的 `itemType` 与路径矛盾，路径粒度表达不了 |

### 1.3 性别以 `itemType` 为准（实测反例）

105 个条目的 `itemType` 与所在路径矛盾，全部是「`Male/` 目录下放 `ClothingFemale` 物品」：
`BooMoon:BooMoon - Eye Shader Reflection`（眼影/泪线类，作者为男女通用而在两处各登记一份）、
`cotyounoyume:TypeA1`（表情类）。

**结论**：性别取自 `.vam` 的 `itemType`；路径仅供回退与展示。
若按路径统计会得到 Female 6,667 / Male 674，与真实 `itemType` 的 6,768 / 573 偏差 105 项。

### 1.4 去重键：`uid.lower()`

实测 7 例只差大小写的身份分歧（同一件衣服被两个包以不同大小写登记）：

| 小写归并键 | 出现形态 |
| --- | --- |
| `qing:body` | `Qing:body` / `Qing:Body` |
| `eros:eros bra1` | `Eros:Eros bra1` / `Eros:EROS BRA1` |
| `hunting-succubus:eyeball shadow` | `Hunting-Succubus:EyeBall Shadow` / `HUNTING-SUCCUBUS:EyeBall Shadow` |
| `hunting-succubus:hs laser eyes` | 同上两种大小写 |
| `hunting-succubus:hs wide laser eyes` | 同上两种大小写 |
| `damarmau:morwyn tattoos` | `DAMARMAU:Morwyn tattoos` / `DAMARMAU:Morwyn Tattoos` |
| `damarmau:nightborn tattoos` | `DAMARMAU:Nightborn tattoos` / `DAMARMAU:Nightborn Tattoos` |

**建议**：存原始 `uid` 用于展示与回写，另存 `uid.lower()` 作为去重键。
VaM 自身是否区分大小写无法从本地文件证伪，取保守做法（归并）并把差异在 UI 标出。

### 1.5 建议的新模型：三层

```
Package(VAR)
  └── ClothingItem(按 uid.lower() 唯一)
        └── Variant(.vap)
```

**ClothingItem** 字段：

| 字段 | 来源 | 说明 |
| --- | --- | --- |
| `uid` | `.vam` | 展示/回写用；缺失时退化为 `包名:目录名` 并标 `synthetic` |
| `uidKey` | `uid.toLowerCase()` | 去重主键 |
| `itemType` | `.vam` | 性别唯一来源（§1.3） |
| `varPath` / `internalPath` | 包 / 条目 | 定位 |
| `displayName` | `.vam`，空则目录名 | 实测大量为空 |
| `creatorName` | `.vam`，空则作者目录 | 同上 |
| `tags` | `.vam` | 原样保留，**不作可信标签**（74% 空） |
| `userTags` | 用户输入 | 独立字段（D-25 已分离） |
| `componentCount` | `.vaj` `components.length` | 复杂度、部件展示（平均 4、最多 15） |
| `variantCount` / `variants[]` | `.vap` | 12,711 个变体 |
| `thumbnailPath` | 同目录 `*.jpg`/`*.png` | 已实现读取 |
| `sizeOnDisk` | `.vab` + 贴图 | 单件占用，供 §4.1 体积归因 |
| `textureOnly` | 无 `.vam`/`.vaj` 但有图片 | 归类为材质替换（§1.6） |

### 1.6 材质替换目录（316 处 / 193 个）

实测 316 个 `Custom/Clothing/<性别>/<作者>/<目录>/` 只有图片、**没有 `.vam` 也没有 `.vaj`**，
且 **316 处全部在自己所在的包里找不到同名物品**——它们是**覆盖包**：
重新提供贴图给别的包里的物品用（例：`Acoford.Urethane_Mask_UP.1.var` 只给
`Acoford.UrethaneMask` 的 `Urethane Mask/` 补贴图）。

另有 **58 个包完全不含服饰 `.vam`**（例：`2-Balls.Shana.5.var` 只有 5 个贴图文件、
`bill_prime.Ultimate_Layered_Makeup_Addon.5.var` 有 1,680 个文件全是贴图）。
这批包正是 D-25 当初选择「目录粒度」的理由——**如果只按 uid 建索引，这 58 个包会整体消失**。

**处置**：标记为 `texturePack`，不进"服饰"计数；页面单独一栏并提供
「找同名物品」跳转（匹配 `<作者>/<目录名>`）。
索引层因此需要**两条腿**：有 `.vam` 的按 uid 聚合，无 `.vam` 的回退到目录聚合。

---

## 2. 用户痛点（按实测证据排序）

### P-1 「我到底有哪些衣服？」——91.5% 从未被使用

**证据**：库里 5,908 个大小写不敏感身份；本地 68 个服装预设只引用 500 个（8.5%）。

**用户视角**：207 GB、4,140 个包，想找"那件白色蕾丝"。`.vam` 里可用于检索的只有
`displayName`（大量为空）和 `tags`（74% 为空），路径是唯一稳定信息（§1.1 实测），
所以「按目录翻」是唯一可行的原始方式。

**VaMTidy 能做**：全量 uid 索引 + 缩略图网格 + 作者/性别/标签筛选（基础版已有），
再加 **「从未被任何预设使用」** 筛选维度（预设索引已存在，只差按 uid 关联）。

### P-2 「装了两个包，其实是同一件衣服」——680 个跨包 uid / 1,161 份多余

**证据**（7,341 条目按 `uid.lower()` 归并为 5,908 键，多出 1,433 份）：

| 重复形态 | uid 键 | 多余条目 | 是否浪费 |
| --- | --- | --- | --- |
| 同包内，Female/Male 双登记 | 151 | 151 | 否（VaM 双性别支持所需） |
| 同包内，其他 | 19 | 19 | 视情况 |
| **跨包重复** | **680** | **1,161** | **是，可删整包** |

典型：`qingfeng:女祭司` 全套（`Belt1`/`Belt2`/`F`/`发簪` …）同时存在于
`abc tits.GokurakuJodo_Clothing1.1.var` 与 `qingfeng.Priestess_Costume.1.var`。
另 93 个 uid 键既跨包又双性别，`跨包多余` 已按「同包内多份不计」扣除。

**影响**：白占磁盘（这类包常数百 MB）。[INFERENCE] 同 uid 的两份副本在 VaM 内
如何解析未经取证，本文不据此下结论；但**即使 VaM 能正确处理，磁盘浪费是确定的**。

**VaMTidy 能做**：按 `uid.lower()` 分组查重，且必须**排除同包内的双性别对**（151 例），
否则会把正常的男女通用服饰误报为重复。**现有清理页按文件名查重，查不出这种
「包名不同、uid 相同」的情况**——这是服饰域独有的新能力。

### P-3 「这个包到底带了几件衣服？」——963 个多物品包

**证据**：963 个 VAR 含 ≥2 个 `.vam`；最多 103 件
（`cotyounoyume.ExpressionBlushingAndTears.37.var`），其后 87 / 85 / 75 / 70 件。

**用户视角**：列表一行是 `xxx.var`，看不出里面 103 件是什么。

**VaMTidy 能做**：包 → 物品展开，行内显示 `103 件服饰` 并可下钻。

### P-4 「一件衣服有十几个颜色，怎么选？」——12,711 个变体不可见

**证据**：715 个包含 `Custom/Clothing/**/*.vap`，共 12,711 个，平均 1.73 个/物品。
分布极不均：含变体的目录共 **1,732 个**，其中 **802 个（46%）有 ≥5 个变体**，
最多 **452** 个（`bill_prime.Ultimate_Layered_Makeup_Addon.5.var` 的
`tolborg/Layered Makeup Mask`）——这种目录下逐个变体列缩略图会直接卡死列表。

**用户视角**：要进游戏、开编辑器、逐个加载才知道差别。

**VaMTidy 能做**：变体树 + 变体缩略图（`.vap` 旁通常有同名 `.jpg`，无则回退物品缩略图）。

### P-5 「74% 的衣服没标签」

**证据**：7,341 个 `.vam` 中 5,439 个 `tags` 为 `""`。

**VaMTidy 能做**（三轨，用户标签优先）：
1. 目录名推断（`Office Lady Outfit` / `Christmas cap` 这类命名有信息量）；
2. `.vap` 变体名推断（`_BrightBlue` / `_Fabric_2` → 颜色/材质）；
3. 用户标签（已实现）——但需要**批量打标签**交互，5,915 件逐个打不现实。

### P-6 「哪些包在偷吃硬盘？」——976 个包占盘 75.7 GB

**证据**：976 个 VAR 含 ≥1 个 >20 MB 条目，这些条目**解压 114.3 GB / 压缩后 75.7 GB**
（占 207.0 GB 磁盘的 36%）。单张最大 PNG 解压 107.3 MB（`TIFA/Face.png`，
`Eros.Monika.1.var` 的 `Custom/Atom/Person/Textures/TIFA/Face.png`）；
`Eros.Monika.1.var` 整包 935 MB 中 PNG 888 MB、`.vab` 35 MB。

**注意区分两个口径**：`AddonPackages` 的 207.0 GB 是**磁盘占用**（zip 已压缩），
`114.3 GB` 是**解压后**的条目总大小——两者不能直接相比。PNG 已经压缩过，
再 zip 一次仅省 34%（114.3 → 75.7 GB），所以**体积是真实的，压缩建议收益有限**。

**VaMTidy 能做**：体积归因到条目级——「此包 888 MB，其中 3 张 PNG 占 300 MB」。
现有统计只到包级。

### P-7 「只有贴图的包算不算服饰？」——316 处覆盖包

见 §1.6。混在服饰列表里会造成噪声，且用户看不出它不是独立衣服。

### P-8 「预设引用的衣服我有没有？」——3 个缺失 uid

**证据**：68 个预设引用 500 个 internalId，3 个在库内找不到：
`Yep:Sock_L`、`Yep:Sock_R`、`AmineKunai:Amine Tears01`。

**VaMTidy 能做**：预设 → 服饰 uid 依赖图，缺失项标红（现有预设页只到包级）。

### P-9 「本地散装和包内的分不清」

**证据**：`Custom/Clothing` 有 16 个散装 `.vam`、0 个 `.vap`；`Custom` 下共 33 个 `.vam`。
它们与 VAR 内的 7,341 个物品是同一命名空间，但来源不同、备份策略不同。

**VaMTidy 能做**：来源徽章（`VAR` / `本地 Custom`）+ 本地散装单独盘点。

---

## 3. 服饰资源页设计

### 3.1 信息架构

```
服饰资源
├── 全部服饰            网格，按 .vam 条目（不是目录）
│   筛选：性别 / 作者 / 标签 / 使用状态 / 来源
│   搜索：名称 / uid / 作者 / 包名
├── 按包查看            补「包内物品数」并可展开
├── 变体浏览            12,711 个 .vap
├── 重复服饰            按 uid.lower() 分组
├── 材质替换            316 处覆盖包
└── 预设引用            68 个预设 → 500 个 uid
```

### 3.2 卡片字段

| 区域 | 内容 | 来源 |
| --- | --- | --- |
| 缩略图 | 包内 `*.jpg` | 中央目录（已实现） |
| 名称 | `displayName` → 空则目录名 | `.vam` |
| 作者 | `creatorName` → 空则作者目录 | `.vam` |
| 性别徽章 | `itemType` | `.vam` |
| 部件数 | `.vaj` `components.length` | `.vaj` |
| 变体数 | 同目录 `.vap` 数 | 中央目录 |
| 体积 | `.vab` + 贴图 | 中央目录 |
| 使用标记 | 被 N 个预设使用 / 从未使用 | 预设索引 |
| 重复标记 | 另有 N 份副本 | uid 分组 |
| 来源 | VAR 文件名 / 本地 Custom | 索引 |

### 3.3 重复服饰页

```
qingfeng:女祭司-腰带   (2 份, 跨包)
  ├ abc tits.GokurakuJodo_Clothing1.1.var   Custom/Clothing/Female/qingfeng/女祭司/Belt1.vam
  └ qingfeng.Priestess_Costume.1.var        Custom/Clothing/Female/qingfeng/女祭司/Belt1.vam
  [被 2 个预设使用]  [默认保留最新版本]
```

删除走既有 `fs.deleteFilesDetailed` + 路径守卫。VAR 是 zip，**不能删单条目**，
所以粒度只能是整包（见 Q2）。

### 3.4 变体浏览页

```
[缩略图] Amine Ahegao Face Mask            (3 个变体)
  ├ Print 01 [缩略图]  Custom/.../Amine Ahegao Face Mask_Print 01.vap
  ├ Print 02 [缩略图]
  └ Print 03 [缩略图]
```

**必须做虚拟滚动或分页**：1,732 个含变体的目录里 802 个 ≥5 个变体，最多 452 个。
缩略图按需加载（已有 `clothing.getThumbnail` 单张 ≤4 MB 的策略），
进页只拉首屏 N 张，滚动再取。

### 3.5 材质替换页

列出 316 处覆盖包，说明「不是独立衣服，是给某物品换贴图」，并提供按
`<作者>/<目录名>` 反查物品的跳转。193 个不同目录里可进一步按目录归并展示。

---

## 4. 其他功能建议（服饰之外，按价值排序）

### 4.1 体积归因（最高价值）

976 个包占盘 75.7 GB（解压 114.3 GB）。统计页加「体积分析」：
- 按条目类型：PNG 贴图 / `.vab` 网格 / `.vaj` 清单 / 其他；
- Top-N 最大单条目（第一 107.3 MB）；
- 「此包 888 MB 中 868 MB 是贴图」的可视化；
- 压缩建议（**只出数字不改文件**）：>20 MB 的 PNG 转 WebP 能省多少。
  注意 zip 已把 114.3 GB 压成 75.7 GB，PNG 再压空间有限；真正的大头是
  **重采样超大分辨率贴图**（107 MB 的 PNG 意味着边长远超 4K），这是重编码而非再压缩。

### 4.2 包内容速览

行内/悬停展开：`103 件服饰 · 12 个变体 · 2 个材质包 · 共 45 MB`。

### 4.3 预设 → 服饰依赖图

68 个预设 → 500 个 uid，3 个缺失标红。

### 4.4 未被需要的包

「无预设引用 + 无场景引用 + 无收藏」三条件，按体积排序优先显示大包
（alignment-plan A4 的细化）。

### 4.5 跨包重复的统一查重

清理页现状只按文件名。补两种：
- **按 uid**（服饰/头发，需读 `.vam`）；
- **按内容哈希**（已有 `library-scan` 的 sha256）。

### 4.6 本地散装盘点

区分 `VAR` 与 `本地 Custom`，后者单独统计与备份入口。

---

## 5. 实现顺序

| 阶段 | 内容 | 前置 | 价值 |
| --- | --- | --- | --- |
| C-1 | 读 `.vam`，索引到 uid + itemType（含 `uidKey`） | — | 解锁全部后续 |
| C-2 | `.vap` 变体索引 + 缩略图 | C-1 | 12,711 变体可见 |
| C-3 | 重复 uid 检测 + 页面（排除同包双性别） | C-1 | 680 键 / 1,161 份 |
| C-4 | 使用状态（预设引用计数） | C-1 + 预设索引 | 91.5% 未使用 |
| C-5 | 体积归因 | 中央目录（已有） | 75.7 GB 占盘可解释 |
| C-6 | 材质替换分类（含 58 个纯贴图包的回退路径） | C-1 | 316 处 + 58 包噪声 |
| C-7 | 预设 → 服饰依赖图 | C-1 + C-4 | 3 个缺失可定位 |

**C-1 是唯一硬前置**：不读 `.vam` 就没有 uid，去重、使用率、变体树全部做不了。
C-1 即 alignment-plan A7 的主体，实施时按其口径推进，本文不重复定义。

---

## 6. 需要你决策的点

| # | 问题 | 选项 |
| --- | --- | --- |
| Q1 | 12,711 个 `.vap` 是否全建索引？ | 全建（索引膨胀）/ 按需（点开物品再扫） |
| Q2 | 重复 uid 的处理粒度 | 只能整包删除（zip 限制）/ 导出"保留清单"让用户手动处理 |
| Q3 | 316 处材质替换包 | 单独分类 / 归到所属物品 / 隐藏 |
| Q4 | 体积压缩建议 | 只给数字 / 附命令模板（不自动执行） |

---

## 7. 实测数据速查

| 项 | 值 |
| --- | --- |
| `AddonPackages` | **207.0 GB**（文件系统实测；`_Meta` 记 197.1 GB 为分类未覆盖部分）；4,140 个 `.var`；585 个作者目录 + 4 个散装 |
| `_Meta/index.csv` | 3,764 行（漏 376 个包）；服装类 1,334 行 / 106.0 GB |
| 全库 `_Meta` 总量 | 197.1 GB（服装 106.0 / 资产 50.8 / 场景 10.9 / 变形 9.8 / 头发 6.7 / 外观 6.1 / 音效 5.3） |
| 含 `Custom/Clothing/` 的 VAR | 1,490（含 `.vam` 的 1,432） |
| `.vam` / `.vaj` / `.vab` / `.vap` | 7,341 / 7,341 / 7,342 / 12,711 |
| 性别 by `itemType` | Female 6,768 / Male 573 |
| 性别 by 路径 | Female 6,667 / Male 674（与上偏差 105） |
| distinct uid | 5,915（区分大小写）/ 5,908（不区分） |
| 重复多余条目 | 1,433（同包 170 / 跨包 1,161） |
| 有重复的 uid 键 | 850（跨包 680 / 仅同包 170） |
| 多物品包 | 963；最大 103 件 |
| 含变体的包 | 715；单目录最多 452 个变体 |
| 本地服装预设 | 68；引用 500 uid；缺失 3 |
| 使用率 | 8.5% |
| `tags` 空 | 5,439 / 7,341 = 74% |
| 纯贴图目录 | 316 处 / 193 个不同目录（全部无同包物品） |
| 整包无服饰 `.vam` | 58 个包 |
| >20 MB 条目的包 | 976；解压 114.3 GB / 占盘 75.7 GB |
| 最大单条目 / 最大包 | 107.3 MB / 935 MB |
| 本地散装 | `Custom/Clothing` 16 个 `.vam`、0 个 `.vap`；`Custom` 全树 33 个 `.vam` |
| 打不开的 VAR | 3 |
| `.vaj` 解析失败 | 84 个（分布在 22 个包，缺逗号的畸形 JSON；`.vam` 全部可解析） |

---

## 8. 复现命令

全部为只读扫描，`node-stream-zip` 已在依赖内。

```js
// 1) 基础计数：包数、含 Clothing 的包、条目数、性别
const StreamZip = require('node-stream-zip'), fs = require('fs');
(async () => {
  const dir = 'F:/VAM/AddonPackages', all = [];
  for (const c of fs.readdirSync(dir)) {
    const p = dir + '/' + c;
    if (!fs.statSync(p).isDirectory()) continue;
    for (const f of fs.readdirSync(p)) if (/\.var$/i.test(f)) all.push(p + '/' + f);
  }
  const t = { vam: 0, vaj: 0, vab: 0, vap: 0, female: 0, male: 0, pathMis: 0, tagsEmpty: 0,
              comp: 0, compMax: 0, vajBad: 0, fail: 0 };
  for (const file of all) {
    try {
      const zip = new StreamZip.async({ file }), n = Object.keys(await zip.entries());
      t.vam += n.filter(x => /^Custom\/Clothing\/.*\.vam$/i.test(x)).length;
      t.vaj += n.filter(x => /^Custom\/Clothing\/.*\.vaj$/i.test(x)).length;
      t.vab += n.filter(x => /^Custom\/Clothing\/.*\.vab$/i.test(x)).length;
      t.vap += n.filter(x => /^Custom\/Clothing\/.*\.vap$/i.test(x)).length;
      for (const e of n.filter(x => /^Custom\/Clothing\/.*\.vaj$/i.test(x))) {
        try {
          const c = (JSON.parse((await zip.entryData(e)).toString('utf8').replace(/^\uFEFF/, '')).components || []).length;
          t.comp += c; if (c > t.compMax) t.compMax = c;
        } catch { t.vajBad++; }
      }
      for (const e of n.filter(x => /^Custom\/Clothing\/.*\.vam$/i.test(x))) {
        const j = JSON.parse((await zip.entryData(e)).toString('utf8').replace(/^\uFEFF/, ''));
        if (j.itemType === 'ClothingFemale') t.female++; else if (j.itemType === 'ClothingMale') t.male++;
        const byPath = /Female\//i.test(e) ? 'ClothingFemale' : 'ClothingMale';
        if (byPath !== j.itemType) t.pathMis++;
        if (!j.tags) t.tagsEmpty++;
      }
      await zip.close();
    } catch { t.fail++; }
  }
  // 预期 { vam:7341, vaj:7341, vab:7342, vap:12711, female:6768, male:573,
  //        pathMis:105, tagsEmpty:5439, comp:29040, compMax:15, vajBad:84, fail:3 }
  // comp 29040 / 可解析 7257 ≈ 平均 4.0 个 component，最多 15 个
  console.log(t);
})();
```

```py
# 2) 预设 -> uid 使用率与缺失
import json, glob
used = set()
for p in glob.glob('F:/VAM/Custom/Atom/Person/Clothing/*.vap'):
    d = json.load(open(p, encoding='utf-8'))
    for s in d.get('storables', []):
        for c in s.get('clothing', []):
            if c.get('internalId'):
                used.add(c['internalId'])
print(len(used))  # 500
```

```js
// 3) 重复分析：按 uid.lower() 归并，区分「同包内」与「跨包」
const StreamZip = require('node-stream-zip'), fs = require('fs');
(async () => {
  const dir = 'F:/VAM/AddonPackages', all = [];
  for (const c of fs.readdirSync(dir)) {
    const p = dir + '/' + c;
    if (!fs.statSync(p).isDirectory()) continue;
    for (const f of fs.readdirSync(p)) if (/\.var$/i.test(f)) all.push(p + '/' + f);
  }
  const byUid = new Map(); let total = 0;
  for (const file of all) {
    try {
      const zip = new StreamZip.async({ file }), n = Object.keys(await zip.entries());
      for (const e of n.filter(x => /^Custom\/Clothing\/.*\.vaj$/i.test(x))) {
        try {
          const c = (JSON.parse((await zip.entryData(e)).toString('utf8').replace(/^\uFEFF/, '')).components || []).length;
          t.comp += c; if (c > t.compMax) t.compMax = c;
        } catch { t.vajBad++; }
      }
      for (const e of n.filter(x => /^Custom\/Clothing\/.*\.vam$/i.test(x))) {
        const j = JSON.parse((await zip.entryData(e)).toString('utf8').replace(/^\uFEFF/, ''));
        if (!j.uid) continue;
        total++;
        const k = j.uid.toLowerCase(), a = byUid.get(k) || [];
        a.push({ pkg: file.split(/[\\/]/).pop(), type: j.itemType });
        byUid.set(k, a);
      }
      await zip.close();
    } catch {}
  }
  // 预期：totalItems 7341 / distinctKeys 5908 / intraUids 170 / crossUids 680 / crossExtra 1161
  let intraUids = 0, intraExtra = 0, crossUids = 0, crossExtra = 0;
  for (const [, v] of byUid) {
    const pkgs = new Set(v.map(x => x.pkg));
    if (pkgs.size === 1) { if (v.length > 1) { intraUids++; intraExtra += v.length - 1; } }
    else {
      crossUids++;
      const per = {}; for (const x of v) per[x.pkg] = (per[x.pkg] || 0) + 1;
      crossExtra += v.length - Math.max(...Object.values(per));
    }
  }
  console.log({ totalItems: total, distinctKeys: byUid.size, extraTotal: total - byUid.size,
    intraUids, intraExtra, crossUids, crossExtra });
})();
```

```py
# 4) _Meta 分类归因（注意 utf-8-sig）
import csv
from collections import defaultdict
rows = list(csv.DictReader(open('F:/VAM/_Meta/index.csv', encoding='utf-8-sig')))
by = defaultdict(float)
for r in rows:
    by[r['type_guess']] += float(r['size_MB'] or 0)
print({k: round(v / 1024, 1) for k, v in sorted(by.items(), key=lambda kv: -kv[1])})
```

---

## 9. 与既有文档的关系

- **alignment-plan A7** 定义「做不做、什么时候做、多大力气」；本文定义「数据结构长什么样、
  页面显示什么、按什么优先级」。
- **capability-design §6** 是索引构建的实现规则（分页、缓存、标签写入）；本文的
  `uidKey` / `itemType` 性别判定 / `texturePack` 分类是对它的**输入补充**。
- **D-25** 记录粒度从「目录」升级为「一份 `.vam` 一条」（无 `.vam` 的目录回退），
  并保留「跨包同 uid 只检测不合并」的差异（C-3、D-33）；缓存通道的简化见 D-34。
- 本文的实测数字可被 `packages/contracts/tests/` 或未来的 parity 测试断言守护。

---

## 9. C-3…C-7 实施记录（2026-12-01）

数据入口为 `clothing.getInsights`（一次聚合，契约 180 → 181），页面入口是服饰页新增的
「重复服饰 / 预设引用 / 材质替换 / 体积归因」四个标签。

| 阶段 | 实际行为 | 关键位置 |
| --- | --- | --- |
| C-3 | 按 `uidKey` 分组；同包双性别组只计数不进入可处理列表；跨包组展示每份副本、包数、体积、预设引用数。删除粒度为整包，Q2 未决，本轮**只检测不删除** | `services/clothing/insights.ts` |
| C-4 | 扫 `Custom/Atom/Person/Clothing/**/*.vap` 的 geometry 引用；`enabled=true` 才计入使用；卡片/表格显示「被 N 个预设使用 / 从未使用」，并可按 used/unused 过滤 | `services/clothing/index.ts`、`custom.ts` |
| C-5 | 索引构建时给每个条目估算 `sizeBytes`；归因页按贴图/`.vab`/`.vaj`/`.vap`/其他汇总，列最大包与最大单条目（只读） | `services/clothing/index.ts`、`insights.ts` |
| C-6 | 无 `.vam`/`.vaj` 的目录标 `textureOnly`，不计入服饰总数；混合包中的覆盖目录也保留；按 `<作者>/<目录名>` 跨包匹配并支持跳转同名搜索 | `services/clothing/index.ts`、`insights.ts` |
| C-7 | 预设根对象 `storables`（不是场景的 `atoms`）单独解析；图列出每个预设的引用、库内存在/缺失/关闭；缺失只统计启用项 | `custom.ts`、`insights.ts` |

**实测对拍**：本机 `F:/VAM/Custom/Atom/Person/Clothing` 共 **68** 个 `.vap`，
enabled 引用去重 **500** 个 internalId，与 §0 的 68 / 500 一致。

**索引版本**：`ClothingIndexService` schema 从 1 升到 2（新增 `sizeBytes` /
`textureOnly`），旧索引视为过期，进入服饰页会重新提示索引；用户标签按原键保留。

**C-2 补充（2026-12-01）**：`listVariantEntries` 按 `.vap` 主干配对同级图片
（实测 `..._Black.vap` ↔ `..._Black.jpg`）；索引 schema 3 持久化 `thumbnailPath`。
新增 `clothing.getVariants`（契约 181 → 182）与「变体浏览」标签：24/页
（索引上限从旧版 200 提到 500，覆盖实测 452），
优先变体图、无图回退物品缩略图。实测本机 68 个预设的 500 个引用与 452 变体
目录均按同名主干配对，不共用目录首图。

**验证**：`clothing-insights.test.ts`（6）、`clothing-index.test.ts`（16）、
`clothing-prefs.test.ts`（4）、`packages/vam-formats/tests/clothing.test.ts`（19）；
`clothing-index.spec.ts` E2E（真实 Electron：3 个 VAR + 1 个预设 →
重复组/预设引用/材质替换/体积归因/变体缩略图 + P8 `.prefs` 旁车链路）。

## 10. 后续落地（2026-12-02）

| 设计项 | 状态 | 落点 |
| --- | --- | --- |
| §4.2 包内容速览 | **已实现** | `clothing.getCachePage` 随分页返回 `varSummaries`（`ClothingVarSummary`：件数/变体/材质/体积，只算当前页的包）；「按Var查看」组头渲染成 `1 件服饰 · 2 个变体 · 1 个材质包 · 45 MB` |
| §4.6 本地散装盘点 | **已实现** | `clothing.parseCustom` → `ClothingLooseModal`：列清单、逐目录实测体积、按 `.vam` 同名主干配对缩略图、`invalid` 如实展示；来源徽章「本地」；只读，不提供搬运 |
| O-6 卡片悬停浮层 | **已实现** | `ClothingCard.vue`（NPopover，240ms）：名称 / 创建者 / itemType / uid / 标签 / 使用率 / 变体数 / 体积 |

**刻意不做的**：

- 散装服饰一键搬进 `AddonPackages`：散装路径会被场景与预设的 `id` 字段引用，
  搬动会让已有引用失配；盘点页只读并给「打开目录」。
- 重复 uid 的整包删除（Q2 仍待决策）：C-3 保持只检测。

**验证**：`clothing-index.test.ts`（18 条，含 `varSummaries` 两条）、
`clothing-prefs.test.ts`（6 条，含散装 `source`/体积/缩略图与 `invalid` 两条）、
E2E `clothing-index.spec.ts` 新增 O-6 悬停、散装盘点、§4.2 速览三条（13 条全绿）。
