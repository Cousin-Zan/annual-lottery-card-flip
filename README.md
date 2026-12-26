# 年会抽奖 · 幸运翻牌版（annual-lottery-card-flip）

面向年会现场大屏（16:9 单屏）的**幸运翻牌抽奖**程序。每轮从候选池中洗牌抽出 9 位幸运儿，组成 3×3 金 / 银 / 铜三档卡片（一等奖 1 张、二等奖 3 张、三等奖 5 张），观众逐张点击 3D 翻牌揭晓中奖者与礼品，配合洗牌动画、扫光与中央大字展示。

前端为纯静态 HTML/CSS/JS，无构建步骤；后端为 Python Flask + 本地 SQLite，抽奖与奖等分配在服务端完成，离线可用。

## 功能特性

- **9 张卡固定奖等**：每轮 9 张卡按 1 / 3 / 5 随机洗牌分配给一等奖（金卡）、二等奖（银卡）、三等奖（铜卡）；**未翻开的卡片不会向前端泄露奖项**，保证悬念。
- **3D 翻牌与特效**：洗牌遮罩（约 1.9s）→ 发牌依次入场 → 逐张点击 `rotateY(180deg)` 翻牌；金/银/铜三套渐变、扫光与中央展示配色，彩带颜色随奖等变化。
- **礼品设置**：奖等条右侧「礼品设置」弹窗可随时修改一/二/三等奖礼品，保存后即时刷新顶部图例与当前轮已翻开卡片的礼品文字，历史中奖记录保留原礼品。
- **防重复中奖**：翻牌结果写入 `winner_list` 并标记 `is_won`，与候选池、历史记录联动；只支持逐张翻牌，不提供一键全翻。
- **大屏适配**：严格 16:9 单屏，适配 1920×1080 / 1366×768；卡片文字按宽度自动缩放，附背景音乐（`Bingo.mp3`）与中奖记录侧栏。
- **本地留痕**：中奖名单自动同步 `中奖名单.csv`（含「卡号」列），全过程写入 `抽奖日志.log`，支持下载。

## 快速开始

### 环境要求

- Python 3.9+
- 依赖仅 `Flask>=3.0,<4.0`（见 `requirements.txt`）
- 推荐 Chrome / Edge 浏览器，按 F11 全屏使用

### 安装与启动

**macOS / Linux**

```bash
cd annual-lottery-card-flip
python3 -m pip install -r requirements.txt
./start.command                 # 或直接运行 python3 backend/app.py
```

**Windows**

```bat
cd annual-lottery-card-flip
start.bat                       :: 或直接运行 python backend/app.py
```

启动后浏览器打开 <http://127.0.0.1:8003>（`/cards`、`/card` 为同一页面别名）；停止服务在终端按 `Ctrl+C`。
如需局域网内其他电脑访问，将 `backend/app.py` 末尾 `app.run(host="127.0.0.1", ...)` 改为 `host="0.0.0.0"`。

## 使用说明

1. **导入名单**：点击「名单管理」，粘贴 `工号 姓名 部门`（也可仅姓名）或上传 `demo.csv` 等 CSV/TXT 文件；首次启动可使用 2000 人演示名单。
2. **设置礼品**（可选）：点击奖等条右侧「礼品设置」，填写一 / 二 / 三等奖的奖品名称。
3. **洗牌发牌**：点击「开始新一轮」，服务端随机抽取 9 人并洗牌，前端播放洗牌与发牌动画。
4. **逐张翻牌**：点击卡片依次揭晓中奖者、奖等与礼品，结果自动落库并同步到右侧中奖记录栏。
5. **清空记录**：「清空记录」重置中奖标记、卡轮次与抽奖状态，便于下一场活动复用。

## 数据与持久化

| 文件 | 说明 |
| --- | --- |
| `lottery.db` | SQLite 数据库，首次启动自动创建，**不要提交到 Git** |
| `中奖名单.csv` | 以数据库为准自动生成，含「序号/工号/姓名/部门/奖项/奖品/轮次/卡号/中奖时间」 |
| `抽奖日志.log` | 服务启动、洗牌、翻牌、清空等全过程日志 |

数据库表结构：

- `user_list`：`work_no`（工号，主键）/ `name` / `dept` / `is_won`
- `winner_list`：`id` / `work_no`（唯一，防重复）/ `name` / `dept` / `round` / `egg`（兼容旧列名，界面显示为「卡号」）/ `award` / `prize` / `won_at`
- `lottery_state`：`key` / `value`（JSON 状态，如奖项配置、`card_round` 卡轮次、`drawn_history`）

备份数据只需复制 `lottery.db`（建议同时保留 `中奖名单.csv`）。

## 目录结构

```text
annual-lottery-card-flip/
├── backend/app.py        # Flask 后端：卡轮次、洗牌、翻牌与 SQLite 数据层
├── cards/index.html      # 翻牌大屏页面
├── cards/cards.css       # 3D 翻牌与金/银/铜特效
├── cards/styles.css      # 16:9 单屏基础样式
├── cards/app.js          # 洗牌、发牌、翻牌与弹窗交互
├── demo.csv              # 示例名单（19 人，可直接导入测试）
├── Bingo.mp3             # 背景音乐
├── start.command         # macOS / Linux 一键启动
├── start.bat             # Windows 一键启动
├── requirements.txt      # Python 依赖
├── .gitignore            # 忽略运行时数据库、日志与中奖名单
└── LICENSE               # 版权声明
```

## API 一览

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 健康检查 |
| GET | `/api/state` | 全量状态（奖项、统计、中奖记录） |
| GET | `/api/winners` | 中奖记录 |
| GET | `/api/cards/state` | 当前卡轮次状态（未翻卡片不返回奖项） |
| POST | `/api/cards/draw` | 洗牌抽 9 人并生成 1/3/5 奖等，不写中奖表 |
| POST | `/api/cards/flip` | 翻开指定卡片并写入中奖表（`index`） |
| POST | `/api/cards/prizes` | 修改一/二/三等奖礼品（`prizes` 对象） |
| POST | `/api/clear` | 清空中奖记录与卡轮次 |
| POST | `/api/roster/import` | 导入名单（`people` 数组） |
| POST | `/api/roster/demo` | 生成 2000 人演示名单 |
| GET | `/api/awards` | 获取奖项配置 |
| GET | `/api/local-files` | 中奖条数与日志行数等本地文件状态 |
| GET | `/api/download/winners` | 下载中奖名单 CSV |
| GET | `/api/download/log` | 下载抽奖日志 |

## 常见问题

- **为什么不能重复抽牌**：必须先逐张翻完当前轮 9 张卡（本版本已移除一键全翻），才能开始新一轮。
- **翻牌前能看到奖项吗**：不能，服务端 `/api/cards/state` 对未翻开的卡片隐藏奖等，避免提前剧透。
- **改礼品会影响已中奖记录吗**：不会，只更新当前轮未翻卡片的展示与后续礼品，历史中奖记录保留当时的礼品。
- **数据库里为什么还有 `egg` 列**：为兼容由砸金蛋项目演进而来的旧数据库，对外统一展示为「卡号」，不影响使用。

## 版权

Copyright © 2016-2026 cousin_zan. All Rights Reserved. 详见 [LICENSE](LICENSE)。
