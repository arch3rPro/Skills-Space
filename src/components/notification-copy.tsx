import { useState } from "react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

export function NotificationCopy({ text, zh }: { text: string; zh: boolean }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const label = state === "copied" ? (zh ? "已复制" : "Copied")
    : state === "failed" ? (zh ? "复制失败，请手动选择文本" : "Copy failed. Select the text manually.")
    : (zh ? "复制提示" : "Copy message");
  return <Button type="button" size="icon-xs" variant="ghost" className="ms-auto"
    aria-label={label} title={label} onClick={async () => {
      try {
        await navigator.clipboard.writeText(text);
        setState("copied");
      } catch {
        setState("failed");
      }
    }}>
    {state === "copied" ? <CheckIcon /> : <CopyIcon />}
    <span className="sr-only" role="status">{state === "idle" ? "" : label}</span>
  </Button>;
}
