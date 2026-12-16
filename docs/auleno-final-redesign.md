# Auleno final redesign verification

The local branch starts at merged premium redesign d8b86c2. It retains the existing Next.js and Tauri applications, Firebase auth, academic data and calculations, Google Drive integrations, SQLite workspaces, PDF.js, and the existing installation identifiers and versions. See the [historical checkpoint](https://github.com/ronin-07/auleno/blob/1614c5299e92afe7c9ecf12d89db1aa6a01261a7/docs/auleno-final-redesign-checkpoint.md) for the original implementation sequence.

## Visual changes

- The reusable shell has one sticky 54 px toolbar on desktop, a forest sidebar, active page photography and adaptive content width. Home uses the seamless scene and panoramic course cards. Study shares the weekly and exam feature treatment across its five existing tabs.
- Tasks separates missed plans from overdue deadlines. The calendar retains its selected-day action and unscheduled drawer. Resources shows real connection, discovery and linking controls with distinct no-match states.
- Standard and immersive Focus share the existing timer, pause/resume and review state. The matte arc follows elapsed progress. Windows requests native fullscreen on immersive entry and restores the previous state on exit.
- The courtyard landing uses real screenshots of a synthetic sample workspace. Sign-in and first-run desktop setup use the same fixed framing. The web sign-in flow keeps the workspace splash until the current user's initial snapshot is ready or returns a recoverable error.
- Recovery and notification visuals share artwork and semantic colors. The PDF reader retains both document rendering and existing controls, with new chrome and a browser download from the existing opened PDF.

## Production configuration

| Area | Local redesign result | Release gate |
| --- | --- | --- |
| Firebase and Firestore | Same project configuration, account integration, collection names and rules. | Verify Google account sign-in and persistence in an isolated Preview project. |
| Vercel | No project, environment, domain, rewrite or deployment change. | Preview requires explicit authorization and must use the existing isolated setup. |
| Google OAuth and Drive | No scopes, redirect, client identity, folder, index or storage change. | Test with a disposable Drive folder and approved Preview credentials. |
| Browser storage | Existing keys and cache formats remain in use. | Verify existing preference, reading position, bookmarks and active timer recovery. |
| Windows | Same bundle ID, executable, storage paths, installer version and signing setup. | Build and run the current NSIS package, including upgrade and native fullscreen. |
| macOS | Same bundle ID, executable, storage paths and existing ad hoc signing. | Build Apple Silicon DMG and verify Finder, Dock, scaling, and replacement from previous build. |
| GitHub | Local feature branch and reversible commits. | No push, merge, workflow dispatch, release or publishing without authorization. |

## Historical PowerShell checks

From the repository root, using Node 24.x and Python 3.12:

```powershell
git show f6094fa
git log --oneline d8b86c2..f6094fa
git diff --name-status d8b86c2..f6094fa
git diff --check d8b86c2..f6094fa
python scripts/check_credentials.py
npm --prefix web ci --no-audit --no-fund
npm --prefix web test
npm --prefix web run lint
$env:NEXT_PUBLIC_STUDY_HUB_AUTH_MODE = 'local'
$env:NEXT_PUBLIC_API_URL = '/'
npm --prefix web run build
npm --prefix web run desktop:export

Push-Location backend
$env:STUDY_HUB_AUTH_MODE = 'local'
$env:STORAGE_BACKEND = 'sqlite'
.\.venv\Scripts\python.exe -m pip install -r requirements.txt -r requirements-dev.txt
.\.venv\Scripts\python.exe -m pytest -q
Pop-Location
```

The desktop installer commands and prerequisites are in [Desktop installers](desktop-install.md). Use an x64 Windows machine with MSVC Build Tools, the Windows SDK and WebView2. Use Apple Silicon with the native macOS tooling. Once authorized, the existing desktop workflow can run with the last successful package run as **previous_run** to exercise installer and synthetic workspace compatibility.

## Manual Preview checklist

1. In a private, isolated Preview, verify the tested commit, correct Firebase project and owner access. Sign in with Google, sign out, then repeat from a reopened browser. Delay the first snapshot and confirm that the shared splash stays visible through workspace readiness. Verify retry after an initial failure and that a failed refresh keeps the loaded workspace accessible.
2. Compare both themes at 390, 1366, 1920 and 2560 CSS px, plus 200% zoom. Review collapsed navigation, account tooltip, keyboard focus order, form errors, dialog return focus, reduced motion, long filenames and headings, and 0% and 100% progress.
3. In Home, Study, Tasks and Calendar, verify shared completion counts and past planned dates with future deadlines. Review all five Study tabs and confirm coursework, revision and exam focus are tracked independently. Schedule from Calendar by pointer and keyboard, including the unscheduled drawer, and verify that the deadline remains unchanged.
4. On an explicitly approved Preview Drive account with a disposable Goodnotes folder, discover and rescan backups, switch weeks while bulk items are selected, verify IDLCV and filename suggestions, then confirm the intended links and remove only a fixture link.
5. Open different synthetic lecture, exam and linked PDFs from all entry points. Verify original document colors, large and scanned PDFs, internal and external links, text selection, thumbnails, outline, bookmarks, zoom, split order, dock/expand, and web download. Delay the download, test immediate feedback and cancel, then retry, open a different file, and confirm that stale results cannot take over.
6. Run a timed session and Stopwatch. Pause, resume, enter and leave immersive mode, suspend or reload, and finish through review. Confirm progress and history on the other pages and that the linked task is not completed by the timer. Check animated, paused, disabled-motion and OS reduced-motion states.
7. Install real Windows and macOS test packages in disposable workspaces. Compare high-DPI Windows and Retina macOS. Verify taskbar, Dock and Finder icons. In Windows Immersive Focus, check that the system title bar is hidden and restored on exit. Try an upgrade over a previous installation using a backed-up workspace, retaining files, task state, reading position and settings. Verify offline startup and relaunch.
8. Record the exact commit and platform results. Keep live OAuth, Drive and native gaps open until reproduced on the real targets. Review [release and rollback](deploy-vercel-firebase.md#release-and-rollback) before requesting separate production approval.

## Actual acceptance results

The 94-row [scope tracker](auleno-final-scope.md) records implemented, optional, deferred, partially verified, and blocked requirements. Node 24.22.3, Python 3.12.10, and Chromium on Windows were used locally. The shipped Web entry was built with fixture-only Firebase settings for browser tests. The desktop frontend was exercised with the actual local Python backend and a fixture bridge for native window and file-picker calls.

| ID | Status | Evidence and remaining coverage |
| --- | --- | --- |
| T01 | PASS locally | TypeScript, 268 frontend tests, 195 backend tests, Next production and desktop static export completed. Baseline was 267/195. Whole-repo Gitleaks, dependency audits and hosted CI were outside these local results. |
| T02 | PARTIAL | Both themes captured for the six workspace pages, all five Study tabs, landing, login, native setup composition, splash, support, and PDF reader. Browser sizing covered 390, 1280/1366, 1920 and 2560 CSS widths on representative screens. Full page-by-page width/theme permutations and native scaling remain open. |
| T03 | PARTIAL | A 54 px workspace toolbar, persisted theme and existing Quick Focus controls passed browser checks. Other locale and collapsed tooltip combinations remain open. |
| T04 | PARTIAL | Fixture missed plan appeared separately from zero overdue deadlines in Tasks and Study. Existing task and calendar unit coverage passed. A full live cross-page completion walkthrough remains open. |
| T05 | PARTIAL | Five Study tabs and the empty semester dialog were exercised. Live creation, archive/restore, generating activities and the full edit/link/delete matrix remain manual. |
| T06 | PARTIAL | Course and exam progress logic tests passed, and the five Study tabs and Exam Prep link action were exercised. A populated past-paper workflow and live exam attempts, aid edits and pagination remain manual. |
| T07 | PARTIAL | Blank course, empty Resources, empty past papers, Tasks views and local no-match were covered. Full long-content and contextual empty-state permutations remain open. |
| T08 | PARTIAL | Monday-first calendar, selected agenda and existing keyboard scheduling controls preserved. Drag rules and planned-versus-due behavior have automated logic coverage. Full calendar drag, keyboard rescheduling and deadline invariance still need a live walkthrough. |
| T09 | PARTIAL | Local PDF link, library search, keyboard course filter and no-match passed. Existing acronym, filename and bulk selection tests passed. Live Drive discovery and link writes remain unverified. Compact grid was optional and omitted. |
| T10 | PARTIAL | Actual fixture PDFs rendered through PDF.js, including the scanned PDF in split view. Outline, search, zoom and dock/expand passed. Large files, all entry points, hyperlinks, text selection, marks UI and web download need a manual pass. |
| T11 | PARTIAL | Existing overlap, cancellation and stale-response logic tests passed. Fixed stale search feedback and numeric input races found during browser QA. The long-delay, cancel and network-failure matrix has not been replayed end to end. |
| T12 | PARTIAL | Live preset countdown, pause/resume, finish review, immersive enter/exit and focus return passed. Stopwatch, suspend and full timer reload still need device verification. |
| T13 | PASS for Chromium | Actual elapsed arc and paused stability checked. CSS uses the independent 6.5 s pulse and 1.025 maximum scale. Browser verified OS reduced motion and in-app motion-off. No native animation test or video was recorded. |
| T14 | PARTIAL | Landing links, subject previews, credential-blocked retry, auth geometry and desktop local choices checked. Public downloads stay unpublished. Real Google account sign-in remains unverified. |
| T15 | PARTIAL | Delayed authenticated snapshot fixture retained one web splash until response, then showed Home directly. Desktop initial recovery and retry exercised. Missing art and offline native launch remain manual. |
| T16 | PARTIAL | Both notification themes, immersive quieting code, branded 404 with valid status and safe return, and local recovery exercised. Critical/noncritical notification permutations, live provider failures and all eight recovery scenarios remain open. |
| T17 | PARTIAL | Task dialog Escape and restored focus, keyboard resource menu, selected icon contrast, responsive web, and reduced motion passed locally. Full WCAG 2.2 AA, screen reader, 200% text zoom, and native accessibility remain open. |
| T18 | PARTIAL | Long fixture course title and 0% progress captured. 100% and wider/narrower long-content permutations retain existing automated progress checks but are not fully captured. |
| T19 | PARTIAL | Both licensed fonts loaded in Chromium. Initial gzip JS/CSS was 321.9 KiB before and 329.2 KiB after. Three signed-out runs had layout shift no greater than 0.0002. Post-GC JS heap median moved from 3.65 to 3.77 MiB. Approved-art set is 5.59 MB on disk, including about 424 KiB of real marketing captures. Native whole-app memory and startup profiling remain open. A 454 ms local PDF click-to-first-canvas sample is directional only. |
| T20 | PARTIAL | The rebuilt Windows sidecar reopened a synthetic workspace seeded with the previous local binary. Task completion, linked/imported PDFs, reading position and bookmarks persisted. Live auth retention and full native installer upgrades remain unverified. |
| T21 | BLOCKED for full native packages | Desktop export passed. Windows bundled sidecar built and passed smoke (1.64–1.78 s to ready across fixture launches). Windows Tauri Cargo check stopped at missing MSVC link.exe. No current NSIS installer, native fullscreen appearance or taskbar verification. Apple Silicon build, DMG and native runtime were unavailable on this host. The Chromium fixture checked Windows fullscreen request/restore calls, not operating-system behavior. |
| T22 | PARTIAL | Local web browser checks and synthetic marketing captures passed. Live Preview, OAuth/Drive and hosted CI were not authorized for execution. No branch push, release, or deployment was performed. |

Intermediate issues found and fixed during QA included duplicate Calendar task actions, overdue label mismatches, task dialog focus return, and delayed PDF search feedback. Earlier browser runs also failed on a Study selector shared by two controls, stale build fixtures, and an incorrect theme switch in the harness. The clean final runs scoped controls to their roles and verified the built artifacts. Real PDF opening, explicit page navigation, split view, and original PDF document colors remain separate from native window verification.
