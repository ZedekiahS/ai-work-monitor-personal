# AI Work Monitor · Windows 与 macOS 个人工具箱

从「我的工具」打开 **AI Monitor** 可以查看 Codex 和 Claude Code 的会话与项目 Token 用量，以及 Codex 的任务状态和剩余额度，也可以按聊过的内容搜索历史对话，查看 AI 工具占用的 CPU 和内存。如果刚完成的会话没有出现，可以切到 **环境检查**，确认 Monitor 能否读到对应的会话日志。还可以在工具箱里管理项目指令、Skills 与 MCP 服务，引用当前项目的历史会话，检查 Codex 给你的是不是你选的模型，将工作环境迁移到新电脑，或让桌宠在桌面上告诉你 AI 做到哪了。

**下载 v0.2.7 正式版**　[Windows x64 安装包](https://github.com/ZedekiahS/ai-work-monitor-personal/releases/download/v0.2.7/AI.Work.Monitor.Setup.0.2.7.exe) · [Mac 安装包（Apple 芯片）](https://github.com/ZedekiahS/ai-work-monitor-personal/releases/download/v0.2.7/AI.Work.Monitor-0.2.7-mac-arm64.dmg) · [Mac 安装包（Intel）](https://github.com/ZedekiahS/ai-work-monitor-personal/releases/download/v0.2.7/AI.Work.Monitor-0.2.7-mac-x64.dmg) · [发行说明和 SHA-256 校验值](https://github.com/ZedekiahS/ai-work-monitor-personal/releases/tag/v0.2.7)

**安装**　Windows 用户运行安装程序，然后从开始菜单打开 **AI Work Monitor**。Mac 用户可在“关于本机”查看芯片，下载对应的磁盘映像，把 **AI Work Monitor** 拖入“应用程序”后再启动。[从源码启动](#从源码启动)

**Mac 首次打开**　两个 Mac 安装包均使用临时签名，未经 Apple 公证，第一次打开时系统会提示无法验证开发者，这是预期行为。按以下步骤放行一次即可：

1. 先把 **AI Work Monitor** 拖入“应用程序”，再从“应用程序”双击打开。如果从磁盘映像或“下载”文件夹直接打开，本产品会提示先移动，否则之后写入的 Hook 和会话引用路径会失效。
2. 看到“无法打开”的提示后点 **完成**，然后打开 **系统设置 → 隐私与安全性**，在“安全性”一栏点 **仍要打开**，输入 Mac 登录密码确认。macOS 15 起不能再用右键“打开”跳过这一步。[Apple 的说明](https://support.apple.com/zh-cn/102445)
3. 首次启动和每次升级后，系统可能询问是否允许访问钥匙串中的“Safe Storage”。请输入登录密码并点 **始终允许**。如果点了“拒绝”，本产品会提示无法读取钥匙串并退出，重新打开后选择“始终允许”即可，监控记录不受影响。

从访达打开时，Monitor 会读取登录 Shell 的 PATH，所以通过 Homebrew、nvm、volta 等安装的 `codex` 和 `claude` 都能找到。

## 工具怎么用

| 你想做什么 | 从哪里开始 |
| --- | --- |
| 看任务进度、找回一次会话 | 打开 **AI Monitor → 任务**。在「当前」查看主任务和子 Agent，在「历史」按关键词、来源或账号筛选，点开会话可查看「事件与回放」。 |
| 找出以前在哪次对话里聊过某件事 | 打开 **AI Monitor → 任务 → 搜索对话**，输入当时聊过的内容，如报错、文件名或中文关键词。多个关键词用空格隔开。点匹配的原文可看前后几条消息，点标题可打开会话。首次使用会先为历史会话建立索引。 |
| 接入 Claude Code | 在 **AI Monitor → 监控设置 → 采集来源 → 添加来源** 选择 **Claude Code · 桌面端或 CLI**。路径留空使用本机配置目录，也可指定含 `projects` 的目录。环境检查可验证日志是否可读、已采集会话数和最近活动。 |
| 查还剩多少额度、哪个项目用得多 | 在 **AI Monitor → 总览** 查看 Codex 账号额度和重置时间。在 **用量与额度 → 趋势** 查看各平台、项目和模型的 Token 统计，活动热力图可按天或按星期与小时查看。 |
| 看 AI 工具占了多少 CPU 和内存 | 打开 **AI Monitor → 电脑占用**，查看 Codex、Claude、各个 MCP 服务，以及 AI 启动的命令各占多少。启动它们的程序退出后仍在运行的进程，会列在「可能残留的后台进程」中，可按 PID 到任务管理器或活动监视器里结束。 |
| 找出哪些会话最耗额度 | 打开 **AI Monitor → 用量与额度 → 耗额度排行**，查看各会话的 Token 消耗和可能的原因，点开会话可继续排查。 |
| 导出用量明细 | 在 **AI Monitor → 用量与额度 → 报表** 选好时间和筛选条件，点 **导出**。可导出当前表格（CSV），或按周期、工具、项目和模型拆分的明细（CSV 或 JSON）。 |
| 查多少输入 Token 读自缓存 | 在 **AI Monitor → 用量与额度** 查看缓存读取占比。报表支持按日期、平台、项目和模型筛选，同时显示有多少输入可核对。 |
| 排查会话为什么没出现 | 在任务页检查采集来源。已筛选的来源会直接带入。多个来源尚未筛选时，先选择要检查的来源。可分别查看日志文件能否打开、Monitor 中该来源的最新会话活动，以及本机 CLI 和 Hooks 状态。经「来源设置」返回任务后，可继续查看原来的筛选和页码。 |
| 核对多个 Agent 的项目规则 | 从 **我的工具 → 项目指令** 选择项目目录，在平台内比较、编辑和保存规则。项目列表显示 Codex 桌面版中的项目名，可按名称或路径搜索；Claude 临时工作区单独分组，有标题的会话显示标题。不同客户端共用的文件只列一次。保存前会校验磁盘版本并备份旧内容。用户级规则（如 `~/.codex/AGENTS.md`、`~/.claude/CLAUDE.md`）默认只读，确认解锁后可在平台内编辑，保存时也会备份。 |
| 管理本地 Skills | 打开 **我的工具 → 我的 Skills** 查看用户级目录，选择项目后可按客户端筛选、搜索名称或路径，并预览 `SKILL.md` 和随附文件。点击 **导入本地 Skill**，选择来源文件夹和项目内的目标目录，核对文件差异后再确认。 |
| 查看或停用 MCP 服务 | 打开 **我的工具 → MCP 管理**，集中查看 Codex、Claude Code 和 Claude 桌面版配置的服务，并按需启用或停用。Claude Code 按项目开关，需先打开项目。密钥默认隐藏。 |
| 怀疑 Codex 悄悄换了模型，或想比较各家模型的强项 | 打开 **我的工具 → 模型测试**。「模型体检」用你登录的 Codex 发 8 次固定的请求，从官方换模型提示、返回的模型名、数字指纹、糖果题和思考量五条线索看有没有异常；会消耗 Codex 额度，开始前会显示预计用量。「六维图」用 Arena 公开盲测榜的成绩画图，最多叠 3 个模型，不耗额度。「去哪测」按你想知道的事列出现成的榜单和检测网站。 |
| 在当前对话里引用另一个 AI 的原话 | 从 **我的工具 → 只读会话引用** 填写项目目录，点 **配置只读会话引用**。把对应片段加入该项目的 Codex 或 Claude Code 配置，按客户端提示启用服务。此后可直接在对话里说“找出本项目 Claude Code 里提到缓存占比的会话，引用助手的原话并注明时间”。 |
| 换电脑或重装后迁入 AI 工作环境 | 打开 **我的工具 → 环境备份与迁移 → 导出备份**，勾选用户级或选定项目的指令、Skills 和 MCP 服务。把下载的 JSON 带到目标机器，在 **从备份恢复** 里选择目标项目、核对文件差异并恢复所选项。 |
| 额度快用完或花费超预算时收到提醒 | 进入 **AI Monitor → 监控设置 → 额度与预算提醒**。默认开启：Codex（命令行和桌面版）与 Claude 的额度低于提醒线、用完，或按最近用量预计会在重置前用完时，发一次系统通知；额度重置时也会提醒（Codex 到原定重置时间就提醒；Claude 要等读到额度回升，会晚一些；可改为只在低于提醒线后提醒或关闭）；Codex 周额度在 24 小时内重置、但还剩 30% 以上没用时也会提醒一次（比例可改，留空关闭）；还可设置每日、每月的估算费用预算，到 80% 和 100% 时提醒。免打扰时段内不提醒。需要从桌面版 Monitor 运行才会弹出系统通知。 |
| 清理项目中的测试产物或重复图片 | 打开 **我的工具 → 空间清理**，先扫描并核对来源，再勾选文件移入同盘隔离区。从 **隔离记录** 可恢复到原位置。隔离不释放磁盘空间，永久删除需再次确认且无法撤销。 |
| 知道有没有新版本 | 安装版默认启动时及每 6 小时检查 GitHub 正式版。在 **应用设置 → 版本更新** 可立即检查或关闭自动检查。v0.2.6 正式版的入口在 **AI Monitor → 监控设置 → 版本更新**。 |
| 安装更新 | 安装版提示新版后，保存工作，点 **立即更新 → 更新并重启**。下载时可取消，校验通过后自动安装并重启。Windows 支持当前用户安装，Mac 需从可写的“应用程序”文件夹启动。 |
| 手动升级或从 v0.2.6 升级 | 点 **手动下载**（v0.2.6 为 **下载新版**），下载适合本机的安装包。从托盘或菜单栏退出应用，在 Windows 运行安装程序覆盖安装，或在 Mac 将新版拖入“应用程序”替换旧版。无需卸载或清除数据。 |
| 让桌宠在桌面上演出 AI 的状态 | 打开 **我的工具 → 桌宠**，点 **放到桌面**。GPT 娘跟随 Codex，Claude 娘跟随 Claude，各自可以拖到任意位置：放在屏幕下面三分之一会落到任务栏上，放在中间或上面会停在空中，放到最上面还会先害怕一下。没有任务时会沿任务栏走动，也会走到或飞到旁边的屏幕，碰到另一位会打招呼、击掌，对方在忙就安静等着；不想让她们动，可以勾选「固定位置」。她们会显示思考、写代码、完成、失败、等你确认、额度不足和休息提醒，点一下跳到 Codex 或 Claude 里的那个对话，同时有多个时先选一个；客户端没装或找不到那个对话时，打开平台里的任务页。没有任务时可以摸头，快速左右摇晃会晕，把两位拖到一起会互相打招呼。有事时会用气泡跟你说一句，闲着时两位也会互相聊天，只有一位时会自言自语；台词是写好的，不联网、不消耗额度，可以调成不说话、偶尔或经常。每只的大小和形象可以分别改，透明度一起调，也能直接使用 Codex 宠物。Claude 等你批准的提醒默认关闭，需在这一页开启。自己画形象请看[图片格式](docs/PET_SKINS.md)。 |
| 用电脑太久时提醒休息 | 进入 **AI Monitor → 监控设置 → 休息提醒** 开启（默认关闭）。按实际动键盘鼠标的时间计时，默认连续用满 50 分钟提醒一次，离开 5 分钟后重新计时，两个时长都可以改。AI 自己运行的时间不计入，免打扰时段内不提醒。需要从桌面版 Monitor 运行。只读取距上次操作的时长，不读取按键内容，也不保存使用记录。 |
| 调整提醒或复用一套偏好 | 进入 **AI Monitor → 监控设置 → 通知预设与偏好文件**。可导出当前的通知与刷新偏好，也可选择提醒预设或导入偏好文件，核对差异后应用。 |

默认首页「我的工具」显示今日 Token、正在运行和待处理的任务数。点「编辑」可排序或隐藏工具。Ctrl+K（Mac 为 ⌘K）仍可搜索隐藏的工具。

左侧底部的「应用设置」管理启动、关闭、窗口位置、缩放和工具布局。安装版可在「常规」或托盘菜单中切换开机自启。选择「仅在托盘运行」后，登录时不打开主窗口、桌宠和浮窗。关闭主窗口默认继续监控，可改成退出或每次询问。选择恢复上次页面时，只记页面名，不保存查询参数或会话编号。

演示模式只展示任务数量，收起桌宠和用量浮窗，暂停桌面通知。退出演示后恢复原窗口，待处理的通知继续投递。应用存储只允许清理本应用的网页缓存，保留数据库、设置、备份和隔离文件。

采集来源、刷新间隔和各类提醒在「AI Monitor → 监控设置」。下图使用示例数据。

![「我的工具」首页，左侧导航切换监控页面和管理工具](docs/images/home.png)

环境备份支持 Codex、Claude Code、Kimi Code 和 DeepSeek Harness 的指令和目录式 Skills，包含 Skill 的图片、脚本等普通文件。项目目录留空时只扫描用户级。导出会跳过 Skill 中的 `.git` 和 `node_modules`，保留依赖清单。每包上限 512 个文件、16 MiB 原始内容。迁入前会校验 SHA-256，覆盖有差异的文件需单独确认。目标 Skill 中额外的文件会保留。客户端内置 Skills、Monitor 历史库以及 POSIX 执行权限不在迁移范围内。

会话引用通过本机 stdio MCP 连接，配置中的程序和数据库路径属于当前机器。请从所选项目根目录打开客户端，将配置保存在该项目中。Monitor 需要已采集要引用的来源。服务按项目、设备和来源核对会话，提供 `list_project_sessions` 和 `read_project_session`。搜索可匹配标题、会话编号和可见消息，按 `nextOffset` 继续翻页。支持 MCP 资源的客户端也可按会话引用 `aiwm://sessions/…`。

引用包含可核对的用户或助手消息、角色和时间。Claude Code 正文来自本机已索引并通过校验的日志；来源不可读时会注明只有会话信息。文本沿用导出的脱敏规则，长消息注明截断。被选中返回的引文会进入当前客户端的模型上下文。

备份 JSON 为明文。扫描和导出都会检查指令和 Skill 文本中的常见凭据格式。检测到疑似密钥时会提示文件位置，并阻止导出对应的指令或整个 Skill。可将该值改为环境变量引用后重新扫描，或只导出其他条目。二进制附件会原样打包，请自行核对其内容。

MCP 采用配置清单。工具从 Codex、Claude Code 和 Kimi Code 的用户或项目配置提取服务名称、传输类型及需核对的路径和认证提示，在目标机检查同名服务及本机绝对路径。服务地址、命令参数和凭据留在原机器，目标缺少的服务需在对应客户端重新配置。Codex 的 TOML 清单使用 Python 3.11+ 标准库解析（Windows 使用 `py -3`），不可用时界面会提示该来源未核对。[Codex MCP](https://learn.chatgpt.com/docs/extend/mcp?surface=cli) · [Claude Code MCP](https://code.claude.com/docs/en/mcp) · [Kimi Code MCP](https://moonshotai.github.io/kimi-code/en/customization/mcp.html)

项目指令按启动会话的客户端识别。Kimi Code CLI 可同时使用项目中的 `.kimi-code/AGENTS.md` 与 `AGENTS.md`。DeepSeek Harness 的默认约定包括 `AGENTS.md`、`CLAUDE.md` 和对应的 `.local.md` 文件；通过 Codex 或 Claude Code 使用 DeepSeek 模型时，查看对应客户端的规则。工具展示所选目录及已知用户级文件，Monitor 的会话与用量采集范围仍为 Codex 和 Claude Code。[DeepSeek Harness 指令说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/context/agent-instructions/README.zh.md) · [Kimi Code 项目指令](https://moonshotai.github.io/kimi-code/en/customization/agents)

「我的 Skills」按 Codex、Claude Code、Kimi Code CLI 和 DeepSeek Harness 的本地目录约定查找含 `SKILL.md` 的文件夹。同一物理目录只列一次，详情保留各客户端的发现路径。选择项目后，在 Skill 详情点击 **用 Codex 核对**，可以从本机 Codex 的项目清单确认它已启用、已停用或未被列出。其他客户端展示目录发现结果。扫描范围限已知目录中的文件夹式 Skills，插件、单文件 Skill 和单次会话自定义目录另行管理。打开 **浏览开源 Skills** 可前往公共目录。[Codex Skills](https://learn.chatgpt.com/docs/build-skills) · [Claude Code Skills](https://code.claude.com/docs/en/skills) · [Kimi Code CLI Skills](https://moonshotai.github.io/kimi-code/en/customization/skills) · [DeepSeek Harness 本地 Skills](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/skill/skill-filesystem/README.md)

![AI Monitor 总览，查看额度、正在运行的任务和今日用量](docs/images/monitor-overview.png)

![搜索对话，按聊过的内容查找历史会话](docs/images/session-search.png)

![桌宠页面，选择形象、大小和说话频率](docs/images/desktop-pet.png)

如果只想在桌面看剩余额度，可以从 Monitor 总览打开「用量浮窗」，也可以单独构建只查询当前账号余额的 **AI 额度窗**。查询额度需要本机 Codex 已登录。[Monitor 浮窗使用说明](docs/USAGE_WIDGET.md) · [独立额度窗](apps/quota-window/README.md)

## 从源码启动

准备 Windows x64 或 macOS，以及 Node.js 24 或更高版本。在包含此 README 的仓库根目录打开终端，首次运行以下命令。

```powershell
npm ci
npm run build
npm run desktop:prepare
npm run desktop
```

`desktop:prepare` 下载本项目锁定版本的 Electron。之后可直接用 `npm run desktop` 打开「我的工具」。关闭主窗口后仍会采集；在 macOS 菜单栏或 Windows 托盘可重新打开。要完全退出，在对应菜单选择「退出并停止本产品采集」。

桌面端优先使用 `127.0.0.1:4318`，端口被占用时自动切换到空闲的本机端口。再次打开监控台或浮窗会回到同一桌面实例。

核对 Codex Skills、检查环境和查询额度时，平台会使用 `CODEX_CLI_PATH` 显式指定的程序。未指定时，平台先查找 PATH，再从当前用户已安装的官方 Codex 桌面包中查找自带的 CLI。

从源码启动浏览器版时，运行 `npm start` 并打开终端打印的完整本机链接。浏览器版默认固定使用 4318；需要系统分配空闲端口时，先在 PowerShell 中设置 `$env:AIWM_PORT = '0'`。启动链接含访问凭据，请仅在本机使用。

## 数据与共享

个人客户端默认在本机保存任务、用量和部分会话文本。本机数据库和备份可能含有私人对话。Hooks 默认关闭，需要更细的任务状态时可自行启用。环境检查中的「运行 Codex 诊断」由用户手动触发，包含网络连接检查。[隐私与共享范围](docs/PRIVACY_AND_SHARING.md) · [Hooks 设置](docs/HOOKS.md) · [历史与备份恢复](docs/HISTORY_RECOVERY.md)

账号剩余额度按账号和额度窗口分别展示，缺失或过期时显示未知。Token 总量按输入加输出计算，缓存输入和推理 Token 已分别包含在对应项中。任务缺少状态证据时也会显示未知。[用量统计口径](docs/USAGE_RECONCILIATION.md) · [能力与限制](docs/CAPABILITIES.md)

要跨电脑查看自己的用量，可自建本人同步服务，每台设备单独配对。加入公司空间时，由本人选择共享范围，发送的是授权元数据，对话正文、代码和登录凭据留在本机。此开源仓库提供个人客户端、本人同步服务和员工连接器，企业管理后台、跨员工统计与审计在独立的企业版仓库维护。[本人同步服务](packages/sync-service/README.md) · [连接第二台电脑](docs/SECOND_DEVICE.md)

## 开发与打包

完成上述构建后，可运行以下检查。

```powershell
npm run typecheck:ui
npm test
npm run test:ui
npm run test:local-http
```

开发本机服务使用 `npm run dev`。在 Mac 上运行 `npm run package:mac`，会在 `release/` 中生成与构建机架构相同的 DMG。安装后收藏的会话引用配置应在应用已移入“应用程序”后生成。

制作 Windows 安装包使用 `npm run package:win`，输出目录为 `release/`。打包时需提供与 Node 运行时版本一致的官方许可证，脚本会读取 `node.exe` 同目录的 `LICENSE`，也可通过 `AIWM_NODE_LICENSE` 指定路径。未配置代码签名证书时会生成未签名安装包。

<details>
<summary>开发本人同步服务</summary>

本人同步服务使用独立依赖、PostgreSQL 18、可信 HTTPS 和独立凭据。在仓库根目录运行以下命令构建并测试。

```powershell
npm run build:protocol
npm ci --prefix packages/sync-service
npm run build --prefix packages/sync-service
npm run test:personal-sync
```

</details>

有关个人版与企业版的源码拆分、浮窗验证和现场验收范围，见[源码拆分记录](docs/REPOSITORY_SPLIT.md)与[浮窗验证记录](docs/WIDGET_ACCEPTANCE.md)。

## 许可证

个人版项目代码采用 MIT 许可证，第三方组件适用各自的许可证。[MIT 许可证](LICENSE) · [第三方声明](THIRD_PARTY_NOTICES.md)

## 桌宠形象

内置的 GPT 娘和 Claude 娘是本项目自己绘制的占位图，参考社区流传的形象，原设为 ZipZipPipe。这是非官方同人内容，与 OpenAI、Anthropic 无关，也不代表原设作者的认可。角色形象的权利归原设作者，不在本项目的 MIT 许可范围内；用于商业用途前，请先征得原作者同意。
