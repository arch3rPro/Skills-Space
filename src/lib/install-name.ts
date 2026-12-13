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

// The CLI copies for one physical target. Include the reviewed shared root
// alongside dedicated targets, without inventing a second destination for Eve.
export function installAgentIds(selected: string[], catalog: Pick<Agent, "id" | "sharedDirectory">[], copy: boolean) {
  if (copy || !selected.some(id => id !== "eve") || catalog.some(a => a.sharedDirectory && selected.includes(a.id))) return selected;
  return [...selected, "universal"];
}

function join(root: string, relative: string) {
  const separator = root.includes("\\") ? "\\" : "/";
  return root.replace(/[\\/]+$/, "") + separator + relative.split("/").join(separator);
}

export function installDirectories(name: string, target: Target, home: string, agents: InstallAgent[], mode: InstallMode, slots: string[], sync = false) {
  const root = target.scope === "global" ? home : target.projectPath ?? "";
  const shared = join(root, ".agents/skills");
  const bases = new Set<string>();
  if (!sync && mode === "symlink" && agents.some(agent => agent.id !== "eve")) bases.add(shared);
  for (const agent of agents) {
    if (agent.id === "eve") {
      for (const slot of slots) bases.add(join(root, slot === "root" ? "agent/skills" : "agent/subagents/" + slot + "/skills"));
    } else bases.add(agent.path ?? shared);
  }
  return [...bases].map(base => join(base, skillFolderName(name)));
}
