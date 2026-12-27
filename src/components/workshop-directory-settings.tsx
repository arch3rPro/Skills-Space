import { forwardRef, useImperativeHandle, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { FolderOpenIcon, RotateCcwIcon } from "lucide-react";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Field, FieldLabel, FieldDescription } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Modal, ModalActions } from "@/components/modal";
import { notifySuccess } from "@/lib/notifications";
import { displayHomePath, expandHomePath, type Preferences } from "@/lib/upstream";
import type { SettingsForm } from "./general-settings";

type Props = {
  preferences: Preferences;
  disabled: boolean;
  home: string;
  openFolder: (path: string) => void;
  onChange: (change: Partial<Preferences>) => Promise<void>;
};
const defaultFolder = "~/.skills-space/workshop";
export const WorkshopDirectorySettings = forwardRef<SettingsForm, Props>(function WorkshopDirectorySettings(
  { preferences, disabled, home, onChange, openFolder },
  ref,
) {
  const zh = preferences.language === "zh-CN",
    t = (cn: string, en: string) => (zh ? cn : en);
  const saved = preferences.workshopDirectory || defaultFolder;
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<null | ((yes: boolean) => void)>(null);
  const value = draft ?? displayHomePath(saved, home);
  const path = expandHomePath(value.trim(), home);
  const dirty = path !== expandHomePath(saved, home);
  const locked = disabled || busy;
  function change(next: string | null) {
    setDraft(next);
    setError("");
  }
  function cancel() {
    change(null);
  }
  function answer(yes: boolean) {
    confirm?.(yes);
    setConfirm(null);
  }
  async function browse() {
    try {
      const selected = await open({ directory: true, multiple: false });
      if (typeof selected === "string") change(displayHomePath(selected, home));
    } catch {
      setError(t("无法选择目录，请重试。", "Could not select a folder."));
    }
  }
  async function save() {
    if (!dirty) return true;
    setBusy(true);
    setError("");
    try {
      const validate = (create: boolean) => invoke<boolean>("workshop_validate_folder", { path, create });
      if (!(await validate(false))) {
        if (!(await new Promise<boolean>((resolve) => setConfirm(() => resolve)))) return false;
        await validate(true);
      }
      await onChange({ workshopDirectory: path === expandHomePath(defaultFolder, home) ? null : path });
      cancel();
      notifySuccess(t("技能保存目录已更新。", "Workshop folder updated."));
      return true;
    } catch (e) {
      setError(
        String(e) === "file"
          ? t("请选择文件夹。", "Choose a folder, not a file.")
          : String(e) === "absolute"
            ? t("请输入完整目录路径。", "Enter an absolute folder path.")
            : String(e) === "write"
              ? t(
                  "无法写入该目录，请检查权限或选择其他目录。",
                  "Cannot write to this folder. Check permissions or choose another folder.",
                )
              : t("目录设置未保存，请重试。", "Could not save the folder. Try again."),
      );
      return false;
    } finally {
      setBusy(false);
    }
  }
  useImperativeHandle(ref, () => ({ dirty, busy, save, cancel }));
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("创意工坊", "Workshop")}</CardTitle>
      </CardHeader>
      <CardContent>
        <Field>
          <FieldLabel htmlFor="workshop-root">{t("技能保存目录", "Skill folder")}</FieldLabel>
          <div className="flex min-w-0 flex-wrap gap-2">
            <Input
              id="workshop-root"
              className="min-w-0 flex-[1_1_18rem]"
              autoComplete="off"
              spellCheck={false}
              disabled={locked}
              value={value}
              aria-invalid={!!error}
              onChange={(event) => change(event.target.value)}
            />
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" disabled={locked} onClick={() => void browse()}>
                <FolderOpenIcon data-icon="inline-start" />
                {t("选择目录", "Choose folder")}
              </Button>
              <Button variant="outline" disabled={locked || dirty} onClick={() => openFolder(expandHomePath(saved, home))}>
                {t("打开", "Open")}
              </Button>
            </div>
          </div>
          <FieldDescription>
            {t(
              "修改后仅影响新建技能，已有技能不会移动。",
              "Only new skills use this folder. Existing skills stay in place.",
            )}
          </FieldDescription>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          {(dirty || preferences.workshopDirectory) && (
            <div className="flex flex-wrap items-center gap-2">
              {path !== expandHomePath(defaultFolder, home) && (
                <Button size="sm" variant="ghost" disabled={locked} onClick={() => change(defaultFolder)}>
                  <RotateCcwIcon data-icon="inline-start" />
                  {t("恢复默认", "Restore default")}
                </Button>
              )}
              {dirty && (
                <>
                  <Button className="ml-auto" variant="outline" disabled={locked} onClick={cancel}>
                    {t("取消", "Cancel")}
                  </Button>
                  <Button disabled={locked || !value.trim()} onClick={() => void save()}>
                    {t("保存", "Save")}
                  </Button>
                </>
              )}
            </div>
          )}
        </Field>
      </CardContent>
      <Modal compact open={!!confirm} title={t("创建保存目录？", "Create folder?")} onClose={() => answer(false)}>
        <p className="break-all">{value}</p>
        <ModalActions>
          <Button variant="outline" onClick={() => answer(false)}>
            {t("取消", "Cancel")}
          </Button>
          <Button onClick={() => answer(true)}>{t("创建并保存", "Create and save")}</Button>
        </ModalActions>
      </Modal>
    </Card>
  );
});
