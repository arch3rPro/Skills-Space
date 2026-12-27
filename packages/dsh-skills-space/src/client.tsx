import { DshDirectoryEmpty, DshPresetEmpty } from "@/components/dsh-directory-empty";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { BookOpenIcon, BugIcon, CircleArrowUpIcon, FolderOpenIcon, GitBranchIcon, GlobeIcon, FilePenLineIcon, PackagePlusIcon, RefreshCwIcon, StoreIcon, Trash2Icon } from "lucide-react";
import GithubIcon from "@lobehub/icons/es/Github";
import { BulkSelectionBar } from "@/components/bulk-selection-bar";
import { Hint } from "@/components/hint";
import { skillCardIndicators, UpdateStatusFilter, UpdateCheckFailures, SkillDetailVersion, useUpdateReview, UpdateReviewList, SkillFilterControls, useUpdateCheck } from "@/components/skill-updates";
import { filterUpdateResults, type UpdateFilter, updateCheckSummary, mergeUpdateChecks, updateSourceKey, updateSourceOptions, type ReviewedUpdate, type UpdateChange, type UpdateOrigin } from "@/lib/skill-updates";
import { InventoryCard, InventoryCardFooter, InventoryCardHeader } from "@/components/inventory-card";
import { InventoryEmpty } from "@/components/inventory-empty";
import { InventoryToolbar, InventoryToolbarBatchSelect, InventoryToolbarCheckUpdates, InventoryToolbarFilterTrigger, InventoryToolbarRefresh, InventoryToolbarSearch } from "@/components/inventory-toolbar";
import { InventoryPagination } from "@/components/inventory-pagination";
import { useWideInventoryPageSize } from "@/hooks/use-wide-inventory";
import { LoadingCards } from "@/components/loading-cards";
import { Modal, ModalActions } from "@/components/modal";
import { OperationResults } from "@/components/operation-results";
import { OverflowText } from "@/components/overflow-text";
import { PresetChoiceCards } from "@/components/preset-choice-cards";
import { SkillDetail, SkillDetailField, SkillDetailHeader, SkillDetailMetadata, SkillDetailPath } from "@/components/skill-detail";
import { dshPresetText, dshSourceLabel, canChangeDsh, dshBatchEligibility, type DshSkillState, type DshPolicyAction } from "@/lib/dsh";
import { skillSourceUrl, type OperationResult, type SkillDiff, type Target } from "@/lib/upstream";
import { DshPolicySwitch, DshPolicyChannels } from "@/components/dsh-policy-controls";
import { DshBatchControls, type DshBatchController, type DshPolicySubmission } from "@/components/dsh-batch-actions";
import { SkillDocument } from "@/components/skill-document";
import { AlertDialog, AlertDialogBody, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { OverlayContainer } from "@/components/ui/overlay-container";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";
import { notifyError, notifySuccess } from "@/lib/notifications";
import sonnerStyles from "sonner/dist/styles.css?inline";
import { SkillStore, type SkillStoreBackend } from "@/components/skill-store";
import { createMarketplaceSession } from "@/lib/marketplace";
import { asInstalled, managedSkills, inventorySkills, skillLifecycle, inventorySourceKey, filterInventory, nativeDirectoryState } from "./inventory";
import { managedSkillEnabled, managedSkillSourceLabel } from "@/lib/managed-skill-filters";
import { Installation, type Destination, type InstallationStart, type InstallPreview, type InstallResult } from "./installation";
import { DirectorySettings, directoryDraft, type DirectoryConfiguration, type DirectoryDraft, type DirectoryEditorHandle } from "./directories";
import { RemoveSkills, removalReason, type RemovalItem, type RemovalPreview, type RemovalResult } from "./file-actions";
import styles from "./surface.css?inline";

const id = "dsh-skills-space";
const repository = "https://github.com/arch3rPro/Skills-Space";
// @property rules inside a shadow tree do not register document properties.
// Apply Tailwind's own fallback defaults here, including both translate axes,
// so switches, focus rings and shadows have the same initial values as the app.
const shadowStyles = styles.replace(/:root/g, ":host").replace(
  /@layer properties\s*\{\s*@supports[^{}]+\{([\s\S]*?)\}\s*\}\s*\}/,
  "@layer properties{$1}}",
);
const labels = {
  "user-dsh": ["DSH 原生", "DSH native"],
  "user-agents": ["共享技能", "Shared skills"],
  "project-dsh": ["项目 DSH", "Project DSH"],
  "project-agents": ["项目共享", "Project shared"],
  custom: ["附加目录", "Additional directory"],
  bundled: ["内置技能", "Bundled"],
};
export type Translate = (zh: string, en: string) => string;
type Placement = "settings" | "sidebar" | "both";
type Directories = { defaults: boolean | null; watch: boolean | null; dsh: string | null; shared: string | null; additional: string[]; builtinAdditional?: boolean; partial: boolean };
export type Preset = { id: string; label: string; name?: string; description?: string; directoryStatus: "available" | "none" | "unknown"; directories: Directories[]; directoryEdit?: DirectoryConfiguration; directoryReadOnly?: string | null; installGlobal: boolean; installProject: boolean; discoversGlobal: boolean; discoversProject: boolean };
export type Bootstrap = { userHome: string; configuration?: {path:string;exists:boolean;canOpen:boolean}; placement: Placement; reveal: boolean; installGlobal: boolean; presets: Preset[]; workspaces: { id: string; title: string; path: string; installable: boolean }[] };
export type Skill = { id: string; name: string; description: string; path: string; source: string; shadowed: boolean; discoverable: boolean; managed: boolean | null; cliAddressable: boolean; installation?: { updateOrigin?: UpdateOrigin | null; source: string | null; sourceType: string | null; sourceUrl: string | null }; managedUpdateable?: boolean; managedRemovable: boolean; nativeRemovable: boolean; removable: boolean; state?: DshSkillState };
type Inventory = { items: Skill[]; partial: boolean; partialPresets?: string[]; runtimePresets?: string[]; readFailedPresets?: string[]; managedPartial?: boolean; managedConfigurationRevision?: string; configurationRevision?: string; policy?: { status: 'ready' | 'error'; revision: string | null; file: string; issue?: string };  ownership?: 'ready' | 'error'; removalBatchLimit?: number; policyBatchLimit?: number };

async function request<T>(query: Record<string, string> = {}, options?: RequestInit): Promise<T> {
  const url = new URL("api/dsh-skills-space", document.baseURI);
  url.search = new URLSearchParams(query).toString();
  const response = await fetch(url, { credentials: "same-origin", cache: "no-store", ...options });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    if(error?.error==='configuration-open'&&typeof error.message==='string')throw new Error(error.message);
    throw new Error(["config-changed","config-excluded","config-agents","destination", "directory-fields", "directory-conflict", "occupied", "source-index-limit", "source-content-limit", "source-timeout", "preview-expired", "selection", "installation-busy", "creation-directory", "creation-unverified", "creation-failed", "removal-conflict", "removal-unavailable", "policy-selection", "policy-conflict", "policy-unavailable"].includes(error?.error) ? error.error : `Skills Space request failed (${response.status})`);
  }
  return response.json();
}

const storeBackend: SkillStoreBackend = {
  board: (board, page, size) => request({ store: board, page: String(page), size: String(size) }),
  search: (q, owner) => request({ store: "search", q, owner }),
  document: (id, metadata) => request({ store: "document", id, ...(metadata ? { metadata: "1" } : {}) }),
  markdown: id => request({ store: "markdown", id }),
  open: async value => {
    const url = URL.parse(value);
    if (url && ["https:", "http:"].includes(url.protocol) && !url.username && !url.password) window.open(url.href, "_blank", "noopener,noreferrer");
  },
};

function writeRequest<T>(action: "edit-install-config" | "install-config" | "preview" | "install" | "directories" | "create" | "removal-preview" | "remove" | "reveal" | "policy" | "open-configuration" | "open-directory" | "check-updates" | "update-preview" | "update", payload: object) {
  return request<T>({ action }, { method: "POST", headers: { "Content-Type": "application/json", "X-DSH-Skills-Space": action }, body: JSON.stringify(payload) });
}

function useRequest<T>(load: (signal: AbortSignal) => Promise<T>, key: string, revision: number) {
  const [state, setState] = useState<{ key: string; revision: number; data?: T; failed?: boolean }>();
  useEffect(() => {
    const abort = new AbortController();
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(15_000)]);
    void load(signal).then(
      data => { if (!abort.signal.aborted) setState({ key, revision, data }); },
      () => { if (!abort.signal.aborted) setState({ key, revision, failed: true }); },
    );
    return () => abort.abort();
  }, [load, key, revision]);
  return state?.key === key ? { ...state, refreshing: revision !== state.revision } : undefined;
}

type Appearance={subscribe:(notify:()=>void)=>()=>void;getSnapshot:()=>{active:{colorScheme:'light'|'dark';tokens:Record<string,string>};revision:number}};
function Surface({ children, appearance, scrollable = false }: { children: ReactNode; appearance:Appearance; scrollable?: boolean }) {
  const [target, setTarget] = useState<ShadowRoot | null>(null);
  const [overlay, setOverlay] = useState<HTMLDivElement | null>(null);
  const attach = useCallback((element: HTMLDivElement | null) => {
    if (element) setTarget(element.shadowRoot ?? element.attachShadow({ mode: "open" }));
  }, []);
  const theme = useSyncExternalStore(appearance.subscribe, appearance.getSnapshot);
  return <div ref={attach} className={scrollable ? 'dsh-skills-host' : undefined}>
    {target && createPortal(<><style>{shadowStyles}</style><div className={`${theme.active.colorScheme==='dark' ? "dsh-skills-surface dark" : "dsh-skills-surface"}`} style={{colorScheme:theme.active.colorScheme}}>
      <div ref={setOverlay} className={scrollable ? 'dsh-skills-overlay-host' : undefined} />
      <div className={scrollable ? 'dsh-skills-scroll subtle-scrollbar' : undefined}>
        <OverlayContainer.Provider value={overlay ?? undefined}><TooltipProvider>{children}</TooltipProvider></OverlayContainer.Provider>
      </div>
    </div></>, target)}
  </div>;
}

function SpaceIcon() {
  return <BookOpenIcon aria-hidden="true" size={16} strokeWidth={1.8} />;
}

function Notice({ title, description }: { title: string; description?: string }) {
  return <Empty className="min-h-32"><EmptyHeader><EmptyTitle>{title}</EmptyTitle>{description && <EmptyDescription>{description}</EmptyDescription>}</EmptyHeader></Empty>;
}
function Loading({ label }: { label: string }) {
  return <div role="status" aria-label={label} className="grid gap-3"><Skeleton className="h-8 w-2/3" /><Skeleton className="h-24" /></div>;
}
function sourceLabel(source: string, t: Translate) {
  const names = Object.entries(labels).find(([key]) => key === source)?.[1];
  return names ? t(names[0], names[1]) : source;
}
function presetText(preset: Preset, t: Translate) {
  return dshPresetText({ preset: preset.id, presetName: preset.name ?? (preset.label !== preset.id ? preset.label : undefined), presetDescription: preset.description }, t('zh', 'en') === 'zh');
}
function inventorySource(skill: Skill, collection: string, t: Translate) {
  const zh = t('zh', 'en') === 'zh';
  return collection === 'managed' && (skill.installation?.sourceType || skill.installation?.source)
    ? managedSkillSourceLabel(asInstalled(skill), zh) : skill.state ? dshSourceLabel(skill.state, zh) : sourceLabel(skill.source, t);
}
function DetailsMetadata({ skill, home, t, collection, onOpen, version, fingerprint, versionState, sameSource }: { sameSource?: ReactNode; skill: Skill; home: string; t: Translate; collection: string; onOpen?: () => void; version: string | null; fingerprint: string | null; versionState: "loading" | "ready" | "error" }) {
  const installation = collection === 'managed' ? skill.installation : null;
  const website = installation?.sourceType === 'well-known'
    ? skillSourceUrl({ ...installation, installSource: installation.updateOrigin?.address }) : null;
  return <SkillDetailMetadata>
      <SkillDetailVersion origin={skill.installation?.updateOrigin} version={version} revision={fingerprint} state={versionState} zh={t('zh', 'en') === 'zh'}/>
      <SkillDetailField icon={FolderOpenIcon} label={t('技能位置', 'Skill location')}>
        <SkillDetailPath path={skill.path} home={home} openLabel={t('打开目录', 'Open folder')} onOpen={onOpen}/>
      </SkillDetailField>
      <SkillDetailField icon={website ? GlobeIcon : installation?.sourceType || installation?.source ? GitBranchIcon : FolderOpenIcon} label={t('安装来源', 'Installation source')}>
        {website ? <a className="skill-metadata-link" href={website} target="_blank" rel="noreferrer">{website}</a> : inventorySource(skill, collection, t)}
        {sameSource}
      </SkillDetailField>
    </SkillDetailMetadata>;
}
function Details({ skill, home, collection, workspace, revision, t, onRetry, onOpen, viewDiff, sameSource }: {
  viewDiff: boolean; sameSource?: ReactNode;
  skill: Skill; home: string; collection: string; workspace: string; revision: number; t: Translate; onRetry: () => void; onOpen?: () => void;
}) {
  const load = useCallback((signal: AbortSignal) => request<{ content: string; version: string | null; revision: string | null }>({ inventory: "1", ...(workspace ? { workspace } : {}), skill: skill.id }, { signal }), [workspace, skill.id]);
  const state = useRequest(load, JSON.stringify([workspace, skill.id]), revision);
  const loadComparison = useCallback((signal: AbortSignal) => collection === 'managed'
    ? request<{ modified: boolean; revision: string | null }>({ inventory: '1', ...(workspace ? { workspace } : {}), skill: skill.id, 'diff-status': '1' }, { signal })
    : Promise.resolve({ modified: false, revision: null }), [workspace, skill.id, collection]);
  const comparison = useRequest(loadComparison, JSON.stringify([workspace, skill.id, 'diff-status']), revision);
  const versionState = !state ? 'loading' : state.failed ? 'error' : 'ready';
  return <section aria-label={t('技能预览', 'Skill preview')} className="flex min-w-0 flex-col gap-4">
    <DetailsMetadata sameSource={sameSource} skill={skill} home={home} collection={collection} t={t} onOpen={onOpen} version={state?.data?.version ?? null} fingerprint={state?.data?.revision ?? null} versionState={versionState}/>
    {!skill.discoverable && <p className="text-sm text-muted-foreground">{t('已安装到共享目录，尚未确认当前预设能否识别此文件。', 'Installed in the shared directory; discovery is not confirmed for the selected preset.')}</p>}
    {skill.shadowed && <p className="text-sm text-muted-foreground">{t('存在优先级更高的同名技能。', 'A higher-priority skill has the same name.')}</p>}
    {viewDiff && !comparison ? <Loading label={t('正在读取差异', 'Loading diff')} />
      : viewDiff && !comparison?.data?.revision ? <><Notice title={t('无法核实本地差异，请重新检查。', 'Cannot verify local changes. Check again.')} /><Button variant="outline" className="self-start" disabled={comparison?.refreshing} onClick={onRetry}>{t('重试', 'Retry')}</Button></>
      : !state ? <Loading label={t('读取技能正文', 'Reading skill document')} /> : state.failed
      ? <><Notice title={t('无法读取技能正文', 'Could not read the skill document')} /><Button variant="outline" className="self-start" disabled={state.refreshing} onClick={onRetry}>{t('重试', 'Retry')}</Button></>
      : <SkillDocument defaultView={viewDiff ? 'diff' : undefined} key={comparison?.data?.revision ?? 'document'} content={state.data?.content ?? ''} zh={t('zh', 'en') === 'zh'}
          showDiff={comparison?.data?.modified === true && !!comparison.data.revision}
          onDiff={comparison?.data?.revision ? () => request<SkillDiff>({ inventory: '1', ...(workspace ? { workspace } : {}), skill: skill.id, diff: '1', revision: comparison.data!.revision! }) : undefined}
          onOpenExternal={url => window.open(url, '_blank', 'noopener,noreferrer')} />}
  </section>;
}
function hasInstallationTarget(config: Bootstrap) { return config.installGlobal || config.workspaces.some(item => item.installable); }
type Filters = { source: string; query: string; status: string; update: UpdateFilter };
type Preferences = { workspace: string; preset: string; filters: Map<string, Filters> };
type UpdateEntry = UpdateChange & { name: string; message?: string; installation: string; review?: string | null; status: 'available' | 'current' | 'unknown' | 'removed' };
type UpdateItem = ReviewedUpdate & { skill: string; installation: string; review: string };
type SessionView = { scope: string; global: Preferences; project: Preferences };
const emptyFilters: Filters = { source: 'all', query: '', status: 'all', update: 'all' };
const inventoryPreferences = (): Preferences => ({ workspace: '', preset: 'all', filters: new Map() });

function InventoryPage({ config, project, t, preferences, reload, onInstall, inventoryRevision, onMutation, onCount, onDetailChange, getScrollContainer }: {
  config: Bootstrap; project: boolean; t: Translate; preferences: Preferences; reload: () => Promise<boolean>; onInstall: (destination: Destination) => void;
  inventoryRevision: number; onMutation: () => void; onCount: (scope: 'global' | 'project', count: number | null) => void; onDetailChange: (open: boolean) => void; getScrollContainer: () => HTMLElement | null;
}) {
  const [workspace, setWorkspace] = useState(preferences.workspace);
  const [preset, setPreset] = useState(preferences.preset);
  const [filters, setFilters] = useState(preferences.filters);
  const [viewDiff, setViewDiff] = useState(false);
  const [openSkill, setOpenSkill] = useState('');
  const [localRevision, setRevision] = useState(0);
  const revision = localRevision + inventoryRevision;
  const [selection, setSelection] = useState<{ context: string; ids: string[] }>();
  const [removal, setRemoval] = useState<RemovalPreview & { destination: Destination; kinds: Record<string, 'managed' | 'native'>; source?: string }>();
  const [reviewing, setReviewing] = useState(false);
  const [updateReview, setUpdateReview] = useState<{ token: string; name: string; source: string; changed: boolean; localModified: boolean | null; changedFiles: string[]; destination: Destination; item: UpdateItem }>();
  const [updating, setUpdating] = useState(false);
  const [updateSnapshot, setUpdateSnapshot] = useState<{ key: string; entries: UpdateEntry[] }>();
  const [batchUpdate, setBatchUpdate] = useState<{ items: UpdateItem[]; destination: Destination }>();
  const [batchUpdateResult, setBatchUpdateResult] = useState<{ updated: string[]; current: string[]; failed: string[] }>();
  const [removalResult, setRemovalResult] = useState<OperationResult>();
  const [locating, setLocating] = useState<string>();
  const [policyBusy, setPolicyBusy] = useState(false);
  const [policyIntent, setPolicyIntent] = useState<{id:string;action:DshPolicyAction}>();
  const policyController = useRef<DshBatchController>(null);
  useLayoutEffect(()=>{if(policyIntent)policyController.current?.run(policyIntent.action);},[policyIntent]);
  const actionTrigger = useRef<HTMLElement | null>(null);
  const bulkTrigger = useRef<HTMLButtonElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const activeContext = useRef('');
  const [checkingContext, setCheckingContext] = useState(false);
  const lastCard = useRef('');
  const listScroll = useRef(0);
  const detailBack = useRef<HTMLButtonElement>(null);
  const cardButtons = useRef(new Map<string, HTMLButtonElement>());
  const cardGrid = useRef<HTMLDivElement>(null);
  useEffect(() => { if (project) void reload(); }, [project, reload]);
  const presetChoices = config.presets.filter(item => item.directoryStatus !== 'none');
  const selectedPreset = presetChoices.find(item => item.id === preset);
  const presetId = selectedPreset?.id ?? 'all';
  useEffect(() => {
    if (preset !== presetId) { preferences.preset = presetId; setPreset(presetId); setSelection(undefined); setOpenSkill(''); }
  }, [preset, presetId, preferences]);
  const selectedWorkspace = project ? config.workspaces.find(item => item.id === workspace) ?? config.workspaces[0] : undefined;
  const workspaceId = selectedWorkspace?.id ?? '';
  const enabled = Boolean(!project || selectedWorkspace);
  const inventoryCache = useRef<{ key: string; data: Inventory } | undefined>(undefined);
  const load = useCallback(async (signal: AbortSignal): Promise<Inventory> => {
    if (!enabled) return { items: [], partial: false };
    const data = await request<Inventory>({ inventory: '1', ...(workspaceId ? { workspace: workspaceId } : {}) }, { signal });
    const key = JSON.stringify([config.configuration?.path, workspaceId]);
    const previous = inventoryCache.current?.key === key ? inventoryCache.current.data.items : [];
    const known = new Map(previous.filter(item => item.managed || item.cliAddressable).map(item => [item.id, item]));
    const merged = new Map(data.items.map(item => [item.id, data.ownership === 'error' ? { ...item,
      managed: known.get(item.id)?.managed ?? item.managed, installation: known.get(item.id)?.installation ?? item.installation,
      removable: false, managedRemovable: false, managedUpdateable: false, nativeRemovable: false } : item]));
    for (const item of previous) {
      const unreadable = item.state?.memberships?.some(member => data.partialPresets?.includes(member.presetKey ?? ''));
      const current = merged.get(item.id);
      if (unreadable && current?.state) {
        const members = [...current.state.memberships ?? []];
        for (const member of item.state?.memberships ?? []) if (data.partialPresets?.includes(member.presetKey ?? '') && !members.some(value => value.presetKey === member.presetKey)) members.push(member);
        const shadowed = members.length > 0 && members.every(member => member.shadowed === true);
        merged.set(item.id, { ...current, discoverable: members.length > 0, shadowed, state: { ...current.state, memberships: members, shadowed } });
      }
      if (!merged.has(item.id) && (unreadable || (data.managedPartial || data.ownership === 'error') && known.has(item.id))) {
        merged.set(item.id, { ...item, removable: false, managedRemovable: false, managedUpdateable: false, nativeRemovable: false,
          state: item.state && { ...item.state, canSetPolicy: false, policyBlocker: 'unavailable' } });
      }
    }
    const result = { ...data, items: [...merged.values()] };
    if (data.ownership !== 'error') inventoryCache.current = { key, data: result };
    return result;
  }, [enabled, config.configuration?.path, workspaceId]);
  const inventoryKey = JSON.stringify([config.configuration?.path, workspaceId]);
  const context = JSON.stringify([config.configuration?.path, workspaceId, presetId]);
  useLayoutEffect(() => { activeContext.current = context; return () => { activeContext.current = ''; }; }, [context]);
  const state = useRequest(load, inventoryKey, revision);
  const updateEntries = updateSnapshot?.key === inventoryKey ? updateSnapshot.entries : [];
  const updatesById = new Map(updateEntries.map(item => [item.installation, item]));
  const checked = (item: Skill) => {
    const entry = item.managedUpdateable ? updatesById.get(item.installation?.updateOrigin?.id ?? '') : undefined;
    return entry?.name === item.name ? entry : undefined;
  };
  function updateItem(item: Skill): UpdateItem | null {
    const entry = checked(item);
    if (!item.managedUpdateable || !entry?.review || entry.status !== 'available' || entry.name !== item.name) return null;
    return { ...entry, review: entry.review, skill: item.id, origin: item.installation?.updateOrigin,
      paths: [item.path.replace(/[\\/]SKILL\.md$/, '')] };
  }
  const inventory = state?.data?.items ?? [];
  const managed = managedSkills(inventory);
  const allItems = inventorySkills(inventory, presetId);
  const totalCount = enabled && state?.data ? inventorySkills(inventory, 'all').length : null;
  useEffect(() => { onCount(project ? 'project' : 'global', totalCount); }, [project, totalCount, state?.data, onCount, workspaceId]);
  const items = allItems;
  const anyTarget = hasInstallationTarget(config);
  const add = () => onInstall({ workspace: workspaceId || null });
  const { source, query, status, update } = filters.get(context) ?? emptyFilters;
  function changeFilters(next: Partial<Filters>) {
    const updated = new Map(filters).set(context, { ...emptyFilters, ...filters.get(context), ...next });
    preferences.filters = updated; setFilters(updated);
    if (next.source !== undefined || next.status !== undefined || next.update !== undefined) setSelection(undefined);
  }
  const sources = [{ value: 'all', label: t('全部来源', 'All sources') }, ...[...new Map(
    allItems.map(item => [inventorySourceKey(item), { value: inventorySourceKey(item), label: inventorySource(item, skillLifecycle(item), t) }]),
  ).values()]];
  const installationSources = updateSourceOptions(allItems.map(item => item.installation?.updateOrigin), config.userHome);
  const activeSource = [...sources, ...installationSources].find(item => item.value === source);
  const sourceFilter = activeSource?.value ?? 'all';
  const bySource = sourceFilter !== 'all';
  const inSource = (item: Skill) => !bySource || (sourceFilter.startsWith('origin:')
    ? updateSourceKey(item.installation?.updateOrigin) : inventorySourceKey(item)) === sourceFilter;
  const scopedItems = items.filter(inSource);
  const showStatus = allItems.some(item => managedSkillEnabled(asInstalled(item), 'deepseek-harness') !== null);
  const managedStatus = showStatus && ['enabled', 'disabled'].includes(status) ? status : 'all';
  const needle = query.trim();
  const quick = filterUpdateResults(filterInventory(scopedItems, 'all', query, 'all', managedStatus), checked, update);
  const visible = quick.rows;
  const wideInventoryPageSize = useWideInventoryPageSize();
  const [cardPageSizeOverride, setCardPageSizeOverride] = useState<number | null>(null);
  const cardPageSize = cardPageSizeOverride ?? wideInventoryPageSize;
  const [cardPageChoice, setCardPageChoice] = useState({ key: '', page: 1 });
  const cardPageKey = JSON.stringify([context, query, sourceFilter, managedStatus, quick.active]);
  const cardPageCount = Math.max(1, Math.ceil(visible.length / cardPageSize));
  const cardPage = cardPageChoice.key === cardPageKey ? Math.min(cardPageChoice.page, cardPageCount) : 1;
  const cardItems = visible.slice((cardPage - 1) * cardPageSize, cardPage * cardPageSize);
  useEffect(() => {
    if (state?.data && state.data.ownership !== 'error' && !state.data.managedPartial && (source !== sourceFilter || status !== managedStatus || update !== quick.active)) changeFilters({ source: sourceFilter, status: managedStatus, update: quick.active });
  }, [context, source, sourceFilter, status, managedStatus, update, quick.active, state?.data]);
  function clearFilters() {
    changeFilters(emptyFilters); setOpenSkill('');
    preferences.preset = 'all'; setPreset('all');
  }
  const directoryState = nativeDirectoryState(state?.data, presetId);
  const presetNames = (ids: string[]) => config.presets.filter(item => ids.includes(item.id)).map(item => presetText(item, t).name).join('、');
  const partial = !!state?.data?.managedPartial || directoryState.failed.length > 0 || items.some(item => item.state?.policyBlocker === 'unavailable');
  const filtered = !!needle || sourceFilter !== 'all' || managedStatus !== 'all' || presetId !== 'all';
  const hasContext = (project && !!selectedWorkspace) || !!presetChoices.length;
  const updateable = scopedItems.filter(item => item.managedUpdateable && item.installation?.updateOrigin);
  const installations = bySource || presetId !== 'all' ? [...new Set(updateable.flatMap(item => item.installation?.updateOrigin?.id ?? []))] : undefined;
  const failedChecks = visible.flatMap(item => {
    const entry = checked(item);
    return entry?.status === 'unknown' ? [entry] : [];
  });
  function discardCompleted(names: string[]) {
    setUpdateSnapshot(previous => previous?.key === inventoryKey
      ? { ...previous, entries: previous.entries.filter(item => !names.includes(item.name)) } : previous);
  }
  const refresh = () => setRevision(current => current + 1);
  const selecting = selection?.context === context;
  const detail = selecting ? undefined : visible.find(item => item.id === openSkill);
  const detailOrigin = updateSourceKey(detail?.installation?.updateOrigin);
  const sameOriginCount = detailOrigin ? allItems.filter(item => updateSourceKey(item.installation?.updateOrigin) === detailOrigin).length : 0;
  const selectable=(item:Skill)=>item.removable||canChangeDsh(asInstalled(item),'invocation');
  const eligible = visible.filter(selectable);
  const chosen = selecting ? scopedItems.filter(item => selection.ids.includes(item.id)) : [];
  const batchLimit = state?.data?.removalBatchLimit;
  const uninstallable = chosen.filter(item => item.removable);
  const batchUpdateable = chosen.flatMap(item => updateItem(item) ?? []);
  const exceedsRemovalLimit = batchLimit !== undefined && uninstallable.length > batchLimit;
  const policyLimit = state?.data?.policyBatchLimit;
  const exceedsPolicyLimit = policyLimit !== undefined && (['enable', 'disable', 'model-on', 'model-off', 'manual-on', 'manual-off'] as const)
    .some(action => dshBatchEligibility(chosen.map(asInstalled), action).eligible.length > policyLimit);
  function selectVisible(invert = false) {
    setSelection(current => { const ids = new Set(current?.context === context ? current.ids : []); for (const item of eligible) { if (invert && ids.has(item.id)) ids.delete(item.id); else ids.add(item.id); } return { context, ids: [...ids] }; });
  }
  const destination = { workspace: workspaceId || null };
  const busy = reviewing || !!removal || !!removalResult || policyBusy || updating || !!updateReview || !!batchUpdate;
  const { checking: checkingUpdates, check: runCheck } = useUpdateCheck(JSON.stringify([
    context, revision, sourceFilter, busy, checkingContext, state?.refreshing,
  ]));
  function rememberTrigger(element: HTMLElement) { actionTrigger.current = element; }
  function restoreFocus() { if (actionTrigger.current?.isConnected && !actionTrigger.current.matches(':disabled')) actionTrigger.current.focus(); else if (bulkTrigger.current && !bulkTrigger.current.disabled) bulkTrigger.current.focus(); else searchInput.current?.focus(); }
  function toggleSkill(id: string) {
    if (busy) return;
    setSelection(current => { const ids = current?.context === context ? current.ids : []; return { context, ids: ids.includes(id) ? ids.filter(key => key !== id) : [...ids, id] }; });
  }
  async function reviewRemoval(selected: Skill[], trigger: HTMLElement, source?: string) {
    const eligible = selected.filter(item => item.removable);
    if ((source ? reviewing : busy) || !eligible.length || (batchLimit !== undefined && eligible.length > batchLimit)) return;
    const excluded = selected.filter(item => !item.removable).map(item => ({ id: item.id, name: item.name, path: item.path, reason: 'removal-unavailable' }));
    if (!source) rememberTrigger(trigger);
    setReviewing(true);
    try {
      const kinds: Record<string, 'managed' | 'native'> = {};
      eligible.forEach(item => { kinds[item.id] = skillLifecycle(item); });
      const reviewed: RemovalPreview = { items: [], excluded };
      for (const kind of ['managed', 'native'] as const) {
        const group = eligible.filter(item => kinds[item.id] === kind);
        if (!group.length) continue;
        const result = await writeRequest<RemovalPreview>('removal-preview', { ...destination, collection: kind, source: kind === 'managed' ? source : undefined, skills: group.map(item => ({ id: item.id })) });
        reviewed.items.push(...result.items);
        reviewed.excluded.push(...result.excluded);
      }
      if (activeContext.current === context) setRemoval({ destination, kinds, source, ...reviewed });
    } catch {
      if (activeContext.current === context) {
        notifyError('', t('zh', 'en') === 'zh', undefined, t('无法核对所选技能的卸载范围。请刷新后重试。', 'Could not verify the uninstall scope for the selected skills. Refresh and try again.'));
        trigger.focus();
      }
    } finally { setReviewing(false); }
  }
  async function removeSkills(selected: RemovalItem[]) {
    if (!removal) return;
    const kept = new Map<string, string>();
    const removedIds = new Set<string>();
    const removedNames = new Set<string>();
    let failed = false;
    try {
      for (const kind of ['managed', 'native'] as const) {
        const group = selected.filter(item => removal.kinds[item.id] === kind);
        if (!group.length) continue;
        try {
          const result = await writeRequest<RemovalResult>('remove', { ...removal.destination, collection: kind, source: kind === 'managed' ? removal.source : undefined, skills: group.map(({ id, revision }) => ({ id, revision })) });
          result.keptByAgents?.forEach(({name,agents}) => kept.set(name, agents.join(', ')));
          result.removedIds?.forEach(id => removedIds.add(id));
          if (kind === 'managed') result.removed.forEach(name => removedNames.add(name));
          failed ||= result.failed;
        } catch (error) {
          if (!removedIds.size && !removedNames.size) throw error;
          failed = true;
        }
      }
    } finally { onMutation(); }
    const wasRemoved = (item: RemovalItem) => removedIds.has(item.id) || removal.kinds[item.id] === 'managed' && removedNames.has(item.name);
    const remaining = [...removal.excluded.map(item => item.id).filter(id => items.some(item => item.id === id)), ...selected.filter(item => !wasRemoved(item)).map(item => item.id)];
    if (selecting) setSelection(remaining.length ? { context, ids: remaining } : undefined);
    if (detail && selected.some(item => item.id === detail.id && wasRemoved(item))) setOpenSkill('');
    if (failed || remaining.length || removal.excluded.length) setRemovalResult({
      inventory: null,
      logs: failed && selected.every(wasRemoved) ? t('已移除所选技能，但卸载命令返回异常。', 'The selected skills were removed, but the uninstall command reported an error.') : '',
      items: [
        ...selected.map(item => ({ skill: item.name, destination: item.path, status: wasRemoved(item) ? 'complete' as const : 'failed' as const,
          message: wasRemoved(item) ? '' : kept.has(item.name) ? t(`共享副本仍由 ${kept.get(item.name)} 使用，已保留。`, `Shared copy retained for ${kept.get(item.name)}.`) : t('此技能未卸载，请刷新技能列表并核对安装位置。', 'This skill was not uninstalled. Check again.') })),
        ...removal.excluded.map(item => ({ skill: item.name, destination: item.path, status: 'failed' as const, message: removalReason(item.reason, t) })),
      ],
    });
    else notifySuccess(t(`已卸载 ${selected.length} 项。`, `Uninstalled ${selected.length} skills.`));
  }
  async function refreshContext() { setCheckingContext(true); try { await reload(); refresh(); } finally { setCheckingContext(false); } }
  const listScroller = () => cardGrid.current?.closest<HTMLElement>('[data-dsh-inventory-scroll]') ?? null;
  function showCard(item: Skill, diff = false) { if (!busy) { setViewDiff(diff); lastCard.current = item.id; listScroll.current = listScroller()?.scrollTop ?? 0; setOpenSkill(item.id); } }
  function workspaceLabel(item: Bootstrap['workspaces'][number]) { return config.workspaces.some(other => other.id !== item.id && other.title === item.title) ? `${item.title} · ${item.path}` : item.title; }
  async function revealSkill(item: Skill) {
    if (locating) return;
    setLocating(item.id);
    try { await writeRequest('reveal', { ...destination, skill: item.id }); }
    catch { notifyError(t('无法在访达中显示此技能，请重新读取后重试。', 'Could not reveal this skill in Finder. Reload and retry.'), t('zh', 'en') === 'zh'); }
    finally { setLocating(undefined); }
  }
  async function checkUpdates(selected = installations) {
    if (busy || checkingUpdates || !updateable.length) return;
    await runCheck(async current => {
      try {
        const entries = selected
          ? await writeRequest<UpdateEntry[]>('check-updates', { ...destination, installations: selected })
          : await request<UpdateEntry[]>({ 'check-updates': '1', ...(workspaceId ? { workspace: workspaceId } : {}) });
        if (!current()) return;
        setUpdateSnapshot({ key: inventoryKey, entries: mergeUpdateChecks(updateEntries, entries, selected) });
        const zh = t('zh', 'en') === 'zh';
        const summary = updateCheckSummary(entries, zh);
        if (summary.failed) notifyError('', zh, undefined, summary.message);
        else notifySuccess(summary.message);
      } catch {
        if (current()) notifyError(t('检查失败，请刷新列表后重试。', 'Check failed. Refresh the list and retry.'), t('zh', 'en') === 'zh');
      }
    });
  }
  async function reviewSkillUpdate(item: Skill, trigger: HTMLElement) {
    const selected = updateItem(item);
    if (busy || !selected) return;
    rememberTrigger(trigger);
    setUpdating(true);
    try {
      const reviewed = await writeRequest<{ token: string; name: string; source: string; changed: boolean; localModified: boolean | null; changedFiles: string[] }>('update-preview', { ...destination, skill: selected.skill, installation: selected.installation, review: selected.review });
      if (activeContext.current === context) setUpdateReview({ ...reviewed, destination, item: {
        ...selected, localState: reviewed.localModified === null ? 'unverified' : reviewed.localModified ? 'modified' : 'clean',
      } });
    } catch {
      if (activeContext.current === context) notifyError(t('无法检查此技能的来源，请刷新后重试。', 'Could not check this skill source. Refresh and try again.'), t('zh', 'en') === 'zh');
    } finally { setUpdating(false); }
  }
  async function applySkillUpdate() {
    if (!updateReview || updating) return;
    setUpdating(true);
    try {
      const result = await writeRequest<{ updated: string[]; failed: boolean }>('update', { ...updateReview.destination, token: updateReview.token });
      if (result.failed || !result.updated.includes(updateReview.name)) notifyError(t('更新未完成，请刷新后重新检查。', 'Update did not finish. Refresh and check again.'), t('zh', 'en') === 'zh');
      else { discardCompleted(result.updated); notifySuccess(t('技能已更新。', 'Skill updated.')); }
      setUpdateReview(undefined); onMutation(); refresh();
    } catch {
      notifyError(t('无法确认更新结果，请刷新后检查此技能。', 'Could not confirm the update result. Refresh and inspect this skill.'), t('zh', 'en') === 'zh');
      setUpdateReview(undefined); onMutation(); refresh();
    } finally { setUpdating(false); }
  }
  const batchReview = useUpdateReview(batchUpdate?.items ?? [], batchUpdate ?? null, t('zh', 'en') === 'zh', updating);
  async function applyBatchUpdate() {
    if (!batchUpdate || updating || !batchReview.selected.length) return;
    setUpdating(true);
    const updated: string[] = [];
    const current: string[] = [];
    const failed: string[] = [];
    for (const item of batchReview.selected) {
      const { name, skill, installation } = item;
      try {
        const review = await writeRequest<{ token: string; changed: boolean; localModified: boolean | null }>('update-preview', { ...batchUpdate.destination, skill, installation, review: item.review });
        if (!review.changed) { current.push(name); continue; }
        if (review.localModified && item.localState !== 'modified') { failed.push(name); continue; }
        const result = await writeRequest<{ updated: string[]; failed: boolean }>('update', { ...batchUpdate.destination, token: review.token });
        if (!result.failed && result.updated.includes(name)) updated.push(name);
        else failed.push(name);
      } catch { failed.push(name); }
    }
    discardCompleted([...updated, ...current]);
    setBatchUpdateResult({ updated, current, failed });
    setUpdating(false);
    setBatchUpdate(undefined);
    setSelection(undefined);
    onMutation(); refresh();
  }
  function skillSwitch(item:Skill) {
    return !selecting&&item.state&&<DshPolicySwitch state={item.state} name={item.name} disabled={busy||!!state?.refreshing} project={project} zh={t('zh','en')==='zh'} onChange={action=>setPolicyIntent({id:item.id,action})}/>;
  }
  function skillActions(item: Skill) {
    return !selecting && <>
      {item.state&&<DshPolicyChannels state={item.state} name={item.name} disabled={busy||!!state?.refreshing} project={project} zh={t('zh','en')==='zh'} onChange={action=>setPolicyIntent({id:item.id,action})}/>}
      {config.reveal && <Hint text={t('在访达中显示', 'Show in Finder')}><Button variant="ghost" size="icon-sm" data-preserve-appearance={!locating} disabled={busy || !!locating} aria-label={t(`在访达中显示 ${item.name}`, `Show ${item.name} in Finder`)} onClick={() => void revealSkill(item)}><FolderOpenIcon aria-hidden="true" /></Button></Hint>}
      {skillLifecycle(item) === 'managed' && item.managedUpdateable && updateItem(item) && <Hint text={t('更新技能', 'Update skill')}><Button variant="ghost" size="icon-sm" data-preserve-appearance={true} disabled={busy || state?.refreshing} aria-label={t(`更新 ${item.name}`, `Update ${item.name}`)} onClick={event => void reviewSkillUpdate(item, event.currentTarget)}><CircleArrowUpIcon className="text-skill-update" aria-hidden="true" /></Button></Hint>}
      {item.removable && <Hint text={t('卸载', 'Uninstall')}><Button variant="ghost" size="icon-sm" data-preserve-appearance={true} disabled={busy || state?.refreshing} aria-label={t(`卸载 ${item.name}`, `Uninstall ${item.name}`)} onClick={event => void reviewRemoval([item], event.currentTarget)}><Trash2Icon aria-hidden="true" /></Button></Hint>}
    </>;
  }
  const policySkills = (selecting ? chosen : items.filter(item=>item.id===policyIntent?.id)).map(asInstalled);
  const policyTarget:Target={host:'local',scope:project?'project':'global',projectPath:selectedWorkspace?.path??null};
  async function savePolicy(change:DshPolicySubmission) {
    const skills=change.files.map(({file,revision})=>{
      const item=items.find(item=>item.state?.file===file);
      if(!item)throw new Error('policy-conflict');
      return {id:item.id,revision};
    });
    await writeRequest('policy',{...destination,collection:'native',operation:change.action,configurationRevision:change.configurationRevision,policyRevision:change.revision,skills});
  }
  const policyControls=<DshBatchControls controller={policyController} skills={policySkills} target={policyTarget} contextKey={null} revision={state?.data?.configurationRevision ?? ''} policyRevision={state?.data?.policy?.revision??''} home={config.userHome} disabled={busy||!!state?.refreshing} maxPolicySkills={policyLimit} zh={t('zh','en')==='zh'} onBusy={setPolicyBusy} onSnapshot={onMutation} onChanged={onMutation} allowRemoval={false} showControls={!!selecting} savePolicy={savePolicy}/>;
  const detailOpen = !!detail;
  useLayoutEffect(() => onDetailChange(detailOpen), [detailOpen, onDetailChange]);
  useLayoutEffect(() => {
    if (detailOpen) {
      getScrollContainer()?.scrollTo({ top: 0 });
      detailBack.current?.focus({ preventScroll: true });
    }
    else if (lastCard.current) {
      listScroller()?.scrollTo({ top: listScroll.current });
      (cardButtons.current.get(lastCard.current) ?? searchInput.current)?.focus({ preventScroll: true });
      lastCard.current = '';
    }
  }, [detailOpen, getScrollContainer]);
  const removalSource = removal && removal.items.every(item => removal.kinds[item.id] === 'managed') && !removal.source && !selecting && removal.items.length === 1
    ? managed.find(item => item.id === removal.items[0].id)?.installation?.source
    : null;
  const sourceGroup = removalSource ? managed.filter(item => item.installation?.source === removalSource) : [];
  function reviewSourceRemoval() {
    if (removalSource && actionTrigger.current) void reviewRemoval(sourceGroup, actionTrigger.current, removalSource);
  }
  const showRemoval = <>
    <RemoveSkills items={removal?.items} excluded={removal?.excluded} kind={removal && new Set(removal.items.map(item => removal.kinds[item.id])).size > 1 ? 'mixed' : removal?.items.some(item => removal.kinds[item.id] === 'native') ? 'native' : 'managed'} close={() => setRemoval(undefined)} remove={removeSkills}
      t={t} home={config.userHome} source={removal?.source} reviewing={reviewing} restoreFocus={removalResult ? () => {} : restoreFocus}
      onSource={removalSource && (batchLimit === undefined || sourceGroup.filter(item => item.removable).length <= batchLimit) ? reviewSourceRemoval : undefined}/>
    <Modal open={!removal && !!removalResult} title={t('卸载结果', 'Uninstall result')} onClose={() => setRemovalResult(undefined)} onClosed={restoreFocus}>
      {removalResult && <OperationResults result={removalResult} action="remove" operation={null} home={config.userHome} zh={t('zh', 'en') === 'zh'} busy={false} inventoryExpected={false} distinguishPaths/>}
      <ModalActions><Button onClick={() => setRemovalResult(undefined)}>{t('完成', 'Done')}</Button></ModalActions>
    </Modal>
  </>;
  const showUpdate = <AlertDialog open={!!updateReview} onOpenChange={open => { if (!open && !updating) { setUpdateReview(undefined); restoreFocus(); } }}>
    <AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{t('技能更新', 'Skill update')}</AlertDialogTitle>
      <AlertDialogDescription>{updateReview && (updateReview.changed
        ? t('更新可能覆盖本地修改。共用此目录的智能体会使用更新后的内容。', 'Updates may overwrite local edits. Agents sharing this folder will use the updated content.')
        : t('来源内容与当前技能相同。', 'The source content matches the installed skill.'))}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogBody className="grid gap-4">
      {updateReview && <UpdateReviewList items={[updateReview.item]} home={config.userHome} zh={t('zh', 'en') === 'zh'} onCompare={url => void storeBackend.open(url)} />}
      {!!updateReview?.changedFiles.length && <div className="min-w-0 text-sm"><p className="font-medium">{t('变化的文件', 'Changed files')}</p><ul className="mt-2 max-h-36 space-y-1 overflow-y-auto text-muted-foreground">{updateReview.changedFiles.map(path => <li key={path} className="truncate font-mono text-xs" title={path}>{path}</li>)}</ul></div>}
      </AlertDialogBody>
      <AlertDialogFooter><AlertDialogCancel disabled={updating}>{t('关闭', 'Close')}</AlertDialogCancel>
        {updateReview?.changed && <Button disabled={updating} onClick={() => void applySkillUpdate()}>{updating ? t('更新中…', 'Updating…') : t('确认更新', 'Update')}</Button>}</AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
  const showBatchUpdate = <AlertDialog open={!!batchUpdate || !!batchUpdateResult} onOpenChange={open => { if (!open && !updating) { setBatchUpdate(undefined); setBatchUpdateResult(undefined); restoreFocus(); } }}>
    <AlertDialogContent size={batchUpdate && batchUpdate.items.length > 1 ? "wide" : "default"}><AlertDialogHeader><AlertDialogTitle>{batchUpdateResult ? t('更新结果', 'Update result') : batchReview.title}</AlertDialogTitle>
      <AlertDialogDescription>{batchUpdateResult
        ? t(`已更新 ${batchUpdateResult.updated.length} 项，已是最新 ${batchUpdateResult.current.length} 项，未完成 ${batchUpdateResult.failed.length} 项。`, `${batchUpdateResult.updated.length} updated, ${batchUpdateResult.current.length} already current, ${batchUpdateResult.failed.length} unfinished.`)
        : batchUpdate && batchReview.impact}</AlertDialogDescription>
      {!!batchUpdateResult?.failed.length && <p className="text-sm text-destructive">{batchUpdateResult.failed.join('、')}</p>}
    </AlertDialogHeader>
    {batchUpdate && <AlertDialogBody><UpdateReviewList items={batchUpdate.items} overwrite={batchReview.overwrite} home={config.userHome} zh={t('zh', 'en') === 'zh'} onCompare={url => void storeBackend.open(url)} /></AlertDialogBody>}
    <AlertDialogFooter><AlertDialogCancel disabled={updating}>{batchUpdateResult ? t('完成', 'Done') : t('取消', 'Cancel')}</AlertDialogCancel>
      {batchUpdate && <Button disabled={updating || !batchReview.selected.length} onClick={() => void applyBatchUpdate()}>{updating ? t('更新中…', 'Updating…') : batchReview.action}</Button>}</AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
  if (detailOpen && detail) return <SkillDetail>
    <SkillDetailHeader title={detail.name} description={detail.description} backLabel={t('返回技能列表', 'Back to skills')}
      backRef={detailBack} backDisabled={busy} onBack={() => setOpenSkill('')}
      actions={<>{skillLifecycle(detail) === 'managed' && detail.managedUpdateable && updateItem(detail) && <Button variant="outline" size="sm" disabled={busy || state?.refreshing}
        onClick={event => void reviewSkillUpdate(detail, event.currentTarget)}><CircleArrowUpIcon data-icon="inline-start" className="text-skill-update" aria-hidden="true"/>{t('更新技能', 'Update skill')}</Button>}
        {detail.removable && <Hint text={t('卸载', 'Uninstall')}><Button variant="ghost" size="icon-sm" disabled={busy || state?.refreshing}
        aria-label={t(`卸载 ${detail.name}`, `Uninstall ${detail.name}`)} onClick={event => void reviewRemoval([detail], event.currentTarget)}><Trash2Icon aria-hidden="true"/></Button></Hint>}</>}/>
    <Details sameSource={detailOrigin && sameOriginCount > 1 && <Button size="sm" variant="outline" className="ml-2" disabled={busy || !!state?.refreshing}
      onClick={() => { changeFilters({ ...emptyFilters, source: detailOrigin }); setOpenSkill(''); }}>
      {t('查看同源技能', 'View from same source')} · {sameOriginCount}
    </Button>} viewDiff={viewDiff} key={detail.id} skill={detail} home={config.userHome} collection={skillLifecycle(detail)} workspace={workspaceId} revision={revision} t={t} onRetry={refresh} onOpen={config.reveal ? () => void revealSkill(detail) : undefined}/>
    {showRemoval}
    {showUpdate}
    {showBatchUpdate}
  </SkillDetail>;
  return <div className="inventory-content flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-hidden">
    {showRemoval}
    {showUpdate}
    {showBatchUpdate}
    {!selecting&&policyControls}
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-hidden">
      {enabled && <InventoryToolbar>
        <div className="toolbar-filters flex shrink-0 items-center gap-2">
          <InventoryToolbarSearch inputRef={searchInput} label={t('搜索技能', 'Search skills')} placeholder={t('搜索技能或来源…', 'Search skills or sources…')} value={query} onChange={query => changeFilters({ query })} />
          <SkillFilterControls sources={sources} activeSource={activeSource} status={showStatus ? managedStatus : undefined}
            additionalCount={Number(presetId !== 'all') + Number(quick.active !== 'all')}
            zh={t('zh', 'en') === 'zh'} disabled={busy || !!state?.refreshing}
            onChange={next => changeFilters({ ...next, update: 'all' })} onClear={filtered || quick.active !== 'all' ? clearFilters : undefined}>
            {hasContext && <DropdownMenu>
              <DropdownMenuTrigger asChild><InventoryToolbarFilterTrigger label={t('范围', 'Scope')} ariaLabel={t('筛选范围', 'Filter scope')} count={Number(presetId !== 'all')} disabled={busy || !!state?.refreshing} /></DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="dsh-filter-menu">
                {project && selectedWorkspace && <><DropdownMenuLabel>{t('项目', 'Project')}</DropdownMenuLabel><DropdownMenuRadioGroup value={workspaceId} onValueChange={value => { onCount('project', null); preferences.workspace = value; setWorkspace(value); setSelection(undefined); setOpenSkill(''); }}>{config.workspaces.map(item => <DropdownMenuRadioItem key={item.id} value={item.id} title={workspaceLabel(item)}><span className="truncate">{workspaceLabel(item)}</span></DropdownMenuRadioItem>)}</DropdownMenuRadioGroup></>}
                {!!presetChoices.length && <>{project && selectedWorkspace && <DropdownMenuSeparator />}<DropdownMenuLabel>{t('智能体预设', 'Agent preset')}</DropdownMenuLabel><DropdownMenuRadioGroup value={presetId} onValueChange={value => { preferences.preset = value; setPreset(value); setSelection(undefined); setOpenSkill(''); }}><DropdownMenuRadioItem value="all">{t('全部预设', 'All presets')}</DropdownMenuRadioItem>{presetChoices.map(item => <DropdownMenuRadioItem key={item.id} value={item.id}>{presetText(item, t).name}</DropdownMenuRadioItem>)}</DropdownMenuRadioGroup></>}
              </DropdownMenuContent>
            </DropdownMenu>}
            <UpdateStatusFilter counts={quick.counts} active={quick.active} zh={t('zh', 'en') === 'zh'}
              disabled={busy || checkingContext || !!state?.refreshing} onChange={value => changeFilters({ update: value })} />
          </SkillFilterControls>
          {quick.active === 'issues' && <UpdateCheckFailures key={context+sourceFilter} failures={failedChecks} disabled={busy || checkingContext || checkingUpdates || !!state?.refreshing} zh={t('zh', 'en') === 'zh'} retry={ids => void checkUpdates(ids)} />}
          <InventoryToolbarRefresh label={t('刷新', 'Refresh')} busy={!!state?.refreshing || checkingContext} disabled={checkingContext} onClick={() => void refreshContext()} />
        </div>
        <div className="toolbar-actions ml-auto flex shrink-0 items-center gap-2">
          <InventoryToolbarCheckUpdates label={t('检查更新', 'Check updates')} disabledReason={bySource && !updateable.length ? t('此来源下没有可检查更新的技能', 'No skills from this source support update checks') : undefined} scope={bySource ? activeSource?.label : undefined} checking={checkingUpdates} disabled={busy || checkingContext || checkingUpdates || !!state?.refreshing || !updateable.length} onClick={() => void checkUpdates()} />
          {(selecting || eligible.length > 0) && <InventoryToolbarBatchSelect buttonRef={bulkTrigger} label={t('批量选择', 'Select multiple')} cancelLabel={t('取消选择', 'Cancel selection')} selecting={selecting} disabled={busy || (!selecting && !eligible.length)} onClick={() => { setSelection(selecting ? undefined : { context, ids: [] }); setOpenSkill(''); }} />}
          <Button size="sm" disabled={!anyTarget} onClick={add}><PackagePlusIcon data-icon="inline-start" />{t('安装技能', 'Add skills')}</Button>
        </div>
      </InventoryToolbar>}
      {selecting && <BulkSelectionBar framed count={chosen.length} disabled={busy || !eligible.length} zh={t('zh', 'en') === 'zh'} onSelectAll={() => selectVisible()} onInvert={() => selectVisible(true)}>{policyControls}<Button variant="outline" size="sm" disabled={busy || !batchUpdateable.length} onClick={event => { rememberTrigger(event.currentTarget); setBatchUpdateResult(undefined); setBatchUpdate({ items: batchUpdateable, destination }); }}><CircleArrowUpIcon data-icon="inline-start" />{t('更新', 'Update')}</Button><Button variant="destructive" size="sm" disabled={busy || !uninstallable.length || exceedsRemovalLimit} onClick={event => void reviewRemoval(chosen, event.currentTarget)}><Trash2Icon data-icon="inline-start" />{t('卸载', 'Uninstall')}</Button></BulkSelectionBar>}
      {exceedsRemovalLimit && <p role="status" className="text-sm text-muted-foreground">{t(`每次最多卸载 ${batchLimit} 项。请减少选择。`, `Select at most ${batchLimit} skills to uninstall at once.`)}</p>}
      {exceedsPolicyLimit && <p role="status" className="text-sm text-muted-foreground">{t(`每次最多为 ${policyLimit} 个技能修改启用状态或调用方式。`, `Change enablement or invocation for at most ${policyLimit} skills at once.`)}</p>}
      <div className="app-content inventory-card-scrollbar min-w-0 p-1" data-dsh-inventory-scroll>
      {!enabled ? <><Notice title={t('暂无项目工作区', 'No project workspaces')} description={t('在 DSH 添加项目后，刷新工作区列表。', 'Add a project in DSH, then refresh the workspace list.')} /><Button variant="outline" className="self-center" disabled={checkingContext} onClick={() => void refreshContext()}>{t('刷新', 'Refresh')}</Button></>
        : !state ? <LoadingCards label={t('读取技能', 'Reading skills')} variant="inventory" className="skill-grid gap-3" />
        : state.failed ? <InventoryEmpty kind="failed" zh={t('zh', 'en') === 'zh'} disabled={state.refreshing} onRetry={refresh} onClear={clearFilters} onAdd={add} />
        : <>
          {state.data?.policy?.status==='error'&&<Alert variant="destructive"><AlertDescription>{t('技能启用与调用设置无法读取，请检查设置文件后刷新。','Enablement and invocation settings could not be read. Check the settings file and refresh.')}<p className="break-all font-mono text-xs">{state.data.policy.file}</p></AlertDescription></Alert>}
          {state.data?.ownership === 'error' && <Alert variant="destructive"><AlertDescription role="alert">{t('无法读取安装记录，暂时无法确认哪些技能由 Skills Space 管理。已列出的技能仍会显示，暂时无法卸载。', 'Installation records could not be read. Managed ownership and removal are unavailable; known items are retained.')}{visible.length > 0 && <Button variant="outline" size="sm" className="mt-2" disabled={state.refreshing} onClick={refresh}>{t('重新读取安装记录', 'Reload installation records')}</Button>}</AlertDescription></Alert>}
          {partial && <Alert><AlertDescription>{directoryState.failed.length ? t(`以下预设的技能目录未能完整读取：${presetNames(directoryState.failed)}。请检查目录设置后刷新。`, `Skill directories could not be fully read for ${presetNames(directoryState.failed)}. Check their directory settings and refresh.`) : state.data?.managedPartial ? t('共享技能目录未能完整读取，请刷新重试。', 'The shared skill directory could not be fully read. Refresh to retry.') : t('部分技能文件无法读取，请刷新重试。', 'Some skill files could not be read. Refresh to retry.')}</AlertDescription></Alert>}
          {!visible.length ? <InventoryEmpty kind={state.data?.ownership === 'error' ? 'failed' : partial ? 'failed' : filtered ? 'filtered' : 'managed'} zh={t('zh', 'en') === 'zh'} disabled={state.refreshing || (!filtered && !anyTarget)} onRetry={refresh} onClear={clearFilters} onAdd={add} />
            : <div ref={cardGrid} className="skill-grid grid gap-3" data-dsh-inventory-grid aria-busy={policyBusy || !!state?.refreshing}>{cardItems.map(item => {
              const indicators = !selecting ? skillCardIndicators({
                name: item.name, entry: checked(item), zh: t('zh', 'en') === 'zh',
                notes: item.shadowed ? [t('存在优先级更高的同名技能。', 'A higher-priority skill has the same name.')] : [],
                onOpen: () => showCard(item), onViewDiff: () => showCard(item, true),
              }) : null;
              return <InventoryCard key={item.id} onOpen={selecting && !selectable(item) ? undefined : () => selecting ? toggleSkill(item.id) : showCard(item)}>
                <InventoryCardHeader control={<>{indicators?.localChanges}{skillSwitch(item)}</>} selection={selecting && <Checkbox aria-label={t(`选择 ${item.name}`, `Select ${item.name}`)} disabled={busy || !selectable(item)} checked={chosen.includes(item)} onCheckedChange={() => toggleSkill(item.id)} />}
                  heading={selecting ? <span className="block max-w-full truncate">{item.name}</span> : <button type="button" ref={element => { if (element) cardButtons.current.set(item.id, element); else cardButtons.current.delete(item.id); }} className="block max-w-full truncate text-left" onClick={() => showCard(item)}>{item.name}</button>}
                  information={indicators?.information}
                  description={<OverflowText className="min-h-10 line-clamp-2 leading-5" text={item.description} />} />
                <InventoryCardFooter metadata={<span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"><FolderOpenIcon aria-hidden="true" className="size-3.5 shrink-0" /><span className="truncate">{inventorySource(item, skillLifecycle(item), t)}</span></span>}>{skillActions(item)}</InventoryCardFooter>
              </InventoryCard>;
            })}</div>}
        </>}
        {!!state?.data && visible.length > 12 && <InventoryPagination key={`${cardPageKey}:${cardPageSize}`} pages={cardPageCount} page={cardPage} size={cardPageSize} zh={t('zh', 'en') === 'zh'} embedded pageDisabled={busy || !!state?.refreshing} onPage={next => {setCardPageChoice({key:cardPageKey,page:next});listScroller()?.scrollTo({top:0});}} onSize={size => {setCardPageSizeOverride(size);setCardPageChoice({key:cardPageKey,page:1});listScroller()?.scrollTo({top:0});}} />}
      </div>
    </div>
  </div>;
}

function Space({ config, reload, failed, t, workspace, view, chooseDirectory, inventoryRevision, onMutation }: {
  config?: Bootstrap; reload: () => Promise<boolean>; failed: boolean; t: Translate; workspace: boolean; view: SessionView;
  chooseDirectory: () => Promise<string | null>;
  inventoryRevision: number; onMutation: () => void;
}) {
  const [scope, setScope] = useState(view.scope);
  const [counts, setCounts] = useState<{global: number | null; project: number | null}>({global: null, project: null});
  const onCount = useCallback((key: 'global' | 'project', count: number | null) => setCounts(current => current[key] === count ? current : {...current, [key]: count}), []);
  const inventoryMutated = useCallback(() => { setCounts({global: null, project: null}); onMutation(); }, [onMutation]);
  const [detailOpen, setDetailOpen] = useState(false);
  const [installation, setInstallation] = useState<InstallationStart>();
  const [inventoryVersion, setInventoryVersion] = useState(0);
  const [store] = useState(() => ({ current: createMarketplaceSession() }));
  const container = useRef<HTMLElement>(null);
  const installOpener = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!installation && installOpener.current) {
      installOpener.current.focus();
      installOpener.current = null;
    }
  }, [installation]);
  const scrollContainer = useCallback(() => {
    const localScroller = container.current?.closest<HTMLElement>('.dsh-skills-scroll');
    if (localScroller) return localScroller;
    const root = container.current?.getRootNode();
    for (let node = root instanceof ShadowRoot ? root.host.parentElement : null; node; node = node.parentElement) {
      if (/(auto|scroll)/.test(getComputedStyle(node).overflowY)) return node;
    }
    return null;
  }, []);
  const storeScrollContainer = useCallback(() => container.current?.querySelector<HTMLElement>('#store-list') ?? scrollContainer(), [scrollContainer]);
  const wideInventoryPageSize = useWideInventoryPageSize();
  const [pageSizeOverride, setPageSizeOverride] = useState<number | null>(null);
  const pageSize = pageSizeOverride ?? wideInventoryPageSize;
  function changeScope(value: string) { view.scope = value; setDetailOpen(false); setScope(value); scrollContainer()?.scrollTo({ top: 0 }); }
  function startInstall(start: InstallationStart) {
    const root = container.current?.getRootNode();
    const active = root instanceof ShadowRoot ? root.activeElement : document.activeElement;
    installOpener.current = active instanceof HTMLElement ? active : null;
    setInstallation(start);
  }
  function complete(target: Destination, _collection: 'managed' | 'native') {
    const next = target.workspace ? "project" : "global";
    view[next].workspace = target.workspace ?? "";
    view[next].preset = 'all';
    view[next].filters = new Map(view[next].filters).set(JSON.stringify([config?.configuration?.path, target.workspace ?? "", 'all']), emptyFilters);
    installOpener.current = container.current?.querySelector<HTMLButtonElement>(`[data-skill-scope-tab="${next}"]`) ?? null;
    setInventoryVersion(current => current + 1);
    setCounts({global: null, project: null});
    setInstallation(undefined);
    changeScope(next);
  }
  return <section ref={container} className={workspace ? `mx-auto flex w-full ${detailOpen ? "max-w-[960px]" : "max-w-[1320px] h-full min-h-0 overflow-hidden"} flex-col gap-3 px-6 pb-7 pt-20` : `dsh-settings-space flex min-w-0 flex-col gap-3 ${detailOpen ? "min-h-full" : "h-full min-h-0 overflow-hidden"}`}>
    {!detailOpen && <header className="flex min-w-0 flex-col gap-1 pb-1">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <h1 className="text-xl font-semibold">{t("技能空间", "Skills Space")}</h1>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <Button variant="ghost" size="sm" aria-label={t('打开 GitHub 项目', 'Open GitHub repository')} onClick={() => void storeBackend.open(repository)}><GithubIcon data-icon="inline-start" aria-hidden="true" />GitHub</Button>
          <Button variant="ghost" size="sm" onClick={() => void storeBackend.open(`${repository}/issues/new`)}><BugIcon data-icon="inline-start" aria-hidden="true" />{t('报告问题', 'Report issue')}</Button>
        </div>
      </div>
      <p className="text-sm text-muted-foreground">{t('查看全局与项目技能，安装和维护托管技能。', 'Browse global and project skills, and install or maintain managed skills.')}</p>
    </header>}
    {failed && !config ? <><Notice title={t("无法连接技能空间", "Could not load Skills Space")} /><Button variant="outline" className="self-start" onClick={reload}>{t("重试", "Retry")}</Button></>
      : !config ? <Loading label={t("读取技能空间", "Loading Skills Space")} /> : <>
      {installation && <Installation config={config} start={installation} t={t} chooseDirectory={chooseDirectory} onClose={() => setInstallation(undefined)} onComplete={complete}
        editConfig={(destination,edit)=>writeRequest("edit-install-config", {...destination,edit})}
        loadConfig={destination=>writeRequest("install-config", {...destination})}
        preview={(source, destination, includeInternal, configVersion) => writeRequest<InstallPreview>("preview", { source, ...destination, includeInternal, configVersion })}
        install={(token, names, destination, rename) => writeRequest<InstallResult>("install", { token, names, ...destination, rename }).finally(onMutation)} />}
      <div className={detailOpen ? undefined : "flex min-h-0 flex-1 flex-col"}><Tabs value={scope} onValueChange={changeScope} className={detailOpen ? undefined : "min-h-0 flex-1 overflow-hidden"}>
        {!detailOpen && <TabsList variant="quiet" className="page-tabs" aria-label={t("技能空间范围", "Skills Space scope")}>
          <TabsTrigger data-skill-scope-tab="global" value="global"><GlobeIcon aria-hidden="true" />{t("全局管理", "Global")}{counts.global !== null && <span className="text-xs tabular-nums text-muted-foreground">{counts.global}</span>}</TabsTrigger>
          <TabsTrigger data-skill-scope-tab="project" value="project"><FolderOpenIcon aria-hidden="true" />{t("项目管理", "Projects")}{counts.project !== null && <span className="text-xs tabular-nums text-muted-foreground">{counts.project}</span>}</TabsTrigger>
          <TabsTrigger value="store"><StoreIcon aria-hidden="true" />{t("技能商店", "Skill store")}</TabsTrigger>
        </TabsList>}
        <TabsContent value="global" className={detailOpen ? undefined : "flex min-h-0 flex-1 flex-col overflow-hidden"}><InventoryPage key={inventoryVersion} config={config} project={false} t={t} preferences={view.global} reload={reload} onInstall={destination => startInstall({ destination })} inventoryRevision={inventoryRevision} onMutation={inventoryMutated} onCount={onCount} onDetailChange={setDetailOpen} getScrollContainer={scrollContainer} /></TabsContent>
        <TabsContent value="project" className={detailOpen ? undefined : "flex min-h-0 flex-1 flex-col overflow-hidden"}><InventoryPage key={inventoryVersion} config={config} project t={t} preferences={view.project} reload={reload} onInstall={destination => startInstall({ destination })} inventoryRevision={inventoryRevision} onMutation={inventoryMutated} onCount={onCount} onDetailChange={setDetailOpen} getScrollContainer={scrollContainer} /></TabsContent>
        <TabsContent value="store" className={detailOpen ? undefined : "flex min-h-0 flex-1 flex-col overflow-hidden"}><SkillStore zh={t("zh", "en") === "zh"} initialPageSize={pageSize} onPageSize={async value => setPageSizeOverride(value)}
          disabled={!hasInstallationTarget(config)} session={store} backend={storeBackend} getScrollContainer={storeScrollContainer} onDetailChange={setDetailOpen} embedded
          onInstall={(source, _agents, skills) => startInstall({ source, skills, destination: { workspace: null } })} /></TabsContent>
      </Tabs></div>
    </>}
  </section>;
}

type PresetDraft = { revision: string; fields: DirectoryDraft };

function PluginSettings({ config, failed, reload, changePlacement, t, directoryDrafts, directorySaved, chooseDirectory }: {
  config?: Bootstrap; failed: boolean; reload: () => Promise<boolean>; changePlacement: (value: Placement) => Promise<void>; t: Translate; directoryDrafts: Map<string, PresetDraft>;
  directorySaved: (preset: string, value: DirectoryConfiguration) => void;
  chooseDirectory:()=>Promise<string|null>;
}) {
  const [presetId, setPresetId] = useState("");
  const [directoryPending, setDirectoryPending] = useState(false);
  const [refreshingSettings,setRefreshingSettings] = useState(false);
  const [openingConfiguration,setOpeningConfiguration]=useState(false);
  const [configurationError,setConfigurationError]=useState<string>();
  const [editorVersion, redrawDraft] = useState(0);
  function discardDraft(key: string) { directoryDrafts.delete(key); redrawDraft(value => value + 1); }
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<"saved" | "failed">();
  const selected = config?.presets.find(item => item.id === presetId) ?? config?.presets[0];
  const selectedDraft = selected ? directoryDrafts.get(selected.id) : undefined;
  const selectedDirectory = selected?.directoryEdit;
  const editor = useRef<DirectoryEditorHandle>(null);
  const [confirmLeave,setConfirmLeave] = useState(false);
  const pendingNavigation = useRef<(()=>void)|undefined>(undefined);
  const continuing = useRef(false);
  function requestLeave(action:()=>void) {
    if(directoryPending||refreshingSettings)return;
    if(editor.current?.dirty || selectedDraft && selectedDirectory && JSON.stringify(selectedDraft.fields)!==JSON.stringify(directoryDraft(selectedDirectory))) {
      pendingNavigation.current=action;setConfirmLeave(true);
    } else action();
  }
  function choosePreset(next:string) {if(next!==selected?.id)requestLeave(()=>{if(selected)discardDraft(selected.id);setPresetId(next);});}
  async function refreshSettings(){
    if(directoryPending||refreshingSettings)return;
    setRefreshingSettings(true);
    try{if(await reload()&&selected)discardDraft(selected.id);}finally{setRefreshingSettings(false);}
  }
  function settled(saved:boolean) {
    if(!continuing.current)return;
    continuing.current=false;
    const action=pendingNavigation.current;pendingNavigation.current=undefined;
    if(saved)action?.();
  }
  function discardAndContinue(){
    const action=pendingNavigation.current;pendingNavigation.current=undefined;setConfirmLeave(false);action?.();
  }
  async function openConfiguration(){
    if(openingConfiguration)return;
    setOpeningConfiguration(true);setConfigurationError(undefined);
    try{
      if(selected)discardDraft(selected.id);
      const result=await writeRequest<{opened:boolean}>('open-configuration',{});
      if(!result.opened)throw new Error(t('系统没有接受打开请求。','The system did not accept the open request.'));
    }catch(error){setConfigurationError(error instanceof Error?error.message:String(error));}
    finally{setOpeningConfiguration(false);}
  }
  async function save(value: string) {
    if (pending || value === config?.placement || (value !== "settings" && value !== "sidebar" && value !== "both")) return;
    setPending(true);
    setResult(undefined);
    try { await changePlacement(value); setResult("saved"); notifySuccess(t("入口位置已保存。", "Entry placement saved.")); }
    catch { setResult("failed"); }
    finally { setPending(false); }
  }
  if (!config && failed) return <Button variant="outline" onClick={reload}>{t("重新读取技能空间设置", "Reload Skills Space settings")}</Button>;
  if (!config) return <Loading label={t("读取技能空间设置", "Loading Skills Space settings")} />;
  return <div className="flex min-w-0 flex-col gap-4 py-3">
    {failed && <Alert variant="destructive"><AlertDescription role="alert">{t("无法重新读取最新设置，当前显示上次确认的值，草稿仍保留。", "Could not reload the latest settings. Showing the last confirmed values; your draft is retained.")}
      <Button type="button" variant="outline" size="sm" className="mt-2" onClick={() => requestLeave(()=>{void refreshSettings();})}>{t("重新读取", "Reload")}</Button>
    </AlertDescription></Alert>}
    <Card><CardHeader><CardTitle>{t("入口位置", "Entry placement")}</CardTitle></CardHeader><CardContent aria-busy={pending}>
      <ToggleGroup type="single" size="sm" className="segmented-control" disabled={pending} value={config.placement} onValueChange={value => void save(value)} aria-label={t("入口位置", "Entry placement")}>
        <ToggleGroupItem value="settings">{t("仅在设置中", "Settings")}</ToggleGroupItem>
        <ToggleGroupItem value="sidebar">{t("仅在侧栏", "Sidebar")}</ToggleGroupItem>
        <ToggleGroupItem value="both">{t("设置和侧栏", "Both")}</ToggleGroupItem>
      </ToggleGroup>
      {(pending || result === "failed") && <p className={result === "failed" ? "mt-2 text-sm text-destructive" : "mt-2 text-sm text-muted-foreground"} role="status">
        {pending ? t("正在保存入口位置…", "Saving entry placement…") : t("无法保存入口位置，请重新选择展示位置重试。", "Could not save entry placement. Select a placement again to retry.")}
      </p>}
    </CardContent></Card>
    <AlertDialog open={confirmLeave} onOpenChange={open=>{if(!open){setConfirmLeave(false);pendingNavigation.current=undefined;}}}>
      <AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{t('保存 DSH 设置？','Save DSH settings?')}</AlertDialogTitle>
        <AlertDialogDescription>{t('修改尚未保存。','You have unsaved changes.')}</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>{t('继续编辑','Keep editing')}</AlertDialogCancel>
          <Button variant="outline" onClick={discardAndContinue}>{t('放弃修改','Discard changes')}</Button>
          <Button disabled={!editor.current?.canSave} onClick={()=>{continuing.current=true;setConfirmLeave(false);editor.current?.save();}}>{t('保存并继续','Save and continue')}</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
      {config.configuration&&<span className="min-w-0 truncate font-mono text-xs text-muted-foreground" title={config.configuration.path}>{config.configuration.path}</span>}
      <Hint text={t('重新读取','Reload')}><Button variant="outline" size="icon-sm" disabled={directoryPending||pending||refreshingSettings} aria-label={t('重新读取 DSH 设置','Reload DSH settings')} onClick={()=>requestLeave(()=>{void refreshSettings();})}><RefreshCwIcon aria-hidden="true"/></Button></Hint>
    </div>
    {configurationError&&<Alert variant="destructive" role="alert"><AlertDescription>{configurationError}</AlertDescription></Alert>}
    <Card><CardHeader><div className="flex min-w-0 items-center justify-between gap-3"><CardTitle>{t('智能体预设', 'Agent presets')}</CardTitle>{config.configuration&&<Button variant="outline" size="sm" disabled={directoryPending||refreshingSettings||openingConfiguration||!config.configuration.exists||!config.configuration.canOpen} onClick={()=>requestLeave(()=>{void openConfiguration();})}><FilePenLineIcon data-icon="inline-start" aria-hidden="true"/>{openingConfiguration?t('正在打开…','Opening…'):t('打开配置文件','Open configuration file')}</Button>}</div><CardDescription>{t('选择要配置技能目录的智能体预设。', 'Choose the Agent preset whose skill directories you want to configure.')}</CardDescription></CardHeader>
      <CardContent>{config.presets.length ? <PresetChoiceCards label={t('智能体预设', 'Agent presets')} value={selected?.id ?? ''} disabled={directoryPending||refreshingSettings}
        choices={config.presets.map(item => ({ key: item.id, identifier: item.id, ...presetText(item, t) }))} onChange={choosePreset} /> : <DshPresetEmpty zh={t("zh","en")==="zh"}/>}</CardContent>
    </Card>
    {selected && <Card><CardHeader><CardTitle>{t(`技能目录（${presetText(selected, t).name}）`, `Skill directories (${presetText(selected, t).name})`)}</CardTitle></CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-3">
      {selected?.directoryReadOnly && selected.directories.length > 0 && <p className="text-sm text-muted-foreground">{directoryRestriction(selected.directoryReadOnly, t)}</p>}
      {selected && selectedDirectory ? <DirectorySettings controller={editor} key={`${selected.id}:${editorVersion}`} chooseDirectory={chooseDirectory} openDirectory={config.reveal?path=>writeRequest<void>('open-directory',{preset:selected.id,path}):undefined} value={selectedDirectory} onSettled={settled} t={t} onBusyChange={setDirectoryPending}
        reload={async () => {
          if (!await reload()) throw new Error("directory-readback");
          if (directoryDrafts.get(selected.id) === selectedDraft) discardDraft(selected.id);
        }}
        stale={refreshingSettings||Boolean(selectedDraft && selectedDraft.revision !== selectedDirectory.revision)}
        draft={selectedDraft?.fields ?? directoryDraft(selectedDirectory)}
        onChange={next => {
          directoryDrafts.set(selected.id, { revision: selectedDraft?.revision ?? selectedDirectory.revision, fields: next });
          redrawDraft(value => value + 1);
        }}
        onRestore={async () => {
          const saved = await writeRequest<DirectoryConfiguration>('directories', { preset: selected.id, revision: selectedDraft?.revision ?? selectedDirectory.revision, reset: true, confirmOverride: true });
          directorySaved(selected.id, saved);
          if (directoryDrafts.get(selected.id) === selectedDraft) discardDraft(selected.id);
          void reload();
        }}
        onSave={async fields => {
          const saved = await writeRequest<DirectoryConfiguration>("directories", { preset: selected.id, revision: selectedDraft?.revision ?? selectedDirectory.revision, fields, confirmOverride: true });
          directorySaved(selected.id, saved);
          if (directoryDrafts.get(selected.id) === selectedDraft) discardDraft(selected.id);
          void reload();
        }} /> : !selected?.directories.length ? <DshDirectoryEmpty status={selected?.directoryReadOnly==="unknown-provider"?"unknown":"none"} zh={t("zh","en")==="zh"}/>
        : selected.directories.map((directories, index) => <div key={index} className="grid min-w-0 gap-2">
          <dl className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-2 text-sm">
            <dt className="text-muted-foreground">{t("发现默认目录", "Discover default directories")}</dt><dd>{toggleLabel(directories.defaults, t)}</dd>
            <dt className="text-muted-foreground">{t("DSH 技能目录", "DSH skill directory")}</dt><dd className="break-all">{directories.dsh ?? toggleLabel(directories.defaults === false ? false : null, t)}</dd>
            <dt className="text-muted-foreground">{t("共享技能目录", "Shared skill directory")}</dt><dd className="break-all">{directories.shared ?? toggleLabel(directories.defaults === false ? false : null, t)}</dd>
            {directories.builtinAdditional && <><dt className="text-muted-foreground">{t('DSH 内置技能目录','DSH built-in skill directory')}</dt><dd>{t('随 DSH 安装提供','Provided by DSH')}</dd></>}
            <dt className="text-muted-foreground">{t("附加技能目录", "Additional directories")}</dt>
            <dd className="break-all">{directories.additional.length ? <ul>{directories.additional.map((path, position) => <li key={position}>{path}</li>)}</ul> : t("未列出", "None listed")}</dd>
          </dl>
          {directories.partial && <p className="text-sm text-muted-foreground">{t("部分目录由预设动态决定。", "Some directories are resolved by the preset at runtime.")}</p>}
        </div>)}
      </CardContent></Card>}
  </div>;
}

function directoryRestriction(reason: string, t: Translate) {
  if (reason === 'multiple-providers') return t('该预设组合了多份技能目录配置，请在 DSH 的预设配置中分别修改。', 'This preset combines multiple skill directory configurations. Edit them in the host preset configuration.');
  if (reason === 'nested-provider') return t('目录配置位于嵌套配置中，请在 DSH 的预设配置中修改。', 'The directory settings are nested. Edit them in the host preset configuration.');
  if (reason === 'wrapped-provider') return t('目录由其他插件提供，请在对应插件配置中修改。', 'Another plugin provides these directories. Edit that plugin’s configuration.');
  if (reason === 'dynamic-fields') return t('部分目录由动态配置决定，请在 DSH 的预设配置中修改。', 'Some directories depend on dynamic configuration. Edit them in the host preset configuration.');
  return t('DSH 不支持编辑此预设，仅可查看。', 'The host has no editing entry for this preset. These settings are read-only.');
}
function toggleLabel(value: boolean | null, t: Translate) {
  return value === null ? t("由预设决定", "Set by the preset") : value ? t("开启", "On") : t("关闭", "Off");
}

type Stop = () => void;
type Slot = { name: string; id?: string; key?: string; order?: number; label?: () => string };
interface ClientContext {
  slots: {
    inject: (name: string, setup: () => Stop) => Stop;
    register: (slot: Slot, component: (props: { view?: string }) => ReactNode) => Stop;
  };
  theme: {getTheme:()=>{active:{colorScheme:'light'|'dark';tokens:Record<string,string>};revision:number}};
  uiWorkspace: {pickDirectory:()=>Promise<string|null>};
  locale: { getSnapshot: () => { active: string } };
  on: (event: string, listener: () => void) => Stop;
  effect: (setup: () => Stop) => void;
}
export const inject = ["slots", "locale", "uiWorkspace", "theme"];

export function apply(ctx: ClientContext) {
  const appearance:Appearance={subscribe:notify=>ctx.on('theme/change',notify),getSnapshot:()=>ctx.theme.getTheme()};
  const views: Record<"settings" | "workspace", SessionView> = {
    settings: { scope: "global", global: inventoryPreferences(), project: inventoryPreferences() },
    workspace: { scope: "global", global: inventoryPreferences(), project: inventoryPreferences() },
  };
  const directoryDrafts = new Map<string, PresetDraft>();
  const listeners = new Set<() => void>();
  const registrations = new Set<() => void>();
  const abort = new AbortController();
  let snapshot: { config?: Bootstrap; failed: boolean; language: string; inventoryRevision: number } = { failed: false, language: ctx.locale.getSnapshot().active, inventoryRevision: 0 };
  let generation = 0;
  const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
  const current = () => snapshot;
  const update = (next: typeof snapshot) => {
    if (abort.signal.aborted) return;
    const prior = snapshot.config?.placement ?? "settings";
    snapshot = next;
    if ((next.config?.placement ?? "settings") !== prior) for (const reconcile of registrations) reconcile();
    for (const notify of listeners) notify();
  };
  const onMutation = () => update({ ...snapshot, inventoryRevision: snapshot.inventoryRevision + 1 });
  const reload = async () => {
    const run = ++generation;
    try {
      const config = await request<Bootstrap>({}, { signal: abort.signal });
      if (run === generation) update({ ...snapshot, config, failed: false });
      return run === generation;
    } catch {
      if (run === generation) update({ ...snapshot, failed: true });
      return false;
    }
  };
  const directorySaved = (preset: string, value: DirectoryConfiguration) => {
    generation++;
    if (snapshot.config) update({ ...snapshot, failed: false, inventoryRevision: snapshot.inventoryRevision + 1, config: { ...snapshot.config,
      presets: snapshot.config.presets.map(item => item.id === preset ? { ...item, ...value.context, directoryEdit: value } : item),
    } });
  };
  const changePlacement = async (placement: Placement) => {
    try {
      const saved = await request<{ placement: Placement }>({}, {
        method: "POST", signal: abort.signal,
        headers: { "Content-Type": "application/json", "X-DSH-Skills-Space": "placement" },
        body: JSON.stringify({ placement }),
      });
      if (saved.placement !== placement) throw new Error("Placement did not change");
      if (snapshot.config) update({ ...snapshot, config: { ...snapshot.config, placement: saved.placement }, failed: false });
    } finally { void reload(); }
  };
  const label = () => snapshot.language.startsWith("zh") ? "技能空间" : "Skills Space";
  function View({ kind }: { kind: "settings" | "workspace" | "config" }) {
    const state = useSyncExternalStore(subscribe, current);
    const t: Translate = (zh, en) => state.language.startsWith("zh") ? zh : en;
    return <Surface appearance={appearance} scrollable={kind !== "config"}>{kind === "config"
      ? <PluginSettings {...state} t={t} changePlacement={changePlacement} reload={reload} directoryDrafts={directoryDrafts} directorySaved={directorySaved} chooseDirectory={()=>ctx.uiWorkspace.pickDirectory()} />
      : <Space {...state} t={t} workspace={kind === "workspace"} reload={reload} view={views[kind]} onMutation={onMutation} chooseDirectory={()=>ctx.uiWorkspace.pickDirectory()} />}</Surface>;
  }
  function slot(definition: Slot, component: (props: { view?: string }) => ReactNode, visible: (placement: Placement) => boolean) {
    return ctx.slots.inject(definition.name, () => {
      let dispose: Stop | undefined;
      const reconcile = () => {
        if (visible(snapshot.config?.placement ?? "settings")) dispose ??= ctx.slots.register(definition, component);
        else if (dispose) { dispose(); dispose = undefined; }
      };
      registrations.add(reconcile);
      reconcile();
      return () => { registrations.delete(reconcile); dispose?.(); };
    });
  }
  ctx.effect(() => {
    const settingsVisible = (placement: Placement) => placement !== "sidebar";
    const sidebarVisible = (placement: Placement) => placement !== "settings";
    const cleanups = [
      slot({ name: "shell.overlay", id: `${id}-notifications` }, () => <Surface appearance={appearance}><style>{sonnerStyles}</style><Toaster /></Surface>, () => true),
      slot({ name: "settings.section", id, order: 25, label }, () => <View kind="settings" />, settingsVisible),
      slot({ name: "settings.section.icon", id }, SpaceIcon, settingsVisible),
      slot({ name: "main", key: id }, () => <View kind="workspace" />, sidebarVisible),
      slot({ name: "sidebar.panellist", id, order: 10, label }, SpaceIcon, sidebarVisible),
      slot({ name: "plugins.bundle.config", key: id }, props => props.view === "summary" ? null : <View kind="config" />, () => true),
      ctx.on("locale/change", () => update({ ...snapshot, language: ctx.locale.getSnapshot().active })),
      ctx.on("connection/reset", () => void reload()),
    ];
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (![...directoryDrafts].some(([preset, draft]) => {
        const value = snapshot.config?.presets.find(item => item.id === preset)?.directoryEdit;
        return !value || JSON.stringify(draft.fields) !== JSON.stringify(directoryDraft(value));
      })) return;
      event.preventDefault(); event.returnValue = '';
    };
    window.addEventListener('beforeunload', beforeUnload);
    void reload();
    return () => { window.removeEventListener('beforeunload', beforeUnload); abort.abort(); for (const dispose of cleanups.reverse()) dispose(); };
  });
}
