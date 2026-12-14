// loki-auth — tiny Touch ID helper for the Loki VS Code extension.
//
// Usage: loki-auth [--reason "text"] [--fallback] [--check]
//        loki-auth --visible <pid>
//   --reason    text shown in the macOS prompt ("<app> is trying to <reason>")
//   --fallback  allow "Use Password…" in the prompt (deviceOwnerAuthentication)
//   --check     only report whether authentication is possible, no prompt
//   --visible   report whether the app that owns <pid> (any descendant process,
//               e.g. the extension host) has a window on the current screen/Space.
//               Minimized windows and windows on other Spaces are not visible.
//               Needs no Screen Recording permission (no window titles are read).
//
// Prints one JSON line to stdout and exits:
//   0 = authenticated / ok, 1 = failed / cancelled, 2 = unavailable, 64 = bad usage

import AppKit
import CoreGraphics
import Foundation
import LocalAuthentication

func emit(_ ok: Bool, _ code: Int, _ message: String, biometry: String = "", extra: [String: Any] = [:], exitCode: Int32) -> Never {
    var payload: [String: Any] = ["ok": ok, "code": code, "message": message, "biometry": biometry]
    payload.merge(extra) { _, new in new }
    if let data = try? JSONSerialization.data(withJSONObject: payload),
       let line = String(data: data, encoding: .utf8) {
        print(line)
    }
    exit(exitCode)
}

func parentPid(of pid: pid_t) -> pid_t? {
    var info = kinfo_proc()
    var size = MemoryLayout<kinfo_proc>.stride
    var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
    guard sysctl(&mib, 4, &info, &size, nil, 0) == 0, size > 0 else { return nil }
    return info.kp_eproc.e_ppid
}

/// Walk up from a helper process (extension host) to the .app that owns the windows.
func owningAppPid(from start: pid_t) -> pid_t {
    var pid = start
    for _ in 0..<16 {
        if let url = NSRunningApplication(processIdentifier: pid)?.bundleURL,
           url.pathExtension == "app", !url.path.contains("/Frameworks/") {
            return pid
        }
        guard let parent = parentPid(of: pid), parent > 1 else { break }
        pid = parent
    }
    return start
}

func reportVisibility(of start: pid_t) -> Never {
    let appPid = owningAppPid(from: start)
    let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
    let windows = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] ?? []
    let visible = windows.filter { w in
        guard (w[kCGWindowOwnerPID as String] as? pid_t) == appPid,
              (w[kCGWindowLayer as String] as? Int) == 0,
              (w[kCGWindowAlpha as String] as? Double ?? 1) > 0,
              let b = w[kCGWindowBounds as String] as? [String: Any],
              let width = b["Width"] as? Double, let height = b["Height"] as? Double
        else { return false }
        return width >= 200 && height >= 150 // skip strips, tooltips and menus
    }
    emit(true, 0, visible.isEmpty ? "hidden" : "visible",
         extra: ["visible": !visible.isEmpty, "windows": visible.count, "appPid": Int(appPid)], exitCode: 0)
}

var reason = "unlock your code"
var allowFallback = false
var checkOnly = false

var args = CommandLine.arguments.dropFirst().makeIterator()
while let arg = args.next() {
    switch arg {
    case "--reason":
        guard let value = args.next() else { emit(false, -1000, "--reason needs a value", exitCode: 64) }
        reason = value
    case "--fallback": allowFallback = true
    case "--check": checkOnly = true
    case "--visible":
        guard let value = args.next(), let pid = pid_t(value) else { emit(false, -1000, "--visible needs a pid", exitCode: 64) }
        reportVisibility(of: pid)
    default: emit(false, -1000, "unknown argument: \(arg)", exitCode: 64)
    }
}

let context = LAContext()
context.localizedCancelTitle = "Cancel"
if !allowFallback { context.localizedFallbackTitle = "" } // hide "Use Password…"

let biometricPolicy = LAPolicy.deviceOwnerAuthenticationWithBiometrics
let anyPolicy = LAPolicy.deviceOwnerAuthentication

var policy = allowFallback ? anyPolicy : biometricPolicy
var error: NSError?

if !context.canEvaluatePolicy(policy, error: &error) {
    // Touch ID unavailable (lid closed, no sensor, locked out, not enrolled):
    // fall back to the Mac account password so the user is never locked out.
    error = nil
    policy = anyPolicy
    if !context.canEvaluatePolicy(policy, error: &error) {
        emit(false, error?.code ?? -1, error?.localizedDescription ?? "authentication unavailable", exitCode: 2)
    }
}

let biometry: String = {
    switch context.biometryType {
    case .touchID: return "touchID"
    case .faceID: return "faceID"
    case .none: return "none"
    default: return "other"
    }
}()

if checkOnly {
    emit(true, 0, policy == biometricPolicy ? "biometrics" : "password", biometry: biometry, exitCode: 0)
}

let done = DispatchSemaphore(value: 0)
var success = false
var failure: NSError?

context.evaluatePolicy(policy, localizedReason: reason) { ok, err in
    success = ok
    failure = err as NSError?
    done.signal()
}
done.wait()

if success {
    emit(true, 0, "authenticated", biometry: biometry, exitCode: 0)
}
emit(false, failure?.code ?? -1, failure?.localizedDescription ?? "authentication failed", biometry: biometry, exitCode: 1)
