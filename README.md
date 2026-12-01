# AI Work Monitor · Windows 个人工具箱

在 Windows 上，从「我的工具」打开 **AI Monitor** 可以查看 Codex 和 Claude Code 的会话与项目 Token 用量，以及 Codex 的任务状态和剩余额度。如果刚完成的会话没有出现，可以切到 **环境检查**，确认 Monitor 能否读到对应的会话日志。还可以在工具箱里管理项目指令与 Skills、把 Git 改动交给另一个 AI 审查，或将工作环境迁移到新电脑。

**获取 Windows 版**　下载 `v0.2.0-candidate.9` 预发布版，安装 AI Work Monitor 后从「我的工具」打开监控台或环境检查。只需要桌面浮窗时，可选择同版 AI Usage Window 安装包。[下载 Windows 安装包](https://github.com/ZedekiahS/ai-work-monitor-personal/releases/tag/v0.2.0-candidate.9) · [从源码启动](#从源码启动)

## 工具怎么用

| 你想做什么 | 从哪里开始 |
| --- | --- |
| 看任务进度、找回一次会话 | 打开 **AI Monitor → 任务**。在「当前」查看主任务和子 Agent，在「历史」按关键词、来源或账号筛选，点开会话可查看「事件与回放」。 |
| 接入 Claude Code | 在 **AI Monitor → 监控设置 → 采集来源 → 添加来源** 选择 **Claude Code · 桌面端或 CLI**。路径留空使用本机配置目录，也可指定含 `projects` 的目录。环境检查可验证日志是否可读、已采集会话数和最近活动。 |
| 查还剩多少额度、哪个项目用得多 | 在 **AI Monitor → 总览** 查看 Codex 账号额度和重置时间。在 **用量** 查看各平台、项目和模型的 Token 统计。 |
| 查多少输入 Token 读自缓存 | 在 **AI Monitor → 用量** 查看缓存读取占比。报表支持按日期、平台、项目和模型筛选，同时显示有多少输入可核对。 |
| 排查会话为什么没出现 | 在任务页检查采集来源。已筛选的来源会直接带入。多个来源尚未筛选时，先选择要检查的来源。可分别查看日志文件能否打开、Monitor 中该来源的最新会话活动，以及本机 CLI 和 Hooks 状态。经「来源设置」返回任务后，可继续查看原来的筛选和页码。 |
| 查看项目使用的 MCP 配置（源码版） | 打开 **环境检查 → MCP 服务配置**，可查看 Codex、Claude Code 和 Kimi Code 的服务声明、来源文件和缺失的本机绝对路径。选择项目会同时列出用户级和项目级配置，留空只查用户级。 |
| 确认现在运行的版本，或并排打开另一版（源码版） | 在 **我的工具 → 本地运行台** 查看当前服务的版本、程序目录、实际端口、启动时间和构建提交。桌面主窗口可选择本工具箱的安装目录或已执行 `npm run build` 的源码目录，启动独立预览，再打开、重启或停止它。 |
| 核对多个 Agent 的项目规则 | 从 **我的工具 → 项目指令** 选择项目目录，在平台内比较、编辑和保存规则。不同客户端共用的文件只列一次。保存前会校验磁盘版本并备份旧内容，用户级规则只读。 |
| 管理本地 Skills | 打开 **我的工具 → 我的 Skills** 查看用户级目录，选择项目后可按客户端筛选、搜索名称或路径，并预览 `SKILL.md` 和随附文件。点击 **导入本地 Skill**，选择来源文件夹和项目内的目标目录，核对文件差异后再确认。 |
| 把改动交给另一个 AI 审查 | 打开 **我的工具 → 多 AI 协作台**，选择本地 Git 仓库、一次提交或暂存区，勾选文件并预览。桌面版点 **在 Claude 中打开**，在 Claude 确认项目并手动发送。Claude 写完后，回到协作台点 **查看审查结果**。也可复制或保存 Markdown 交给其他 AI。 |
| 换电脑或重装后迁入 AI 工作环境 | 打开 **我的工具 → AI 工作环境备份与迁移 → 导出备份**，勾选用户级或选定项目的指令、Skills 和 MCP 服务。把下载的 JSON 带到目标机器，在 **从备份恢复** 里选择目标项目、核对文件差异并恢复所选项。 |
| 调整提醒或复用一套偏好 | 进入 **AI Monitor → 监控设置 → 通知预设与偏好文件**。可导出当前的通知与刷新偏好，也可选择提醒预设或导入偏好文件，核对差异后应用。 |

左栏可以随时切换工具。在 AI Monitor 内，第二栏提供总览、任务、用量、账号与设备和监控设置。下图使用示例任务。

本地运行台将构建时记录的 Git 提交与源码工作区启动时的分支和提交分别显示。老安装包缺少构建记录时显示“未记录”。每个预览目录有自己的 Monitor 数据和 Agent 配置目录，重启会沿用预览数据。退出桌面宿主时会关闭它启动的预览服务。浏览器入口可查看当前实例的信息。

若安装版正在托盘运行，要同时打开已构建的源码桌面版，可在项目目录的新 PowerShell 窗口先运行 `$env:AIWM_USER_DATA_DIR = Join-Path $PWD 'work\desktop-profile'`，再运行 `npm run desktop`。两个桌面实例会使用各自的单实例锁。

协作台需要本机安装 Git。默认打开最新提交，合并提交显示相对第一父提交的改动。要交接仍在编辑的文件，可先在 Git 中暂存希望对方看到的版本。一份交接包最多包含 64 个文件、512 KiB 的差异。复制和保存使用同一份预览，测试记录由你填写，Token 数是按文本大小计算的粗估值。

桌面版把发给 Claude 的预览保存到项目中的 `.aiwm-handoffs/<交接编号>/`。每次交接使用独立目录。预填的提示词会请 Claude 把回复写入同目录的 `claude-review.md`。重启平台后可在协作台查看最近一次交接的结果。

环境备份支持 Codex、Claude Code、Kimi Code 和 DeepSeek Harness 的指令和目录式 Skills，包含 Skill 的图片、脚本等普通文件。项目目录留空时只扫描用户级。导出会跳过 Skill 中的 `.git` 和 `node_modules`，保留依赖清单。每包上限 512 个文件、16 MiB 原始内容。迁入前会校验 SHA-256，覆盖有差异的文件需单独确认。目标 Skill 中额外的文件会保留。客户端内置 Skills、Monitor 历史库以及 POSIX 执行权限不在迁移范围内。

备份 JSON 为明文。扫描和导出都会检查指令和 Skill 文本中的常见凭据格式。检测到疑似密钥时会提示文件位置，并阻止导出对应的指令或整个 Skill。可将该值改为环境变量引用后重新扫描，或只导出其他条目。二进制附件会原样打包，请自行核对其内容。

MCP 采用配置清单。工具从 Codex、Claude Code 和 Kimi Code 的用户或项目配置提取服务名称、传输类型及需核对的路径和认证提示，在目标机检查同名服务及本机绝对路径。服务地址、命令参数和凭据留在原机器，目标缺少的服务需在对应客户端重新配置。Codex 的 TOML 清单使用 Python 3.11+ 标准库解析（Windows 使用 `py -3`），不可用时界面会提示该来源未核对。[Codex MCP](https://learn.chatgpt.com/docs/extend/mcp?surface=cli) · [Claude Code MCP](https://code.claude.com/docs/en/mcp) · [Kimi Code MCP](https://moonshotai.github.io/kimi-code/en/customization/mcp.html)

项目指令按启动会话的客户端识别。Kimi Code CLI 可同时使用项目中的 `.kimi-code/AGENTS.md` 与 `AGENTS.md`。DeepSeek Harness 的默认约定包括 `AGENTS.md`、`CLAUDE.md` 和对应的 `.local.md` 文件；通过 Codex 或 Claude Code 使用 DeepSeek 模型时，查看对应客户端的规则。工具展示所选目录及已知用户级文件，Monitor 的会话与用量采集范围仍为 Codex 和 Claude Code。[DeepSeek Harness 指令说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/context/agent-instructions/README.zh.md) · [Kimi Code 项目指令](https://moonshotai.github.io/kimi-code/en/customization/agents)

「我的 Skills」按 Codex、Claude Code、Kimi Code CLI 和 DeepSeek Harness 的本地目录约定查找含 `SKILL.md` 的文件夹。同一物理目录只列一次，详情保留各客户端的发现路径。选择项目后，在 Skill 详情点击 **用 Codex 核对**，可以从本机 Codex 的项目清单确认它已启用、已停用或未被列出。其他客户端展示目录发现结果。扫描范围限已知目录中的文件夹式 Skills，插件、单文件 Skill 和单次会话自定义目录另行管理。打开 **浏览开源 Skills** 可前往公共目录。[Codex Skills](https://learn.chatgpt.com/docs/build-skills) · [Claude Code Skills](https://code.claude.com/docs/en/skills) · [Kimi Code CLI Skills](https://moonshotai.github.io/kimi-code/en/customization/skills) · [DeepSeek Harness 本地 Skills](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/skill/skill-filesystem/README.md)

![AI Monitor 总览，左栏切换工具，第二栏切换监控页面](docs/images/monitor-overview.png)

如果只想在桌面看剩余额度，可以从 Monitor 总览打开「用量浮窗」，也可以单独构建只查询当前账号余额的 **AI 额度窗**。查询额度需要本机 Codex 已登录。[Monitor 浮窗使用说明](docs/USAGE_WIDGET.md) · [独立额度窗](apps/quota-window/README.md)

## 从源码启动

准备 Windows x64 和 Node.js 24 或更高版本。在包含此 README 的仓库根目录打开 PowerShell，首次运行以下命令。

```powershell
npm ci
npm run build
npm run desktop:prepare
npm run desktop
```

`desktop:prepare` 下载本项目锁定版本的 Electron。之后可直接用 `npm run desktop` 打开「我的工具」。关闭主窗口后，Monitor 会继续在托盘采集。要完全退出，在托盘菜单选择「退出并停止本产品采集」。

桌面端优先使用 `127.0.0.1:4318`，端口被占用时自动切换到空闲的本机端口。再次打开监控台或浮窗会回到同一桌面实例。

在 Windows 上核对 Codex Skills、检查环境和查询额度时，平台会使用 `CODEX_CLI_PATH` 显式指定的程序。未指定时，平台先查找 PATH，再从当前用户已安装的官方 Codex 桌面包中查找自带的 CLI。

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

开发本机服务使用 `npm run dev`。制作 Windows 安装包使用 `npm run package:win`，输出目录为 `release/`。打包时需提供与 Node 运行时版本一致的官方许可证，脚本会读取 `node.exe` 同目录的 `LICENSE`，也可通过 `AIWM_NODE_LICENSE` 指定路径。未配置代码签名证书时会生成未签名安装包。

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
