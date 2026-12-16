import { WorkshopOptimization, RevisionResult, AnswerComparison, revisionAnswer } from '@/components/workshop-optimization';
import { WorkshopConversations } from '@/components/workshop-conversations';
import { MessagesSquareIcon, Trash2Icon, WandSparklesIcon } from 'lucide-react';
import { WorkshopEvaluationResult, canImproveIssue } from './workshop-evaluation-result';
import { evaluationSubmission, initialEvaluation, WorkshopEvaluationForm } from '@/components/workshop-evaluation-form';
import { WorkshopPrompt, invocationMarker } from "@/components/workshop-skill-picker";
import { WorkshopEvaluation } from "@/components/workshop-evaluation";
import { useCallback, useEffect, useRef, useState } from 'react';
import { ScaleIcon, TypeIcon, BotIcon, ClipboardCheckIcon, ClockIcon, EyeIcon, FileTextIcon, FolderIcon, FolderOpenIcon, InfoIcon, LoaderCircleIcon, AppWindowIcon, PackagePlusIcon, PencilIcon, PlusIcon, RefreshCwIcon } from 'lucide-react';
import { AttachmentChips, AttachButton, pickWorkshopFiles } from './workshop-attachments';
import { openUrl } from '@tauri-apps/plugin-opener';
import { Button } from '@/components/ui/button';
import {WorkshopModelPicker} from './workshop-model-picker';
import { WorkshopPromptComposer } from './workshop-prompt-composer';
import { BackButton } from '@/components/back-button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Field, FieldGroup, FieldLabel, FieldDescription } from '@/components/ui/field';
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction } from '@/components/ui/alert-dialog';
import { Alert, AlertTitle, AlertDescription } from '@/components/ui/alert';
import { Empty, EmptyHeader, EmptyTitle, EmptyDescription, EmptyContent } from '@/components/ui/empty';
import { Modal, ModalActions } from '@/components/modal';
import { InventoryCard, InventoryCardHeader, InventoryCardFooter } from '@/components/inventory-card';
import { InventoryToolbar } from '@/components/inventory-toolbar';
import { SkillDetail, SkillDetailHeader, SkillDetailMetadata, SkillMetadataField, SkillVersionMetadata } from '@/components/skill-detail';
import { SkillDocument } from '@/components/skill-document';
import { AgentLogo } from '@/components/agent-logo';
import { errorSummary } from '@/lib/error-summary';
import { displayHomePath } from '@/lib/upstream';
import { DirectoryLink } from '@/components/directory-link';
import { cn } from '@/lib/utils';
import { OverflowText } from '@/components/overflow-text';
import { Hint } from '@/components/hint';
import { WorkshopWorkbench, type WorkbenchWorkspace } from '@/components/workshop-workbench';
import { notifyError, notifySuccess } from '@/lib/notifications';
import { workshop, workshopRunning, workshopAgentEligibility, type EvaluationIssue, type EvaluationRecord, type WorkshopEvaluationInput, type WorkshopModel, type WorkshopSkillId, type WorkshopAgentId, type WorkshopDraft, type WorkshopDeletionReview, type WorkshopDetail, type WorkshopAgent, type WorkshopScreen, type WorkshopSession } from '@/lib/workshop';

type Form = { model?:WorkshopModel|null; attachments?:string[]; id?:string; title:string; description?:string; fileDescription?:string; fileDisplayName?:string|null; brief:string; agent:WorkshopAgent['id']|'' };
const defaultWorkspace:WorkbenchWorkspace={file:'PLAN.md',filesOpen:false};
export function SkillWorkshop({zh,home,visibleAgentIds,session,onInstall,reviewId,onExitReview}: {zh:boolean;home:string;visibleAgentIds:string[];session:WorkshopSession;onInstall:(source:string,agents?:string[],skills?:string[])=>void;reviewId?:string;onExitReview?:()=>void}) {
  const t=(cn:string,en:string)=>zh?cn:en;
  const [drafts,setDrafts]=useState<WorkshopDraft[]>([]),[agents,setAgents]=useState<WorkshopAgent[]>([]);
  const [agentStatus,setAgentStatus]=useState<'loading'|'ready'|'error'>('loading');
  const [loading,setLoading]=useState(true),[failed,setFailed]=useState(false),[pending,setPending]=useState(false);
  const [screens,setScreens]=useState(session.screens),[query,setQuery]=useState(session.query);
  const [attachments,setAttachments]=useState<Record<string,string[]>>(session.attachments??{});
  const [workspaces,setWorkspaces]=useState(session.workspaces),[inputs,setInputs]=useState(session.inputs);
  const [form,setForm]=useState<Form|null>(null),[fileContent,setFileContent]=useState(''),[fileLoading,setFileLoading]=useState(false),[fileError,setFileError]=useState(false),[fileReload,setFileReload]=useState(0);
  const [detailMetadata,setDetailMetadata]=useState<WorkshopDraft['metadata']>(null);
  const [detailContent,setDetailContent]=useState(''),[report,setReport]=useState(''),[detailLoading,setDetailLoading]=useState(false),[detailError,setDetailError]=useState(false),[reportError,setReportError]=useState(false),[detailReload,setDetailReload]=useState(0);
  const [discard,setDiscard]=useState(false),[promptMenuOpen,setPromptMenuOpen]=useState(false);
  const [selectedSkills,setSelectedSkills]=useState<Record<string,WorkshopSkillId>>(session.skills??{});
  const [sourceHash,setSourceHash]=useState<string|null>(null),[evaluationOpen,setEvaluationOpen]=useState(false);
  const [unsentModels,setUnsentModels]=useState<Record<string,WorkshopModel|null>>({});
  const [optimizationChoices,setOptimizationChoices]=useState<Record<string,{agent:WorkshopAgentId;model:WorkshopModel|null}>>({});
  const [evaluationInputs,setEvaluationInputs]=useState<Record<string,WorkshopEvaluationInput>>(session.evaluationInputs??{});
  const [revisionDecisionRequest,setRevisionDecisionRequest]=useState<{round:WorkshopDraft;adopt:boolean}|null>(null);
  const [deletion,setDeletion]=useState<{item:WorkshopDraft;scope:'creation'|'conversation'}|null>(null);
  const [removalReview,setRemovalReview]=useState<WorkshopDeletionReview|null>(null);
  const [removalError,setRemovalError]=useState('');
  const [reviewAttempt,setReviewAttempt]=useState(0);
  const unsentCreation=useRef<Form|null>(null);
  const formOriginal=useRef<Form|null>(null),fileToggle=useRef<HTMLButtonElement>(null),pollError=useRef('');
  const activeRequest=useRef(false),fileRequest=useRef(0),detailRequest=useRef(0),reported=useRef('');
  const screen=screens[screens.length-1], draft=drafts.find(d=>d.id===screen?.id);
  const selectedFiles=draft?attachments[draft.id]??[]:[];
  const promptText=draft?inputs[draft.id]??'':'';
  const hasPromptContent=selectedFiles.length>0 || !!promptText.replace(invocationMarker,'').trim()
    || !!draft && selectedSkills[draft.id]==='evaluator' && promptText.includes(invocationMarker);
  function chatModel(item:WorkshopDraft){
    return item.id in unsentModels ? unsentModels[item.id] : item.modelChoices?.[item.agent]??null;
  }
  function changeFiles(id:string,update:(files:string[])=>string[]){
    setAttachments(previous=>session.attachments={...previous,[id]:update(previous[id]??[])});
  }
  const running=drafts.find(workshopRunning), isWorkbench=screen?.view==='workbench';
  const optimizationOwner=drafts.find(item=>item.id===draft?.optimizationParent);
  const decisionOwner=drafts.find(item=>item.id===revisionDecisionRequest?.round.optimizationParent);
  const optimizationTask=optimizationOwner?.optimization;
  const closedRound=!!draft?.optimizationParent&&(optimizationTask?.ended||optimizationTask?.rounds.slice(-1)[0]!==draft.id);
  const workspace=draft?workspaces[draft.id]??defaultWorkspace:defaultWorkspace;
  const selectedFile=draft?.files.find(f=>f.path===workspace.file);
  const planFile=draft?.files.find(f=>f.path==='PLAN.md');
  const candidateReady=!!draft?.optimizationParent&&draft.stage==='ready'&&!!draft.candidateHash&&draft.candidateHash!==draft.optimizationInputHash;
  const reportFile=draft?.files.find(f=>f.path==='review/report.md');
  const skillFile=draft?.files.find(f=>f.path===draft.skillFile);
  const screenId=screen?.id;
  const evaluationValue=draft?(evaluationInputs[draft.id]??initialEvaluation(draft)):null;
  function patchEvaluation(value:Partial<WorkshopEvaluationInput>){if(!draft||!evaluationValue)return;setEvaluationInputs(previous=>{const next={...previous,[draft.id]:{...evaluationValue,...previous[draft.id],...value}};session.evaluationInputs=next;return next;});}
  const load=useCallback(async(showLoading=false)=>{
    if(activeRequest.current)return;
    activeRequest.current=true;if(showLoading)setLoading(true);
    try{const result=reviewId?[await workshop<WorkshopDraft>('read',{id:reviewId})]:await workshop<WorkshopDraft[]>('list');setDrafts(result);setFailed(false);pollError.current='';}
    catch(reason){setFailed(true);if(pollError.current!==String(reason)){pollError.current=String(reason);notifyError(String(reason),zh,undefined,zh?'创意工坊读取失败，请刷新。':'Could not read the workshop. Refresh to try again.');}}
    finally{activeRequest.current=false;setLoading(false);}
  },[zh,reviewId]);
  const loadAgents=useCallback(async()=>{setAgentStatus('loading');try{setAgents(await workshop<WorkshopAgent[]>('agents'));setAgentStatus('ready');}catch(reason){setAgentStatus('error');notifyError(String(reason),zh);}},[zh]);
  useEffect(()=>{void load(true);void loadAgents();},[load,loadAgents]);
  useEffect(()=>{if(!running)return;const timer=window.setInterval(()=>void load(),750);return()=>window.clearInterval(timer);},[running?.id,load]);
  useEffect(()=>{if(!draft||isWorkbench)return;
    const token=++detailRequest.current;setDetailContent('');setReport('');setDetailMetadata(null);setSourceHash(null);setDetailError(false);setReportError(false);setDetailLoading(!!draft.skillFile);
    void workshop<WorkshopDetail>('detail',{id:draft.id}).then(value=>{
      if(token!==detailRequest.current)return;
      setDetailContent(value.content);setReport(value.report);setDetailMetadata(value.metadata);setSourceHash(value.currentSourceHash);setDetailError(!!value.contentError);setReportError(!!value.reportError);
      if(value.contentError)notifyError(value.contentError,zh);if(value.reportError)notifyError(value.reportError,zh);
    }).catch(reason=>{if(token===detailRequest.current){setDetailError(true);setReportError(true);notifyError(String(reason),zh);}}).finally(()=>{if(token===detailRequest.current)setDetailLoading(false);});
    return()=>{detailRequest.current++;};
  },[screenId,isWorkbench,skillFile?.modified,reportFile?.modified,draft?.run?.phase,detailReload,zh]);
  useEffect(()=>{const token=++fileRequest.current;setFileContent('');setFileError(false);if(!draft||!isWorkbench||!workspace.filesOpen||!selectedFile?.readable){setFileLoading(false);return;}setFileLoading(true);
    void workshop<string>('document',{id:draft.id,path:selectedFile.path}).then(content=>{if(token===fileRequest.current)setFileContent(content);}).catch(reason=>{if(token===fileRequest.current){setFileError(true);notifyError(String(reason),zh);}}).finally(()=>{if(token===fileRequest.current)setFileLoading(false);});return()=>{fileRequest.current++;};
  },[screenId,isWorkbench,workspace.filesOpen,workspace.file,selectedFile?.modified,fileReload,zh]);
  useEffect(()=>{const result=draft?.run;if(!result?.error||result.phase!=='failed'||reported.current===result.id)return;reported.current=result.id;notifyError(result.error,zh,undefined,result.creationTrial?t('试用失败，可以用同一个例子重试。','The trial failed. Try the same example again.'):result.skill==='evaluator'?t('评估失败，请在评估页查看原始回答。','Evaluation failed. View the response in the evaluation tab.'):t('本次创建未完成，已保留生成的文件。','This turn did not finish. Existing files were preserved.'));},[draft?.run?.id,draft?.run?.phase,draft?.run?.error,zh]);
  function navigate(next?:WorkshopScreen){setScreens(previous=>{const value=next?[...previous.filter(item=>item.id!==next.id||item.view!==next.view),next]:previous.slice(0,-1);session.screens=value;return value;});}
  function updateWorkspace(value:Partial<WorkbenchWorkspace>){if(!draft)return;if(value.filesOpen===false)fileToggle.current?.focus();setWorkspaces(previous=>{const next={...previous,[draft.id]:{...(previous[draft.id]??defaultWorkspace),...value}};session.workspaces=next;return next;});}
  function updateInput(value:string){if(!draft)return;setInputs(previous=>{const next={...previous,[draft.id]:value};session.inputs=next;return next;});}
  async function refresh(){setFileReload(value=>value+1);await Promise.all([load(true),loadAgents()]);}
  const canUseAgent=(id:string)=>agentStatus==='ready'&&workshopAgentEligibility(agents,visibleAgentIds,id).canContinue;
  const canChooseAgent=(id:string)=>agentStatus==='ready'&&workshopAgentEligibility(agents,visibleAgentIds,id).canSelect;
  const defaultAgent=agents.find(agent=>canChooseAgent(agent.id))?.id??'';
  const creationAgent=form?.agent||defaultAgent;
  const canStart=canChooseAgent(creationAgent)&&!running&&!!form?.brief.trim()&&!pending;
  async function send(item:WorkshopDraft,message:string,kind:'plan'|'chat'|'build'='chat',clearInput=true,options?:{model?:WorkshopModel|null;autoEvaluate?:boolean;attachments?:string[];skill?:WorkshopSkillId;agent?:WorkshopAgentId;task?:string;output?:string;baselineOutput?:string;exampleInput?:string;expectation?:string;compareExample?:boolean;retryExample?:boolean;creationTrial?:boolean}) {
    const invocation=message.includes(invocationMarker)?selectedSkills[item.id]:undefined;
    message=message.split(invocationMarker).join('').trim();
    const explicitSkill=options?.skill??(kind==='build'?item.pendingSkill:invocation);
    if(invocation==='evaluator'&&!options&&kind==='chat'){
      const submission=evaluationSubmission({agent:item.agent,model:chatModel(item),focus:message,attachments:attachments[item.id]??[]},zh);
      message=submission.message;
      options=submission;
    }
    const previousSkill=[...item.messages].reverse().find(turn=>turn.role==='user'&&(turn.skill==='optimizer'||turn.skill==='creator'))?.skill;
    const openCandidate=!item.optimizationParent&&!!item.skillFile&&kind==='chat'&&(explicitSkill??previousSkill)==='optimizer';
    const skill=openCandidate?'optimizer':explicitSkill;
    if(kind==='build'&&skill==='optimizer')message=t('确认，生成修改版。','Generate the revision as proposed.');
    const agent=skill==='evaluator'?(options?.agent??item.agent):item.agent;
    const conversationTurn=clearInput&&kind==='chat'&&!options?.autoEvaluate;
    const files=options?.attachments??(conversationTurn?attachments[item.id]??[]:[]);
    if(pending||running||closedRound||!canUseAgent(agent)||(!message&&!files.length)||clearInput&&promptMenuOpen)return;
    setPending(true);
    try {
      const approvedPlan=[...item.messages].reverse().find(message=>message.plan)?.text;
      const plan=kind==='build'
        ? approvedPlan || (workspace.file==='PLAN.md'&&workspace.filesOpen&&!fileLoading&&fileContent) || await workshop<string>('document',{id:item.id,path:'PLAN.md'})
        : undefined;
      const id=openCandidate?await workshop<string>('optimization-open',{id:item.id}):item.id;
      await workshop('send',{id,message,kind,plan,model:chatModel(item),...options,skill,conversationTurn,...(files.length&&{attachments:files})});
      setUnsentModels(previous=>{const next={...previous};delete next[item.id];return next;});
      if(options?.autoEvaluate){
        setEvaluationOpen(false);
        if(!isWorkbench){delete session.scrolls[item.id+':chat'];navigate({id:item.id,view:'workbench'});}
      }
      if(openCandidate){
        navigate({id:item.id,view:'detail',optimization:true});
        navigate({id,view:'workbench'});
      }
      if(clearInput){changeFiles(item.id,()=>[]);chooseSkill(item,undefined);setInputs(previous=>{const next={...previous,[item.id]:''};session.inputs=next;return next;});}
      await load();return true;
    }catch(reason){notifyError(String(reason),zh,undefined,options?.creationTrial?t('未能开始试用，请重试。','Could not start the trial. Try again.'):skill==='evaluator'?t('未能开始评估，请检查所选智能体后重试。','Could not start evaluation. Check the selected Agent and try again.'):t('未能开始本轮创作，请检查智能体后重试。','Could not start this turn. Check the Agent and try again.'));}
    finally{setPending(false);}
  }
  function openForm(value:Form){formOriginal.current=value;setForm(value.id?value:unsentCreation.current??value);if(!value.id)void loadAgents();}
  function closeForm(){if(pending)return;if(form&&!form.id){unsentCreation.current=form;setForm(null);return;}if(form&&JSON.stringify(form)!==JSON.stringify(formOriginal.current)){setDiscard(true);return;}setForm(null);}
  async function addAttachments(id?:string){
    try {
      const paths=await pickWorkshopFiles(zh);
      if(!paths?.length)return;
      if(id){changeFiles(id,files=>[...new Set([...files,...paths])]);return;}
      setForm(current=>current&&!current.id
        ? {...current,attachments:[...new Set([...(current.attachments??[]),...paths])]} : current);
    } catch(reason){notifyError(String(reason),zh,undefined,t('无法选择附件，请重试。','Could not select attachments. Try again.'));}
  }
  async function submitForm(){
    if(!form||pending||!form.id&&!canStart)return;
    const isNew=!form.id;
    setPending(true);let result:WorkshopDraft|undefined;
    try{
      if(isNew){
        result=await workshop<WorkshopDraft>('create',{input:{brief:form.brief,agent:creationAgent,model:form.model,sampleFirst:true,attachments:form.attachments}});
      }else{
        const input={title:form.title,expectedDisplayName:form.fileDisplayName,expectedDescription:form.fileDescription,
          description:form.description===form.fileDescription?undefined:form.description};
        result=await workshop<WorkshopDraft>('update',{id:form.id,input});
      }
      if(isNew)unsentCreation.current=null;
      await load();setForm(null);
      if(isNew)navigate({id:result.id,view:'workbench'});
    }catch(reason){notifyError(String(reason),zh);}
    finally{setPending(false);}
    if(result&&isNew){
      const started=await send(result,result.brief,'plan',false);
      if(!started){const item=result;setInputs(previous=>{const next={...previous,[item.id]:item.brief};session.inputs=next;return next;});}
    }
  }
  async function stop(){if(!draft)return;try{await workshop('stop',{id:draft.id});await load();}catch(reason){notifyError(String(reason),zh);}}
  function openFolder(item:WorkshopDraft,skill=false){void workshop('open',{id:item.id,skill}).catch(reason=>notifyError(String(reason),zh));}
  function folderAction(item:WorkshopDraft,withLabel=false){return <Hint text={withLabel?undefined:t('打开目录','Open folder')}><Button variant={withLabel?'outline':'ghost'} size={withLabel?'default':'icon-sm'} aria-label={t('打开目录','Open folder')} onClick={()=>openFolder(item)}><FolderOpenIcon data-icon={withLabel?'inline-start':undefined}/>{withLabel?t('打开目录','Open folder'):null}</Button></Hint>;}
  function editAction(item:WorkshopDraft,compact=false){return <Hint text={t('编辑信息','Edit information')}><Button variant="ghost" size={compact?'icon-xs':'icon-sm'} className={cn(compact&&'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100')} aria-label={`${t('编辑信息','Edit information')} ${item.title}`} disabled={pending||!!running} onClick={()=>openForm({id:item.id,title:item.legacyDisplayName??item.title,fileDisplayName:item.skillFile?item.metadata?.displayName??null:undefined,description:item.description||item.metadata?.description||'',fileDescription:item.skillFile?item.metadata?.description??'':undefined,brief:item.brief,agent:item.agent})}><PencilIcon/></Button></Hint>;}
  function chooseSkill(item:WorkshopDraft,skill?:WorkshopSkillId){setSelectedSkills(previous=>{const next={...previous};if(skill)next[item.id]=skill;else delete next[item.id];session.skills=next;return next;});}
  function askDelete(item:WorkshopDraft,scope:'creation'|'conversation'){
    setRemovalReview(null);
    setRemovalError('');
    setDeletion({item,scope});
  }
  useEffect(()=>{
    if(deletion?.scope!=='creation')return;
    let cancelled=false;
    setRemovalReview(null);
    workshop<WorkshopDeletionReview>('review-deletion',{id:deletion.item.id})
      .then(value=>{if(!cancelled)setRemovalReview(value);})
      .catch(()=>{if(!cancelled)setRemovalError(t('无法读取删除范围，请重试。','Could not check the affected files. Try again.'));});
    return ()=>{cancelled=true;};
  },[deletion,reviewAttempt,zh]);
  async function confirmDelete(){
    if(!deletion||pending||running||deletion.scope==='creation'&&!removalReview)return;
    const {item,scope}=deletion;
    setPending(true);setRemovalError('');
    try{
      await workshop(scope==='creation'?'delete-creation':'delete-conversation',{
        id:item.id,...(scope==='creation'?{reviewed:removalReview}:{lastMessageId:item.messages[item.messages.length-1]?.id??null})
      });
      const affected=new Set([item.id,...(scope==='creation'?drafts.filter(d=>d.optimizationParent===item.id).map(d=>d.id):[])]);
      const keep=<T,>(values:Record<string,T>)=>Object.fromEntries(Object.entries(values).filter(([key])=>!affected.has(key)));
      setInputs(previous=>session.inputs=keep(previous));
      setAttachments(previous=>session.attachments=keep(previous));
      setSelectedSkills(previous=>session.skills=keep(previous));
      setWorkspaces(previous=>session.workspaces=keep(previous));
      if(scope==='creation')setEvaluationInputs(previous=>session.evaluationInputs=keep(previous));
      for(const key of Object.keys(session.scrolls))if(affected.has(key.split(':')[0]))delete session.scrolls[key];
      setScreens(previous=>session.screens=previous.filter(screen=>!affected.has(screen.id)));
      setDeletion(null);
      await load(true);
      notifySuccess(scope==='creation'?t('已移至废纸篓','Moved to Trash'):t('已删除工坊对话','Workshop conversation deleted'));
    }catch(reason){
      if(scope==='creation'){setRemovalReview(null);setReviewAttempt(value=>value+1);}
      setRemovalError(String(reason).includes('scope changed')?t('删除范围已变化，请重新核对。','The deletion scope changed. Review it again.'):
        String(reason).includes('conversation changed')?t('对话已有新消息，请关闭并重新选择。','New messages arrived. Close and select the conversation again.'):
        errorSummary(String(reason),zh)??String(reason));
      await load();
    }finally{setPending(false);}
  }
  function deleteCreationAction(item:WorkshopDraft){
    const label=item.skillFile?t('删除技能','Delete skill'):t('删除草稿','Delete draft');
    return <Hint disabled={pending||!!running} text={running?t('等当前任务结束后再删除','Wait for the current task to finish'):label}>
      <Button variant="ghost" size="icon-sm" className="text-muted-foreground hover:text-destructive" disabled={pending||!!running}
        aria-label={`${label} ${item.title}`} onClick={()=>askDelete(item,'creation')}><Trash2Icon/></Button>
    </Hint>;
  }
  function configureEvaluation(report?:EvaluationRecord){
    if(!draft)return;
    const initial=initialEvaluation(draft);
    initial.focus=report?.example?.expected??'';
    if(report){initial.agent=report.agent;initial.model=report.model??null;}
    patchEvaluation(initial);
    setEvaluationOpen(true);
  }
  async function evaluate(){
    if(!draft||!evaluationValue)return;
    const values=evaluationSubmission(evaluationValue,zh);
    await send(draft,values.message,'chat',false,{skill:'evaluator',...values});
  }
  async function openEvaluationEvidence(item:WorkshopDraft,record:EvaluationRecord,path:string){
    try{
      const detail=await workshop<WorkshopDetail>('detail',{id:item.id});
      if(detail.currentSourceHash!==record.sourceHash||!detail.skillFile){
        notifyError(t('技能已更新，请重新评估后查看当前文件。','The skill has changed. Evaluate it again to view current evidence.'),zh);return;
      }
      updateWorkspace({file:detail.skillFile.replace(/SKILL\.md$/,()=>path),filesOpen:true});
    }catch(error){notifyError(String(error),zh);}
  }
  function start(item:WorkshopDraft){navigate({id:item.id,view:'workbench'});}
  function updateInputForRetry(id:string,value:string){setInputs(previous=>{const next={...previous,[id]:value};session.inputs=next;return next;});}
  async function optimizationAction(action:'optimization-start'|'optimization-open'|'optimization-apply'|'optimization-end',item:WorkshopDraft,round?:WorkshopDraft,suggestion?:string,evaluationId?:string,findingTitle?:string){
    setPending(true);
    try{
      const selection=action==='optimization-start'&&optimizationAgent?{agent:optimizationAgent,model:optimizationModel}:{};
      const id=await workshop<string|null>(action,{...selection,id:item.id,roundId:round?.id,candidateHash:round?.candidateHash,evaluationId,findingTitle});
      if(id){
        setSelectedSkills(previous=>{const next={...previous,[id]:'optimizer' as const};session.skills=next;return next;});
        if(!suggestion)setInputs(previous=>{const next={...previous,[id]:invocationMarker+' '+(previous[id]?.split(invocationMarker).join('').trim()??'')};session.inputs=next;return next;});
        navigate({id:item.id,view:'detail',optimization:true});
        navigate({id,view:'workbench'});
        if(suggestion){
          const inputKey='optimize:'+item.id;
          const files=evaluationId?[]:attachments[inputKey]??[];
          updateInputForRetry(id,suggestion);
          if(files.length)changeFiles(id,()=>files);
          await workshop('send',{id,kind:'chat',skill:'optimizer',message:suggestion,attachments:files,conversationTurn:true});
          updateInputForRetry(id,'');
          changeFiles(id,()=>[]);
          if(!evaluationId){updateInputForRetry(inputKey,'');changeFiles(inputKey,()=>[]);}
        }
      }
      await load();
      setDetailReload(value=>value+1);
      return true;
    }catch(reason){notifyError(String(reason),zh);return false;}
    finally{setPending(false);}
  }
  const skillDescription=(item:WorkshopDraft)=>(item.skillFile?item.metadata?.description:item.description)||'';
  const visible=drafts.filter(item=>!item.optimizationParent&&[item.title,skillDescription(item),item.brief,item.metadata?.name].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  const runningLink=running&&running.id!==draft?.id?<Button variant="ghost" size="sm" onClick={()=>navigate({id:running.id,view:'workbench'})}>{t('返回运行中的对话','Return to the active conversation')}</Button>:null;
  const canConfirmPlan=!!draft&&!closedRound&&canUseAgent(draft.agent)&&draft.stage==='planned'&&!draft.planStale&&!!planFile&&!running;
  const creationConfirmation=!!draft?.creationSample&&!draft.approvedSample;
  const lastMessage=draft?.messages[draft.messages.length-1];
  const completedEvaluation=lastMessage?.role==='assistant'&&!closedRound
    ?draft?.evaluations?.find(record=>record.phase==='complete'&&record.result&&!record.resultError&&
      (record.id===lastMessage.runId||!!record.reportPath&&lastMessage.files?.includes(record.reportPath)))
    :undefined;
  function improve(record:EvaluationRecord,issue:EvaluationIssue){
    if(!draft||reviewId||draft.optimizationParent||pending||running)return;
    void optimizationAction('optimization-open',draft,undefined,issue.title,record.id,issue.title);
  }
  const evaluationActions=completedEvaluation&&draft&&!draft.optimizationParent?[
    ...(!reviewId?(completedEvaluation.result?.issues??[]).filter(issue=>canImproveIssue(completedEvaluation,issue)).map(issue=>({
      label:t('改进：','Improve: ')+issue.title,disabled:pending||!!running||!canUseAgent(draft.agent),onSelect:()=>improve(completedEvaluation,issue)
    })):[]),
    {label:t('重新评估','Evaluate again'),disabled:pending||!!running,onSelect:()=>configureEvaluation(completedEvaluation)}
  ]:undefined;
  const optimizationInputKey='optimize:'+draft?.id;
  const optimizationChoice=draft&&optimizationChoices[draft.id];
  const preferredAgent=optimizationChoice?.agent??draft?.agent;
  const optimizationAgent=preferredAgent&&canChooseAgent(preferredAgent)?preferredAgent:defaultAgent;
  const optimizationModel=optimizationChoice&&optimizationChoice.agent===optimizationAgent
    ?optimizationChoice.model:(optimizationAgent&&draft?.modelChoices?.[optimizationAgent])||null;
  const revisionDecision=optimizationTask?.appliedRound===draft?.id&&optimizationTask?.appliedRound?'adopted':
    optimizationTask?.ended&&optimizationTask.rounds.slice(-1)[0]===draft?.id?'kept':optimizationTask?.history?.find(h=>h.id===draft?.id)?.outcome;
  const outcomeText=revisionDecision==='adopted'?t('已采用修改版。','Revision adopted. Workshop skill updated.'):
    revisionDecision==='kept'?t('已保留原版。','Original kept.'):undefined;
  const currentReview=draft?.evaluations?.slice().reverse().find(r=>r.phase==='complete'&&r.sourceHash===sourceHash&&r.result);
  const previousView=screens[screens.length-2]?.view;
  const toolbar=<InventoryToolbar><div className="toolbar-filters flex shrink-0 items-center gap-2"><Input className="w-56 shrink-0" autoComplete="off" type="search" aria-label={t('搜索创作','Search creations')} placeholder={t('搜索创作…','Search creations…')} value={query} onChange={event=>{setQuery(event.target.value);session.query=event.target.value;}}/><Button variant="ghost" disabled={loading} onClick={()=>void refresh()}><RefreshCwIcon data-icon="inline-start" className={loading?'animate-spin motion-reduce:animate-none':undefined}/>{t('刷新','Refresh')}</Button></div><div className="toolbar-actions ml-auto flex shrink-0 items-center gap-3">{runningLink}<Button variant="secondary" onClick={()=>navigate({id:'conversations',view:'conversations'})}><MessagesSquareIcon data-icon="inline-start"/>{t('所有对话','All conversations')}</Button><Button disabled={pending} onClick={()=>openForm({title:'',description:'',brief:'',agent:defaultAgent})}><PlusIcon data-icon="inline-start"/>{t('新建技能','New skill')}</Button></div></InventoryToolbar>;
  return <section className={isWorkbench?"workshop-page workshop-chat-page flex h-full min-h-0 min-w-0 flex-col":cn("workshop-page inventory-content flex min-w-0 flex-col gap-5",screen?.view==="conversations"&&"workshop-conversations-page min-h-0 flex-1")}>
    {screen?.view==='conversations'?<WorkshopConversations drafts={drafts} zh={zh} onBack={()=>navigate()} onOpen={start} onDelete={item=>askDelete(item,'conversation')} busy={pending||!!running} loading={loading} failed={failed} refresh={()=>void refresh()}/>:!draft&&reviewId?<div className="flex flex-col items-start gap-3"><BackButton label={t('返回技能详情','Back to skill details')} onClick={onExitReview}/>{failed?<Button variant="outline" onClick={()=>void load(true)}>{t('重新读取对话','Reload conversation')}</Button>:<p role="status">{t('正在进入评估对话…','Opening the evaluation conversation…')}</p>}</div>:!draft?<><h1>{t('创意工坊','Workshop')}</h1>{toolbar}{loading&&!drafts.length?<div role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><LoaderCircleIcon className="size-4 animate-spin motion-reduce:animate-none"/>{t('加载中…','Loading…')}</div>:failed?<Empty><EmptyHeader><EmptyTitle>{t('创意工坊读取失败','Could not read the workshop')}</EmptyTitle></EmptyHeader><EmptyContent><Button variant="outline" onClick={()=>void refresh()}>{t('刷新','Refresh')}</Button></EmptyContent></Empty>:visible.length?<div className="skill-grid grid auto-rows-fr gap-4">{visible.map(item=>{
        const name=item.title,active=workshopRunning(item),editLabel=t('工作台','Workbench');
        return <InventoryCard key={item.id} onOpen={()=>navigate({id:item.id,view:item.skillFile?'detail':'workbench'})} className="flex flex-col">
          <InventoryCardHeader heading={<div className="flex min-w-0 items-center gap-1"><button type="button" className="block min-w-0 cursor-pointer text-left" aria-label={`${item.skillFile?t('查看技能','View skill'):t('继续对话','Continue conversation')} ${name}`} onClick={()=>navigate({id:item.id,view:item.skillFile?'detail':'workbench'})}><OverflowText text={name} className="block min-w-0 truncate"/></button>{editAction(item,true)}</div>}
            information={active?<Hint text={t('正在创作','Working')} focusable><span role="status" aria-label={t('正在创作','Working')}><LoaderCircleIcon className="size-3.5 animate-spin motion-reduce:animate-none"/></span></Hint>:item.metadata?.error?<Hint text={t('技能信息读取失败，可刷新列表后重试。','Could not read skill metadata. Refresh the list to retry.')}><Button variant="ghost" size="icon-xs" aria-label={`${t('查看技能信息','View skill information')} ${name}`} onClick={()=>navigate({id:item.id,view:item.skillFile?'detail':'workbench'})}><InfoIcon/></Button></Hint>:undefined}
            description={<button type="button" className="block w-full min-w-0 cursor-pointer whitespace-normal text-left" aria-label={`${item.skillFile?t('查看技能','View skill'):t('继续对话','Continue conversation')} ${name}`} onClick={()=>navigate({id:item.id,view:item.skillFile?'detail':'workbench'})}><OverflowText text={skillDescription(item)||t('暂无描述','No description')} className="line-clamp-2 min-h-10 leading-5"/></button>}/>
          <InventoryCardFooter metadata={<Hint text={`${t('更新于','Updated')} ${new Date(item.updated).toLocaleString(zh?'zh-CN':'en-US')}`} focusable><span className="inline-flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">{item.skillFile?<ClockIcon className="size-3.5 shrink-0" aria-hidden="true"/>:<FileTextIcon className="size-3.5 shrink-0" aria-hidden="true"/>}<span className="truncate">{item.skillFile?new Date(item.updated).toLocaleDateString(zh?'zh-CN':'en-US'):t('草稿','Draft')}</span></span></Hint>}>
            <Hint text={t('打开目录','Open folder')}><Button variant="ghost" size="icon-sm" aria-label={`${t('打开目录','Open folder')} ${name}`} onClick={()=>void workshop('open',{id:item.id}).catch(reason=>notifyError(String(reason),zh))}><FolderOpenIcon/></Button></Hint>
            <Hint text={editLabel}><Button variant="ghost" size="icon-sm" aria-label={`${editLabel} ${name}`} onClick={()=>start(item)}><AppWindowIcon/></Button></Hint>
            {item.skillDirectory?<Hint text={t('安装技能','Install skill')} disabled={active||pending}><Button variant="ghost" size="icon-sm" disabled={active||pending} aria-label={`${t('安装技能','Install skill')} ${name}`} onClick={()=>onInstall(item.skillDirectory??'',[],item.metadata?.name?[item.metadata.name]:undefined)}><PackagePlusIcon/></Button></Hint>:null}
            {deleteCreationAction(item)}
          </InventoryCardFooter>
        </InventoryCard>;
      })}</div>:<Empty><EmptyHeader><EmptyTitle>{query?t('没有找到创作','No creations found'):t('创建第一个技能','Create your first skill')}</EmptyTitle><EmptyDescription>{query?t('换个关键词，或清空搜索。','Try another keyword or clear the search.'):t('描述你的需求，让智能体帮你创建技能。','Describe what you need and create it with your Agent.')}</EmptyDescription></EmptyHeader><EmptyContent><Button onClick={()=>query?(setQuery(''),session.query=''):openForm({title:'',description:'',brief:'',agent:defaultAgent})}>{query?t('清空搜索','Clear search'):t('新建技能','New skill')}</Button></EmptyContent></Empty>}</>:isWorkbench?<>
      <header className="workshop-chat-header">
        <BackButton label={reviewId?t('返回技能详情','Back to skill details'):previousView==='conversations'?t('返回所有对话','Back to conversations'):previousView==='detail'?t('返回技能详情','Back to skill details'):t('返回创意工坊','Back to Workshop')} onClick={reviewId?onExitReview:()=>navigate()}/>
        <h1><OverflowText text={draft.title} className="block truncate"/></h1>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {draft.optimizationParent&&!candidateReady&&!closedRound&&!running&&<Button variant="ghost" size="sm" onClick={()=>navigate({id:draft.optimizationParent!,view:'detail',optimization:true})}><WandSparklesIcon data-icon="inline-start"/>{t('技能优化','Skill optimization')}</Button>}
          {runningLink}
          {!reviewId&&draft.skillFile&&<Hint text={t('查看技能','View skill')}><Button variant="ghost" size="icon-sm" aria-label={t('查看技能','View skill')} onClick={()=>navigate({id:draft.id,view:'detail'})}><EyeIcon/></Button></Hint>}
          <Hint text={workspace.filesOpen?t('收起文件区','Hide files'):t('展开文件区','Show files')}><Button ref={fileToggle} variant="ghost" size="icon-sm" aria-label={workspace.filesOpen?t('收起文件区','Hide files'):t('展开文件区','Show files')} aria-expanded={workspace.filesOpen} aria-controls="workshop-files-panel" onClick={()=>updateWorkspace({filesOpen:!workspace.filesOpen})}><FolderIcon/></Button></Hint>
          {!reviewId&&folderAction(draft)}
        </div>
      </header>
      <WorkshopWorkbench renderPastComparison={message=>message.revisionComparison&&message.runId!==draft.lastTrial?.id?<AnswerComparison {...message.revisionComparison} zh={zh}/>:null} renderEvaluation={message=>{
        const record=draft.evaluations?.find(report=>report.id===message.runId||!!report.reportPath&&message.files?.includes(report.reportPath));
        if(!record?.result||record.resultError)return null;
        return <WorkshopEvaluationResult record={record} zh={zh} onImprove={!reviewId&&!draft.optimizationParent&&!pending&&!running&&canUseAgent(draft.agent)?issue=>improve(record,issue):undefined}
          onEvidence={path=>void openEvaluationEvidence(draft,record,path)}/>;
      }} id={draft.id} agent={draft.agent} agentName={agents.find(agent=>agent.id===draft.agent)?.name} messages={draft.messages.map(message=>({...message,skill:message.skill??(draft.optimizationParent?'optimizer':'creator'),files:message.files??(!draft.sampleFirst&&message.role==='assistant'&&message===draft.messages[draft.messages.length-1]&&!workshopRunning(draft)?draft.files.filter(f=>f.path==='PLAN.md'||f.path===draft.skillFile).map(f=>f.path):undefined)}))} files={draft.files} onRefreshFiles={()=>{setFileReload(value=>value+1);void load(true);}} refreshing={loading||fileLoading} workspace={workspace} onWorkspace={updateWorkspace} content={fileContent} fileLoading={fileLoading} fileError={fileError} onFileRetry={()=>setFileReload(value=>value+1)} notice={closedRound?null:agentStatus==='ready'&&!canUseAgent(draft.agent)?<Alert><AlertTitle>{t('未找到所选智能体的命令','The selected Agent command was not found')}</AlertTitle><AlertDescription>{t('安装后刷新状态，再继续对话。','Install it, refresh its status, then continue.')}<Button variant="link" size="sm" onClick={()=>void loadAgents()}>{t('刷新状态','Refresh status')}</Button></AlertDescription></Alert>:agentStatus==='error'?<Alert><AlertTitle>{t('智能体读取失败','Could not read Agents')}</AlertTitle><AlertDescription><Button variant="link" size="sm" onClick={()=>void loadAgents()}>{t('重新检测智能体','Detect Agents again')}</Button></AlertDescription></Alert>:['failed','interrupted','stopped'].includes(draft.run?.phase??'')?<Alert><AlertTitle>{draft.run?.phase==='failed'?(draft.run.creationTrial?t('试用未完成','Trial did not finish'):draft.run.skill==='evaluator'?t('评估未完成','Evaluation did not finish'):t('本轮创作未完成','This turn did not finish')):draft.run?.phase==='stopped'?t('已停止','Stopped'):t('上次创作已中断','The previous task was interrupted')}</AlertTitle><AlertDescription>{draft.run?.error&&<p className="break-words">{draft.run.error}</p>}{draft.run?.creationTrial?t('点击「用上次的示例再试一次」可重试。','Choose Try the example to retry.'):draft.run?.skill==='evaluator'?t('可在技能详情的评估页查看结果并重试。','View the result and retry in the skill’s evaluation tab.'):t('现有文件已保留，可以继续对话。','Existing files were preserved. Continue the conversation when ready.')}</AlertDescription></Alert>:null} composerReplacement={reviewId?<div className="flex justify-end">{running?<Button variant="outline" onClick={()=>void stop()}>{t('停止评估','Stop evaluation')}</Button>:completedEvaluation?null:<Button variant="outline" onClick={()=>configureEvaluation()}>{t('重新评估','Evaluate again')}</Button>}</div>:closedRound&&optimizationOwner?<div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm text-muted-foreground">{t('正在查看历史对话','Viewing past conversation')}</span>
        <Button disabled={pending||!!running} onClick={()=>navigate({id:optimizationOwner.id,view:'detail',optimization:true})}>{t('返回技能优化','Back to skill optimization')}</Button>
      </div>:undefined}
      evaluationActions={evaluationActions}
      creationActions={draft.approvedSample&&draft.skillFile&&(draft.messages[draft.messages.length-1]?.created||draft.run?.creationTrial&&draft.messages.some(message=>message.created))?[
        ...(draft.approvedSample.input?[{label:t('用上次的示例再试一次','Try the example'),disabled:pending||!!running||!canUseAgent(draft.agent),onSelect:()=>void send(draft,t('用上次的示例再试一次','Try the example'),'chat',false,{skill:'evaluator',creationTrial:true})}]:[]),
        {label:t('查看技能','View skill'),onSelect:()=>navigate({id:draft.id,view:'detail'})},
      ]:undefined}
      onReviewPlan={!closedRound&&draft.stage==='planned'&&planFile&&!running?()=>updateWorkspace({file:'PLAN.md',filesOpen:true}):undefined}
      question={workshopRunning(draft)?draft.run?.question:undefined}
      onAnswer={async answers=>{if(!draft.run?.question)return;await workshop('answer',{id:draft.id,runId:draft.run.id,token:draft.run.question.token,answers});await load();}}
      revisionActions={!closedRound&&!running&&optimizationOwner?[
        ...(candidateReady?[{label:t('采用修改版','Adopt revision'),disabled:pending||!!draft.baselineExample&&!revisionAnswer(draft),onSelect:()=>setRevisionDecisionRequest({round:draft,adopt:true})}]:[]),
        {label:t('保留原版','Keep original'),disabled:pending,onSelect:()=>setRevisionDecisionRequest({round:draft,adopt:false})}
      ]:undefined}
      revisionContent={candidateReady&&!running?<RevisionResult key={draft.id+draft.candidateHash} round={draft} decision={outcomeText} busy={pending} zh={zh}
        onCompare={closedRound?undefined:exampleInput=>void send(draft,t('用同一份输入比较两版。','Compare both versions.'),'chat',false,{skill:'evaluator',compareExample:true,exampleInput})}
        onRetry={closedRound?undefined:()=>void send(draft,t('重试本次比较。','Retry this comparison.'),'chat',false,{skill:'evaluator',agent:draft.baselineExample?.agent,retryExample:true})}/>:outcomeText?<p role="status">{outcomeText}</p>:undefined}
      composerFiles={selectedFiles.length>0&&<AttachmentChips paths={selectedFiles} home={home} zh={zh} disabled={pending} onRemove={path=>changeFiles(draft.id,files=>files.filter(file=>file!==path))}/>}
      modelPicker={<WorkshopModelPicker key={draft.id} agent={draft.agent} agentName={agents.find(item => item.id === draft.agent)?.name} value={chatModel(draft)} onChange={model=>setUnsentModels(previous=>({...previous,[draft.id]:model}))} zh={zh} disabled={pending||!!running||closedRound||!canUseAgent(draft.agent)}/>}
      attachButton={<AttachButton zh={zh} disabled={pending||!!running||closedRound} onClick={()=>void addAttachments(draft.id)}/>}
 sendDisabled={promptMenuOpen} hasPromptContent={hasPromptContent} promptEditor={<WorkshopPrompt hasContent={hasPromptContent} placeholder={canConfirmPlan?t('描述需要调整的内容…','Tell me what to change in the plan…'):undefined} onMenuOpenChange={setPromptMenuOpen} key={draft.id} value={inputs[draft.id]??''} skill={selectedSkills[draft.id]} onChange={(value,skill)=>{updateInput(value);chooseSkill(draft,skill);}} disabled={closedRound||pending||!!running&&running.id!==draft.id||!canUseAgent(draft.agent)} hasSkill={!!draft.skillFile} zh={zh} running={workshopRunning(draft)} onSend={()=>void send(draft,inputs[draft.id]??'')}/>} confirmLabel={creationConfirmation?t('确认并创建','Confirm and create'):draft.pendingSkill==='optimizer'?t('生成修改版','Generate revision'):undefined} input={inputs[draft.id]??''} onInput={updateInput} onSend={()=>void send(draft,inputs[draft.id]??'')} onStop={()=>void stop()} onConfirm={canConfirmPlan?()=>void send(draft,creationConfirmation?t('确认当前方案，创建技能。','Create the skill as proposed.'):t('按当前方案开始构建。','Build the current plan.'),'build'):undefined} running={workshopRunning(draft)} activity={draft.run?.phase==='stopping'?t('正在停止…','Stopping…'):draft.run?.comparing?t('正在比较两个版本的回答…','Comparing answers…'):draft.optimizationParent&&draft.run?.exampleRun?t('正在使用相同输入测试修改版…','Trying the revision on the original input…'):draft.run?.skill==='evaluator'&&!draft.run.creationTrial?(draft.run.exampleRun?(draft.lastTrial?.input?t('正在试用技能…','Trying the skill…'):t('正在准备测试示例…','Preparing the trial case…')):t('正在核对评估依据…','Reviewing the evidence…')):undefined} disabled={closedRound||pending||!!running&&running.id!==draft.id||!canUseAgent(draft.agent)} onCopy={content=>{void navigator.clipboard.writeText(content).then(()=>notifySuccess(t('已复制','Copied'))).catch(reason=>notifyError(String(reason),zh));}} onOpenExternal={url=>void openUrl(url).catch(reason=>notifyError(String(reason),zh))} zh={zh} scrolls={session.scrolls}/>
    </>:<SkillDetail><SkillDetailHeader title={draft.title} description={detailMetadata?.description||skillDescription(draft)||t('暂无描述','No description')} backLabel={screens[screens.length-2]?.view==='workbench'?t('返回工作台','Back to workbench'):t('返回创意工坊','Back to Workshop')} onBack={()=>navigate()} actions={<><Button variant="outline" onClick={()=>start(draft)}><AppWindowIcon data-icon="inline-start"/>{t('工作台','Workbench')}</Button>{draft.skillDirectory&&!draft.optimizationParent?<Button disabled={workshopRunning(draft)} onClick={()=>onInstall(draft.skillDirectory??'',[],(detailMetadata?.name||draft.metadata?.name)?[detailMetadata?.name||draft.metadata?.name||'']:undefined)}><PackagePlusIcon data-icon="inline-start"/>{t('安装技能','Install skill')}</Button>:null}</>}/><SkillDetailMetadata>
      <SkillMetadataField label={t('显示名称','Display name')} icon={<TypeIcon className="size-4" aria-hidden="true" />}>{draft.title}</SkillMetadataField>
      <SkillMetadataField label={t('创作来源','Created with')} icon={<BotIcon className="size-4" aria-hidden="true" />}>
        <span className="inline-flex max-w-full items-center gap-2 align-top"><AgentLogo name={draft.agent} size={16}/>{agents.find(agent=>agent.id===draft.agent)?.name??draft.agent}</span>
      </SkillMetadataField>
      {draft.skillFile && <SkillVersionMetadata label={t('版本','Version')} value={detailMetadata?.version || detailMetadata?.hash || null}
        state={detailLoading ? 'loading' : detailError || detailMetadata?.error ? 'error' : 'ready'} zh={zh} />}
      <SkillMetadataField label={t('技能位置','Skill location')}>
        <DirectoryLink path={draft.skillDirectory ?? draft.directory} home={home} zh={zh} onOpen={() => openFolder(draft, !!draft.skillDirectory)} />
      </SkillMetadataField>
      {detailMetadata?.license && <SkillMetadataField label={t('许可证','License')} icon={<ScaleIcon className="size-4" aria-hidden="true" />}>{detailMetadata.license}</SkillMetadataField>}
      {detailMetadata?.compatibility && <SkillMetadataField label={t('兼容要求','Compatibility')} icon={<InfoIcon className="size-4" aria-hidden="true" />}>{detailMetadata.compatibility}</SkillMetadataField>}
    </SkillDetailMetadata>{draft.skillFile||detailLoading||detailError||report||reportError?<SkillDocument key={`${draft.id}:${screen.optimization?'optimization':screen.review?'review':'preview'}`} content={detailContent} contentError={detailError?<Empty><EmptyHeader><EmptyTitle>{t('技能内容读取失败','Could not read the skill')}</EmptyTitle></EmptyHeader><EmptyContent><Button variant="outline" onClick={()=>setDetailReload(value=>value+1)}>{t('重新读取','Read again')}</Button></EmptyContent></Empty>:undefined} loading={detailLoading} zh={zh} defaultView={screen.optimization?'optimization':screen.review?'review':undefined} additionalViews={[...(draft.skillFile||report||reportError?[{id:'review',label:t('评估','Evaluation'),icon:<ClipboardCheckIcon aria-hidden="true"/>,content:<WorkshopEvaluation draft={draft} sourceHash={sourceHash} legacyReport={report} legacyError={reportError} loading={detailLoading} zh={zh} onImprove={!reviewId&&!draft.optimizationParent&&!pending&&!running&&canUseAgent(draft.agent)?improve:undefined} onStart={configureEvaluation} onStop={()=>void stop()} onRetry={()=>setDetailReload(v=>v+1)} onConversation={()=>start(draft)}/>}]:[]),...(!reviewId&&!draft.optimizationParent&&draft.skillFile?[{
      id:'optimization',label:t('优化','Optimization'),icon:<WandSparklesIcon aria-hidden="true"/>,
      content:<WorkshopOptimization draft={draft} rounds={drafts.filter(r=>r.optimizationParent===draft.id)} zh={zh} onContinue={start} busy={pending||!!running} onEnd={round=>setRevisionDecisionRequest({round,adopt:false})}
        findings={currentReview?.result?.issues.filter(issue=>canImproveIssue(currentReview,issue)).map(issue=><Button key={issue.title} variant="link" size="sm" className="h-auto whitespace-normal text-start" disabled={!canUseAgent(draft.agent)||pending||!!running} onClick={()=>improve(currentReview,issue)}>{issue.title}</Button>)}
        composer={<WorkshopPromptComposer zh={zh} id="optimization-request" agents={agents.filter(a=>visibleAgentIds.includes(a.id))} agent={optimizationAgent} agentDisabled={agentStatus!=='ready'}
          agentLabel={t('负责优化的智能体','Optimization Agent')} onAgent={agent=>setOptimizationChoices(old=>({...old,[draft.id]:{agent,model:draft.modelChoices?.[agent]??null}}))}
          model={optimizationModel} onModel={model=>{if(optimizationAgent)setOptimizationChoices(old=>({...old,[draft.id]:{agent:optimizationAgent,model}}));}}
          inputLabel={t('优化要求','Improvement request')} placeholder={t('描述你希望它怎样改进…','Describe the change you want…')} maxLength={16000}
          value={inputs[optimizationInputKey]??''} onInput={v=>updateInputForRetry(optimizationInputKey,v)} busy={pending||!!running}
          canSubmit={canChooseAgent(optimizationAgent)&&!!inputs[optimizationInputKey]?.trim()} submitLabel={t('开始优化','Start optimization')} showSubmitLabel
          onSubmit={()=>void optimizationAction('optimization-start',draft,undefined,inputs[optimizationInputKey]?.trim())}
          leading={<AttachButton zh={zh} disabled={pending||!!running} onClick={()=>void addAttachments(optimizationInputKey)}/>}
          context={<AttachmentChips zh={zh} home={home} paths={attachments[optimizationInputKey]??[]} disabled={pending||!!running} onRemove={path=>changeFiles(optimizationInputKey,files=>files.filter(f=>f!==path))}/>}
        />}/>
    }]:[])]} onOpenExternal={url=>void openUrl(url).catch(reason=>notifyError(String(reason),zh))}/>:<Empty><EmptyHeader><EmptyTitle>{t('尚未生成技能文件','No skill yet')}</EmptyTitle><EmptyDescription>{t('返回工作台继续创建。','Continue creating in the workbench.')}</EmptyDescription></EmptyHeader></Empty>}</SkillDetail>}
    {revisionDecisionRequest&&decisionOwner&&<AlertDialog open onOpenChange={open=>{if(!open&&!pending)setRevisionDecisionRequest(null);}}><AlertDialogContent>
      <AlertDialogHeader><AlertDialogTitle>{revisionDecisionRequest.adopt?t('采用修改版？','Adopt this revision?'):t('保留原版并结束本次优化？','Keep the original and end this revision?')}</AlertDialogTitle>
        <AlertDialogDescription>{revisionDecisionRequest.adopt?t('将更新工坊作品「'+decisionOwner.title+'」。','Update the workshop skill “'+decisionOwner.title+'”.'):t('本次修改和试用结果会保留在对话记录中。','This revision and its results will remain in the conversation.')}</AlertDialogDescription></AlertDialogHeader>
      <AlertDialogFooter><AlertDialogCancel disabled={pending}>{t('取消','Cancel')}</AlertDialogCancel>
        <AlertDialogAction disabled={pending} onClick={async e=>{e.preventDefault();if(await optimizationAction(revisionDecisionRequest.adopt?'optimization-apply':'optimization-end',decisionOwner,revisionDecisionRequest.round))setRevisionDecisionRequest(null);}}>{revisionDecisionRequest.adopt?t('采用修改版','Adopt revision'):t('保留原版','Keep original')}</AlertDialogAction></AlertDialogFooter>
    </AlertDialogContent></AlertDialog>}
    {evaluationOpen&&draft&&evaluationValue&&<WorkshopEvaluationForm key={draft.id} zh={zh} draft={draft} home={home} busy={pending||!!running} value={evaluationValue}
      agents={agents.filter(a=>visibleAgentIds.includes(a.id)||a.id===draft.agent||a.id===evaluationValue.agent)}
      onChange={patchEvaluation} onClose={()=>setEvaluationOpen(false)} onSubmit={()=>void evaluate()}/>}

    <AlertDialog open={!!deletion} onOpenChange={open=>{if(!open&&!pending)setDeletion(null);}}>
      <AlertDialogContent><AlertDialogHeader>
        <AlertDialogTitle>{deletion?.scope==='conversation'?t('删除这段对话？','Delete this conversation?'):deletion?.item.skillFile?t('删除工坊技能？','Delete workshop skill?'):t('删除工坊草稿？','Delete workshop draft?')}</AlertDialogTitle>
        <AlertDialogDescription>{deletion?.scope==='conversation'
          ?t(`将清除「${deletion.item.title}」的工坊消息、对话中追加的附件副本和续聊记录。技能文件、原始需求及其附件、评估报告会保留。`,`Clear the workshop messages, files attached during the conversation and session for “${deletion.item.title}”. The skill files, original request and evaluations will be kept.`)
          :removalReview?t(`将「${removalReview.title}」的创作目录、对话和评估记录移至废纸篓。`,`Move the creation folder, conversations and evaluations for “${removalReview.title}” to Trash.`):removalError?t('请核对后再删除。','Review before deleting.'):t('正在检查创作目录和安装链接…','Checking workshop files and installation links…')}</AlertDialogDescription>
      </AlertDialogHeader>
      {deletion?.scope==='conversation'&&deletion.item.stage==='planned'&&!deletion.item.planStale&&<p className="text-sm text-muted-foreground">{t('待确认的方案需要在新对话中重新生成。','Generate a new plan to confirm it in a new conversation.')}</p>}
      {removalReview&&<div className="max-h-[40vh] space-y-2 overflow-auto text-sm">
        <p className="break-all font-mono text-xs text-muted-foreground">{displayHomePath(removalReview.roots[0],home)}</p>
        {removalReview.roots.length>1&&<p>{t(`同时移除 ${removalReview.roots.length-1} 次优化记录及对应的修改版文件。`,`Includes ${removalReview.roots.length-1} related optimization rounds and their candidate files.`)}</p>}
        {removalReview.links.length>0&&<><p>{t('以下安装位置链接到该创作，移走后将无法使用：','These installations link to this creation and will stop working:')}</p><ul>{removalReview.links.map(path=><li key={path} className="break-all font-mono text-xs">{displayHomePath(path,home)}</li>)}</ul></>}
        {removalReview.unchecked.length>0&&<details><summary>{t('部分安装位置无法检查','Some installation locations could not be checked')}</summary>{removalReview.unchecked.map(path=><p key={path} className="break-all text-xs">{displayHomePath(path,home)}</p>)}</details>}
      </div>}
      {removalError&&<p role="alert" className="text-sm text-destructive">{removalError}</p>}
      <AlertDialogFooter><AlertDialogCancel disabled={pending}>{t('取消','Cancel')}</AlertDialogCancel>
        {deletion?.scope==='creation'&&!removalReview&&removalError?<Button onClick={()=>{setRemovalError('');setReviewAttempt(value=>value+1);}}>{t('重新检查','Check again')}</Button>:
        <AlertDialogAction variant="destructive" disabled={pending||!!running||deletion?.scope==='creation'&&!removalReview} onClick={event=>{event.preventDefault();void confirmDelete();}}>
          {deletion?.scope==='conversation'?t('删除对话','Delete conversation'):t('移至废纸篓','Move to Trash')}
        </AlertDialogAction>}
      </AlertDialogFooter></AlertDialogContent>
    </AlertDialog>
    <AlertDialog open={discard} onOpenChange={setDiscard}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{t('放弃未保存的内容？','Discard unsaved changes?')}</AlertDialogTitle><AlertDialogDescription>{t('创作信息的修改尚未保存。','Changes to the creation have not been saved.')}</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>{t('继续编辑','Keep editing')}</AlertDialogCancel><AlertDialogAction onClick={()=>{setDiscard(false);setForm(null);}}>{t('放弃修改','Discard changes')}</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
    <Modal compact open={!!form} layout={form?.id?'form':'prompt'} title={form?.id?t('编辑信息','Edit information'):t('你想创建什么技能？','What skill would you like to create?')}
      description={form?.id?undefined:t('描述技能的用途和要求，确认方案后开始创建。','Describe what it should do. You’ll confirm the idea before it’s created.')} busy={pending} onClose={closeForm}>{form&&(form.id?<FieldGroup>
      <Field><FieldLabel htmlFor="workshop-title">{t('显示名称','Display name')}</FieldLabel><Input autoComplete="off" autoFocus id="workshop-title" maxLength={80} value={form.title} disabled={pending} onChange={event=>setForm({...form,title:event.target.value})}/></Field>
      <Field><FieldLabel htmlFor="workshop-description">{t('描述','Description')}</FieldLabel><Textarea autoComplete="off" id="workshop-description" rows={4} className="min-h-24" maxLength={1000} required={form.fileDescription!==undefined} value={form.description??''} disabled={pending} onChange={event=>setForm({...form,description:event.target.value})}/>
        {form.fileDescription!==undefined&&<FieldDescription>{t('保存后会更新技能文件中的描述，供智能体读取。','Saving updates the description that Agents read from the skill file.')}</FieldDescription>}</Field>
        <ModalActions><Button variant="outline" disabled={pending} onClick={closeForm}>{t('取消','Cancel')}</Button><Button disabled={pending||!form.title.trim()||form.fileDescription!==undefined&&!form.description?.trim()} onClick={()=>void submitForm()}>{pending&&<LoaderCircleIcon data-icon="inline-start" className="animate-spin motion-reduce:animate-none"/>}{t('保存','Save')}</Button></ModalActions>
      </FieldGroup>:<div className="flex min-w-0 flex-col gap-2">
        <WorkshopPromptComposer zh={zh} agents={visibleAgentIds.flatMap(id=>agents.filter(agent=>agent.id===id))}
          agent={creationAgent} agentLabel={t('创建技能的智能体','Creation Agent')} agentDisabled={agentStatus!=='ready'} onAgent={agent=>setForm({...form,agent,model:null})} model={form.model} onModel={model=>setForm({...form,model})}
          id="workshop-brief" inputLabel={t('需求描述','Skill request')} maxLength={8000} value={form.brief}
          placeholder={t('例如，按照项目的代码规范审查 PR','For example, turn interview notes into follow-up questions')} onInput={brief=>setForm({...form,brief})}
          busy={pending} canSubmit={canStart} submitLabel={t('开始对话','Start conversation')} onSubmit={()=>void submitForm()}
          context={<AttachmentChips paths={form.attachments??[]} home={home} zh={zh} disabled={pending} onRemove={path=>setForm({...form,attachments:form.attachments?.filter(file=>file!==path)})}/>}
          leading={<AttachButton zh={zh} disabled={pending} onClick={()=>void addAttachments()}/>}
        />
        {running?<FieldDescription>{t('已有对话正在运行，结束后即可开始。','A conversation is running. Start when it finishes.')}</FieldDescription>
          :agentStatus==='loading'?<FieldDescription>{t('正在检测智能体…','Detecting Agents…')}</FieldDescription>
          :agentStatus==='error'?<FieldDescription>{t('智能体检测失败。','Could not detect Agents.')}</FieldDescription>
          :!defaultAgent?<FieldDescription>{agents.some(agent=>agent.available)
            ? t('请在「设置 → 智能体」中显示已安装且支持创作的智能体。','Show a supported installed Agent in Settings → Agents.')
            : t('未检测到可用于创作的智能体。安装后，请点击「重新检测」。','No supported Agent detected. Install one, then check again.')}</FieldDescription>:null}
        {agentStatus!=='loading'&&!defaultAgent&&<Button variant="link" size="sm" onClick={()=>void loadAgents()}>{t('重新检测','Check again')}</Button>}
      </div>)}</Modal>
  </section>;
}
