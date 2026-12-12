import {type ReactNode} from 'react';
import {ChevronRightIcon} from 'lucide-react';
import {Button} from './ui/button';
import {Collapsible,CollapsibleContent,CollapsibleTrigger} from './ui/collapsible';
import {ReportMarkdown,WorkshopReportScore} from './workshop-report';
import type {EvaluationRecord, EvaluationResult, EvaluationIssue} from '@/lib/workshop';

export function WorkshopDisclosure({label,detail,children,onOpenChange}:{label:string;detail?:string;children:ReactNode;onOpenChange?:(open:boolean)=>void}){
  return <Collapsible onOpenChange={onOpenChange}><CollapsibleTrigger asChild><Button variant="plain" size="xs" className="workshop-activity-toggle group min-w-0 justify-start text-muted-foreground">
    <ChevronRightIcon aria-hidden="true" className="motion-safe:transition-transform group-data-[state=open]:rotate-90"/><span className="font-medium text-foreground">{label}</span>
    {detail&&<span className="min-w-0 truncate text-xs tabular-nums">{detail}</span>}
  </Button></CollapsibleTrigger><CollapsibleContent className="workshop-report-reading ms-2 flex min-w-0 flex-col gap-4 py-3 ps-3">{children}</CollapsibleContent></Collapsible>;
}

function inlineText(text:string) {
  return text.split(/(`[^`\n]+`)/g).map((part,index)=>part.startsWith('`')&&part.endsWith('`')&&part.length>1
    ? <code key={index} className="text-[0.92em]">{part.slice(1,-1)}</code> : part);
}

function usabilityHeadline(result:EvaluationResult, zh:boolean) {
  if(result.verdict?.trim())return result.verdict;
  const checks=result.actual?.checks;
  if(!checks?.length)return zh?'实际使用效果还需要试跑确认':'A trial is needed to judge usability';
  if(checks.some(c=>c.result==='unverified')&&result.issues.some(issue=>issue.nextStep==='retry_example'))
    return zh?'还没测出它能否完成这项任务':'This trial could not test the full task';
  if(checks.some(c=>c.result==='fail'))return zh?'这次的答复还不能直接使用':'This answer needs changes before use';
  if(checks.some(c=>c.result==='unverified'))return checks.some(c=>c.result==='pass')
    ?(zh?'部分要求已做到，完整效果仍待确认':'Some requirements were met. The full result is unconfirmed.')
    :(zh?'这次试跑还无法判断是否好用':'This trial was inconclusive');
  return zh?'这次试跑满足了已检查的要求':'This trial met the requirements checked';
}

export function canImproveIssue(record:EvaluationRecord,issue?:EvaluationIssue){
  return !!issue && (issue.nextStep==='revise_skill'||(!issue.nextStep&&(record.result?.schemaVersion??1)<2));
}

export function WorkshopEvaluationResult({record,zh,onEvidence,onImprove}:{
  record:EvaluationRecord;zh:boolean;onEvidence?:(path:string)=>void;onImprove?:(issue:EvaluationIssue)=>void;
}){
  const t=(cn:string,en:string)=>zh?cn:en;
  const result=record.result;
  if(!result)return null;
  const headline=usabilityHeadline(result,zh);
  const focus=record.focus?.trim()||record.example?.expected;
  const input=record.example?.input||record.task;
  const output=record.example?.output||record.output;
  const checks=result.actual?.checks??[];
  const limitation=result.issues.find(issue=>issue.nextStep==='retry_example');
  const blocked=!result.verdict&&checks.some(check=>check.result==='unverified')&&limitation;
  const explanation=blocked
    ?checks.find(check=>check.result==='fail')?.evidence??limitation.evidence
    :result.summary;
  const notes:{text:string;source?:EvaluationIssue['source'];path?:string}[]=result.issues.map(issue=>({
    text:issue.nextStep==='retry_example'?issue.suggestion:issue.impact,source:issue.nextStep==='retry_example'?'run':(issue.source??'file'),path:(!issue.source||issue.source==='file')?issue.path:undefined
  }));
  if(!notes.length){
    for(const check of checks){
      if(check.result!=='pass')notes.push({text:check.evidence,source:'output'});
    }
  }
  const sources={file:t('技能说明','Skill instructions'),output:t('实际回答','Answer'),input:t('试跑任务','Trial task'),
    material:t('所用材料','Materials'),run:t('验证条件','Trial conditions')};
  return <section className="flex min-w-0 flex-col items-stretch gap-3 text-sm leading-6 [overflow-wrap:anywhere]" aria-label={t('评估结果','Evaluation result')}>
    <h3 className="text-base leading-snug font-semibold">{inlineText(headline)}</h3>
    {explanation!==headline&&<ReportMarkdown text={explanation} zh={zh}/>}
    <WorkshopDisclosure label={t('评估目标','Evaluation target')}>
      <div className="grid min-w-0 gap-4 rounded-xl bg-muted/50 p-4">
        <section className="grid min-w-0 gap-1.5">
          <h4 className="text-sm font-semibold">{t('评估重点','Evaluation focus')}</h4>
          <ReportMarkdown text={focus||t('能否完成技能说明里的主要任务。','Whether the skill can complete its stated task.')} zh={zh}/>
        </section>
        <section className="grid min-w-0 gap-1.5">
          <h4 className="text-sm font-semibold">{t('任务提交','Task submitted')}</h4>
          {input?<ReportMarkdown text={input} zh={zh}/>:<p className="text-muted-foreground">{t('本次只检查了技能说明。','Only the skill instructions were reviewed.')}</p>}
        </section>
        <section className="grid min-w-0 gap-2 border-t border-border/60 pt-3">
          <h4 className="flex flex-wrap items-baseline gap-2 text-sm font-semibold">{t('技能答复','Skill response')}
            {!record.example?.provided&&(record.example?.actualModel??record.example?.model)&&<span className="text-xs font-normal text-muted-foreground">{(record.example.actualModel??record.example.model)?.label}</span>}
            {record.example?.provided&&<span className="text-xs font-normal text-muted-foreground">{t('由你提供','Provided by you')}</span>}
          </h4>
          {output?<ReportMarkdown text={output} zh={zh}/>:<p className="text-muted-foreground">{t('本次没有记录技能答复。','No skill response was recorded.')}</p>}
        </section>
      </div>
    </WorkshopDisclosure>
    {notes.length>0&&<WorkshopDisclosure label={t('注意事项','Points to note')} detail={zh?`${notes.length} 项`:String(notes.length)}>
      <ol className="grid list-decimal gap-3 ps-5 marker:font-medium">{notes.map((note,i)=><li key={i} className="ps-1">
        {note.source&&<div className="mb-1 flex flex-wrap items-baseline gap-2 text-xs text-muted-foreground">
          <span>{sources[note.source]}</span>{note.path&&onEvidence&&<Button variant="link" size="xs" onClick={()=>{if(note.path)onEvidence(note.path);}}>{note.path}</Button>}
        </div>}
        <ReportMarkdown text={note.text} zh={zh}/>
        {onImprove&&canImproveIssue(record,result.issues[i])&&<Button variant="link" size="xs" onClick={()=>onImprove(result.issues[i])}>{t('改进这一点','Improve this point')}</Button>}
      </li>)}</ol>
    </WorkshopDisclosure>}
    <WorkshopDisclosure label={t('评分依据','Scoring evidence')}><WorkshopReportScore result={result} zh={zh} showSummary={false}/></WorkshopDisclosure>
  </section>;
}
