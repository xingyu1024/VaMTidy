# vambox 1.2.2 付费功能与授权机制取证

> 性质：**只读取证记录**。目的是搞清原版「哪些功能要付费、怎么判定付费」，
> 供本仓决定「哪些只做外观、哪些要自己实现」。**不用于复刻授权体系**。
>
> 取证母体：`F:/vambox-v1.2.2/resources/app.asar`
> （version = 1.2.2，152,380,631 B，应用层 102 个文件，其中 `dist/` 99 个）
> 反混淆产物解包于仓外：`F:/vambox-v1.2.2/.vambox-probe/extracted122`
>
> 相关通道共 47 条（`c:a*` 8 + `c:b*` 7 + `c:g*` 7 + `c:p*` 10 + `c:c*` 15），
> 主进程 `ipcMain.handle` 总数 182 条，本次未新增或改动任何通道。
>
> 取证日期：2026-11-22。方法：asar 解包 + 静态检索 + 本地 `config.json` 只读比对
> （未输出 token 与签名正文，`device_id` 仅留前 8 位）。

---

## 0. 合规边界（先读这段）

本仓 **不实现** 下列任何一项，也不应据本文去实现：

| 不做 | 原因 |
| --- | --- |
| 复制 `PUBLIC_KEY_PEM` / `BOOTSTRAP_VERIFY_PUBLIC_KEYS` / `CAPSULE_VERIFY_PUBLIC_KEYS` 常量 | 属原版授权体系的核心材料，AGENTS.md「合规边界」明令不复制 |
| 移植 Ed25519 验签 + X25519+AES-GCM 胶囊解密链路 | 那是付费能力的下发与保护机制本身 |
| 连接 `vambox.top` / `159.75.111.154` 或任何镜像服务端 | 不连原版私有服务端 |
| 实现 `enforcement: self_destruct` 之类的破坏性动作 | 服务端可令客户端删除自身 `app.asar`，属不可复刻的危险设计 |
| 用 `node-machine-id` 做设备指纹授权 | 已在 D-06 中排除，本仓不引入 |

本文记录这些机制，**只作事实陈述与差异说明**，让本仓知道自己「少了什么、
为什么少、少了以后 UI 该说什么」。功能等价通过自主实现达成，
授权等价**不在目标内**（见 `docs/parity/deviations.md` D-03 / D-09）。

---

## 1. 一句话结论

原版把功能分层售卖：**3 个工作台整页会员制** + **5 类高级能力按次向服务端
换算法胶囊**。判定不是单一开关，而是四层叠加：

```
① 本地许可证（离线也认）    Ed25519 签名 + 设备指纹 + 可信时钟 + 7 天宽限
② 启动清单（云端为准）      /client/bootstrap 下发菜单白名单 + 能力集
③ 页面租约（短期，按页）    /capabilities/{page}/manifest 下发功能项清单
④ 能力胶囊（按次，加密）    /capabilities/{cap}/capsule 下发 WASM 算法本体
```

四层里任何一层不通过，对应功能就被拦住；拦住时 UI 统一弹「赞助浮层」，
而不是报错。

**但第四层保护的是「实现」而不是「知识」**：胶囊里装的是 WASM 版的
文本解析/集合运算/索引构建，客户端明文保留了完整的输入输出契约，
足以独立写出等价实现（§4.5）。其中预设依赖解析甚至连原版都留了
免费的本地实现（§4.6）。

---

## 2. 付费功能清单

### 2.1 整页会员制（3 个页面）

| 页面 | route key | 页面 ID | 必须包含的功能标识 | 无权限时文案 |
| --- | --- | --- | --- | --- |
| 游戏预设 | `preset` | `preset-member` | `member-workbench` | 登录账号并完成赞助后，即可使用游戏预设工作台。 |
| 数据统计 | `dataStatistics` | `statistics-member` | `member-dashboard` | 登录账号并完成赞助后，即可使用数据统计工作台。 |
| 服饰资源 | `clothing` | `clothing` | `member-workbench` | 登录账号并完成赞助后，即可使用服饰资源工作台。 |

三页各自还有功能项白名单（清单里出现白名单外的标识即判为篡改）：

```
preset-member      : member-workbench, batch-select, missing-filter,
                     export, delete, dependency-resolve
statistics-member  : member-dashboard, overview, resources, annotations, trends
clothing           : member-workbench, all-clothing, by-var,
                     tag-editing, thumbnail-read
```

> 注意 `preset` 页标识是 `preset-member`，但 `c:p*` 里对预设工作区的
> 租约检查函数叫 `requirePresetWorkspaceLease`，两者不要混。

### 2.2 按次付费能力（5 类，走胶囊）

| 能力 | 通道 | 胶囊版本 | HKDF info 字面量 | 落在哪个页面 |
| --- | --- | --- | --- | --- |
| 自动选择（重复包去重） | `c:p1` | `auto-select-v1` | `vambox-auto-select-capsule-v1` | 清理工具 `sweep` |
| VAR 内容差异对比 | `c:p2` `c:p3` | `var-diff-v1` | `vambox-var-diff-capsule-v1` | 清理工具 `sweep` |
| 变形（Morph）分析 | `c:p4`–`c:p7` | `morph-analysis-v1` / `-v2` | `vambox-morph-analysis-capsule-v1/2` | 清理工具 `sweep` |
| 预设依赖解析 | `c:p8`–`c:p10` | `preset-deps-v1` | `vambox-preset-deps-capsule-v1` | 预设页 / 下载页 |
| 服饰索引构建 | `c:c11`（含 `c:c1`–`c:c15`） | `clothing-index-v1` | `vambox-clothing-index-capsule-v1` | 服饰页 |

这 5 类之所以不能本地算：**算法本体不在安装包里**，而是服务端加密下发
（见 §4.3），落地为 WASM 字节，用完即 `wipeBuffer` 清零。

### 2.3 页面内局部付费点

| 页面 | 付费动作 | 免费侧表现 |
| --- | --- | --- |
| 清理工具 `sweep` | 开始自动选择、对比差异、变形分析、按依赖关系清理 | 普通扫描/删除可用 |
| 下载管理 `download` | 依赖解析、缺失依赖导出与批量补依赖导入 | 常规下载可用 |
| 预设 `preset` | 完整工作台（批量选择、缺失筛选、导出、删除、依赖解析） | 「仅看缺失依赖」等入口触发拦截 |
| 数据统计 `dataStatistics` | 整页；含概览、资源、标注、趋势四块 | 仅显示「数据统计演示」占位 |
| 服饰 `clothing` | 整页；含全部服饰、按 VAR 分组、标签编辑、缩略图读取 | 「了解赞助」引导 |
| VAR 文件浏览 `VarFilesExplorer` | 选中后的会员动作 | 浏览本身可用 |
| 预设依赖扫描 `usePresetDepsScan` | 扫描与解析入口 | — |
| 侧边栏菜单项 | 未授权 route 直接不渲染 | 见 §5 |

### 2.4 免费侧基线

- 启动、库根管理、目录浏览、VAR 解析与缩略图、文件监听、软链、主题/语言、
  公告、轮播、更新检查、作者列表 —— 均不经过任何 gate。
- 菜单渲染规则是**白名单**：`authorizedRouteIds` 为空时 `canIncludeMenuEntry`
  返回 `false`，即拿不到清单就不显示业务菜单。

---

## 3. 授权数据长什么样

### 3.1 本地许可证（`s:c1`）

```jsonc
{
  "payload": {
    "v": 1,
    "kid": "k1",
    "user_id": "…",
    "username": "…",
    "membership_start": 1794902043000,   // ms
    "membership_end":   1797494043000,   // ms，付费判定的主依据
    "device_id": "……32 hex",             // sha256(machine-id) 前 32 位
    "create_time": 1794901888000,
    "issued_at": 1795352740694,
    "lease_expires_at": 1795957540694    // 租约到期，配合 7 天宽限
  },
  "signature": "<base64url, 86 字符>"    // 对上面 payload 规范化 JSON 的 Ed25519 签名
}
```

验签要点（`verifyLicense`）：

1. 对固定字段序 `v,kid,user_id,username,membership_start,membership_end,
   device_id,create_time,issued_at,lease_expires_at` 做 `JSON.stringify`，
   缺失字段补 `null`——即**字段顺序与 null 都参与签名**。
2. `crypto.verify(null, canonical, PUBLIC_KEY_PEM, sig)`（Ed25519，`null` 算法）。
3. `payload.device_id === sha256(machineId).slice(0,32)`，不然 `device-mismatch`。
4. `trustedNow() > lease_expires_at + 7天` 则 `lease-expired`。

### 3.2 可信时钟（`s:t1`）

`trustedNow()` 取 `max(系统时间, 存储的高水位)`：若系统时间比高水位早 5 分钟
以上，直接采用高水位；否则推进高水位。作用是把系统时钟往回拨不能延长会员。
`clearLicenseLocal()` 会同时删掉高水位，所以清凭据 = 重新联网验证。

### 3.3 会话 token（`userToken`）

普通 JWT，只从 payload 读 `exp` 判定过期；剩余不足 **7 天**即
`shouldRefresh = true`。到期或 401 时广播 `c:a8` 事件让渲染层登出。

### 3.5 支付后的「生效确认」轮询

渲染层不是「下单成功即当会员」，而是拿到订单/兑换结果后回到同步流程：

```
runMembershipSyncAfterActivation(state, {
  previousMembershipEnd,   // 支付前的 membership_end
  attempts, intervalMs, maxMs, backoffFactor, maxIntervalMs, now
})
  → 逐次重试（指数退避，总耗时受 maxMs 限制）
  → 每次成功后用 isMembershipAdvanced(新 end, 旧 end) 判定
  → 只有新 end > 旧 end 才返回 status = 'advanced'
  → 否则累计为 'stale' 继续重试
```

`isMembershipAdvanced` 的定义就是「仍在有效期 **且** 到期时间比之前更晚」。
失败原因分 `auth`（登录过期）/ `network`（同步失败）/ `stale`（后端还没刷新），
对应三套不同用户文案（「但状态同步失败…」「…请稍后查看」等）。
这也解释了为什么界面会显示「同步赞助状态…」而不是立刻「已解锁」。

### 3.4 其它授权相关键

| 键 | 内容 |
| --- | --- |
| `s:d1` | machine-id 读取失败时的兜底随机 UUID |
| `s:n1` | 线路选择（`lineA` / `lineB`） |
| `s:a1` | `app.asar` 全量 SHA-256 缓存（size+mtime+buildId），供自检复用 |

旧版键名有迁移逻辑：`licenseBlob` → `s:c1`、`fallback_device_id` → `s:d1`、
`time_highwater` → `s:t1`、`net-line:select` → `s:n1`，读到旧键会搬迁并删除。

---

## 4. 四层判定链路

### 4.1 第一层：本地许可证

`readLocalEntitlementState()` = 凭据存在 **且** `membership_end > trustedNow()`。
`assertMember()`（预设依赖、`c:p8`）与 `getMembershipStatus`（`c:a1`）只看这一层，
所以**断网 7 天内仍可判定为会员**。

### 4.2 第二层：启动清单 `/client/bootstrap`

请求带 `requestId`/`nonce`/`deviceId`/`clientVersion`/`buildId`/`protocolEpoch`
和自检结果（见 §6）。响应是签名清单，字段同样参与规范化签名：

```
v, kid, status, policyEpoch, manifestVersion, routeIds, capabilities,
capabilitySetHash, clientVersion, buildId, protocolEpoch, deviceId,
requestId, nonce, issuedAt, expiresAt, updateUrl, bootstrapTicket, enforcement
```

- `status = allowed` 才 `setBootstrapPolicy`，并且必须带 `bootstrapTicket`
  （后续换胶囊/页面清单都要带这个 header `X-Bootstrap-Ticket`）。
- `status = disabled` → 客户端判「已无法继续使用」（`VB-R01`）。
- `setBootstrapPolicy` 收到非 allowed **会连带清空**三个页面租约 + 服饰索引
  + 服饰缓存（`clearDependentPagePolicies`）。
- 线路 A/B 自动 failover，只在传输层失败（超时/5xx）时切线路；
  验签失败或 security 类失败**不切线路**，直接判安全失败。

### 4.3 第三层：页面租约

三个页面各调一次 `/capabilities/{page}/manifest`，请求字段与清单字段见 §2.1，
校验顺序是：`requestId → nonce → deviceId → clientVersion → buildId →
protocolEpoch → expiresAt → pageId → features 非空 → features 全在白名单 →
必含指定功能标识 → userId → capabilitySetHash → kid 已知 → Ed25519 签名`。

`capabilitySetHash` 必须与 bootstrap 清单里的一致，否则视为能力集被改。
拿到后缓存在内存，`isXxxPagePolicyFresh()` 只判断「未过期 + 必含功能标识」。

主进程侧对此的封口方式：

- 预设：`requirePresetWorkspaceLease()`（`preset:get-base64`、`delete-preset`、
  `copy-preset`、`copy-presets-packages`、`copy-files-dialog`）
- 服饰：`requireClothingWorkspaceLease()`（`c:c1`–`c:c15` 除缓存读写外的全部）

### 4.4 第四层：能力胶囊（最值得注意的一层）

```
客户端                                       服务端
  │ 生成 X25519 临时密钥对                      │
  │ POST /capabilities/<cap>/capsule            │
  │   { requestId, inputHash, mode, maxOps,     │
  │     clientPublicKey, deviceId, buildId,     │
  │     protocolEpoch, bootstrapTicket }        │
  │ ──────────────────────────────────────────► │
  │ ◄── envelope（Ed25519 签名）                 │
  │     { …, serverPublicKey, nonce,            │
  │       ciphertext, ciphertextHash, signature}│
```

解密流程（`openCapsule`）：

1. 逐字段比对本地请求（`requestId`/`inputHash`/`mode`/`maxOps`/`deviceId`/
   `clientVersion`/`buildId`/`protocolEpoch`），任一不符即拒。
2. `sha256(ciphertext) === ciphertextHash`。
3. 用胶囊公钥验 `canonicalEnvelopeFields` 的 Ed25519 签名。
4. `X25519(clientPriv, serverPub)` → `HKDF-SHA256(salt=空, info=按能力区分)` → 32B key。
5. `AES-256-GCM` 解密，最后 16 字节是 auth tag。

拿到的是 **WASM 模块**，随即实例化执行；会话到期或清凭据时把字节
`s.fill(0)` 抹掉（`wipeBuffer` / `clearClothingIndexCapsule`）。

> 结论：这 5 类能力**无法离线取得原版实现**，也无法只靠改前端解锁。
> 但「不能取得原版实现」不等于「不能自己做」——**客户端明文里保留了
> 完整的输入/输出契约，足以独立实现等价逻辑**，详见 §4.5。

### 4.5 胶囊里到底是什么算法（依据 ABI 反推）

先给方法边界：以下结论全部来自**客户端明文中的编解码代码与常量**
（magic、版本号、记录布局、字段顺序、上限），**没有**读取、dump 或反编译
任何解密后的 WASM，也不查进程内存。这是「读契约」，不是「拆保护」。

#### 4.5.1 预设依赖解析 `preset-deps-v1`

```
输入  12B 头 (magic=827343952, abi=1, len) + UTF-8 的「预设文件内容」
输出  12B 头 (magic, abi, count) + count × 8B (strOffset, strLen) + 字符串池
导出  wasm.exports.extract(ptrIn, lenIn, ptrOut, capOut) -> 写出字节数（负数为错误码）
```

被 `runExtract` 传进去的是 `PresetDepsCapsuleSession.extract(targetPath, content)`
的 `content`——即**预设 JSON 文本本身**。输出是「依赖包名字符串列表」。
所以这一项做的是**从 JSON/JSON-ish 文本里抽 VAR 包名（含版本）**。
算不上机密算法，规则量级约几十行。

#### 4.5.2 自动选择 `auto-select-v1`

```
输入  20B 头 (magic=827539780, abi=1, includeConflict, sizePreference, groupCount)
      + groupCount × 8B (type, _, _, _, itemCount)
      + 每项 48B：sha256(filepath) 32B | fileSize u64 | saveMatched u8 |
                  _ | deletePriority u16 | pathSortRank u32
输出  12B 头 + count × 32B（每项是 itemId，即 filepath 的 sha256）
导出  wasm.exports.select(ptrIn, lenIn, ptrOut, capOut)
```

传入的 5 个信号已经把策略空间框死了：删目录优先级（越小越先删）、
是否命中保存目录、`sizePreference ∈ {none, largest, smallest}`、
路径字典序 rank、以及 `includeConflict` 是否处理同名冲突组。
**这是带权重的组内择优，不是密码学问题**。

#### 4.5.3 VAR 差异对比 `var-diff-v1`

```
输入  16B 头 (magic=826688598, abi=1, countA, countB)
      + (countA+countB) × 40B：sha256(path) 32B | size u32 | crc u32
输出  24B 头 (magic, abi, unchanged, addedN, removedN, modifiedN)
      + 每条 52B：status u8 | _ | sha256(path) | sizeA | sizeB | crcA | crcB
导出  wasm.exports.diff(ptrIn, lenIn, ptrOut, capOut)
状态  1=added, 2=removed, 3=modified
```

两侧条目**只有 path/size/crc**，没有内容。所以等价实现就是：
按 path 哈希建表 → 一侧缺 = added/removed → 两侧都在且 `size` 或 `crc` 不同 = modified。
属于纯集合运算，百行以内可写完并有确定答案。

#### 4.5.4 变形分析 `morph-analysis-v1/v2`

```
输入  16B 头 (magic=826364493, abi=2, entryCount, metaLen)
      + entryCount × 16B (nameOffset, nameLen, size, _)
      + 条目名池 + meta.json 文本
分析输出 16B：morphCount u32 | preloadMorphs u8 | isMorphOnly u8 | ok
明细输出 12B 头 + 每条 24B：relPath / name 的偏移长度、gender(1=F,2=M)、size
导出  wasm.exports.analyze(…) 与 wasm.exports.list(…)
```

注意输入里**只有中央目录的条目名和 `meta.json` 文本**，没有 `.vmi`/`.vmb` 的
二进制内容。所以它做的是「按文件内路径命名约定 + meta 字段推断变形特征」，
`preloadMorphs`/`isMorphOnly` 是布尔判定。VaM 的 VAR 有公开约定
（`Custom/Atom/Person/Morphs/**`、`.vmi` 与 `.vmb` 成对、`meta.json` 的
`preloadMorphs`），可据此自研，但**与原版判定逐字节一致需要大量样本对拍**。

#### 4.5.5 服饰索引 `clothing-index-v1`

```
输入  20B 头 (magic=826887235, abi=1, entryCount, vamCount, entryPoolLen)
      + entryCount × 8B (offset, len)          ← ZIP 条目路径
      + vamCount  × 12B (entryIndex, offset, len) ← .vam 文本内容
      + 路径池 + .vam 文本池
输出  24B 头 (magic, abi, vamOutCount, variantCount, variantTableOffset)
      + 每条 80B：vam 路径/name/uid/displayName/creatorName/tags 的偏移长度、
                   vaj/vab/jpg 的偏移长度、gender u8、variantCount u16、variantStart u16
      + 变体 24B：name 偏移长度、vapFilePath 偏移长度、thumbnailPath 偏移长度
导出  wasm.exports.index(ptrIn, lenIn, ptrOut, capOut)
```

输入是**条目路径清单 + 每个 `.vam` 的 JSON 文本**；输出是结构化的
`{ vamFilePath, name, uid, displayName, creatorName, tags, gender, files{vam,vaj,vab,jpg}, variants[] }`。
所以这一项是「解析 `.vam` JSON、按 UID/名字聚合、把变体挂到主项」的**索引构建**，
不是加密算法。难点在边界情况的兼容性（uid 缺失、变体指向、缩略图回退），
不在算法本身。

#### 4.5.6 小结表

| 能力 | WASM 实际职责 | 自研难度 | 判断依据 |
| --- | --- | --- | --- |
| 预设依赖解析 | 从文本抽 VAR 包名 | **低** | 原版另有一份明文实现（见 §4.6） |
| VAR 差异对比 | 两侧条目集合 diff | **低** | 输入仅 path/size/crc |
| 自动选择 | 组内按权重择优 | 低–中 | 5 个信号已定死策略空间 |
| 变形分析 | 按路径约定+meta 推断 | 中 | 需样本对拍才能对齐边界 |
| 服饰索引 | `.vam` JSON 聚合索引 | 中 | 结构已知，兼容性靠样本 |

### 4.6 关键发现：原版自己保留了免费实现

预设依赖这一项**根本不需要胶囊**。主进程里存在三条并列路径
（`PackageUtil.getDependencies`，按 `dependencyScanMode` 分流）：

| 模式 | 行为 | 是否用胶囊 |
| --- | --- | --- |
| `full` | `parseDependenciesPrecise`：逐个解包并全文扫描 | **否** |
| `fallback`（默认） | meta.json 有效 → `parseDependencies` 正则；否则走 precise | **否** |
| `off` | 只用 meta.json 正则，没有就返回 `[]` | **否** |

两种实现在明文里完整可读：

```js
// parseDependencies：从 meta.json 文本里正则捞包名
const idx = text.indexOf('"dependencies"');
const seg = idx !== -1 ? text.substring(idx) : text;
const m = seg.match(/[^"\r\n/]+?\.[^"\r\n/]+?\.(\d+|latest|min\d+)/g);
// 再过滤掉「整段都是数字」的伪匹配

// parseDependenciesPrecise：解包后扫描 meta.json 的 dependencies 段，
// 以及所有 .json/.vap/.vaj/.clothingplugins 条目（每批 10 个并发），
// 用 extractVarNamesFromJsonText 的 /"name.version:N/self:/:true|:false/ 规则过滤，
// 最后 dropRedundantVersions 去重、排除自身包名、按 localeCompare 排序
```

也就是说：**「预设依赖解析」在原版是免费功能**，`c:p8`–`c:p10` 的胶囊只是
「云端版解析器」（大概率更准、能处理非常规写法），不是唯一实现。
设置页把它做成三个选项（`off` / `full` / `fallback`，键名
`dependencyScanMode`，旧键 `preciseDependenciesMode`），改模式还会提示
「清空旧数据库并重新扫描」。

这个发现直接改变了本仓的实现策略：

- 预设依赖：**照抄语义、自己写**，不需要任何胶囊等价物（AGENTS.md
  已把它列为「预设依赖解析」待实现项）。
- 另外四项没有发现类似的明文等价实现，需要自研 + 样本对拍。

---

## 5. 渲染层怎么表现「没付费」

1. **菜单**：`generateTopMenuOptions(t, { authorizedRouteIds })` 过滤
   `canIncludeMenuEntry`。清单为空 → 所有业务菜单消失。
   `HIDDEN_MENU_ITEMS = []`，没有额外隐藏项。
2. **菜单锁角标**：`SponsorMenuLockIcon` 组件（样式类含 `menu-loc…`，
   内部嵌套一个 13px 的小图标）用于在菜单项旁标「锁」。
   `MemberIcon-CzkBAE45.js` 里锁图标显隐来自
   `computed(() => !store.getMembershipStatus())`——注意是**取反**，
   即取不到会员状态时显示锁。不要按「返回 true = 会员」理解。
3. **页面级拦截**：`useMembership()` 只返回两样东西：

   ```js
   { isMember, denyMembership }
   // denyMembership: 若未付费 → bus.emit('support-overlay-…') 并返回 true
   //                   已付费 → 返回 false
   ```

   调用方一律写成 `if (await denyMembership()) return;`，
   即**先拦后做**，不是做完再提示。
4. **事件总线**：`mitt` 上的 `support-overlay-click` / `support-overlay-close`
   驱动赞助浮层；浮层里有「查看赞助定价 / 立即购买 / 领取兑换 / 同步赞助状态」。
5. **store 侧状态**：`isMemberCached`、`membershipServerSyncedAt`、
   `sessionCheckedAt`、`authorizedRouteIds`、`bootstrapGateMessage`、
   `bootstrapUpdateUrl`。会员复查有 **60 秒节流**（`RECHECK_THROTTLE_MS = 6e4`）。
6. **降级文案**：数据统计页在无权时显示「当前为数据统计演示…加载真实统计」，
   服饰页给「了解赞助」链接，而不是硬报错。

---

## 6. 反篡改与强制措施（仅记录，不复刻）

| 机制 | 做法 | 备注 |
| --- | --- | --- |
| asar 自检 | 对 `app.asar` 做全量 SHA-256，另按 `sha256(requestId:nonce)` 派生 4 个 1MB 分块哈希 | 全量结果按 `size+mtime+buildId` 缓存到 `s:a1`，命中则只重算分块 |
| 运行路径信号 | `resourcesPath` 是否为 `fallback`、`appPath` 是否偏离 `app.asar`、是否在 `vamboxdevadaptive/cache/` | 随自检结果上报 |
| 行为信号 | `membership_end` 超过「现在 + 5 年」→ `membershipFarFuture` | 明显是识别伪造的远期会员 |
| 服务端强制 | bootstrap 清单可带 `enforcement`：`lockout` 清本地凭据；`self_destruct` 额外调度**删除 `app.asar`** | Windows 下用 `cmd` 循环等进程退出后 `del`；非打包环境跳过 |
| 错误信息脱敏 | `SENSITIVE_AUTH_PATTERN` 命中「签名/胶囊/清单/nonce/deviceId…」时统一改写成 `VB-S01` | 避免把校验细节暴露给用户 |

> `self_destruct` 是**让客户端自毁**的设计。本仓不实现，未来也不应实现：
> 一旦误判就是用户数据/安装被毁，且无法回滚。

---

## 7. 错误码与文案

| kind | code | 文案 |
| --- | --- | --- |
| network | `VB-N01` | 无法完成网络验证，请检查网络或切换线路后重试 |
| auth | `VB-A01` | 登录状态无效，请重新登录后再试 |
| membership | `VB-M01` | 当前账号没有可用的赞助权限 |
| security | `VB-S01` | 安全验证未通过，请稍后重试或联系支持 |
| rejected | `VB-R01` | 当前 VaM Box 客户端已无法继续使用 |
| rate_limit | `VB-L01` | 请求过于频繁，请稍后再试 |

分类函数 `classifyForbiddenMessage`：命中「版本/协议/build/客户端未获准」→
`rejected`；命中「赞助/会员/membership」→ `membership`；其余 → `security`。
服饰页另有 `expired`（文案「赞助已过期，续期并刷新资格后即可继续使用服饰工作台。」）。

---

## 8. 服务端接口面（只列路径，不实现）

```
GET  /api/v1/announcement/list?client_version=
GET  /api/v1/carousel/list
GET  /api/v1/creator/list | /creator/promoted | /creator/search | /creator/works
GET  /api/v1/purchase_tier/list
POST /api/v1/creator/create
POST /api/v1/device/login
POST /api/v1/user/{register,login,info,license,session/refresh}
POST /api/v1/user/password/{verify-payment,reset-by-payment}
POST /api/v1/order/{create,query,query_status,cancel}
POST /api/v1/order/secure/{create,activation_status}
POST /api/v1/redeem_code/use
POST /api/v1/restore_purchase/{query,restore}
POST /api/v1/version/{query,check_new}

POST /api/v2/client/bootstrap
POST /api/v2/capabilities/preset-page/manifest
POST /api/v2/capabilities/statistics-page/manifest
POST /api/v2/capabilities/clothing-page/manifest
POST /api/v2/capabilities/{var-diff,auto-select,morph-analysis,preset-deps,clothing-index}/capsule
```

线路：`lineA = http://vambox.top:3000`、`lineB = http://159.75.111.154:3000`，
`localhost:3000` 受 `ALLOW_LOCALHOST_LINE = false` 关闭。

---

## 9. 对本仓的影响（落到 D-03）

本仓现状（见 `docs/parity/deviations.md` D-03）是**本地恒放行**：
`c:a1`–`c:a7` 返回本地会员态、`c:b3` 返回全 17 条 route、`c:g1`–`c:g7`
恒 `unlocked`、`c:p1`–`c:p10` 返回占位。这意味着：

> **状态更新（2026-12-02）**：下表五项能力已全部按本原则自研落地；
> 会员/门控通道仍恒放行（D-03），但页面功能本身不再依赖任何占位返回值。
>
> 实施原则：下面说的「自研」一律指**读 §4.5 的输入输出契约后独立实现**，
> 不包含任何获取、解密、反编译原版 WASM 胶囊的动作。

| 原版付费点 | 本仓现状 | 待办（依 §4.5 难度定序） |
| --- | --- | --- |
| 预设 / 统计 / 服饰 三页 | 无条件可进 | **功能本身要自主实现**；界面**不放**赞助入口与浮层（D-09 已修订为「不留赞助界面」） |
| 预设依赖解析 | `c:p8`–`c:p10` **已自研实现**（2026-11-24，三态 off/full/fallback） | 已完成；规则见 `capability-design.md` §2 |
| VAR 差异对比 | `c:p2`/`c:p3` **已自研实现**（2026-11-29，单组 + 批量 + 取消） | 已完成；见 D-21/D-22 |
| 自动选择（去重） | `c:p1` **已自研实现**（2026-12-01，A5） | 已完成；见 `capability-design.md` §4 |
| 变形分析 | `c:p4`–`c:p7` **已自研实现**（2026-12-01，A6；2026-12-09 补 `.vmb` 哈希确认） | 已完成；`var.hashMorphVmb` 按需读单条目算 SHA-1，重复变形按「CRC32 初筛 → 哈希确认」判定 |
| 服饰索引 | `c:c1`–`c:c15` **已自研实现**（2026-11-29 → 2026-12-02，含 C-2…C-7、散装盘点） | 已完成；不做 64 MB 分级缓存，见 D-34 |
| 菜单白名单 | 全量安装（D-10） | 保持；不引入 route 授权 |
| 赞助浮层 / 会员中心 UI | 外观保留 | 提交后明示「服务未接入」 |
| asar 自检 / enforcement | **不实现** | 永久不做 |

**结论**：原版的「付费」本质是**算法分发保护**，不是功能开关。本仓
无法通过「去掉判断」获得原版实现——但**可以照着契约自己实现**，能力自研
的难度与依据见 §4.5，其中预设依赖解析原版本就留有免费实现（§4.6）。
这也是为什么 D-03 选择「本地放行 + 自主实现」而不是「模拟授权」。

---

## 10. 取证方法与可复现命令

```bash
# 1) 列出 asar（应用层 102 个文件，dist/ 99 个）
node /tmp/vambox122/list.mjs

# 2) 解包应用层到仓外目录
node /tmp/vambox122/extract.mjs

# 3) 检索门控点
grep -n 'assertMember\|requirePresetWorkspaceLease\|requireClothingWorkspaceLease' \
  extracted122/dist/main/index.js

# 4) 检索页面白名单
sed -n '3951,3975p' extracted122/dist/main/index.js

# 5) 还原渲染层混淆字符串（自写解码器，输入自定义 base64 表）
node /tmp/vambox122/dec3.mjs

# 6) 只读比对本地授权数据形状（不打印 token/签名正文）
node /tmp/vambox122/keys.mjs && node /tmp/vambox122/lic.mjs
```

### 4.5 那节的取证方式

ABI 全部来自主进程里成对的 `encodeXxxInput` / `decodeXxxOutput` 函数与
`XXX_MAGIC` / `XXX_ABI_VERSION` / `XXX_*_SIZE` 常量，**不需要**解密胶囊：

```bash
cd extracted122/dist/main
grep -n "PRESET_DEPS_\|AUTO_SELECT_\|VAR_DIFF_\|MORPH_ANALYSIS_\|CLOTHING_INDEX_" index.js
grep -n "function encode\|function decode\|exports\[.\"extract\"\|exports\]\[.\"select\"" index.js
```

判断「胶囊做什么」的依据只有两条：**传进去的是什么字段**、
**出来的是什么字段**。不涉及 WASM 内部指令，也未观察其运行。

> 脚本位于 `%TEMP%/vambox122`，属临时取证工具，不入仓。
> 解包产物在 `F:/vambox-v1.2.2/.vambox-probe/extracted122`，同样不入仓。

---

## 11. 未取证项

以下没有下结论，避免臆测：

- 各赞助档位（`purchase_tier`）的具体价格与时长差异 —— 需联网查服务端，
  本仓不连，故不记录。
- 服务端签名私钥与 `kid` 轮换策略 —— 不可知，也不该查。
- `lease_expires_at` 的实际租期长度 —— 本地样本显示 issued→lease 约 7 天，
  但这是服务端参数，可能随时调整，不作为结论。
- 会员过期后的宽限行为（是否有单独提示）—— 只见服饰页有 `expired` 分支，
  其余页面复用 `VB-M01`。
