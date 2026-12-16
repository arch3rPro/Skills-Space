import { WandSparklesIcon } from 'lucide-react';
import { Modal } from './modal';
import { WorkshopActivityEmpty } from './workshop-activity-empty';
import { useState, type ReactNode } from 'react';
import { Button } from './ui/button';
import { Textarea } from './ui/textarea';
import { WorkshopExampleAnswers } from './workshop-example';
import { WorkshopDisclosure } from './workshop-evaluation-result';
import { SkillDiffView } from './skill-diff-view';
import { WorkshopReportScore } from './workshop-report';
import { workshop, workshopRunning, type WorkshopDraft, type WorkshopExample } from '@/lib/workshop';
import type { SkillDiff } from '@/lib/upstream';

export function optimizationGoal(round:WorkshopDraft) {
  return round.evaluationFinding ?? round.messages.find(m=>m.role==='user' && m.skill==='optimizer')?.text ?? round.title;
}

export function revisionAnswer(round:WorkshopDraft) {
  const answer=round.lastTrial;
  return answer?.baselineId && answer.baselineId===round.baselineExample?.id && answer.sourceHash===round.candidateHash && answer.output ? answer : undefined;
}

export function WorkshopOptimization({draft,rounds,composer,findings,onContinue,onEnd,busy,zh}:{
  draft:WorkshopDraft;rounds:WorkshopDraft[];composer:ReactNode;findings?:ReactNode[];onContinue:(round:WorkshopDraft)=>void;onEnd:(round:WorkshopDraft)=>void;busy:boolean;zh:boolean;
}){
  const t=(cn:string,en:string)=>zh?cn:en;
  const [promptOpen,setPromptOpen]=useState(false);
  const task=draft.optimization;
  const latest=rounds.find(round=>round.id===task?.rounds.slice(-1)[0]);
  const active=latest && !task?.ended ? latest : null;
  const history=[...(task?.history??[]),...(task?.rounds??[]).filter(id=>id!==active?.id).map(id=>({
    id,outcome:id===task?.appliedRound?'adopted':id===latest?.id?'kept':'earlier'
  }))].reverse();
  return <div className="grid gap-6">
    {active?<section className="grid justify-items-start gap-2">
      <h3 className="font-medium">{optimizationGoal(active)}</h3>
      <p className="text-sm text-muted-foreground">{workshopRunning(active)?t('优化进行中','In progress'):active.candidateHash?t('修改版已生成，当前仍使用原版。','Revision ready. The original is still in use.'):t('优化讨论进行中','Discussion in progress')}</p>
      <div className="flex flex-wrap gap-2"><Button variant="outline" onClick={()=>onContinue(active)}>{active.candidateHash?t('查看对比','Review changes'):t('继续讨论','Continue discussion')}</Button><Button variant="ghost" disabled={busy} onClick={()=>onEnd(active)}>{t('结束并保留原版','End and keep original')}</Button></div>
    </section>:<section className="grid gap-3">
      {history.length===0?<WorkshopActivityEmpty icon={<WandSparklesIcon aria-hidden="true"/>}
        title={t('暂无优化记录','No revisions yet')}
        description={t('描述需要改进的地方，对比修改前后的效果，再决定是否采用。','Describe a change, review the result, and decide whether to adopt it.')}
        action={t('开始优化','Start optimization')} onStart={()=>setPromptOpen(true)} disabled={busy}/>
        :<Button className="justify-self-end" variant="outline" disabled={busy} onClick={()=>setPromptOpen(true)}>{t('再次优化','Start another revision')}</Button>}
      {promptOpen&&<Modal compact open layout="prompt" title={t('优化「'+draft.title+'」','Improve '+draft.title)}
        description={t('说说你希望这个技能怎样改进。','Describe what you would like this skill to do better.')}
        busy={busy} onClose={()=>setPromptOpen(false)}>{composer}</Modal>}
      {!!findings?.length&&<div className="grid justify-items-start gap-1"><h4 className="text-xs text-muted-foreground">{t('本次评估中可改进的问题','Findings from the current evaluation')}</h4>{findings}</div>}</section>}
    {history.length>0&&<section className="grid gap-1"><h3 className="text-sm font-medium">{t('优化记录','Optimization history')}</h3>
      {history.map(item=>{
        const round=rounds.find(r=>r.id===item.id);
        if(!round)return null;
        const label=item.outcome==='adopted'?t('已采用','Adopted'):item.outcome==='kept'?t('已保留原版','Original kept'):t('查看记录','View record');
        return <Button key={item.id} variant="ghost" className="min-w-0 justify-between gap-3" onClick={()=>onContinue(round)}>
          <span className="truncate">{optimizationGoal(round)}</span><span className="shrink-0 text-xs text-muted-foreground">{new Date(round.updated).toLocaleDateString(zh?'zh-CN':'en')} · {label}</span>
        </Button>;
      })}</section>}
  </div>;
}

export function AnswerComparison({original,revised,zh}:{original:WorkshopExample;revised:WorkshopExample;zh:boolean}){
  const t=(cn:string,en:string)=>zh?cn:en;
  const result=revised.comparison;
  const a=original.actualModel??original.model,b=revised.actualModel??revised.model;
  return <section className="grid min-w-0 gap-3 text-sm leading-6 [overflow-wrap:anywhere]">
    <h3 className="text-base font-semibold">{result?.headline??t('两个版本的回答已生成','Both answers are available')}</h3>
    {result&&<><p>{result.explanation}</p>
      {[[t('原版','Original'),result.originalQuote],[t('修改版','Revision'),result.revisedQuote]].map(([label,quote])=><blockquote key={label} className="border-s-2 ps-3">
        <span className="me-2 text-xs text-muted-foreground">{label}</span>{quote}</blockquote>)}
      {result.limitation&&<p><strong>{t('对比说明','Comparison limits')}</strong> · {result.limitation}</p>}</>}
    {!original.referenceTime&&<p className="text-muted-foreground">{t('原版未记录测试时的日期。如果回答中包含「今天」「明天」等表述，请核对实际日期。','The original reference time was not recorded. Check relative dates in both answers.')}</p>}
    {a&&b&&(a.id!==b.id||a.provider!==b.provider)&&<p>{t('两次试用的模型不同。','The trials used different models.')}</p>}
    <WorkshopDisclosure label={t('查看原输入和两版完整回答','View input and full answers')}><WorkshopExampleAnswers original={original} revised={revised} compare zh={zh}/></WorkshopDisclosure>
  </section>;
}

export function RevisionResult({round,decision,busy,onCompare,onRetry,zh}:{round:WorkshopDraft;decision?:string;busy:boolean;
  onCompare?:(input:string)=>void;onRetry?:()=>void;zh:boolean}){
  const t=(cn:string,en:string)=>zh?cn:en;
  const [example,setExample]=useState('');
  const [diff,setDiff]=useState<SkillDiff>();
  const [error,setError]=useState('');
  const [loading,setLoading]=useState(false);
  const original=round.baselineExample,answer=revisionAnswer(round);
  async function loadDiff(){
    if(diff||loading)return;
    setLoading(true);setError('');
    try{setDiff(await workshop<SkillDiff>('diff',{id:round.id}));}catch(e){setError(String(e));}finally{setLoading(false);}
  }
  const score=round.evaluations?.slice().reverse().find(e=>e.sourceHash===round.candidateHash&&e.result)?.result;
  return <div className="grid min-w-0 gap-3">
    {original&&answer?<AnswerComparison original={original} revised={answer} zh={zh}/>:<section className="grid gap-2">
      <h3 className="font-semibold">{original?t('尚未取得修改版回答','Revised answer unavailable'):t('已修改技能规则，尚未验证实际效果。','Rules changed. The outcome has not been tested.')}</h3>
      {!original&&onCompare&&<WorkshopDisclosure label={t('用一个例子比较','Try both versions')}><Textarea aria-label={t('测试输入','Trial input')} value={example} onChange={e=>setExample(e.target.value)}/>
        <Button size="sm" disabled={busy||!example.trim()} onClick={()=>onCompare(example)}>{t('运行两版','Run both versions')}</Button></WorkshopDisclosure>}
    </section>}
    {onRetry&&original&&(!answer||(!answer.comparison&&round.run?.phase==='failed'))&&<Button variant="outline" size="sm" disabled={busy} onClick={onRetry}>{answer?t('重试比较','Retry comparison'):t('用原输入重试','Retry saved input')}</Button>}
    {!!round.changedFiles?.length&&<WorkshopDisclosure label={t('查看文件改动','View changed files')} detail={String(round.changedFiles.length)} onOpenChange={open=>{if(open)void loadDiff();}}>
      {error?<><p role="alert">{error}</p><Button onClick={()=>void loadDiff()}>{t('重试','Retry')}</Button></>:<SkillDiffView data={diff??null} loading={loading} zh={zh}/>}
    </WorkshopDisclosure>}
    {score&&<WorkshopDisclosure label={t('评分依据','Scoring evidence')}><WorkshopReportScore result={score} zh={zh}/></WorkshopDisclosure>}
    {decision&&<p role="status" className="text-sm font-medium">{decision}</p>}
  </div>;
}
