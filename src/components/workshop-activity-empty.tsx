import type { ReactNode } from 'react';
import { Button } from './ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from './ui/empty';

export function WorkshopActivityEmpty({ icon, title, description, action, onStart, disabled }: {
  icon: ReactNode; title: string; description: string; action: string; onStart: () => void; disabled: boolean;
}) {
  return <Empty className="min-h-72 py-12">
    <EmptyHeader>
      <EmptyMedia variant="icon">{icon}</EmptyMedia>
      <EmptyTitle>{title}</EmptyTitle>
      <EmptyDescription>{description}</EmptyDescription>
    </EmptyHeader>
    <EmptyContent><Button disabled={disabled} onClick={onStart}>{action}</Button></EmptyContent>
  </Empty>;
}
