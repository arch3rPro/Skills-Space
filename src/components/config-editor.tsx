import { useEffect, useId, useState, useRef } from "react";
import { Choice } from "@/components/choice";
import { Modal, ModalActions } from "@/components/modal";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { displayHomePath } from "@/lib/upstream";

type Value = string | boolean | string[] | null;
type Values = Record<string, Value>;
type Agent = {id:string; name:string};
type Editor = { path:string; exists:boolean; revision:string; values:Values; agents:Agent[] };
type Preview = { token:string; values:Values; differences:string[] };
type EditRequest = { action:"open" } | { action:"preview"|"save"; revision:string; changes:Values; token?:string };
export type ConfigEdit = (request:EditRequest)=>Promise<Editor | Preview | {saved:true; backup?:string} | {error:string}>;

const options: Record<string,string[]> = {
  mode:["auto","copy","symlink"], fullDepth:["true","false"], scope:["project","global"],
  lockfile:["true","false"],gitignore:["auto","always","false"],includeInternal:["true","false"],
  duplicates:["first","error"],symlinks:["follow","reject"],
};
const names: Record<string,[string,string]> = {
  mode:["安装方式","Install mode"],fullDepth:["完整扫描","Full scan"],exclude:["排除技能","Exclude skills"],
  "agents.default":["默认智能体","Default Agents"],"agents.include":["允许的智能体","Allowed Agents"],
  "agents.exclude":["排除的智能体","Excluded Agents"],scope:["默认安装范围","Default scope"],
  lockfile:["写入锁记录","Write lock records"],gitignore:["更新 .gitignore","Update .gitignore"],
  includeInternal:["包含内部技能","Include internal skills"],duplicates:["重名处理","Duplicate names"],
  symlinks:["来源符号链接","Source symlinks"],
};
const choices: Record<string,[string,string]> = {
  auto:["自动","Automatic"],copy:["文件复制","Copy"],symlink:["符号链接","Symlink"],
  true:["是","Yes"],false:["否","No"],global:["全局","Global"],project:["项目","Project"],
  always:["始终","Always"],first:["使用首个","Use first"],error:["报错","Report error"],
  follow:["跟随","Follow"],reject:["拒绝","Reject"],
};
const errors: Record<string,[string,string]> = {
  changed:["配置文件已变化，请关闭后重新打开。","Configuration changed. Close and reopen the editor."],
  invalid:["配置未通过校验，请检查选项、排除规则和原文件。","Check the options, exclusion patterns and original file."],
  unsafe:["配置路径包含链接或文件类型不受支持，未写入。","Linked or unsupported file. Nothing was written."],
  busy:["配置正在被其他程序修改，请稍后重试。","Configuration is busy. Try again later."],
  readonly:["配置文件或目录不可写，请检查权限。","Check write permissions for the file and directory."],
  backup:["备份校验失败，原文件未更改。","Backup verification failed. The original is unchanged."],
  restored:["保存后校验失败，已恢复原来的状态。","Verification failed. The previous state was restored."],
  unchanged:["配置没有变化。","No settings changed."],
  failed:["无法完成操作，请重新读取并核对配置文件。","Could not complete this action. Reload and check the file."],
};

export function ConfigEditor({edit,home,zh,project,close,saved}:{
  edit:ConfigEdit; home:string; zh:boolean; project:boolean; close:()=>void; saved:(backup?:string)=>void;
}) {
  const t = (cn:string,en:string)=>zh?cn:en;
  const id=useId();
  const [editor,setEditor]=useState<Editor>();
  const [draft,setDraft]=useState<Values>({});
  const [review,setReview]=useState<Preview>();
  const [busy,setBusy]=useState(false);
  const [issue,setIssue]=useState("");
  const [group,setGroup]=useState("agents.default");
  const [query,setQuery]=useState("");
  const [patterns,setPatterns]=useState("");
  const [discard,setDiscard]=useState(false);
  const label=(key:string)=>names[key]?.[zh?0:1] ?? key;
  const fallback=project?t("继承全局设置","Inherit global"):t("使用默认值","Use default");
  const format=(value:Value)=>value===null?fallback:Array.isArray(value)?value.join(zh?"、":", ") || "[]":choices[String(value)]?.[zh?0:1] ?? String(value);
  function change(key:string,value:Value) {
    setDraft(prev=>({...prev,[key]:value}));
    setIssue("");
  }
  const changes=Object.fromEntries(Object.entries(draft).filter(([key,v])=>JSON.stringify(v)!==JSON.stringify(editor?.values[key]))
    .map(([key,v])=>[key,typeof v==="boolean"?String(v):v]));
  const dirty=Object.keys(changes).length>0;
  const selected=Array.isArray(draft[group]) ? draft[group] as string[] : [];
  async function submit(request:EditRequest) {
    setBusy(true); setIssue("");
    try {
      const result=await edit(request);
      if ("error" in result) setIssue(result.error);
      else if ("revision" in result) {
        setEditor(result); setDraft(result.values);
        setPatterns(Array.isArray(result.values.exclude)?result.values.exclude.join("\n"):"");
      } else if ("token" in result) setReview(result);
      else saved(result.backup);
    } catch { setIssue("failed"); }
    finally { setBusy(false); }
  }
  const started = useRef(false);
  function open() { void submit({action:"open"}); }
  useEffect(()=>{ if (!started.current) { started.current=true; open(); } },[]);
  const select=(key:string)=> <div key={key} className="flex min-w-0 flex-col gap-2">
    <label className="text-sm font-medium" htmlFor={id+key}>{label(key)}</label>
    <Choice id={id+key} label={label(key)} value={String(draft[key]??"inherit")} disabled={busy} className="w-full"
      options={[{value:"inherit",label:fallback},...options[key].map(value=>({value,label:format(value)}))]}
      onChange={value=>change(key,value==="inherit"?null:value==="true"?true:value==="false"?false:value)}/>
  </div>;
  const title=editor?.exists?t("编辑配置","Edit configuration"):t("创建配置","Create configuration");
  return <Modal open title={review?t("确认配置更改","Review changes"):editor?title:t("Skills CLI 配置","Skills CLI configuration")}
    busy={busy} onClose={()=>dirty && !discard?setDiscard(true):close()} bodyStep={review?1:0}>
    <div className="flex min-w-0 flex-col gap-5 text-sm">
      {editor && <p className="break-all text-xs text-muted-foreground">{project?t("项目","Project"):t("全局","Global")} · {displayHomePath(editor.path,home)}</p>}
      {!editor && !issue && <p role="status">{t("正在读取配置…","Loading configuration…")}</p>}
      {editor && !review && <>
        <div className="grid gap-4 sm:grid-cols-2">{select("mode")}{select("fullDepth")}</div>
        <div className="flex flex-col gap-2">
          <label htmlFor={id+"exclude"} className="font-medium">{label("exclude")}</label>
          <Textarea id={id+"exclude"} disabled={busy} value={patterns} className="max-h-32" placeholder={t("每行一个技能名或匹配规则，例如 demo-*","One name or pattern per line, e.g. demo-*")}
            onChange={event=>{const text=event.target.value; setPatterns(text); const list=text.split("\n").map(s=>s.trim()).filter(Boolean);change("exclude",list.length?list:null);}}/>
        </div>
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Choice label={t("智能体规则","Agent rule")} value={group} className="min-w-0 flex-1" disabled={busy}
              options={["agents.default","agents.include","agents.exclude"].map(key=>({value:key,label:label(key)}))}
              onChange={key=>{setGroup(key);setQuery("");}}/>
            <Button type="button" size="sm" variant="outline" disabled={busy || draft[group]===null} onClick={()=>change(group,null)}>{fallback}</Button>
          </div>
          <p className="break-words text-xs text-muted-foreground">{format(draft[group])}</p>
          <Input disabled={busy} aria-label={t("搜索智能体","Search Agents")} placeholder={t("搜索智能体","Search Agents")} value={query} onChange={event=>setQuery(event.target.value)}/>
          <div className="grid max-h-40 grid-cols-2 gap-2 overflow-y-auto rounded-lg border p-3 sm:grid-cols-3">
            {editor.agents.filter(a=>(a.name+" "+a.id).toLowerCase().includes(query.trim().toLowerCase())).map(agent=>
              <label key={agent.id} title={agent.id} className="flex min-w-0 items-center gap-2">
                <Checkbox disabled={busy} checked={selected.includes(agent.id)} onCheckedChange={checked=>{
                  const next=checked?[...selected,agent.id]:selected.filter(item=>item!==agent.id);
                  change(group,next.length?next:null);
                }}/><span className="truncate">{agent.name}</span>
              </label>)}
          </div>
          <p className="text-xs text-muted-foreground">{t("清空选项会移除本层规则。DSH 对应 Universal。","Clearing a rule removes it at this scope. DSH uses Universal.")}</p>
        </div>
        <details>
          <summary className="cursor-pointer font-medium">{t("其他 CLI 设置","Other CLI settings")}</summary>
          <p className="my-3 text-xs text-muted-foreground">{t("以下选项影响命令行使用，不改变 Skills Space 的受管安装。","These affect the CLI only. Managed installations keep their current behavior.")}</p>
          <div className="grid gap-4 sm:grid-cols-2">{Object.keys(options).filter(key=>key!=="mode" && key!=="fullDepth" && key in editor.values).map(select)}</div>
        </details>
      </>}
      {editor && review && <>
        <p>{editor.exists?t("保存前会备份当前配置。","The current file will be backed up."):t("将在此位置创建配置文件。","A configuration file will be created here.")}</p>
        {!review.differences.length && <p>{t("使用上游默认模板，不设置覆盖项。","Use the upstream template without overrides.")}</p>}
        {review.differences.map(key=><div key={key} className="flex flex-col gap-1 break-words">
          <span className="font-medium">{label(key)}</span>
          <p><span className="text-muted-foreground">{format(editor.values[key])}</span> → {format(review.values[key])}</p>
        </div>)}
      </>}
      {issue && <p role="alert" className="text-destructive">{(errors[issue]??errors.failed)[zh?0:1]}</p>}
      {discard && <p role="alert">{t("放弃尚未保存的更改？","Discard unsaved changes?")}</p>}
    </div>
    <ModalActions>
      {discard ? <>
        <Button type="button" variant="outline" onClick={()=>setDiscard(false)}>{t("继续编辑","Keep editing")}</Button>
        <Button type="button" variant="destructive" onClick={close}>{t("放弃更改","Discard")}</Button>
      </> : <>
        <Button type="button" disabled={busy} variant="outline" onClick={()=>review?(setReview(undefined),setIssue("")):dirty?setDiscard(true):close()}>{review?t("返回编辑","Back"):t("取消","Cancel")}</Button>
        {editor ? <Button type="button" disabled={busy || (editor.exists && !dirty)} onClick={()=>void submit({action:review?"save":"preview",revision:editor.revision,changes,token:review?.token})}>
          {busy?t("处理中…","Working…"):review?t("确认保存","Save"):t("预览更改","Preview changes")}
        </Button> : issue && <Button type="button" onClick={open}>{t("重新读取","Reload")}</Button>}
      </>}
    </ModalActions>
  </Modal>;
}
