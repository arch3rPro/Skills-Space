import { invoke } from "@tauri-apps/api/core";
import { InstallConfigPanel, type InstallConfig } from "@/components/install-config";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { WorkshopDirectorySettings } from "@/components/workshop-directory-settings";
import { TranslationSettings, type TranslationProps } from "@/components/translation-settings";
import { VersionSettings } from "@/components/version-settings";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { FieldGroup } from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import { Modal, ModalActions } from "@/components/modal";
import { DirectoryDiagnostics, type DiagnosticActions } from "@/components/directory-diagnostics";
import { InstallModeField } from "@/components/install-mode-field";
import { NodeRuntimeSettings } from "@/components/node-runtime-settings";
import type { Preferences } from "@/lib/upstream";
import { notifyError } from "@/lib/notifications";

export type GeneralSettingsHandle = { requestLeave: (action: () => void) => void };
export type SettingsForm = { dirty: boolean; busy: boolean; save: () => Promise<boolean>; cancel: () => void };
type Props = TranslationProps & {
  actions: DiagnosticActions & { open: (path: string) => void };
  preferences: Preferences;
  disabled: boolean;
  home: string;
  onChange: (change: Partial<Preferences>) => Promise<void>;
};

export const GeneralSettings = forwardRef<GeneralSettingsHandle, Props>(function GeneralSettings(
  { preferences, disabled, home, onChange, actions, ...translation },
  ref,
) {
  const zh = preferences.language === "zh-CN",
    t = (cn: string, en: string) => (zh ? cn : en);
  const ai = useRef<SettingsForm>(null),
    folder = useRef<SettingsForm>(null);
  const [leave, setLeave] = useState<null | (() => void)>(null);
  const forms = () => [ai.current, folder.current].filter((form): form is SettingsForm => !!form);
  useImperativeHandle(ref, () => ({
    requestLeave(action) {
      if (forms().some((form) => form.busy)) return;
      if (forms().some((form) => form.dirty)) setLeave(() => action);
      else action();
    },
  }));
  useEffect(() => {
    let disposed = false;
    let stop: (() => void) | undefined;
    const win = getCurrentWindow();
    void win
      .onCloseRequested((event) => {
        if (forms().some((form) => form.busy)) {
          event.preventDefault();
          return;
        }
        if (!forms().some((form) => form.dirty)) return;
        event.preventDefault();
        setLeave(() => () => void win.destroy().catch((reason) => notifyError(String(reason), zh)));
      })
      .then((unlisten) => {
        if (disposed) unlisten();
        else stop = unlisten;
      })
      .catch((reason) => notifyError(String(reason), zh));
    return () => {
      disposed = true;
      stop?.();
    };
  }, [zh]);
  async function finish(save: boolean) {
    const action = leave;
    setLeave(null);
    for (const form of forms()) {
      if (!form.dirty) continue;
      if (save) {
        if (!(await form.save())) return;
      } else form.cancel();
    }
    action?.();
  }
  const [configScope, setConfigScope] = useState("global");
  const scope = preferences.projects.some(project=>project.path === configScope) ? configScope : "global";
  const configTarget = {host:"local",scope:scope==="global"?"global":"project",projectPath:scope==="global"?null:scope};
  const heading = "text-sm font-medium text-muted-foreground";
  return (
    <div className="flex min-w-0 flex-col gap-6">
      <section className="flex flex-col gap-3">
        <h2 className={heading}>{t("常规", "General")}</h2>
        <Card>
          <CardHeader>
            <CardTitle>{t("技能安装", "Skill installation")}</CardTitle>
          </CardHeader>
          <CardContent>
            <FieldGroup>
              <InstallModeField
                mode={preferences.installMode}
                disabled={disabled}
                zh={zh}
                onChange={(installMode) =>
                  void onChange({ installMode }).catch((reason) =>
                    notifyError(
                      String(reason),
                      zh,
                      undefined,
                      t("安装方式未保存，请重试。", "Could not save the installation mode."),
                    ),
                  )
                }
                description={
                  preferences.installMode === "copy"
                    ? t("为不同安装位置创建独立副本，修改时互不影响。", "Each location gets an independent copy.")
                    : t(
                        "多个智能体可共用一份技能文件，修改后同步生效。",
                        "Agents can share the same files and see changes immediately.",
                      )
                }
              />
            </FieldGroup>
          </CardContent>
        </Card>
        <InstallConfigPanel zh={zh} disabled={disabled} home={home} scope={scope} onScope={setConfigScope}
          options={[{value:"global",label:t("全局","Global")}, ...preferences.projects.map(project=>({ value:project.path, label:project.name }))]}
          edit={edit=>invoke("upstream_edit_install_config",{target:configTarget,edit})}
          load={()=>invoke<InstallConfig>("upstream_install_config", {target:configTarget})}/>
        <TranslationSettings ref={ai} {...translation} saved={preferences.translation} zh={zh} disabled={disabled} />
        <WorkshopDirectorySettings
          ref={folder}
          preferences={preferences}
          home={home}
          disabled={disabled}
          onChange={onChange}
          openFolder={actions.open}
        />
      </section>
      <section className="flex flex-col gap-3">
        <h2 className={heading}>{t("环境与维护", "Environment and maintenance")}</h2>
        <NodeRuntimeSettings zh={zh} disabled={disabled} home={home} openFolder={actions.open} />
        <DirectoryDiagnostics
          actions={actions}
          key={JSON.stringify(preferences.projects)}
          projects={preferences.projects}
          home={home}
          zh={zh}
          disabled={disabled}
        />
      </section>
      <section className="flex flex-col gap-3">
        <h2 className={heading}>{t("关于", "About")}</h2>
        <VersionSettings onBusy={actions.busy} zh={zh} disabled={disabled} />
      </section>
      <Modal compact open={!!leave} title={t("有尚未保存的修改", "Unsaved changes")} onClose={() => setLeave(null)}>
        <p>{t("离开后将丢失本次修改。", "Leaving will discard your edits.")}</p>
        <ModalActions>
          <Button variant="outline" onClick={() => setLeave(null)}>
            {t("继续编辑", "Keep editing")}
          </Button>
          <Button variant="ghost" onClick={() => void finish(false)}>
            {t("放弃修改", "Discard")}
          </Button>
          <Button disabled={disabled} onClick={() => void finish(true)}>
            {t("保存并离开", "Save and leave")}
          </Button>
        </ModalActions>
      </Modal>
    </div>
  );
});
