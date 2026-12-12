import { Fragment, useEffect, useRef, useState, type ReactNode, type KeyboardEvent } from 'react';
import { BoxIcon, MessageCircleQuestionIcon, ArrowRightIcon, ArrowLeftIcon, ChevronRightIcon, CheckIcon, MessageSquareTextIcon, CircleDashedIcon, BanIcon, GlobeIcon, FilesIcon, CircleXIcon, PencilIcon, TerminalIcon, CopyIcon, FileTextIcon, FolderTreeIcon, LoaderCircleIcon, RefreshCwIcon, ArrowUpIcon, SquareIcon, XIcon } from 'lucide-react';
import { SkillDiffView } from '@/components/skill-diff-view';
import type { SkillDiff } from '@/lib/upstream';
import { workshop, type CreationProposal,type WorkshopModel,type WorkshopExample } from '@/lib/workshop';
import { BackButton } from '@/components/back-button';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { WorkshopExampleCard } from './workshop-example';
import { Card, CardContent, CardTitle } from '@/components/ui/card';
import { FieldLegend, FieldSet } from '@/components/ui/field';
import { Textarea } from '@/components/ui/textarea';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Empty, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { ResizablePanelGroup, ResizablePanel, ResizableHandle } from '@/components/ui/resizable';
import { AgentLogo } from '@/components/agent-logo';
import { Hint } from '@/components/hint';
import { OverflowText } from '@/components/overflow-text';
import { SkillMarkdown, SkillCodeBlock } from '@/components/skill-markdown';

const MIN_SPLIT_WIDTH = 840;
const MIN_DOCKED_DIRECTORY_WIDTH = 700;

export type WorkbenchWorkspace = { file: string; filesOpen: boolean };
export type WorkshopQuestion = { token: string; questions: { id:string; question:string; isOther?:boolean; options?:{label:string;description:string}[] }[] };
type WorkshopTool = {id:string;label?:string;path?:string;url?:string;command?:string;status:string;output?:string};
type WorkshopChange = {path:string;kind:'added'|'modified'|'removed'};
export type WorkbenchMessage = { actualModel?:WorkshopModel;modelChange?:{from:WorkshopModel|null;to:WorkshopModel|null}; id: string; revisionTrial?:boolean;revisionComparison?:{original:WorkshopExample;revised:WorkshopExample};evaluationIssue?:{title:string;evidence:string}; role: 'user' | 'assistant'; text: string; skill?:'creator'|'evaluator'|'optimizer';agent?:'codex'|'pi'|'claude-code'|'sarvam-code';skillVersion?:string; files?: string[]; updates?: string[]; choices?: string[]; question?:string; plan?:boolean; preview?:boolean; clarification?:boolean; sample?:CreationProposal; creating?:boolean; created?:boolean; creationTrial?:boolean; evaluationPreparation?:boolean; runId?:string; startedAt?:number; finishedAt?:number; failed?:boolean; tools?:WorkshopTool[]; changes?:WorkshopChange[] };
export type WorkbenchFile = { path: string; readable?: boolean };
type TreeNode = { name: string; path: string; file?: WorkbenchFile; children: TreeNode[] };

function treeFor(files: WorkbenchFile[]) {
  const root: TreeNode = { name: '', path: '', children: [] };
  for (const file of files) {
    let node = root;
    const parts = file.path.split('/');
    parts.forEach((name, index) => {
      let child = node.children.find(item => item.name === name);
      if (!child) {
        child = { name, path: parts.slice(0, index + 1).join('/'), children: [] };
        node.children.push(child);
      }
      node = child;
    });
    node.file = file;
  }
  function compact(nodes: TreeNode[]): TreeNode[] {
    return nodes.map(node => {
      let current = node;
      let name = node.name;
      while (!current.file && current.children.length === 1 && !current.children[0].file) {
        current = current.children[0];
        name += ` / ${current.name}`;
      }
      return { ...current, name, children: compact(current.children) };
    }).sort((a, b) => Number(!!a.file) - Number(!!b.file) || a.name.localeCompare(b.name));
  }
  return compact(root.children);
}

function FileTree({ nodes, selected, onFile, collapsed, onToggle, depth = 0 }: {
  nodes: TreeNode[]; selected: string; onFile: (file: string) => void;
  collapsed: Record<string, boolean>; onToggle: (path: string) => void; depth?: number;
}) {
  return <ul className="flex min-w-0 flex-col gap-0.5">
    {nodes.map(node => <li key={node.path} className="min-w-0">
      {node.file ? <Button variant="navigation" title={node.path}
        aria-current={node.path === selected ? 'page' : undefined}
        style={{ paddingInlineStart: 8 + depth * 12 }}
        onClick={() => onFile(node.path)}>
        <FileTextIcon aria-hidden="true" /><span className="truncate font-normal">{node.name}</span>
      </Button> : <Collapsible open={!collapsed[node.path]} onOpenChange={() => onToggle(node.path)}>
        <CollapsibleTrigger asChild>
          <Button variant="navigation" className="group/folder" title={node.path}
            style={{ paddingInlineStart: 8 + depth * 12 }}>
            <ChevronRightIcon aria-hidden="true" className="transition-transform group-data-[state=open]/folder:rotate-90 motion-reduce:transition-none" />
            <span className="truncate font-normal">{node.name}</span>
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <FileTree nodes={node.children} selected={selected} onFile={onFile} collapsed={collapsed} onToggle={onToggle} depth={depth + 1} />
        </CollapsibleContent>
      </Collapsible>}
    </li>)}
  </ul>;
}

type WorkshopAction = {label:string; onSelect:()=>void; disabled?:boolean; dismiss?:boolean};

function ActionReminder({title, actions, children, note, zh}: {
  title:string; actions?:WorkshopAction[]; children?:ReactNode; note?:string; zh:boolean;
}) {
  const [open,setOpen]=useState(false);
  const toggleLabel=open?(zh?'关闭问题':'Dismiss question'):(zh?'重新打开问题':'Reopen question');
  return <Collapsible open={open} onOpenChange={setOpen}
    className="workshop-action-reminder min-w-0 max-w-full" aria-label={title}>
    <div className="flex items-center justify-between gap-2">
      {open&&<span className="inline-flex items-center gap-2 text-xs text-muted-foreground">
        <MessageCircleQuestionIcon aria-hidden="true" className="size-4"/>{zh?'问题':'Question'}
      </span>}
      <CollapsibleTrigger asChild>
        <Button variant="plain" size={open?'icon-xs':'xs'} className="min-w-0 text-muted-foreground hover:bg-muted hover:text-foreground"
          aria-label={open?toggleLabel:toggleLabel+' · '+title} title={toggleLabel}>
          {open?<XIcon/>:<><MessageCircleQuestionIcon/><span className="truncate">{title}</span><ChevronRightIcon/></>}
        </Button>
      </CollapsibleTrigger>
    </div>
    <CollapsibleContent forceMount className="mt-2 min-w-0 overflow-y-auto data-[state=closed]:hidden">
      {actions&&<>
        <p className="mb-2 px-1 text-sm font-medium">{title}</p>
        <div className="grid gap-0.5">{actions.map((action,index)=>
          <Button key={action.label} variant="navigation" className="workshop-question-option" disabled={action.disabled}
            onClick={()=>{if(action.dismiss)setOpen(false);action.onSelect();}}>
            <span aria-hidden="true" className="workshop-choice-number">{index+1}</span>
            <span className="min-w-0 flex-1 whitespace-normal text-start">{action.label}</span>
            <ArrowRightIcon aria-hidden="true" className="workshop-choice-arrow"/>
          </Button>)}</div>
        {note&&<p className="mt-2 px-1 text-xs text-muted-foreground">{note}</p>}
      </>}
      {children}
    </CollapsibleContent>
  </Collapsible>;
}

function QuestionPanel({question,onAnswer,zh}: {question:WorkshopQuestion;onAnswer:(answers:Record<string,string>)=>Promise<void>;zh:boolean}) {
  const [answers,setAnswers]=useState<Record<string,{value:string; custom?:boolean}>>({});
  const [sending,setSending]=useState(false);
  const [error,setError]=useState('');
  const submit = <Button type="submit" size="sm" className="ml-auto"
    disabled={sending||question.questions.some(item=>!answers[item.id]?.value.trim())}>
    {sending?(zh?'正在提交…':'Submitting…'):(zh?'发送':'Send')}
  </Button>;
  return <form className="flex flex-col gap-2 p-1" aria-label={zh?'问题':'Questions'} onSubmit={async event=>{
      event.preventDefault();
      setSending(true);
      setError('');
      try { await onAnswer(Object.fromEntries(Object.entries(answers).map(([id, answer])=>[id,answer.value]))); }
      catch(reason){setError(String(reason));setSending(false);}
    }}>
      {question.questions.map((item, index)=>{
        const selected=answers[item.id];
        const hasCustomAnswer=item.isOther||!item.options?.length;
        const last=index===question.questions.length-1;
        return <FieldSet key={item.id} className="gap-1" disabled={sending}>
          <FieldLegend variant="label" className="mb-1 max-w-full [overflow-wrap:anywhere]">{item.question}</FieldLegend>
          {item.options?.map((option,optionIndex)=><label key={option.label} className="workshop-question-option flex cursor-pointer items-baseline rounded-md text-sm hover:bg-muted focus-within:ring-1 focus-within:ring-ring has-checked:bg-muted">
            <input className="sr-only" type="radio" name={item.id} checked={!selected?.custom&&selected?.value===option.label} onChange={()=>setAnswers(previous=>({...previous,[item.id]:{value:option.label}}))}/>
            <span aria-hidden="true" className="workshop-choice-number">{optionIndex+1}</span>
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{option.label}
              {option.description&&<span className="block text-xs leading-relaxed text-muted-foreground">{option.description}</span>}
            </span>
            {selected?.value===option.label&&!selected.custom&&<CheckIcon aria-hidden="true" className="size-3.5"/>}
          </label>)}
          {(hasCustomAnswer||last)&&<div className="flex min-w-0 items-end gap-2">
            {hasCustomAnswer&&<div className="flex min-w-0 flex-1 items-center gap-1.5">
              <PencilIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground"/>
              <Textarea variant="plain" autoComplete="off" aria-label={zh?`自行撰写回复 · ${item.question}`:`Write an answer · ${item.question}`}
                placeholder={item.options?.length?(zh?'或写下你的回答':'Or write your own answer'):(zh?'写下你的回答':'Write your answer')} maxLength={2000} rows={1}
                className="min-h-7 max-h-20 resize-none bg-transparent px-1 py-1"
                value={selected?.custom?selected.value:''}
                onChange={event=>setAnswers(previous=>({...previous,[item.id]:{value:event.target.value,custom:true}}))}/>
            </div>}
            {last&&submit}
          </div>}
        </FieldSet>;
      })}
      {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
    </form>;
}

function WorkshopElapsed({startedAt, finishedAt, zh}: {startedAt:number;finishedAt?:number;zh:boolean}) {
  const [now,setNow]=useState(Date.now);
  useEffect(()=>{
    if(finishedAt!==undefined)return;
    const timer=window.setInterval(()=>setNow(Date.now()),1000);
    return ()=>window.clearInterval(timer);
  },[finishedAt]);
  const elapsed=Math.max(0,Math.floor(((finishedAt??now)-startedAt)/1000));
  const minutes=Math.floor(elapsed/60);
  const seconds=elapsed%60;
  const duration=zh?(minutes?`${minutes} 分钟 ${seconds} 秒`:`${seconds} 秒`)
    :(minutes?`${minutes}m ${seconds}s`:`${seconds}s`);
  return <span className="tabular-nums">
    {zh?`${finishedAt===undefined?'已处理':'用时'} ${duration}`:`${finishedAt===undefined?'Processing for':'Elapsed'} ${duration}`}
  </span>;
}

function executionDisplay(tool:WorkshopTool, zh:boolean, agent:string) {
  const command = tool.label ?? '';
  const wrapped = /^(?:\S*\/)?(?:zsh|bash|sh) -[a-z]*c (['"])([\s\S]*)\1$/.exec(command);
  const read = /^cat ([\w./-]+)$/.exec(wrapped?.[2] ?? command);
  if (read || command.toLowerCase()==='read') {
    const path = tool.path ?? read?.[1];
    if (!path) return { label: zh ? '读取文件' : 'Read file', detail: zh ? '未记录路径' : 'Path unavailable', Icon: FileTextIcon };
    const label = path === 'CREATION.md' ? (zh ? '读取创建需求' : 'Read creation request')
      : path === '.skills-space/INSTRUCTIONS.md' ? (zh ? '读取技能说明' : 'Read skill instructions')
      : (zh ? '读取文件' : 'Read file');
    return { label, detail: path, Icon: FileTextIcon };
  }
  if (command === 'read_web') return { label: zh ? '读取网页' : 'Read webpage', detail: tool.url, Icon: GlobeIcon };
  if (command === 'File changes') return { label: zh ? '更改文件' : 'Change files', Icon: FilesIcon };
  const script=tool.command || wrapped?.[2] || ((agent==='codex'||agent==='sarvam-code') && command);
  if (script) {
    const needsPreview=/[\r\n]/.test(script) || script.length>96;
    const detail=needsPreview ? script.trimStart().split(/[\r\n]/,1)[0].slice(0,96).trimEnd()+'…' : script;
    return {label:zh?'运行命令':'Run command', detail, fullCommand:needsPreview?(tool.command||command):undefined, Icon:TerminalIcon};
  }
  return { label: command || (zh ? '调用工具' : 'Tool call'), Icon: TerminalIcon };
}

function WorkshopExecution({tool, finished, zh, agent}: {tool:WorkshopTool;finished:boolean;zh:boolean;agent:string}) {
  const {label, detail, fullCommand, Icon} = executionDisplay(tool, zh, agent);
  const state = tool.status === 'completed' || tool.status === 'failed' || tool.status === 'declined'
    ? tool.status : finished ? 'incomplete' : 'running';
  const { Icon: StatusIcon, label: status } = {
    completed: { Icon: CheckIcon, label: zh?'已完成':'Completed' },
    failed: { Icon: CircleXIcon, label: zh?'失败':'Failed' },
    declined: { Icon: BanIcon, label: zh?'已拒绝':'Declined' },
    running: { Icon: LoaderCircleIcon, label: zh?'正在执行':'Running' },
    incomplete: { Icon: CircleDashedIcon, label: zh?'未完成':'Incomplete' },
  }[state];
  const row = <>
    <Icon aria-hidden="true" className="size-3.5 shrink-0"/>
    <span className={detail?"max-w-[50%] shrink-0 truncate":"min-w-0 truncate"}>{label}</span>
    {detail&&<span title={detail} className="workshop-step-target min-w-0 truncate font-mono text-xs text-muted-foreground">{detail}</span>}
    <span title={status} data-workshop-status={state} className="ml-auto inline-flex shrink-0 items-center gap-1">
      <StatusIcon aria-hidden="true" className={'size-3.5 '+(state==='running'?'animate-spin motion-reduce:animate-none':'')}/>
      <span className={state==='completed'||state==='running'?'sr-only':undefined}>{status}</span>
    </span>
  </>;
  if (!tool.output && !fullCommand) return <div className="workshop-step">{row}</div>;
  return <Collapsible>
    <CollapsibleTrigger asChild><Button variant="navigation" size="sm" className="workshop-step">{row}</Button></CollapsibleTrigger>
    <CollapsibleContent className="workshop-step-detail">
      {fullCommand&&<SkillCodeBlock code={fullCommand} title={zh?'完整命令':'Full command'} zh={zh} wrap/>}
      {tool.output&&<SkillCodeBlock code={tool.output} title={fullCommand?(zh?'输出':'Output'):undefined} zh={zh} wrap/>}
    </CollapsibleContent>
  </Collapsible>;
}

function WorkshopSteps({tools,updates,assessment=false,working,finished,statusText,agent,zh,onOpenExternal}:{
  tools:WorkshopTool[];updates:string[];assessment?:boolean;working:boolean;finished:boolean;
  statusText:string;agent:string;zh:boolean;onOpenExternal:(url:string)=>void;
}) {
  const t=(cn:string,en:string)=>zh?cn:en;
  const [open,setOpen]=useState(false);
  const steps=tools.length+updates.length;
  if(!steps)return null;
  const lastTool=tools[tools.length-1];
  const stepSummary=!open&&lastTool?executionDisplay(lastTool,zh,agent).label:undefined;
  return <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger asChild><Button variant="plain" size="xs" className="workshop-activity-toggle group min-w-0 justify-start text-muted-foreground">
        <ChevronRightIcon aria-hidden="true" className="motion-safe:transition-transform group-data-[state=open]:rotate-90"/>
        {working&&<LoaderCircleIcon data-workshop-status="running" aria-hidden="true" className="size-3.5 animate-spin motion-reduce:animate-none"/>}
        <span className="font-medium text-foreground">{assessment?t('评估步骤','Evaluation steps')+' · '+steps:t(`${steps} 个步骤`,`${steps} ${steps===1?'step':'steps'}`)}</span>
        {tools.some(tool=>tool.status==='failed')&&<span data-workshop-status="failed">{t('有步骤失败','Failed step')}</span>}
        {tools.some(tool=>tool.status==='declined')&&<span data-workshop-status="declined">{t('有步骤被拒绝','Declined step')}</span>}
        {!assessment&&(working||stepSummary)&&<span role={working?'status':undefined} className="min-w-0 truncate font-normal">· {working?statusText:stepSummary}</span>}
      </Button></CollapsibleTrigger>
    <CollapsibleContent className="workshop-activity-log">
      {tools.map(tool=><WorkshopExecution key={tool.id} tool={tool} agent={agent} finished={finished} zh={zh}/>)}
      {updates.map(note=><div key={note} className="flex min-w-0 items-start gap-2 px-2 py-1">
        <MessageSquareTextIcon aria-hidden="true" className="mt-1 size-3.5 shrink-0"/>
        <SkillMarkdown conversation content={note} zh={zh} onOpenExternal={onOpenExternal}/>
      </div>)}
    </CollapsibleContent>
  </Collapsible>;
}

function ProposalContent({sample,zh,onOpenExternal}:{sample:CreationProposal;zh:boolean;onOpenExternal:(url:string)=>void}) {
  return <div className="flex min-w-0 flex-col gap-3">
    <SkillMarkdown conversation content={sample.behavior} zh={zh} onOpenExternal={onOpenExternal}/>
    {sample.input && sample.output && <WorkshopExampleCard label={zh?'技能使用示例':'Skill usage example'} inputLabel={zh?'示例输入':'Example input'}
      input={<SkillMarkdown conversation content={sample.input} zh={zh} allowRemoteImages={false} onOpenExternal={onOpenExternal}/>}
      answerLabel={zh?'示例回答':'Example answer'}
      answer={<SkillMarkdown conversation content={sample.output} zh={zh} onOpenExternal={onOpenExternal}/>}/>}
  </div>;
}

export function WorkshopWorkbench({ renderPastComparison, renderEvaluation, id, agent, agentName, messages, files, workspace, onWorkspace, content, fileLoading = false, fileError = false, onFileRetry, onRefreshFiles, refreshing = false, notice, input, onInput, onSend, onStop, onConfirm, confirmLabel, evaluationActions, creationActions, revisionActions, revisionContent, composerReplacement, onReviewPlan, promptEditor, composerFiles, attachButton, modelPicker, hasPromptContent, sendDisabled = false, onInputKeyDown, running = false, activity, question, onAnswer, disabled = false, onCopy, onOpenExternal, zh, scrolls }: {
  id: string; agent: string; agentName?: string; messages: WorkbenchMessage[]; files: WorkbenchFile[]; workspace: WorkbenchWorkspace;
  onWorkspace: (value: Partial<WorkbenchWorkspace>) => void; content: string; fileLoading?: boolean; fileError?: boolean; onFileRetry?: () => void; onRefreshFiles: () => void; refreshing?: boolean; notice?: ReactNode; input: string;
  renderPastComparison?:(message:WorkbenchMessage)=>ReactNode;renderEvaluation?:(message:WorkbenchMessage)=>ReactNode; evaluationActions?:WorkshopAction[]; creationActions?:WorkshopAction[]; sendDisabled?:boolean; hasPromptContent?:boolean; promptEditor?: ReactNode; composerFiles?:ReactNode; attachButton?:ReactNode; modelPicker?:ReactNode; revisionActions?:WorkshopAction[]; revisionContent?:ReactNode; composerReplacement?: ReactNode; onReviewPlan?: () => void; confirmLabel?: string; onInputKeyDown?:(event:KeyboardEvent<HTMLElement>)=>boolean;
  onInput: (text: string) => void; onSend: () => void; onStop: () => void; onConfirm?: () => void; running?: boolean;
  question?:WorkshopQuestion; onAnswer?:(answers:Record<string,string>)=>Promise<void>;
  activity?: string; disabled?: boolean; onCopy: (content: string) => void; onOpenExternal: (url: string) => void; zh: boolean;
  scrolls: Record<string, number>;
}) {
  const t = (cn: string, en: string) => zh ? cn : en;
  const conversation = useRef<HTMLDivElement>(null), fileBody = useRef<HTMLDivElement>(null);
  const workbench = useRef<HTMLDivElement>(null);
  const returnToConversation = useRef<HTMLButtonElement>(null);
  const [compact, setCompact] = useState(false);
  const [wideFilePanel, setWideFilePanel] = useState(false);
  const [directoryOpen, setDirectoryOpen] = useState(false);
  const split = workspace.filesOpen && !compact;
  const fullPreview = workspace.filesOpen && compact;
  const dockDirectory = split && wideFilePanel;

  useEffect(() => {
    const pane = workbench.current;
    if (!pane) return;
    setCompact(pane.clientWidth < MIN_SPLIT_WIDTH);
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setCompact(entry.contentRect.width < MIN_SPLIT_WIDTH);
    });
    observer.observe(pane);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (fullPreview) returnToConversation.current?.focus();
  }, [fullPreview]);
  useEffect(() => {
    setDirectoryOpen(false);
  }, [id, workspace.filesOpen, dockDirectory, fullPreview]);

  const nearBottom = useRef(true), lastMessage = messages[messages.length - 1];
  const activeReply=running&&lastMessage?.role==='assistant'&&!lastMessage.finishedAt?lastMessage:undefined;
  // Native questions can split one run across several assistant replies.
  const runStarts=new Map<string,number>();
  for(const message of messages){
    if(message.role==='assistant' && !message.evaluationPreparation && message.runId && message.startedAt!==undefined && !runStarts.has(message.runId))
      runStarts.set(message.runId,message.startedAt);
  }
  const statusText=activity || (activeReply?.creating?t('正在创建技能…','Creating the skill…')
    :activeReply?.creationTrial?t('正在试用技能…','Trying the skill…'):t('正在回复…','Replying…'));
  const status=running&&!question?<div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
    <LoaderCircleIcon aria-hidden="true" data-workshop-status="running" className="size-3.5 animate-spin motion-reduce:animate-none"/>{statusText}
  </div>:null;
  const [diff,setDiff]=useState<{draftId:string;runId:string;files:WorkshopChange[];data?:SkillDiff;error?:string}>();
  const shownDiff=workspace.filesOpen&&diff?.draftId===id?diff:undefined;
  const [diffCache,setDiffCache]=useState<Record<string,SkillDiff>>({});
  const previousQuestion=useRef(question?.token);
  useEffect(()=>{
    if(previousQuestion.current&&!question)document.getElementById('workshop-message')?.focus();
    previousQuestion.current=question?.token;
  },[question]);
  const progressText=(update:string)=>update.replace(/<!-- skills-space:(?:plan-ready|scope-change) -->/g,'').trim();
  const currentPlan=[...messages].reverse().find(message=>message.plan);

  const [diffFile,setDiffFile]=useState('');
  const fileScrollKey = shownDiff ? `${id}:diff:${shownDiff.runId}:${diffFile}` : `${id}:${workspace.file}`;
  const previewLoading = shownDiff ? !shownDiff.data && !shownDiff.error : fileLoading;
  async function showChanges(message:WorkbenchMessage) {
    if(!message.runId||!message.changes?.length)return;
    const view={draftId:id,runId:message.runId,files:message.changes,data:diffCache[message.runId]};
    setDirectoryOpen(false);
    setDiffFile(message.changes[0].path);
    setDiff(view);
    onWorkspace({filesOpen:true});
    if(view.data)return;
    try {
      const data=await workshop<SkillDiff>('diff',{id,runId:message.runId});
      setDiffCache(previous=>({...previous,[view.runId]:data}));
      setDiff(current=>current===view?{...view,data}:current);
    } catch(reason){setDiff(current=>current===view?{...view,error:String(reason)}:current);}
  }
  const [closedFolders, setClosedFolders] = useState<Record<string, Record<string, boolean>>>({});
  const nodes = treeFor(files);
  const collapsed = closedFolders[id] ?? {};
  function selectFile(file: string) {
    setDirectoryOpen(false);
    setDiff(undefined);
    setClosedFolders(previous => ({ ...previous, [id]: Object.fromEntries(Object.entries(previous[id] ?? {}).filter(([path]) => !file.startsWith(`${path}/`))) }));
    onWorkspace({ file, filesOpen: true });
  }
  useEffect(() => {
    const pane = conversation.current;
    if (pane) {
      pane.scrollTop = scrolls[`${id}:chat`] ?? pane.scrollHeight;
      nearBottom.current = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 80;
    }
  }, [id, scrolls]);
  useEffect(() => {
    const pane = conversation.current;
    if (pane && nearBottom.current) pane.scrollTop = pane.scrollHeight;
  }, [lastMessage?.id, lastMessage?.text, lastMessage?.tools?.length, lastMessage?.updates?.length, question?.token, running]);
  useEffect(() => {
    if (fileBody.current && !previewLoading) fileBody.current.scrollTop = scrolls[fileScrollKey] ?? 0;
  }, [fileScrollKey, workspace.filesOpen, fullPreview, previewLoading, content, scrolls]);
  const canSend=(hasPromptContent??(!!composerFiles||!!input.split('\uFFFC').join('').trim()))&&(!input.startsWith('/')||!!promptEditor)&&!disabled&&!running&&!sendDisabled;
  const selectedFile = files.find(file => file.path === workspace.file);

  let reminder:ReactNode;
  if (question && onAnswer) {
    reminder=<ActionReminder key={id+question.token} title={t('需要你补充信息','Your input is needed')} zh={zh}>
      <QuestionPanel question={question} onAnswer={onAnswer} zh={zh}/>
    </ActionReminder>;
  } else if (!running && evaluationActions?.length) {
    reminder=<ActionReminder key={id+'evaluation'+lastMessage?.id} title={t('评估完成，接下来想做什么？','Evaluation complete. What would you like to do next?')} zh={zh} actions={evaluationActions}/>;
  } else if (!running && onConfirm) {
    const title=currentPlan?.skill==='optimizer'?t('生成修改版？当前仍使用原版','Generate a revision? The original stays in use.'):currentPlan?.sample?t('按这个方案创建技能吗？','Create the skill as proposed?'):t('按这个方案继续吗？','Proceed with this plan?');
    const actions:WorkshopAction[]=[
      {label:confirmLabel??t('按方案构建','Build this plan'), onSelect:onConfirm, disabled:disabled||sendDisabled||!!input.trim()||!!composerFiles},
      {label:t('需要调整，继续讨论','Make changes in the conversation'), dismiss:true, disabled,
        onSelect:()=>document.getElementById('workshop-message')?.focus()},
    ];
    if(onReviewPlan) actions.push({label:t('查看完整方案','View full plan'),onSelect:()=>{setDiff(undefined);onReviewPlan();}});
    reminder=<ActionReminder key={id+'confirm'+(currentPlan?.id??'')} title={title} zh={zh} actions={actions}
      note={input.trim()||composerFiles?t('先发送输入框里的修改意见，再确认。','Send your edits before confirming.'):undefined}/>;
  } else if (!running && revisionActions?.length) {
    reminder=<ActionReminder key={id+'review'+(lastMessage?.id??'')} title={revisionActions.length>1?t('修改版待决定 · 当前仍使用原版','Review revision · Original still in use'):t('本次优化 · 当前仍使用原版','Optimization · Original still in use')} zh={zh}
      actions={revisionActions}/>;
  } else if (!running && creationActions) {
    reminder=<ActionReminder key={id+'created'+(lastMessage?.id??'')} title={t('技能已创建，接下来想做什么？','Your skill is ready. What would you like to do next?')} zh={zh} actions={creationActions}/>;
  }

  const closeFiles = () => onWorkspace({filesOpen:false});
  const closeFilesButton = <Hint text={t('关闭文件区', 'Close files')}>
    <Button variant="ghost" size="icon-sm" aria-label={t('关闭文件区', 'Close files')} onClick={closeFiles}><XIcon /></Button>
  </Hint>;
  const latestChange = [...messages].reverse().find(message => !message.created && !!message.runId && !!message.changes?.length);
  const directoryTitle = shownDiff ? t('更改的文件', 'Changed files') : t('文件目录', 'File tree');
  const directory =
    <nav className={dockDirectory ? "flex h-full min-h-0 min-w-0 flex-col bg-muted/30" : "flex min-h-0 min-w-0 flex-col"} aria-label={t('工作区文件', 'Workspace files')}>
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 px-3">
        <CardTitle role="heading" aria-level={2} className="flex min-w-0 items-center gap-2"><FolderTreeIcon aria-hidden="true" className="size-4 shrink-0"/><span className="truncate">{directoryTitle}</span></CardTitle>
        <div className="flex shrink-0 items-center gap-1">
          {!shownDiff&&<Hint text={t('刷新文件', 'Refresh files')}>
            <Button variant="ghost" size="icon-sm" aria-label={t('刷新文件', 'Refresh files')} disabled={refreshing} onClick={onRefreshFiles}><RefreshCwIcon className={refreshing ? 'animate-spin motion-reduce:animate-none' : undefined} /></Button>
          </Hint>}
          {dockDirectory && closeFilesButton}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-1.5 pb-4">
        {shownDiff?<ul className="flex flex-col gap-1">{shownDiff.files.map(file=>{
          const patch=shownDiff.data?.files.find(item=>item.path===file.path)?.diff;
          const hunk=patch?.split('\n');
          const firstHunk=hunk?.findIndex(line=>line.startsWith('@@ '))??-1;
          const lines=firstHunk<0?hunk:hunk?.slice(firstHunk+1);
          return <li key={file.path} className="min-w-0"><Button variant="navigation" size="sm" className="min-w-0 gap-2" aria-current={diffFile===file.path?'page':undefined} onClick={()=>{setDiffFile(file.path);setDirectoryOpen(false);}}>
            <OverflowText text={file.path} className="min-w-0 flex-1 truncate text-start"/>
            <span className="shrink-0 text-xs tabular-nums">{lines&&patch?`+${lines.filter(line=>line.startsWith('+')).length} −${lines.filter(line=>line.startsWith('-')).length}`:
              file.kind==='added'?t('新增','Added'):file.kind==='removed'?t('删除','Removed'):t('修改','Modified')}</span>
          </Button></li>;
        })}</ul>:nodes.length ? <FileTree nodes={nodes} selected={workspace.file} onFile={selectFile} collapsed={collapsed}
          onToggle={path => setClosedFolders(previous => ({ ...previous, [id]: { ...previous[id], [path]: !previous[id]?.[path] } }))} /> : <p className="px-2 py-3 text-sm text-muted-foreground">{t('尚无文件', 'No files yet')}</p>}
      </div>
      {(shownDiff || latestChange) && <div className="shrink-0 px-1.5 pb-2">
        {shownDiff ? <Button variant="ghost" size="sm" className="max-w-full" onClick={()=>setDiff(undefined)}>
          <ArrowLeftIcon data-icon="inline-start"/>{t('返回文件目录','Back to files')}
        </Button> : latestChange && <Button variant="ghost" size="sm" className="max-w-full" onClick={()=>void showChanges(latestChange)}>
          <FilesIcon data-icon="inline-start"/>{t('查看最近一次变更','View latest changes')}
        </Button>}
      </div>}
    </nav>;
  const fileArea = workspace.filesOpen && <Card id="workshop-files-panel" variant="plain" className="h-full min-w-0 gap-0 overflow-hidden py-0">
    <section className="h-full min-w-0" aria-label={t('文件区', 'Files')}>
      <ResizablePanelGroup orientation="horizontal" aria-label={t('文件预览区', 'File preview area')}>
        <ResizablePanel id="workshop-file-preview" defaultSize={dockDirectory ? '66%' : '100%'} minSize={dockDirectory ? '440px' : '100%'}>
          <div className="flex h-full min-h-0 min-w-0 flex-col">
            <div className="flex h-12 shrink-0 items-center justify-between gap-2 px-5">
              <div className="flex min-w-0 items-center gap-2 text-sm">
                {fullPreview && <BackButton ref={returnToConversation} label={t('返回对话', 'Back to conversation')} showLabel
                  className="shrink-0" onClick={closeFiles} />}
                <FileTextIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                <OverflowText text={shownDiff?t('本轮变更','Turn changes'):workspace.file || t('文件', 'File')} displayText={shownDiff?t('本轮变更','Turn changes'):workspace.file.split('/').pop() || t('文件', 'File')} className="min-w-0 truncate font-medium" />
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {!dockDirectory && <Popover open={directoryOpen} onOpenChange={setDirectoryOpen}>
                  <PopoverTrigger asChild>
                    <Button variant="ghost" size="sm"><FolderTreeIcon data-icon="inline-start" aria-hidden="true"/>{directoryTitle}</Button>
                  </PopoverTrigger>
                  <PopoverContent align="end" className="w-80 gap-1" aria-label={directoryTitle}>
                    {directory}
                  </PopoverContent>
                </Popover>}
                {!shownDiff && selectedFile && !fileLoading && !fileError && content ? <Hint text={t('复制当前文件', 'Copy current file')}>
                  <Button variant="ghost" size="icon-sm" aria-label={t('复制当前文件', 'Copy current file')} onClick={() => onCopy(content)}><CopyIcon /></Button>
                </Hint> : null}
                {split && !dockDirectory && closeFilesButton}
              </div>
            </div>
            <div ref={fileBody} tabIndex={0} className="subtle-scrollbar min-h-0 min-w-0 flex-1 overflow-auto px-5 pb-8 pt-3" aria-label={t('文件内容', 'File content')}
              onScroll={event => { if (!previewLoading) scrolls[fileScrollKey] = event.currentTarget.scrollTop; }}>
              {shownDiff ? shownDiff.error ? <div className="flex flex-col items-start gap-2"><p role="alert" className="text-sm text-destructive">{t('无法读取本轮变更。','Could not read this turn’s changes.')}</p><Button variant="outline" size="sm" onClick={()=>{const message=messages.find(item=>item.runId===shownDiff.runId&&item.changes?.length);if(message)void showChanges(message);}}>{t('重试','Retry')}</Button></div>
                : <SkillDiffView data={shownDiff.data?{...shownDiff.data,files:shownDiff.data.files.filter(file=>file.path===diffFile)}:null} loading={!shownDiff.data} zh={zh}/>
                : fileLoading ? <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><LoaderCircleIcon className="size-4 animate-spin motion-reduce:animate-none" />{t('加载中…', 'Loading…')}</div>
                : fileError ? <Empty><EmptyHeader><EmptyTitle>{t('文件读取失败', 'Could not read this file')}</EmptyTitle></EmptyHeader>{onFileRetry ? <Button variant="outline" onClick={onFileRetry}>{t('重新读取', 'Read again')}</Button> : null}</Empty>
                : selectedFile?.readable === false ? <Empty><EmptyHeader><EmptyTitle>{t('此文件无法预览', 'Preview is unavailable for this file')}</EmptyTitle></EmptyHeader></Empty>
                : selectedFile ? (/\.md$/i.test(selectedFile.path) ? <SkillMarkdown content={content} zh={zh} onOpenExternal={onOpenExternal} /> : <SkillCodeBlock code={content} language={selectedFile.path.split('.').pop()} zh={zh} wrap />)
                : <Empty><EmptyHeader><EmptyTitle>{files.length ? t('选择文件', 'Select a file') : t('尚无文件', 'No files yet')}</EmptyTitle></EmptyHeader></Empty>}
            </div>
          </div>
        </ResizablePanel>
        {dockDirectory && <>
          <ResizableHandle variant="quiet" aria-label={t('调整预览与目录比例', 'Resize preview and file tree')} />
          <ResizablePanel id="workshop-file-tree" defaultSize="34%" minSize="216px">{directory}</ResizablePanel>
        </>}
      </ResizablePanelGroup>
    </section>
  </Card>;

  return <div ref={workbench} className="relative min-h-0 min-w-0 flex-1 overflow-hidden" aria-label={t('技能创作工作台', 'Skill workbench')}>
    <ResizablePanelGroup orientation="horizontal" aria-label={t('工作台分栏', 'Workbench panels')}>
      <ResizablePanel id="workshop-chat-panel" defaultSize={split ? '40%' : '100%'} minSize={split ? '40%' : '100%'}>
        <section inert={fullPreview} className="mx-auto flex h-full w-full max-w-3xl min-w-0 flex-col px-3 pb-1 sm:px-6" aria-label={t('创作对话', 'Conversation')}>
          <div ref={conversation} aria-label={t('对话记录', 'Messages')} tabIndex={0}
            className="workshop-transcript no-scrollbar flex min-h-0 flex-1 flex-col gap-8 overflow-y-auto pb-5 pt-6"
            onScroll={event => {
              const pane = event.currentTarget;
              scrolls[`${id}:chat`] = pane.scrollTop;
              nearBottom.current = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 80;
            }}>
            {messages.map(message => {
              const startedAt=message.evaluationPreparation?message.startedAt:(message.runId?runStarts.get(message.runId):message.startedAt);
              const elapsed=startedAt!==undefined&&(message===activeReply||message.finishedAt!==undefined)
                ? <WorkshopElapsed startedAt={startedAt} finishedAt={message.finishedAt} zh={zh}/>
                : null;
              const speakerName=message.agent?{codex:'Codex',pi:'Pi','claude-code':'Claude Code','sarvam-code':'Sarvam Code'}[message.agent]:agentName||agent;
              const updates=[...new Set(message.updates?.map(progressText).filter(note=>note && note!==message.text.trim()))];
              const working=message===activeReply&&!question;
              const preparation=!!message.evaluationPreparation;
              const assessment=message.role==='assistant'&&message.skill==='evaluator'&&!message.creationTrial&&!preparation;
              const evaluation=message.revisionTrial?renderPastComparison?.(message):assessment?renderEvaluation?.(message):null;
              const tools=message.tools??[];
              const steps=tools.length+updates.length;
              const copyText=message.sample?.output ?? message.text;
              const copyAnswer=!preparation && !assessment && copyText && !working && (!message.preview||message.sample||message.clarification) &&
                <Hint text={t('复制回答','Copy answer')}><Button variant="ghost" size="icon-xs" className="workshop-copy" aria-label={t('复制回答','Copy answer')} onClick={()=>onCopy(copyText)}><CopyIcon/></Button></Hint>;
              const change=message.modelChange;
              const changeName=(model:WorkshopModel|null)=>!model?t('默认','Default')
                :change?.from?.label===change?.to?.label ? [model.provider,model.id].filter(Boolean).join(' / ') : model.label;
              return message.role === 'user' ? <Fragment key={message.id}>
                {message.modelChange&&<div role="note" className="flex min-w-0 items-center gap-3 text-xs text-muted-foreground">
                  <span className="h-px flex-1 bg-border/60"/><BoxIcon className="size-3.5 shrink-0" aria-hidden="true"/>
                  <span className="max-w-[75%] text-center [overflow-wrap:anywhere]">{t(
                    '模型已从 '+changeName(message.modelChange.from)+' 更改为 '+changeName(message.modelChange.to)+'。',
                    'Model changed from '+changeName(message.modelChange.from)+' to '+changeName(message.modelChange.to)+'.')}</span>
                  <span className="h-px flex-1 bg-border/60"/>
                </div>}
                <div className="min-w-0 max-w-[85%] self-end rounded-xl bg-muted/60 px-3.5 py-2 [overflow-wrap:anywhere]">
              {message.question&&<p className="mb-1.5 border-l-2 border-border pl-2 text-sm text-muted-foreground">{message.question}</p>}
              {message.evaluationIssue?<Collapsible><CollapsibleTrigger asChild><Button variant="ghost" size="sm" className="max-w-full whitespace-normal">{t('来自评估','From evaluation')} · {message.evaluationIssue.title}</Button></CollapsibleTrigger><CollapsibleContent className="pt-2 text-sm">{message.evaluationIssue.evidence}</CollapsibleContent></Collapsible>:<p className="workshop-message-body whitespace-pre-wrap">{message.text}</p>}
              {!!message.files?.length&&<div className="mt-1 flex flex-wrap gap-1">{message.files.map(file=>
                <Button key={file} variant="ghost" size="xs" className="max-w-full" onClick={()=>selectFile(file)}>
                  <FileTextIcon/><span className="truncate">{file.split('/').pop()}</span>
                </Button>)}</div>}
            </div></Fragment> : <div key={message.id} className="workshop-reply flex min-w-0 flex-col gap-2.5">
              <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                <Hint text={message.skillVersion ? `${message.skill} · ${message.skillVersion}` : undefined} focusable>
                  <span className="inline-flex items-center gap-1.5">
                    <AgentLogo name={message.agent??agent} size={14}/>
                    <span className="font-medium text-foreground">{speakerName}</span>
                    <span aria-hidden="true">·</span>
                    {preparation?t('评估准备','Evaluation preparation'):message.revisionTrial?t('同例试跑','Revision trial'):message.creationTrial?t('试用','Trial'):message.skill==='evaluator'?t('评估','Evaluation'):message.skill==='optimizer'?t('优化','Optimization'):t('创建','Creation')}
                  </span>
                </Hint>
                {elapsed}
              </div>
              {(assessment||preparation)&&working&&status}
              {preparation&&updates.map(note=><SkillMarkdown key={note} conversation content={note} zh={zh} onOpenExternal={onOpenExternal}/>)}
              <WorkshopSteps tools={tools} updates={preparation?[]:updates} assessment={assessment}
                working={working} finished={message!==activeReply} agent={message.agent??agent}
                statusText={statusText} zh={zh} onOpenExternal={onOpenExternal}/>
              {preparation&&message.text&&<section className="grid min-w-0 gap-1.5">
                <h3 className="text-sm font-medium">{t('评估任务','Evaluation task')}</h3>
                <div className="min-w-0 border-s-2 border-border bg-muted/35 px-3.5 py-2.5">
                  <SkillMarkdown conversation content={message.text} zh={zh} allowRemoteImages={false} onOpenExternal={onOpenExternal}/>
                </div>
              </section>}
              {evaluation}
              {!message.revisionTrial&&!preparation&&!evaluation&&(assessment&&working?null:message.sample?<>{message===currentPlan?<ProposalContent sample={message.sample} zh={zh} onOpenExternal={onOpenExternal}/>:<Collapsible>
                <CollapsibleTrigger asChild><Button variant="ghost" size="sm" className="group"><ChevronRightIcon className="group-data-[state=open]:rotate-90"/>{t('之前的方案','Previous plan')}</Button></CollapsibleTrigger>
                <CollapsibleContent className="pt-2"><ProposalContent sample={message.sample} zh={zh} onOpenExternal={onOpenExternal}/></CollapsibleContent>
              </Collapsible>}
              </>:message.preview&&!message.clarification?null:message.plan&&message!==currentPlan?<Collapsible>
                <CollapsibleTrigger asChild><Button variant="ghost" size="sm" className="group"><ChevronRightIcon className="group-data-[state=open]:rotate-90"/>{t('之前的方案','Previous plan')}</Button></CollapsibleTrigger>
                <CollapsibleContent className="pt-2"><SkillMarkdown conversation content={message.text} zh={zh} onOpenExternal={onOpenExternal}/></CollapsibleContent>
              </Collapsible>:assessment&&message.text?<Collapsible><CollapsibleTrigger asChild><Button variant="ghost" size="sm">{t('查看评估返回内容','View evaluation response')}</Button></CollapsibleTrigger><CollapsibleContent><SkillMarkdown conversation content={message.text} zh={zh} onOpenExternal={onOpenExternal}/></CollapsibleContent></Collapsible>:message.text&&<SkillMarkdown conversation content={message.text} zh={zh} onOpenExternal={onOpenExternal}/>)}
              {copyAnswer&&(message===currentPlan||!message.plan)&&<div className="workshop-reply-actions">{copyAnswer}</div>}
              {!message.created&&!!message.runId&&!!message.changes?.length&&<div>
                <Button variant="ghost" size="sm" className="max-w-full text-muted-foreground" onClick={()=>void showChanges(message)}>
                  <FilesIcon data-icon="inline-start"/>{t(`查看 ${message.changes.length} 个文件的变更`,`Review changes to ${message.changes.length} file${message.changes.length===1?'':'s'}`)}
                  <ChevronRightIcon aria-hidden="true"/>
                </Button>
              </div>}
              {!message.created&&!message.runId&&!!message.changes?.length&&<ul className="text-sm text-muted-foreground">
                {message.changes.map(change=><li key={change.path} className="break-all">{change.path} · {change.kind==='added'?t('新增','Added'):change.kind==='removed'?t('删除','Removed'):t('修改','Modified')}</li>)}
              </ul>}
              {!evaluation&&message.files?.length ? <div className="flex flex-wrap gap-2">{message.files.map(file => <Button key={file} variant="ghost" size="sm" onClick={() => selectFile(file)}>
                <FileTextIcon data-icon="inline-start" />{file.split('/').pop()}
              </Button>)}</div> : null}
              {!assessment&&!preparation&&message===activeReply&&!steps&&status}
            </div>;
            })}
            {!activeReply&&status}

            {revisionContent}
            {notice}

          </div>
          <div className="flex shrink-0 flex-col gap-3">
            {reminder}
            {composerReplacement ?? <>
            <Card variant="composer" size="sm" className="workshop-composer"><CardContent className="flex flex-col gap-1">
              {composerFiles}
              {promptEditor??<>
              <label htmlFor="workshop-message" className="sr-only">{t('发送消息','Send a message')}</label>
              <Textarea autoComplete="off" id="workshop-message" rows={2} variant="plain" className="max-h-40 resize-none bg-transparent" value={input} disabled={disabled} maxLength={16000} aria-describedby="workshop-composer-help"
                onChange={event=>onInput(event.target.value)} placeholder={onConfirm?t('补充要求，或告诉我方案哪里需要调整…','Add details or refine the plan…'):t('描述你的想法，输入 / 调用技能…','Describe what you need. Type / to choose a skill…')}
                onKeyDown={event=>{if(event.nativeEvent.isComposing||event.keyCode===229)return;if(onInputKeyDown?.(event))return;if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();if(canSend)onSend();}}}/>
              </>}
              <div className="flex min-w-0 items-center justify-between gap-3"><div className="flex min-w-0 items-center gap-2">{attachButton}<Hint text={agentName||agent} focusable><span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground"><AgentLogo name={agent} size={14}/><span>{agentName||agent}</span></span></Hint></div>
                <div className="ml-auto flex min-w-0 items-center gap-2">{modelPicker}
                  {<Hint text={running?t('停止本轮执行','Stop this turn'):t('发送 · Enter；换行 · Shift+Enter','Send · Enter; new line · Shift+Enter')}><Button size="icon" aria-label={running?t('停止','Stop'):t('发送消息','Send message')} disabled={!running&&!canSend} onClick={running?onStop:onSend}>{running?<SquareIcon className="size-3.5" fill="currentColor"/>:<ArrowUpIcon/>}</Button></Hint>}
                </div>
              </div><span id="workshop-composer-help" className="sr-only">{t('Enter 发送，Shift+Enter 换行，也支持 Ctrl 或 Command 加 Enter。输入斜杠选择技能。','Enter sends, Shift+Enter adds a line. Ctrl or Command plus Enter also sends. Type slash to choose a skill.')}</span>
            </CardContent></Card>
            </>}
          </div>
        </section>
      </ResizablePanel>
      {split && <>
        <ResizableHandle variant="quiet" aria-label={t('调整对话与文件区宽度', 'Resize conversation and files')} />
        <ResizablePanel id="workshop-file-pane" defaultSize="60%" minSize="400px" maxSize="60%"
          onResize={size => setWideFilePanel(size.inPixels >= MIN_DOCKED_DIRECTORY_WIDTH)}>
          {fileArea}
        </ResizablePanel>
      </>}
    </ResizablePanelGroup>
    {fullPreview && <div className="absolute inset-0 bg-background">{fileArea}</div>}
  </div>;
}
