import Foundation
import AVFoundation
import Capacitor

/**
 * 扩音版技术骨架：把 AVAudioSession 固定为「同时开麦 + 扬声器优先」。
 *
 * 只做路由与诊断，不做 DSP（增益 / 陷波 / 限幅 / 啸叫检测），也不处理
 * 蓝牙 / 3.5 mm / USB 等外接设备的选择逻辑。
 *
 * JS 侧接口见 native-app/main.ts 的 MegaphoneAudioPlugin：
 *   ensureSpeaker()  -> RouteSnapshot + { options, overrideApplied }
 *   getOutputRoute() -> RouteSnapshot
 *   releaseSession() -> { released }
 *   routeChange 事件 -> RouteSnapshot + { reason }
 */
@objc(MegaphoneAudioPlugin)
public class MegaphoneAudioPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "MegaphoneAudioPlugin"
    public let jsName = "MegaphoneAudio"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "ensureSpeaker", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getOutputRoute", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "releaseSession", returnType: CAPPluginReturnPromise)
    ]

    /// .playAndRecord 默认走听筒，必须显式 defaultToSpeaker；不声明任何蓝牙 option。
    private let speakerOptions: AVAudioSession.CategoryOptions = [.defaultToSpeaker]

    /// 明确属于「外接输出」的端口原始值。命中即说明产品前提不成立。
    private let externalPortRawValues: Set<String> = [
        "Headphones", "HeadsetMic", "LineOut", "AirPlay", "HDMI",
        "BluetoothA2DPOutput", "BluetoothHFP", "BluetoothLE",
        "USBAudio", "CarAudio", "AVB", "DisplayPort", "Virtual", "HearingAid"
    ]

    override public func load() {
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleRouteChange(_:)),
            name: AVAudioSession.routeChangeNotification,
            object: nil
        )
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
    }

    // MARK: - Plugin methods

    @objc func ensureSpeaker(_ call: CAPPluginCall) {
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.playAndRecord, mode: .default, options: speakerOptions)
            try session.setActive(true)
            // 类别 + defaultToSpeaker 之后仍显式覆盖一次，避免被上一次会话的路由残留影响。
            try session.overrideOutputAudioPort(.speaker)

            var payload = routeSnapshot()
            payload["options"] = ["DefaultToSpeaker"]
            payload["overrideApplied"] = true
            call.resolve(payload)
        } catch {
            call.reject(
                "ensureSpeaker 失败：\(error.localizedDescription)",
                "AUDIO_SESSION_ERROR",
                error
            )
        }
    }

    @objc func getOutputRoute(_ call: CAPPluginCall) {
        call.resolve(routeSnapshot())
    }

    @objc func releaseSession(_ call: CAPPluginCall) {
        do {
            // 停麦 / 退出验证时释放音频会话，避免继续占用录音通道。
            try AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            call.resolve(["released": true])
        } catch {
            call.reject(
                "releaseSession 失败：\(error.localizedDescription)",
                "AUDIO_SESSION_ERROR",
                error
            )
        }
    }

    // MARK: - Route

    @objc private func handleRouteChange(_ notification: Notification) {
        var reason = "unknown"
        if let number = notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? NSNumber {
            reason = String(number.intValue)
        }
        notifyListeners("routeChange", data: routeSnapshot(reason: reason))
    }

    private func routeSnapshot(reason: String? = nil) -> [String: Any] {
        let session = AVAudioSession.sharedInstance()
        let outputs = session.currentRoute.outputs
        let portTypes = outputs.map { $0.portType.rawValue }
        let primary = outputs.first

        var payload: [String: Any] = [
            "portType": primary?.portType.rawValue ?? "unknown",
            "portName": primary?.portName ?? "unknown",
            "portTypes": portTypes,
            "isBuiltInSpeaker": portTypes.contains("Speaker"),
            "isReceiver": portTypes.contains("Receiver"),
            "isExternal": portTypes.contains { externalPortRawValues.contains($0) },
            "category": shortCategory(session.category),
            "mode": shortMode(session.mode),
            "sampleRate": session.sampleRate,
            "ioBufferDuration": session.ioBufferDuration,
            "outputChannels": session.outputNumberOfChannels,
            "outputVolume": session.outputVolume
        ]
        if let reason = reason {
            payload["reason"] = reason
        }
        return payload
    }

    private func shortCategory(_ category: AVAudioSession.Category) -> String {
        category.rawValue.replacingOccurrences(of: "AVAudioSessionCategory", with: "")
    }

    private func shortMode(_ mode: AVAudioSession.Mode) -> String {
        mode.rawValue.replacingOccurrences(of: "AVAudioSessionMode", with: "")
    }
}

/**
 * 应用内插件不走 npm 包，CLI 的 packageClassList 不会包含它，
 * 因此在 bridge 就绪后手动注册一次。SceneDelegate 使用本类作为根控制器。
 */
final class MegaphoneBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        bridge?.registerPluginInstance(MegaphoneAudioPlugin())
    }
}
