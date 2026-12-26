# Liblib Helper 模型资料 V2 详细需求说明

**修订版 2.0 · 2026-12-26 · 输出格式 `schemaVersion = 2`**

本文件是本轮实施和验收的完整依据，配合本次对话即可使用。只在当前油猴工程内修改脚本、相关模块、测试和样例。严禁访问其他工程查找需求、源码、测试或使用方实现。文内网址仅作数据示例，离线测试用模拟响应。

## 1. 本轮范围与完成标准

用户在 Liblib 或 Civitai 选定版本和文件，按原流程保存资料。下载结束后，用户能在本地独立查看带链接的模型说明，读取该版本触发词，并准确找到每张图或视频对应的提示词。部分请求失败时，界面应说明哪些资料缺失，已成功的媒体和参数仍能正确对应。

|任务|本轮必须交付|验收依据|
|---|---|---|
|H-01 统一输出|共用数据结构、清洗函数、校验器、两平台样例|第 2～4、7 节|
|H-02 采集和关联|接入两个现有下载分支，选择正确版本和文件，按媒体身份回填参数|第 3～4 节|
|H-03 介绍转换|从 HTML 生成可读、安全的 Markdown，支持纯文本降级|第 5 节|
|H-04 集成验证|接入实际保存流程，保留旧格式兼容，处理异常并运行隔离测试|第 6、8 节|

保留站点支持、悬浮面板、文件选择、进度、取消、重试、封面和媒体下载流程。入口为 `liblib_helper_last.js`，按本工程当前实现定位函数。交付脚本须能按原方式安装和运行。若引入转换库，固定版本、说明加载方式并测试不可用时的降级。禁止读写第三方 `.metadata.json`，禁止基础模型名称标准化或别名映射。历史工具 H-05～H-07 见第 9 节，本轮不开发、不运行。

## 2. 目录和文件

示例布局如下。模型标题和实际文件主名可以不同。

```text
canon_krea2.safetensors
canon_krea2.jpeg
canon_krea2/
    model.json
    example.json
    model.md
    136870227.jpeg
    Canon UltraReal.txt
    example.txt
```

- 沿用现有模型目录与外部封面位置。能确认实际模型文件时，取文件名去掉最后一个扩展名作目录名，保留其余点号。仅保存资料、无法确定本地权重名时，沿用该平台现有安全目录规则，`modelFile` 置为 `null`。不虚构权重文件或增加权重下载。
- 三个 V2 文件位于同一素材目录。即使没有示例、触发词或介绍，也要生成可解析的整组文件，前提是已确认所选目标且允许安全写入。TXT 过渡规则见第 6 节。
- 文本统一 UTF-8。JSON 每个文件仅一个对象，4 个空格缩进，保留可读中文。保留示例中的固定字段。未知标量用 `null`，空数组用 `[]`，空映射用 `{}`，保留真实的零和布尔值。ID、UUID、seed 全程使用字符串，防止解析时丢精度。已丢精度且无法核对的数字视为未知并报告。
- 文件名字段只存实际单个文件名，包含后缀。拒绝绝对路径、路径分隔符、越界片段和非法文件名。安全改名和防重名后回填最终名称。来源文件名仅作展示，不可直接拼接路径。不同版本或不同文件落到同一目录时禁止覆盖，提示改选目录或按原流程消歧。

## 3. 模型与版本数据

### 3.1 平台取值

|数据|Civitai|Liblib|
|---|---|---|
|当前版本|以用户选择的 `verItem` 和模型、版本 ID 为准，核对响应中的归属|核对切换后的当前版本对象和页面标识，保留可确认的 UUID|
|文件|按 `verItem.files` 中实际选择的文件，保留原单文件、主文件、多文件选择行为|沿用当前保存位置，有可信原始文件名再填写|
|正式触发词|选中版本的 `trainedWords`|选中版本的 `triggerWord`，在拼接「触发词」和兜底「无」之前读取|
|介绍|分别提取模型介绍和选中版本的 About this version，处理折叠内容|在 `htmlToText` 等压平步骤前获取所选模型和当前版本的正文|
|媒体和生成参数|核对 `getImageIds`、`getImageExample`、`promptList` 的请求与过滤流程|逐个处理 `imageGroup.images` 及同一对象的 `generateInfo`|

开始一次保存时固定平台、模型、版本、所选文件与目录。切换页面、并行任务和重试不得复用别的任务的可变上下文。优先使用已有结构化响应，缺字段时只从能核对身份的当前页面补充。模型、版本或文件明确不符时中止该组写入并报告，不能自动改选最新版。介绍为空不得阻断触发词和示例保存。

### 3.2 两份 JSON 的公共顶层字段

下列十个字段由同一个对象一次构造，写入 `model.json` 和 `example.json`，写前与回读后逐字段深比较。两份文件均可单独读取版本触发词，`model.json` 为主记录。发现差异时整组校验失败。

|字段|取值和约束|
|---|---|
|`schemaVersion`|数字 2|
|`generationId`|同一次资料写入共用的非空唯一字符串，每次新发布生成新值，与图片生成参数无关|
|`source`|`civitai` 或 `liblib`|
|`modelId`、`modelVersionId`|分别用可确认的模型与版本 ID。UUID 确认归属后可用作对应字符串 ID，归属不明时保留在 `sourceExtra`，相应 ID 填 null。禁止用构建 ID、列表下标或标题冒充版本 ID|
|`modelName`、`modelVersionName`|平台原始标题与版本名，保留原文，不能以清洗后的文件名代替|
|`modelFile`|已确认的本地权重文件名，无法确认时为 null|
|`triggerWords`、`triggerStatus`|当前版本正式触发词字符串数组及其读取状态，按下表生成|

|输入|triggerStatus|triggerWords|
|---|---|---|
|取得至少一个有效词|`present`|非空数组|
|当前版本明确给出空数组、空字符串或明确声明无需触发词|`empty`|`[]`|
|缺字段、含义不明的 null、读取失败、旧脚本兜底「无」且无其他证据|`unknown`|`[]`|

数组元素作为完整短语，字符串按平台已确认的分隔方式拆分，保留短语内空格。去掉字段前缀、首尾空白、空项及独立占位语，完全相同的词保留首次出现项，保留原大小写与次序。过滤整项的「无」「None required」「None / 无需触发词」，不按子串删除普通词。含义不清的占位语按 unknown 处理。不得从作者正文、示例提示词或资源标签猜正式触发词。不要在每条示例里重复版本触发词。

### 3.3 model.json 专有字段

字段形状见第 7 节。仅采集可核实的信息，避免把整份站点响应存入文件。

- `sourceFile`、`modelType`、`baseModel` 分别保存平台原文件名、模型类型和原始基础模型值。`Krea-2/lora` 和 `Krea2` 保持各自写法。`fileSize` 为所选文件字节数，`hashes` 为平台已提供的算法名到摘要字符串的映射。
- `modelUrl` 指向选中版本，`author` 保留 `name`、`url`，`tags` 是标签字符串数组。`publishedAt`、`updatedAt`、`downloadedAt` 分别为发布、更新、本次采集的带时区 ISO 8601 时间。无法确认的历史时间留空。
- `sourceExtra` 仅收录必要的平台特有标识，如 UUID、文件 ID、buildId、webid，分别记录原始含义。禁止保存 Cookie、令牌、临时签名和完整页面。
- `recommendedWeight` 仅接受平台明确给出的本版本单一数值，其他情况为 null。`weightCandidates` 记录作者建议，单值写 `value`，范围写 `min`、`max`，同时写 `source`（`modelDescription` 或 `versionDescription`）和 `versionConfirmed`。无法确定含义则保留原文、跳过推断。不得将焦距、步数、CFG 或其他版本数值当成推荐值。
- `cover` 的 `imageId` 为封面来源 ID，`fileName` 为上级目录外部封面名，`mediaFileName` 为素材目录内对应文件名，各自未知时为 null。只在身份可靠时 认定为同一媒体。
- `description` 保存 `modelHtml`、`versionHtml` 两段独立原文片段和固定 `markdownFile` 值 `model.md`。`source` 为 `api`、`dom`、`mixed`、`plainText`、`legacyText` 或 `none`。混合来源时在 `sourceExtra.descriptionSources` 按 `model`、`version` 标明各自来源。

## 4. example.json 与媒体关联

`examples` 为对象数组。每个目标媒体先建记录，再下载和获取参数。记录顺序可沿用页面展示顺序，匹配只按身份。

1. 有平台 ID 时，在本次模型、版本和文件范围内按 `imageId` 建立对应关系。原文件名为图片 ID 时，如 `136870227.jpeg`，保留该文件名及字符串 ID `"136870227"`。优先取平台明确 ID，数字主名须能确认遵守该站点的命名规则。时间戳、冲突后缀和本地序号均不能冒充 ID。
2. 请求携带目标记录的身份，返回时校验响应 ID 与请求 ID。响应不带 ID 时，仅允许通过明确针对该 ID 的单条请求或同一媒体对象直接回填。不同 ID 的响应、无法核实的批量结果均隔离并报告。无可靠 ID 时写 null，保留本地文件。同一对象直接提供的生成参数可以保留，无法核实归属时标为 `unverified`。
3. 严禁按文件排序、数组下标、响应顺序、数量相等、提示词相似度绑定。失败不删除记录，重试只补对应项。相同媒体充当封面时只计一次，保留外部和内部两个文件名。不同 ID 即使文件同名也须分别记录实际保存名。
4. 每条记录都保留以下字段。状态分别描述下载和参数读取，两者可独立成功或失败。

|字段|约束|
|---|---|
|`imageId`、`fileName`、`type`、`isCover`|媒体 ID、素材目录内实际文件名、`image` 或 `video`、是否为封面。视频沿用 `imageId` 存平台媒体 ID|
|`mediaStatus`|`local` 已确认本地文件，`missing` 未保存或本地缺失，`failed` 下载失败。后两种的 fileName 为 null|
|`generationStatus`|`available` 已取得可归属的生成参数，`absent` 成功读取但无生成参数，`failed` 请求或解析失败，`unverified` 未查询或无法确认归属|
|`prompt`、`negativePrompt`、`sampler`、`scheduler`、`model`、`seed`|字符串或 null。保留提示词原有换行及标点，seed 不经浮点转换|
|`cfgScale`、`steps`、`width`、`height`|有效数值或 null。只有尺寸、没有生成参数时不标为 available|
|`resources`、`extra`|相关资源对象数组、其余有用生成参数映射。仅保留可展示数据，剔除鉴权和临时地址|

**必测场景**　按 ID 101～110 建立十个媒体，参数请求逆序返回。101、102、104、106、109、110 各有唯一提示词 `prompt-<ID>`，103 请求失败，105、107、108 明确无参数。断言十条记录逐项对应，103 为 failed，104 仍绑定 `prompt-104`，无参数的三条为 absent。重试 103 后只改变 103 的参数，记录数保持十条。

## 5. model.md 与 HTML 处理

- 以模型标题为一级标题，依次输出「关于此版本」「模型介绍」两个二级区块。版本名置于第一区块。保留原文，不总结、不翻译。缺介绍时保留标题及已知版本信息，空区块可省略。只采集作者正文，排除折叠按钮、评论、推荐卡片和重复的页面副本。
- 两段 HTML 作为惰性字符串留存，移除敏感信息。转换使用单独清洗过的副本，禁止执行、直接插入页面或加载远程资源。保留层级、段落、换行、强调、列表、表格、引用、代码、图片说明和链接。相对地址以已核验的来源页面为基准解析，只允许安全的 HTTP(S) 目标。剔除脚本、事件属性、危险协议、临时签名、表单和无关样式。纯文本按字面转义，不能被解释成可执行 HTML。
- 颜色增强允许使用仅含 `color`、`background-color` 的内嵌 `span`，将可信颜色规范为十六进制色值。其他样式或无法验证的值丢弃，保留可读文字。禁用内嵌 HTML 的阅读器中仍须能读到正文。纯文本来源不可补造链接、颜色和排版。
- 转换测试使用模拟来源页 `https://example.org/models/1/`，输入 `<p><strong>用法</strong> <a href="/guide">指南</a></p>` 应保留加粗和指向 `https://example.org/guide` 的链接。加入有颜色的文本、事件属性和危险链接后，检查文字保留且危险内容不能执行。

## 6. 写入、兼容与恢复

1. 新下载默认同时输出三个 V2 文件和现有格式的主 TXT、`example.txt`，保留各平台旧版字段、首行触发词和正文组织。兼容输出可单独关闭。现有 TXT 默认保留，禁止自动覆盖、归档、删除。不要以 TXT 的兜底值反向生成 V2 状态。
2. 写前核对目标目录、版本、文件、已有资料和写权限。身份冲突、旧资料损坏无法判断归属、未知格式版本时停止替换并告知原因。部分采集失败时，保留已核实且同一身份的有效旧值并报告沿用情况。不能安全合并时保留整组旧文件。明确的 empty 可以替代旧词，unknown 不得清空有效词。
3. 使用当前浏览器文件接口可实现的暂存和恢复方案。先生成三份临时内容并回读，检查 JSON、公共字段、状态、媒体归属、文件名和 Markdown，备份已有目标后再替换。先发布 `model.md` 和 `example.json`，最后发布 `model.json`，完成后再次回读整组。不得假设浏览器支持跨文件原子替换。
4. 保留足以识别未完成批次的临时标识与恢复信息。写入失败或取消时回退，若权限丢失，下次获准访问该目录时先恢复或提示处理，禁止混合两次生成的文件。只清理本任务创建且确认已无用的临时内容。模型权重、用户已有媒体及 TXT 不参与回滚删除。
5. 在现有界面区分完整成功、部分缺失、保存失败，列出失败阶段、媒体 ID、可重试原因和恢复结果。日志不泄露鉴权参数。重复运行不增加重复媒体记录。

## 7. 完整文件示例

以下是 Canon 单媒体历史样例。已知触发词和封面 ID，无可信逐图提示词，故保留 `unverified`。作者介绍中的 0.7 只作候选。Markdown 为排版示意。此例用于核对文件结构，不代表现场下载结果。新下载成功配对按第 4 节测试。

### model.json

```json
{
    "schemaVersion": 2,
    "generationId": "demo-canon-001",
    "source": "civitai",
    "modelId": "2783143",
    "modelVersionId": "3134717",
    "modelName": "Canon UltraReal",
    "modelVersionName": "v1.0 Krea2",
    "modelFile": "canon_krea2.safetensors",
    "triggerWords": [
        "c2n0n"
    ],
    "triggerStatus": "present",
    "sourceFile": "canon_krea2.safetensors",
    "modelType": "LORA",
    "baseModel": "krea2",
    "modelUrl": "https://civitai.red/models/2783143/?modelVersionId=3134717",
    "author": {
        "name": null,
        "url": null
    },
    "tags": [],
    "recommendedWeight": null,
    "weightCandidates": [
        {
            "value": 0.7,
            "source": "modelDescription",
            "versionConfirmed": false
        }
    ],
    "fileSize": 114324728,
    "hashes": {},
    "cover": {
        "imageId": "136870227",
        "fileName": "canon_krea2.jpeg",
        "mediaFileName": "136870227.jpeg"
    },
    "description": {
        "modelHtml": null,
        "versionHtml": null,
        "markdownFile": "model.md",
        "source": "legacyText"
    },
    "publishedAt": null,
    "updatedAt": null,
    "downloadedAt": null,
    "sourceExtra": {}
}
```

### example.json

```json
{
    "schemaVersion": 2,
    "generationId": "demo-canon-001",
    "source": "civitai",
    "modelId": "2783143",
    "modelVersionId": "3134717",
    "modelName": "Canon UltraReal",
    "modelVersionName": "v1.0 Krea2",
    "modelFile": "canon_krea2.safetensors",
    "triggerWords": [
        "c2n0n"
    ],
    "triggerStatus": "present",
    "examples": [
        {
            "imageId": "136870227",
            "fileName": "136870227.jpeg",
            "type": "image",
            "isCover": true,
            "mediaStatus": "local",
            "generationStatus": "unverified",
            "prompt": null,
            "negativePrompt": null,
            "sampler": null,
            "scheduler": null,
            "cfgScale": null,
            "steps": null,
            "width": null,
            "height": null,
            "seed": null,
            "model": null,
            "resources": [],
            "extra": {}
        }
    ]
}
```

### model.md

```markdown
# Canon UltraReal

## 关于此版本

v1.0 Krea2

## 模型介绍

作者介绍中提及 Canon 1Ds 的色彩和散景表现，建议详细描述前景或背景中的失焦物体。
```

## 8. 隔离测试与交付

在本工程使用合成响应、脱敏片段和临时文件目录或模拟文件句柄。两个平台各自至少跑通一次从版本选择到最终文件回读的完整流程。测试须覆盖生产保存入口，不能仅验证手写样例。

|编号|用例|必须验证|
|---|---|---|
|T01|Civitai 同名多版本、同版本多文件、保存中切换页面|确认的版本、所选文件、介绍、触发词和媒体始终属于同一任务。响应版本不符不覆盖|
|T02|Liblib 仅 UUID、无介绍、无本地权重名、部分 generateInfo 缺失|不编造 ID 或文件名，仍输出完整公共字段和全部媒体|
|T03|触发词短语、重复、大小写、明确为空、字段缺失、占位语、两文件冲突|状态与数组合法，示例中两处均为 `["c2n0n"]`。模拟篡改一处后拒绝发布，失败不能冲掉旧词|
|T04|第 4 节十媒体用例、响应 ID 不匹配、无 ID、重试|按 ID 逐条断言，错配结果不得写入其他媒体|
|T05|视频、外部封面重复、文件重名改名、媒体下载失败但参数成功|文件名和两个状态独立正确，封面不重复计数，保留失败记录|
|T06|超出 JS 安全整数的 ID 和 seed、CFG 为 0、中文与多行文本|写入再读取仍与原值相同。两份 JSON 逐项校验，文件均为 UTF-8|
|T07|折叠介绍、相对链接、颜色、表格、代码、恶意 HTML、仅有纯文本、转换库不可用|正文可读，链接目标正确，危险内容已清除，降级有明确记录|
|T08|旧 TXT 已编辑、新下载双写、已有资料目录冲突、非法文件名|原件内容不变，兼容输出可读，不能越界写入或覆盖错误目标|
|T09|取消、权限失效、替换第二个文件后中断、重新进入目录、重复执行|可恢复上一组或识别未完成首批，禁止混批，无重复记录，无虚假成功提示|

交付改动文件清单、运行方法、测试命令与逐项结果、两平台各一套经生产逻辑生成的脱敏三文件样例、兼容开关和恢复说明。明确真实站点、浏览器权限、实际下载等未测项。只有另行指定真实单模型验证时才使用对应的授权目录与站点，不能用模拟通过代替真实通过。

## 9. 后续历史资料迁移（本轮范围外）

本节保留未来独立任务的约束。仅在用户另行指定任务编号时实施对应范围。开发工具和执行真实批量写入分别授权。工具独立运行，复用上述格式、校验、转换逻辑与测试数据。

|任务|后续实施内容与验收|
|---|---|
|H-05 离线扫描与预演|支持单模型、单目录、多根目录。默认只读扫描，报告写到指定输出目录。按实际目标去重 Windows 目录联接，防止循环和越界。按内容识别文件名不固定的主 TXT，读取 example.txt 首行及 Civitai 连续 JSON 对象或 Liblib 纯文本。核对平台、模型、版本、文件名、可用哈希和 UUID，统计已匹配、已完成、待确认、缺版本、待补全和异常。输出冲突与待补全清单，保留无 ID 提示词原文，禁止按顺序挂图|
|H-06 受控联网补全|按指定少量样本验证。优先使用已有接口，必要时补充页面数据。根据已核实的本地图片 ID 查询参数，默认不下载模型或媒体。支持限速、有限重试、暂停、断点续跑、跳过成功项和失败重试。下架、缺版本、无权限、请求失败均保留已有资料并报告|
|H-07 分批迁移|先验收小样和恢复演练，再按用户明确指定的目录和批次执行。每批输出成功、跳过、冲突、失败统计及恢复清单。重复执行不重复添加。原 TXT 继续保留，归档和删除分别另行确认|

**Civitai 网址用例**　给定 `modelId=2850880`、`modelVersionId=3439549`，可构造入口 `https://civitai.red/models/2850880/?modelVersionId=3439549`。用户观察到页面会补全为 `https://civitai.red/models/2850880/krea-2-turbo-18-for-character-loras?modelVersionId=3439549`。无需猜测英文路径。必须校验最终数据中的模型 ID、版本 ID 与文件身份，跳转成功不足以证明匹配。此例与第 7 节 Canon 是两个不同模型，禁止混用。Liblib 单独核对 UUID 和版本，缺少证据时进入待确认清单。
