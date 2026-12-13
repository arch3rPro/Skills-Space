import type { Agent, InstallMode, Target } from "./upstream";

type InstallAgent = Pick<Agent, "id"> & Partial<Pick<Agent, "path">>;
export type NameDraft = { value: string; occupied?: boolean };

// Match the pinned CLI's folder name even for an unchanged, non-canonical source name.
export function skillFolderName(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9._]+/g, "-").replace(/^[.-]+|[.-]+$/g, "").slice(0, 255) || "unnamed-skill";
}

export function installationName(selected: string[], draft: NameDraft | undefined, dsh: boolean) {
  if (selected.length !== 1) return;
  const original = selected[0];
  const value = draft?.value ?? original;
  const rename = value === original ? undefined : value;
  const issue = draft?.occupied ? "occupied" : !value ? "empty"
    : !rename ? undefined
    : dsh && (value.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)) ? "dsh"
    : value.length > 200 || skillFolderName(value) !== value ? "invalid" : undefined;
  return { original, value, rename, issue };
}

function join(root: string, relative: string) {
  const separator = root.includes("\\") ? "\\" : "/";
  return root.replace(/[\\/]+$/, "") + separator + relative.split("/").join(separator);
}

export function installDirectories(name: string, target: Target, home: string, agents: InstallAgent[], mode: InstallMode, slots: string[]) {
  const root = target.scope === "global" ? home : target.projectPath ?? "";
  const shared = join(root, ".agents/skills");
  const bases = new Set<string>();
  if (mode === "symlink" && agents.some(agent => agent.id !== "eve")) bases.add(shared);
  for (const agent of agents) {
    if (agent.id === "eve") {
      for (const slot of slots) bases.add(join(root, slot === "root" ? "agent/skills" : "agent/subagents/" + slot + "/skills"));
    } else bases.add(agent.path ?? shared);
  }
  return [...bases].map(base => join(base, skillFolderName(name)));
}
