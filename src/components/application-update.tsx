import { useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { DownloadIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Modal, ModalActions } from "@/components/modal";
import { SkillHtml } from "@/components/skill-markdown";

// Settings can unmount while a restart is pending. Restarting clears this state.
let pendingRestart = false;

type Progress = { stage: "download" | "verify" | "install"; received: number; total: number | null };

export function ApplicationUpdate({
  version,
  zh,
  disabled,
  canUpdate,
  manual,
  openExternal,
  notes,
  loadNotes,
  onBusy,
}: {
  version: string;
  zh: boolean;
  disabled: boolean;
  canUpdate: boolean;
  manual: () => void;
  openExternal: (url: string) => void;
  notes: string | null | undefined;
  loadNotes: () => void;
  onBusy: (busy: boolean) => void;
}) {
  const t = (cn: string, en: string) => (zh ? cn : en);
  const [open, setOpen] = useState(false);
  const [running, setRunning] = useState(false);
  const [status, setStatus] = useState("");
  const [failed, setFailed] = useState(false);
  const [installed, setInstalled] = useState(pendingRestart);
  async function install() {
    if (running || disabled) return;
    setRunning(true);
    onBusy(true);
    setFailed(false);
    setStatus(t("正在获取更新包…", "Locating update…"));
    const progress = new Channel<Progress>();
    progress.onmessage = ({ stage, received, total }) => {
      const amount = total ? Math.floor((received / total) * 100) + "%" : (received / 1048576).toFixed(1) + " MB";
      setStatus(
        stage === "download"
          ? t("正在下载 ", "Downloading ") + amount
          : stage === "verify"
            ? t("正在验证签名…", "Verifying signature…")
            : t("正在安装…", "Installing…"),
      );
    };
    try {
      await invoke("application_install_update", { expected: version, progress });
      pendingRestart = true;
      setInstalled(true);
      setStatus(t("更新已安装，重启后生效。", "Update installed. Restart to apply."));
    } catch {
      setFailed(true);
      setStatus(t("更新未完成，请重试或手动下载。", "Update failed. Retry or download manually."));
    } finally {
      setRunning(false);
      onBusy(false);
    }
  }
  return (
    <>
      <Button
        size="sm"
        disabled={disabled}
        onClick={() => {
          setOpen(true);
          loadNotes();
        }}
      >
        <DownloadIcon data-icon="inline-start" aria-hidden="true" />
        {installed
          ? t("重启应用", "Restart app")
          : (canUpdate ? t("更新至", "Update to") : t("下载", "Download")) + " v" + version}
      </Button>
      <Modal open={open} busy={running} title={`Skills Space v${version}`} onClose={() => setOpen(false)}>
        {notes ? (
          <SkillHtml html={notes} origin="https://github.com/" zh={zh} onOpenExternal={openExternal} />
        ) : (
          <p className="text-sm text-muted-foreground">
            {notes === undefined
              ? t("正在读取更新说明…", "Loading release notes…")
              : t("暂无更新说明。", "Release notes unavailable.")}
          </p>
        )}
        <p role="status" className={failed ? "text-sm text-destructive" : "text-sm text-muted-foreground"}>
          {status ||
            (installed && t("更新已安装，重启后生效。", "Update installed. Restart to apply.")) ||
            (canUpdate
              ? t("请先保存工作。安装时应用可能自动退出。", "Save your work. The app may exit during installation.")
              : t("当前安装方式需要手动下载新版本。", "This installation requires a manual download."))}
        </p>
        <ModalActions>
          {!installed && canUpdate && (
            <Button variant="ghost" disabled={running} onClick={manual}>
              {t("手动下载", "Manual download")}
            </Button>
          )}
          <Button variant="outline" disabled={running} onClick={() => setOpen(false)}>
            {t("稍后", "Later")}
          </Button>
          {installed ? (
            <Button
              disabled={disabled}
              onClick={() =>
                void invoke("application_restart").catch(() =>
                  setStatus(t("请手动重启应用。", "Restart the app manually.")),
                )
              }
            >
              {t("立即重启", "Restart now")}
            </Button>
          ) : (
            <Button disabled={running || disabled} onClick={() => (canUpdate ? void install() : manual())}>
              {!canUpdate
                ? t("前往下载", "Open download")
                : running
                  ? t("更新中…", "Updating…")
                  : failed
                    ? t("重试", "Retry")
                    : t("立即更新", "Update now")}
            </Button>
          )}
        </ModalActions>
      </Modal>
    </>
  );
}
