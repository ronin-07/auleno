# Auleno desktop test installers

The branding preview shows product version `0.9.0-alpha.1` and uses native installer version `0.9.1`. The bundle identifier remains `app.studyhub.desktop`. Use a disposable workspace for preview and upgrade testing. Uninstall and automatic-update verification remain part of 5.5G.

Auleno includes its local backend and opens without a sign-in, Python setup,
or terminal commands. The test installers offer a personal workspace and a
separate sample workspace with two PDFs and a task. Public builds open the
personal workspace directly. The workspace location is under **Settings → Storage**.

For historical 5.5A fixtures, see the [archived prototype guide](https://github.com/ronin-07/auleno/blob/1614c5299e92afe7c9ecf12d89db1aa6a01261a7/docs/desktop-prototype.md).

## Install

In the successful **Auleno desktop checks** run under **GitHub Actions**,
download and unzip the artifact for your platform.

- **Windows 11 x64** — Run the setup EXE in `studyhub-desktop-windows-x64`.
  Open **Auleno** from Start. Windows 11 includes WebView2, which the app uses
  to display the interface. The setup can download WebView2 if it is missing.
- **Apple Silicon Mac** — Open the DMG in `studyhub-desktop-macos-arm64`,
  drag **Auleno** into **Applications**, then open it from there. This test
  build uses ad-hoc signing with hardened runtime disabled so the packaged
  Python backend can load its bundled libraries. For a build you have verified,
  follow any [macOS approval prompt](https://support.apple.com/en-us/102445).

## Test the installed app

1. Disconnect from the internet and launch Auleno. Choose **Try sample
   workspace** and confirm the dashboard opens. On an existing beta install,
   open **Settings → Workspace** to switch. A workspace previously created with
   sample data stays available as the sample workspace.
2. In **Tasks**, complete **Desktop smoke test**. Quit and reopen Auleno
   offline. The task should still be complete.
3. Open **Study → Desktop prototype PDFs → Week resources**. Use the open
   buttons next to the sample textbook and scan. Check outline navigation,
   PDF search, zoom, split view, and minimizing and expanding the reader.
4. In **Resources → Upload file**, select **Link to original**, choose two PDFs,
   and check their names before adding them. Remove one from the selection if
   needed. Choose a course and week, a course-wide location, or **My PDFs**.
   Repeat with **Import a copy** and one of the same originals. Use the
   **All PDFs**, **My PDFs**, and course filters to check where they landed.
   The picker supports 30 files at a time and 100 MiB per PDF.
   Drop PDFs from Explorer or Finder onto **Resources** and confirm they appear
   in the same review form. Check that the library changes after **Add PDFs**.
   Drop a PDF on **Home** or **Study**, then return to **Resources**. The drop
   should leave the page and the PDF selection unchanged.
   Try a non-PDF and check that the previous selection remains available.
   Use the Course menu by mouse and keyboard in both themes.
5. Close the reader tab and edit or replace the original PDF at the same path.
   Reopen the linked PDF to see the change. Open the imported copy and confirm
   it still has the earlier contents. Move the original, reopen its link, and
   use **Locate file** to choose the new path. The link keeps its reading position
   and notes.
6. Switch to your personal workspace, then back to the sample. Verify that
   adding PDFs or completing tasks in one workspace leaves the other separate.
7. In your personal workspace, use **Settings → Storage → Change location…**.
   Choose a test location where Auleno can create a **Study Hub Workspace**
   folder. After the app reloads, verify the new path under Storage, the reading
   position of an imported PDF, and that your linked PDF still opens from its
   original location.
8. On Windows 11, toggle the app theme and check the native title bar. Drag the
   window and hover over Maximize to verify Snap Layouts. Start a Focus session, enter Immersive Focus and verify the native title bar is hidden. Exit with Escape or Exit immersive and confirm the original window state and active timer are restored.
9. Quit and reopen several times. Auleno should reconnect each time.
   If startup fails, use **Retry loading** and check the diagnostic text on
   that screen.

Actions records installer size and the time to the first successful native
workspace request. The provisional target is **50 MB per installer**.

## Build from source

Use native Python 3.12 and Node.js 24, plus the
[Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your OS.
From the repository root, install the locked desktop requirements into a
dedicated build environment. Run the following using that environment's Python.
For a beta build, use `$env:STUDY_HUB_DESKTOP_BETA = '1'` in PowerShell or `export STUDY_HUB_DESKTOP_BETA=1` in a macOS shell. Omit the flag for a personal-workspace build.

```sh
python -m pip install -r backend/requirements-desktop.txt
python backend/build_desktop_sidecar.py
npm --prefix web ci
```

- Windows x64
  `npm --prefix web run desktop:build -- --target x86_64-pc-windows-msvc --bundles nsis -- --locked`.
- Apple Silicon
  `npm --prefix web run desktop:build -- --target aarch64-apple-darwin --bundles app,dmg -- --locked`.

Builds are under `web/src-tauri/target/<target>/release/bundle/`. The workflow
tests the frozen backend, including setup and local PDF storage, then runs the
native startup and shutdown check from the installed Windows app and the signed
macOS app bundle.

To compare packaged versions in CI, use **Auleno desktop checks → Run workflow** and enter a successful earlier desktop run ID in **previous_run**. Its Windows and Apple Silicon artifacts must still be available. The workflow verifies the Windows installer over the prior installation, compares the macOS bundle identifier and reopens synthetic data seeded through the old backend. It then launches the newly packaged app.

The Windows workflow produces a test NSIS installer without Authenticode signing. The Apple Silicon DMG contains an ad-hoc-signed app. Review the actual startup appearance, taskbar and Dock icons, and an upgrade with a backed-up local workspace before distribution.
