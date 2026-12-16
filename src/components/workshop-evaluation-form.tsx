import { Modal } from './modal';
import { WorkshopPromptComposer } from './workshop-prompt-composer';
import { AttachmentChips, AttachButton, pickWorkshopFiles } from './workshop-attachments';
import { FieldDescription } from './ui/field';
import { notifyError } from '@/lib/notifications';
import type { WorkshopAgent, WorkshopDraft, WorkshopEvaluationInput } from '@/lib/workshop';

export function initialEvaluation(draft: WorkshopDraft): WorkshopEvaluationInput {
  const previous = [...(draft.evaluations??[])].reverse().find(record => record.phase === 'complete' && record.result);
  const agent=previous?.agent??draft.agent;
  return { agent, model:draft.modelChoices?.[agent]??null, focus: '', attachments: [] };
}

export function evaluationSubmission(value: WorkshopEvaluationInput, zh: boolean) {
  return {
    agent: value.agent, model:value.model??null, autoEvaluate: true, attachments: value.attachments,
    message: value.focus.trim() || (zh ? '评估这个技能的实际表现。' : 'Evaluate how this skill performs.'),
    expectation: value.focus.trim(),
  };
}

export function WorkshopEvaluationForm({zh, draft, agents, value, home = '', busy, onChange, onClose, onSubmit}: {
  zh: boolean; draft: WorkshopDraft; agents: WorkshopAgent[]; value: WorkshopEvaluationInput; home?: string; busy: boolean;
  onChange: (patch: Partial<WorkshopEvaluationInput>) => void; onClose: () => void; onSubmit: () => void;
}) {
  const t = (cn: string, en: string) => zh ? cn : en;
  const available = agents.some(item => item.id === value.agent && item.available);
  async function attach() {
    try {
      const files = await pickWorkshopFiles(zh);
      if (files?.length) onChange({ attachments: [...new Set([...value.attachments, ...files])] });
    } catch (reason) {
      notifyError(String(reason), zh, undefined, t('无法选择附件，请重试。','Could not select attachments. Try again.'));
    }
  }
  return <Modal compact open layout="prompt" title={t('评估「'+draft.title+'」','Evaluate '+draft.title)}
    description={t('描述你希望重点评估的内容。','Describe what you would like this evaluation to focus on.')} busy={busy} onClose={onClose}>
    <div className="flex min-w-0 flex-col gap-2">
      <WorkshopPromptComposer zh={zh} agents={agents} agent={value.agent} agentLabel={t('评估智能体','Evaluation Agent')}
        model={value.model} onModel={model=>onChange({model})} onAgent={agent=>onChange({agent,model:draft.modelChoices?.[agent]??null})} busy={busy} canSubmit={available}
        id="evaluation-focus" inputLabel={t('评估重点','Evaluation request')} maxLength={16000}
        placeholder={t('例如，检查生成的内容是否准确、完整，能否直接使用。','For example, which parts of the result can I use directly, and which should I double-check?')}
        value={value.focus} onInput={focus=>onChange({focus})} submitLabel={t('开始评估','Start evaluation')} showSubmitLabel onSubmit={onSubmit}
        context={<AttachmentChips paths={value.attachments} home={home} zh={zh} disabled={busy}
          onRemove={file=>onChange({attachments:value.attachments.filter(path=>path!==file)})}/>}
        leading={<AttachButton zh={zh} disabled={busy} onClick={()=>void attach()}/>}
      />
      {!available && <FieldDescription role="status">{t('请选择可用的智能体。','Choose an available Agent.')}</FieldDescription>}
    </div>
  </Modal>;
}
