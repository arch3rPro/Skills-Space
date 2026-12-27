import { WorkshopDirectorySettings } from '@/components/workshop-directory-settings';
import { VersionSettings } from "@/components/version-settings";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { DirectoryDiagnostics, type DiagnosticActions } from "@/components/directory-diagnostics";
import { InstallModeField } from "@/components/install-mode-field";
import { NodeRuntimeSettings } from "@/components/node-runtime-settings";
import type { Preferences } from "@/lib/upstream";
import { useEffect, useState, type ChangeEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { openUrl } from "@tauri-apps/plugin-opener";
import { notifyError } from "@/lib/notifications";
import { HelpPopover } from "@/components/help-popover";

export type SettingsForm = { dirty: boolean; busy: boolean; save: () => Promise<boolean>; cancel: () => void };

export function GeneralSettings({ preferences, disabled, home, onChange, actions }: { actions: DiagnosticActions & { open: (path: string) => void }; preferences: Preferences; disabled: boolean; home: string; onChange: (change: Partial<Preferences>) => Promise<void> }) {
  const zh = preferences.language === "zh-CN";
  const translation = preferences.translation ?? { enabled: false, provider: "google" as const, targetLanguage: "zh-CN" as const, aiBaseUrl: "", aiModel: "", microsoftRegion: "" };
  const [credential, setCredential] = useState("");
  const [credentialBusy, setCredentialBusy] = useState(false);
  const [credentialStatus, setCredentialStatus] = useState<"checking" | "empty" | "saved">("checking");
  const [aiBaseUrl, setAiBaseUrl] = useState(translation.aiBaseUrl);
  const [aiModel, setAiModel] = useState(translation.aiModel);
  const [microsoftRegion, setMicrosoftRegion] = useState(translation.microsoftRegion);
  useEffect(() => setAiBaseUrl(translation.aiBaseUrl), [translation.aiBaseUrl]);
  useEffect(() => setAiModel(translation.aiModel), [translation.aiModel]);
  useEffect(() => setMicrosoftRegion(translation.microsoftRegion), [translation.microsoftRegion]);
  useEffect(() => {
    let active = true;
    setCredential("");
    if (!translation.enabled) {
      setCredentialStatus("empty");
      return () => { active = false; };
    }
    setCredentialStatus("checking");
    void invoke<boolean>("translation_has_credential", { provider: translation.provider })
      .then(saved => { if (active) setCredentialStatus(saved ? "saved" : "empty"); })
      .catch(() => { if (active) setCredentialStatus("empty"); });
    return () => { active = false; };
  }, [translation.enabled, translation.provider]);
  async function saveCredential() {
    if (!credential.trim()) return;
    setCredentialBusy(true);
    try { await invoke("translation_save_credential", { provider: translation.provider, value: credential.trim() }); setCredential(""); setCredentialStatus("saved"); }
    finally { setCredentialBusy(false); }
  }
  function openCredentialPage(url: string) {
    void openUrl(url).catch(reason => notifyError(String(reason), zh, undefined, zh ? "无法打开 API Key 获取页面，请稍后重试。" : "Could not open the API key page. Try again later."));
  }
  function updateDraft(setter: (value: string) => void, event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const start = input.selectionStart;
    const end = input.selectionEnd;
    setter(input.value);
    requestAnimationFrame(() => {
      if (document.activeElement === input && start !== null) input.setSelectionRange(start, end);
    });
  }
  const updateTranslation = (change: Partial<NonNullable<Preferences["translation"]>>) => onChange({ translation: { ...translation, ...change } });
  const saveTranslationField = (field: "aiBaseUrl" | "aiModel" | "microsoftRegion", value: string) => {
    if (value !== translation[field]) updateTranslation({ [field]: value });
  };
  return <div className="flex flex-col gap-5">
    <Card>
      <CardHeader><CardTitle>{zh ? "技能安装" : "Skill installation"}</CardTitle></CardHeader>
      <CardContent><FieldGroup><InstallModeField mode={preferences.installMode} disabled={disabled} zh={zh} onChange={installMode => onChange({ installMode })} description={zh ? "设置安装技能的默认方式，每次安装时可调整。" : "Choose the default for skill installation. You can change it for each installation."} /></FieldGroup></CardContent>
    </Card>
    <Card>
      <CardHeader><div className="flex items-center gap-1.5"><CardTitle>{zh ? "技能翻译" : "Skill translation"}</CardTitle><HelpPopover label={zh ? "技能翻译说明" : "Skill translation help"}><p>{zh ? "翻译仅用于阅读，原始技能文件不会被修改。" : "Translation is for reading only. Skill files are unchanged."}</p></HelpPopover></div></CardHeader>
      <CardContent><div className="flex flex-col gap-4">
        <Field orientation="horizontal">
          <FieldContent><FieldLabel htmlFor="translation-enabled">{zh ? "启用技能翻译" : "Enable skill translation"}</FieldLabel><FieldDescription>{zh ? "开启后，在技能详情和技能安装时显示翻译按钮。" : "Show translation buttons in skill details and during skill installation."}</FieldDescription></FieldContent>
          <Switch id="translation-enabled" checked={translation.enabled} disabled={disabled || credentialBusy} aria-label={zh ? "启用技能翻译" : "Enable skill translation"} onCheckedChange={enabled => updateTranslation({ enabled })} />
        </Field>
        {translation.enabled && <>
          <div className="flex flex-col gap-2"><label className="text-sm font-medium">{zh ? "翻译服务" : "Translation service"}</label><Select value={translation.provider} onValueChange={value => { if (value === "google" || value === "microsoft" || value === "ai") updateTranslation({ provider: value }); }} disabled={disabled || credentialBusy}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="google">{zh ? "谷歌翻译" : "Google Translate"}</SelectItem><SelectItem value="microsoft">{zh ? "微软翻译" : "Microsoft Translator"}</SelectItem><SelectItem value="ai">{zh ? "AI 翻译" : "AI translation"}</SelectItem></SelectContent></Select></div>
          {translation.provider === "microsoft" && <div className="flex flex-col gap-2"><label className="text-sm font-medium">{zh ? "区域" : "Region"}</label><Input value={microsoftRegion} onChange={event => updateDraft(setMicrosoftRegion, event)} onBlur={event => saveTranslationField("microsoftRegion", event.target.value)} placeholder="global" disabled={disabled} /></div>}
          {translation.provider === "ai" && <><div className="flex flex-col gap-2"><label className="text-sm font-medium">{zh ? "AI 服务地址" : "AI base URL"}</label><Input value={aiBaseUrl} onChange={event => updateDraft(setAiBaseUrl, event)} onBlur={event => saveTranslationField("aiBaseUrl", event.target.value)} placeholder="https://api.example.com/v1" disabled={disabled} /></div><div className="flex flex-col gap-2"><label className="text-sm font-medium">{zh ? "AI 模型" : "AI model"}</label><Input value={aiModel} onChange={event => updateDraft(setAiModel, event)} onBlur={event => saveTranslationField("aiModel", event.target.value)} placeholder="model-name" disabled={disabled} /></div></>}
          <div className="flex flex-col gap-2"><label className="text-sm font-medium">{zh ? "API Key" : "API key"}</label><div className="flex min-w-0 items-center gap-2"><div className="relative min-w-0 flex-1"><Input className="pr-20" type="password" value={credential} onChange={event => setCredential(event.target.value)} autoComplete="new-password" disabled={disabled || credentialBusy} placeholder={zh ? "输入 API Key" : "Enter API key"} /><span className="pointer-events-none absolute inset-y-0 right-3 inline-flex items-center text-xs text-muted-foreground" role="status" aria-live="polite">{credential.trim() ? (zh ? "待保存" : "Unsaved") : credentialStatus === "saved" ? (zh ? "已保存" : "Saved") : credentialStatus === "empty" ? (zh ? "未填写" : "Not set") : (zh ? "正在检查…" : "Checking…")}</span></div><Button variant="outline" disabled={disabled || credentialBusy || !credential.trim()} onClick={() => void saveCredential()}>{zh ? "保存" : "Save"}</Button></div>{translation.provider === "google" && <button type="button" className="w-fit text-xs text-primary underline underline-offset-4 hover:text-primary/80" onClick={() => openCredentialPage("https://console.cloud.google.com/apis/credentials")}>{zh ? "获取 Google API Key" : "Get a Google API key"}</button>}{translation.provider === "microsoft" && <button type="button" className="w-fit text-xs text-primary underline underline-offset-4 hover:text-primary/80" onClick={() => openCredentialPage("https://portal.azure.com/#create/hub")}>{zh ? "获取 Microsoft API Key" : "Get a Microsoft API key"}</button>}</div>
        </>}
      </div></CardContent>
    </Card>
    <WorkshopDirectorySettings openFolder={actions.open} preferences={preferences} disabled={disabled} home={home} onChange={onChange} />
    <NodeRuntimeSettings openFolder={actions.open} zh={zh} disabled={disabled} home={home} />
    <DirectoryDiagnostics actions={actions} key={JSON.stringify(preferences.projects)} projects={preferences.projects} home={home} zh={zh} disabled={disabled} />
    <VersionSettings onBusy={actions.busy} zh={zh} disabled={disabled} />
  </div>;
}
