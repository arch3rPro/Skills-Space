import { displayHomePath, skillCollection, type InstalledSkill, type UpdateStatus } from "./upstream.ts";

export type UpdateFilter = "all" | "available" | "modified" | "issues";
export type UpdateFilterCounts = Record<UpdateFilter, number>;
type CheckResult = Pick<UpdateStatus, "status" | "localState">;

// Count cards before pagination. Local edits are independent of the remote status.
export function filterUpdateResults<T>(rows: T[], lookup: (row: T) => CheckResult | undefined, requested: string) {
  const groups: Record<UpdateFilter, T[]> = { all: rows, available: [], modified: [], issues: [] };
  for (const row of rows) {
    const result = lookup(row);
    if (!result) continue;
    if (result.status === "available") groups.available.push(row);
    if (result.localState === "modified") groups.modified.push(row);
    if (result.status === "unknown" || result.status === "removed") groups.issues.push(row);
  }
  const counts: UpdateFilterCounts = {
    all: rows.length, available: groups.available.length, modified: groups.modified.length, issues: groups.issues.length,
  };
  const active: UpdateFilter = (requested === "available" || requested === "modified" || requested === "issues")
    && counts[requested] ? requested : "all";
  return { active, counts, rows: groups[active] };
}

export function updateCheckSummary(entries: Pick<UpdateStatus, "status">[], zh: boolean) {
  const available = entries.filter(item => item.status === "available").length;
  const unknown = entries.filter(item => item.status === "unknown").length;
  const removed = entries.filter(item => item.status === "removed").length;
  const parts: string[] = [];
  if (available) parts.push(zh ? `${available} 个可更新` : `${available} available`);
  if (removed) parts.push(zh ? `${removed} 个在来源中已找不到` : `${removed} missing from the source`);
  if (unknown) parts.push(zh ? `${unknown} 个检查失败` : `${unknown} failed`);
  const total = entries.length;
  const failed = unknown > 0 || removed > 0;
  if (!total) return { message: zh ? "没有可检查的技能。" : "No skills to check.", failed };
  if (!parts.length) return { message: zh ? "未发现可用更新。" : "No updates available.", failed };
  if (!zh) return { message: `Checked ${total} ${total === 1 ? "skill" : "skills"}. ${parts.join(", ")}.`, failed };
  if (total === available) return { message: `有 ${available} 个技能可更新。`, failed };
  if (total === unknown) return { message: `有 ${unknown} 个技能检查失败。`, failed };
  if (total === removed) return { message: `来源中已找不到 ${removed} 个技能。`, failed };
  return { message: `${total} 个技能中，${parts.join("，")}。`, failed };
}

// The host supplies the lock identity. Labels and repository grouping are presentation only.
export type UpdateOrigin = {
  id: string;
  address: string;
  kind: string;
  commit?: string | null;
  ref?: string | null;
};

export type UpdateChange = {
  currentRevision?: string | null;
  latestRevision?: string | null;
  latestCommit?: string | null;
  localState?: "clean" | "modified" | "unverified";
};

export type ReviewedUpdate = UpdateChange & {
  name: string;
  origin?: UpdateOrigin | null;
  paths: string[];
};

export type UpdateSelection = {
  installation: string;
  targets: string;
  paths: string[];
  latestRevision: string;
  latestCommit?: string | null;
};

function githubRepository(origin: UpdateOrigin): string | null {
  if (!["git", "github"].includes(origin.kind)) return null;
  const address = origin.address.replace(/^git@github\.com:/i, "ssh://git@github.com/")
    .replace(/^(?:www\.)?github\.com\//i, "https://github.com/");
  let repository = address;
  try {
    const url = new URL(address);
    const ssh = url.protocol === "ssh:";
    if (url.search || url.hash || url.password || (url.username && !ssh)) return null;
    const github = ["github.com", "www.github.com"].includes(url.hostname)
      && (ssh || ["https:", "http:"].includes(url.protocol)) && (!url.port || (ssh && url.port === "22"));
    if (!github && !(ssh && url.hostname === "ssh.github.com" && url.port === "443")) return null;
    repository = url.pathname.slice(1);
  } catch {
    if (origin.kind !== "github") return null;
  }
  repository = repository.replace(/\/$/, "").replace(/\.git$/i, "");
  return /^[a-z\d-]+\/[\w.-]+$/i.test(repository) && !/\/\.{1,2}$/.test(repository) ? repository.toLowerCase() : null;
}

export function updateSourceKey(origin?: UpdateOrigin | null): string | null {
  if (!origin?.address || /[\x00-\x1f]/.test(origin.address)) return null;
  const repo = githubRepository(origin);
  if (repo) return "origin:github:" + repo;
  if (origin.kind === "local") return "origin:local:" + origin.address;
  if (/^git@[^/:?#]+:[^?#]+$/.test(origin.address)) return "origin:git:" + origin.address;
  try {
    const url = new URL(origin.address);
    if (url.search || url.hash || url.password || (url.username && url.protocol !== "ssh:")) return null;
    if (!["http:", "https:", "ssh:", "git:", "file:"].includes(url.protocol)) return null;
    // Non-GitHub locks with the same owner/repo may refer to unrelated servers or subgroups.
    return (origin.kind === "well-known" ? "origin:web:" : "origin:git:") + origin.address;
  } catch {
    return null;
  }
}

export function updateSourceLabel(origin: UpdateOrigin, home: string): string {
  if (!updateSourceKey(origin)) return "";
  const repo = githubRepository(origin);
  return repo ? "github.com/" + repo : displayHomePath(origin.address, home);
}

export function updateSourceOptions(origins: Array<UpdateOrigin | null | undefined>, home: string) {
  const choices = new Map<string, string>();
  for (const origin of origins) {
    const key = updateSourceKey(origin);
    if (origin && key && !choices.has(key)) choices.set(key, updateSourceLabel(origin, home));
  }
  return Array.from(choices, ([value, label]) => ({ value, label })).sort((a,b) => a.label.localeCompare(b.label));
}

export function compareCommits(origin: UpdateOrigin, latest?: string | null): string | null {
  const repo = githubRepository(origin);
  const { commit } = origin;
  if (!repo || !commit || !latest || ![commit, latest].every(value => /^[0-9a-f]{40}$/i.test(value))
    || commit.toLowerCase() === latest.toLowerCase()) return null;
  return `https://github.com/${repo}/compare/${commit}..${latest}`;
}

// Scope the request before any source is contacted. Text and status only affect display.
export function updateCheckScope(skills: InstalledSkill[], agent: string | null, bySource: boolean) {
  const managed = skills.filter(skill => (!agent || skill.agents.includes(agent)) && skill.updateable
    && skillCollection(skill, agent ?? undefined) === "managed");
  const ids = [...new Set(managed.flatMap(skill => skill.cliManaged && skill.updateOrigin ? [skill.updateOrigin.id] : []))];
  // Omitting both scopes checks the entire inventory, including unsupported skills.
  // Use names for all-source checks so synced copies without installation IDs are included.
  const names = [...new Set(managed.filter(skill => skill.cliManaged || skill.sourceType === "local-sync").map(skill => skill.name))];
  return { ids, installations: bySource ? ids : undefined, skills: bySource ? undefined : names };
}

// Origin IDs include scope and the lock entry. An inventory read never proves a new revision.
export function retainUpdateChecks(previous: UpdateStatus[], skills: InstalledSkill[], completed: string[] = []) {
  const done = new Set(completed);
  const live = new Map(skills.filter(skill => skill.updateable && skill.cliManaged && skill.updateOrigin)
    .map(skill => [skill.updateOrigin?.id, skill.name]));
  return previous.filter(item => !done.has(item.skill) && (item.installation
    ? live.get(item.installation) === item.skill
    : skills.some(skill => skill.name === item.skill && skill.sourceType === "local-sync" && skill.updateable)));
}

// A partial check replaces the requested entries, including ones no longer available.
export function mergeUpdateChecks<T extends { installation?: string | null }>(
  previous: T[], checked: T[], selection?: string[],
) {
  if (!selection) return checked;
  const ids = new Set(selection);
  return [...previous.filter(item => !item.installation || !ids.has(item.installation)),
    ...checked.filter(item => item.installation && ids.has(item.installation))];
}

// Clearing a filter changes visibility, not the scope of an already checked update.
export function desktopUpdateChecks(previous: UpdateStatus[], checked: UpdateStatus[], selection?: string[], skills?: string[]) {
  if (skills) {
    const names = new Set(skills);
    return [...previous.filter(item => !names.has(item.skill)), ...checked.filter(item => names.has(item.skill))];
  }
  return mergeUpdateChecks(previous, selection ? checked.map(item => ({ ...item, sourceScoped: true })) : checked, selection);
}

export function matchesUpdate(skill: InstalledSkill, change: UpdateStatus | undefined, bySource: boolean) {
  if (!change || skill.name !== change.skill) return false;
  if (!change.installation) return !bySource && !change.sourceScoped && !skill.updateOrigin;
  return skill.cliManaged && skill.updateOrigin?.id === change.installation;
}

export function selectedUpdates(records: InstalledSkill[], updates: UpdateStatus[]) {
  const result = new Map<string, UpdateSelection>();
  const changes = new Map(updates.map(change => [change.skill, change]));
  for (const skill of records) {
    const change = changes.get(skill.name);
    if (!skill.cliManaged || !skill.updateable || !skill.updateOrigin || !change?.targets
      || change.installation !== skill.updateOrigin.id || change.status !== "available"
      || !change.currentRevision || !change.latestRevision || change.currentRevision === change.latestRevision) continue;
    const review: UpdateSelection = result.get(skill.name) ?? {
      installation: change.installation, targets: change.targets, paths: [],
      latestRevision: change.latestRevision, latestCommit: change.latestCommit,
    };
    if (review.installation === skill.updateOrigin.id && !review.paths.includes(skill.path)) {
      review.paths.push(skill.path);
      result.set(skill.name, review);
    }
  }
  return Object.fromEntries(result);
}
