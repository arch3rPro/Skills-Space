import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Hint } from "@/components/hint";
import { notifyError, notifySuccess } from "@/lib/notifications";
import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { RefreshCwIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ExecutionLog } from "@/components/execution-log";
import { notificationError } from "@/lib/notification-message";
import { displayHomePath, type Project, type Target } from "@/lib/upstream";
import {
  directoryDiagnosticMessage,
  groupDirectoryDiagnostics,
  type DiagnosticResult,
} from "@/lib/directory-diagnostics";

import { Modal, ModalActions } from "@/components/modal";

export type DiagnosticActions = {
  busy: (value: boolean) => void;
  refresh: () => void;
  edit: (project: Project) => void;
  forget: (project: Project) => void;
  restore: (target: Target) => void;
  install: (target: Target, name: string, source: string) => void;
  dsh: (target: Target) => void;
};
type Repair = {
  name: string;
  path: string;
  source: string;
  action: "link" | "copy" | "clean" | "unlink" | "forget";
  revision: string;
};
type Migration = { skill: string; from: string; to: string | null; kind: "copy" | "unlink-symlink" | null };
type Report = { migrations?: { Ok: Migration[] } | { Err: string }; warnings: string[]; repairs: Repair[]; missing: [string, string | null][] };
type Selection = { target: Target; name: string; plan: Repair };

export function DirectoryDiagnostics({
  projects,
  home,
  zh,
  disabled,
  actions,
}: {
  actions: DiagnosticActions;
  projects: Project[];
  home: string;
  zh: boolean;
  disabled: boolean;
}) {
  const [scopeKey,setScopeKey]=useState("all");
  const [excluded,setExcluded]=useState<string[]>([]);
  const [summary,setSummary]=useState<{done:number;failed:string[]}|null>(null);
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<(DiagnosticResult & Report)[] | null>(null);
  const t = (cn: string, en: string) => (zh ? cn : en);
  const [selection, setSelection] = useState<Selection[]>([]);
  const selected=selection.filter(({plan})=>!excluded.includes(plan.revision));
  const [forget, setForget] = useState<Project | null>(null);
  const [repairing, setRepairing] = useState(false);
  const plans = results?.flatMap(({ target, name, repairs }) => repairs.map((plan) => ({ target, name, plan }))) ?? [];
  const migrationGroups = results?.filter(r => r.migrations && ("Err" in r.migrations || r.migrations.Ok.length)) ?? [];
  const automatic = plans.filter(({ plan }) => plan.action === "link" || plan.action === "copy");
  const { issues: warningCount, groups } = groupDirectoryDiagnostics(results ?? []);
  const issues = warningCount + plans.length + (results?.reduce((n, r) => n + r.missing.length, 0) ?? 0);
  const failures = results?.filter((result) => result.error).length ?? 0;
  async function inspect(silent = false) {
    if(!silent)setSummary(null);
    setRunning(true);
    setResults(null);
    const scopes: { name: string; target: Target }[] = [
      { name: t("全局", "Global"), target: { host: "local", scope: "global", projectPath: null } },
      ...projects.map<{ name: string; target: Target }>((project) => ({
        name: project.name,
        target: { host: "local", scope: "project", projectPath: project.path },
      })),
    ];
    try {
      const next = await Promise.all(
        scopes.filter(({target})=>scopeKey==="all"||scopeKey===(target.projectPath??"global")).map(async (scope) => {
          try {
            const report = await invoke<Report>("directory_report", { target: scope.target });
            return { ...scope, ...report, error: null };
          } catch (error) {
            return { ...scope, warnings: [], repairs: [], missing: [], error: String(error) };
          }
        }),
      );
      setResults(next);
      if (next.some((result) => result.error))
        notifyError(t("部分目录检测失败，请查看结果", "Some folders could not be checked. Review the results."), zh);
      else if (!silent) notifySuccess(t("目录检测完成", "Directory check complete"));
      return next.every((result) => !result.error);
    } finally {
      setRunning(false);
    }
  }
  async function repair() {
    if (disabled || repairing) return;
    setRepairing(true);
    actions.busy(true);
    const failed: string[] = [];
    try {
      for (const { target, plan } of selected) {
        try {
          await invoke("directory_repair", { target, plan });
        } catch (reason) {
          const message=String(reason);
          const detail=/changed|replaced/i.test(message)?t("路径或记录已变化，请重新检测","Path or record changed. Check again."):
           /permission|denied|access/i.test(message)?t("无访问权限","Access denied"):t("请检查来源与目标目录","Check the source and destination");
          failed.push(plan.name+" · "+detail);
        }
      }
      setSummary({done:selected.length-failed.length,failed});
      setSelection([]);setExcluded([]);
      actions.refresh();
      const rechecked = await inspect(true);
      if (failed.length) {
        const message = t(
          `未能处理 ${failed.join("、")}，请检查来源、权限和目标路径。`,
          `Could not repair ${failed.join(", ")}. Check sources, permissions and paths.`,
        );
        notifyError(message, zh, undefined, t("部分项目未处理，请查看检测结果。","Some items failed. Review the results."));
      } else if (rechecked) notifySuccess(t("处理完成，已重新检测。", "Done. Folders checked again."));
    } finally {
      setRepairing(false);
      actions.busy(false);
    }
  }
  const action = (p: Repair) =>
    p.action === "forget"
      ? t("清理残留记录", "Remove stale record")
      : p.action === "clean" || p.action === "unlink"
        ? t("清理失效链接", "Remove broken link")
        : p.action === "copy"
          ? t("恢复副本", "Restore copy")
          : t("重建链接", "Restore link");
  const status = running
    ? t("正在检测…", "Checking…")
    : results
      ? failures
        ? t(`${issues} 项问题，${failures} 个范围检测失败`, `${issues} issues; ${failures} scopes could not be checked`)
        : issues
          ? t(`发现 ${issues} 项问题，可自动修复 ${automatic.length} 项。`, `${issues} issues, ${automatic.length} repairable.`)
          : migrationGroups.length
          ? t(`已检查 ${results.length} 个范围，请查看迁移预览。`, `Checked ${results.length} scope(s). Review the migration preview.`)
          : t(`已检查 ${results.length} 个范围，未发现问题。`,`Checked ${results.length} scope(s). No issues found.`)
      : t("检查技能目录中的失效链接、缺失文件和异常安装记录。", "Check for broken links, missing files and inconsistent installation records.");
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("目录诊断", "Directory diagnostics")}</CardTitle>
        <CardDescription id="directory-diagnostics-status" role="status">
          {status}
        </CardDescription>
        {summary&&<CardDescription role="status">{t(`已处理 ${summary.done} 项，失败 ${summary.failed.length} 项。`,`Completed ${summary.done}, failed ${summary.failed.length}.`)} {summary.failed.join(", ")}</CardDescription>}
      </CardHeader>
      <CardContent className="flex flex-wrap items-center gap-2">
        {projects.length>0&&<Select value={scopeKey} disabled={running||disabled} onValueChange={key=>{setScopeKey(key);setSummary(null);setResults(null)}}>
          <SelectTrigger aria-label={t("检测范围","Scope")} size="sm" className="mr-auto max-w-full"><SelectValue/></SelectTrigger>
          <SelectContent><SelectGroup><SelectItem value="all">{t("全部范围","All scopes")}</SelectItem><SelectItem value="global">{t("全局","Global")}</SelectItem>
           {projects.map(project=><SelectItem key={project.path} value={project.path}>{project.name}</SelectItem>)}
          </SelectGroup></SelectContent>
        </Select>}
          {automatic.length > 0 && (
            <Button size="sm" disabled={disabled || running} onClick={() => setSelection(automatic)}>
              {t("查看修复方案", "Review repairs")} ({automatic.length})
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            disabled={disabled || running}
            aria-busy={running}
            aria-describedby="directory-diagnostics-status"
            onClick={() => void inspect()}
          >
            <RefreshCwIcon
              data-icon="inline-start"
              aria-hidden="true"
              className={running ? "animate-spin motion-reduce:animate-none" : undefined}
            />
            {results ? t("重新检测", "Check again") : t("开始检测", "Check")}
          </Button>
      </CardContent>
      {migrationGroups.length > 0 && (
        <CardContent className="flex flex-col gap-3">
          <p className="text-sm font-medium">{t("旧目录迁移预览", "Legacy directory migration preview")}</p>
          <p className="text-sm text-muted-foreground">{t("仅预览，不会更改文件。复制后保留原目录，内容冲突的技能将跳过。", "Preview only. Copies keep the original folders. Conflicting skills are skipped.")}</p>
          {migrationGroups.map(({ target, name, migrations }) => (
            <div key={target.projectPath ?? "global"} className="flex flex-col gap-2">
              <p className="text-sm">{name}</p>
              {migrations && ("Err" in migrations
                ? <p role="status">{t("无法读取迁移计划，请检查目录和安装记录。", "Could not preview migration. Check the folders and installation records.")}</p>
                : migrations.Ok.map(item => (
                  <div key={item.from} className="min-w-0 break-all text-sm">
                    {item.skill} · {item.kind === "copy" ? t("复制到共享目录", "Copy to shared folder") : item.kind === "unlink-symlink" ? t("移除重复链接", "Remove redundant link") : t("内容冲突，跳过", "Conflict, skip")}
                    <p className="text-xs text-muted-foreground">{displayHomePath(item.from, home)}{item.to && <> → {displayHomePath(item.to, home)}</>}</p>
                  </div>
                )))}
            </div>
          ))}
        </CardContent>
      )}
      {(issues > 0 || failures > 0) && (
        <CardContent className="flex flex-col gap-4">
          {plans.map((item) => (
            <div className="flex items-center gap-3" key={item.plan.revision}>
              <div className="min-w-0 flex-1 break-all">
                {item.name} · {item.plan.name}
                <p className="text-xs text-muted-foreground">{displayHomePath(item.plan.path, home)}</p>
              </div>
              <Button size="sm" variant="outline" disabled={disabled} onClick={() => setSelection([item])}>
                {action(item.plan)}
              </Button>
            </div>
          ))}
          {results?.map(
            (r) =>
              r.missing.length > 0 && (
                <div key={r.target.projectPath ?? "global"} className="flex flex-col gap-2">
                  <p>
                    {r.name} · {t("安装记录对应的技能缺失或异常", "Missing or invalid recorded installations")}
                  </p>
                  {r.missing.map(([name, source]) => (
                    <div key={name} className="flex items-center gap-3">
                      <span className="min-w-0 flex-1 break-all">{name}</span>
                      {r.target.scope === "global" && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={disabled}
                          onClick={() => actions.install(r.target, name, source ?? "")}
                        >
                          {source ? t("重新安装", "Reinstall") : t("选择安装来源", "Choose source")}
                        </Button>
                      )}
                    </div>
                  ))}
                  {r.target.scope === "project" && (
                    <Button
                      className="self-start"
                      size="sm"
                      variant="outline"
                      disabled={disabled}
                      onClick={() => actions.restore(r.target)}
                    >
                      {t("查看项目恢复计划", "Review project restore")}
                    </Button>
                  )}
                </div>
              ),
          )}
          {groups.map((group) => (
            <details key={group.key} className="min-w-0">
              <Hint text={group.paths.length ? displayHomePath(group.paths.join("\n"), home) : undefined}>
                <summary className="cursor-pointer break-words text-sm">
                  {group.names.join(zh ? "、" : ", ")} · {group.warnings.length}
                </summary>
              </Hint>
              {group.warnings.map((w) => {
                const target = results!.find((r) => r.warnings.includes(w))!.target;
                const path = w
                  .replace(/^(Broken link|Cannot inspect link|Link is not a directory|Check sync source): /, "")
                  .split(": ")[0];
                const folder = path.slice(0, Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")));
                return (
                  <div key={w} className="mt-3 flex flex-wrap items-center gap-2">
                    <p className="min-w-0 flex-1 break-all text-xs text-muted-foreground">
                      {displayHomePath(directoryDiagnosticMessage(w, zh), home)}
                    </p>
                    {w.startsWith("DSH ") ? (
                      <Button size="sm" variant="outline" disabled={disabled} onClick={() => actions.dsh(target)}>
                        {t("管理 DSH", "Manage DSH")}
                      </Button>
                    ) : (
                      /^(?:\/|[A-Za-z]:[\\/])/.test(folder) && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={disabled}
                          onClick={() =>
                            void invoke("upstream_open_directory", { target, path: folder }).catch((e) =>
                              notifyError(String(e), zh),
                            )
                          }
                        >
                          {t("打开所在目录", "Open parent folder")}
                        </Button>
                      )
                    )}
                  </div>
                );
              })}
            </details>
          ))}
          {results
            ?.filter((result) => result.error)
            .map((result) => (
              <details key={result.target.projectPath ?? "global"} className="min-w-0">
                <Hint text={result.target.projectPath ? displayHomePath(result.target.projectPath, home) : undefined}>
                  <summary className="cursor-pointer text-sm">
                    {result.name} · {t("检测失败", "Check failed")}
                  </summary>
                </Hint>
                <div className="mt-3 flex flex-col gap-3">
                  <p className="break-words text-xs text-destructive">{notificationError(result.error ?? "", zh)}</p>
                  {projects
                    .filter(
                      (p) =>
                        p.path === result.target.projectPath &&
                        result.error?.includes("Project directory must be an existing absolute path"),
                    )
                    .map((project) => (
                      <div key={project.path} className="flex gap-2">
                        <Button size="sm" variant="outline" disabled={disabled} onClick={() => actions.edit(project)}>
                          {t("重新选择目录", "Choose folder")}
                        </Button>
                        <Button size="sm" variant="outline" disabled={disabled} onClick={() => setForget(project)}>
                          {t("移除项目记录", "Forget project")}
                        </Button>
                      </div>
                    ))}
                  <ExecutionLog value={result.error ?? ""} home={home} zh={zh} />
                </div>
              </details>
            ))}
        </CardContent>
      )}
      <Modal
        open={selection.length > 0}
        busy={repairing}
        title={t("确认目录修复", "Confirm folder repair")}
        onClose={() => {setSelection([]);setExcluded([])}}
      >
        <p>
          {selection[0]?.plan.action === "forget"
            ? t(
                "原技能和同步目标均已不存在。仅移除这条同步记录，不会删除文件。",
                "The source and destination are missing. Only the sync record will be removed. No files will be deleted.",
              )
            : selection[0]?.plan.action === "unlink"
              ? t("仅移除该失效链接。", "Remove only this broken link.")
              : selection[0]?.plan.action === "clean"
                ? t("仅移除失效链接及对应的同步记录。", "Remove only the broken link and its sync record.")
                : t(
                    "将从原技能恢复以下缺失项，保留已有文件。",
                    "Restore missing items from their original sources. Existing files will be kept.",
                  )}
        </p>
        {selection.map(({ name, plan }) => (
          <div key={plan.revision} className="break-all">
            {selection.length>1&&<Checkbox className="mr-2" aria-label={name+" "+plan.name} disabled={repairing} checked={!excluded.includes(plan.revision)} onCheckedChange={value=>setExcluded(old=>value?old.filter(id=>id!==plan.revision):[...old,plan.revision])}/>}
            {name} · {action(plan)} · {plan.name}
            <p className="text-xs text-muted-foreground">
              {displayHomePath(plan.source, home)} → {displayHomePath(plan.path, home)}
            </p>
          </div>
        ))}
        <ModalActions>
          <Button variant="outline" disabled={repairing} onClick={() => {setSelection([]);setExcluded([])}}>
            {t("取消", "Cancel")}
          </Button>
          <Button disabled={disabled || repairing || !selected.length} onClick={() => void repair()}>
            {repairing ? t("处理中…", "Working…") : selection.length>1?t(`确认修复 (${selected.length})`,`Confirm (${selected.length})`):t("确认", "Confirm")}
          </Button>
        </ModalActions>
      </Modal>
      <Modal compact open={!!forget} title={t("移除项目记录", "Forget project")} onClose={() => setForget(null)}>
        <p className="break-all">
          {forget?.name} · {displayHomePath(forget?.path ?? "", home)}
        </p>
        <p>{t("项目文件不会被删除。", "Project files will be kept.")}</p>
        <ModalActions>
          <Button variant="outline" onClick={() => setForget(null)}>
            {t("取消", "Cancel")}
          </Button>
          <Button
            disabled={disabled}
            onClick={() => {
              if (forget) actions.forget(forget);
              setForget(null);
            }}
          >
            {t("移除", "Remove")}
          </Button>
        </ModalActions>
      </Modal>
    </Card>
  );
}
