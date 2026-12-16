import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { CircleAlertIcon, FilePenLineIcon, FingerprintIcon, GitBranchIcon, GitCommitHorizontalIcon } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Button } from "@/components/ui/button";
import { Modal, ModalActions } from "@/components/modal";
import { errorSummary } from "@/lib/error-summary";
import { InventoryToolbarSearch } from "@/components/inventory-toolbar";
import { Hint } from "@/components/hint";
import { SkillDetailField, SkillVersionMetadata } from "@/components/skill-detail";
import { VersionValue, type VersionReadState } from "@/components/version-value";
import {
  DropdownMenuGroup, DropdownMenuLabel, DropdownMenuPortal, DropdownMenuRadioGroup, DropdownMenuRadioItem,
  DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { compareCommits, updateSourceLabel, type ReviewedUpdate, type UpdateOrigin, type UpdateFilter, type UpdateFilterCounts } from "@/lib/skill-updates";
import { displayHomePath, type UpdateStatus } from "@/lib/upstream";

type Choice = { value: string; label: string };

type SourceChoicesProps = {
  types: Choice[]; sources: Choice[]; value: string; onChange: (value: string) => void; zh: boolean;
};

function InstallationSources({ sources, value, onChange, zh }: Omit<SourceChoicesProps, "types">) {
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const label = zh ? "安装来源" : "Installation source";
  const searchLabel = zh ? "搜索安装来源" : "Search installation sources";
  const needle = query.trim().toLowerCase();
  const matches = needle ? sources.filter(option => option.label.toLowerCase().includes(needle)) : sources;
  const selected = sources.find(option => option.value === value);
  return <DropdownMenuSub onOpenChange={() => setQuery("")}>
    <DropdownMenuSubTrigger>
      <span className="min-w-0 flex-1">
        {label}
        {selected && <span className="mt-0.5 block max-w-60 whitespace-normal text-xs text-muted-foreground [overflow-wrap:anywhere]">{selected.label}</span>}
      </span>
    </DropdownMenuSubTrigger>
    <DropdownMenuPortal>
      <DropdownMenuSubContent aria-label={label} collisionPadding={8} sideOffset={4}
        className="flex max-h-[min(24rem,var(--radix-dropdown-menu-content-available-height))] w-[min(22rem,calc(100vw-2rem))] flex-col"
        onFocus={event => {
          if (event.target === event.currentTarget) {
            event.preventDefault();
            search.current?.focus();
          }
        }}>
        <div className="p-1" onKeyDown={event => {
          // Let the input handle text editing instead of the menu's typeahead.
          if (event.key === "Escape" || event.key === "Tab" || (event.key === "ArrowLeft" && !query)) return;
          event.stopPropagation();
          if (event.nativeEvent.isComposing) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const items = results.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]');
            if (items?.length) items[event.key === "ArrowDown" ? 0 : items.length - 1].focus();
          }
        }}>
          <InventoryToolbarSearch inputRef={search} label={searchLabel} placeholder={searchLabel} value={query} onChange={setQuery} />
        </div>
        <DropdownMenuRadioGroup ref={results} className="overflow-y-auto" aria-label={label} value={value} onValueChange={onChange}>
          {matches.map((option, index) => <DropdownMenuRadioItem key={option.value} value={option.value}
            onKeyDown={event => {
              if (index === 0 && event.key === "ArrowUp") {
                event.preventDefault();
                search.current?.focus();
              }
            }}>
            <span className="min-w-0 whitespace-normal [overflow-wrap:anywhere]">{option.label}</span>
          </DropdownMenuRadioItem>)}
          {!matches.length && <div role="status" className="px-2 py-3 text-sm text-muted-foreground">
            {zh ? "没有匹配的安装来源" : "No matching installation sources"}
          </div>}
        </DropdownMenuRadioGroup>
      </DropdownMenuSubContent>
    </DropdownMenuPortal>
  </DropdownMenuSub>;
}

export function UpdateSourceChoices({ types, sources, value, onChange, zh }: SourceChoicesProps) {
  const label = zh ? "来源类型" : "Source type";
  return <DropdownMenuGroup>
    <DropdownMenuLabel>{label}</DropdownMenuLabel>
    <DropdownMenuRadioGroup value={value} onValueChange={onChange} aria-label={label}>
      {types.map(option => <DropdownMenuRadioItem key={option.value} value={option.value}>
        <span className="min-w-0 whitespace-normal [overflow-wrap:anywhere]">{option.label}</span>
      </DropdownMenuRadioItem>)}
    </DropdownMenuRadioGroup>
    {!!sources.length && <>
      <DropdownMenuSeparator />
      <InstallationSources sources={sources} value={value} onChange={onChange} zh={zh} />
    </>}
  </DropdownMenuGroup>;
}

type FailedCheck = { name: string; installation: string; message?: string };

export function UpdateQuickFilters({ counts, active, onChange, zh, disabled, children }: {
  counts: UpdateFilterCounts; active: UpdateFilter; onChange: (value: UpdateFilter) => void;
  zh: boolean; disabled: boolean; children?: ReactNode;
}) {
  if (!counts.available && !counts.modified && !counts.issues) return null;
  const labels: Record<UpdateFilter, string> = {
    all: zh ? "全部" : "All", available: zh ? "可更新" : "Updates available",
    modified: zh ? "本地修改" : "Local changes", issues: zh ? "更新异常" : "Update issues",
  };
  const options: UpdateFilter[] = ["all", "available", "modified", "issues"];
  return <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-2">
    <ToggleGroup type="single" size="xs" className="segmented-control min-w-0 shrink-0 overflow-x-auto"
      aria-label={zh ? "更新筛选" : "Filter by update"} disabled={disabled} value={active}
      onValueChange={value => onChange(options.find(key => key === value) ?? "all")}>
      {options.map(key => counts[key] > 0 && <ToggleGroupItem key={key} value={key} className="shrink-0 gap-1.5">
        {labels[key]}<span className="tabular-nums text-muted-foreground">{counts[key]}</span>
      </ToggleGroupItem>)}
    </ToggleGroup>
    {active === "issues" && children}
  </div>;
}

export function UpdateCardStatus({ entry, zh, onViewDiff }: {
  onViewDiff?: () => void;
  entry?: Pick<UpdateStatus, "status" | "localState"> & { message?: string }; zh: boolean;
}) {
  if (!entry) return null;
  const modified = zh ? "本地修改" : "Local changes";
  const viewDiff = zh ? "查看本地修改" : "View local changes";
  const missing = entry.status === "removed";
  const issue = missing ? (zh ? "来源中找不到" : "Missing upstream") : (zh ? "检查失败" : "Check failed");
  return <>
    {entry.localState === "modified" && (onViewDiff ? <Hint text={viewDiff}>
      <Button type="button" size="icon-xs" variant="ghost" aria-label={viewDiff} onClick={onViewDiff}>
        <FilePenLineIcon aria-hidden="true" />
      </Button>
    </Hint> : <Hint text={modified} focusable>
      <span className="inline-flex shrink-0 text-muted-foreground"><FilePenLineIcon className="size-4" aria-hidden="true" />
        <span className="sr-only">{modified}</span></span>
    </Hint>)}
    {(missing || entry.status === "unknown") && <Hint focusable text={missing
      ? (zh ? "来源中已找不到此技能，本地文件已保留。" : "The source no longer lists this skill. Local files were kept.")
      : checkFailureReason(entry.message ?? "", zh)}>
      <span className="inline-flex shrink-0 items-center gap-1 text-xs text-destructive">
        <CircleAlertIcon className="size-3.5" aria-hidden="true" />{issue}
      </span>
    </Hint>}
  </>;
}

function checkFailureReason(message: string, zh: boolean) {
  if (/Cannot read discovery index/.test(message)) return zh ? "无法读取网站的技能列表。" : "Could not read the website’s skill list.";
  if (/Duplicate skill name in the index/.test(message)) return zh ? "网站列出了多个同名技能。" : "The website lists multiple skills with this name.";
  if (/Could not read the published skill files/.test(message)) return zh ? "网站提供的技能文件不完整或无法读取。" : "The published files are incomplete or unreadable.";
  if (/Skill no longer published|removed or renamed/.test(message)) return zh ? "来源中找不到这个技能，可能已改名或移除。" : "The skill may have been renamed or removed.";
  if (/No such file or directory|os error 2/.test(message)) return zh ? "找不到来源目录或技能文件。" : "The source folder or skill file is missing.";
  return errorSummary(message, zh) ?? (zh ? "无法核对来源，请检查安装来源和网络连接。" : "Check the installation source and network connection.");
}

export function UpdateCheckFailures({ failures, disabled, retry, zh }: {
  failures: FailedCheck[]; disabled: boolean; retry: (ids: string[]) => void; zh: boolean;
}) {
  const [open, setOpen] = useState(false);
  if (!failures.length) return null;
  const label = zh ? failures.length + " 项检查失败" : failures.length + " checks failed";
  return <>
    <Button variant="outline" aria-label={label} disabled={disabled} onClick={() => setOpen(true)}>
      <CircleAlertIcon aria-hidden="true" />{label}
    </Button>
    <Modal compact open={open} onClose={() => setOpen(false)} title={zh ? "未能检查更新" : "Update checks failed"}>
      <ul className="divide-y">
        {failures.map(item => <li key={item.installation} className="flex flex-col gap-1 py-3 [overflow-wrap:anywhere]">
          <span className="font-medium">{item.name}</span>
          <span className="text-sm text-muted-foreground">{checkFailureReason(item.message ?? "", zh)}</span>
        </li>)}
      </ul>
      <ModalActions>
        <Button variant="outline" onClick={() => setOpen(false)}>{zh ? "关闭" : "Close"}</Button>
        <Button disabled={disabled} onClick={() => { setOpen(false); retry(failures.map(item => item.installation)); }}>
          {zh ? "重试失败项" : "Retry failed checks"}
        </Button>
      </ModalActions>
    </Modal>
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

export function SkillDetailVersion({ version, revision, state, origin, zh }: {
  version: string | null;
  revision: string | null;
  state: VersionReadState;
  origin?: UpdateOrigin | null;
  zh: boolean;
}) {
  const git = origin && ["github", "git", "gitlab"].includes(origin.kind) ? origin : null;
  const commit = git?.commit?.trim();
  const pinned = commit && git?.ref?.toLowerCase() === commit.toLowerCase();
  const declared = version?.trim();
  const fingerprint = revision?.trim();
  return <>
    {(state !== "ready" || declared || (!commit && !fingerprint)) &&
      <SkillVersionMetadata label={zh ? "版本" : "Version"} value={declared || null} state={state} zh={zh}
        emptyLabel={zh ? "暂无版本信息" : "Version unavailable"} />}
    {commit && <SkillVersionMetadata icon={GitCommitHorizontalIcon}
      label={pinned ? (zh ? "固定提交" : "Pinned commit") : (zh ? "当前提交" : "Installed commit")}
      value={commit} fullValue={`Git · ${commit}`} state="ready" zh={zh} />}
    {state === "ready" && fingerprint && <SkillVersionMetadata icon={FingerprintIcon}
      label={zh ? "内容指纹" : "Content fingerprint"} value={fingerprint}
      fullValue={`SHA-256 · ${fingerprint}`} state="ready" zh={zh} />}
    {git && !pinned && <SkillDetailField icon={GitBranchIcon} label={zh ? "更新依据" : "Tracked branch, tag or commit"}>
      {trackingRef(git, zh)}
    </SkillDetailField>}
  </>;
}

export function Revision({ value, zh }: { value?: string | null; zh: boolean }) {
  if (!value) return <span>{zh ? "未知" : "Unknown"}</span>;
  return <Tooltip>
    <TooltipTrigger asChild>
      <span tabIndex={0} className="min-w-0 font-mono tabular-nums [overflow-wrap:anywhere]">
        <VersionValue value={value} zh={zh} />
      </span>
    </TooltipTrigger>
    <TooltipContent className="max-w-[min(20rem,calc(100vw-2rem))]">
      <span className="min-w-0 break-all font-mono">{value}</span>
    </TooltipContent>
  </Tooltip>;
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
