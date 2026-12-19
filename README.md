# 叭叭之声 · 实时监听 Web Demo

浏览器内的实时监听（简易扩音）demo：授权麦克风后，声音经高通、增益与限幅处理后，从当前输出设备实时回放。音频只在本机浏览器内处理，**不上传、不存储、无后端**。

> 首版定位是验证型 demo，不是专业扩声系统。软件不承诺消除声学啸叫，也不优化蓝牙延迟。

## 功能范围

- 开始 / 停止麦克风监听，停止后立即释放采集轨道并挂起 `AudioContext`
- 主增益滑杆：耳机 +6 dB / 外放 +18 dB / 外放增强 +24 dB，参数斜坡防爆音、超限提示，超过 0 dB 时标注高啸叫风险
- 输入电平表（约 30 fps）与输出电平副表，含峰值保持与 CLIP 标记
- 监听模式：耳机优先 / 外放；外放默认 **关闭** `echoCancellation`，可按需手动开启
- 外放增强（默认关闭）：仅外放模式可开，主增益上限 +18 → +24 dB；开启需二次确认，并提供常驻高风险提示
- 状态与诊断：顶栏常驻端到端延迟徽标（如 `≈ 70–85 ms`，标注“估算、未含声学传播”）；详情保留渲染估算与采集估算拆分、采样率、实际生效约束、设备名
- 风险提示：外放/EC 代价、蓝牙/高延迟输出、输入持续过载（疑似啸叫）
- 啸叫守卫：只提示、不自动扣增益；普通档持续 0.9 s 触发，增强档 0.45 s 且阈值更低
- 挂起自愈：监听 `AudioContext` 的 `statechange`，系统抢占后进入 `suspended`，可自动恢复或由用户手势恢复
- 单页、移动端可用、桌面双栏自适应

## 技术栈

| 项 | 选择 |
|---|---|
| 构建 | Vite 8 + TypeScript 5.9（`strict`） |
| UI | 原生 DOM + CSS，无 UI 框架 |
| 音频 | `getUserMedia` + Web Audio API 原生节点，**零第三方音频依赖** |
| 测试 | Vitest 5 + 手写 Fake Platform（无浏览器环境） |
| 后端 | 无 |

## 目录结构

```
demo/
├── index.html                # 单页骨架
├── src/
│   ├── main.ts               # 组装：注入 WebAudioPlatform，挂载 UI
│   ├── styles.css            # 全部样式与响应式
│   ├── core/                 # 框架无关音频核心（不接触 DOM / AudioNode）
│   │   ├── engine.ts         # Engine 门面、状态机、命令与事件
│   │   ├── graph.ts          # 音频链装配与采集替换
│   │   ├── params.ts         # 增益上限、dB 换算、斜坡常量
│   │   ├── meters.ts         # 电平聚合与啸叫守卫
│   │   ├── errors.ts         # 浏览器异常 → 有限错误码
│   │   ├── types.ts          # 对外契约 + Platform 接口
│   │   └── __tests__/        # Fake Platform 与核心单测
│   ├── platform/
│   │   └── web-audio.ts      # 唯一接触 AudioContext / getUserMedia 的适配器
│   └── ui/
│       └── app.ts            # 事件 → DOM 绑定，不含音频逻辑
├── vite.config.ts
├── tsconfig.json
└── package.json
```

依赖方向：`ui → core ← platform`。核心不 import UI、不 import 浏览器 API；平台能力全部经构造函数注入。

## 本地运行与构建

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # tsc --noEmit + vite build，产物在 dist/
npm run preview    # 预览构建产物，http://localhost:4173
npm test           # Vitest 单测，一次跑完
npm run test:watch # 监听模式
```

麦克风要求 **安全上下文**：`https://` 或 `localhost`。直接双击 `index.html` 打开（`file://`）不可用。

## 音频链路

```
麦克风 → MediaStreamSource → 高通(80/100 Hz) → 主增益 → 限幅(-1 dBFS, 12:1, 1 ms) → 输出
                                      ↘ 输入电平抽头        ↘ 输出电平抽头
```

- 耳机模式：高通 100 Hz，主增益上限 +6 dB，默认 −6 dB
- 外放模式：高通 80 Hz，主增益上限 +18 dB，默认 0 dB；默认不请求 `echoCancellation`
- 外放增强：仅外放模式生效，主增益上限 +24 dB；守卫只更早提示，关闭后立即回到 +18 dB
- 采集约束默认：`echoCancellation: false`、`noiseSuppression: false`、`autoGainControl: false`、`channelCount: 1`、`sampleRate: 48000`；约束不满足时自动降级一次，并以 `track.getSettings()` 回读值展示
- EC 为外放模式的可选开关：开启后会压低声量、音色发闷并略增延迟，仅在回声明显时使用

## 核心契约

UI 只能通过以下命令与事件使用核心，**不会拿到 `AudioNode` / `MediaStreamTrack`**。

| 成员 | 说明 |
|---|---|
| `start(deviceId?)` | 申请权限、建图、恢复上下文；重复调用幂等 |
| `stop()` | 停止采集、断开节点、挂起上下文 |
| `resume()` | 从 `suspended` 恢复；需在用户手势内调用，返回是否成功 |
| `setGain(db, rampMs?)` | 按当前模式夹紧并走参数斜坡 |
| `setMonitorMode('headphone' \| 'speaker')` | 切换上限/高通/默认增益；必要时重新申请采集 |
| `setMonitorBoost(boolean)` | 外放增强开关；仅外放模式生效，切换上限与守卫档位 |
| `setEchoCancellation(boolean)` | 外放模式的可选 EC；运行中切换会重新申请采集 |
| `on(event, handler)` | 订阅事件，返回取消订阅函数 |
| `getDiagnostics()` | 读取诊断快照（只读） |
| `dispose()` | 释放全部资源与监听 |

| 事件 | 载荷 |
|---|---|
| `state` | `{ state, previous }` |
| `meters` | 输入/输出 RMS、峰值、CLIP、`feedbackRisk` |
| `params` | 模式、增强/EC 开关、当前增益、上下限 |
| `diagnostics` | 采样率、渲染/采集延迟估算、实际约束、蓝牙/延迟风险 |
| `error` | 归一化错误（`code/title/action/retryable`）或 `null` |
| `notice` | 一次性提示（限幅、啸叫提示、外放、降级等） |

状态机：`idle → requesting → ready → running → suspended → running`，任一步可进入 `error`，`dispose()` 为终态。所有迁移由核心内部校验，UI 只渲染事件。

### 挂起自愈

1. 适配器监听 `AudioContext.statechange`，把 `suspended` / `interrupted` 上报核心。
2. 核心进入 `suspended`，停止电平轮询，UI 状态与按钮切换为「恢复监听」。
3. 核心先尝试一次自动 `resume()`（系统允许时无需用户操作）；失败则保持挂起。
4. 用户点击「恢复监听」时，在点击手势内再次 `resume()`；成功后恢复状态、诊断与原有增益，音频图不重建。
5. 若恢复后设备轨道已结束，走设备恢复流程重新采集。

## 测试

`npm test` 使用 Fake Platform 驱动核心，不依赖浏览器：

- 状态机迁移（含幂等、dispose、错误态）
- 增益夹紧（耳机 +6 dB / 外放 +18 dB / 外放增强 +24 dB）与 `GAIN_LIMITED`、外放默认 0 dB
- 反馈守卫触发与不误触发；普通档/增强档阈值差异，且触发后不改变增益
- 外放增强开关上限切换、关闭恢复、切回耳机自动关闭
- 外放默认关闭 EC、EC 开启/关闭时的重新采集与实际约束回读
- 延迟诊断分列渲染估算与 30–45 ms 采集常量
- 主界面延迟徽标格式化：无数据占位、区间相加取整、退化区间
- `start` 进行中 `stop` 的 token 竞态、迟到采集关闭
- 浏览器异常到错误码的归一（权限、无设备、占用、约束、未知）
- 通知码：`FEEDBACK_GUARD` / `MODE_SPEAKER` / `MODE_EC_FAILED` / `CAPTURE_RECOVERED` / `CONSTRAINT_DEGRADED`
- `suspended` / `interrupted` 进入与恢复、自动恢复、恢复后增益一致

## 已知限制

- **不承诺消除声学啸叫**：只做增益上限、限幅、高通与过载提示；物理闭环无法用软件消灭。
- **外放增强放大啸叫风险**：上限放宽到 +24 dB，守卫只提示、不自动降增益；一旦啸叫必须由用户手动降低增益或关闭增强。
- **外放默认关闭 EC**：回声可能更明显；开启 EC 会压低声量、让音色发闷并略增延迟，效果因设备而异。
- **蓝牙延迟不优化**：端到端通常增加 100–300 ms，仅通过设备名与 `outputLatency` 启发式提示，识别不保证准确。
- 未实现「回路延迟自测」：诊断分列为渲染估算（`baseLatency + outputLatency`）与采集常量估算（30–45 ms），总值为估算中值，**未含实测**。
- iOS / Safari 的 `interrupted` 行为与锁屏策略受系统限制，锁屏/切后台仍可能中断声音。
- 采集采样率、声道、回声消除能否生效由设备与浏览器决定，页面展示的是回读值而非请求值。
- 首版只使用系统默认输入设备，无设备选择下拉；热插拔自动恢复依赖浏览器 `ended` 事件。
- 移动端仅做 Chrome 模拟器走查，尚未覆盖真机与微信内置浏览器。
- 单包分层（`core / platform / ui`）而非 pnpm workspace 多包；契约与依赖方向不变，后续可平移为独立核心包。
