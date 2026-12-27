import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { FileSearchIcon, RefreshCwIcon, RotateCcwIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { notifyError, notifySuccess } from "@/lib/notifications";
import { displayHomePath } from "@/lib/upstream";

type NodeStatus = {
  path: string | null;
  version: string | null;
  source: "system" | "custom" | "downloaded" | null;
  state: "ready" | "missing" | "incompatible" | "downloading";
  selectedPath: string | null;
  minimumVersion: string;
};

export function NodeRuntimeSettings({
  zh,
  disabled,
  home,
  openFolder,
}: {
  openFolder: (path: string) => void;
  zh: boolean;
  disabled: boolean;
  home: string;
}) {
  const [status, setStatus] = useState<NodeStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState("");
  const [verifying, setVerifying] = useState(false);
  const language = useRef(zh);
  language.current = zh;
  const active = useRef(false);
  const t = (cn: string, en: string) => (zh ? cn : en);
  useEffect(() => {
    active.current = true;
    const read = () =>
      invoke<NodeStatus>("application_node_status").then((value) => {
        if (active.current) setStatus(value);
      });
    void read()
      .catch(() => {
        if (active.current)
          notifyError(
            "",
            language.current,
            undefined,
            language.current ? "Node 读取失败，请重新检测。" : "Could not read Node. Detect again.",
          );
      })
      .finally(() => {
        if (active.current) setLoading(false);
      });
    const verification = listen("node-runtime-verifying", () => {
      if (active.current) setVerifying(true);
    });
    const unlisten = listen<boolean>("node-runtime-download", (event) => {
      if (!active.current) return;
      setVerifying(false);
      if (event.payload) setStatus((previous) => (previous ? { ...previous, state: "downloading" } : previous));
      else void read().catch(() => {});
    });
    return () => {
      active.current = false;
      void unlisten.then((stop) => stop());
      void verification.then((stop) => stop());
    };
  }, []);
  async function run(
    command: "application_node_install" | "application_node_detect" | "application_node_select",
    path?: string | null,
  ) {
    if (pending || disabled) return;
    setPending(command);
    try {
      const value = await invoke<NodeStatus>(
        command,
        command === "application_node_select" ? { path: path ?? null } : undefined,
      );
      if (active.current) {
        setStatus(value);
        if (value.state === "ready") notifySuccess(language.current ? "Node 已就绪。" : "Node is ready.");
      }
    } catch (error) {
      if (active.current)
        notifyError(
          String(error),
          language.current,
          undefined,
          language.current
            ? "Node 设置未完成，请检查网络或选择可用的 Node。"
            : "Could not set up Node. Check your connection or choose a working Node executable.",
        );
    } finally {
      if (active.current) setPending("");
    }
  }
  async function choose() {
    if (pending || disabled) return;
    try {
      const path = await open({
        title: t("选择 Node 可执行文件", "Choose a Node executable"),
        directory: false,
        multiple: false,
      });
      if (typeof path === "string" && active.current) await run("application_node_select", path);
    } catch (error) {
      notifyError(
        String(error),
        language.current,
        undefined,
        language.current ? "无法选择文件，请重试。" : "Could not choose a file. Try again.",
      );
    }
  }
  const downloading = status?.state === "downloading";
  const busy = !!pending || downloading;
  const ready = status?.state === "ready";
  const source =
    status?.source === "custom"
      ? t("手动指定", "Manual")
      : status?.source === "downloaded"
        ? t("应用下载", "Managed")
        : t("系统安装", "System");
  const state = verifying
    ? t("正在验证并安装 Node.js…", "Verifying and installing Node.js…")
    : downloading || pending === "application_node_install"
      ? t("正在下载 Node.js…", "Downloading Node.js…")
      : pending
        ? t("正在检测运行环境…", "Checking runtime…")
        : !status
          ? t("读取失败，请重新检测。", "Could not read the runtime. Try again.")
          : ready
            ? [t("已就绪", "Ready"), status.version, source].join(" · ")
            : t(
                `需要 Node.js ${status.minimumVersion} 或更高版本。`,
                `Node.js ${status.minimumVersion} or later is required.`,
              );
  const path = status?.path;
  const folder = path?.slice(0, Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("Node.js 运行环境", "Node.js runtime")}</CardTitle>
        {loading ? <Skeleton className="h-4 w-40" /> : <CardDescription role="status">{state}</CardDescription>}
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-2">
        {ready && status.selectedPath && status.source !== "custom" && (
          <p className="break-all text-sm">
            {t("指定的 Node.js 不可用，已切换到其他版本。", "The selected executable is unavailable. Using a fallback.")}{" "}
            {displayHomePath(status.selectedPath, home)}
          </p>
        )}
        {path && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 flex-[1_1_16rem] break-all text-sm text-muted-foreground">
              {displayHomePath(path, home)}
            </span>
            {ready && folder && (
              <Button size="sm" variant="ghost" onClick={() => openFolder(folder)}>
                {t("打开目录", "Open folder")}
              </Button>
            )}
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2" aria-busy={busy}>
          <Button
            variant="outline"
            size="sm"
            disabled={disabled || loading || busy}
            onClick={() => void run("application_node_detect")}
          >
            <RefreshCwIcon
              data-icon="inline-start"
              aria-hidden="true"
              className={busy ? "animate-spin motion-reduce:animate-none" : undefined}
            />
            {t("重新检测", "Detect again")}
          </Button>
          <Button variant="outline" size="sm" disabled={disabled || loading || busy} onClick={() => void choose()}>
            <FileSearchIcon data-icon="inline-start" aria-hidden="true" />
            {t("指定 Node", "Choose Node")}
          </Button>
          {status?.selectedPath && (
            <Button
              variant="outline"
              size="sm"
              disabled={disabled || loading || busy}
              onClick={() => void run("application_node_select", null)}
            >
              <RotateCcwIcon data-icon="inline-start" aria-hidden="true" />
              {t("恢复自动检测", "Use automatic detection")}
            </Button>
          )}
          {status && !ready && !busy && (
            <Button size="sm" disabled={disabled} onClick={() => void run("application_node_install")}>
              {t("下载安装", "Download and install")}
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
