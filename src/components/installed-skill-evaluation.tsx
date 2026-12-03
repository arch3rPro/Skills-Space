import { useEffect, useState } from 'react';
import { WorkshopEvaluation } from './workshop-evaluation';
import { WorkshopEvaluationForm, evaluationSubmission, initialEvaluation } from './workshop-evaluation-form';
import { Button } from '@/components/ui/button';
import { workshop, workshopRunning, type WorkshopAgent, type WorkshopDraft, type WorkshopEvaluationInput } from '@/lib/workshop';
import { notifyError } from '@/lib/notifications';

export function InstalledSkillEvaluation({identity,title,document,visibleAgents,home,zh,onWorkbench}:{
  onWorkbench:(id:string)=>void;home:string;identity:string;title:string;document:string;visibleAgents:string;zh:boolean
}){
  const [draft,setDraft]=useState<WorkshopDraft|null>(null);
  const [agents,setAgents]=useState<WorkshopAgent[]>([]);
  const [input,setInput]=useState<WorkshopEvaluationInput|null>(null);
  const [open,setOpen]=useState(false),[pending,setPending]=useState(false),[error,setError]=useState(''),[reload,setReload]=useState(0);
  const t=(cn:string,en:string)=>zh?cn:en;
  useEffect(()=>{
    let live=true;
    async function load(){
      const available=(await workshop<WorkshopAgent[]>('agents')).filter(a=>visibleAgents.split(',').includes(a.id));
      const agent=available.find(a=>a.available)?.id??'codex';
      const record=await workshop<WorkshopDraft>('installed-review',{identity,title,document,agent});
      if(live){setInput(null);setOpen(false);setDraft(record);setAgents(available);setError('');}
    }
    void load().catch(e=>{if(live)setError(String(e));});
    return ()=>{live=false;};
  },[identity,title,document,visibleAgents,reload]);
  const id=draft?.id, running=!!draft&&workshopRunning(draft);
  useEffect(()=>{
    if(!running||!id)return;
    let live=true,timer:ReturnType<typeof setTimeout>;
    async function poll(){
      try{const next=await workshop<WorkshopDraft>('read',{id});if(live){setDraft(next);if(workshopRunning(next))timer=setTimeout(poll,750);}}
      catch(e){if(live)setError(String(e));}
    }
    timer=setTimeout(poll,750);return ()=>{live=false;clearTimeout(timer);};
  },[id,running,reload]);
  if(error)return <div role="alert"><p>{error}</p><Button variant="outline" onClick={()=>setReload(n=>n+1)}>{t('重试','Retry')}</Button></div>;
  if(!draft)return <p role="status">{t('读取评估记录…','Loading assessment…')}</p>;
  const value=input??initialEvaluation(draft);
  async function submit(){
    if(!id)return;
    setPending(true);
    try{
      await workshop('send',{id,kind:'chat',skill:'evaluator',...evaluationSubmission(value,zh)});
      setOpen(false);onWorkbench(id);
    }catch(e){notifyError(String(e),zh);}finally{setPending(false);}
  }
  return <div className="flex flex-col gap-4">
    <p className="text-sm text-muted-foreground">{t('只读评估当前 SKILL.md；评估记录保存在本机。','Read-only review of the current SKILL.md. Results are saved locally.')}</p>
    {running&&<Button className="self-start" variant="outline" onClick={()=>onWorkbench(draft.id)}>{t('查看评估对话','View evaluation conversation')}</Button>}
    <WorkshopEvaluation onConversation={()=>onWorkbench(draft.id)} draft={draft} zh={zh} sourceHash={null} legacyReport="" legacyError={false}
      onStart={record=>{
        const value=initialEvaluation(draft);
        if(record){value.agent=record.agent;value.model=record.model??null;}
        setInput(value);setOpen(true);
      }} onRetry={()=>setReload(n=>n+1)}
      onStop={()=>void workshop('stop',{id}).catch(e=>notifyError(String(e),zh))}/>
    {open&&<WorkshopEvaluationForm home={home} draft={draft} zh={zh} value={value} agents={agents} busy={pending||running}
      onChange={patch=>setInput({...value,...patch})} onClose={()=>setOpen(false)} onSubmit={()=>void submit()}/>}
  </div>;
}
