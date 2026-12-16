import { useId } from "react";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { installDirectories, skillFolderName, type installationName } from "@/lib/install-name";
import { AgentLogo } from "@/components/agent-logo";
import { Badge } from "@/components/ui/badge";
import { displayHomePath, type Agent, type Inspection, type InstallMode, type Target } from "@/lib/upstream";

export function InstallReview({ source, target, skills, agents, mode, home, zh, eveSubagents, overwrites = [], name, onNameChange, busy, readers = [], sync = false }: {
  readers?: Pick<Agent, "id" | "name">[];
  sync?: boolean;
  name?: ReturnType<typeof installationName>;
  onNameChange?: (value: string) => void;
  busy?: boolean;
  source: string; target: Target; skills: Array<Pick<Inspection["skills"][number], "name" | "description"> & Partial<Inspection["skills"][number]>>; agents: (Pick<Agent, "id" | "name"> & Partial<Pick<Agent, "path" | "sharedDirectory">>)[]; mode: InstallMode; home: string; zh: boolean; eveSubagents: string[]; overwrites?: string[] }) {
  const t = (cn: string, en: string) => zh ? cn : en;
  const path = (value: string) => displayHomePath(value, home);
  const eve = agents.some(agent => agent.id === "eve");
  const dedicated = agents.some(agent => agent.id !== "eve" && !agent.sharedDirectory);
  const shared = agents.some(agent => agent.sharedDirectory) || (!sync && mode === "symlink" && dedicated);
  const otherReaders = readers.filter(reader => !agents.some(a => a.id === reader.id)).map(a => a.name);
  const inputId = useId();
  const error = name?.issue === "occupied" ? t("该名称已被使用，请更换名称。", "This installation name is taken. Choose another name.")
    : name?.issue === "empty" ? t("请输入安装名称。", "Enter an installation name.")
    : name?.issue === "dsh" ? t("DSH 安装名称最多 64 个字符，只能用小写字母和数字，词间可用单个连字符。", "Use up to 64 lowercase letters or digits, with single hyphens between words for DSH.")
    : name?.issue === "invalid" ? t("最多 200 个字符，可用小写字母、数字、下划线、点和单个连字符。首尾不能用点或连字符。", "Use up to 200 lowercase letters, digits, underscores, dots or single hyphens. No leading or trailing dots or hyphens.")
    : null;
  const downloads = skills.filter(skill => skill.downloadUrl);
  return <div className="flex flex-col gap-5 text-sm">
    <dl className="grid gap-3 rounded-lg bg-muted/30 p-4 sm:grid-cols-2">
      <div className="flex min-w-0 items-start gap-4 sm:col-span-2"><dt className="shrink-0 text-muted-foreground">{t("安装来源", "Installation source")}</dt><dd className="min-w-0 break-all">{path(source)}</dd></div>
      <div className="flex min-w-0 items-start gap-4"><dt className="shrink-0 text-muted-foreground">{t("安装范围", "Scope")}</dt><dd className="min-w-0 break-all">{target.scope === "global" ? t("全局", "Global") : path(target.projectPath ?? "")}</dd></div>
      <div className="flex min-w-0 items-start gap-4"><dt className="shrink-0 text-muted-foreground">{t("安装方式", "Mode")}</dt><dd>{!sync && shared && !dedicated && !eve ? t("共享目录", "Shared folder") : mode === "copy" ? t("文件复制", "File copies") : t("符号链接", "Symbolic links")}{eve && mode === "symlink" && <span className="mt-1 block text-xs text-muted-foreground">{t("Eve 使用文件复制", "Eve uses file copies")}</span>}</dd></div>
      {name && <div className="flex min-w-0 items-start gap-4 sm:col-span-2"><dt className="shrink-0 text-muted-foreground">{t("原始名称", "Source name")}</dt><dd className="break-all">{name.original}</dd></div>}
    </dl>
    {shared && <p className="text-sm text-muted-foreground">
      {sync ? t("同步后，所有使用该共享目录的智能体都将使用此技能。", "Sync affects all Agents that read the shared folder.")
        : mode === "symlink" && dedicated ? t("技能保存在共享目录，各智能体通过符号链接使用同一份文件。", "Dedicated folders link to one installation in the shared folder.")
        : t("使用该目录的智能体共用同一份技能文件。", "Agents reading the shared folder use the same files.")}
      {otherReaders.length > 0 && t(` 也可供 ${otherReaders.join("、")} 使用。`, ` Also available to ${otherReaders.join(", ")}.`)}
    </p>}
    {name && onNameChange ? <Field data-invalid={!!error}>
      <FieldLabel htmlFor={inputId}>{t("安装名称", "Installation name")}</FieldLabel>
      <Input id={inputId} value={name.value} onChange={event => onNameChange(event.target.value)}
        autoComplete="off" spellCheck={false} disabled={busy} aria-invalid={!!error} aria-describedby={inputId + "-detail"} />
      {error ? <FieldError id={inputId + "-detail"}>{error}</FieldError> :
        <FieldDescription id={inputId + "-detail"}>{t("安装目录", "Installation folders")}
          {installDirectories(name.value, target, home, agents, mode, eveSubagents, sync).map(directory =>
            <span className="block break-all font-mono text-xs" key={directory}>{path(directory)}</span>)}
        </FieldDescription>}
    </Field> : <section className="flex flex-col gap-3"><h3 className="font-medium">{t(`技能 ${skills.length}`, `Skills ${skills.length}`)}</h3><div className="flex flex-wrap gap-2">{skills.map(skill => <Badge key={skill.name} variant="secondary" className="h-auto min-h-5 max-w-full whitespace-normal break-all">{skill.name}</Badge>)}</div></section>}
    <section className="flex flex-col gap-3"><h3 className="font-medium">{t(`Agent ${agents.length}`, `Agents ${agents.length}`)}</h3><div className="flex flex-wrap gap-x-5 gap-y-2">{agents.map(agent => <span key={agent.id} className="inline-flex items-center gap-2"><AgentLogo name={agent.id} size={18} />{agent.name}{overwrites.includes(agent.id) && <span className="text-muted-foreground">{t("（覆盖）", " (replace)")}</span>}</span>)}</div></section>
    {!name && eve && <details><summary className="w-fit cursor-pointer text-xs text-muted-foreground">{t("Eve 安装位置", "Eve destinations")}</summary><div className="mt-2 flex flex-col gap-2 text-xs text-muted-foreground">{skills.flatMap(skill => eveSubagents.map(slot => <p className="break-all font-mono" key={`${skill.name}:${slot}`}>{path(`${target.projectPath}/agent/${slot === "root" ? "skills" : `subagents/${slot}/skills`}/${skillFolderName(skill.name)}`)}</p>))}</div></details>}
    {downloads.length > 0 && <details><summary className="w-fit cursor-pointer text-xs text-muted-foreground">{t("下载来源", "Download sources")}</summary><div className="mt-2 flex flex-col gap-2 text-xs text-muted-foreground">{downloads.map(skill => <p key={skill.name} className="break-all">{skill.name}{skill.fileCount != null && <> · {skill.fileCount} {t("个文件", "files")}</>}<br />{skill.downloadUrl}</p>)}</div></details>}
  </div>;
}
