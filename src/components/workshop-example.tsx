import type { ReactNode } from 'react';
import { Card, CardContent, CardHeader } from './ui/card';
import { openUrl } from '@tauri-apps/plugin-opener';
import { SkillMarkdown } from '@/components/skill-markdown';
import { notifyError } from '@/lib/notifications';
import type { WorkshopExample } from '@/lib/workshop';

/** Keep the example input and its answer together in creation conversations. */
export function WorkshopExampleCard({label,inputLabel,input,answerLabel,answer}:{
  label:string; inputLabel:string; input:ReactNode; answerLabel:string; answer:ReactNode
}) {
  return <Card size="sm" className="min-w-0" role="group" aria-label={label}>
    <CardHeader className="border-b">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-xs font-medium text-muted-foreground">{inputLabel}</span>
        <div className="min-w-0 flex-1 basis-48">{input}</div>
      </div>
    </CardHeader>
    <CardContent className="min-w-0">
      <span className="sr-only">{answerLabel}</span>
      {answer}
    </CardContent>
  </Card>;
}

export function WorkshopExampleAnswers({original,revised,compare=false,running=false,zh}:{
  original:WorkshopExample;revised?:WorkshopExample;compare?:boolean;running?:boolean;zh:boolean
}){
  const t=(cn:string,en:string)=>zh?cn:en;
  const answers=[{label:original.provided?t('原版回答（你提供）','Original answer (provided)'):compare?t('原版实际回答','Original answer'):t('实际回答','Actual answer'),model:original.actualModel??original.model,output:original.output}];
  if(compare)answers.push({label:t('修改版实际回答','Revised answer'),model:revised?.actualModel??revised?.model,output:revised?.output});
  return <section className="flex min-w-0 flex-col gap-3">
    <h3 className="font-medium">{t('这次用的例子','Example used')}</h3>
    <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{original.input}</p>
    {original.expected&&<p className="whitespace-pre-wrap text-muted-foreground">{t('想检查的结果','Expected result')} · {original.expected}</p>}
    <div className={compare?'grid min-w-0 gap-4 md:grid-cols-2':'grid min-w-0 gap-4'}>{answers.map(({label,model,output})=><section key={label} className="flex min-w-0 flex-col gap-2">
      <h4 className="font-medium">{label}</h4>
      {model&&<span className="text-xs text-muted-foreground">{t('模型','Model')} · {model.provider?model.provider+' / ':''}{model.label}</span>}
      {output&&(/^(?:---\s|\s*<)/.test(output))?<pre className="whitespace-pre-wrap [overflow-wrap:anywhere]">{output}</pre>:output?<div className="min-w-0 overflow-x-auto"><SkillMarkdown content={output} zh={zh} allowRemoteImages={false} onOpenExternal={url=>void openUrl(url).catch(e=>notifyError(String(e),zh))}/></div>
        :<p role="status" className="text-muted-foreground">{running?t('正在运行这个例子…','Running this example…'):t('尚未取得回答','No answer available yet')}</p>}
    </section>)}</div>
    {compare&&answers[0].model&&answers[1].model&&(answers[0].model.id!==answers[1].model.id||answers[0].model.provider!==answers[1].model.provider)&&<p className="text-muted-foreground">{t('两次试跑使用了不同模型，回答差异也可能来自模型。','The trials used different models, which may also explain differences in their answers.')}</p>}
    {compare&&original.output&&revised?.output&&<p role="status" className="font-medium">{original.output===revised.output
      ?t('两版的回答相同。你仍可以查看规则改动，再决定是否采用。','Both answers are identical. Review the rule changes before deciding.')
      :t('两版的回答有差异。请对照原始材料判断哪一版更合适。','The answers differ. Compare them with the input before deciding.')}</p>}
  </section>;
}
