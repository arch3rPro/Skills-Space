import type { SkillDiff } from "@/lib/upstream";
import { SkillDiffView } from "@/components/skill-diff-view";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useFeedbackError } from "@/lib/notifications";
import { CodeIcon, EyeIcon, GitCompareArrowsIcon, TerminalIcon, AlignLeftIcon, LanguagesIcon, LoaderCircleIcon } from "lucide-react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Hint } from "@/components/hint";
import { SkillMarkdown, SkillHtml, SkillCodeBlock } from "@/components/skill-markdown";
import { localizeTranslationError, translateSkillContent, type TranslationProvider } from "@/lib/translation";
import { notifyError } from "@/lib/notifications";

export function SkillDocument({ content, html, overviewHtml, installation, preferInstallation = false, additionalViews = [], defaultView, loading = false, contentError, zh, onOpenExternal, showDiff = false, onDiff, onRestore, translationProvider = "google", translationEnabled = false }: {
  content: string;
  additionalViews?: { id: string; label: string; icon: ReactNode; content: ReactNode }[];
  defaultView?: string;
  html?: string;
  overviewHtml?: string | null;
  installation?: { command: string | null; prompt: string | null } | null;
  preferInstallation?: boolean;
  loading?: boolean;
  contentError?: ReactNode;
  showDiff?: boolean;
  onDiff?: (refresh?: boolean) => Promise<SkillDiff>;
  onRestore?: (difference:SkillDiff,file:string)=>Promise<SkillDiff>;
  translationProvider?: TranslationProvider;
  translationEnabled?: boolean;
  zh: boolean;
  onOpenExternal: (url: string) => void;
}) {
  const [mode, setMode] = useState(defaultView ?? (preferInstallation ? "installation" : "preview"));
  const hasInstallation = !!(installation?.command || installation?.prompt);
  const previewUnavailable = preferInstallation && !content && !html && !loading;
  const firstMode = hasInstallation ? "installation" : overviewHtml ? "overview" : "preview";
  const effectiveMode = mode === "installation" && !hasInstallation || mode === "overview" && !overviewHtml || mode === "preview" && previewUnavailable || mode === "source" && !content ? firstMode : mode;
  const additionalView = additionalViews.find(view => view.id === effectiveMode);
  const [difference, setDifference] = useState<SkillDiff | null>(null);
  const [diffError, setDiffError] = useFeedbackError(zh);
  const [diffLoading, setDiffLoading] = useState(false);
  const [translation, setTranslation] = useState<{ markdown: string; provider: string } | null>(null);
  const [translationVisible, setTranslationVisible] = useState(false);
  const [translationLoading, setTranslationLoading] = useState(false);
  const openDiff = useRef(defaultView === "diff");
  useEffect(() => {
    if (!openDiff.current || mode !== "diff" || loading || !content || !onDiff) return;
    openDiff.current = false;
    void changeMode("diff");
  }, [mode, loading, content, onDiff]);
  async function changeMode(value: string) {
    if (!value) return;
    setTranslationVisible(false);
    setMode(value);
    if (value !== "diff" || !onDiff || diffLoading || difference !== null && !diffError) return;
    setDiffLoading(true);setDiffError("");
    try { setDifference(await onDiff(!!diffError)); }
    catch (reason) {
      const message=String(reason);
      setDiffError(zh ? /changed|Reopen/.test(message) ? "文件已变化，点击“差异”重新读取。" : /recorded source version|installed source version/.test(message) ? "无法获取安装时的原文件，无法查看差异。" : /no recorded source/.test(message) ? "缺少原文件，无法查看差异。" : "差异读取失败，点击“差异”重试。" : message);
    } finally { setDiffLoading(false); }
  }
  const t = (cn: string, en: string) => zh ? cn : en;
  useEffect(() => { setTranslation(null); setTranslationVisible(false); }, [content, translationProvider, translationEnabled]);
  async function toggleTranslation() {
    if (translationLoading) return;
    if (translationVisible) {
      setTranslationVisible(false);
      return;
    }
    if (translation) {
      setTranslationVisible(true);
      return;
    }
    if (!content) return;
    setTranslationLoading(true);
    try { const result = await translateSkillContent(content, translationProvider); setTranslation({ markdown: result.markdown, provider: translationProvider }); setTranslationVisible(true); }
    catch (reason) { notifyError(String(reason), zh, undefined, localizeTranslationError(reason, zh)); }
    finally { setTranslationLoading(false); }
  }
  return <section className="flex min-w-0 flex-col gap-4" aria-label="SKILL.md" aria-busy={loading}>
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <ToggleGroup type="single" variant="document" size="sm" className="segmented-control" value={effectiveMode} onValueChange={value => void changeMode(value)} aria-label={t("文档显示", "Document view")}>
        {hasInstallation && <ToggleGroupItem value="installation"><TerminalIcon aria-hidden="true" />{t("安装", "Install")}</ToggleGroupItem>}
        {overviewHtml && <ToggleGroupItem value="overview"><AlignLeftIcon aria-hidden="true" />{t("概述", "Summary")}</ToggleGroupItem>}
        <Hint text={previewUnavailable ? t("技能正文暂不可用。", "The skill document is unavailable.") : undefined} disabled={previewUnavailable}><ToggleGroupItem value="preview" disabled={previewUnavailable}><EyeIcon aria-hidden="true" />{t("预览", "Preview")}</ToggleGroupItem></Hint>
        <Hint text={html && !content && !loading ? t("原始 SKILL.md 暂不可用，可重试。", "Original SKILL.md is unavailable. Retry reading the source.") : undefined} disabled={!content}><ToggleGroupItem value="source" disabled={!content}><CodeIcon aria-hidden="true" />{t("源码", "Source")}</ToggleGroupItem></Hint>
        {(showDiff || mode === "diff") && <ToggleGroupItem value="diff" onClick={()=>{if(mode==="diff"&&diffError)void changeMode("diff");}} disabled={!content || diffLoading}><GitCompareArrowsIcon aria-hidden="true" />{t("差异", "Diff")}</ToggleGroupItem>}
        {additionalViews.map(view => <ToggleGroupItem key={view.id} value={view.id}>{view.icon}{view.label}</ToggleGroupItem>)}
      </ToggleGroup>
      {translationEnabled && content && effectiveMode === "preview" && <div className="ml-auto shrink-0">
        <Button type="button" size="sm" variant={translationVisible ? "secondary" : "outline"} disabled={translationLoading} aria-pressed={translationVisible} onClick={() => void toggleTranslation()}>
          <LanguagesIcon aria-hidden="true" />{translationLoading ? <><LoaderCircleIcon className="animate-spin motion-reduce:animate-none" aria-hidden="true" />{t("翻译中…", "Translating…")}</> : translationVisible ? t("显示原文", "Show original") : t("翻译", "Translate")}
        </Button>
      </div>}
    </div>
    {translationEnabled && translationVisible && translation ? <SkillMarkdown content={translation.markdown} zh={zh} onOpenExternal={onOpenExternal} /> : additionalView ? additionalView.content : effectiveMode === "installation" ? <div className="flex min-w-0 flex-col gap-4">
      {installation?.command && <section className="min-w-0"><h3 className="mb-2 text-sm font-medium">{t("命令", "Command")}</h3><SkillCodeBlock code={installation.command} language="shell" zh={zh} /></section>}
      {installation?.prompt && <section className="min-w-0"><h3 className="mb-2 text-sm font-medium">{t("提示词", "Prompt")}</h3><SkillCodeBlock code={installation.prompt} zh={zh} wrap /></section>}
    </div> : effectiveMode === "overview" && overviewHtml ? <SkillHtml html={overviewHtml} zh={zh} onOpenExternal={onOpenExternal} /> : mode === "diff" && !loading && !!content ? <SkillDiffView data={difference} loading={diffLoading} zh={zh} onRestore={onRestore&&difference?async file=>{setDiffError("");try{setDifference(await onRestore(difference,file));}catch(reason){setDifference(null);setDiffError(file+": "+(zh?/^File restored/.test(String(reason))?"文件已恢复，其他文件有变化。点击“差异”重新读取。":/changed|Reopen|Review|version/.test(String(reason))?"文件或版本已变化，点击“差异”重新读取。":/linked|read-only|path/.test(String(reason))?"无法写入此文件，未恢复。":"恢复未完成，点击“差异”重新读取。":String(reason)));throw reason;}}:undefined}/> : loading ? <div className="flex min-w-0 flex-col gap-3" role="status" aria-label={t("读取中…", "Loading…")}><Skeleton className="h-5 w-2/3 motion-reduce:animate-none" /><Skeleton className="h-32 w-full motion-reduce:animate-none" /></div> : contentError ? contentError : !content ? html ? <SkillHtml html={html} zh={zh} onOpenExternal={onOpenExternal} /> : null : effectiveMode === "source"
      ? <pre className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere] rounded-xl bg-muted/30 p-6 text-sm leading-6">{content}</pre>
      : <SkillMarkdown content={content} zh={zh} onOpenExternal={onOpenExternal} />}
  </section>;
}
