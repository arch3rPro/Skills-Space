import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { StepIndicator } from "@/components/step-indicator";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ChevronDownIcon, FolderOpenIcon, LoaderCircleIcon } from "lucide-react";
import { Modal, ModalActions } from "@/components/modal";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DirectoryLink } from "@/components/directory-link";
import { ambiguousNames, displayHomePath, type Agent, type Inventory, type Target } from "@/lib/upstream";
import { canConsolidate, consolidationChoice, copyNotice, needsReview, type SharedOutcome, type SharedReview } from "@/lib/shared-installs";

const empty = new Map<string, SharedReview>();
export function useSharedReviews(inventory: Inventory | null, target: Target) {
  const names = useMemo(() => inventory ? [...ambiguousNames(inventory.skills)] : [], [inventory]);
  const [request, retry] = useState(0);
  const [result, setResult] = useState<{names:string[]; target: Target; request:number; groups: Map<string, SharedReview>; failed:boolean}>();
  useEffect(() => {
    if (!names.length) return;
    let current = true;
    invoke<SharedReview[]>("upstream_shared_review", { target, names }).then(groups => {
      if (current) setResult({ names, target, request, groups: new Map(groups.map(group => [group.name, group])), failed:false });
    }).catch(() => {
      if (current) setResult({ names, target, request, groups:empty, failed:true });
    });
    return () => { current = false; };
  }, [target, names, request]);
  const active = result?.names === names && result.target === target && result.request === request ? result : null;
  return { groups: active?.groups ?? empty, loading: !!names.length && !active, failed: !!active?.failed, retry: () => retry(n => n+1) };
}

type Props = {
  name: string | null;
  target: Target;
  review: ReturnType<typeof useSharedReviews>;
  agents: Agent[];
  home: string;
  zh: boolean;
  onClose: () => void;
  onDirectory: (path: string) => void;
  onChanged: () => Promise<void>;
};

type Location = SharedReview["locations"][number];

function agentNames(item: Location, agents: Agent[], zh: boolean) {
  // Shared roots list every possible reader. Show confirmed readers there,
  // but keep the identity of a dedicated folder even if its Agent isn't installed.
  const names = agents.filter(a => item.agents.includes(a.id) &&
    (item.action !== "shared" || a.installationStatus === "confirmed")).map(a => a.name);
  return names.join(zh ? "、" : ", ") || (item.action === "shared"
    ? (zh ? "共享目录" : "Shared folder") : (zh ? "安装目录" : "Installation folder"));
}

type FolderProps = Pick<Props, "agents" | "home" | "zh" | "onDirectory"> & {group: SharedReview; busy: boolean};

function hasDifferences(group: SharedReview) {
  return group.locations.some(item => item.differences.length > 0);
}

function Locations({ group, agents, home, zh, onDirectory, confirm = false, busy }: FolderProps & {confirm?: boolean}) {
  const t = (cn:string, en:string) => zh ? cn : en;
  const creates = confirm && !group.locations.some(item => item.action === "shared");
  const readers = agents.filter(a => a.sharedDirectory && a.installationStatus === "confirmed").map(a => a.name);
  const action = {
    shared: t("保留为共享目录", "Keep as shared folder"),
    link: t("将原目录替换为符号链接", "Replace this folder with a symbolic link"),
    retire: t("移除原目录，直接读取共享目录", "Remove this copy and read the shared folder directly"),
    keep: t("保持不变", "Keep unchanged"),
  };
  return <div className="flex min-w-0 flex-col gap-3 rounded-lg bg-muted/40 p-3 text-xs">
    {creates && <div className="flex min-w-0 flex-col gap-1">
      <span className="font-medium">{t("新建共享目录", "Create shared folder")}</span>
      <span className="break-all font-mono">{displayHomePath(group.shared,home)}</span>
      <span className="text-muted-foreground">{readers.length
        ? t(`${readers.join("、")} 也能使用此技能。`, `Also available to ${readers.join(", ")}.`)
        : t("读取共享目录的 Agent 也能使用此技能。", "Agents reading this folder will also have access.")}</span>
    </div>}
    {group.locations.map((item,index) => <div key={item.path} className="flex min-w-0 flex-col items-start gap-1">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="font-medium">{agentNames(item, agents, zh)}</span>
        <span className="text-muted-foreground">
          {confirm ? action[item.action] : item.reason === "comparison" ? t("未能比较全部文件", "Comparison incomplete")
            : item.action === "keep" ? t("保留原目录", "Cannot replace")
            : (group.state === "different" || group.state === "sync") && index === 0 ? t("用于比较的目录", "Compared against this folder") : null}
        </span>
      </div>
      <DirectoryLink path={item.path} home={home} zh={zh} disabled={busy} onOpen={onDirectory}/>
      {item.differences.length > 0 && <div className="text-muted-foreground">
        <p>{group.state === "sync" ? t("与共享目录不同的文件", "Files differing from the shared folder") : t("与首个目录不同的文件", "Files differing from the first folder")}</p>
        <ul className="mt-1 break-all font-mono">{item.differences.map(file => <li key={file}>{file}</li>)}</ul>
      </div>}
    </div>)}
  </div>;
}

function finding(group: SharedReview, zh: boolean) {
  const count = group.locations.length;
  if (canConsolidate(group) && !hasDifferences(group)) {
    return zh ? `本地发现 ${count} 份相同技能文件。` : `All ${count} installations have identical files.`;
  }
  const notice = copyNotice(group, zh);
  return zh ? `本地发现 ${count} 份同名技能。${notice}` : `${count} installations. ${notice}`;
}

function FolderDetails({ expanded, children, ...props }: FolderProps & {expanded: boolean; children: React.ReactNode}) {
  const {group, zh} = props;
  const label = hasDifferences(group) ? (zh ? "文件差异" : "File differences") : (zh ? "安装位置" : "Folders");
  return <Collapsible defaultOpen={expanded} className="flex min-w-0 flex-col gap-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="min-w-0 flex-1 basis-52">{children}</div>
      <CollapsibleTrigger asChild>
        <Button size="sm" variant="outline" className="group" aria-label={`${group.name} · ${label}`}>
          <FolderOpenIcon data-icon="inline-start" aria-hidden="true" />{label}
          <ChevronDownIcon data-icon="inline-end" aria-hidden="true" className="transition-transform group-data-[state=open]:rotate-180" />
        </Button>
      </CollapsibleTrigger>
    </div>
    <CollapsibleContent><Locations {...props} /></CollapsibleContent>
  </Collapsible>;
}

function suggestion(group: SharedReview, zh: boolean) {
  switch (group.state) {
    case "different": return zh ? "先查看文件差异，确认要保留的内容。" : "Keep separate copies and compare the files.";
    case "protected": return zh ? "保留现有目录，在对应的 Agent 或工具中管理。" : "Keep these installations in their original tool.";
    case "source": return zh ? "建议按各自的来源分别更新。" : "Keep and update each installation separately.";
    case "unknown": return zh ? "确认可以读取标出的目录后，点击“重新检查”。" : "Check read access to the marked folder and try again.";
    default: return null;
  }
}

function Plan({ group, agents, home, zh, onDirectory, busy }: FolderProps) {
  const existing = group.locations.find(item => item.action === "shared");
  const linked = group.locations.filter(item => item.action === "link")
    .map(item => agentNames(item, agents, zh)).join(zh ? "、" : ", ");
  const readers = agents.filter(a => a.sharedDirectory && a.installationStatus === "confirmed"
    && (!existing || existing.agents.includes(a.id))).map(a => a.id);
  const directIds = new Set([...readers, ...group.locations.filter(item => item.action === "retire").flatMap(item => item.agents)]);
  const direct = agents.filter(a => directIds.has(a.id)).map(a => a.name).join(zh ? "、" : ", ");
  return <div className="flex min-w-0 flex-col items-start gap-1.5">
    <span className="text-xs text-muted-foreground">{existing ? zh ? "保留共享目录" : "Keep shared folder" : zh ? "新建共享目录" : "Create shared folder"}</span>
    {existing ? <DirectoryLink path={group.shared} home={home} zh={zh} onOpen={onDirectory} disabled={busy} />
      : <span className="break-all font-mono text-xs">{displayHomePath(group.shared,home)}</span>}
    <div className="text-sm leading-relaxed">
      {linked && <p>{zh ? `${linked} 通过符号链接调用该技能。` : `${linked} will access this skill through a symbolic link.`}</p>}
      {direct && <p>{zh ? `${direct} 直接从共享目录调用该技能。` : `${direct} will read the shared folder directly.`}</p>}
      {!existing && !readers.length && <p>{zh ? "其他读取共享目录的 Agent 也能使用此技能。" : "Other Agents reading the shared folder will also have access."}</p>}
    </div>
  </div>;
}

export function SharedInstalls({ name, target, review, agents, home, zh, onClose, onDirectory, onChanged }: Props) {
  const t = (cn: string, en: string) => zh ? cn : en;
  const [step, setStep] = useState(0);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [keepBackup, setKeepBackup] = useState(true);
  const [failed, setFailed] = useState(false);
  const [results, setResults] = useState<SharedOutcome[]>();
  const groups = [...review.groups.values()].filter(g => (!name || g.name === name) && needsReview(g));
  const single = groups.length === 1 ? groups[0] : null;
  const eligible = groups.filter(canConsolidate);
  const ready = eligible.filter(g => g.state === "ready");
  const manual = eligible.filter(g => g.state !== "ready");
  const skipped = groups.filter(g => !canConsolidate(g));
  const chosen = eligible.filter(g => selected.includes(g.revision));
  const readyCount = ready.filter(g => selected.includes(g.revision)).length;
  const simple = !!single && canConsolidate(single) && !hasDifferences(single);
  const confirming = eligible.length > 0 && step === (simple ? 1 : 2);
  const stale = confirming && (!chosen.length || chosen.length !== selected.length);
  const scope = target.scope === "global" ? t("全局", "Global") : displayHomePath(target.projectPath ?? "", home);
  const locations = { agents, home, zh, onDirectory, busy };
  const labels = {
    complete: keepBackup ? t("已整理，原目录已备份。", "Consolidated. Original folders backed up.")
      : t("已整理，未保留原目录备份。", "Consolidated without keeping a backup."),
    cleanupFailed: t("已整理，但未能清理全部临时文件。", "Consolidated, but some temporary files remain."),
    changed: t("技能文件、目录或来源已变化。请重新检查后再整理。", "The files, folders or source changed. Check again before continuing."),
    backupFailed: keepBackup ? t("无法备份原目录，技能文件未变。", "Could not back up the original folders. No files changed.")
      : t("无法创建临时目录，技能文件未变。", "Could not prepare temporary storage. No files changed."),
    restored: t("整理未完成，原目录已保留或恢复。", "Consolidation stopped. Original folders were kept or restored."),
    recovery: t("部分目录未能恢复，请打开恢复目录核对原文件。", "Some folders could not be restored. Check the recovery folder.")
  };
  async function apply() {
    if (busy || !confirming || stale) return;
    setBusy(true);
    try {
      const outcomes = await invoke<SharedOutcome[]>("upstream_consolidate_skills", {
        target, selected:chosen.map(consolidationChoice), keepBackup
      });
      setResults(outcomes);
      await onChanged();
    } catch { setFailed(true); }
    finally { setBusy(false); }
  }
  function retry() {
    setFailed(false);
    setResults(undefined);
    setSelected([]);
    setKeepBackup(true);
    setStep(0);
    review.retry();
  }
  const error = review.failed || failed || stale;
  const comparing = !results && review.loading;
  const shown = !results && !comparing && !error && groups.length > 0;
  const canRetry = results ? results.some(i=>i.state!=="complete" && i.state!=="cleanupFailed")
    : !comparing && (error || step < 2 && skipped.some(g => g.state === "unknown"));
  const steps = [t("问题","Issue"), simple ? t("整理方案","Plan") : t("建议","Suggestion")];
  if (!simple && eligible.length) steps.push(t("确认","Confirm"));

  function choose(g: SharedReview, checked: boolean) {
    setKeepBackup(true);
    setSelected(prev => checked ? [...prev, g.revision] : prev.filter(id => id !== g.revision));
  }
  function advance() {
    if (step === 0 && single && canConsolidate(single)) setSelected([single.revision]);
    setStep(step + 1);
  }
  const next = t("下一步", "Next");
  const discardChanges = !keepBackup && chosen.some(hasDifferences);
  const differenceWarning = keepBackup
    ? t("副本中的改动只保留在备份里。", "Changes in the copies will remain in the backup only.")
    : t("将使用共享目录中的版本。", "The shared version will be used.");
  const submit = discardChanges ? t("舍弃改动并整理", "Discard changes and consolidate")
    : !keepBackup ? t("不备份，直接整理", "Consolidate without backup")
    : simple ? t("确认整理", "Confirm") : t("备份并整理", "Back up and consolidate");
  const currentName = name ?? (results ? undefined : single?.name);
  return <Modal open compact={!!currentName} title={results ? t("整理结果", "Results") : t("整理重复技能", "Consolidate duplicate skills")}
    description={currentName && !results ? `${currentName} · ${scope}` : scope} busy={busy} onClose={onClose} bodyStep={results ? "results" : step}>
    <div className="flex flex-col gap-5 text-sm">
      {results ? results.map(item => <section key={item.name} className="flex min-w-0 flex-col gap-2">
        <h3 className="break-all font-medium">{item.name}</h3>
        <p role="status" className={item.state === "complete" ? "text-muted-foreground" : "text-destructive"}>{labels[item.state]}</p>
        {item.backup && <Button variant="outline" size="sm" className="self-start" onClick={() => item.backup && onDirectory(item.backup)}><FolderOpenIcon data-icon="inline-start"/>{item.state === "recovery" ? t("打开恢复目录", "Open recovery folder")
          : !keepBackup ? t("打开临时目录", "Open temporary folder") : t("打开备份", "Open backup")}</Button>}
      </section>) : comparing ? <p role="status" className="flex items-center gap-2"><LoaderCircleIcon className="size-4 animate-spin"/>{t("正在比较技能文件…", "Comparing copies…")}</p>
        : error ? <p role="alert" className="text-destructive">{t("目录已变化或无法读取，请重新检查。", "The folders changed or could not be read. Check again.")}</p>
        : !groups.length ? <p>{t("当前范围没有重复安装的技能。", "No duplicate skills in this scope.")}</p>
        : <StepIndicator current={step} steps={steps} />}

      {shown && step === 0 && <>
        {!single && <p className="text-muted-foreground">
          {t(`发现 ${groups.length} 个技能安装在多个目录，其中 ${eligible.length} 个可以整理。`, `${eligible.length} of ${groups.length} duplicate skills can be consolidated.`)}
        </p>}
        <div className="divide-y">{[...eligible,...skipped].map(group =>
          <section key={group.name} className="min-w-0 py-3 first:pt-0 last:pb-0">
            <FolderDetails group={group} {...locations} expanded={!!single}>
              {!single && <h3 className="mb-1 break-all font-medium">{group.name}</h3>}
              <p className={single ? "font-medium" : "text-muted-foreground"}>{finding(group,zh)}</p>
            </FolderDetails>
          </section>)}</div>
      </>}

      {shown && step === 1 && <>
        {!single && ready.length > 1 && <label className="flex items-center gap-2">
          <Checkbox checked={readyCount === ready.length ? true : readyCount ? "indeterminate" : false}
            onCheckedChange={value => {
              setKeepBackup(true);
              setSelected([...selected.filter(id => manual.some(g => g.revision === id)), ...(value ? ready.map(g => g.revision) : [])]);
            }}/>
          {t(`全选同来源且文件相同的 ${ready.length} 个技能`, `Select all ${ready.length} skills with matching sources and files`)}
        </label>}
        <div className="divide-y">{[...ready,...manual,...skipped].map(group => {
          const count = group.locations.length;
          const plan = group.state === "sync" ? t("将同步副本改为符号链接", "Replace synced copies with symbolic links")
            : t(`将 ${count} 份技能文件合为 1 份`, `Consolidate ${count} installations into one`);
          const title = single ? plan : `${group.name} · ${plan}`;
          return <section className="flex min-w-0 flex-col gap-3 py-4 first:pt-0 last:pb-0" key={group.name}>
            {canConsolidate(group) ? <>
              {single ? <h3 className="font-medium">{title}</h3> : <label className="flex cursor-pointer items-start gap-3">
                <Checkbox className="mt-0.5" checked={selected.includes(group.revision)} onCheckedChange={value => choose(group, value === true)} />
                <span className="min-w-0 break-words font-medium">{title}</span>
              </label>}
              <div className={single ? "space-y-3" : "space-y-3 pl-7"}>
                <Plan group={group} {...locations} />
                {hasDifferences(group) && <FolderDetails group={group} {...locations} expanded={false}>
                  <p>{t("将使用共享目录中的版本，副本中的改动不会合并。", "Use the shared version without merging changes from the copies.")}</p>
                </FolderDetails>}
              </div>
            </> : <FolderDetails group={group} {...locations} expanded={!!single}>
              {!single && <h3 className="mb-1 break-all font-medium">{group.name}</h3>}
              <p>{suggestion(group,zh)}</p>
            </FolderDetails>}
          </section>;
        })}</div>
      </>}

      {shown && confirming && <>
        {!simple && chosen.map(group => <section key={group.name} className="flex min-w-0 flex-col gap-2">
          {!single && <h3 className="break-all font-medium">{group.name}</h3>}
          {hasDifferences(group) && <p>{differenceWarning}</p>}
          <Locations group={group} {...locations} confirm />
        </section>)}
        <div className="space-y-3 border-t pt-3 text-sm">
          <p>{t("修改共享文件目录，其他调用此技能的 Agent 自动同步。", "Agents using this skill automatically see changes to files in the shared folder.")}</p>
          <div className="space-y-1">
            <label className="flex w-fit cursor-pointer items-center gap-2">
              <Checkbox checked={keepBackup} disabled={busy} onCheckedChange={value => setKeepBackup(value === true)} />
              {single ? t("保留原目录备份", "Keep a backup of the original folders")
                : t("保留所选技能的原目录备份", "Keep backups of the selected skills’ original folders")}
            </label>
            {keepBackup ? <p className="break-all pl-6 font-mono text-xs text-muted-foreground">~/.skills-space/shared-backups</p>
              : <p role="alert" className={discardChanges ? "pl-6 text-xs text-destructive" : "pl-6 text-xs text-muted-foreground"}>
                {discardChanges ? t("副本中的改动将永久删除，无法恢复。", "Changes in the copies will be permanently lost.")
                  : t("整理后只保留共享目录中的文件。", "Only the files in the shared folder will remain.")}
              </p>}
          </div>
        </div>
      </>}

      <ModalActions>
        {canRetry && <Button variant="outline" disabled={busy} onClick={retry}>{t("重新检查", "Check again")}</Button>}
        {shown && step > 0 && <Button variant="outline" disabled={busy} onClick={() => setStep(step-1)}>{t("上一步","Back")}</Button>}
        {(!shown || step === 0 || step === 1 && !eligible.length) &&
          <Button variant={shown && step === 0 ? "outline" : "default"} disabled={busy} onClick={onClose}>{results || shown && step === 1 ? t("完成","Done") : t("关闭","Close")}</Button>}
        {shown && !confirming && (step === 0 || eligible.length > 0) &&
          <Button disabled={step === 1 && !chosen.length} onClick={advance}>{next}</Button>}
        {shown && confirming && <Button variant={discardChanges ? "destructive" : "default"} disabled={busy} onClick={() => void apply()}>
          {busy ? t("正在整理…","Consolidating…") : single ? submit : t(`${submit}（${chosen.length}）`, `${submit} (${chosen.length})`)}
        </Button>}
      </ModalActions>
    </div>
  </Modal>;
}
