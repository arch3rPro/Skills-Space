import { invoke } from "@tauri-apps/api/core";

import type { Preferences } from "./upstream";
export type TranslationConfig = NonNullable<Preferences["translation"]>;
export type TranslationSave = { config: TranslationConfig; key: string | null; clear: boolean };
export type TranslationProvider = "google" | "microsoft" | "ai";
export function isTranslationEnabled(settings?: TranslationConfig) {
  return settings?.provider === "ai" && settings.enabled && !!settings.aiBaseUrl.trim() && !!settings.aiModel.trim();
}

export type TranslationSegment = { id: string; start: number; end: number; text: string };
export type TranslationResult = {
  segments: Array<{ id: string; text: string }>;
  provider: TranslationProvider;
  cached: boolean;
};
export type TranslationText = { id: string; text: string };

export function localizeTranslationError(reason: unknown, zh: boolean): string {
  const message = String(reason);
  const t = (cn: string, en: string) => (zh ? cn : en);
  if (/Translation key file/.test(message))
    return t("无法读写本地密钥文件，请检查文件格式和访问权限。", "Check the local API key file format and permissions.");
  if (/credential is unavailable|No matching entry/.test(message))
    return t("请先在设置中保存当前服务的 API Key。", "Save an API key for this service in Settings.");
  if (/Invalid service URL|Configure the AI/.test(message))
    return t("请检查服务地址和模型名称。", "Check the base URL and model.");
  if (/401|403/.test(message)) return t("请检查 API Key 和模型访问权限。", "Check your API key and model permissions.");
  if (/404|400|422/.test(message)) return t("请检查接口路径和模型名称。", "Check the endpoint and model name.");
  if (/429/.test(message)) return t("请求受限，请检查额度或稍后重试。", "Check your quota or retry later.");
  if (/timeout/i.test(message)) return t("服务响应超时，请稍后重试。", "The request timed out. Try again later.");
  if (/unreachable/.test(message)) return t("无法连接服务，请检查网络和地址。", "Check the network and service URL.");
  if (/segment|invalid AI|returned no content/i.test(message))
    return t(
      "服务未返回有效译文，请检查模型和接口。",
      "The service returned an invalid translation. Check the model and endpoint.",
    );
  if (/too large/.test(message)) return t("文档过长，无法翻译。", "The document is too large to translate.");
  return t("操作失败，请检查配置后重试。", "Check the configuration and try again.");
}

const protectedText =
  /`[^`]*`|https?:\/\/[^\s)]+|\]\([^)]+\)|(?:~\/|\.\.?\/|[a-zA-Z]:\\|(?<!\w)\/)[^\s),，。]+|__SKILLS_SPACE_KEEP_\d+__/g;

function protect(value: string) {
  const values: string[] = [];
  const text = value.replace(protectedText, (match) => {
    const id = `__SKILLS_SPACE_KEEP_${values.length}__`;
    values.push(match);
    return id;
  });
  return {
    text,
    restore: (translated: string) => {
      const seen = new Set<number>();
      const restored = translated.replace(/__SKILLS_SPACE_KEEP_(\d+)__/g, (_, index) => {
        const id = Number(index);
        if (seen.has(id) || values[id] === undefined) throw Error("Invalid segment placeholder");
        seen.add(id);
        return values[id];
      });
      if (seen.size !== values.length) throw Error("Invalid segment placeholder");
      return restored;
    },
  };
}

export function extractTranslationSegments(content: string): TranslationSegment[] {
  const result: TranslationSegment[] = [];
  let offset = 0;
  let fence = "";
  let frontmatter = false;
  for (const line of content.split(/(?<=\n)/)) {
    const raw = line.endsWith("\n") ? line.slice(0, -1) : line;
    const trimmed = raw.trim();
    if (offset === 0 && trimmed === "---") frontmatter = true;
    else if (frontmatter && trimmed === "---") frontmatter = false;
    else if (!frontmatter && /^(?:```|~~~)/.test(trimmed)) {
      const marker = trimmed.match(/^`+|^~+/)![0];
      if (!fence) fence = marker;
      else if (marker.startsWith(fence) && trimmed === marker) fence = "";
    } else if (!frontmatter && !fence && trimmed && !/^\s*<!--/.test(raw) && !/^\s*!\[/.test(raw)) {
      result.push({ id: `line-${result.length}`, start: offset, end: offset + raw.length, text: raw });
    }
    offset += line.length;
  }
  return result;
}

export function applyTranslation(
  content: string,
  segments: TranslationSegment[],
  translated: Array<{ id: string; text: string }>,
) {
  const values = new Map(translated.map((item) => [item.id, item.text]));
  let result = content;
  [...segments].reverse().forEach((segment) => {
    const value = values.get(segment.id);
    if (value == null) return;
    result = result.slice(0, segment.start) + value + result.slice(segment.end);
  });
  return result;
}

export async function translateSkillContent(
  content: string,
  provider: TranslationProvider,
): Promise<{ markdown: string; cached: boolean }> {
  const segments = extractTranslationSegments(content);
  if (!segments.length) return { markdown: content, cached: true };
  const protectedSegments = segments.map((segment) => ({ ...segment, ...protect(segment.text) }));
  const result = await invoke<TranslationResult>("translate_skill_segments", {
    request: { content, provider, segments: protectedSegments.map(({ id, text }) => ({ id, text })) },
  });
  const translated = result.segments.map((item) => {
    const source = protectedSegments.find((segment) => segment.id === item.id);
    if (!source) return item;
    return { ...item, text: source.restore(item.text) };
  });
  return { markdown: applyTranslation(content, segments, translated), cached: result.cached };
}

export async function translateSkillDescriptions(
  descriptions: TranslationText[],
  provider: TranslationProvider,
): Promise<TranslationText[]> {
  const protectedDescriptions = descriptions.map((description) => ({ ...description, ...protect(description.text) }));
  if (!protectedDescriptions.length) return [];
  const result = await invoke<TranslationResult>("translate_skill_segments", {
    request: {
      content: protectedDescriptions.map((description) => `${description.id}:${description.text}`).join("\n"),
      provider,
      segments: protectedDescriptions.map(({ id, text }) => ({ id, text })),
    },
  });
  return result.segments.map((item) => {
    const source = protectedDescriptions.find((description) => description.id === item.id);
    return source ? { ...item, text: source.restore(item.text) } : item;
  });
}
