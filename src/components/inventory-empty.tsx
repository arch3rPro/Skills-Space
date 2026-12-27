import { BotIcon, CircleAlertIcon, FolderOpenIcon, PackagePlusIcon, SearchIcon } from "lucide-react";
import { DirectoryLink } from "@/components/directory-link";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";

export type InventoryEmptyKind = "failed" | "uninstalled" | "configurationOnly" | "filtered" | "empty" | "native" | "managed";

export function InventoryEmpty({ kind, zh, disabled, home, configurationDirectories, onOpenDirectory, onRetry, onClear, onAdd }: {
  kind: InventoryEmptyKind;
  home?: string;
  configurationDirectories?: string[];
  onOpenDirectory?: (path: string) => void;
  zh: boolean;
  disabled: boolean;
  onRetry: () => void;
  onClear: () => void;
  onAdd: () => void;
}) {
  const t = (cn: string, en: string) => zh ? cn : en;
  const content = {
    failed: { icon: CircleAlertIcon, title: t("无法加载技能", "Could not load skills"), description: null, action: t("重试", "Try again"), run: onRetry },
    configurationOnly: { icon: BotIcon, title: t("仅发现配置", "Configuration found"), description: t("尚未确认是否安装了该智能体。", "Installation could not be confirmed."), action: t("重新检测", "Detect again"), run: onRetry },
    uninstalled: { icon: BotIcon, title: t("未检测到该智能体", "Agent not detected"), description: t("安装完成后，点击「重新检测」。", "Detect again after installation."), action: t("重新检测", "Detect again"), run: onRetry },
    filtered: { icon: SearchIcon, title: t("未找到匹配的技能", "No matching skills"), description: t("试试其他关键词，或清除筛选。", "Try another keyword or clear the filters."), action: t("清除筛选", "Clear filters"), run: onClear },
    empty: { icon: PackagePlusIcon, title: t("暂无技能", "No skills yet"), description: null, action: t("安装技能", "Add skill"), run: onAdd },
    native: { icon: FolderOpenIcon, title: t("暂无原生技能", "No native skills yet"), description: t("这里显示智能体自带的技能和从其他目录加载的技能。", "Skills bundled with or additionally loaded by the Agent appear here."), action: null, run: undefined },
    managed: { icon: PackagePlusIcon, title: t("安装第一个技能", "Add your first skill"), description: null, action: t("安装技能", "Add skill"), run: onAdd },
  }[kind];
  const Icon = content.icon;

  return <Empty className="min-h-72 py-12">
    <EmptyHeader>
      <EmptyMedia variant="icon"><Icon aria-hidden="true" /></EmptyMedia>
      <EmptyTitle>{content.title}</EmptyTitle>
      {content.description && <EmptyDescription>{content.description}</EmptyDescription>}
    </EmptyHeader>
    {kind === "configurationOnly" && home && onOpenDirectory && !!configurationDirectories?.length && (
      <EmptyContent className="text-muted-foreground">
        <span className="text-xs">{t("配置目录", "Configuration folders")}</span>
        {configurationDirectories.map(path => <DirectoryLink key={path} path={path} home={home} zh={zh} disabled={disabled} onOpen={onOpenDirectory} />)}
      </EmptyContent>
    )}
    {content.action && <EmptyContent><Button variant="outline" disabled={disabled} onClick={content.run}>{content.action}</Button></EmptyContent>}
  </Empty>;
}
