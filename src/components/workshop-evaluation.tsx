import { WorkshopActivityEmpty } from './workshop-activity-empty';
import { WorkshopExampleAnswers } from './workshop-example';
import {useEffect,useState} from 'react';
import {ClipboardCheckIcon,LoaderCircleIcon,SquareIcon} from 'lucide-react';
import {AgentLogo} from '@/components/agent-logo';
import {WorkshopReportHistory, WorkshopReportHistoryRow} from '@/components/workshop-report';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {Card,CardContent} from '@/components/ui/card';
import {WorkshopEvaluationResult} from './workshop-evaluation-result';
import {Empty,EmptyHeader,EmptyTitle,EmptyContent} from '@/components/ui/empty';
import {SkillMarkdown} from '@/components/skill-markdown';
import {SkillDocument} from '@/components/skill-document';
import {Modal} from '@/components/modal';
import {workshop,evaluationActivity,type EvaluationRecord,type WorkshopDraft} from '@/lib/workshop';
import {notifyError} from '@/lib/notifications';
import {FlowError} from '@/components/flow-error';
const agentNames = {codex:'Codex',pi:'Pi','claude-code':'Claude Code','sarvam-code':'Sarvam Code'};

function EvaluationIdentity({record,zh}:{record:EvaluationRecord;zh:boolean}) {
 const date=new Date(record.createdAt);
 const model=record.actualModel??record.model;
 const locale=zh?'zh-CN':'en-US';
 return <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
   <span className="inline-flex items-center gap-1.5 font-medium text-foreground"><AgentLogo name={record.agent} size={16}/>{agentNames[record.agent]}</span>
   {model&&<span className="text-xs text-muted-foreground">{model.label}</span>}
   <time dateTime={date.toISOString()} className="whitespace-nowrap text-xs tabular-nums text-muted-foreground">{date.toLocaleDateString(locale)}{' '}{date.toLocaleTimeString(locale,{hour:'2-digit',minute:'2-digit',hour12:false})}</time>
 </span>;
}

export function WorkshopEvaluation({draft,sourceHash,legacyReport,legacyError,loading=false,zh,onStart,onStop,onConversation,onRetry,onImprove}:{draft:WorkshopDraft;sourceHash:string|null;legacyReport:string;legacyError:boolean;loading?:boolean;zh:boolean;onStart:(example?:EvaluationRecord)=>void;onStop:()=>void;onConversation:()=>void;onRetry:()=>void;onImprove?:(record:EvaluationRecord,issue:NonNullable<EvaluationRecord['result']>['issues'][number])=>void}){
 const t=(cn:string,en:string)=>zh?cn:en;
 const [history,setHistory]=useState<EvaluationRecord|null>(null),[historyText,setHistoryText]=useState(''),[historyError,setHistoryError]=useState(false),[historyLoading,setHistoryLoading]=useState(false),[historyReload,setHistoryReload]=useState(0),[evidence,setEvidence]=useState<{path:string;content:string}|null>(null);
 const all=draft.evaluations??[],latest=[...all].reverse().find(e=>e.phase==='complete'&&e.result&&!e.resultError),last=all[all.length-1],result=latest?.result;
 const example=latest?.example;
 const failedRun=draft.run?.skill==='evaluator'&&draft.run.phase==='failed';
 const lastFailed=!!last&&(last.phase==='failed'||!!last.resultError);
 const failure=lastFailed&&(!failedRun||last.id===draft.run?.id)?last:undefined;
 const pastEvaluations=[...all].reverse().filter(e=>e.id!==latest?.id&&e.id!==failure?.id);
 const failed=!!failure;
 const stopped=!failedRun&&(last?.phase==='stopped'||draft.run?.skill==='evaluator'&&['stopped','interrupted'].includes(draft.run.phase));
 const failureError=(failedRun?draft.run?.error:null)??failure?.error??failure?.resultError??'';
 const failureMessage=failure?.resultError?t('未生成有效评估报告，可查看返回内容后重新评估。','No valid evaluation report was generated. View the response and try again.'):t('请查看错误详情，处理后重新评估。','Review the error details, resolve the issue and try again.');
 const legacy=!latest&&!all.some(e=>e.phase==='complete'&&e.resultError)?legacyReport:'';
 const running=draft.run?.skill==='evaluator'&&['preparing','running','stopping'].includes(draft.run.phase);
 useEffect(()=>{setHistoryText('');setHistoryError(false);setHistoryLoading(false);if(!history?.reportPath||history.result&&!history.resultError)return;let active=true;setHistoryLoading(true);void workshop<string>('document',{id:draft.id,path:history.reportPath}).then(text=>{if(active)setHistoryText(text);}).catch(e=>{if(active){setHistoryError(true);notifyError(String(e),zh);}}).finally(()=>{if(active)setHistoryLoading(false);});return()=>{active=false;};},[history?.id,draft.id,historyReload,zh]);
 async function showEvidence(path:string){try{setEvidence({path,content:await workshop<string>('document',{id:draft.id,path:`skill/${draft.skillDirectory?.split(/[\\/]/).pop()}/${path}`})});}catch(e){notifyError(String(e),zh);}}
 const historySection=pastEvaluations.length>0&&<WorkshopReportHistory label={t('历史评估','Evaluation history')} count={pastEvaluations.length}>
   {pastEvaluations.map(record=>{
     const failed=!!record.resultError||record.phase==='failed';
     const status=failed?t('失败','Failed'):record.phase==='stopped'?t('已停止','Stopped'):record.phase==='complete'?t('完成','Complete'):t('未完成','Incomplete');
     return <WorkshopReportHistoryRow key={record.id} status={status} failed={failed} disabled={!record.reportPath} onOpen={()=>setHistory(record)}>
       <EvaluationIdentity record={record} zh={zh}/>
     </WorkshopReportHistoryRow>;
   })}
 </WorkshopReportHistory>;
 const lastMessage=draft.messages[draft.messages.length-1];
 const canContinue=!!latest&&lastMessage?.role==='assistant'&&(lastMessage.runId===latest.id||!!latest.reportPath&&lastMessage.files?.includes(latest.reportPath))&&!failed&&!failedRun&&!stopped;
 const outdated=!!(latest&&sourceHash&&latest.sourceHash!==sourceHash);
 const busy=!!draft.run&&['preparing','running','stopping'].includes(draft.run.phase);
 if(!running&&!all.length&&!legacy&&!failedRun&&!stopped&&!legacyError){
   if(loading)return <p role="status" className="text-sm text-muted-foreground">{t('正在加载评估记录…','Loading evaluations…')}</p>;
   return <WorkshopActivityEmpty icon={<ClipboardCheckIcon aria-hidden="true"/>} title={t('暂无评估记录','No evaluations yet')}
     description={t('看看技能的实际回答，了解哪些地方好用、哪些地方需要改进。','See how the skill answers and where it could improve.')}
     action={t('开始评估','Start evaluation')} onStart={()=>onStart()} disabled={busy}/>;
 }
 return <div className="flex flex-col gap-6">{!running&&(latest||legacy||failedRun||stopped||all.length>0)&&<div className="flex flex-wrap items-center justify-between gap-3">
   {latest&&<div className="flex flex-wrap items-center gap-3"><EvaluationIdentity record={latest} zh={zh}/>{outdated&&<Badge variant="outline">{t('待重新评估','Needs reevaluation')}</Badge>}</div>}
   <Button className="ms-auto" variant="outline" disabled={busy} onClick={canContinue?onConversation:()=>onStart()}><ClipboardCheckIcon data-icon="inline-start"/>{canContinue?t('查看评估对话','View evaluation conversation'):t('重新评估','Evaluate again')}</Button>
 </div>}
 {!running&&(failed||failedRun||stopped)?<div className="flex flex-col gap-2">{stopped?<p className="text-sm text-muted-foreground">{t('本次评估已停止。','This evaluation was stopped.')}</p>:<FlowError title={t('评估失败','Evaluation failed')} message={failureError} help={failureMessage} zh={zh}/>}{latest||legacy?<p className="text-sm text-muted-foreground">{t('下方保留上次报告。','The previous report remains available below.')}</p>:null}{failure?.reportPath?<Button variant="link" size="sm" className="self-start" onClick={()=>setHistory(failure)}>{t('查看返回内容','View response')}</Button>:null}</div>:null}
 {running&&<Card size="sm"><CardContent className="flex flex-wrap items-center gap-3">
   <LoaderCircleIcon className="size-4 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true"/>
   <div className="flex-1" role="status"><p className="font-medium">{t('正在评估技能','Evaluating skill')}</p><p className="text-muted-foreground">{evaluationActivity(draft,zh)}</p></div>
   <Button variant="outline" onClick={onStop}><SquareIcon data-icon="inline-start"/>{t('停止评估','Stop evaluation')}</Button>
 </CardContent></Card>}
 {!running&&draft.lastTrial?.output&&draft.lastTrial.id!==example?.id&&(failure||failedRun)&&<Card><CardContent><WorkshopExampleAnswers original={draft.lastTrial} zh={zh}/></CardContent></Card>}
 {(running||failedRun||lastFailed)&&latest&&<p className="text-sm text-muted-foreground">{t('上一次的评估结果','Previous evaluation')}</p>}
 {result&&latest?<Card><CardContent>
   <WorkshopEvaluationResult key={latest.id} record={latest} zh={zh} onImprove={onImprove&&!outdated?issue=>onImprove(latest,issue):undefined} onEvidence={outdated?undefined:showEvidence}/>
 </CardContent>
   {historySection&&<CardContent>{historySection}</CardContent>}
 </Card>:legacy?<><p className="text-sm text-muted-foreground">{t('已有报告未记录对应技能版本。','This existing report has no recorded skill version.')}</p><SkillMarkdown content={legacy} zh={zh} onOpenExternal={()=>{}}/></>:legacyError?<Empty><EmptyHeader><EmptyTitle>{t('评估报告读取失败','Could not read the report')}</EmptyTitle></EmptyHeader><EmptyContent><Button variant="outline" onClick={onRetry}>{t('重新读取','Read again')}</Button></EmptyContent></Empty>:null}
 {!result&&historySection&&<Card><CardContent>{historySection}</CardContent></Card>}
 <Modal title={history?.phase==='failed'||history?.resultError?t('评估返回内容','Evaluation response'):t('评估报告','Evaluation report')} open={!!history} onClose={()=>setHistory(null)}>{history?.result&&!history.resultError?<WorkshopEvaluationResult key={history.id} record={history} zh={zh}/>:historyError?<Empty><EmptyHeader><EmptyTitle>{t('评估报告读取失败','Could not read the report')}</EmptyTitle></EmptyHeader><EmptyContent><Button variant="outline" onClick={()=>setHistoryReload(v=>v+1)}>{t('重新读取','Read again')}</Button></EmptyContent></Empty>:<SkillMarkdown content={historyLoading?t('加载中…','Loading…'):historyText||t('报告内容为空。','The report is empty.')} zh={zh} onOpenExternal={()=>{}}/>}</Modal><Modal title={evidence?.path??''} open={!!evidence} onClose={()=>setEvidence(null)}><SkillDocument content={evidence?.content??''} zh={zh} onOpenExternal={()=>{}}/></Modal></div>;
}
