# 叭叭之声 · 实时监听 Web Demo

浏览器内的实时监听（简易扩音）工具：授权麦克风后，声音经高通、增益与限幅处理后，从当前输出设备实时回放。音频只在本机浏览器内处理，**不上传、不存储、无后端**。

> 第一期定位是"临时扩音 + 自听"，移动端优先。软件不承诺消除声学啸叫，也不优化蓝牙延迟；延迟数值全部是估算，不是实测。

## 功能范围

- **移动端单页布局**：顶栏（品牌 + 延迟徽标）、状态条、独立滚动内容区、**底部固定控制区**（增益推子 + 主按钮）；320 / 375 / 390 / 430 四档适配，≥431 px 居中显示
- **使用姿势**：耳机优先 / 外放分段控件；姿势只决定提示语与上限基数，不承诺音质
- **外放拆成两个独立开关**：`增益上限 +18/+24 dB`（默认 +18，开启需二次确认）与 `回声消除 EC`（默认关闭）
- 主增益滑杆：耳机固定 +6 dB / 外放 +18 dB / 外放增强 +24 dB；轨道标出 0 dB 风险区与上限止档，到顶与超 0 dB 给常驻内联提示
- **单一风险条按优先级折叠**：增强 > 啸叫 > 蓝牙/高延迟 > 距离，其余折叠为"还有 N 条提示"
- **延迟徽标**：两行显示分档与估算值（如 `约 72 ms` / `明显双声`），A–E 五档配色，点击打开诊断；文案固定标注"估算、未含声学传播"
- 输入 / 输出双电平 + 差值 chip（限幅时显示「限幅中」），静音输入显示 `−∞` 且不报警
- 诊断弹层：延迟分列（渲染估算 / 采集常量区间 / 端到端估算）、采集实际约束（EC / NS / AGC）、设备名两行截断、**增益实现度**与**5 分钟增益漂移**
- 错误视图：错误码 + 原因 + iPhone / Android 恢复路径 + 重试；`PERMISSION_DENIED` 含两条系统路径
- **挂起不自动恢复**：锁屏 / 切后台 / 来电后进入 `suspended`，只显示「恢复监听」，必须用户手势 `resume()`；连续 2 次失败转入错误视图并释放麦克风
- 外放增强在切耳机、停止监听、从挂起恢复后都会自动关闭，需重新二次确认
- 设备热插拔：刷新输出提示、把增益夹到当前模式上限，并提示"输出已切换"
- 啸叫守卫只提示、不自动扣增益；普通档 0.9 s、增强档 0.45 s 且阈值更低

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
│       ├── app.ts            # 事件 → DOM 绑定、视图与弹层，不含音频逻辑
│       └── latency.ts        # 延迟分档与徽标文案（纯展示）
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
- 外放增强：仅外放模式生效，主增益上限 +24 dB；切耳机、停止监听、从挂起恢复后自动关闭
- 采集约束默认：`echoCancellation: false`、`noiseSuppression: false`、`autoGainControl: false`、`channelCount: 1`、`sampleRate: 48000`；约束不满足时自动降级一次，并以 `track.getSettings()` 回读值展示
- EC 为外放模式的可选开关：开启后会压低声量、音色发闷并略增延迟，仅在回声明显时使用
- **增益健康度**：`gainAccuracyDb = 输出 RMS − 输入 RMS − 设定增益`（仅在输入可测且未被限幅压缩时采样，取滑动平均）；`gainDriftDb = 当前增益 − 用户最后一次设定值`，用于发现"系统偷偷改增益"的回归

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
| `diagnostics` | 采样率、渲染/采集延迟估算、实际约束、蓝牙/延迟风险、增益实现度与漂移 |
| `error` | 归一化错误（`code/title/action/retryable`）或 `null` |
| `notice` | 一次性提示（限幅、啸叫提示、外放、输出切换、降级等） |

状态机：`idle → requesting → ready → running → suspended → running`，任一步可进入 `error`，`dispose()` 为终态。所有迁移由核心内部校验，UI 只渲染事件。UI 的"正在切换"是本地忙碌态，不写入核心状态机。

### 挂起与恢复（不自动恢复）

1. 适配器监听 `AudioContext.statechange`，把 `suspended` / `interrupted` 上报核心。
2. 核心进入 `suspended`，停止电平轮询；UI 显示全屏覆盖层，底部控制区隐藏，只留「恢复监听」。
3. **核心不再尝试自动恢复**（`tryAutoResume()` 已删除）；即使上下文自行回到 `running`，状态也保持 `suspended`。
4. 用户点击「恢复监听」时才在点击手势内调用 `resume()`；成功后恢复诊断与原有增益，音频图不重建，增强档自动关闭并提示。
5. 连续 2 次恢复失败：UI 显示错误视图（`DEVICE_LOST`，建议刷新），并调用 `stop()` 保证麦克风已释放。

## 测试

`npm test` 使用 Fake Platform 驱动核心，不依赖浏览器：

- 状态机迁移（含幂等、dispose、错误态）
- 增益夹紧（耳机 +6 dB / 外放 +18 dB / 外放增强 +24 dB）与 `GAIN_LIMITED`、外放默认 0 dB
- 反馈守卫触发与不误触发；普通档/增强档阈值差异，且触发后不改变增益
- 外放增强开关上限切换、关闭恢复、切回耳机 / 停止监听 / 挂起恢复后自动关闭
- 外放默认关闭 EC、EC 开启/关闭时的重新采集与实际约束回读
- 延迟诊断分列渲染估算与 30–45 ms 采集常量
- 延迟徽标：A–E 分档阈值、边界档位、无数据占位、区间相加取整
- 增益健康度：实现度采样、漂移为 0，设备变化发出 `OUTPUT_CHANGED`
- `start` 进行中 `stop` 的 token 竞态、迟到采集关闭
- 浏览器异常到错误码的归一（权限、无设备、占用、约束、未知）
- 通知码：`FEEDBACK_GUARD` / `MODE_SPEAKER` / `MODE_EC_FAILED` / `OUTPUT_CHANGED` / `CAPTURE_RECOVERED` / `CONSTRAINT_DEGRADED`
- `suspended` / `interrupted` 进入与恢复；**上下文自行恢复也不得自动前进**

## 已知限制

- **不承诺消除声学啸叫**：只做增益上限、限幅、高通与过载提示；物理闭环无法用软件消灭。
- **外放增强放大啸叫风险**：上限放宽到 +24 dB，守卫只提示、不自动降增益；一旦啸叫必须由用户手动降低增益或关闭增强。
- **外放默认关闭 EC**：回声可能更明显；开启 EC 会压低声量、让音色发闷并略增延迟，效果因设备而异。
- **蓝牙延迟不优化**：端到端通常增加 100–300 ms，仅通过设备名与 `outputLatency` 启发式提示，识别不保证准确。
- 未实现「回路延迟自测」：页面内不做扫频或实测工具（会打断监听，EC 开启时也测不出）。徽标固定显示估算值：渲染估算（`baseLatency + outputLatency`）+ 采集常量 30–45 ms 的中值，**未含声学传播，也不是实测**。
- iOS / Safari 的 `interrupted` 行为与锁屏策略受系统限制，锁屏/切后台仍会中断声音，恢复必须由用户点击。
- 采集采样率、声道、回声消除能否生效由设备与浏览器决定，页面展示的是回读值而非请求值；被浏览器强制开启 AGC 时诊断行会标注"浏览器强制"。
- 首版只使用系统默认输入设备，无设备选择下拉；热插拔恢复依赖浏览器 `ended` / `devicechange` 事件。
- 移动端已完成 Chrome 390×844 与 320/375/430 模拟走查及真机尺寸截图，尚未覆盖真机声学环境与微信内置浏览器。
- 单包分层（`core / platform / ui`）而非 pnpm workspace 多包；契约与依赖方向不变，后续可平移为独立核心包。
