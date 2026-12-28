import { SkillExclusionHelp } from "./skill-exclusion-help";
import { useId, useState } from "react";
import type { Agent, InstallDefaults } from "@/lib/upstream";
import { notifyError } from "@/lib/notifications";
import { AgentPicker } from "./agent-picker";
import { Modal, ModalActions } from "./modal";
import { Button } from "./ui/button";
import { FieldGroup, Field, FieldContent, FieldDescription, FieldLabel, FieldTitle } from "./ui/field";
import { Switch } from "./ui/switch";
import { Textarea } from "./ui/textarea";

const initial: InstallDefaults = {standardScan:false, agents:[], exclude:[]};
type Rule = "agents"|"exclude";

export function InstallDefaultFields({agents,usualIds,home,zh,disabled,defaults=initial,save}:{
  agents:Agent[];usualIds:string[];home:string;zh:boolean;disabled:boolean;defaults?:InstallDefaults;
  save:(next:InstallDefaults)=>Promise<void>;
}) {
  const id = useId();
  const t = (cn:string,en:string)=>zh?cn:en;
  const [rule,setRule] = useState<Rule>();
  const [selection,setSelection] = useState<string[]>([]);
  const [text,setText] = useState("");
  const [discard,setDiscard] = useState(false);
  const [saving,setSaving] = useState(false);
  const titles = {agents:t("安装技能预选智能体","Preselected Agents for skill installation"),exclude:t("排除技能","Excluded skills")};
  const catalog = agents.filter(a=>a.id!=="iflow-cli");
  const names = catalog.filter(a=>defaults.agents.includes(a.id)).map(a=>a.name);
  const rules = defaults.exclude.length;
  const summary = rules ? t(`${rules} 条技能排除规则`,`${rules} skill exclusions`) : "";
  const selected = rule==="exclude" ? [...new Set(text.split("\n").map(v=>v.trim()).filter(Boolean))] : selection;
  const dirty = rule && JSON.stringify(selected)!==JSON.stringify(defaults[rule]);
  const close = ()=>{setRule(undefined);setDiscard(false);};
  async function update(next:InstallDefaults) {
    setSaving(true);
    try { await save(next); close(); }
    catch (error) {notifyError(String(error),zh);}
    finally {setSaving(false);}
  }
  const edit = (key:Rule, text:string) =>
    <Button size="sm" variant="outline" type="button" disabled={disabled || saving} aria-label={t("设置","Edit ")+titles[key]}
      onClick={()=>{setSelection(defaults[key].filter(id=>catalog.some(a=>a.id===id)));setText(defaults[key].join("\n"));setRule(key);}}>{text}</Button>;
  return <>
    <Field orientation="horizontal">
      <FieldContent>
        <FieldTitle>{titles.agents}</FieldTitle>
        <FieldDescription>{names.length ? t(`预选 ${names.slice(0,2).join("、")}${names.length>2?" 等 "+names.length+" 个智能体":""}，安装前可更改。`,`Preselect ${names.length>2?names.length+" Agents":names.join(", ")}. You can change this before installing.`) : t("每次安装时选择智能体。","Choose Agents each time.")}</FieldDescription>
      </FieldContent>
      {edit("agents",t("选择智能体","Choose Agents"))}
    </Field>
    <details>
      <summary className="cursor-pointer text-sm font-medium">{t("更多安装选项","More installation options")}
        {summary && <span className="ml-2 text-xs font-normal text-muted-foreground">{summary}</span>}
      </summary>
      <FieldGroup className="mt-4">
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel htmlFor={id}>{t("查找子目录中的技能","Find nested skills")}</FieldLabel>
            <FieldDescription>{t("找到技能后，继续检查它的子目录。","Keep looking in subfolders after finding a skill.")}</FieldDescription>
          </FieldContent>
          <Switch id={id} checked={!defaults.standardScan} disabled={disabled || saving} onCheckedChange={checked=>void update({...defaults,standardScan:!checked})}/>
        </Field>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldTitle>{titles.exclude}</FieldTitle>
            <FieldDescription>{t("从待安装列表中隐藏名称匹配的技能。","Hide matching names from the list of skills to install.")}</FieldDescription>
          </FieldContent>
          {edit("exclude",rules?t(`${rules} 条规则`,`${rules} rules`):t("添加规则","Add rules"))}
        </Field>
      </FieldGroup>
    </details>
    {rule && <Modal open title={titles[rule]}
      description={rule==="agents" ? t("保存后，安装技能时会自动勾选这些智能体。","These Agents will be preselected when installing skills.") : undefined}
      busy={saving} onClose={()=>dirty&&!discard?setDiscard(true):close()}>
      {rule==="exclude" ? <Field>
        <FieldLabel htmlFor={id+"patterns"}>{t("每行一个技能名或匹配规则","One skill name or pattern per line")}</FieldLabel>
        <Textarea id={id+"patterns"} value={text} placeholder={"doc-tools\ndemo-*\n*-test"} className="min-h-24" disabled={saving} onChange={event=>setText(event.target.value)}/>
        <SkillExclusionHelp zh={zh}/>
      </Field> :
      <AgentPicker hideLegend agents={catalog} usualIds={catalog.filter(a=>usualIds.includes(a.id)).map(a=>a.id)} home={home} zh={zh} disabled={saving}
        selected={selection} onChange={setSelection}/>}
      {discard && <p role="alert">{t("放弃尚未保存的更改？","Discard unsaved changes?")}</p>}
      <ModalActions>{discard ? <>
        <Button variant="outline" onClick={()=>setDiscard(false)}>{t("继续编辑","Keep editing")}</Button>
        <Button variant="destructive" onClick={close}>{t("放弃更改","Discard")}</Button>
      </> : <>
        <Button variant="outline" disabled={saving} onClick={()=>dirty?setDiscard(true):close()}>{t("取消","Cancel")}</Button>
        <Button disabled={!dirty || saving || disabled} onClick={()=>void update({...defaults,[rule]:selected})}>{t("保存","Save")}</Button>
      </>}</ModalActions>
    </Modal>}
  </>;
}
