import type { Operation, OperationResult } from "./upstream";

export function operationSummary(result: OperationResult, operation: Operation | null, zh: boolean,
  action = operation?.action, distinguishPaths = false) {
  const completeKey = (item: OperationResult["items"][number]) => distinguishPaths ? JSON.stringify([item.skill, item.destination]) : item.skill;
  const complete = [...new Map(result.items.filter(item => item.status === "complete").map(item => [completeKey(item), item])).values()];
  const failures = result.items.filter(item => item.status !== "complete");
  const itemKey = (item: OperationResult["items"][number]) => JSON.stringify([item.skill,item.destination ?? null,item.agents ?? [],item.message]);
  const incomplete = [...new Map(failures.map(item => [itemKey(item), item])).values()];
  const isAssociated = (item: OperationResult["items"][number]) => action === "update" && (!!item.destination || complete.some(done=>done.skill===item.skill));
  const associatedOnly = incomplete.length > 0 && incomplete.every(isAssociated);
  const unlinking = operation?.removals?.[0]?.paths[0]?.kind === "sync-link";
  const [verb, done] = unlinking ? ["取消同步", "Stopped syncing"]
    : operation?.syncOrigin ? ["同步", "Synced"]
    : action === "remove" ? ["卸载", "Uninstalled"]
    : action === "update" ? ["更新", "Updated"] : ["安装", "Installed"];
  const success = complete.length > 0 && !incomplete.length;
  const parts: string[] = [];
  if (complete.length) {
    parts.push(unlinking ? (zh ? "已取消同步" : done)
      : zh ? `已${verb} ${complete.length} 个技能` : `${done} ${complete.length} ${complete.length === 1 ? "skill" : "skills"}`);
  }
  if (associatedOnly) {
    parts.push(zh ? `${incomplete.length} 个关联副本未完成` : `${incomplete.length} associated copies incomplete`);
  } else {
    const uncertain = incomplete.filter(item => item.status === "uncertain").length;
    const failed = incomplete.length - uncertain;
    if (failed) parts.push(unlinking ? (zh ? "取消同步失败" : "Could not stop syncing")
      : zh ? `${failed} 个${verb}失败` : `${failed} failed`);
    if (uncertain) parts.push(zh ? `有 ${uncertain} 个技能的${verb}结果无法确认` : `${uncertain} unconfirmed`);
  }
  const message = parts.length ? parts.join(zh ? "，" : ", ") : (zh ? `无法确认${verb}结果` : "Could not confirm the result");
  return { completeKey, complete, failures, itemKey, incomplete, isAssociated, message, success };
}

// A failed command is not evidence that its deleted files should be removed again.
export function retryableSkills(result: OperationResult, operation: Operation | null): string[] {
  if (!result.inventory) return [];
  return [...new Set(result.items.filter(item => {
    if (item.status === "complete") return false;
    if (operation?.action !== "remove") return true;
    const report = item.removal;
    if (report) {
      if (report.paths.some(path => path.selected && path.outcome !== "removed")) return true;
      return report.lock !== "removed" && report.lock !== "absent";
    }
    return result.inventory?.skills.some(skill => skill.name === item.skill && (
      operation.removalSource ? skill.cliManaged && skill.source === operation.removalSource
        : skill.agents.some(id => operation.agents.includes(id)) && skill.piState?.cliAddressable !== false
    )) ?? false;
  }).map(item => item.skill))];
}

export type PathEntry = { path: string; state: string };
export function groupPaths(paths: PathEntry[]): Array<{ directory: string; state: string; names: string[] }> {
  const groups = new Map<string, { directory: string; state: string; names: string[] }>();
  for (const entry of paths) {
    const slash = Math.max(entry.path.lastIndexOf("/"), entry.path.lastIndexOf("\\"));
    const directory = entry.path.slice(0, slash + 1);
    const name = entry.path.slice(slash + 1) || entry.path;
    const key = JSON.stringify([directory, entry.state]);
    const group = groups.get(key) ?? { directory, state: entry.state, names: [] };
    if (!group.names.includes(name)) group.names.push(name);
    groups.set(key, group);
  }
  return [...groups.values()];
}

// Rebuild a source review from current inventory/locks; never turn it into a
// name-only removal or replay the previous confirmation snapshot.
export async function recheckSourceRemoval(
  previous: Operation,
  skills: string[],
  commands: {
    inventory: (target: Operation["target"]) => Promise<NonNullable<OperationResult["inventory"]>>;
    sourcePlan: (target: Operation["target"], skill: string) => Promise<Operation>;
  },
): Promise<{ inventory: NonNullable<OperationResult["inventory"]>; operation: Operation | null }> {
  if (previous.action !== "remove" || !previous.removalSource || !skills.length) throw new Error("Missing source removal context.");
  const inventory = await commands.inventory(previous.target);
  const candidate = inventory.skills.find(skill => skills.includes(skill.name) && skill.cliManaged && skill.source === previous.removalSource);
  try {
    const operation = await commands.sourcePlan(previous.target, candidate?.name ?? skills[0]);
    if (operation.removalSource !== previous.removalSource) throw new Error("Skill source changed. Review its details.");
    return { inventory, operation };
  } catch (reason) {
    // Lock-only entries can still be reviewed even if no installation is visible.
    // No lock entry and no managed install means there is nothing left to retry.
    if (!candidate && /^(?:Error:\s*)?This skill has no upstream source record\.$/i.test(String(reason).trim())) {
      if (inventory.skills.some(skill => skills.includes(skill.name) && skill.cliAgents?.some(id => previous.agents.includes(id)))) {
        throw new Error("Source record is missing but CLI paths remain. Review the paths.");
      }
      return { inventory, operation: null };
    }
    throw reason;
  }
}
