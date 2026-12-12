import type { ReactNode, Ref } from 'react';
import { ArrowUpIcon, LoaderCircleIcon } from 'lucide-react';
import { WorkshopModelPicker } from './workshop-model-picker';
import { AgentLogo } from './agent-logo';
import { Hint } from './hint';
import { Button } from './ui/button';
import { Card, CardContent } from './ui/card';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { Textarea } from './ui/textarea';
import type { WorkshopAgent, WorkshopAgentId, WorkshopModel } from '@/lib/workshop';

type ComposerProps = {
  zh: boolean;
  agents: WorkshopAgent[];
  agent: WorkshopAgentId | '';
  agentLabel: string;
  model?:WorkshopModel|null;
  onModel:(model:WorkshopModel|null)=>void;
  agentDisabled?: boolean;
  modelDisabled?: boolean;
  onAgent: (id: WorkshopAgentId) => void;
  id: string;
  inputRef?: Ref<HTMLTextAreaElement>;
  inputLabel: string;
  placeholder: string;
  value: string;
  maxLength: number;
  onInput: (value: string) => void;
  busy: boolean;
  canSubmit: boolean;
  submitLabel: string;
  showSubmitLabel?: boolean;
  onSubmit: () => void;
  context?: ReactNode;
  leading: ReactNode;
};

export function WorkshopPromptComposer({
  zh, agents, agent, agentLabel, agentDisabled, modelDisabled=agentDisabled, onAgent, model,onModel,id, inputRef, inputLabel,
  placeholder, value, maxLength, onInput, busy, canSubmit, submitLabel, showSubmitLabel, onSubmit, context, leading,
}: ComposerProps) {
  return <Card variant="composer" size="sm" className="workshop-composer"><CardContent className="flex flex-col gap-2">
    {context}
    <Textarea ref={inputRef} id={id} aria-label={inputLabel} autoFocus autoComplete="off"
      variant="plain" className="min-h-16 max-h-[22dvh] resize-none bg-transparent text-base"
      rows={3} maxLength={maxLength} placeholder={placeholder} disabled={busy}
      value={value} onChange={event => onInput(event.target.value)} onKeyDown={event => {
        if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        if (canSubmit && !busy) onSubmit();
      }}/>
    <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-2">
      <div className="flex min-w-0 items-center gap-1">{leading}
        <Select value={agent} disabled={busy || agentDisabled} onValueChange={value => {
          const item = agents.find(item => item.id === value && item.available);
          if (item) onAgent(item.id);
        }}>
          <SelectTrigger size="sm" aria-label={agentLabel} className="max-w-full border-transparent bg-transparent px-1.5 font-normal text-muted-foreground"><SelectValue placeholder={zh ? '选择智能体' : 'Choose an Agent'}/></SelectTrigger>
          <SelectContent side="top" sideOffset={4}><SelectGroup>{agents.map(item => <SelectItem key={item.id} value={item.id} disabled={!item.available}>
            <AgentLogo name={item.id} size={16}/>{item.name}{!item.available && (zh ? ' · 未安装' : ' · Not installed')}
          </SelectItem>)}</SelectGroup></SelectContent>
        </Select>
      </div>
      <div className="flex min-w-0 items-center justify-end gap-2">
        {agent&&<WorkshopModelPicker key={agent} agent={agent} agentName={agents.find(item => item.id === agent)?.name} value={model} onChange={onModel} zh={zh} disabled={busy||!!modelDisabled||!agents.some(a=>a.id===agent&&a.available)}/>}
        <Hint text={submitLabel + ' · Enter'}><Button className="shrink-0" size={showSubmitLabel ? "sm" : "icon"} aria-label={submitLabel} disabled={busy || !canSubmit} onClick={onSubmit}>
        {busy ? <LoaderCircleIcon className="animate-spin motion-reduce:animate-none"/> : !showSubmitLabel && <ArrowUpIcon/>}
        {showSubmitLabel && submitLabel}
        </Button></Hint>
      </div>
    </div>
  </CardContent></Card>;
}
