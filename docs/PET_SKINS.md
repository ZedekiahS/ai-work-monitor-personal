# 桌宠图片格式

给画立绘的人或 AI 看。桌宠工具直接读取 [Codex 宠物格式](https://github.com/openai/skills/blob/main/skills/.curated/hatch-pet/references/codex-pet-contract.md)，所以同一份图既能给 Codex 用，也能给本平台用。平台自己的动作放在另一张图里，Codex 会忽略它。

## 文件夹

每个角色一个文件夹。九种标准动作画全了，就放到 `~/.codex/pets/` 下（Windows 是 `C:\Users\你的用户名\.codex\pets\`），Codex 和平台都能用。还没画全的，放到平台自己的形象文件夹，在「我的工具 → 桌宠 → 打开形象文件夹」里，免得 Codex 读到不完整的图。

```text
gpt-girl/                 只用小写字母、数字和连字符
├── pet.json
├── spritesheet.webp      九种标准动作，没画全时可以先不放
└── actions.webp          平台扩展动作，有标准图时可以不放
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

## 还没画全时：只交关键姿势

不必等九行全部画完。把画好的姿势拼成一张图，每格 192×208（或两倍的 384×416），再在 `pet.json` 里写每个动作依次播放哪几格：

```json
{
  "id": "gpt-girl",
  "displayName": "GPT 娘",
  "aiWorkMonitor": {
    "spritesheetPath": "poses.webp",
    "columns": 3,
    "actions": [
      { "name": "idle", "cells": [0, 2, 0, 1], "ms": [1600, 120, 400, 1200] },
      { "name": "sleep", "cells": [11], "motion": "sway" }
    ]
  }
}
```

- `columns`：图里一行有几格，1–16。
- `cells`：依次播放的格子编号，从 0 开始，从左往右、再从上往下数。同一格可以反复用，最多 40 个。
- `ms`：每帧毫秒数，60–5000。写一个数，或者每帧写一个。
- `motion`：可选，由平台加上动作，单张图也能动。`hop` 跳一下，`swing` 被拎着晃，`wobble` 晕着晃，`sway` 轻轻摇。

没有标准图时必须写 `idle`。没写到的动作用待机姿势代替，状态仍显示在头上，桌宠页面会列出还缺哪些。

## 扩展图：1536 宽，几个动作就几行

已经有标准图、想逐行补动作时用这种写法，不写 `columns`。

格子同样是 192×208，8 列。`actions` 里的第 1 项对应第 1 行，依次往下，图片高度必须是 `208 × 动作数`。

- `name`：只能用下表的名字，每个名字用一次。
- `frames`：这一行用了几格，1–8。
- `ms`：每帧毫秒数，60–5000，不写就是 150。也可以每帧写一个。
- `motion`：同上，可选。

两种写法用同一张名字表。画了就用扩展动作，没画就用右边的标准动作代替，所以可以一个一个补。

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
| `idle` | 待机，呼吸和眨眼 | idle |
| `dragged` | 被拎起来 | running-right / running-left |
| `dizzy` | 被快速左右摇晃后晕了 | failed |
| `greet` | 两位被拖到一起，互相打招呼 | waving |
| `wake` | 睡着时被点醒 | waving |
| `handoff_give` | 把活交给另一位（下一版启用） | — |
| `handoff_take` | 接过另一位的活（下一版启用） | — |

建议先画 `tired`、`break`、`sleep`，这三个用标准动作代替时最不像。

## 画的时候注意

- 桌面上默认只有约 129×140 像素，表情和道具要画大，缩小后仍能看清。
- 所有动作里脸、比例、配色、线条粗细保持一致，脚底落在同一高度，切换动作时才不会跳动。
- 状态文字、任务数和额度由平台显示，图里不要画。摸头的爱心、打招呼和晕了的星星、睡觉的 z 也由平台加。
- 对话框、感叹号之类的符号要贴着角色画，别飘到旁边的格子里。
- 每张图不超过 32 MB。

放好后打开「我的工具 → 桌宠」，在「形象」里选择。图片尺寸不对时，平台会继续用内置形象，并在页面上说明原因。
