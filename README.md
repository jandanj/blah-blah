# 叭叭之声 · 实时监听 Web 应用

[![CI](https://github.com/jandanj/blah-blah/actions/workflows/ci.yml/badge.svg)](https://github.com/jandanj/blah-blah/actions/workflows/ci.yml)

浏览器内的实时监听（简易扩音）工具：授权麦克风后，声音经高通、增益与限幅处理后，从当前输出设备实时回放。音频只在本机浏览器内处理，**不上传、不存储、无后端**。

- 在线体验：<https://jandanj.github.io/blah-blah/>
- 当前版本：`v0.1.0-rc.1`（候选版，见 [CHANGELOG](CHANGELOG.md)）

## 项目定位

第一期定位是**移动端优先的"临时扩音 + 自听"工具**，目标用户是小场地组织者、柜台/窗口沟通者、需要边录边回听的内容创作者。

**它是什么**：把手机或电脑当作临时扩音器 / 监听耳返，用页面内的数字增益把麦克风声音放大后实时回放。

**它不是什么**（写进页面文案的能力红线）：

- 不是扩音喇叭，不替代助听器，不做医疗宣称；
- 不承诺原生级低延迟（iPhone Safari 约 50–85 ms、Android Chrome 约 90–160 ms，均为平台区间）；
- 不承诺消除啸叫，只通过增益上限、限幅、距离与姿势建议降低概率；
- 不承诺超过系统音量（0 dBFS 即系统音量 100%）；
- 不承诺蓝牙可用（仅提示，延迟通常增加 100–300 ms）；
- 不承诺后台/锁屏继续监听（平台会中断，只做手动恢复）；
- 仅 HTTPS / localhost 可用；验收范围只含移动端 iPhone Safari 与 Android Chrome。

> **发布状态**：`v0.1.0-rc.1` 是候选版本，不是正式版。前端可执行场景与仓库质量已通过复验，但第一期正式验收要求的真机延迟、声学响度、真实稳定性、用户测试与法务确认仍未完成，详见 [docs/backlog.md](docs/backlog.md) 与 [docs/retro-phase1.md](docs/retro-phase1.md)。

## 功能范围

第一期共 9 个模块：麦克风授权、开始/停止、增益调节、耳机/外放姿势、外放增强档、EC 开关、诊断与延迟徽标、挂起恢复、风险提示。

- **移动端单页布局**：顶栏（品牌 + 延迟徽标）、状态条、独立滚动内容区、**底部固定控制区**（增益推子 + 主按钮）；320 / 375 / 390 / 430 四档适配，≥431 px 居中显示
- **使用姿势**：耳机优先 / 外放分段控件；姿势只决定提示语与上限基数，不承诺音质
- **外放拆成两个独立开关**：`增益上限 +18/+24 dB`（默认 +18，开启需二次确认）与 `回声消除 EC`（默认关闭）
- 主增益滑杆：耳机固定 +6 dB / 外放 +18 dB / 外放增强 +24 dB；轨道标出 0 dB 风险区与上限止档，到顶与超 0 dB 给常驻内联提示
- **单一风险条按优先级折叠**：增强 > 啸叫 > 蓝牙/高延迟 > 距离，其余折叠为"还有 N 条提示"
- **延迟徽标**：两行显示分档与估算值（如 `约 72 ms` / `明显双声`），A–E 五档配色，点击打开诊断；`outputLatency` 缺失时降级为区间；C 档外放提示改用耳机，D 档首次进入弹一次性说明，E 档常驻"换耳机"建议
- 输入 / 输出双电平 + 差值 chip（限幅时显示「限幅中」），静音输入显示 `−∞` 且不报警
- 诊断弹层：延迟分列（渲染估算 / 采集常量区间 / 端到端估算）、采集约束**请求值与实际值双值对照**（EC / NS / AGC，强制或不一致时高亮）、设备名两行截断、**增益实现度**与**5 分钟增益漂移**
- 错误视图：错误码 + 原因 + iPhone / Android 恢复路径 + 重试；`PERMISSION_DENIED` 含两条系统路径
- **挂起不自动恢复**：锁屏 / 切后台 / 来电后进入 `suspended`，只显示「恢复监听」，必须用户手势 `resume()`；连续 2 次失败转入错误视图并释放麦克风
- 外放增强在切耳机、停止监听、从挂起恢复后都会自动关闭，需重新二次确认
- 设备热插拔：刷新输出提示、把增益夹到当前模式上限，并提示"输出已切换"
- 啸叫守卫只提示、不自动扣增益；普通档 0.9 s、增强档 0.45 s 且阈值更低

## 运行 / 构建 / 测试

环境要求：Node.js ≥ 22.12（Vite 8 要求），npm 10+。

```bash
npm ci             # 按 lockfile 安装（CI 同样使用）
npm run dev        # http://localhost:5173
npm test           # Vitest 单测，一次跑完
npm run build      # tsc --noEmit + vite build，产物在 dist/
npm run preview    # 预览构建产物，http://localhost:4173
npm run test:watch # 监听模式
```

麦克风要求**安全上下文**：`https://` 或 `localhost`。直接双击 `index.html`（`file://`）不可用。

### 持续集成

[.github/workflows/ci.yml](.github/workflows/ci.yml) 在 push 到 `main`、PR 和手动触发时执行：

```bash
npm ci && npm test && npm run build
```

CI 只做质量门禁，**不部署**。公网 `gh-pages` 分支由发布流程单独更新，与 CI 解耦。

## 架构与音频链路

### 分层与依赖方向

```
main.ts（组合根）
  ├─→ platform/web-audio.ts ──implements──→ core/types.ts (Platform 接口)
  ├─→ core/engine.ts ────────uses────────→ core/{graph,meters,params,errors}
  └─→ ui/app.ts ─────────────reads───────→ core/engine.ts（命令 + 事件）
```

依赖方向为 `ui → core ← platform`。`core/` 不 import UI、不接触 DOM / `AudioContext`；平台能力全部经构造函数注入。核心只持有品牌化不透明句柄（`NodeHandle` / `CaptureHandle`），不持有 `AudioNode`，因此可以在 Node 环境下用 Fake Platform 单测。

```
├── index.html                # 单页骨架（DOM id 与 ui/app.ts 强契约）
├── src/
│   ├── main.ts               # 组装：注入 WebAudioPlatform，挂载 UI
│   ├── styles.css            # 全部样式与响应式
│   ├── core/                 # 框架无关音频核心
│   │   ├── engine.ts         # Engine 门面、状态机、命令与事件
│   │   ├── graph.ts          # 音频链装配与采集替换
│   │   ├── params.ts         # 增益上限、dB 换算、限幅/延迟常量（唯一参数源）
│   │   ├── meters.ts         # 电平聚合与啸叫守卫
│   │   ├── errors.ts         # 浏览器异常 → 有限错误码
│   │   ├── types.ts          # 对外契约 + Platform 接口
│   │   └── __tests__/        # Fake Platform 与核心单测
│   ├── platform/
│   │   └── web-audio.ts      # 唯一接触 AudioContext / getUserMedia 的适配器
│   └── ui/
│       ├── app.ts            # 事件 → DOM 绑定、视图与弹层，不含音频逻辑
│       └── latency.ts        # 延迟分档与徽标文案（纯展示）
├── docs/                     # ADR、路线图、待办、复盘
└── .github/workflows/ci.yml  # CI 质量门禁
```

### 音频链路

```
麦克风 → MediaStreamSource → 高通(耳机 100 Hz / 外放 80 Hz) → 主增益
      → 限幅(-1 dBFS, 12:1, attack 1 ms, release 250 ms) → 输出
                 ↘ 输入电平抽头（高通后、增益前）   ↘ 输出电平抽头
```

| 参数 | 耳机优先 | 外放 | 外放增强 |
|---|---|---|---|
| 主增益范围 | −40 ~ +6 dB | −40 ~ +18 dB | −40 ~ +24 dB |
| 默认增益 | −6 dB | 0 dB | 沿用当前值（需二次确认） |
| 高通截止 | 100 Hz | 80 Hz | 80 Hz |
| EC 默认 | 不适用（隐藏） | 关闭 | 关闭 |

采集约束默认：`echoCancellation` 按模式（外放默认关）、`noiseSuppression: false`、`autoGainControl: false`、`channelCount: 1`、`sampleRate: 48000`、`latency: 0.01`。约束不满足时自动降级一次，并以 `track.getSettings()` 回读值展示；页面同时呈现"请求值"与"实际值"，不把请求当保证。

### 核心契约

UI 只能通过以下命令与事件使用核心，**不会拿到 `AudioNode` / `MediaStreamTrack`**。

| 成员 | 说明 |
|---|---|
| `start(deviceId?)` | 申请权限、建图、恢复上下文；重复调用幂等 |
| `stop()` | 停止采集、断开节点、挂起上下文 |
| `resume()` | 从 `suspended` 恢复；需在用户手势内调用，返回是否成功 |
| `setGain(db, rampMs?)` | 按当前模式夹紧并走参数斜坡（50 ms） |
| `setMonitorMode('headphone' \| 'speaker')` | 切换姿势；改变上限/高通/默认值，必要时重新申请采集 |
| `setMonitorBoost(boolean)` | 外放增强开关；仅外放模式生效 |
| `setEchoCancellation(boolean)` | 外放模式的可选 EC；运行中切换会重新申请采集 |
| `on(event, handler)` | 订阅事件，返回取消订阅函数 |
| `getDiagnostics()` | 读取诊断快照（只读） |
| `dispose()` | 释放全部资源与监听 |

| 事件 | 载荷 |
|---|---|
| `state` | `{ state, previous }` |
| `meters` | 输入/输出 RMS、峰值、CLIP、`feedbackRisk` |
| `params` | 模式、增强/EC 开关、当前增益、上下限 |
| `diagnostics` | 采样率、渲染/采集延迟估算、实际约束、蓝牙/延迟风险、增益实现度与漂移 |
| `error` | 归一化错误（`code/title/action/retryable`）或 `null` |
| `notice` | 一次性提示（限幅、啸叫提示、外放、输出切换、降级等） |

状态机：`idle → requesting → ready → running ⇄ suspended`，任一步可进入 `error`，`dispose()` 为终态。所有迁移由核心内部校验，UI 只渲染事件。UI 的"正在切换"是本地忙碌态，不写入核心状态机。

### 延迟与诊断口径

- **渲染估算** = `baseLatency + outputLatency`；
- **采集估算** = 固定区间 30–45 ms（MediaStream 桥接 + 帧对齐），只能给区间；
- **端到端估算** = 渲染估算 + 采集区间；徽标单点值取采集区间中值；
- `outputLatency` 缺失时降级为区间，并标注原因；
- **所有延迟均为估算，未含声学传播，不是实测值**。真实延迟只能按真机互相关测量，见 [docs/backlog.md](docs/backlog.md) 的 M01–M07。

**增益健康度**：`gainAccuracyDb = 输出峰值 − 输入峰值 − 设定增益`，仅在输入可测且未被限幅压缩时采样，取滑动平均；`gainDriftDb` 为最近 5 分钟窗口内增益极差，窗口未满时返回 `null`，页面显示"采集中 mm:ss / 05:00"而不是用即时差值冒充。

### 啸叫守卫

| 档位 | 输入峰值阈值 | 输出峰值阈值 | 持续 | 解除迟滞 |
|---|---|---|---|---|
| 普通 | −4 dBFS | −1 dBFS | 900 ms | 1500 ms |
| 外放增强 | −7 dBFS | −4 dBFS | 450 ms | 1000 ms |

Gate 1 起守卫**只提示、不自动扣增益**；峰值保护交给限幅器与用户操作。这是防止"越用越小声"回归的硬约束，相关单测不得删除。

### 挂起与恢复（不自动恢复）

1. 适配器监听 `AudioContext.statechange`，把 `suspended` / `interrupted` 上报核心。
2. 核心进入 `suspended`，停止电平轮询；UI 显示全屏覆盖层，底部控制区隐藏，只留「恢复监听」。
3. **核心不尝试自动恢复**；即使上下文自行回到 `running`，状态也保持 `suspended`。
4. 用户点击「恢复监听」时才在点击手势内调用 `resume()`；成功后恢复诊断与原有增益，音频图不重建，增强档自动关闭并提示。
5. 连续 2 次恢复失败：显示错误视图（`DEVICE_LOST`，建议刷新）并调用 `stop()` 保证麦克风已释放。

## 测试

`npm test` 使用 Fake Platform 驱动核心，不依赖浏览器，共 3 个测试文件（当前 60 项）：

- 状态机迁移（含幂等、dispose、错误态、`start` 进行中 `stop` 的 token 竞态）
- 增益夹紧（耳机 +6 / 外放 +18 / 增强 +24）、`GAIN_LIMITED`、外放默认 0 dB
- 反馈守卫触发与不误触发；普通档/增强档阈值差异；触发后不改变增益
- 外放增强开关、自动关闭（切耳机 / 停止 / 挂起恢复）
- 外放默认关闭 EC、EC 切换时重新采集与实际约束回读
- 延迟诊断分列渲染估算与 30–45 ms 采集常量；徽标 A–E 分档与边界
- 增益实现度采样、5 分钟窗口未满为 `null`、满窗输出极差、用户改增益重置窗口
- 采集请求值与实际值双值、EC/AGC 强制识别、`outputLatency` 缺失降级
- 姿势切换必须重建采集、设备变化发出 `OUTPUT_CHANGED`
- 浏览器异常到 9 个错误码的归一

## 已知限制

**验收状态**

- 第一期正式验收**未通过**：M01–M16 真机/声学/稳定性/用户测试仍为 `BLOCKED`，不能把 Chrome 模拟或页面估算当作实测。`v0.1.0-rc.1` 只能视为"前端候选版本"。
- Q6 法务意见未留档；R1 固定文案存在已批准范围外的扩写，需产品逐字确认。

**能力边界**

- **不承诺消除声学啸叫**：只做增益上限、限幅、高通与过载提示；物理闭环无法用软件消灭。
- **外放增强放大啸叫风险**：上限 +24 dB，守卫只提示；一旦啸叫必须由用户手动降低增益或关闭增强。
- **外放默认关闭 EC**：回声可能更明显；开启 EC 会压低声量、让音色发闷并略增延迟，效果因设备而异。
- **蓝牙延迟不优化**：端到端通常增加 100–300 ms，仅通过设备名与 `outputLatency` 启发式提示，识别不保证准确。
- 未实现「回路延迟自测」：页面内不做扫频或实测工具（会打断监听，EC 开启时也测不出）。
- iOS / Safari 的 `interrupted` 行为与锁屏策略受系统限制，锁屏/切后台仍会中断声音，恢复必须由用户点击。
- 采集采样率、声道、EC 能否生效由设备与浏览器决定；被强制开启 AGC/EC 时诊断行标注"浏览器强制"并提示不一致。
- 首版只使用系统默认输入设备，无输入/输出设备选择下拉；热插拔恢复依赖 `ended` / `devicechange` 事件。
- 限幅器用 `DynamicsCompressorNode` 近似，无前视（lookahead），瞬态仍可能过冲。
- 不做设置持久化：刷新回默认值（耳机、−6 dB、EC 关、增强关）。
- 隐私说明中已披露 GitHub Pages 可能记录常规访问日志（IP、时间、请求路径），与音频内容无关；页面不接入统计、埋点或广告。

## 文档索引

| 文档 | 内容 |
|---|---|
| [CHANGELOG.md](CHANGELOG.md) | 版本变更记录（Keep a Changelog），当前 `v0.1.0-rc.1` |
| [docs/adr/](docs/adr/README.md) | 架构决策记录：Web Audio 选型、Gate 1 参数修复 |
| [docs/roadmap.md](docs/roadmap.md) | Gate 2 原生音频、录音、设备选择等后续方向与触发条件 |
| [docs/backlog.md](docs/backlog.md) | 发布阻断项、已知缺陷、工程债与运维待办 |
| [docs/retro-phase1.md](docs/retro-phase1.md) | 第一期复盘：数据、问题、改进项（可复用模板） |
| [.github/workflows/ci.yml](.github/workflows/ci.yml) | CI：`npm ci` → `npm test` → `npm run build` |

上游依据文档（由产品、设计、架构、测试分别交付，当前不在本仓库内）：《第一期需求与验收标准》v1.0、《第一期移动端交互与视觉方案》v1.0、《外放响度与延迟复盘》、《第一期测试报告》R1 与 R2。

## 隐私与合规

- 无后端、无账号、无上传、无存储；音频只在本机内存中流过，停止即释放麦克风。
- 麦克风只能由用户手势触发，页面加载不自动请求。
- 不接入任何第三方统计、埋点、广告、CDN 字体/脚本。
- 不使用"低延迟 / 无延迟 / 接近原生 / 消除啸叫 / 助听器 / 医疗级"等表述（否定句除外）。
- 听力保护提示：单次 ≤60 分钟、实际音量不超过系统 60%，属常见听力学建议，非医疗标准。
