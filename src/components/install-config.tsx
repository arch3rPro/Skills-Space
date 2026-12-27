import { ConfigEditor, type ConfigEdit } from "@/components/config-editor";
import { useState, useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Choice } from "@/components/choice";
import { displayHomePath } from "@/lib/upstream";

export type InstallConfig = {
  version: string | null;
  sources: Record<string, string>;
  issues: string[];
  rows: { key: string; value: unknown; origin: string }[];
  mode?: "auto" | "copy" | "symlink";
  fullDepth: boolean;
  allowed: string[];
  defaults: string[];
};

export function configMessage(message: string, zh: boolean) {
  if (message.startsWith("config-excluded:")) return (zh ? "已按配置排除 " : "Excluded by configuration: ") + message.slice("config-excluded:".length);
  if (message === "config-excluded") return zh ? "配置排除了全部技能。请更换来源或取消采用配置。" : "All skills are excluded. Change source or disable configuration.";
  if (message === "config-agents") return zh ? "当前目标被配置排除，请调整目标或取消采用配置。" : "Destination excluded. Change targets or disable configuration.";
  if (message === "config-changed") return zh ? "配置已变化，请重新读取后再预览。" : "Configuration changed. Reload it and preview again.";
  return "";
}

const keys: Record<string, [string,string]> = {
  mode: ["安装方式","Install mode"], fullDepth: ["完整扫描","Full scan"], exclude: ["排除技能","Excluded skills"],
  "agents.default": ["默认智能体","Default Agents"], "agents.include": ["允许的智能体","Allowed Agents"],
  "agents.exclude": ["排除的智能体","Excluded Agents"],
};

const labels: Record<string,string> = {
  scope:"安装范围", lockfile:"写入锁记录", gitignore:"更新 .gitignore", includeInternal:"包含内部技能",
  duplicates:"重名处理", symlinks:"来源符号链接", telemetry:"使用统计", "git.submodules":"Git 子模块",
  "audit.enabled":"安全检查", "audit.exclude":"免检来源", "wellKnown.maxIndexSize":"网站索引上限",
};

export function InstallConfigPanel({ edit, zh, home, disabled, load, active, onApply, dsh, scope, options, onScope, available }: {
  zh: boolean; home: string; disabled: boolean; load: () => Promise<InstallConfig>;
  edit:ConfigEdit; active?: InstallConfig; available?:string[]; onApply?: (config?: InstallConfig) => void; dsh?: boolean;
  scope: string; options: {value:string;label:string}[]; onScope: (value:string) => void;
}) {
  const t = (cn:string,en:string) => zh ? cn : en;
  const [editing,setEditing] = useState(false);
  const [notice,setNotice] = useState("");
  const request = useRef(0);
  const [expanded,setExpanded] = useState(!!active);
  const [report,setReport] = useState(active);
  const [loading,setLoading] = useState(false);
  const [error,setError] = useState(false);
  async function refresh() {
    const id=++request.current;
    setExpanded(true); setLoading(true); setError(false); setReport(undefined);
    try {
      const result = await load();
      if (id===request.current) setReport(result);
    } catch {
      if (id===request.current) setError(true);
    } finally {
      if (id===request.current) setLoading(false);
    }
  }
  const previousScope = useRef(scope);
  useEffect(() => {
    if (previousScope.current === scope) return;
    previousScope.current = scope;
    setNotice("");
    setReport(undefined);
    if (expanded) void refresh();
  }, [scope]);
  const blocked = report?.version && (dsh ? !report.allowed.includes("deepseek-harness")
    : !report.allowed.some(id=>!available || available.includes(id)));
  const applicable = report?.rows.some(row => keys[row.key] && (!dsh || ["fullDepth","exclude","agents.include","agents.exclude"].includes(row.key)));
  const usable = applicable && report?.version && !blocked;
  const format = (value:unknown) => Array.isArray(value) ? value.join(zh ? "、" : ", ") || "—"
    : typeof value === "boolean" ? value ? t("是","Yes") : t("否","No")
    : value === "symlink" ? t("符号链接","Symlink") : value === "copy" ? t("文件复制","Copy") : value === "global" ? t("全局","Global") : value === "project" ? t("项目","Project") : value === "auto" ? t("自动","Auto") : String(value);
  return <div className="flex min-w-0 flex-col gap-3 rounded-lg border p-4 text-sm">
    <div className="flex items-center justify-between gap-2">
      <span className="font-medium">{t("Skills CLI 配置","Skills CLI configuration")}{active && t(" · 本次已采用"," · In use")}</span>
      <Button type="button" size="sm" variant="outline" disabled={loading || disabled} aria-expanded={expanded}
        onClick={() => expanded ? setExpanded(false) : void refresh()}>{expanded ? t("收起","Collapse") : t("查看配置","View configuration")}</Button>
    </div>
    {expanded && <>
      <div className="flex min-w-0 items-center gap-2">
        <Choice label={t("配置范围","Configuration scope")} className="min-w-0 flex-1" value={scope} options={options} disabled={disabled || loading} onChange={onScope}/>
        <Button type="button" variant="outline" size="sm" disabled={loading || disabled} onClick={()=>void refresh()}>{loading ? t("读取中…","Loading…") : t("重新读取","Reload")}</Button>
      </div>
      {notice && <p role="status" className="break-all text-xs text-muted-foreground">{notice}</p>}
      {error && <p role="alert">{t("无法读取配置，请检查目录和 Node 环境。","Cannot read configuration. Check the directory and Node runtime.")}</p>}
      {report && <>
        {!report.issues.length && !Object.keys(report.sources).length && <p role="status">{t("未找到配置文件，沿用当前安装设置。","No configuration found. Current installation settings apply.")}</p>}
        {Object.entries(report.sources).map(([layer,path])=><p key={layer} className="break-all text-xs text-muted-foreground">{layer==="global"?t("全局","Global"):t("项目","Project")} · {displayHomePath(path,home)}</p>)}
        {report.issues.length>0 && <p className="text-sm">{t("配置未通过校验，修正后请重新读取。","Configuration failed validation. Fix the issues and reload.")}</p>}
        {active && active.version!==report.version && <p role="alert">{configMessage("config-changed",zh)}</p>}
        {report.issues.map((issue,i)=><p role="alert" className="break-words text-destructive" key={i}>{displayHomePath(issue,home)}</p>)}
        {report.rows.length>0 && <dl className="flex max-h-52 flex-col gap-2 overflow-y-auto">
          {report.rows.map(({key,value,origin})=>{
            const supported = keys[key] && !(dsh && ["mode","agents.default"].includes(key));
            return <div key={key} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_6rem] gap-2 break-words">
              <dt title={key}>{keys[key]?.[zh?0:1] ?? (zh ? labels[key] ?? key : key)}</dt><dd>{format(value)}</dd>
              <dd className="text-right text-xs text-muted-foreground">{origin==="global"?t("全局","Global"):t("项目","Project")}{!supported && t(" · 不采用"," · Not applied")}</dd>
            </div>;
          })}
        </dl>}
        {report.rows.length>0 && <p className="text-xs text-muted-foreground">{dsh ? t("DSH 固定复制到共享目录。","DSH copies to its shared directory. ") : t("安装时可调整默认智能体和安装方式。","You can override default Agents and install mode. ")}{t("安装范围由你选择，保留锁记录，不修改 .gitignore。","You select the scope. Lock records are kept and .gitignore stays unchanged.")}</p>}
        {report.version && !report.rows.length && <p>{t("配置文件为空，沿用当前安装设置。","Configuration is empty. Current installation settings apply.")}</p>}
        {(!onApply || (notice && usable)) && applicable && !report.issues.length && <p className="text-xs text-muted-foreground">{t("在安装来源页选择「本次安装采用配置」后生效。","Select Use for this install on the source step to apply these settings.")}</p>}
        {!report.issues.length && <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" disabled={disabled || loading} onClick={()=>{setNotice("");setEditing(true);}}>
            {report.sources[scope==="global"?"global":"local"] ? t("编辑配置","Edit configuration") : scope==="global" ? t("创建全局配置","Create global configuration") : t("创建项目配置","Create project configuration")}
          </Button>
        </div>}
        {blocked && <p role="alert">{configMessage("config-agents",zh)}</p>}
      </>}
    </>}
    {editing && <ConfigEditor edit={edit} zh={zh} home={home} project={scope!=="global"} close={()=>setEditing(false)} saved={backup=>{
      setEditing(false);
      if (active) onApply?.();
      setNotice(backup ? t("已保存。备份文件 ","Saved. Backup file ") + displayHomePath(backup,home) : t("配置已创建。","Configuration created."));
      void refresh();
    }}/>}
    {onApply && (active || (expanded && usable)) && <div className="flex flex-wrap gap-2">
      {active && <Button type="button" size="sm" variant="outline" disabled={disabled || loading} onClick={()=>onApply()}>{t("取消采用","Stop using configuration")}</Button>}
      {expanded && usable && report && report.version !== active?.version && <Button type="button" size="sm" disabled={disabled || loading} onClick={()=>onApply(report)}>{t("本次安装采用配置","Use for this install")}</Button>}
    </div>}
  </div>;
}
