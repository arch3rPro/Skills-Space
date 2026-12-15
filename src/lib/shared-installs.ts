import type { InstalledSkill } from "./upstream";

export type CopyReason = "plugin" | "sync" | "builtin" | "eve" | "managed" | "identity" | "path" | "comparison";

export type SharedReview = {
  name: string;
  shared: string;
  revision: string;
  state: "ready" | "sync" | "linked" | "separate" | "protected" | "different" | "source" | "missingSource" | "unknown";
  locations: {path: string; agents: string[]; action: "shared" | "link" | "retire" | "keep"; reason?: CopyReason; differences: string[]}[];
};
export type SharedOutcome = {
  name: string;
  state: "complete" | "cleanupFailed" | "changed" | "backupFailed" | "restored" | "recovery";
  backup?: string | null;
};

export function needsReview(group: SharedReview) {
  return group.state !== "linked" && group.state !== "separate";
}

export function canConsolidate(group: SharedReview) {
  return group.state === "ready" || group.state === "missingSource" || group.state === "sync";
}

export function consolidationChoice({name, revision, state}: SharedReview) {
  if (state === "sync") return {name, revision, choice:"useShared"};
  if (state === "missingSource") return {name, revision, choice:"shareMatching"};
  return {name, revision};
}

// Only collapse an exact, reviewed set. Never invent a combined target for a mutation.
export function reviewedRows(rows: InstalledSkill[], reviews: Map<string, SharedReview>) {
  if (!reviews.size) return rows;
  const paths = new Map<string, Set<string>>();
  for (const row of rows) {
    const state = reviews.get(row.name)?.state;
    if (state !== "ready" && state !== "linked") continue;
    let group = paths.get(row.name);
    if (!group) paths.set(row.name, group = new Set());
    group.add(row.path);
  }
  return rows.filter(row => {
    const group = paths.get(row.name);
    const review = reviews.get(row.name);
    return !group || !review || group.size !== review.locations.length ||
      !review.locations.every(location => group.has(location.path)) || row.path === review.locations[0].path;
  });
}

export function copyNotice(review: SharedReview, zh: boolean) {
  switch (review.state) {
    case "linked":
    case "separate":
    case "ready": return null;
    case "sync": return review.locations.some(item => item.differences.length)
      ? zh ? "同步副本与共享目录中的文件不一致。" : "The synced copy differs from the shared files."
      : zh ? "同步副本与共享目录中的文件相同。" : "The synced copy matches the shared files.";
    case "different": return zh ? "不同目录里的技能文件不一致。" : "The installed files differ.";
    case "source": return zh ? "同名技能的来源不同。" : "The installations come from different sources.";
    case "missingSource": return zh ? "多个目录中的技能文件相同。" : "Multiple installations have identical files.";
    case "unknown": return zh ? "部分文件无法读取或比较。" : "Some files could not be compared.";
    case "protected": {
      const item = review.locations.find(location => location.action === "keep");
      switch (item?.reason) {
        case "builtin": return zh ? "包含 Agent 内置技能，由 Agent 自行更新。" : "Includes a built-in skill updated by its Agent.";
        case "plugin": return zh ? "包含插件提供的技能，由插件自行更新。" : "Includes a skill managed by a plugin.";
        case "sync": return zh ? "有副本正在与其他目录同步，整理会中断同步。" : "A copy is already synced with another folder. Merging would break that connection.";
        case "eve": return zh ? "Eve 需要使用单独转换过的文件。" : "Eve needs its own converted files.";
        case "identity": return zh ? "无法确认某个目录的位置或由谁管理。" : "Could not verify the location or owner of one installation.";
        case "managed": return zh ? "有目录由其他工具或 Agent 管理，不能改为符号链接。" : "An installation managed by an Agent or another tool cannot be replaced with a link.";
        case "path": return zh ? "有副本不在标准安装目录中，无法自动整理。" : "An installation is outside the standard folders that can be replaced.";
        default: return zh ? "共享目录已被占用或无法使用。" : "The shared destination cannot be used safely. Check the folders first.";
      }
    }
  }
}
