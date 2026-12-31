# ComfyUI_FunCode

一组面向 ComfyUI 的自定义节点集合，提供模型加载、图像处理、视频预览与 LLM 节点。

## 功能概览

- **Node Color FunCode** 在画布原生色板末尾增加配色面板，支持节点和分组批量试色、收藏与撤销。
- **FunCode/Loaders**
  - **Checkpoint Loader FunCode** 从图库选择完整 Checkpoint，输出 MODEL、CLIP 和 VAE。
  - **Diffusion Model Loader FunCode** 选择独立扩散模型，使用原生权重精度选项，输出 MODEL。
  - **Embedding Selector FunCode** 选择嵌入文件，输出可直接拼接到提示词的 `embedding:相对路径`。
  - **LoRA Stack Model Only FunCode** 从图库选择 LoRA，逐行设置固定权重或采样强度曲线，输出 MODEL、触发词和固定权重标签。
- **FunCode/Utils**
  - **Memory Manager FunCode** 查看显存和内存，手动卸载模型或清除执行缓存。
  - **Memory Cleanup FunCode** 串入工作流，收到上游数据后清理资源并原样输出。
- **FunCode/Image**
  - **Load Image FunCode** 从 Input、Output 或「最近生成」选择图片，输出图像和遮罩。
  - **智能分块规划 (Smart Tile Planner)**：按图像尺寸计算块宽、块高和重叠布局，输出可接原生分块与合并节点。
  - **Auto Image Registration (自动图像配准)**：用参考图校正目标图的轻微几何偏移。
  - **H3 Image 参考编码 (FunCode)**：独立控制 H3 的 VAE 参考编码尺寸，输出条件与采样 latent。
  - **Empty Latent FunCode**：按常用分辨率预设生成空 latent。
- **FunCode/Canvas**
  - **Canvas Data FunCode** 聚合背景与叠加图层数据。
  - **Canvas Editor FunCode** 可视化编辑画布并导出合成图像。
- **FunCode/Prompt**
  - **Prompt Groups FunCode** 按组编辑和组合提示词，支持外接文本与本地预设。
  - **Text FunCode** 支持 `Ctrl+/` 切换单行或多行注释，编辑时分色显示，输出时自动移除注释。
  - **Text Pro FunCode** 在一个节点中保留多份提示词草稿，切换版本后只输出当前页，支持 `Ctrl+/` 切换行注释。
  - **Text Compare FunCode** 左右对比两路文本，标出删除和新增的文字，可分别复制原文。
- **FunCode/Video**
  - **Preview Video FunCode** 支持本地选片和上游 VIDEO 预览，接线后可点击左下角磁盘开关自动保存。
  - **Video Compare FunCode** 支持两路视频同步播放、滑动和并排对比、A/B 切换、逐帧放大与区间循环。
- **FunCode/LLM**
  - **Any LLM FunCode**：调用任意大模型，支持系统提示词/用户提示词，可选输入图像（取决于服务端是否支持）。

## 安装

1. 将本仓库放入 ComfyUI 的 `custom_nodes` 目录：

   ```text
   ComfyUI/custom_nodes/ComfyUI_FunCode
   ```

2. 自动图像配准与 H3 参考编码需要 OpenCV。如果 ComfyUI 的 Python 环境尚未安装 OpenCV，请运行以下命令。

   ```bash
   pip install -r requirements.txt
   ```

3. 重启 ComfyUI 并强制刷新浏览器，加载新的节点脚本。

旧工作流中的颜色匹配请改用 ComfyUI 原生 **Transfer Color**（`ColorTransfer`）。按名称连接 `image_target` 和 `image_ref`，两者的顺序与旧节点相反。旁路时原生节点传递目标图。旧版 `mkl` 可选 `mkl_lab`，算法和色彩空间有差异，请复核效果。

## 使用说明

安装完成后，在节点面板中可在以下分类找到本项目节点：

- `FunCode/Loaders`
- `FunCode/Image`
- `FunCode/Canvas`
- `FunCode/Prompt`
- `FunCode/Video`
- `FunCode/LLM`
- `FunCode/Utils`

### Checkpoint、扩散模型和 Embedding

在 `FunCode/Loaders` 添加对应节点。点击选择按钮打开模型图库，点卡片后选择「使用」即可返回画布。再次打开可点击「定位已选」。三个节点共用图库的预览、搜索、收藏、显示名称和备份功能。

使用完整模型时，参考[Checkpoint 与 Embedding 出图示例](workflows/Checkpoint_Embedding_FunCode.json)。如果模型、文本编码器和 VAE 分开存放，参考[独立扩散模型与 LoRA 栈示例](workflows/Diffusion_Model_Loader_FunCode.json)。示例均需先选择本地模型。详见[模型加载与嵌入选择说明](loaders/Model_Loaders_FunCode.md)。

### LoRA Stack Model Only FunCode

把基础模型接到 `model`，点击「预设」旁的「选择」，在图库中点卡片再点「使用」。可以连续添加多个模型。列表支持拖动排序、开关和调权，按住 Alt 点击开关可单独试用某一行。可选的 `lora_stack` 接收外部静态栈，同路径时以面板设置为准。

点击行内的**铅笔图标**可直接打开模型库的「编辑模型」，浏览示例、查看提示词或修改模型资料。点击曲线缩略图可调整本行的强度曲线。

点击权重旁的 **∿**，选择「淡入」「淡出」「中间增强」等预设，或拖动控制点，点「应用」后排队。曲线按采样进度直接指定 MODEL 强度。工具栏在「已启用」旁显示上次运行生效的动态曲线数，点击可展开或收起各行详情。取消勾选「启用强度曲线」再应用即可恢复原静态权重。动态行会提供触发词，`loaded_loras` 仅列出固定值和非零水平线。

打开[单行淡入](workflows/LoRA_Curve_Single_FunCode.json)或[双行交替](workflows/LoRA_Curve_Multi_FunCode.json)，选一个含 CLIP、VAE 的完整 Checkpoint，再逐行点「缺失 · 重新定位」选择匹配的本地 LoRA。

鼠标移到列表行上，点击行末的调色盘设置底色。同类 LoRA 可从「最近使用」选择同色。颜色随节点保存在工作流中，点「恢复默认」可单独清除当前行的颜色。

图库支持收藏、按基础模型筛选、切换示例、指定封面、编辑显示名称和自定义触发词。点击节点工具栏的「预设」可分目录保存、追加或覆盖组合。图库右上角的「设置」可调整默认权重、步幅、播放和触发词来源。资料保存在 ComfyUI 用户目录下，原始模型文件保持不变。

见[接线与操作说明](loaders/LoRA_Stack_Model_Only_FunCode.md)、[示例工作流](workflows/LoRA_Stack_Model_Only_FunCode.json)及[开发计划与验收](docs/LoRA栈与模型图库开发需求.md)。

### 内存管理与串联清理

**Memory Manager FunCode** 是独立操作面板。拖入画布就能查看系统内存和设备显存，点击按钮时才请求清理。设备选择只切换读数，卸载会作用于整个 ComfyUI 服务。无需安装 Manager。

**Memory Cleanup FunCode** 只有一个通用输入和一个同类型输出。把它串在上游和下游之间，收到数据后同步清理，再将数据原样传给下游。例如「采样 → VAE 解码 → Memory Cleanup → 图像预览 → VAE 编码 → 重绘采样」。

每个清理节点只约束经过它的数据流。独立的模型加载分支由 ComfyUI 自行调度。默认同步卸载模型，完整清理模式会额外在队列空闲后重置执行缓存。

见[接线与操作说明](memory/Memory_Manager_FunCode.md)和[免模型示例工作流](workflows/Memory_Cleanup_FunCode.json)。示例默认会执行卸载，只想验证连线时可先选「仅透传」。

### Node Color FunCode 节点配色

选中节点或分组，点浮动工具栏的颜色圆点，再点原生色板最右侧的**彩色加号**。也可以右键节点选择 **FunCode 节点配色**。这是前端工具，无需向工作流添加新节点。

- **试色** 在柔和、标准、鲜艳、深色四套色系中切换，每套 40 色。悬停预览，移出色块恢复原色。单击立即应用，面板保持打开。
- **自定义** 点击色样使用系统选色器，或输入 HEX（例如 `#68AFA5`）、RGB 数值后点「应用」。输入的是基准色，标题栏和主体会自动生成不同明度的配色。ComfyUI 的浅色与深色主题会进一步调整实际显示效果。
- **最近使用** 保留最近应用的 10 种颜色。左键应用，右键直接移除一条，点击标题右侧的「清空」移除全部历史。再次应用会重新记入。移除历史不影响收藏或已经设置的颜色。
- **我的收藏** 点击「收藏当前色」或右键预设色块，可选填名称并保存。右键收藏色可改名或点垃圾桶删除，最近使用记录会保留。最近使用、收藏和上次选择的色系保存在当前浏览器对应的站点中，与 LoRA 行配色共用。
- **撤销与恢复** 一次批量配色可用一次 `Ctrl+Z` 撤销、`Ctrl+Y` 重做。「恢复默认」清除所选对象的自定义颜色。按 `Esc` 或点击面板外关闭并放弃未确认的试色，已经应用的颜色会保留。

配色使用工作流原生字段，分享给未安装 FunCode 的用户时也能保留。混选节点和分组时，面板顶部会列出实际修改的数量。自绘外观的第三方节点可能会覆盖原生配色。

### 从输出端拖线创建节点

从 **Create Video** 的 `VIDEO` 输出拖到画布空白处松开，选择 **Preview Video FunCode** 即可创建预览并自动接到 `video`。选择 **Video Compare FunCode** 会接到 A 侧，B 侧仍可选片或接线。断开视频连线后可继续使用本地选片。

- **默认搜索框** 在没输入关键词时，会把匹配的 FunCode 节点排到常用原生节点后面。例如从 `VIDEO` 拖线时，可以在 **Save Video** 后看到预览和对比。输入关键词或双击空白处搜索时沿用原排序。
- **快捷菜单** 使用节点 ID，如 `PreviewVideoFunCodeNode`、`VideoCompareFunCodeNode`。保留原有选项和顺序，在末尾补上缺少的匹配节点，因此实际条数可能多于 ComfyUI 的建议条数设置。
- **旧版搜索框** 也支持拖线创建。使用 `litegraph (legacy)` 时会为下表中的类型补传拖线起点，选中匹配节点后自动接线。

| 拖出的类型 | 可直接创建并接线的 FunCode 节点 |
| --- | --- |
| `VIDEO` | Preview Video、Video Compare |
| `IMAGE` | Canvas Data、Any LLM、智能分块规划、自动图像配准、H3 Image 参考编码 |
| `CANVAS_DATA` | Canvas Editor |
| `STRING` | Prompt Groups 的第一个外接文本端口、Text Compare 的 A 侧 |
| `CLIP`、`VAE` | H3 Image 参考编码的对应端口 |
| `MODEL`、`LORA_STACK` | LoRA Stack Model Only 的对应端口 |
| `VIDEO`、`IMAGE`、`CANVAS_DATA`、`STRING`、`CLIP`、`VAE`、`MODEL`、`LATENT`、`CONDITIONING`、`MASK`、`AUDIO` | Memory Cleanup 的通用输入 |

同类型的多个端口只推荐一次。文件选择框、数值和普通文本控件不参与额外推荐。

### Open Gallery 图片与视频图库

**Load Image FunCode**、**Preview Video FunCode** 和 **Video Compare FunCode** 共用三个图库入口。选中文件立即预览，运行工作流时再传给下游。

| 入口 | 用途 |
| --- | --- |
| Input | 浏览输入文件，保留上传、重命名、删除和撤销删除。 |
| Output | 按文件夹浏览 ComfyUI 已保存的生成结果，只读。 |
| 最近生成 | 汇总 Output 各层目录，默认按修改时间倒序，每次加载 100 个。可按相对路径搜索全部结果。 |

生成了新文件可点 **Refresh**。再次打开图库会定位并高亮已选文件。没有选片时，图库记住上次的入口，Input 和 Output 各自保留浏览目录。临时预览不会出现在「最近生成」里。

工作流沿用 Input 相对路径。选择 Output 时，工作流记录带 ` [output]` 后缀的相对路径，例如 `项目 A/镜头 03/版本二.mp4 [output]`。新结果不会替换已选文件，也不会复制文件到 Input。移动或删除原文件后，请重新选择。详见 [图库设计与复验方法](./video/Open_Gallery_FunCode.md)。

### Load Image FunCode

- 新节点默认不选图。点击 **Open Gallery** 首次进入 Input，也可改选 Output 或「最近生成」。输出保留 `image` 和 `mask`。
- 在 Input 和 Output 中，文件夹显示在图片前。点击文件夹进入，通过 **Up** 返回上级，或点击顶部路径直接返回对应目录。回收目录、符号链接和联接目录不会显示。
- 使用虚拟网格，仅渲染可见行及上下缓冲行；每次进入目录只读取当前目录一层。保留筛选、排序、宽高调整和等比例 Size 滑块；切换目录时清空名称筛选并回到顶部，保留排序和尺寸设置。
- 图片默认按修改时间从新到旧排序，文件夹按名称排列；**Refresh** 重新读取当前目录的列表、修改时间和缩略图，同名覆盖的图片也会刷新。
- 点击图片选中并关闭，按 Esc 取消。在 Input 中，将鼠标移到卡片上可以看到 **Rename / Delete**，键盘聚焦卡片或使用触屏时也可以访问这些按钮。
- **Rename** 只输入主文件名，保留扩展名及所在目录，不覆盖已有文件。**Delete** 确认后将图片移入 `input/.funcode-trash/<标识>/`，可在当前弹窗内通过 **Undo Delete** 逐次撤销；切换目录后撤销仍会恢复到原目录。
- 关闭弹窗后，仍可根据回收目录中 `metadata.json` 记录的原相对路径，手动将同目录图片移回 input 对应目录；若原文件名已存在，先重命名现有文件，避免覆盖。原目录若已被移除，先重新创建目录再恢复。回收目录不会自动清空，也不会出现在图库中。
- 重命名和删除会同步当前画布中引用同一文件的 Load Image / Load Image FunCode 节点；删除当前选中图片会清空选择，需要重新选图。磁盘上已保存的工作流需自行更新文件引用。
- 更新本功能后，**重启 ComfyUI 并强制刷新浏览器**，以加载文件操作接口和新版图库脚本。

### 智能分块规划 (Smart Tile Planner)

- 将准备切块的图接到 `image`。放大流程应使用缩放后的图；同一张图也接到原生 `Split Image into List of Tiles`。
- `tile_width`、`tile_height`、`overlap` 接 Split。`final_width`、`final_height`、同一个 `overlap` 接原生 Merge。图块处理后应恢复到切出时的尺寸，再交给 Merge。
- 当某轴原本恰好切成两块，且末端实际重叠达到候选块尺寸的 50%，该轴自动改为一整块。规则对宽高独立执行，实际图块可能大于候选尺寸并增加单块采样的显存用量。
- 节点底部显示输出图片尺寸、最终分块尺寸和行列数，运行后更新。点击「分块详情」可看横纵触发状态、优化前后块数及末端重叠。`steps` 可与采样器共用；输入大于 0 时显示累计块级采样步数。`report` 可将同一份结果接到其他节点。

### Auto Image Registration (自动图像配准)

- `image_reference` 提供空间基准，`image_target` 是待校正图。以目标图尺寸、设备和 dtype 输出。参考图可用相同宽高比的不同分辨率。
- 默认使用 ECC 全局仿射和局部位移校正，也可选择只做全局仿射。`strength` 控制实际几何位移幅度。低纹理、位移超限、相关性改善不足等情况会返回原目标图，并在 `report` 中说明原因。前后相关性在配准工作分辨率下计算。
- IMAGE 批次可逐张配对，单张参考也可用于同一批次中的多张目标图。原生 IMAGE List 由 ComfyUI 逐对执行，每对返回自己的报告。
- 悬停参数可查看作用。点击节点内的「参数说明」可一起查看各项说明和位移比例含义。

### H3 Image 参考编码 (FunCode)

- 将原始图块连入 `image_reference`，并连接 H3 的 CLIP 和 VAE。每个 IMAGE List 项独立编码。
- 「视觉编码尺寸」可选 `跟随分块`、`1024`、`1280`、`1536`、`1792`、`2048`，默认 `1024`。数字控制 VAE 参考短边，较小的图块按原尺寸准备；参考尺寸按原规则对齐到 32。选择「跟随分块」时，VAE 参考短边可超过 `2048`。
- Qwen 视觉条件沿用 ComfyUI 的 H3 编码器。`width`、`height` 单独控制采样画布；`positive` 和 `latent` 可直接连接原生 KSampler，负向条件可用 `ConditioningZeroOut`。

### 分块与配准示例工作流

- [通用示例](./workflows/Smart_Tile_Planner_and_Auto_Image_Registration.json) 可直接执行。它生成一张合成图及偏移裁切图，自动切出 2 行 × 1 列图块，逐块配准后合并，并预览配准前后的图像。
- [H3 高清修复 V1.4](./workflows/H3_Image_Tiled_Upscale_V1.4_FunCode.json) 集成智能分块、H3 参考编码和逐块配准，采样由原生 KSampler 执行。导入后选择输入图和本地 H3 权重，模型文件在其他目录时可重新选择。此示例使用本机可用的 H3 INT8 CLIP。

### Empty Latent FunCode

- 用途：快速创建指定分辨率的空 latent（内置预设，也支持自定义宽高）。

### Canvas Data FunCode

- 用途：将背景图与多个叠加图层打包为画布数据。
- 输出 `canvas_data`，可接 Canvas Editor FunCode。

### Canvas Editor FunCode

- 用途：在画布上可视化编辑图层、文本与背景。
- 连接 `canvas_data` 后点击 **Load**。编辑区按比例显示横图和竖图，调整节点大小不改变导出分辨率。
- 点击 **Text** 在节点内展开文字面板。节点较小时可在工具区滚动，点击 **Close Panel** 收起。
- 输出：image（合成后的图像）。
- 保存：保存到 `ComfyUI/input/FunCodeCanvas` 目录。
- 导入：从 `ComfyUI/input/FunCodeCanvas` 目录导入。

### Prompt Groups FunCode

- 点击 **+ Group** 添加分组。勾选的分组按界面顺序输出，工作流保存各组文本和输入框高度。
- 外接文本覆盖对应组的手写内容。用 **Up** 或 **Down** 调整顺序时，连线跟随原组。断开后使用该组保存的文本。
- 旧工作流若曾调序或重开后修改过提示词，建议首次打开时用 Preview Any 核对输出，已覆盖的旧数据无法自动还原。

### Text FunCode

原 **Text (Multiline Comments) FunCode** 已缩短显示名称。旧工作流仍使用原节点，输入、输出和注释规则保持不变。

**Text FunCode** 和 **Text Pro FunCode** 都支持 `Ctrl+/`。在输入框内按一次可注释光标所在行，再按一次取消。选中多行可批量切换，保留原有缩进。自动折行的长句仍按一行处理。

在 **FunCode → Prompt** 添加节点，或搜索“文本注释”。双斜杠后必须紧跟半角空格。`// 文字` 会按主题变色并在输出时移除，`//文字` 原样保留。长行自动折行后仍属于同一条注释。

```text
照片写实风格的 Cosplay 人像，
// 低机位低角度拍摄。
远景全身人像摄影。 // 保留全身构图
```

上例输出第一行和第三行的正文。整行注释允许缩进，输出时移除整行。行尾注释会连同前面的分隔空白一起移除。`1234 // 567` 输出 `1234`，`1234 //567` 原样保留。制表符和全角空格不能替代双斜杠后的半角空格。

工作流保留原文。`https://` 等网址里的双斜杠会保留，在网址后加空格再写 `// 备注` 即可添加注释。`#` 标签、色值和原有空行不受影响。

### Text Pro FunCode

在 **FunCode → Prompt** 下添加 **Text Pro FunCode**，也可搜索“提示词草稿”。[示例工作流](./workflows/Text_Pro_FunCode.json) 包含三个版本。点数字换页，运行后在 **Preview Any** 查看当前页去掉注释后的正文，无需加载模型。

- **试另一套提示词**　点 `+` 直接打开空白页并开始输入。想微调原稿时，点旁边的复制图标。双向箭头可在最近两页之间来回切换。切换时保留每页的光标、选区和滚动位置。
- **找回草稿**　标签只显示编号。悬停可预览，滚轮可横向浏览。点下拉箭头可按编号、名称或正文搜索。节点较窄时，收起的操作也在下拉菜单中。
- **给草稿命名**　新页从“草稿 1”开始依次编号，关闭和拖动都不改变其他编号。可在正文单独写一行 `// @title 雨夜站台` 自动取名。双击数字可手动命名，优先于正文中的标题，清空名称恢复自动命名。
- **整理草稿**　拖动数字排序，右键可固定、重命名、复制或关闭。固定页排在前面，取消固定后才能关闭。中键也可关闭，最后一页保留。下拉菜单的“恢复”可依次找回本次编辑中最近关闭的 10 页。
- **注释**　按 `Ctrl+/` 切换行注释，快捷键和输出规则与基础版相同。

**分享前请注意**　只有当前页参与执行。保存的工作流会包含所有打开的草稿、名称、顺序、固定状态和当前页。图片若嵌入工作流，也会带上这些草稿。最近关闭的记录仅在当前节点的编辑会话中保留。

### Text Compare FunCode

在 **FunCode → Prompt** 添加 **Text Compare FunCode**，也可以搜索“文本对比”。将原文接到 `text_a`，改写稿接到 `text_b`，运行后在节点里左右对照。两路 `STRING` 均需接线，输出可留空，也可把两份原文继续传给下游。

- 左侧红色表示删除，右侧绿色表示新增。斜纹空位用于对齐段落。底部箭头逐处定位差异，可关闭同步滚动。使用 Nodes 2.0 时先点一下文本区，再用滚轮阅读。
- 点击各栏右上角的复制图标可复制该侧全文，也可以选中文字后按 `Ctrl+C`。修改上游文本后需重新运行。
- [示例工作流](./workflows/Text_Compare_FunCode.json) 使用两个内置多行文本节点，无需模型。详见[文本对比说明](./prompt/Text_Compare_FunCode.md)。

### Preview Video FunCode

在 **FunCode → Video** 中添加 **Preview Video FunCode**。经典画布和 Nodes 2.0 使用同一个节点。旧版 V2 工作流打开后会自动迁移，重新保存即可使用正式版节点名。

- **本地选片**　点击 **Open Gallery** 首次进入 Input，也可切换到 Output 或「最近生成」。鼠标悬停可静音试看，单击即可在节点内播放，无需排队。Input 中的 **Upload Video** 将本机视频上传到当前目录并选中它。本地模式隐藏磁盘按钮，即使旧工作流或 API 中开启了自动保存，也只会生成临时预览。
- **上游视频**　接入 `video` 后收起 `file` 和 **Open Gallery**，左下角立即出现磁盘按钮，首次运行前即可操作。断开连线后自动关闭保存并恢复之前的本地选择。两种模式都将原始 VIDEO 传给下游。
- **自动保存**　单击磁盘切换开关。空心表示仅预览，绿色实心表示已开启，白色勾号表示当前视频已保存。悬停可查看已保存文件的路径。点击只改变下次运行的行为，不会复制当前视频。开关随节点保存在工作流中，API 可传布尔值 `auto_save`。
- **保存路径**　`filename` 以 ComfyUI 的 `output/` 为起点。只填 `成片` 会生成 `output/成片_00001_.mp4`，填 `项目A/镜头01/成片` 会生成 `output/项目A/镜头01/成片_00001_.mp4`。目录自动创建，同目录的同名前缀自动递增编号。支持 `/` 和 `\` 分隔目录，也可以写 `%date:yyyy-MM-dd%/%width%x%height%/成片`。请使用相对路径，省略开头的 `output/`。
- **预览与下载**　自动保存关闭时，运行结果写入 `temp/funcode_preview_video/`。开启后直接播放 `output/` 中的成片。右键 **Download original video** 或 **Download video** 可通过浏览器下载当前文件。
- **视频尺寸**　拖动节点右下角可放大或缩小面板，视频保持原始比例。播放器下方独立显示原始宽高，如 `1920 × 1080 px`。有空间时同时显示可读取的帧率、帧数和时长，节点较窄时悬停信息栏查看完整内容。画面与播放控件都不会被信息栏遮挡。
- **视频管理**　沿用 Load Image FunCode 的目录导航、筛选、排序、刷新、缩略图宽高和等比例缩放。视频弹窗单独保存尺寸设置。**Rename** 保留原目录和扩展名，**Delete** 经确认后将视频移入 `input/.funcode-trash/`，关闭弹窗前可用 **Undo Delete** 逐次恢复。已保存工作流中的旧路径需要手动更新。
- **编码与兼容性**　`format` 默认输出 MP4。浏览器无法直接播放某些编码时，可选 `mp4`、`h264` 和 `re-encode` 后运行。CRF 默认为 23，越小通常画质越高。WebM 请搭配 `codec = auto`。
- **嵌入工作流**　本地加载时自动隐藏 `embed workflow`，接入上游 `VIDEO` 后恢复显示。若开关单独接了布尔值，保留对应端口。隐藏时仍按原值执行，默认开启，遵循 ComfyUI 的 `--disable-metadata` 全局设置。安装 Video Helper Suite 后，可将含工作流的预览 MP4 拖回画布恢复。分享前可在接线模式下关闭该选项并重新运行，原始视频文件不会被改写。

移植自 [elgalardi/ComfyUI-PreviewVideo](https://github.com/elgalardi/ComfyUI-PreviewVideo) 1.2.3，保留 [MIT 许可](./video/LICENSE)。使用 ComfyUI 原生视频 API 和 PyAV，已在 ComfyUI 0.49.0、前端 1.61.21 验证。更新后重启 ComfyUI 并强制刷新浏览器。

### Video Compare FunCode

在 **FunCode → Video** 中添加 **Video Compare FunCode**。**Open Gallery A / B** 首次打开均进入「最近生成」，可直接对比两版成片，也可分别从 Input 和 Output 选择原片与处理结果。若要把历史版本和上游新结果对比，可用 A 选片，将上游 VIDEO 接到 `video_b` 后运行。接线只收起该侧的本地控件，断开后恢复原选择。支持只用一路。

- **看运动**　播放中拖动分割线，双击分割线回到正中。切换并排、左右或上下排列，或用 A/B 查看完整画面。按住 Tab 临时看 B，松开恢复。声音默认关闭，点击扬声器依次监听 A、B 或静音。
- **查单帧**　点击播放器后按空格暂停，← / → 逐帧移动，按住 Shift 一次移动 10 帧。点任一侧底部的帧号可直接输入目标帧，帧号从 0 开始。滚轮联动缩放，拖动画面平移，双击画面恢复适应窗口。可选 A 或 B 的 1:1 原像素显示。F 进入全屏，Esc 退出。
- **看差异**　两路就绪后点「差异」。相同像素显示为黑色，蓝、青、黄、红依次表示变化增大。增益默认 4×，可调至 1×、2×、8× 或 16×。播放时为动态预览，暂停后用两路精确帧计算。补边不参与比较。时间、构图、曝光和编码变化都会显色，热力图不能判断哪一侧画质更好。
- **存截图**　点右上角相机，播放中的视频会暂停定位。选择 A 或 B 当前帧、拼图、滑动分割或热力图，浏览器下载 PNG。单帧始终保留原尺寸，合成图沿用方向、交换顺序和当前视区。要保存完整画面，先双击恢复适应。分割百分比按去除共同留白后的成图计算。下载文件名标明实际帧号。
- **校准与循环**　默认按时间同步，适合比较补帧前后的视频。点右上角设置可改为按帧号同步，或微调 B 偏移。正值取 B 后面的帧。时间轴限制在两路共同有效的范围。I 和 O 标记循环起止，L 开关循环，支持 0.25× 至 2× 播放。
- **画面来源**　暂停后等待下方显示“源视频帧”或“原张量帧”再检查细节。需要转码时，Input 或 Output 中完整且未改变的原片仍可用于取帧。只能从转码结果取帧时显示“编码预览帧”。精确定位失败会提示“浏览器近似帧”。浏览器无法播放某些编码时仍可用后端逐帧查看。动态播放的同步精度取决于解码性能。
- **输出**　`video_a` 和 `video_b` 分别传递原视频，空侧不执行其下游。显示交换、缩放和截取循环区间只影响播放器。临时预览位于 `temp/funcode_video_compare/`，不会写到 `output/`。工作流保存接线、选片和节点尺寸，播放状态仅本次查看有效。

详见[播放器基础功能](./video/Video_Compare_FunCode.md)和[截图导出与差异热力图](./video/Video_Compare_FunCode_Stage2.md)。

### Any LLM FunCode

- 用途：调用你配置的 LLM 服务，输出文本。
- 典型用法：设置系统提示词（可选）、用户提示词，然后执行。

## Any LLM：配置

### 1) .env（推荐）

在本项目根目录创建 `.env`（可参考 [.env.example](./.env.example)），至少填：

- `LLM_API_BASE`
- `LLM_API_KEY`
- `LLM_MODEL`

如需在节点里通过下拉快速切换多套配置，可添加多 Profile（示例见 .env.example）。

- 选择默认配置或已配置的 Profile：仅使用该配置的 `api_base`、`api_key`、`model`，面板中的值会被忽略，即使配置字段为空也不会回退到面板值。
- 选择“自定义”：使用面板中的这三个字段。

### 2) 系统提示词模板（可选）

将系统提示词文件放到项目根目录：`ComfyUI_FunCode/system_prompts/`（节点加载时自动创建）。旧目录 `llm/system_prompts/` 中的文件需移动到新目录。

- 支持：`.md` / `.txt`
- 节点下拉会自动加载目录内所有文件
- 选择 `custom`：使用面板输入框内容
- `system_prompt` 和 `user_prompt` 初始布局高度各为 120；拖动节点边框调整高度时，两个文本框均分高度变化（最低各 60）。保存工作流时记录布局高度，再次打开时恢复，不随文本长度或画布缩放增长。

### 3) 可选图片与采样参数

- 图片可不连接；初始显示 `image`，连接后自动显示下一个备用接口，最多为 `image`、`image_2` … `image_10`。断开连接后收起多余的末尾空接口。
- 图片按接口编号顺序发送；每个接口沿用原有行为，使用图像批次中的第一张图片。服务端需支持多图输入。
- 平衡采样默认值：`temperature=0.60`、`top_p=0.95`、`top_k=20`、`min_p=0.00`、`repeat_penalty=1.05`、`presence_penalty=0.00`、`frequency_penalty=0.00`。新建节点使用这些值，已有工作流保留其保存的参数。
- `top_k`、`min_p`、`repeat_penalty` 分别以 `top_k`、`min_p`、`repetition_penalty` 发送，需服务端支持。设为 `0`、`0.0`、`1.0` 时对应字段不发送，使用服务端默认行为；`presence_penalty` 和 `frequency_penalty` 始终发送。
- 更新后重启 ComfyUI 并刷新浏览器，以加载动态图片接口扩展。
