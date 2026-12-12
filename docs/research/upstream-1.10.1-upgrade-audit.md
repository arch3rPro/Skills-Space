# skills CLI 1.8.1 → 1.10.1 升级审计

2026-12-13 升级前审计，Skills Space `63ad68d`。当时桌面和 DSH companion 固定 1.8.1。**最新版 1.10.1 不能把任意目录作为安装根目录，也不会跟踪手动移到该目录的技能。** 已发布的改进里，最值得接入的是按提交恢复、按来源管理更新和解决同名冲突。建议先做两端兼容适配，再决定切换版本。仅为自定义安装目录升级没有收益。

后续两端已同步升级到 1.10.1。原包行为和应用适配后的差异见[首批实施及回退验证](../specs/0004-upstream-capability-completion-plan.md#skills-cli-1101)。以下保留切换前的审计记录。

## 比较范围

- 项目基线来自[桌面依赖](../../package.json)、[pnpm 锁](../../pnpm-lock.yaml)、[原版资源打包脚本](../../scripts/stage-upstream.mjs)、[Rust 版本与执行入口](../../src-tauri/src/upstream.rs)和 [companion manifest](../../packages/dsh-skills-space/package.json)。companion 自身版本为 0.2.2。当前集成边界见[命令映射](upstream-command-map.md)和[上次升级记录](upstream-1.8.1-upgrade-audit.md)。
- [npm 发布记录](https://registry.npmjs.org/skills)与 [GitHub 正式版](https://github.com/vercel-labs/skills/releases/tag/v1.10.1)一致。两个端点的 npm 包都通过 registry 的 SHA-512 校验。当前项目依赖、桌面生成资源的 `bin/` 和 `dist/` 各 18 个文件与 1.8.1 发布包逐字节相同。独立安装的 1.10.1 同样核对了 18 个文件。未检查用户机器上另行安装的应用或插件。
- 在独立临时仓库按 npm `gitHead` 比较 [e781cb4 → 71e158f](https://github.com/vercel-labs/skills/compare/e781cb4d07433dfe1d19e924ed45cc61738c55ec...71e158fd4abf3aa2f1c9d51d06e83d74a1cfa862)，共 78 个提交、100 个 `src/` 文件有变化，包含目录重组和测试。另查 [1.10.1 之后到 main 快照 d6a9216 的 44 个提交](https://github.com/vercel-labs/skills/compare/71e158fd4abf3aa2f1c9d51d06e83d74a1cfa862...d6a9216cb6f70efaec9906aa923dd4a3d4b1f5a3)。下文把已发布和未发布的能力分开。

## 自定义路径到底能控制什么

| 输入或字段 | 实际控制范围 |
| --- | --- |
| 本地路径、仓库子路径、`skills.sh.json.paths` | 来源选择与发现。1.8.1 已支持额外搜索目录。声明以 `./` 开头，归一化后必须留在仓库内。1.10.1 还检查配置文件的真实位置。[来源配置](https://github.com/vercel-labs/skills/blob/v1.10.1/src/sources/skills-sh.ts#L11-L71) |
| 项目工作目录、API `cwd`、`--global`、`--agent` | 选择项目或用户范围，随后按 Agent 规则计算目录。`universal` 固定为项目或 HOME 下的 `.agents/skills/<name>`。切换工作目录同时切换项目锁。个别 Agent 有原生配置根，Eve 可选子 Agent。[安装器](https://github.com/vercel-labs/skills/blob/v1.10.1/src/agents/installer.ts#L116-L167) · [API 参数](https://github.com/vercel-labs/skills/blob/v1.10.1/src/api/types.ts) |
| `--rename friendly` | 单个技能的安装名、目录末级、锁键和已安装 `SKILL.md` 的 `name` 一起改。锁中 `skillName` 保存原名，`list` 的 `renamedFrom` 返回原名。不能包含路径分隔符。[名称处理](https://github.com/vercel-labs/skills/blob/v1.10.1/src/commands/add/pipeline.ts#L435-L478) |
| `skillPath`、`commit`、`ref` | 分别描述源仓库内文档位置、已安装的提交、更新时跟随的引用。锁没有任意安装根字段。[项目锁](https://github.com/vercel-labs/skills/blob/v1.10.1/src/lock/local.ts#L15-L93) · [全局锁](https://github.com/vercel-labs/skills/blob/v1.10.1/src/lock/global.ts#L7-L76) |
| DSH `customSkillDirs` | Host 可额外发现技能，已有的创建流程也能选部分可用目录。受管安装、更新和卸载仍围绕 `.agents/skills` 及对应锁。[Host 目标与创建目录](../../packages/dsh-skills-space/host.mjs#L294-L335) · [受管身份](../../packages/dsh-skills-space/managed.mjs#L35-L60) |

1.10.1 的 [add 解析器](https://github.com/vercel-labs/skills/blob/v1.10.1/src/commands/add/add.ts#L1023-L1068)会忽略不认识的选项，而 [update 解析器](https://github.com/vercel-labs/skills/blob/v1.10.1/src/commands/update/update.ts#L275-L300)会拒绝。不能根据 `add` 退出码判断目录选择生效。不要在应用中透传 `--path`、`--dir`，也不要把 `skillPath` 写成本机目标。

### 隔离实测

macOS、Node 25.9.0，原版 npm 包，临时 HOME、项目、Git 仓库及独立配置，关闭遥测。测试仓库通过 `{"paths":["./catalog/team/tools/shared/extra/skills"]}` 暴露深层技能 `declared`。用两次 Git 提交区分内容 A 和 B。分别观察 CLI JSON、锁、文件正文和实际目录，移走的副本留作对照。

| 操作 | 实际结果 |
| --- | --- |
| 预览与安装 | 1.10.1 `add <源> --list` 找到 1 项，未安装或生成项目锁。1.8.1 加 `--path=./custom`，1.10.1 加 `--dir=./custom` 或 `--path=<绝对路径>`，均退出 0 并写入默认目录。1.10.1 全局加 `--path` 也写入 `~/.agents/skills`。两版普通项目安装的 A 内容哈希相同。 |
| 列表 | 把默认技能目录移入 `custom/declared`，保留锁。项目及全局 `list --json` 均为 `missing`、`path: null`。项目 JS `listSkills()` 为 `missing`、`targets: []`，`path` 却是预期的默认位置。这个字符串不能用作文件存在的证据。 |
| 更新 | 推进来源到 B。`update declared --project --yes --dir=./custom` 返回 1 和 `SKILLS_UNKNOWN_OPTION`。去掉该参数后，项目和全局更新分别写回默认位置 B，手移副本仍为 A。空 HOME 的项目还新增了 `.claude/skills/declared`。从 1.8.1 写出的 v2 锁执行 1.10.1 `update --source <完整来源>` 也写入 B，并记录新提交。 |
| 项目恢复 | 在另一项目保留 A 的锁，移走原目录，再将来源推进到 B。用桌面当前的 `experimental_install --agent universal --no-frozen-lockfile --copy --no-cleanup --no-remote`，恢复到默认位置的是 A，锁字节未变，`custom/` 中的 A 仍在。全局没有对应的整锁恢复命令。 |
| 卸载 | 在临时 HOME 有 `.codex` 时，仅传 `remove <名> --agent universal --yes` 返回 0，默认目录和锁条目均保留。按现有 companion 选择规则列出 24 个共享 Agent 后，项目、全局及别名案例均删除了默认目录和相应锁条目，手移副本未变。这个清单只用于本次没有其他独立副本冲突的测试环境。 |
| 别名 | `--rename friendly` 写入 `.agents/skills/friendly`，文档名为 `friendly`，锁记录原名 `declared`。实测按别名更新到 B，另一个项目冻结恢复 A 时保留别名。传 `--rename custom/friendly` 返回 1，未落盘。 |
| 回退 | 让 1.8.1 在空项目中恢复由 1.10.1 写出的 A 版 v2 锁。普通条目恢复了当时的最新 B，重写后丢失 `commit`。别名条目因找不到源中的 `friendly` 而失败。锁版本相同仍会产生行为差异。 |

**来源协议影响恢复。** 直接 `file://…/origin.git` 能安装、更新项目技能，但在锁含 `commit` 后，1.10.1 会把 `#<SHA>` 当成仓库路径的一部分，普通和冻结恢复都失败。该来源在全局安装时也没有生成可跟踪的技能条目。按[上游提交锁测试](https://github.com/vercel-labs/skills/blob/v1.10.1/tests/lock-commit-pin.test.ts)用 Git `insteadOf` 将测试 HTTPS 地址映射到本地仓库后，验证了上表中的提交恢复和全局 v3 锁流程。两种来源应分别保留结果。[片段解析](https://github.com/vercel-labs/skills/blob/v1.10.1/src/sources/parser.ts#L432-L504) · [恢复构造来源](https://github.com/vercel-labs/skills/blob/v1.10.1/src/commands/install.ts#L133-L160)

## 已发布改动和现有功能收益

| 发布版本 | 经源码核对的变化 | 对现有功能的影响 |
| --- | --- | --- |
| [1.9.0](https://github.com/vercel-labs/skills/releases/tag/v1.9.0) | Git 提交入锁、单技能重命名、项目锁串行原子写、修正父目录为链接时的相对链接、GitHub 快速下载限流回退提示。 | 恢复可复现已装版本，多进程修改锁更可靠。桌面恢复预览必须改用锁定提交。两端安装带 `--full-depth`，常规安装不会走 GitHub blob 快速路径。 |
| [1.9.1](https://github.com/vercel-labs/skills/releases/tag/v1.9.1) | 全局卸载保留项目内容，避免通过链接的 Agent 父目录误删共享技能。自动复制跳过部分不存在的项目根，发现按真实路径去重。全局坏锁拒绝重写，冻结依赖同步读取锁定提交，项目检查可给出 GitHub 对比链接。 | 安装和卸载更可靠。显式指定 Agent、通用目录和 Claude Code 有不同的建目录规则。保留逐路径核验，不能把跳过当作已安装。 |
| [1.10.0](https://github.com/vercel-labs/skills/releases/tag/v1.10.0) | `install`、`sync` 转为正式命令，兼容旧别名。增加 `check/update --source`、`update --discover/--prune`、`add --skill` 模式匹配、安装和卸载静默模式、`remove --agent '*'`。更新更准确地定位深层及同名源路径。统一锁排序、互斥、链接锁写入和旧全局锁迁移。新增搜索 API、扩展库存 API，调整 Git、下载、审计和遥测处理。 | 可提供同源更新、发现新增项、原始版本和更新差异。原有安装确认不能自动扩展到新技能或删除操作。现有商店、只读检查、下载预览各有独立实现，需单独接入。 |
| [1.10.1](https://github.com/vercel-labs/skills/releases/tag/v1.10.1) | 裸域名发现、well-known URL 的 `#@名称` 选择、Git 片段过滤、Windows 相对路径解析、复制目的地和共享覆盖提示。修正全局自动选址、同步清理确认和克隆仓库内共享文件链接。更新输出新增、删除提示。 | 原版解析和复制有改进。应用预览、文件比对、同步确认要保持一致。用户看到的终端提示不会自动出现在两端界面。 |

### 升级兼容性与先后顺序

1. **先修两端打包和只读适配。** Node 下限仍为 22.20.0，bin 入口、包导出路径、79 个 Agent 的目录表不变，运行依赖 `nostics` 从 `^1.3.0` 到 `^1.4.0`。桌面有版本守卫，companion 打包也直接读共享文件。实测当前 [readUpstream](../../scripts/upstream-readonly.mjs) 读取 1.10.1 报 `ENOENT`，`dist/_chunks/remove.mjs` 已换为 `list-state.mjs`。直接用新文件可提取 79 个 Agent，但元数据切片顺序变了，来源片段会包含提示代码，Eve、网站检查、下载的函数边界失效，哈希新增 `findCloneRoot` 依赖。同步改两端固定依赖、pnpm 锁、Rust 版本、[桌面打包](../../scripts/stage-upstream.mjs)、[companion 打包](../../scripts/stage-dsh-companion.mjs)和[归档版本检查](../../scripts/dsh-companion-plugin.test.mjs#L258-L266)，保持官方包原样，插件版本独立。
2. **将“恢复到已装提交”和“更新到跟踪引用”分开。** 项目锁继续读 v1/v2、写 v2，全局当前 v3。新版会迁移旧全局锁，两端当前读取全局锁仅接受 v3。非冻结恢复可核验并补写旧条目的 `commit`。桌面[计划预热](../../src-tauri/src/upstream/restoration.rs#L478-L519)和[来源快照](../../src-tauri/src/upstream.rs#L3092-L3128)目前按 `ref` 或最新内容读取，实际 CLI 优先 `commit`。分支前进后会预览 B、实际恢复 A，并可能误报失败。恢复要用锁定提交准备和核验，更新继续按原 `ref`，无提交的旧锁单独处理。现有[恢复测试](../../src-tauri/src/upstream/restoration.rs#L1381-L1418)使用 `file://` 且预期追到最新，需保留协议失败场景并用可解析引用的来源验证提交恢复。全局锁迁移、链接锁的写入范围和坏锁处理也须单独对齐，保留应用现有普通文件限制。
3. **先能管理终端创建的别名，再开放新入口。** 桌面[来源比对](../../src-tauri/src/upstream.rs#L3144-L3170)用安装名比对源文档，companion 的[更新预览与执行](../../packages/dsh-skills-space/managed.mjs#L484-L502)按安装名查找并重装。两者都要区分源名、安装名和改名后的预期内容。companion 还会把预览提交拼进安装来源，再按锁里的 `ref` 组装更新地址，须区分用于确认的 SHA 和长期跟随的分支。[锁字段生成](https://github.com/vercel-labs/skills/blob/v1.10.1/src/commands/add/pipeline.ts#L636-L650)
4. **限制更新写入范围，保留卸载后复核。** 1.10.1 的 [update](https://github.com/vercel-labs/skills/blob/v1.10.1/src/commands/update/update.ts#L105-L134) 仍会重新检测 Agent，可能把内容写给后来检测到的 Agent。没有检测结果时可能选择全部。桌面已有[无检测结果或有关联分发时显式重装](../../src-tauri/src/upstream/skill_sync.rs#L1246-L1317)的处理，有检测结果的普通更新仍需核对范围。companion [按显式 universal 复制更新](../../packages/dsh-skills-space/managed.mjs#L607-L630)，不直接继承 `update` 的新选项。卸载应继续按实际目标、其他副本与锁逐项核验，不能用全选覆盖用户选择。[共享副本保留条件](https://github.com/vercel-labs/skills/blob/v1.10.1/src/commands/remove.ts#L529-L562)
5. **重新对齐同步预览与来源解析。** 当前[依赖预览](../../scripts/inspect-upstream-dependencies.mjs#L63-L67)按老签名调用 `pruneStaleSkills(..., true)`。新版把只读 [findStaleSkills](https://github.com/vercel-labs/skills/blob/v1.10.1/src/commands/sync.ts#L454-L509) 和实际清理拆开。只读流程只能取候选，并考虑用户目录保留规则。桌面带 `--yes`，仍需自己的确认。两端[解析脚本](../../scripts/inspect-upstream-source.mjs)调用 `parseSource`，新版 `add` 的网站选择用 [parseAddSource](https://github.com/vercel-labs/skills/blob/v1.10.1/src/sources/parser.ts#L784-L802)。裸域名还要按准确工作目录判断同名本地文件。新发现逻辑需要真实路径，克隆来源可以引用同仓库其他文件，普通本地来源仍受技能目录限制。当前预览对链接更严格，没法核对内容时继续说明限制，不能跳过核验。[哈希范围](https://github.com/vercel-labs/skills/blob/v1.10.1/src/skills/hash.ts#L66-L136)

旧版并用时，先让桌面和 companion 都能读新字段，再允许产生新记录。回退前保存对应范围的锁和已安装目录、独立副本及链接，回退时按同一时间点一起恢复，保留用户后续编辑。仅降 CLI 会失去提交固定语义，尤其不能让旧版重写别名条目。此次没有对真实项目执行迁移。

## 可扩展功能

| 优先级 | 建议 | 适用范围和限制 |
| --- | --- | --- |
| 高 | 在现有更新检查中显示来源、安装提交、跟随分支和可用的 GitHub 对比链接，按来源筛选。恢复页标明将恢复的提交。 | 两端可复用来源信息。桌面有整锁恢复入口，companion 当前只做受管项的预览、安装、更新和卸载。普通 Git/GitLab 应按完整地址匹配，防止跨主机同名。[来源匹配](https://github.com/vercel-labs/skills/blob/v1.10.1/src/commands/update/source.ts#L42-L78) |
| 高 | 两个不同来源的同名技能允许用别名并存，在安装确认中展示源名、调用名与实际目录。 | CLI 每次只能改一个名称。重复候选仍需确认来源，安装后按改名内容核验。别名不能用来指定目录。 |
| 中 | 在来源详情展示上游新增、移除的技能，复用现有选择安装和卸载确认。 | `--discover` 会实际安装，`--prune` 会实际删除，仅适用于可核实原提交和未修改副本等条件的项目项，跳过全局和别名。`check` 会关闭这两个写入选项。普通刷新不应触发增删。[发现与更新](https://github.com/vercel-labs/skills/blob/v1.10.1/src/commands/update/update.ts#L1085-L1178) · [清理条件](https://github.com/vercel-labs/skills/blob/v1.10.1/src/commands/update/prune.ts#L97-L136) |
| 中 | 用公开只读 API 补充安装位置、模式、锁路径和搜索匹配类型，减少依赖打包代码布局。 | [listSkills](https://github.com/vercel-labs/skills/blob/v1.10.1/src/api/list.ts) 返回 `targets`、`lockFiles`、`metadata` 和状态。缺失项、坏锁、全局内容修改仍需独立核验。[searchSkills](https://github.com/vercel-labs/skills/blob/v1.10.1/src/api/search.ts) 默认返回 10 项，两端商店现有请求上限为 100，保留现有排序和分页。公开 API 仍缺更新、恢复和依赖同步入口。 |
| 另外评估 | 上游审核信息和批量模式匹配。 | 1.10.1 的[在线审核](https://github.com/vercel-labs/skills/blob/v1.10.1/src/security/audit.ts#L271-L293)受遥测开关影响。两端设置 `DISABLE_TELEMETRY=1`，非交互 `--yes` 也不会停下来征求同意。升级不会自动增加审核拦截。模式匹配适合作为预览中的筛选，执行仍提交确认过的明确名单。 |

## 未发布的改动和自定义目录判断

- [#2630](https://github.com/vercel-labs/skills/pull/2630) 已合入 main。更新优先刷新现有共享目录或已存在的 Agent 副本，缺失时仍可能按自动规则放置。[位置解析](https://github.com/vercel-labs/skills/blob/d6a9216cb6f70efaec9906aa923dd4a3d4b1f5a3/src/commands/update/update.ts#L414-L522)只枚举注册位置。[#2957](https://github.com/vercel-labs/skills/pull/2957) 修正其他共用同一目录的 Agent 导致卸载仍保留共享副本的问题。两项均未进入 1.10.1。
- main 增加分层 YAML 配置、`skills config`、`loadConfig()`、排除筛选、`.gitignore` 管理、启动及网络优化，也调整了 Goose、Zencoder、非拉丁名称目录和部分 blob 哈希的范围。[配置键](https://github.com/vercel-labs/skills/blob/d6a9216cb6f70efaec9906aa923dd4a3d4b1f5a3/src/config/schema.ts#L26-L67)没有安装根。未来升级还须核对配置是否改变目标和写入文件。主分支[恢复参数](https://github.com/vercel-labs/skills/blob/d6a9216cb6f70efaec9906aa923dd4a3d4b1f5a3/src/commands/install.ts#L54-L64)已不接收当前桌面传入的 `--copy --no-cleanup --no-remote`，不能直接删参数而放宽已确认的依赖同步范围。
- [自定义目标提案 #2302](https://github.com/vercel-labs/skills/pull/2302) 在核查时仍开放。提案拟让项目相对路径写入 `skillsDir` 并参与整锁恢复，个人绝对目录写入全局 `customDirs` 并独立列出、更新、卸载。两个字段均不在本次正式版或 main 的锁实现中。将来应以实际发布包验证同名多目录、只更新一个位置、项目恢复、只卸载选定目录和旧版并用后再接入。当前若只想让 DSH 读取额外目录，可沿用 Host 的目录配置。若要把技能分发到工作目录，可另行评估复用[现有复制、链接和关系记录](../../src-tauri/src/upstream/skill_sync.rs)，与上游锁管理分开。

升级前的审计只核查原版 CLI、两端代码和读取适配器。没有改动产品、版本或真实技能目录，未构建 1.10.1 桌面应用或 companion，也未运行主分支、真实远程认证源、最低 Node、Windows 或 Linux 验收。来源发现、更新与目录行为以表中隔离结果为准，其他功能按源码分析。
