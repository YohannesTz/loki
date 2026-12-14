# Changelog

## 0.2.0

- Auto-lock now checks whether the window is actually off screen. Minimized windows and windows on another Space lock within about a second. A window that is unfocused but still visible next to another app locks only after `focusLossDelayMs` (default 2 minutes).
- New config keys: `lockWhenHidden` and `hiddenLockDelayMs`.
- Loki is now opt-in per workspace. `~/.loki/config.json` defaults to `"enabled": false`, and **Loki: Enable for This Workspace** creates `<workspace>/.loki/config.json` with `"enabled": true`.
- Added an icon and screenshots.

## 0.1.0

- First version: blurred lock screen, Touch ID unlock, auto-lock on focus loss, `.loki/config.json`.
