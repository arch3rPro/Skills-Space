# Release workflow

The latest stable release is [v0.3.1](https://github.com/arch3rPro/Skills-Space/releases/tag/v0.3.1). See the [release notes](../releases/0.3.1.md), [main build](https://github.com/arch3rPro/Skills-Space/actions/runs/52229511984), [macOS arm64 build](https://github.com/arch3rPro/Skills-Space/actions/runs/52234537765) and [release assembly](https://github.com/arch3rPro/Skills-Space/actions/runs/52239982626).

## Testing in-app updates on macOS

The original 0.3.0 app requires a manual upgrade. To test update discovery against 0.3.1, build current source with a temporary Tauri JSON override passed via `--config`. Set a distinct product name and bundle identifier, version `0.3.0`, and the release's verified public updater key in `plugins.updater.pubkey`. Keep the repository version unchanged. Run a disposable copy outside Applications. Check that About shows the lower version and offers 0.3.1 after checking for updates.

Record discovery separately from download, signature verification, installation and restart. Installing the official update replaces the test bundle and restores the production identifier. Close the production app before testing that step.

## Authorization and triggers

When preparing a new app version, increment only the patch number by default. Ask the user for explicit approval before changing the minor or major version, including changes from 0.3.x to 0.4.0 or from 0.x to 1.0.0. A request to prepare a release alone does not authorize either change.

Both workflows use only `workflow_dispatch`. Pushes, pull requests, tags and release events do not trigger builds. Do not dispatch a build, create a tag, prepare a draft or publish without the user's instruction for that action. Committing workflow files does not authorize execution.

## Build installers

1. Commit the intended source and reviewed release notes to the selected branch.
2. In Actions, select **Build installers (manual)**, select that branch, choose all or one platform, and select the native verification scope (`critical` by default, `full` for an explicit extended regression).
3. Download the `installers-*` artifacts from the run. Each contains installers and `build.json` with version, source SHA, run ID and SHA-256 checksums. Retention is 30 days.

The matrix covers macOS arm64 (macos-15), macOS x64 (macos-15-intel), Windows x64 (windows-2022), and Linux x64 (ubuntu-22.04). macOS uses ad-hoc signing without notarization; Windows is unsigned. Manual downloads work without updater keys. Configure update signing below before distributing update-enabled builds. Node is not bundled. Existing staging and CLI contracts remain unchanged. Resource staging runs before both frontend contract tests and native tests; both test suites run before packaging. Native test compilation and execution use separate steps. Compilation emits Cargo JSON metadata; execution reads the unique test executable from that metadata and runs it directly, without asking Cargo to compile or inspect freshness again. Tauri then runs its existing frontend build hook for the optimized installer build. Staging and native tests stay sequential. The default native scope selects 83 checks on Windows and 86 on Unix (including fast preference, marketplace and version checks) for demonstrated platform failures, core CLI lifecycle, scope/content protection, configuration writes and removal failures. It validates that required names exist and are not ignored. `full` explicitly runs the remaining default library suite; opt-in tests requiring an original Agent installation remain separate. Native execution has a 10-minute critical / 40-minute full budget; these are stop limits, not measured speed guarantees.

`fail-fast: false` lets other platforms finish after one fails. For transient failures, use **Re-run failed jobs** or `gh run rerun RUN_ID --failed`; successful jobs and their artifacts are retained. A single-platform run can replace that platform in a draft through an explicit platform-to-run override; every selected platform job must have succeeded. An explicit full rerun replaces that platform's artifact.

A rerun uses the original commit and workflow, not newer fixes. If code or workflow changes, start a new build of the new commit. Preserve each installer's actual source SHA and run ID. Draft preparation can reuse successful platforms from separate runs of the same version when explicitly selected; it must not relabel an older binary as coming from a newer commit. Rust dependency caches are also saved on failed jobs to reduce recompilation during repairs. Dependency caches speed the new build but are not proof that an old installer is valid.

## Release notes

Maintain `docs/releases/VERSION.md` in the source commit being built. Every release must include **新增功能**, **功能优化**, and **Bug 修复**, summarizing user-visible changes since the previous published stable release. Use `git log PREVIOUS_TAG..HEAD` and the actual diff/specs; inspect commits rather than copying commit subjects blindly. Exclude changes only present in drafts, internal rework and unverified claims. Use “无” for an empty category. The in-app update summary displays bullet lists under these three H2 sections only; keep user-visible changes in lists and place downloads, signing, checksums and build provenance in separate sections. Empty-category and first-release explanatory paragraphs stay on GitHub, outside the in-app summary.

The `<!-- previous-release: vX.Y.Z -->` marker records the comparison baseline. The draft job checks it against the most recently published stable release. For the first release use `none` and state that there is no previous release; do not invent a historical comparison. For example, to prepare 0.1.1 after 0.1.0, add `docs/releases/0.1.1.md` with marker `v0.1.0` and review `git log v0.1.0..HEAD` before building.

Keep versions synchronized in package.json, tauri.conf.json, Cargo.toml and Cargo.lock. Tags use `vX.Y.Z`, matching the existing application version checker. The DSH companion plugin keeps its independent version.

## Prepare and publish

Only after the user requests draft preparation:

1. Select **Prepare release draft (manual)** on the intended release-record commit and enter a base installer run ID. Optionally set `platform_runs` to a JSON object such as `{"windows-x64":"41543335879"}`. The base run may have failed another platform; each selected platform job must be successful in a completed manual installer run, and its source commit must be an ancestor of the release-record commit. The workflow downloads only the explicitly selected artifacts, verifies their original SHA/run ID, common version, formats and checksums, and reads the committed release notes. No compilation runs.
2. It creates or updates a draft with the five installers, SHA256SUMS.txt, BUILD_SOURCES.json, reviewed notes and bundled CLI version. The notes and BUILD_SOURCES.json retain the actual source commit and run for each platform; the release tag targets the release-record commit. A published version cannot be overwritten. An existing tag must point to the release-record commit.
3. Review installation, startup and core skill operations on the actual target systems. CI success is not runtime acceptance. Record untested platforms explicitly in the release review.
4. Publish the draft manually only after explicit user approval. Neither workflow publishes automatically.

A missing/expired artifact requires a new explicit build. If only drafting/upload failed, rerun the draft job; do not rebuild installers. Do not replace an already published installer under the same version; release a patch version.

### In-app updates

Generate a dedicated key pair once with `pnpm tauri signer generate -w <protected-path-outside-checkout>`. Back up the private key and password securely. Set the repository variable `SKILLS_SPACE_UPDATER_PUBLIC_KEY` to the public file contents and the Actions secrets `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` to the private file contents and password. Keep the same pair across releases. Changing the public key breaks existing clients unless a transition is shipped first.

Build all four platforms with the same public key. The draft job validates signatures and adds two macOS app archives, four signatures and `latest.json`. Before publication check the four manifest URLs against the draft assets. The stable release redirect selects the version. Installation requires a matching manifest and verified download. Windows can exit during installation. macOS and Linux AppImage users restart after installation. DEB and builds without a public key use manual downloads. Existing releases need one manual upgrade. Drafts are excluded. Never publish a test key build.

## Verification status

Initial infrastructure verification: 13 isolated artifact/version/notes tests passed; both original workflows passed actionlint and YAML parsing. Subsequent authorized builds and repairs are recorded in [the capability plan](../specs/0004-upstream-capability-completion-plan.md#windows-后续失败与-linux-耗时核对2026-11-03). Run 41485274762 completed with both macOS targets successful, Windows native tests failed, and the Linux runner disconnected before packaging. Earlier local corrections passed actual Rust compilation and 25 targeted native tests on macOS; the subsequent rationalization passed 84 selected native checks on macOS in about 3 minutes, selector validation and one debug App build; that stage's Windows selection contained 81 checks and was not executed; Windows execution and the Linux failure cause remain unverified. The compile/run step split passed YAML and argument-consistency checks; actionlint was unavailable for this latest edit. No release was prepared or published. Run infrastructure regressions with `node --test scripts/release.test.mjs`.


The subsequent whole-suite rationalization reviewed every existing test file, retained independent risks and reduced direct definitions from 664 to 637. The final local full library run passed 263 checks with 39 opt-in checks ignored; frontend contracts passed 259 with 32 skipped, and release infrastructure passed all 10 scenarios. The critical selectors at that time contained 81 Unix checks and a theoretical 78 on Windows, validated against actual compiled names without repeating execution. Windows execution remains pending. See [the complete removal and timing record](../research/test-suite-rationalization-2026-11-03.md); earlier counts above remain historical evidence. No new cloud build or release was triggered for this work.


## Latest installer verification (2026-11-03)

The authorized all-platform run [41540983932](https://github.com/arch3rPro/Skills-Space/actions/runs/41540983932) produced successful macOS arm64/x64 and Linux installers from `9f7992d`; its Windows job passed 77 critical checks and failed one remaining source-path matching case. The scoped fix `a9d8144` passed the existing 12 local-sync checks, and the Windows-only run [41543335879](https://github.com/arch3rPro/Skills-Space/actions/runs/41543335879) passed all 78 critical checks and uploaded its installer. Each successful Unix target passed 81 critical checks. Successful targets were not rebuilt. All four artifact sets exist and are unexpired; no release was prepared or published. Target-system installation/startup remains untested.

At this stage these validation artifacts came from two source commits and the then-current draft workflow accepted only one run. The platform-source reuse policy below supersedes that restriction while preserving actual provenance. The original Linux disconnection cause remains unknown; this Linux run completed successfully.

`59c484b` subsequently removed Cargo reinvocation from the CI execution step after the Intel log showed a 97-second test recompilation. Sixteen simulated entry cases and actual compiled-binary list metadata passed locally; no installer build was added for that CI-only change. Its execution on the hosted runners and timing benefit remain to be observed on the next explicitly requested build.


## Platform artifact reuse (2026-11-03)

Draft preparation now validates selected successful platform jobs instead of requiring the entire base run to succeed. For v0.1.0 use base `41540983932` and override `{"windows-x64":"41543335879"}`. macOS/Linux retain source `9f7992d`; Windows retains `a9d8144`. Neither installer bytes nor build manifests are rewritten. Every selected source is checked against repository ancestry and its downloaded manifest. This replaces the former same-run/same-SHA restriction; existing version, checksum, complete-format and draft-only protections remain.

The version-settings increment adds the two new fast public-release/feed checks through the existing `versions::` selection. Historical 78/81 build results above remain unchanged. No build is dispatched by this selection update.
