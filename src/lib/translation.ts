import { invoke } from "@tauri-apps/api/core";

export type TranslationProvider = "google" | "microsoft" | "ai";
export type TranslationSegment = { id: string; start: number; end: number; text: string };
export type TranslationResult = { segments: Array<{ id: string; text: string }>; provider: TranslationProvider; cached: boolean };
export type TranslationText = { id: string; text: string };

export function localizeTranslationError(reason: unknown, zh: boolean): string {
  const message = String(reason);
  if (!zh) {
    if (/Translation credential is unavailable|No matching entry found in secure storage/.test(message)) return "No saved translation credential was found. Save an API key in Settings first.";
    if (/Configure the AI translation URL and model first/.test(message)) return "Configure the AI translation URL and model in Settings first.";
    return message;
  }
  if (/Translation credential is unavailable|No matching entry found in secure storage/.test(message)) return "未找到已保存的翻译凭据，请先到设置中保存 API Key。";
  if (/Configure the AI translation URL and model first/.test(message)) return "请先到设置中配置 AI 翻译服务地址和模型。";
  return "翻译失败，请稍后重试。";
}

const urlPattern = /https?:\/\/[^\s)]+/g;
const codePattern = /`[^`]*`/g;

function protect(value: string) {
  const values: string[] = [];
  const text = value.replace(new RegExp(`${codePattern.source}|${urlPattern.source}`, "g"), match => {
    const id = `__SKILLS_SPACE_KEEP_${values.length}__`;
    values.push(match);
    return id;
  });
  return { text, restore: (translated: string) => translated.replace(/__SKILLS_SPACE_KEEP_(\d+)__/g, (_, index) => values[Number(index)] ?? _) };
}

export function extractTranslationSegments(content: string): TranslationSegment[] {
  const result: TranslationSegment[] = [];
  let offset = 0;
  let fence = false;
  let frontmatter = false;
  for (const line of content.split(/(?<=\n)/)) {
    const raw = line.endsWith("\n") ? line.slice(0, -1) : line;
    const trimmed = raw.trim();
    if (offset === 0 && trimmed === "---") frontmatter = true;
    else if (frontmatter && trimmed === "---") frontmatter = false;
    else if (/^\s*```/.test(raw)) fence = !fence;
    else if (!frontmatter && !fence && trimmed && !/^\s*<!--/.test(raw) && !/^\s*!\[/.test(raw)) {
      result.push({ id: `line-${result.length}`, start: offset, end: offset + raw.length, text: raw });
    }
    offset += line.length;
  }
  return result;
}

export function applyTranslation(content: string, segments: TranslationSegment[], translated: Array<{ id: string; text: string }>) {
  const values = new Map(translated.map(item => [item.id, item.text]));
  let result = content;
  [...segments].reverse().forEach(segment => {
    const value = values.get(segment.id);
    if (value == null) return;
    result = result.slice(0, segment.start) + value + result.slice(segment.end);
  });
  return result;
}

export async function translateSkillContent(content: string, provider: TranslationProvider): Promise<{ markdown: string; cached: boolean }> {
  const segments = extractTranslationSegments(content);
  if (!segments.length) return { markdown: content, cached: true };
  const protectedSegments = segments.map(segment => ({ ...segment, ...protect(segment.text) }));
  const result = await invoke<TranslationResult>("translate_skill_segments", {
    request: { content, provider, targetLanguage: "zh-CN", segments: protectedSegments.map(({ id, text }) => ({ id, text })) },
  });
  const translated = result.segments.map(item => {
    const source = protectedSegments.find(segment => segment.id === item.id);
    if (!source) return item;
    return { ...item, text: source.restore(item.text) };
  });
  return { markdown: applyTranslation(content, segments, translated), cached: result.cached };
}

export async function translateSkillDescriptions(descriptions: TranslationText[], provider: TranslationProvider): Promise<TranslationText[]> {
  const protectedDescriptions = descriptions.map(description => ({ ...description, ...protect(description.text) }));
  if (!protectedDescriptions.length) return [];
  const result = await invoke<TranslationResult>("translate_skill_segments", {
    request: {
      content: protectedDescriptions.map(description => `${description.id}:${description.text}`).join("\n"),
      provider,
      targetLanguage: "zh-CN",
      segments: protectedDescriptions.map(({ id, text }) => ({ id, text })),
    },
  });
  return result.segments.map(item => {
    const source = protectedDescriptions.find(description => description.id === item.id);
    return source ? { ...item, text: source.restore(item.text) } : item;
  });
}
