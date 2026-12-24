# 桌宠图片格式

给画立绘的人或 AI 看。桌宠工具直接读取 [Codex 宠物格式](https://github.com/openai/skills/blob/main/skills/.curated/hatch-pet/references/codex-pet-contract.md)，所以同一份图既能给 Codex 用，也能给本平台用。平台自己的动作放在另一张图里，Codex 会忽略它。

## 文件夹

每个角色一个文件夹，放到 `~/.codex/pets/` 下（Windows 是 `C:\Users\你的用户名\.codex\pets\`）：

```text
gpt-girl/                 只用小写字母、数字和连字符
├── pet.json
├── spritesheet.webp      必需：九种标准动作
└── actions.webp          可选：平台扩展动作
```

```json
{
  "id": "gpt-girl",
  "displayName": "GPT 娘",
  "description": "白发龙角的 GPT 娘",
  "spritesheetPath": "spritesheet.webp",
  "aiWorkMonitor": {
    "spritesheetPath": "actions.webp",
    "actions": [
      { "name": "tired", "frames": 6 },
      { "name": "break", "frames": 6, "ms": 160 },
      { "name": "sleep", "frames": 4, "ms": 600 }
    ]
  }
}
```

没有扩展动作时，整段 `aiWorkMonitor` 不写。

## 标准图：1536×1872，8 列 9 行

每格 192×208 像素，PNG 或 WebP，背景透明。每行从左往右放，没用到的格子保持完全透明。不要画网格线、文字或格子外的阴影。

| 行 | 动作 | 帧数 | 平台在什么时候播放 |
|---|---|---|---|
| 1 | idle 待机 | 6 | 没有任务 |
| 2 | running-right | 8 | 被向右拖动 |
| 3 | running-left | 8 | 被向左拖动 |
| 4 | waving 挥手 | 4 | 摸头、休息提醒、随机小动作 |
| 5 | jumping 跳跃 | 5 | 任务完成、额度恢复 |
| 6 | failed 失败 | 8 | 任务失败、额度快用完 |
| 7 | waiting 等待 | 6 | 等你批准或回答 |
| 8 | running 干活 | 6 | 写代码、跑命令（不是跑步） |
| 9 | review 查看 | 6 | 思考、查资料 |

也接受 Codex 第二版的 8 列 11 行（1536×2288），多出的两行平台不使用。

## 扩展图：1536 宽，几个动作就几行

格子同样是 192×208，8 列。`actions` 里的第 1 项对应第 1 行，依次往下，图片高度必须是 `208 × 动作数`。

- `name`：只能用下表的名字，每个名字用一次。
- `frames`：这一行用了几格，1–8。
- `ms`：每帧毫秒数，60–2000，不写就是 150。

画了就用扩展动作，没画就用右边的标准动作代替，所以可以一个一个补。

| name | 画面 | 没画时用 |
|---|---|---|
| `tired` | 额度快用完，没精神 | failed |
| `reset` | 额度恢复，重新有活力 | jumping |
| `break` | 伸懒腰，提醒你休息 | waving |
| `sleep` | 打瞌睡 | idle（放慢） |
| `petted` | 被摸头，开心 | waving |
| `thinking` | 托腮思考 | review |
| `reading` | 翻书、查资料 | review |
| `coding` | 敲键盘写代码 | running |
| `command` | 盯着小屏幕跑命令 | running |
| `waiting_approval` | 举牌等你批准 | waiting |
| `waiting_user` | 举手等你回答 | waiting |
| `done` | 庆祝完成 | jumping |
| `stretch` | 待机时随机：伸展 | waving |
| `play` | 待机时随机：自己玩，例如喝茶 | waving |
| `handoff_give` | 把活交给另一位（下一版启用） | — |
| `handoff_take` | 接过另一位的活（下一版启用） | — |

建议先画 `tired`、`break`、`sleep`，这三个用标准动作代替时最不像。

## 画的时候注意

- 桌面上默认只有约 129×140 像素，表情和道具要画大，缩小后仍能看清。
- 所有动作里脸、比例、配色、线条粗细保持一致，脚底落在同一高度，切换动作时才不会跳动。
- 状态文字、任务数和额度由平台显示，图里不要画。
- 对话框、感叹号之类的符号要贴着角色画，别飘到旁边的格子里。
- 每张图不超过 32 MB。

放好后打开「我的工具 → 桌宠」，在「形象」里选择。图片尺寸不对时，平台会继续用内置形象，并在页面上说明原因。
