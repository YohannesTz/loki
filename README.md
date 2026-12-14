<p align="center">
  <img src="media/icon.png" width="96" alt="Loki icon" />
</p>

<h1 align="center">Loki</h1>

<p align="center">
  Lock your VS Code workspace behind <b>Touch ID</b>.<br/>
  Your code and folders stay hidden until you scan your fingerprint.
</p>

<p align="center">
  <img src="media/lock-dark-idle.png" width="760" alt="Loki lock screen, dark theme" />
</p>

## What it does

- **Blurred lock screen.** When locked, the editor area shows a blurred backdrop with an **Unlock** button, and the status bar shows `🔒 Unlock`. The backdrop is random decoy code, so your real code is never drawn behind the blur.
- **Touch ID to unlock.** Clicking **Unlock** opens the macOS fingerprint prompt. If Touch ID isn't available (lid closed, external keyboard without a sensor), it asks for your Mac password instead, so you can't get locked out.
- **Code and folders hidden.** While locked, open editors are closed, the Explorer, Quick Open and Search show nothing, and the side bar, terminal panel and secondary side bar are closed. Any file opened while locked is closed right away. After you unlock, everything comes back, including the editors you had open.
- **Auto-lock.**
  - It locks within about a second when the window is minimized or swiped to another Space.
  - If the window is still on screen and you're just using another app beside it, Loki waits (2 minutes by default) before locking.
  - It also locks when VS Code starts.
- **Per project.** Turn it on only for the workspaces you choose, using a `.loki/config.json` file in each one.

| Waiting for Touch ID | Light theme |
| --- | --- |
| <img src="media/lock-dark-waiting.png" alt="Waiting for Touch ID" /> | <img src="media/lock-light-idle.png" alt="Light theme" /> |

The lock screen follows your VS Code color theme.

## Requirements

- **macOS** on a Mac with Touch ID. Without Touch ID, your Mac password is used.
- **VS Code** 1.85 or newer.

## Install (from file)

Loki isn't on the VS Code Marketplace yet. Install it from the `.vsix` file:

1. Download **[`loki-0.2.0.vsix`](https://github.com/YohannesTz/loki/raw/main/release/loki-0.2.0.vsix)**. It's also attached to the [latest release](https://github.com/YohannesTz/loki/releases/latest).
2. Install it in one of two ways:
   - **In VS Code:** open the Extensions view (`⇧⌘X`), click the `…` menu at the top, choose **Install from VSIX…**, and pick the file.
   - **From a terminal:**
     ```sh
     code --install-extension loki-0.2.0.vsix
     ```
3. Reload VS Code.

## Turn it on for a project

Loki does nothing until you turn it on for a workspace:

1. Open the project folder in VS Code.
2. Open the Command Palette (`⇧⌘P`) and run **Loki: Enable for This Workspace**.
3. This creates `.loki/config.json` in the project root with `"enabled": true`. Loki now locks this workspace whenever the window leaves the screen, and when VS Code starts.

Add `.loki/` to the project's `.gitignore` so your lock settings stay on your machine:

```gitignore
.loki/
```

## Configuration

Settings are merged in this order, with later ones winning:

1. Built-in defaults
2. `~/.loki/config.json`: defaults shared by every workspace (created on first run, with `"enabled": false`)
3. `<workspace>/.loki/config.json`: settings for one project

Comments and trailing commas are allowed in these files, and changes apply right away.

```jsonc
{
  "enabled": true,               // lock this workspace at all
  "lockOnStartup": true,         // lock when the window opens
  "lockWhenHidden": true,        // lock when minimized or on another Space
  "hiddenLockDelayMs": 0,        // ...after it has been off screen this long
  "lockOnFocusLoss": true,       // lock when unfocused but still visible
  "focusLossDelayMs": 120000,    // ...after this long (2 minutes)
  "allowPasswordFallback": false,// show "Use Password…" in the Touch ID prompt
  "authReason": "unlock your code in VS Code",
  "hideFileTree": true,          // hide all files in Explorer / Quick Open / Search
  "closeSidebar": true,
  "closePanel": true,            // terminal / output panel
  "closeAuxiliaryBar": true,     // secondary side bar (chat, etc.)
  "saveDirtyOnLock": false,      // save unsaved files so they can be closed too
  "restoreEditors": true,        // reopen your editors after unlocking
  "reopenSidebar": true,
  "blurStrength": 14             // backdrop blur in px (2–40)
}
```

## Commands

| Command | Shortcut |
| --- | --- |
| **Loki: Lock** | `⌘⌥⇧L` |
| **Loki: Unlock** | |
| **Loki: Enable for This Workspace** | |
| **Loki: Open Config** | |

## How it works

- **Touch ID:** a small native helper (`native/loki-auth.swift`) calls Apple's `LocalAuthentication` framework.
- **Off-screen check:** the same helper asks `CGWindowListCopyWindowInfo` whether any VS Code window is on the current screen. It reads no window titles or contents, so it needs no Screen Recording permission. This runs only while VS Code is unfocused, once per second.
- **Hiding files:** while locked, Loki temporarily adds `"**": true` to the workspace's `files.exclude` setting, and puts the original setting back when you unlock.

## Limits

Loki is a **privacy screen**, not encryption. It keeps your code off the screen, away from people looking over your shoulder, from screen sharing and from Mission Control. It does **not** protect files from someone who can use your Mac: they can still read them in Terminal or Finder, or turn the extension off.

Other things to know:

- **Unsaved editors** can't be closed without a save prompt. They stay open behind the lock screen, so their tab titles are still visible. Set `"saveDirtyOnLock": true` to close them too.
- **`.vscode/settings.json`:** `hideFileTree` writes to this file while locked and restores it on unlock. If the file didn't exist before, an empty one may be left behind.
- **Several VS Code windows:** if another VS Code window is visible, Loki treats the app as on screen. A minimized window then locks after `focusLossDelayMs` instead of within a second.
- **Tab groups:** split editors are merged into one group while locked. Editors are reopened in their original columns.

## Build from source

You need the Xcode Command Line Tools (`xcode-select --install`) and Node.js.

```sh
git clone https://github.com/YohannesTz/loki.git
cd loki
npm run build:native   # universal (arm64 + x86_64) bin/loki-auth
npm run package        # writes release/loki-<version>.vsix
```

You can also open the folder in VS Code and press **F5** to run Loki in a separate development window.

## License

[MIT](LICENSE)
