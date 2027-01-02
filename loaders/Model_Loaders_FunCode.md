# 用模型图库加载模型与选择 Embedding

三个独立选择器和两个整合节点都位于 `FunCode/Loaders`。在画布空白处双击，输入节点名称即可添加。模型文件需要事先放在 ComfyUI 已注册的目录中。

|节点|可选目录|输出|用途|
|---|---|---|---|
|Checkpoint Loader FunCode|`checkpoints`|`MODEL`、`CLIP`、`VAE`|从一个完整文件加载采样、文本编码和解码需要的组件|
|Diffusion Model Loader FunCode|`diffusion_models`，含已注册的 `unet`|`MODEL`|加载独立扩散模型，文本编码器与 VAE 另接|
|Embedding Selector FunCode|`embeddings`|`embedding`，类型为 `STRING`|把嵌入语法传给提示词拼接或编码节点|

## 在一个节点里选择主模型和 LoRA

|适用情况|整合节点|输出从上到下|
|---|---|---|
|单独存放扩散模型，文本编码器与 VAE 另接|[Diffusion + LoRA Stack FunCode 示例](../workflows/Diffusion_LoRA_Stack_FunCode.json)|`model`、`trigger_word`、`loaded_loras`、`base_model`|
|使用含 CLIP 和 VAE 的完整模型|[Checkpoint + LoRA Stack FunCode 示例](../workflows/Checkpoint_LoRA_Stack_FunCode.json)|`model`、`clip`、`vae`、`trigger_word`、`loaded_loras`、`base_model`|

1. 在顶部选择主模型。扩散模型的 `weight_dtype` 可先保留 `default`，Checkpoint 版自动提供 CLIP 和 VAE。
2. 点下方「选择 LoRA」连续添加，再关闭图库。可按住 Alt 单击复选框单独试用一行，点击 ∿ 编辑强度曲线。用法与[独立 LoRA 栈](LoRA_Stack_Model_Only_FunCode.md)相同。空列表也可以运行。
3. 将 `model` 接到采样器。需要对照时，固定种子和提示词，改接 `base_model`。这个输出保留进入当前节点时已有的处理，包括上游 LoRA。两条分支共享未叠加当前栈的主模型。Checkpoint 的 `clip` 和 `vae` 不受 LoRA 影响。
4. `trigger_word` 包含匹配的动态行触发词。`loaded_loras` 只列出匹配的静态行和非零水平线。详见[标签与曲线说明](LoRA_Stack_Model_Only_FunCode.md)。

**外接已有模型**　接入左侧 `model` 后，顶部改为「使用外接 MODEL」，本地选择和精度暂停使用。断开后恢复。Checkpoint 版若还要从本节点输出 CLIP 或 VAE，请把所需组件一并接到对应输入。只需 MODEL 时可以不接这两个组件。若想改回本地 Checkpoint，请同时断开外部组件。

**外接静态栈**　两种节点都能接 `lora_stack`，先处理外接行，再处理内部列表。相同路径以内置行的设置为准。

**切换主模型**　会保留列表、顺序、开关、配色、权重与曲线。原有 LoRA 预设可在三种栈节点间共用，应用预设不会更换主模型。图库筛选由用户控制。双方资料标注了可识别且明显不同的基础系列时，行内会列出两侧标注，供核对。没有提示也不保证兼容，请结合实际加载结果判断。

扩散模型示例用于预览触发词与静态标签。Checkpoint 示例已连接正负提示词、采样器、VAE 和图片预览，默认按 SD 1.5 设置。两个示例均不附带模型文件。

## 选择、预览与更换

1. 点击节点的选择按钮，图库会直接打开可选类别。左栏可以展开目录，顶部支持按名称或路径搜索、调整卡片大小和排序。可用「仅收藏」和「基础模型」缩小范围。
2. 点击一张卡片，再点「使用」。单选节点会立即返回画布。点「取消」保留原选择。其他页签可以预览、收藏、编辑和复制，不能把其他类别的文件选入此节点。
3. 鼠标移到节点上的名称，查看原始相对路径和图片或视频。复制图标会复制模型名或嵌入语法。滚轮和按住鼠标中键拖动分别沿用画布缩放和平移。
4. 点击名称或「更换」重新打开图库。绿色「已选中」标记指出当前模型。「定位已选」会清除关键词、仅收藏和基础模型筛选，展开目录并滚动到该卡片。文件丢失时，点击「更换」选新文件。
5. 按 Esc 退出当前层。卡片等待确认时，先取消确认，再按一次关闭图库。刚点过目录也可以直接按 Esc 关闭。

节点与 [LoRA 栈](LoRA_Stack_Model_Only_FunCode.md) 使用同一套图库资料。保存显示名称或导入备份后，节点会显示「目录 / 显示名称」。文件名和模型目录保持原样。图库设置中的 JSON 导入导出可迁移这些资料，模型文件和预览素材需另外备份。

## 独立节点示例

### 完整 Checkpoint 与 Embedding

打开 [Checkpoint 与 Embedding 工作流](../workflows/Checkpoint_Embedding_FunCode.json)，选择一份完整 Checkpoint 和兼容的 Embedding，在「提示词 + Embedding」中填写文本。示例按 SD 1.5 设置为 512 × 512、20 步。运行后可查看拼接结果和生成预览。

- `MODEL` 接 KSampler 的 `model`。需要 LoRA 时，可在中间串入 LoRA Stack Model Only FunCode。
- `CLIP` 同时接正向和负向 CLIP Text Encode。`VAE` 接 VAE Decode。
- 嵌入语法通过 String Concatenate 与提示词拼接，分隔符保留一个空格。若使用负向嵌入，请将它接入负向提示词分支。

Checkpoint 节点通过 ComfyUI 原生 `CheckpointLoaderSimple` 读取文件。图库按已注册目录分类，只有实际加载时才能确认模型是否含有可用的 CLIP 和 VAE。缺少组件时，请检查所用文件的类型。

### 独立扩散模型与 LoRA 栈

打开 [扩散模型与 LoRA 栈工作流](../workflows/Diffusion_Model_Loader_FunCode.json)，先选扩散模型，再把兼容的 LoRA 添加到中间的栈。运行后查看右侧的触发词与已加载标签。这个示例只做加载和文本预览。

`weight_dtype` 的可选项来自当前 ComfyUI 的原生 `UNETLoader`，建议先保留 `default`。继续出图时，把栈的 `model` 接入采样器，并按模型架构另接匹配的文本编码器、VAE 和潜空间输入。

## 嵌入语法和路径

- 选中 `风格/Harbor.v1.safetensors` 时，节点输出和复制按钮都给出 `embedding:风格/Harbor.v1`。保留子目录和名称中的版本号。圆括号会按提示词语法转义。
- ComfyUI 自动尝试的后缀依次为 `.safetensors`、`.pt` 和 `.bin`。同一位置有同名文件时，必要的扩展名会保留。例如同时存在 `Harbor.v1.safetensors` 和 `Harbor.v1.pt`，选择后者将得到 `embedding:风格/Harbor.v1.pt`。
- 节点输出一段文字。能否使用嵌入取决于文本编码器及嵌入维度。路径含空格、`<` 或 `[` 时，部分 CLIP 分词器可能截断名称，面板会提示。建议在文件系统中使用兼容的目录和文件名，再刷新图库并重新选择。只改图库显示名称无法改变解析结果。

## 工作流和接口

工作流按类别保存带扩展名的相对路径，路径分隔符统一为 `/`。复制 Checkpoint 或扩散模型时取得的是无目录、无扩展名的原始模型名。通过 API 提交时，请使用下表中的参数。

|节点类型 ID|本地模型参数示例|
|---|---|
|`CheckpointLoaderFunCodeNode`|`{"ckpt_name":"SD15/Model.safetensors"}`|
|`DiffusionModelLoaderFunCodeNode`|`{"unet_name":"Base/Model.safetensors","weight_dtype":"default"}`|
|`EmbeddingSelectorFunCodeNode`|`{"embedding_name":"风格/Harbor.v1.safetensors"}`|
|`DiffusionLoraStackFunCodeNode`|`{"unet_name":"Base/Model.safetensors","weight_dtype":"default","stack_config":"{}"}`|
|`CheckpointLoraStackFunCodeNode`|`{"ckpt_name":"SD15/Model.safetensors","stack_config":"{}"}`|

整合节点的 `stack_config` 使用原 LoRA 栈的 JSON 字符串格式。传入上游 `model` 连线后，可省略本地路径与精度。

模型选择框没有外接插口。迁移工作流时，在目标机器的同一模型类别下保留相对路径即可。未选择、文件不存在、路径越界或精度无效时，相关分支会在排队校验时提示。升级插件后重启 ComfyUI，并在浏览器按 Ctrl + F5 刷新。
