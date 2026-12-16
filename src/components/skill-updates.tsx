import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDownIcon, CircleAlertIcon, FilePenLineIcon, FingerprintIcon, GitBranchIcon, GitCommitHorizontalIcon } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Checkbox } from "@/components/ui/checkbox";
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

export function updateReviewImpact(items: ReviewedUpdate[], zh: boolean) {
  const modified = items.filter(item => item.localState === "modified").length;
  const uncertain = items.filter(item => !item.localState || item.localState === "unverified").length;
  const impact = zh ? "共用这些技能的智能体也会使用新版本。" : "Agents sharing these skills will also use the new versions.";
  if (modified || uncertain) {
    const warnings = [
      modified && (zh ? `${modified} 个技能的本地修改会被覆盖。` : `Local edits to ${modified} ${modified === 1 ? "skill" : "skills"} will be overwritten. `),
      uncertain && (zh ? `${uncertain} 个技能未能核实是否有本地修改，更新可能覆盖这些修改。` : `Local changes could not be verified for ${uncertain} ${uncertain === 1 ? "skill" : "skills"} and may be overwritten. `),
    ];
    return warnings.filter(Boolean).join("") + impact;
  }
  return impact;
}

// Overwrite choices belong to this confirmation only, even when the same
// selection is reopened after cancellation.
export function useUpdateReview<T extends ReviewedUpdate>(items: T[], batch: object | null, zh: boolean, busy: boolean) {
  const [choice, setChoice] = useState<{ batch: object; names: string[] }>();
  const names = choice?.batch === batch ? choice.names : [];
  const selected = batch ? items.filter(item => item.localState !== "modified" || names.includes(item.name)) : items;
  const count = selected.length;
  const retained = items.length - count;
  const overwrite = batch ? {
    names, busy,
    toggle(name: string, checked: boolean) {
      setChoice({ batch, names: checked ? [...names, name] : names.filter(value => value !== name) });
    },
  } : undefined;
  return {
    selected, overwrite,
    title: count ? (zh ? `更新 ${count} 个技能？` : `Update ${count} skills?`) : (zh ? "选择要更新的技能" : "Choose skills to update"),
    action: count ? (zh ? `更新 ${count} 个技能` : `Update ${count} skills`) : (zh ? "更新" : "Update"),
    impact: !count ? (zh ? "所选技能都有本地修改。勾选允许覆盖的技能后再更新。" : "All selected skills have local edits. Choose which edits to overwrite.")
      : (retained ? (zh ? `${retained} 个有本地修改的技能将保留当前版本。` : `${retained} locally edited skills will keep their current version. `) : "") + updateReviewImpact(selected, zh),
  };
}

const reviewColumns = "grid min-w-0 grid-cols-[minmax(0,1fr)_min(5rem,21%)_1rem_min(5rem,21%)_min(5rem,19%)_1.5rem] items-center gap-x-1 text-center [overflow-wrap:anywhere]";

export function UpdateReviewList({ items, home, zh, onCompare, overwrite }: {
  overwrite?: ReturnType<typeof useUpdateReview>["overwrite"];
  items: ReviewedUpdate[]; home: string; zh: boolean; onCompare: (url: string) => void;
}) {
  return <div className="min-w-0 text-sm">
    <div className={`${reviewColumns} pb-2 text-xs text-muted-foreground`}>
      <span className="text-left">{zh ? "技能" : "Skill"}</span>
      <span>{zh ? "当前版本" : "Current"}</span><span />
      <span>{zh ? "更新后" : "New"}</span>
      <span>{zh ? "本地修改" : "Local edits"}</span>
    </div>
    <ul aria-label={zh ? "版本更新" : "Version updates"} className="divide-y border-t">
      {items.map(item => {
        const { origin } = item;
        const url = origin && compareCommits(origin, item.latestCommit);
        const git = origin && ["github", "git", "gitlab"].includes(origin.kind);
        const source = origin && updateSourceLabel(origin, home);
        const details = source || item.paths.length || (git && (origin.commit || item.latestCommit));
        const modified = item.localState === "modified";
        const keep = modified && overwrite && !overwrite.names.includes(item.name);
        return <li key={item.name}>
          <Collapsible defaultOpen={!overwrite && items.length === 1}>
            <div className={`${reviewColumns} py-2`}>
              <span className="text-left font-medium">{item.name}</span>
              <Revision value={item.currentRevision} zh={zh} />
              <span className="text-muted-foreground">→</span>
              <Revision value={item.latestRevision} zh={zh} />
              <span className={modified && !keep ? "text-xs font-medium text-destructive" : "text-xs text-muted-foreground"}>
                {keep ? (zh ? "保留" : "Keep") : modified ? (zh ? "会被覆盖" : "Overwrite")
                  : item.localState === "clean" ? (zh ? "无" : "None") : (zh ? "未核实" : "Unverified")}
              </span>
              {!!details && <CollapsibleTrigger asChild>
                <Button className="group" size="icon-xs" variant="ghost" aria-label={zh ? `${item.name} 的更新详情` : `Update details for ${item.name}`}>
                  <ChevronDownIcon aria-hidden="true" className="transition-transform group-data-[state=open]:rotate-180" />
                </Button>
              </CollapsibleTrigger>}
            </div>
            {modified && overwrite && <label className="flex w-fit items-center gap-2 pb-2 text-xs">
              <Checkbox checked={!keep} disabled={overwrite.busy} aria-label={zh ? `覆盖 ${item.name} 的本地修改` : `Overwrite local edits to ${item.name}`}
                onCheckedChange={checked => overwrite.toggle(item.name, checked === true)} />
              {zh ? "覆盖本地修改并更新" : "Overwrite local edits and update"}
            </label>}
            <CollapsibleContent>
              <dl className="grid min-w-0 gap-1.5 pb-3 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                {source && <div className="flex gap-2">
                  <dt className="shrink-0">{zh ? "安装来源" : "Source"}</dt>
                  <dd>{source}{git && (!origin.ref || origin.ref !== origin.commit) && <> · {trackingRef(origin, zh)}</>}</dd>
                </div>}
                {git && (origin.commit || item.latestCommit) && <div className="flex flex-wrap items-center gap-x-2">
                  <dt>{origin.commit && item.latestCommit ? (zh ? "提交" : "Commits")
                    : item.latestCommit ? (zh ? "目标提交" : "New commit") : (zh ? "当前提交" : "Installed commit")}</dt>
                  <dd className="flex flex-wrap items-center gap-x-2">
                    {origin.commit && <Revision value={origin.commit} zh={zh} />}
                    {origin.commit && item.latestCommit && <span>→</span>}
                    {item.latestCommit && <Revision value={item.latestCommit} zh={zh} />}
                    {url && <a className="skill-metadata-link" href={url} onClick={event => { event.preventDefault(); onCompare(url); }}>
                      {zh ? "对比提交" : "Compare commits"}
                    </a>}
                  </dd>
                </div>}
                {item.paths.length > 0 && <div className="flex gap-2">
                  <dt className="shrink-0">{zh ? "安装位置" : "Location"}</dt>
                  <dd className="min-w-0 font-mono">{item.paths.map(path => <div key={path}>{displayHomePath(path, home)}</div>)}</dd>
                </div>}
              </dl>
            </CollapsibleContent>
          </Collapsible>
        </li>;
      })}
    </ul>
  </div>;
}
