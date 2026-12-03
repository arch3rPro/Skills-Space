import { useState } from 'react';
import { FilePenLineIcon, SearchIcon, Trash2Icon, WandSparklesIcon } from 'lucide-react';
import { BackButton } from '@/components/back-button';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Empty, EmptyContent, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { Hint } from '@/components/hint';
import { AgentLogo } from '@/components/agent-logo';
import { workshopRunning, type WorkshopDraft } from '@/lib/workshop';

export function WorkshopConversations({drafts, zh, onBack, onOpen, onDelete, busy, loading, failed, refresh}:{
  drafts:WorkshopDraft[]; zh:boolean; onBack:()=>void; onOpen:(draft:WorkshopDraft)=>void;
  onDelete:(draft:WorkshopDraft)=>void; busy:boolean; loading:boolean; failed:boolean; refresh:()=>void;
}) {
  const [query,setQuery]=useState('');
  const t=(cn:string,en:string)=>zh?cn:en;
  const search=query.trim().toLowerCase();
  const rows=drafts.filter(draft=>!draft.conversationDeleted&&(!search||
    [draft.title,draft.brief,...draft.messages.map(message=>message.text)].some(text=>text.toLowerCase().includes(search))));
  const dateFormat=new Intl.DateTimeFormat(zh?'zh-CN':'en-US',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});

  return <>
    <header className="flex shrink-0 flex-wrap items-center justify-between gap-4">
      <div className="flex min-w-0 items-center gap-2">
        <BackButton label={t('返回创意工坊','Back to Workshop')} onClick={onBack}/>
        <h1 className="text-2xl font-medium tracking-tight">{t('所有对话','All conversations')}</h1>
      </div>
      <div className="relative w-full sm:w-64">
        <SearchIcon aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"/>
        <Input type="search" className="pl-9" aria-label={t('搜索对话','Search conversations')}
          placeholder={t('搜索标题或对话内容…','Search titles or messages…')} value={query} onChange={event=>setQuery(event.target.value)}/>
      </div>
    </header>
    {failed?<Empty><EmptyHeader><EmptyTitle>{t('对话读取失败','Could not load conversations')}</EmptyTitle></EmptyHeader>
      <EmptyContent><Button variant="outline" onClick={refresh}>{t('重新加载','Retry')}</Button></EmptyContent></Empty>
    :rows.length?<ul className="subtle-scrollbar flex min-h-0 min-w-0 flex-col gap-1 overflow-y-auto p-0.5">
      {rows.map(draft=>{
        const last=draft.messages[draft.messages.length-1];
        const preview=last?.sample?.behavior || (last?.clarification||!last?.preview?last?.text:'') || draft.brief;
        const state=workshopRunning(draft)?t('运行中','Running'):draft.stage==='planned'&&!draft.planStale?t('待确认','Awaiting confirmation'):'';
        const kind=draft.optimizationParent?t('优化','Optimization'):t('创建','Creation');
        const KindIcon=draft.optimizationParent?WandSparklesIcon:FilePenLineIcon;
        return <li key={draft.id} className="group relative flex min-w-0 shrink-0 items-center rounded-lg transition-colors hover:bg-muted/70 focus-within:bg-muted/70 motion-reduce:transition-none">
          <button type="button" aria-label={t('打开对话','Open conversation')+' '+draft.title} onClick={()=>onOpen(draft)}
            className="flex w-full min-w-0 cursor-pointer items-center gap-3 rounded-lg py-3 pl-3 pr-12 text-left focus-visible:outline-2 focus-visible:outline-ring">
            <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-card ring-1 ring-inset ring-border/60"><AgentLogo name={draft.agent} size={20}/></span>
            <span className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="flex min-w-0 items-center gap-2">
                <span className="truncate text-sm font-medium leading-5">{draft.title}</span>
                {state&&<span className="shrink-0 text-xs text-muted-foreground">{state}</span>}
              </span>
              <span className="max-w-[min(92%,28rem)] truncate text-sm leading-5 text-muted-foreground">{preview}</span>
            </span>
            <span className="flex shrink-0 items-center gap-3 whitespace-nowrap text-xs text-muted-foreground">
              {draft.conversationCreatedAt ? <time className="tabular-nums" dateTime={new Date(draft.conversationCreatedAt).toISOString()}>
                <span className="sr-only">{t('创建时间','Created')} </span>{dateFormat.format(draft.conversationCreatedAt)}
              </time> : <span>{t('创建时间未知','Creation time unknown')}</span>}
              <Badge variant={draft.optimizationParent?'workshop-optimization':'workshop-creation'}>
                <KindIcon aria-hidden="true"/>{kind}
              </Badge>
            </span>
          </button>
          <div className="absolute right-2 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 motion-reduce:transition-none [@media(hover:none)]:opacity-100">
            <Hint text={busy?t('等当前任务结束后再删除','Wait for the current task to finish'):t('删除对话','Delete conversation')} disabled={busy}>
              <Button variant="ghost" size="icon-sm" disabled={busy} className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                aria-label={t('删除对话','Delete conversation')+' '+draft.title} onClick={()=>onDelete(draft)}><Trash2Icon/></Button>
            </Hint>
          </div>
        </li>;
      })}
    </ul>:<Empty><EmptyHeader><EmptyTitle>{loading?t('正在读取对话…','Loading conversations…'):search?t('没有找到匹配的对话','No matching conversations'):t('还没有工坊对话','No workshop conversations yet')}</EmptyTitle></EmptyHeader></Empty>}
  </>;
}
