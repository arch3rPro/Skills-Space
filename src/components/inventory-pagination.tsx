import { useId, useRef, useState, type FormEvent } from 'react';
import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field, FieldLabel } from '@/components/ui/field';
import { NativeSelect, Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

export function InventoryPagination({ page, pages, size, onPage, onSize, zh, embedded = false, pageDisabled = false, sizeDisabled = pageDisabled, label }: {
  page: number;
  pages: number | null;
  size: number;
  onPage: (page: number) => void;
  onSize: (size: number) => void;
  zh: boolean;
  embedded?: boolean;
  pageDisabled?: boolean;
  sizeDisabled?: boolean;
  label?: string;
}) {
  const [jumpPage, setJumpPage] = useState('');
  const jumpId = useId();
  const jumpInput = useRef<HTMLInputElement>(null);
  const current = pages === null ? page : Math.min(page, pages);
  const t = (cn: string, en: string) => zh ? cn : en;
  function changePage(next: number) {
    setJumpPage('');
    onPage(next);
  }
  function submitJump(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = jumpInput.current;
    if (!input || pages === null || pageDisabled) return;
    input.setCustomValidity('');
    if (!input.validity.valid) {
      const message = pages === 1
        ? t('当前只有 1 页，请输入 1。', 'There is only one page. Enter 1.')
        : t(`请输入 1 到 ${pages} 之间的整数页码。`, `Enter a whole page number between 1 and ${pages}.`);
      input.setCustomValidity(message);
      input.reportValidity();
      return;
    }
    changePage(input.valueAsNumber);
  }
  return <nav className="inventory-pagination sticky bottom-0 z-10 mx-auto mt-auto flex w-fit max-w-full shrink-0 flex-wrap items-center justify-center gap-3 rounded-xl bg-popover/80 px-3 py-2 text-popover-foreground backdrop-blur-md" aria-label={label ?? t('技能分页', 'Skill pages')}>
    {embedded ? <NativeSelect className="border-transparent bg-transparent" value={size} disabled={sizeDisabled} aria-label={t('每页数量', 'Items per page')} onChange={event => onSize(Number(event.target.value))}>
      {[12, 24, 48].map(value => <option key={value} value={value}>{t(`${value} 项 / 页`, `${value} / page`)}</option>)}
    </NativeSelect> : <Select value={String(size)} disabled={sizeDisabled} onValueChange={value => onSize(Number(value))}><SelectTrigger className="border-transparent bg-transparent" aria-label={t('每页数量', 'Items per page')}><SelectValue /></SelectTrigger><SelectContent><SelectGroup>{[12, 24, 48].map(value => <SelectItem key={value} value={String(value)}>{t(`${value} 项 / 页`, `${value} / page`)}</SelectItem>)}</SelectGroup></SelectContent></Select>}
    <Button size="icon" variant="ghost" aria-label={t('上一页', 'Previous page')} disabled={pages === null || current <= 1 || pageDisabled} onClick={() => changePage(current - 1)}><ChevronLeftIcon aria-hidden="true" /></Button>
    <span className="text-sm tabular-nums text-muted-foreground">{current} / {pages ?? '—'}</span>
    <Button size="icon" variant="ghost" aria-label={t('下一页', 'Next page')} disabled={pages === null || current >= pages || pageDisabled} onClick={() => changePage(current + 1)}><ChevronRightIcon aria-hidden="true" /></Button>
    <form className="flex items-center gap-2" noValidate onSubmit={submitJump}>
      <Field orientation="horizontal">
        <FieldLabel htmlFor={jumpId} className="sr-only">{t('跳转页码', 'Go to page')}</FieldLabel>
        <Input ref={jumpInput} id={jumpId} className="w-16 [appearance:textfield] border-transparent bg-transparent text-center enabled:hover:bg-muted disabled:bg-transparent [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none" type="number" inputMode="numeric" min={1} max={pages ?? undefined} step={1} required value={jumpPage} placeholder={t('页码', 'Page')} disabled={pageDisabled || pages === null}
          onChange={event => { event.currentTarget.setCustomValidity(''); setJumpPage(event.currentTarget.value); }} />
        <Button size="sm" variant="ghost" type="submit" disabled={pageDisabled || pages === null || !jumpPage}>{t('跳转', 'Go')}</Button>
      </Field>
    </form>
  </nav>;
}
