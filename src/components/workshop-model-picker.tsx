import {useEffect, useState} from 'react';
import {Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue} from './ui/select';
import {workshop, type WorkshopAgentId, type WorkshopModel} from '@/lib/workshop';

const choiceKey = (model: WorkshopModel) => JSON.stringify([model.provider ?? '', model.id]);
const catalogs = new Map<WorkshopAgentId, WorkshopModel[]>();
const requests = new Map<WorkshopAgentId, Promise<WorkshopModel[]>>();

function loadCatalog(agent: WorkshopAgentId) {
  const pending = requests.get(agent);
  if (pending) return pending;
  const request = workshop<WorkshopModel[]>('models', {agent}).then(models => {
    catalogs.set(agent, models);
    return models;
  }).finally(() => requests.delete(agent));
  requests.set(agent, request);
  return request;
}

export function WorkshopModelPicker({agent, agentName, value, onChange, disabled, zh}: {
  agent: WorkshopAgentId; agentName?: string; value?: WorkshopModel|null; onChange: (value: WorkshopModel|null) => void; disabled: boolean; zh: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<'loading'|'ready'|'error'>('loading');
  const models = catalogs.get(agent);
  useEffect(() => {
    if (!open || models) return;
    let active = true;
    setStatus('loading');
    loadCatalog(agent).then(
      () => { if (active) setStatus('ready'); },
      () => { if (active) setStatus('error'); },
    );
    return () => { active = false; };
  }, [agent, open, models]);

  const labels = new Map<string, number>();
  for (const model of models ?? []) labels.set(model.label, (labels.get(model.label) ?? 0) + 1);
  const defaultLabel = zh ? '默认' : 'Default';
  const title = zh ? '选择模型' : 'Choose model';
  const selectedName = value ? (agent === 'pi' ? value.id : value.label) : defaultLabel;
  const row = 'h-8 rounded-lg px-2.5 pr-8 whitespace-nowrap hover:bg-accent hover:text-accent-foreground';
  return <Select open={open} onOpenChange={setOpen} disabled={disabled} value={value ? choiceKey(value) : 'default'} onValueChange={key => {
    if (key === 'default') onChange(null);
    else {
      const item = models?.find(model => choiceKey(model) === key);
      if (item) onChange(item);
    }
  }}>
    <SelectTrigger aria-label={title} title={value?.provider ? value.provider + ' / ' + value.id : selectedName} size="sm" className="workshop-model-trigger min-w-0 max-w-48 rounded-full border-transparent bg-transparent px-2.5 font-normal text-muted-foreground data-[size=sm]:rounded-full data-[state=open]:bg-muted">
      <SelectValue><span className="block truncate">{selectedName}</span></SelectValue>
    </SelectTrigger>
    <SelectContent side="top" align="end" sideOffset={6} className="workshop-model-menu w-max min-w-[min(16rem,85vw)] max-w-[min(32rem,calc(100vw-1.5rem),var(--radix-select-content-available-width))]">
      <SelectGroup>
        <SelectLabel className="px-2.5 py-1.5">{agentName ? (zh ? agentName + ' 模型' : agentName + ' models') : title}</SelectLabel>
        <SelectItem className={row} value="default" textValue={defaultLabel}>
          <span className="font-medium">{defaultLabel}</span>
        </SelectItem>
      </SelectGroup>
      <SelectSeparator />
      <SelectGroup>
        {models?.map(model => {
          const name = agent === 'pi' ? model.id : model.label;
          const detail = model.provider ?? ((labels.get(name) ?? 0) > 1 ? model.id : '');
          const fullName = [name, detail, model.label !== name && model.label].filter(Boolean).join(' · ');
          return <SelectItem className={row} key={choiceKey(model)} value={choiceKey(model)} textValue={fullName} title={fullName}>
            <span className="min-w-0 truncate">{name}</span>
            {detail && <span className="ml-auto max-w-[45%] shrink-0 truncate text-xs text-muted-foreground">{detail}</span>}
          </SelectItem>;
        })}
      </SelectGroup>
      {!models?.length && <p role="status" className="px-3.5 pb-2 text-xs text-muted-foreground">
        {models ? (zh ? 'Agent 未提供模型列表。' : 'The Agent returned no models.')
          : status === 'error' ? (zh ? '模型列表读取失败，重新打开可重试。' : 'Could not load models. Reopen to retry.')
          : (zh ? '正在加载模型…' : 'Loading models…')}
      </p>}
    </SelectContent>
  </Select>;
}
