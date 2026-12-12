import { useLayoutEffect, useRef, useState } from "react";
import { GitBranchIcon } from "lucide-react";
import { Hint } from "@/components/hint";
import { SkillDetailField, SkillVersionMetadata } from "@/components/skill-detail";
import { VersionValue } from "@/components/version-value";
import {
  DropdownMenuGroup, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { compareCommits, updateSourceLabel, type ReviewedUpdate, type UpdateOrigin } from "@/lib/skill-updates";
import { displayHomePath } from "@/lib/upstream";

type Choice = { value: string; label: string };

export function UpdateSourceChoices({ types, sources, value, onChange, zh }: {
  types: Choice[]; sources: Choice[]; value: string; onChange: (value: string) => void; zh: boolean;
}) {
  const choices = (options: Choice[], label: string) => <DropdownMenuGroup>
    <DropdownMenuLabel>{label}</DropdownMenuLabel>
    <DropdownMenuRadioGroup value={value} onValueChange={onChange} aria-label={label}>
      {options.map(option => <DropdownMenuRadioItem key={option.value} value={option.value}>
        <span className="min-w-0 whitespace-normal [overflow-wrap:anywhere]">{option.label}</span>
      </DropdownMenuRadioItem>)}
    </DropdownMenuRadioGroup>
  </DropdownMenuGroup>;
  return <>
    {choices(types, sources.length ? (zh ? "来源类型" : "Source type") : (zh ? "来源" : "Source"))}
    {!!sources.length && <><DropdownMenuSeparator />{choices(sources, zh ? "安装来源" : "Installation source")}</>}
  </>;
}

// Switching scope, refreshing, or starting a write supersedes an outstanding read.
export function useUpdateCheck(context: string) {
  const generation = useRef(0);
  const [checking, setChecking] = useState(false);
  useLayoutEffect(() => {
    setChecking(false);
    return () => { generation.current++; };
  }, [context]);
  async function check(read: (current: () => boolean) => Promise<void>) {
    const id = ++generation.current;
    const current = () => id === generation.current;
    setChecking(true);
    try { await read(current); }
    finally { if (current()) setChecking(false); }
  }
  return { checking, check };
}

function trackingRef(origin: UpdateOrigin, zh: boolean) {
  return origin.ref || (zh ? "默认分支" : "Default branch");
}

export function UpdateMetadata({ origin, zh }: { origin?: UpdateOrigin | null; zh: boolean }) {
  if (!origin || !["github", "git", "gitlab"].includes(origin.kind)) return null;
  return <>
    {origin.commit && <SkillVersionMetadata label={zh ? "安装提交" : "Installed commit"} value={origin.commit} state="ready" zh={zh} />}
    <SkillDetailField icon={GitBranchIcon} label={zh ? "跟踪分支、标签或提交" : "Tracked branch, tag or commit"}>
      {trackingRef(origin, zh)}
    </SkillDetailField>
  </>;
}

export function Revision({ value, zh }: { value?: string | null; zh: boolean }) {
  return <Hint text={value ?? undefined} focusable><span className="font-mono tabular-nums">
    <VersionValue value={value ?? null} zh={zh} />
  </span></Hint>;
}

export function UpdateReviewList({ items, home, zh, onCompare }: {
  items: ReviewedUpdate[]; home: string; zh: boolean; onCompare: (url: string) => void;
}) {
  return <dl aria-label={zh ? "版本更新" : "Version updates"} className="grid min-w-0 gap-4 text-sm">
    {items.map(item => {
      const { origin } = item;
      const url = origin && compareCommits(origin, item.latestCommit);
      const git = origin && ["github", "git", "gitlab"].includes(origin.kind);
      return <div key={item.name} className="grid min-w-0 gap-1 [overflow-wrap:anywhere]">
        <dt className="font-medium">{item.name}</dt>
        <dd className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          <span>{zh ? "内容版本" : "Content version"}</span>
          <Revision value={item.currentRevision} zh={zh} /><span>→</span><Revision value={item.latestRevision} zh={zh} />
        </dd>
        {origin && <dd className="text-xs text-muted-foreground">{updateSourceLabel(origin, home)}{git && <> · {trackingRef(origin, zh)}</>}</dd>}
        {git && (origin.commit || item.latestCommit) && <dd className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          <span>{zh ? "提交" : "Commit"}</span>
          <Revision value={origin.commit} zh={zh} /><span>→</span><Revision value={item.latestCommit} zh={zh} />
          {url && <a className="skill-metadata-link" href={url} onClick={event => { event.preventDefault(); onCompare(url); }}>
            {zh ? "对比提交" : "Compare commits"}
          </a>}
        </dd>}
        {item.paths.map(path => <dd key={path} className="font-mono text-xs text-muted-foreground">{displayHomePath(path, home)}</dd>)}
        {item.localState === "modified" && <dd className="text-xs text-destructive">{zh ? "更新会覆盖本地修改" : "Local edits will be overwritten"}</dd>}
        {item.localState === "unverified" && <dd className="text-xs text-muted-foreground">{zh ? "无法确认是否有本地修改" : "Local changes could not be verified"}</dd>}
      </div>;
    })}
  </dl>;
}
