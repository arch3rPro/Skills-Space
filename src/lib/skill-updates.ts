import { displayHomePath, type InstalledSkill, type UpdateStatus } from "./upstream.ts";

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
export function desktopUpdateChecks(previous: UpdateStatus[], checked: UpdateStatus[], selection?: string[]) {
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
