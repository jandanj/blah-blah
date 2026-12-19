# ADR-0001：音频技术选型采用 Web Audio API 原生节点

- **状态**：已接受
- **日期**：2026-12-19
- **决策范围**：音频采集、处理与输出的技术栈；不涉及 UI 框架与后端
- **相关**：[ADR-0002](0002-gate1-parameter-fix.md)、[docs/roadmap.md](../roadmap.md)

## 背景

产品要在浏览器内做**实时监听（简易扩音）**：麦克风采集 → 高通 → 增益 → 限幅 → 当前输出设备回放。它与语音通话的技术要求几乎相反：

- 通话需要 EC / NS / AGC 全开；监听场景开启它们会吃掉用户自己的声音、压扁音色、增加延迟；
- 通话可接受 150–400 ms 延迟；监听超过约 100 ms 就会明显"声音跟不上嘴"；
- 首期要求零运维、可公网访问、无后端、音频不出浏览器。

约束：仅前端人力；需要最快拿到可访问版本；后续可能扩展录音、降噪、移动端原生音频，因此音频核心必须与 UI、平台解耦。

## 决策

1. 采集使用 `navigator.mediaDevices.getUserMedia`；
2. 处理与输出使用 **Web Audio API 原生节点**（`BiquadFilterNode`、`GainNode`、`DynamicsCompressorNode`、`AnalyserNode`）；
3. **零第三方音频依赖**：不引入 WASM、音频框架或 SDK；
4. 采集默认关闭 EC / NS / AGC，单声道 48 kHz，`latencyHint: 'interactive'`；
5. 核心与平台解耦：`core` 只依赖 `Platform` 接口与不透明句柄，唯一接触 `AudioContext` 的是 `platform/web-audio.ts`；
6. 实现形态为**单包分层**（`core / platform / ui`），而非最初方案中的 pnpm monorepo；分层约束通过目录与依赖方向保证。

## 备选方案

| 方案 | 否决/暂缓理由 |
|---|---|
| WebRTC `RTCPeerConnection` 本地环回 | 为网络传输设计，抖动缓冲 20–60 ms 不可控，调试成本高 |
| `ScriptProcessorNode` | 已在浏览器标记废弃，主线程运行，缓冲 1024+ 帧，易卡顿 |
| `AudioWorklet` 自定义 DSP | 首期没有必须自研的 DSP；保留为降噪/变声/真限幅的后期插槽 |
| WASM 音频库（Faust / JUCE-wasm 等） | 包体 +100 KB～2 MB，CPU 上升，部分许可证需审查；不解决当前主要矛盾 |
| `MediaStreamTrackProcessor` | 仅 Chrome 支持，不能作为跨端产品主线 |
| Capacitor / 原生 App | 能降低延迟，但首期触发条件未满足；换栈不提升响度上限 |

## 后果

**正向**

- 零运行时依赖、零安装、零后端；静态托管即可交付，隐私叙事成立（音频不出浏览器）。
- 原生节点在浏览器音频线程执行，无 JS 每帧开销；延迟达到平台可达下限（桌面 45–70 ms、iOS 50–85 ms、Android 90–160 ms）。
- `Platform` 接口 + 不透明句柄让核心可在 Node 环境用 Fake Platform 单测，当前 60 项单测不依赖浏览器。
- 后续换 AudioWorklet 或原生音频后端时，UI 与核心契约可复用。

**负向 / 代价**

- **延迟不可控**：每段缓冲由浏览器与系统决定，Android Chrome 无法降到 40 ms 以下；这是 Web 的结构性下限。
- **响度上限由 0 dBFS 与硬件决定**：应用只能做数字增益，不能超过系统音量。
- **无法彻底消除啸叫**：原生节点的增益/限幅只能缓解，真自激检测与自适应陷波未实现。
- **限幅器是近似**：`DynamicsCompressorNode` 无 lookahead，极端瞬态仍可能过冲。
- **单包分层弱于物理隔离**：依赖方向靠代码评审与目录约定，缺少 monorepo 的构建级约束。

## 重新评估条件

满足任意一条即重新评估本 ADR：

1. Gate 2 触发条件满足（移动端访问 ≥40%、移动外放使用 ≥50%、移动实测回路延迟 >100 ms、延迟/音量负面反馈 ≥30%、有真实"要装 App"样本，任意两条）；
2. 需要产品级降噪或变声，原生节点无法满足 → 引入 `AudioWorklet` + WASM；
3. 出现可复现的削波/破音投诉 → 用 `AudioWorklet` 实现带 lookahead 的软限幅；
4. 需要跨端一致的低延迟与后台运行 → 采用 Capacitor + 原生音频插件（见 [roadmap](../roadmap.md)）。

## 参考

- 技术方案《叭叭之声 — 技术栈与架构建议》v1.0 §4.1、§11（D1/D3/D5/D9）
- [src/platform/web-audio.ts](../../src/platform/web-audio.ts)
- [src/core/types.ts](../../src/core/types.ts)
