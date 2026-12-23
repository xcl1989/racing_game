# 霓虹狂飙 NEON RUSH

一个用 **Three.js** 从零打造的开放世界赛车游戏——Forza 地平线式的大地图自由漫游：真实车模、动态天气、光柱赛事、积分经济，**电脑（WASD）与手机（触屏或陀螺仪）双端可玩**。

<p align="center">
  <img src="docs/images/freeroam_track.png" width="80%" alt="开放世界自由漫游" />
</p>

---

## ✨ 游戏内容

### 🗺 开放世界（5200m × 5200m）
- **分区路网**：高速环线连接城区、湖滨、河谷和盘山公路；城区西南出口直通镜湖，东环与西北联络线为有停车线的平交入口，北环保留独立进出匝道。环道和直线赛道保留独立赛事用途。
- **分区景观**：城区立面区分墙面与玻璃的反射，河谷补芦苇和岸石，纳尔山道与山脚湖增加针叶林和岩石。世界地图沿用对应的分区配色。
- **动态天气**：晴 / 多云 / 阴 / 雨自动轮换（每 80~150s），雨天路面湿滑、刹车距离变长
- **世界地图与导航**：高速、铺装路和土路分级显示，支持选择地图区域或任意地点。可规划路线时显示 3D 引导线，偏航自动重算；无路可达时仅在地图上显示直线。

### 🚗 11 辆可驾驶车（真实 3D 车模，加载失败时有程序化兜底）
展厅和户外使用同一套分车型材质，保留原车贴图和涂装。

| 车型 | 💎 售价 | 特点 |
|---|---|---|
| 小米 SU7 Max | 120 | 电驱起步王 |
| 小米 YU7 | 160 | 家庭 SUV，轻度越野 |
| Tesla Model S | 220 | 电动猛兽 |
| Jeep 牧马人 392 | 240 | **越野王**（草地保留 83% 极速） |
| BMW M2 (G87) | 280 | 纽北小钢炮 |
| BMW M4 | 340 | 直线悍将 |
| Porsche 911 | 460 | 弯道手术刀 |
| 小米 SU7 Ultra | 520 | 252km/h 全场最快 |
| Mercedes-AMG G63 | 640 | 方盒子猛兽 |
| Khronos 概念车 | 760 | 极速榜首 |
| **Ferrari 458** | **1000** | 镇店之宝 |

<p align="center">
  <img src="docs/images/showroom.png" width="80%" alt="展厅选车" />
</p>

### 💾 存档系统
- 最多 **3 个存档**（浏览器本地存储），支持继续 / 改名 / 删除
- 自动保存：比赛结算、购车、每 60 秒、回主菜单、关闭页面时
- 记录内容：车库、积分、里程、各赛事纪录、最近停车位置（读档回到原地上车）

### 💎 积分经济
- **跑图赚钱**：每开 1km = 1💎（所有模式都算）
- **比赛赚钱**：按名次发奖（冠军 100%、亚军 60%、季军 40%、完赛 20%）+ 首胜加成 + 破纪录翻倍
- **车店消费**：用积分购买新座驾（主菜单 / 暂停菜单均可进入）

### 🏁 赛事系统（Forza 式光柱报名，开到彩色光柱按 E 参赛）
| 赛事 | 类型 | 基础奖励 |
|---|---|---|
| 🏁 公路环道赛 | 3 圈对抗 3 名 AI | 60💎 |
| 🏁 高速冲刺 | 约 2.69 km，8 道检查门 + 终点 | 50💎 |
| 🏁 峡谷冲刺 | 约 1.98 km，国道至西河桥，7 道检查门 + 终点 | 70💎 |
| 🏁 镜湖冲刺 | 约 0.80 km，西岸多弯路段，4 道检查门 + 终点 | 60💎 |
| 🌲 越野·湖东狂飙 | 约 1.12 km，6 道检查门 + 终点（**推荐越野车**） | 90💎 |
| ⏱ 单圈计时赛 | 冲击最速纪录 | 30💎（破纪录 ×2） |
| 🚀 直线加速赛 | 760 m 赛道内的 758 m 计时区，尾速按冲线瞬间计算 | 25💎（破纪录 ×2） |
| 💠 能量环收集 | 收集 14 个能量环 | 35💎 |

竞速赛须按顺序、正向穿过检查门。v2.36 的计时规则和部分路线已更新，旧成绩保留在存档中，新旧赛制分开计时，积分、车库和首胜记录不受影响。

<p align="center">
  <img src="docs/images/sprint_race.png" width="80%" alt="冲刺赛" />
</p>

---

## 🚀 快速开始

项目已内置 Three.js 0.160.0 及本地字体、车模和 Draco 解码器，**无需外网即可从本地静态服务器启动**：

```bash
cd racing_game
python3 -m http.server 8010 --bind 127.0.0.1   # 快速本机预览（Windows 也可用 serve.py / start_server.bat）
# 或双端口服务（含手机陀螺仪所需 HTTPS 8443 与 ETag 协商缓存，需根目录 cert.pem / key.pem）：
python3 serve.py
```

然后浏览器打开 **http://127.0.0.1:8010**

| 入口 | 用途 |
|---|---|
| `http://127.0.0.1:8010` | 本机游玩 |
| `http://<局域网IP>:8010` | 手机 / 平板（局域网内） |
| `https://<局域网IP>:8443` | **手机陀螺仪必须走此入口** |

> 手机陀螺仪需要 HTTPS 安全上下文，8443 端口使用自签证书——**首次访问需在浏览器中手动接受证书警告**。

## 🎮 操作

| 电脑 | 手机 |
|---|---|
| `WASD` / 方向键 驾驶 | 左下 `◀` / `▶`，或开启陀螺仪倾斜转向 |
| `空格` 手刹 | 左下 `BRAKE` 刹车 |
| `Esc` 暂停 / 关闭地图 | 右下 `▲` 油门，`AUTO` 定速巡航（锁当前速度） |
| `E` 报名比赛 | 开到光柱弹面板点「开始比赛」 |
| `M` 或点击「地图」打开世界地图 | 点击「地图」或长按小地图 |
| 短按小地图切换自动 / 200 m / 600 m / 全图 | 同左 |

<p align="center">
  <img src="docs/images/bigmap.png" width="60%" alt="世界地图导航" />
</p>

## ⚠️ 注意事项

1. **存档绑定浏览器**：存档存在浏览器 localStorage 里——换浏览器 / 清缓存 / 无痕模式都会丢失进度；同一台设备的同一浏览器最多 3 个档。
2. **手机刷新即更新**：改代码后手机端普通刷新即可（服务器带协商缓存，只有内容变化的文件才重新下载；车模较大，首次加载请耐心等待进度条）。
3. **陀螺仪权限**：iOS 需在 HTTPS 页面手动授权「动作与方向访问」；不开陀螺仪也能用触屏方向键驾驶。
4. **性能**：桌面默认高特效（GTAO + Bloom + 4K 阴影），手机自动降档；低端设备可在主菜单切换「特效：低」。
5. **浏览器要求**：需支持 WebGL2 的现代浏览器（Chrome / Edge / Safari 15+）。
6. **本地模型**：车辆 GLB 模型在 `models/` 目录内随项目走，勿单独移动单个文件（源模归档在 `models/src/`，运行时不需要）。

## 🗂 项目结构（简）

```
├─ index.html      页面骨架 + 全部浮层 DOM
├─ css/style.css   HUD / 菜单 / 触屏按键
├─ js/             游戏核心（14 个模块：main 装配 / game 逻辑 / car 物理 / world 大世界 / save 存档 / economy 积分 …）
├─ models/         车模 GLB + Draco 解码器（src/ 为源模归档，不入库）
├─ vendor/three/   本地化的 Three.js 0.160.0 与所用 addons（含 MIT 许可证，支持完全离线运行）
├─ qa/             回归与验收脚本（自带静态服务器，不需先启动服务）
│   ├─ syntax.mjs        ESM 语法检查（js/ 与 qa/）
│   ├─ browser.mjs       启动/冒烟/路网/交通/赛事/道路回放/进度/选路/昼夜（桌面 + 模拟 iPhone）
│   ├─ render-budget.mjs 车流 draw call 预算采样
│   ├─ soak.mjs          长跑资源曲线（换车/变天/昼夜/赛事）
│   ├─ shot.mjs          车流视觉截图
│   ├─ lighting-shots.mjs 城区+高速 day/dusk/night 同机位截图
│   └─ scenarios/        在页面内执行的断言脚本
├─ docs/           开发文档（加车指南 ADD_CAR.md / 系统设计 DESIGN_GAME_SYSTEMS.md）+ README 截图
├─ serve.py        双端口静态服务器（8010 HTTP + 8443 HTTPS，协商缓存）
└─ start_server.bat
```

更多开发细节见 [AGENTS.md](AGENTS.md)（机制速查与避坑沉淀）。

## 🧪 开发者

```bash
npm install              # 安装 puppeteer-core
npm run test:syntax      # ESM 语法检查
npm test                 # 语法 + 浏览器回归（需本机 Chrome；脚本自带服务器）
npm run test:budget      # 车流 draw call 预算（模拟 iPhone；`node qa/render-budget.mjs desktop` 桌面）
npm run test:soak       # 20 分钟桌面长跑（`node qa/soak.mjs 2 desktop` 冒烟）
node qa/shot.mjs <tag> <route> [index]   # 截图到 shots/<tag>-<route>.png
node qa/lighting-shots.mjs               # 昼夜对比截图到 shots/p17-lighting/
node qa/render-budget.mjs desktop       # 9 机位帧耗时 / 三角形 / 绘制调用（mobile 为模拟 iPhone）
node qa/soak.mjs 2 desktop              # 缩短版长跑冒烟
node qa/cockpit.mjs                     # 四种视角 + 11 台 GLB 车库切换
```

浏览器脚本默认静音：`qa/silent.mjs` 禁用音频输入输出并移除 `AudioContext`，不会占用正在播放的音频设备。

浏览器脚本默认用系统 Chrome；非默认路径设 `CHROME_BIN`。Three.js 0.160.0 已本地化至 `vendor/three/`，无需联网或设置 `THREE_DIR`（仍支持通过 `THREE_DIR` 覆盖测试路径）。运行 `node qa/offline.mjs` 可验证清缓存、断外网下的双端冷启动、选车、驾驶与摄影景深导出。
