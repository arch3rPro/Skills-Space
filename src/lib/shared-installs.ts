import type { InstalledSkill } from "./upstream";

export type SharedReview = {
  name: string;
  shared: string;
  revision: string;
  state: "ready" | "protected" | "different" | "source" | "unknown";
  locations: {path: string; agents: string[]; action: "shared" | "link" | "retire" | "keep"; differences: string[]}[];
};
export type SharedOutcome = {
  name: string;
  state: "complete" | "changed" | "backupFailed" | "restored" | "recovery";
  backup?: string | null;
};

// Only collapse an exact, reviewed set. Never invent a combined target for a mutation.
export function reviewedRows(rows: InstalledSkill[], reviews: Map<string, SharedReview>) {
  if (!reviews.size) return rows;
  const paths = new Map<string, Set<string>>();
  for (const row of rows) {
    if (reviews.get(row.name)?.state !== "ready") continue;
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
    case "ready": return null;
    case "different": return zh ? "同名副本内容不同，可在详情中查看差异。" : "Copies differ. See details to compare files.";
    case "source": return zh ? "同名技能来自不同来源，已分别保留。" : "Different sources. Installations are kept separate.";
    case "protected": return zh ? "含独立管理的安装，已分别保留。" : "Includes a separately managed installation.";
    case "unknown": return zh ? "尚未核实同名副本的来源或内容。" : "Could not verify the source or contents of all copies.";
  }
}
