import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { FolderOpenIcon, LoaderCircleIcon } from "lucide-react";
import { Modal, ModalActions } from "@/components/modal";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { DirectoryLink } from "@/components/directory-link";
import { ambiguousNames, displayHomePath, type Agent, type Inventory, type Target } from "@/lib/upstream";
import { copyNotice, type SharedOutcome, type SharedReview } from "@/lib/shared-installs";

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

export function SharedInstalls({ name, target, review, agents, home, zh, onClose, onDirectory, onChanged }: Props) {
  const t = (cn: string, en: string) => zh ? cn : en;
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [results, setResults] = useState<SharedOutcome[]>();
  const groups = [...review.groups.values()].filter(g => !name || g.name === name);
  const eligible = groups.filter(g => g.state === "ready");
  const chosen = eligible.filter(g => selected.includes(g.revision));
  const all = !!eligible.length && chosen.length === eligible.length;
  const known = (ids: string[]) => agents.filter(a => ids.includes(a.id) && a.installationStatus === "confirmed").map(a => a.name);
  const state = {
    complete: t("已改为共享安装", "Now shared"),
    changed: t("目录、来源或内容已变化，未整理。请重新检查。", "Folders, source or contents changed. Check again."),
    backupFailed: t("无法创建备份，原文件未变。", "Backup unavailable. Originals unchanged."),
    restored: t("整理未完成，原目录已保留或恢复。", "Conversion stopped. Original folders retained or restored."),
    recovery: t("部分目录未能恢复，请打开备份核对原文件。", "Some folders could not be restored. Check the backup.")
  };
  async function apply() {
    if (busy || !chosen.length) return;
    setBusy(true);
    setFailed(false);
    try {
      const outcomes = await invoke<SharedOutcome[]>("upstream_consolidate_skills", {
        target, selected:chosen.map(({name, revision}) => ({name, revision}))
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
    review.retry();
  }
  const scope = target.scope === "global" ? t("全局", "Global") : displayHomePath(target.projectPath ?? "", home);
  return <Modal open title={t("整理重复技能", "Consolidate duplicate skills")} description={scope} busy={busy} onClose={onClose}>
    <div className="flex flex-col gap-4 text-sm">
      {results ? results.map(item => <section key={item.name} className="flex min-w-0 flex-col gap-2">
        <h3 className="break-all font-medium">{item.name}</h3>
        <p role="status" className={item.state === "complete" ? "text-muted-foreground" : "text-destructive"}>{state[item.state]}</p>
        {item.backup && <Button variant="outline" size="sm" className="self-start" onClick={() => item.backup && onDirectory(item.backup)}><FolderOpenIcon data-icon="inline-start"/>{t("打开备份", "Open backup")}</Button>}
      </section>) : review.loading ? <p role="status" className="flex items-center gap-2"><LoaderCircleIcon className="size-4 animate-spin"/>{t("正在比对副本…", "Comparing copies…")}</p>
        : review.failed || failed ? <p role="alert" className="text-destructive">{t("未能核实目录状态，请重新检查。", "Could not verify the folders. Check again.")}</p>
        : !groups.length ? <p>{t("当前范围内没有需要整理的同名技能。", "No duplicate skills in this scope.")}</p>
        : <>
          {eligible.length > 0 && <p className="text-muted-foreground">{t("只整理勾选的技能。先备份原目录，再让各 Agent 共用一份文件。以后修改共享文件会影响所有使用它的 Agent。", "Only selected skills change. Original folders are backed up first. All linked Agents will see future edits to the shared files.")}</p>}
          {eligible.length > 1 && <label className="flex items-center gap-2"><Checkbox checked={all ? true : chosen.length ? "indeterminate" : false} onCheckedChange={value => setSelected(value ? eligible.map(g => g.revision) : [])} disabled={busy}/>{t("全选可整理项", "Select all eligible skills")}</label>}
          {groups.map(g => {
            const ready = g.state === "ready";
            const creates = !g.locations.some(l => l.action === "shared");
            const readers = agents.filter(a => a.sharedDirectory && a.installationStatus === "confirmed").map(a => a.name);
            return <section key={g.name} className="flex min-w-0 flex-col gap-2 border-t pt-4">
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex min-w-0 items-center gap-2 font-medium">
                  {ready && <Checkbox disabled={busy} checked={selected.includes(g.revision)} onCheckedChange={v => setSelected(prev => v ? [...prev,g.revision] : prev.filter(id=>id!==g.revision))}/>}
                  <span className="break-all">{g.name}</span>
                </label>
                <Badge variant="secondary">{ready ? t(`${g.locations.length} 份内容一致`, `${g.locations.length} identical copies`) : t("保留独立安装", "Keep separate")}</Badge>
              </div>
              {!ready && <p className="text-muted-foreground">{g.state === "different" ? t("内容不同，以下差异相对于第一个目录。", "Contents differ. Changes are relative to the first folder.") : copyNotice(g,zh)}</p>}
              {ready && creates && <p className="break-all text-muted-foreground">{t("新建共享目录", "New shared folder")} · {displayHomePath(g.shared,home)}<br/>{t("读取共享目录的 Agent 也将可以使用此技能。", "Other Agents reading the shared folder will also have access.")} {readers.join(", ")}</p>}
              {g.locations.map(l => <div key={l.path} className="flex min-w-0 flex-col gap-1">
                <span className="text-xs text-muted-foreground">{ready && (l.action === "shared" ? t("保留共享目录", "Keep shared folder") : l.action === "link" ? t("改为符号链接", "Replace with link") : t("备份旧目录，直接读取共享目录", "Archive old folder and read shared files directly"))} {known(l.agents).join(", ")}</span>
                <DirectoryLink path={l.path} home={home} zh={zh} onOpen={onDirectory}/>
                {!!l.differences.length && <details className="text-xs"><summary className="cursor-pointer">{t(`${l.differences.length} 个文件不同`, `${l.differences.length} differing files`)}</summary><ul className="mt-2 break-all font-mono text-muted-foreground">{l.differences.map(file => <li key={file}>{file}</li>)}</ul></details>}
              </div>)}
            </section>;
          })}
        </>}
      <ModalActions>
        <Button variant="outline" disabled={busy} onClick={onClose}>{results ? t("完成", "Done") : t("关闭", "Close")}</Button>
        {(review.failed || failed || results?.some(i=>i.state!=="complete")) && <Button disabled={busy} onClick={retry}>{t("重新检查", "Check again")}</Button>}
        {!results && !failed && !!eligible.length && <Button disabled={busy || !chosen.length} onClick={() => void apply()}>{busy ? t("正在整理…", "Consolidating…") : t(`备份并整理（${chosen.length}）`, `Back up and consolidate (${chosen.length})`)}</Button>}
      </ModalActions>
    </div>
  </Modal>;
}
