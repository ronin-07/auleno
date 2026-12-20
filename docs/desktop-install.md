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
4. In **Resources → Add PDFs → This computer**, select **Link to original**, choose two PDFs,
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

## Watched folders

In either test workspace, open **Resources → Add PDFs → Watched folders**. Choose a folder with the native picker. Auleno checks it and its subfolders every 30 seconds while open. Use **Refresh** for an immediate check. Review the list, select up to 30 PDFs, choose storage and destination, then add them. Stopping a watch leaves existing resources and originals in place.

Linked PDFs reflect changes at the same path when reopened. Imported copies are independent. If the original moves, use **Locate file** on its existing link. A watched folder only suggests paths that are new to the library. It does not silently replace files, update copies or remove annotations. Locally synced cloud files must be readable by the operating system.

Each workspace can watch eight folders. A scan examines up to 10,000 entries per root and returns up to 500 new PDFs. Choose smaller subfolders for larger libraries. Hidden dot entries, symbolic links, junctions and managed copies are skipped.

## Direct Google Drive imports

Open **Resources → Add PDFs → Google Drive** in either test workspace. Sample and Personal keep separate Drive credentials, watched folders, links and offline copies. Use synthetic documents for testing. Choose **Connect Google Drive** or **Allow read-only browsing**. Approve access in the system browser once per workspace and account. Auleno can read and download all accessible Drive files. It lists folders and PDFs on demand without indexing Drive. Use **Browse Drive folders** to open My Drive inside Auleno. Search by name prefix across Drive or open folders and choose **Show more** to load another page. Select up to 30 PDFs across folders and searches, review the destination and link them. Suggestions use course codes, titles and explicit week labels on this device. Choose **Make available offline** to keep updated copies (100 MiB per file, 250 MiB per import). Otherwise opening requires internet and uses temporary storage. Earlier standalone imports remain local.

Auleno checks linked files on startup, every 15 minutes while running, on network reconnection and on opening the Drive tab or a linked PDF. **Sync now** checks all linked PDFs. An open reader keeps its current version until reopened. Verify page-based notes after document layout changes. **Manage offline copies** changes storage for an existing link. When access expires, choose **Reconnect Google Drive** and authorize the original account. Existing links remain in place without reopening the file picker. Disconnect clears the local Google credential and keeps offline PDFs. Remove the app from your Google account to revoke provider access.

Opening the picker reuses the saved session. Older file-specific grants need a one-time upgrade. Reconnect if Google expires or revokes the grant. Auleno uses Windows Credential Manager or macOS Keychain for refresh credentials. External OAuth testing grants may expire after seven days. No user API keys or Google Drive desktop installation are needed.

### Publisher configuration

1. Enable the Drive API and configure the restricted `drive.readonly` scope, OAuth audience, consent screen and approved test users. Keep prior clients and APIs in place for older installers. Create a Desktop app OAuth client per target platform. Follow the [Drive scope guide](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) and [installed app authorization guide](https://developers.google.com/identity/protocols/oauth2/native-app).
2. Before building Tauri locally, set `AULENO_GOOGLE_DESKTOP_CLIENT_ID` and `AULENO_GOOGLE_DESKTOP_CLIENT_SECRET` from the same **Desktop app** client. The installer workflow pairs repository variables `AULENO_GOOGLE_CLIENT_WINDOWS` and `AULENO_GOOGLE_CLIENT_MACOS` with Actions secrets `AULENO_GOOGLE_SECRET_WINDOWS` and `AULENO_GOOGLE_SECRET_MACOS` respectively. Both values are required per target. Google requires the desktop client secret for token exchange and refresh. Anyone with an installer can extract that value, so never use a Web client secret, service account key or user token. Keep PKCE enabled and keep the values out of source control and logs.
3. On both operating systems verify consent, cancellation, denied access, offline retry, duplicate import and reopening an imported copy offline with synthetic files before distribution. Confirm Google accepts the desktop client and PKCE exchange. Complete any required publisher verification. The system browser returns to a temporary IPv4 loopback listener. The in-app browser requests `drive.readonly`. Before beta distribution, document scope justification, privacy disclosures, consent testing, any required verification and the security assessment decision. Confirm costs before public distribution.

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
