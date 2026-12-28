import { forwardRef, useImperativeHandle, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AlertCircleIcon, CircleCheckIcon, EyeIcon, EyeOffIcon } from "lucide-react";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldContent, FieldLabel, FieldDescription } from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Modal, ModalActions } from "@/components/modal";
import { localizeTranslationError, type TranslationConfig, type TranslationSave } from "@/lib/translation";
import { notifySuccess } from "@/lib/notifications";
import type { SettingsForm } from "./general-settings";

export type TranslationProps = {
  credential: "checking" | "saved" | "empty" | "error";
  retry: () => void;
  saveTranslation: (value: TranslationSave) => Promise<void>;
};
type Props = TranslationProps & { zh: boolean; disabled: boolean; saved?: TranslationConfig };
const initial: TranslationConfig = {
  provider: "ai",
  targetLanguage: "zh-CN",
  enabled: false,
  aiBaseUrl: "",
  aiModel: "",
  microsoftRegion: "",
};
const languages = { "zh-CN": "简体中文", "zh-TW": "繁體中文", en: "English" };
const base = (value: string) => value.trim().replace(/\/+$/, "");
export const TranslationSettings = forwardRef<SettingsForm, Props>(function TranslationSettings(
  { saved = initial, credential, zh, disabled, retry, saveTranslation },
  ref,
) {
  const t = (cn: string, en: string) => (zh ? cn : en);
  const [draft, setDraft] = useState<TranslationConfig | null>(null);
  const [key, setKey] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState("");
  const [tested, setTested] = useState(false);
  const [pending, setPending] = useState<"test" | "save" | null>(null);
  const [confirm, setConfirm] = useState<"clear" | "delete" | null>(null);
  const config = draft ?? saved;
  const hasKey = credential === "saved";
  const reusable = hasKey && base(config.aiBaseUrl) === base(saved.aiBaseUrl);
  const configured = !!(hasKey && saved.aiBaseUrl && saved.aiModel);
  const enabled = saved.provider === "ai" && saved.enabled && (configured || credential === "error");
  const locked = disabled || !!pending || credential === "checking";
  const dirty =
    !!draft &&
    (!!key ||
      draft.aiBaseUrl !== saved.aiBaseUrl ||
      draft.aiModel !== saved.aiModel ||
      draft.targetLanguage !== saved.targetLanguage ||
      draft.enabled !== enabled);
  function reset() {
    setError("");
    setTested(false);
  }
  function cancel() {
    setDraft(null);
    setKey("");
    setShow(false);
    reset();
  }
  function start(enable: boolean) {
    reset();
    setDraft({ ...saved, provider: "ai", enabled: enable });
  }
  function edit(change: Partial<TranslationConfig>) {
    reset();
    setDraft({ ...config, ...change });
  }
  async function persist(value: TranslationSave) {
    setPending("save");
    reset();
    try {
      await saveTranslation(value);
      cancel();
      notifySuccess(
        value.clear
          ? t("翻译已停用，密钥已清除。", "Translation disabled and API key removed.")
          : t("翻译设置已保存。", "Translation settings saved."),
      );
      return true;
    } catch (reason) {
      setError(localizeTranslationError(reason, zh));
      return false;
    } finally {
      setPending(null);
    }
  }
  async function submit(test = false) {
    if (!draft) return true;
    reset();
    const next = { ...draft, aiBaseUrl: base(draft.aiBaseUrl), aiModel: draft.aiModel.trim() };
    try {
      const url = new URL(next.aiBaseUrl);
      if (
        !(
          url.protocol === "https:" ||
          (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
        ) ||
        url.search ||
        url.hash ||
        url.username ||
        url.password
      )
        throw Error();
    } catch {
      setError(t("请输入 HTTPS 服务地址。本机服务也可使用 HTTP。", "Use HTTPS, or HTTP for a local service."));
      return false;
    }
    if (next.aiBaseUrl.endsWith("/chat/completions")) {
      setError(t("请去掉地址末尾的 /chat/completions。", "Remove /chat/completions from the base URL."));
      return false;
    }
    if (!next.aiModel) {
      setError(t("请输入模型名称。", "Enter a model name."));
      return false;
    }
    if (!reusable && !key.trim()) {
      setError(t("请为当前服务输入 API Key。", "Enter an API key for this service."));
      return false;
    }
    const value = { config: next, key: key.trim() || null };
    if (!test) return persist({ ...value, clear: false });
    setPending("test");
    try {
      await invoke("translation_test", value);
      setTested(true);
      return true;
    } catch (reason) {
      setError(localizeTranslationError(reason, zh));
      return false;
    } finally {
      setPending(null);
    }
  }
  useImperativeHandle(ref, () => ({ dirty, busy: !!pending, save: () => submit(), cancel }));
  function toggle(on: boolean) {
    if (draft) return;
    if (on && !configured) {
      start(true);
      return;
    }
    void persist({ config: { ...saved, provider: "ai", enabled: on }, key: null, clear: false });
  }
  const hasConfig = !!(saved.aiBaseUrl || saved.aiModel || hasKey);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("技能翻译", "Skill translation")}</CardTitle>
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-4">
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel htmlFor="translation-enabled">{t("启用 AI 翻译", "Enable AI translation")}</FieldLabel>
            <FieldDescription>
              {t(
                "按需翻译技能说明和文档，原始文件保持不变。",
                "Translate skill descriptions and documents on demand without changing the files.",
              )}
            </FieldDescription>
          </FieldContent>
          <Switch
            id="translation-enabled"
            checked={enabled}
            disabled={locked || !!draft || credential === "error"}
            onCheckedChange={toggle}
          />
        </Field>
        {draft?.enabled && !enabled && (
          <p role="status" className="text-sm text-muted-foreground">
            {t("保存配置后启用翻译。", "Save the configuration to enable translation.")}
          </p>
        )}
        {credential === "error" && (
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm text-destructive" role="alert">
              {t("无法读取本地密钥文件，请检查文件格式和访问权限。", "Cannot read the local API key file. Check its format and permissions.")}
            </p>
            <Button size="sm" variant="outline" onClick={retry}>
              {t("重试", "Retry")}
            </Button>
          </div>
        )}
        {!draft && hasConfig && credential !== "error" && (
          <div className="flex flex-wrap items-center gap-2">
            <p className="min-w-0 flex-1 break-all text-sm text-muted-foreground">
              {credential === "checking"
                ? t("正在检查密钥…", "Checking API key…")
                : enabled
                  ? saved.aiModel + " · " + languages[saved.targetLanguage]
                  : configured
                    ? t("已保留翻译配置。", "Your configuration is saved.")
                    : saved.aiBaseUrl && saved.aiModel && !hasKey
                      ? t("本地未保存密钥，请重新输入 API Key。", "No local key found. Enter your API key again.")
                      : t("配置不完整，请补充服务地址、模型和密钥。", "Complete the URL, model and API key.")}
            </p>
            <Button disabled={locked} variant="outline" size="sm" onClick={() => start(enabled)}>
              {t("编辑配置", "Edit configuration")}
            </Button>
          </div>
        )}
        {draft && (
          <>
            <Field>
              <FieldLabel htmlFor="translation-url">{t("服务地址", "Base URL")}</FieldLabel>
              <Input
                id="translation-url"
                disabled={locked}
                spellCheck={false}
                autoComplete="off"
                value={config.aiBaseUrl}
                onChange={(e) => edit({ aiBaseUrl: e.target.value })}
                placeholder="https://api.example.com/v1"
              />
              {hasKey && !reusable && (
                <FieldDescription>
                  {t(
                    "更换服务需输入新密钥。保存后将移除原服务的密钥。",
                    "Enter a new key for this service. Saving removes the previous service’s key.",
                  )}
                </FieldDescription>
              )}
              <FieldDescription>
                {t("支持兼容 OpenAI Chat Completions 的服务。", "Use an OpenAI Chat Completions compatible service.")}
              </FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="translation-model">{t("模型", "Model")}</FieldLabel>
              <Input
                id="translation-model"
                disabled={locked}
                value={config.aiModel}
                onChange={(e) => edit({ aiModel: e.target.value })}
                placeholder={t("输入模型名称", "Enter a model name")}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="translation-key">API Key</FieldLabel>
              <div className="flex min-w-0 items-center gap-2">
                <Input
                  className="flex-1"
                  id="translation-key"
                  disabled={locked}
                  type={show ? "text" : "password"}
                  value={key}
                  autoComplete="new-password"
                  spellCheck={false}
                  onChange={(e) => {
                    reset();
                    setKey(e.target.value);
                  }}
                  placeholder={
                    reusable
                      ? t("已保存，留空沿用原密钥", "Saved. Leave blank to keep it.")
                      : t("输入 API Key", "Enter API key")
                  }
                />
                {key && (
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={show ? t("隐藏密钥", "Hide key") : t("显示密钥", "Show key")}
                    onClick={() => setShow(!show)}
                  >
                    {show ? <EyeOffIcon /> : <EyeIcon />}
                  </Button>
                )}
                {reusable && (
                  <Button variant="outline" disabled={locked} onClick={() => setConfirm("clear")}>
                    {t("清除密钥", "Remove key")}
                  </Button>
                )}
              </div>
            </Field>
            <Field orientation="horizontal">
              <FieldLabel htmlFor="translation-language">{t("翻译为", "Translate to")}</FieldLabel>
              <Select
                disabled={locked}
                value={config.targetLanguage}
                onValueChange={(value) => edit({ targetLanguage: value as TranslationConfig["targetLanguage"] })}
              >
                <SelectTrigger id="translation-language">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {Object.entries(languages).map(([id, label]) => (
                      <SelectItem key={id} value={id}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
            <FieldDescription>
              {t(
                "点击翻译时，相关文本将发送到该服务。测试连接仅发送固定短句，可能产生少量费用。",
                "Translation sends the selected text to your service. Testing sends a short sample and may incur a small charge.",
              )}
            </FieldDescription>
            {tested && (
              <Alert role="status" className="border-agent-installed/25 bg-agent-installed/10 text-agent-installed">
                <CircleCheckIcon aria-hidden="true" />
                <AlertTitle>{t("连接成功", "Connection successful")}</AlertTitle>
              </Alert>
            )}
          </>
        )}
        {error && (
          <Alert variant="destructive" className="border-destructive/20 bg-destructive/5">
            <AlertCircleIcon aria-hidden="true" />
            <AlertTitle className="min-w-0 break-words text-foreground">{error}</AlertTitle>
          </Alert>
        )}
        {draft && (
          <div className="flex flex-wrap items-center gap-2">
            {hasConfig && (
              <Button disabled={locked} variant="ghost" onClick={() => setConfirm("delete")}>
                {t("删除配置", "Delete configuration")}
              </Button>
            )}
            <Button className="ml-auto" disabled={locked} variant="ghost" onClick={cancel}>
              {t("取消", "Cancel")}
            </Button>
            <Button disabled={locked} aria-busy={pending === "test"} variant="outline" onClick={() => void submit(true)}>
              {pending === "test" ? t("正在测试…", "Testing…") : t("测试连接", "Test connection")}
            </Button>
            <Button disabled={locked || !dirty} onClick={() => void submit()}>
              {!enabled && draft.enabled ? t("保存并启用", "Save and enable") : t("保存", "Save")}
            </Button>
          </div>
        )}
      </CardContent>
      <Modal
        compact
        open={!!confirm}
        title={
          confirm === "clear"
            ? t("清除已保存的密钥？", "Remove saved API key?")
            : t("删除翻译配置？", "Delete translation configuration?")
        }
        onClose={() => setConfirm(null)}
      >
        <p>
          {t(
            "将停用翻译，删除当前服务的密钥并放弃未保存的修改。",
            "Translation will be disabled, the current key removed and unsaved edits discarded.",
          )}
        </p>
        <ModalActions>
          <Button variant="outline" onClick={() => setConfirm(null)}>
            {t("取消", "Cancel")}
          </Button>
          <Button
            variant="destructive"
            onClick={() => {
              setConfirm(null);
              void persist({
                config:
                  confirm === "delete"
                    ? { ...initial, microsoftRegion: saved.microsoftRegion }
                    : { ...saved, enabled: false },
                clear: true,
                key: null,
              });
            }}
          >
            {t("确认", "Confirm")}
          </Button>
        </ModalActions>
      </Modal>
    </Card>
  );
});
