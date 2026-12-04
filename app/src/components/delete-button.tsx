/**
 * 删除按钮：点一下问一次，再点一下才删。
 *
 * 删除是不可逆的（重新下几 GB），但一个确认对话框对「删一行权重」又太重。
 * 两段式按钮是两者之间：第一下把字换成红色「确认删除？」，四秒内第二下真删，
 * 不动就自己变回去。
 */

import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Trash2Icon } from "@/lib/icons";
import { cn } from "@/lib/utils";

export function DeleteButton({
  onConfirm,
  label = "删除",
  confirmLabel = "确认删除？",
  disabled = false,
  className,
  title,
}: {
  onConfirm: () => void;
  label?: string;
  confirmLabel?: string;
  disabled?: boolean;
  className?: string;
  title?: string;
}) {
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    if (!armed) return;
    const timer = window.setTimeout(() => setArmed(false), 4000);
    return () => window.clearTimeout(timer);
  }, [armed]);

  return (
    <Button
      size="sm"
      variant={armed ? "destructive" : "ghost"}
      className={cn("h-7 gap-1.5 px-2 text-[11px]", armed && "text-white", className)}
      disabled={disabled}
      title={title ?? label}
      aria-label={armed ? confirmLabel : label}
      onClick={() => {
        if (!armed) {
          setArmed(true);
          return;
        }
        setArmed(false);
        onConfirm();
      }}
    >
      <Trash2Icon className="size-3.5" aria-hidden="true" />
      {armed ? confirmLabel : label}
    </Button>
  );
}
