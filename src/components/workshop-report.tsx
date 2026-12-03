import type { ReactNode } from 'react';
import { ChevronRightIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { openUrl } from '@tauri-apps/plugin-opener';
import { SkillMarkdown } from './skill-markdown';
import { notifyError } from '@/lib/notifications';
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from '@/components/ui/collapsible';
import type { EvaluationResult } from '@/lib/workshop';

export function ReportMarkdown({text, zh}: {text:string; zh:boolean}) {
  return <SkillMarkdown conversation content={text} zh={zh} allowRemoteImages={false}
    onOpenExternal={url => void openUrl(url).catch(error => notifyError(String(error), zh))}/>;
}

export function WorkshopReportScore({result,trialReport=result,zh,showSummary=true}: {
  result: EvaluationResult;
  trialReport?: EvaluationResult;
  zh: boolean;
  showSummary?: boolean;
}) {
  const t=(cn:string,en:string)=>zh?cn:en;
  const actual = trialReport.actual;
  const labels={
    metadata:t('适用任务','Intended tasks'),instructions:t('操作说明','Instructions'),
    portability:t('使用条件','Requirements'),resources:t('配套文件','Supporting files')
  };
  const statusText: Record<string,string> = {
    fail:t('未达到','Unmet'), unverified:t('未验证','Untested'), pass:t('已达到','Met')
  };
  return <div className="workshop-report-reading flex min-w-0 flex-col gap-4">
    {showSummary&&<div><h2 className="mb-1 text-base font-semibold">{result.verdict || t('评估结论','Evaluation summary')}</h2>
      <ReportMarkdown text={result.summary} zh={zh}/></div>}
    {actual ? <section className="grid min-w-0 gap-2">
      <h4 className="flex flex-wrap items-baseline gap-x-2 font-semibold">
        {t('试跑结果','Trial results')}
        <span className="text-xs font-normal tabular-nums text-muted-foreground">{actual.score===null
          ? t('未计分','Unscored') : `${actual.score} / ${actual.max}`}</span>
      </h4>
      {trialReport.scoringBasis ? <ReportMarkdown text={trialReport.scoringBasis} zh={zh}/> :
        <ul className="grid gap-2">{actual.checks.map((check,i)=><li key={i} className="grid min-w-0 gap-0.5">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-medium">{check.expectation}</span>
            <span className="text-xs text-muted-foreground">{statusText[check.result]}</span>
          </div>
          {check.evidence.trim()!==check.expectation.trim()&&<ReportMarkdown text={check.evidence} zh={zh}/>}
        </li>)}</ul>}
    </section> : trialReport.scoringBasis ? <ReportMarkdown text={trialReport.scoringBasis} zh={zh}/> : <p className="text-sm text-muted-foreground">{t('本次仅评估技能说明，实际使用效果仍待试跑。','This review covers the instructions. A trial is needed to judge the outcome.')}</p>}
    <section className="@container grid min-w-0 gap-1.5">
      <h4 className="flex flex-wrap items-baseline gap-x-2 font-semibold">
        {t('技能评估得分','Skill evaluation score')}
        <span className="tabular-nums">{result.structureScore} / 60</span>
        <span className="text-xs font-normal text-muted-foreground">{t('技能说明与配套文件','Instructions and supporting files')}</span>
      </h4>
      <dl className="grid gap-y-1.5">{result.structure.map(item=><div key={item.id}
        className="grid min-w-0 items-baseline gap-x-3 @min-[26rem]:grid-cols-[9rem_minmax(0,1fr)]">
        <dt className="flex items-baseline justify-between gap-2 text-sm font-medium">
          <span>{labels[item.id]}</span>
          <span className="shrink-0 text-xs font-normal tabular-nums text-muted-foreground">{item.score} / {item.max}</span>
        </dt>
        <dd className="min-w-0"><ReportMarkdown text={item.evidence} zh={zh}/></dd>
      </div>)}</dl>
    </section>
  </div>;
}

export function WorkshopReportHistory({label,count,children}: {label:string;count:number;children:ReactNode}) {
  if (!count) return null;
  return <Collapsible>
    <CollapsibleTrigger asChild>
      <Button variant="ghost" size="sm" className="group -ms-2">
        <ChevronRightIcon data-icon="inline-start" className="group-data-[state=open]:rotate-90"/>
        {label}
        <span className="tabular-nums text-muted-foreground">{count}</span>
      </Button>
    </CollapsibleTrigger>
    <CollapsibleContent><ul className="flex flex-col gap-1 pt-2">{children}</ul></CollapsibleContent>
  </Collapsible>;
}

export function WorkshopReportHistoryRow({children,status,failed,disabled,onOpen}: {
  children:ReactNode;status:string;failed?:boolean;disabled?:boolean;onOpen:()=>void;
}) {
  return <li>
    <Button variant="navigation" className="h-auto min-h-9 w-full justify-between gap-3 py-2 text-left" disabled={disabled} onClick={onOpen}>
      {children}
      <span className="inline-flex shrink-0 items-center gap-2">
        <Badge variant={failed?'destructive':'secondary'}>{status}</Badge><ChevronRightIcon aria-hidden="true"/>
      </span>
    </Button>
  </li>;
}
