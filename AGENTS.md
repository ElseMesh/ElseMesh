# ElseMesh repository guidance

## Network and elevated commands

- Always run network-related commands in an escalated shell, even when they only access localhost. This includes `curl`, HTTP clients, browser/CDP checks, SSH, and Git fetch/push. Use an escalated shell for other commands that require elevated permissions as well.
- Treat automatic escalation-review failures caused by backend usage limits, capacity, or temporary tool availability as tool-access failures, not as a user's denial of permission. If the user has authorized the action, proceed when the tool becomes available; do not tell the user they withheld permission. Explain the actual temporary tool restriction only when it still prevents the operation.
- Always use an escalated shell when checking running processes or process ownership (for example, `ps`, `pgrep`, or inspecting `/proc`); an un-escalated process listing may be incomplete or misleading.
- For the ElseMesh root repository and its submodules, push completed changes to `origin/main` on the corresponding `github.com/ElseMesh` repository. Verify each repository's `origin` URL before pushing.
- Never use the user's Cloudflare account or credentials for world CDN storage or publication, including for a test upload. Do not query or inspect those credentials. Cloudflare CDN publication is only an optional, world-operator-run path from a separately controlled account; this session must use local staging or a non-Cloudflare/operator-controlled static host.
- For a process owned by the current user, set resource limits such as `MemoryMax` without `sudo` by launching it in an unprivileged user scope, for example `systemd-run --user --scope --property=MemoryMax=3G COMMAND`. The limit applies to processes launched in that scope; setting a limit on an already-running process may require a separate supported user-manager operation. This machine accepted `MemoryMax` on a user scope; on other machines, verify that the user manager and cgroup setup support the requested property, then confirm the effective value with `systemctl --user show UNIT -p MemoryMax`. Do not use `systemd-run --user` for system scopes. Use a system scope only when system-level ownership or controls are required; then use the escalated shell and invoke `sudo -n /usr/bin/systemd-run` so the command cannot prompt for a password. Confirm the exact scope options first; `--wait` cannot be combined with `--scope`.

## Design maturity and compatibility

- ElseMesh is not published yet. Do not optimize for backwards compatibility by default or preserve current behavior solely because it already exists.
- Whenever changing an existing implementation or API, always consider whether it should be redesigned. Prefer the clearest architecture for the intended product, and update callers, tests, and documentation together when changing an unstable interface.
- Refer to the sole world-server daemon and executable as `worldd`. A ThruHold is a hosted world, not a daemon. `server/worldd` is an internal source/package path.

## Renderer and world ownership

- Renderer neutrality is a fixed architecture requirement. World repositories own authored world data, renderer-independent simulation, and portable asset inputs. They must not own production WebGPU/WebGL presenters, backend shader code, renderer-specific component adapters, or backend material compilers.
- ElseMesh owns renderer selection and translates the same world-authored contract into WebGPU and WebGL presentation. Do not migrate a feature one backend at a time or move an existing backend implementation into a world as an intermediate step.
- Before migrating a presentation feature, define the renderer-neutral inputs and outputs and implement the contract in both ElseMesh backends with a shared conformance fixture. World-specific appearance belongs in portable assets or data for that contract; backend shader source is not a translation format. If the contract cannot yet preserve the required appearance, leave the feature on its current path and record the missing contract or parity evidence. Do not create a second world-owned renderer path to fill the gap.
- Treat existing world-owned backend presentation code as migration debt, not as precedent for new work. The complete boundary and migration gate are documented in `docs/graphics-content-boundary.md` and `docs/world-material-graph.md`.

## Persistent artifacts

- Use `/var/tmp` only for disposable or reproducible scratch, caches, and build output. Never keep the only copy of a source file, deliverable, or evidence that must survive cleanup there; put repository material in Git and other retained user data in an appropriate persistent location outside temporary storage.

## Pi3 test scope

- Pi3 is suitable for network and connectivity checks, such as ZeroTier membership, interface and route selection, reachability, and service responses. Do not use Pi3 to assess graphics, rendering quality, frame rate, or other visual performance; its old browser and low-powered hardware make those results unrepresentative. Use the Flip7 isolated virtual display for graphics and visual checks.
- For graphics or visual checks from Flip7, connect Flip7 directly to the ElseMesh ZeroTier network and test its direct path to `worldd`; do not route the visual test through Pi3. Pi3 remains a separate network and connectivity test host.
- Pi3 may be a secondary invite client when Flip7 is unavailable, but treat its host-level network checks and browser invite/rendering results as separate evidence.

## Evidence and assumptions

- Do not present guessed values or behavior as verified facts. Check source code, runtime evidence, or authoritative documentation first. If a provisional assumption must be used, label it explicitly as an assumption in the relevant code comment or documentation, and record what evidence is still needed to verify it.
- Keep `GOAL*.md` files focused on the goal, requirements, completion criteria, and concise progress summaries. Progress percentages are appropriate there, and every roadmap TODO item must include a `% done` value. Investigation findings, test logs, and chronological evidence belong in the relevant topic or evidence document; link to that material from the goal file when useful.

## Shared-file commits

- For multi-step tasks, make regular checkpoint commits as coherent, file-specific groups after relevant checks pass; do not defer all commit work until the end. Keep each checkpoint scoped to the active goal and exclude generated assets, source media, and secrets unless explicitly requested.
- Keep commits focused on the active goal. A change being important or commit-worthy for another goal does not make it part of the current goal.
- If a shared file contains an edit required by the active goal alongside another agent's edit, do not discard or split that other edit just to make the commit appear single-purpose. Commit the shared file and describe both edits in the commit message.
- Leave files unrelated to the active goal untouched. Commit work when that work shares a file the active goal already needs to change.

## World bridge build output

- Build a world .NET bridge from the external ElseMesh build tree with `--artifacts-path WorldBridge.build`. The project has an initial MSBuild guard that rejects builds unless the project is under a repository root named `elsemesh.build`. The root `.gitignore` protects this persistent build directory from `cpto` cleanup; do not put generated bridge output under a world source repository.
- Use `cpto -r SOURCE BUILD` to sync a Git repository and its initialized submodules recursively into the matching build tree. It does not fetch or initialize submodules, and it excludes Git metadata. This keeps nested world repositories in the external ElseMesh build copy aligned with their source repos. `-r` supports ordinary forward Git-aware copies; specialized modes such as `--update-existing`, `--lngit`, `--delete`, and `-m` remain separate. Keep generated build output protected by the relevant `.gitignore` rules.
- Run a long-lived bridge from a stable installed directory under the matching application library path, with its working directory in the matching application state directory; do not point its service at the mutable build tree. Use the owning world repository's install helper to stage updates, stop the service before replacing installed assemblies, then restart it and roll back the replacement if startup fails. Keep only the latest installed copy; do not accumulate versioned release directories. This avoids replacing mapped .NET assemblies while live. For ad-hoc processes that still load from a build tree, check for services and workers using that tree, stop only task-owned processes cleanly, verify exit, then run `cpto` and build. A live provider whose mapped assemblies were replaced terminated with `SIGBUS` in CoreCLR; .NET cannot catch this signal inside the process.
- Keep source synchronization and compilation as separate commands. After `cpto -r SOURCE BUILD` finishes, run `dotnet build` with `BUILD` as its working directory and a relative, ignored artifacts directory. Do not chain the build after `cpto` while still in the source tree, and do not expand the artifacts path from the source tree's `$PWD`.

## Browser process cleanup

- Stop every browser process I own as soon as it is no longer needed for the task, including after a visual check. Identify owned browsers by their dedicated systemd unit, process group, or isolated profile; never kill unrelated user browsers or another agent's browser.
- For project review displays, use the `weston-game-review` skill and its checked-in config/launcher. Do not start Weston with `--no-config` or silently inherit the machine-wide config.

## Transfers to the Flip7

- For large files sent to or from the Flip7, use `rsync` over SSH rather than `scp`. The SSH link can interrupt bulk transfers, while rsync can resume them. Use `--partial --append-verify` for resumable file transfers.
- Keep disposable Android binaries and test state under Termux's `$PREFIX/tmp`; do not overwrite the installed daemon or its persistent ZeroTier identity.
- Transfer to a temporary filename, verify the remote SHA-256 against the build artifact, then rename it into place before execution. Remove the temporary artifacts after the test.
- Use SSH for short remote commands and status checks; use USB ADB when available for stable bulk transfers or screen capture.
- For remote ADB control, retain both legacy TCP and paired Wireless Debugging TLS connections. Use `/home/rebroad/bin/adb-connect-dual <legacy-host:port>` to rediscover the current TLS port through the legacy connection; it leaves both transports connected and never queries power state or wakes the phone. Do not repeatedly run `dumpsys power`; it is read-only and cannot wake the device.

## Flip7 display safety

- Never use, control, launch apps onto, or capture the Flip7's physical/main display for development checks.
- Run visual and renderer checks only in an isolated Android virtual display. Prefer `scrcpy --new-display` when available; explicitly target and capture that virtual display ID.
- Never open a normal scrcpy GUI window for Flip7 checks: it can take desktop keyboard/mouse focus. Prefer headless scrcpy with `--no-window --no-control --no-audio --record=<temporary-file>`, which has no window to minimize or focus. If a visible scrcpy window is ever necessary, it must start minimized and must not take keyboard or mouse focus; if scrcpy cannot guarantee both, use the headless mode instead. Create the virtual display without `--start-app`, then launch the app with `adb shell am start --display <logical-display-id> ...`.
- `scrcpy` reports an Android logical display ID, while `screencap -d` requires the corresponding SurfaceFlinger display ID. Map the `scrcpy` virtual display by its `displayName="scrcpy"`/`uniqueId` in `dumpsys SurfaceFlinger --display-id`, then pass only that virtual display ID to `screencap -d`; never use the default capture target or `screencap -a`.
- Start the app on the virtual display and verify its activity reports that display ID before capture. Avoid app launches or input on either physical Flip7 panel.
- Keep one headless scrcpy session with `--keep-active` alive for the duration of a visual check, then stop it after capture. Do not repeatedly wake the phone between checks; if it is asleep, wait for the user to wake it or use the single authorized wake procedure before creating the virtual display.
- After the host scrcpy client exits, verify that its Android-side `scrcpy.Server` process has exited and that the task-owned virtual display is gone. If the server remains, identify it by the exact scrcpy session ID/command line and stop only that process; never use a broad process kill. An orphaned server can keep the virtual display alive. If the virtual display is `OFF` and its capture is blank, stop the check without retrying or waking the phone.
- If an isolated virtual display cannot be created and targeted, stop the visual check and report the limitation. Do not fall back to the main display.
