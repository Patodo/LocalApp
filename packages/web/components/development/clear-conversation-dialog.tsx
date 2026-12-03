"use client";

import { useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";

export function ClearConversationDialog({ disabled, onClear }: { disabled: boolean; onClear: () => Promise<void> }) {
  const clearing = useRef(false);
  const [pending, setPending] = useState(false);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");

  async function confirm() {
    if (disabled || clearing.current) return;
    clearing.current = true;
    setPending(true);
    setError("");
    try {
      await onClear();
      setOpen(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "清空对话失败，请重试。");
    } finally {
      clearing.current = false;
      setPending(false);
    }
  }

  return (
    <AlertDialog open={open} onOpenChange={value => {
      if (clearing.current) return;
      setError("");
      setOpen(value);
    }}>
      <AlertDialogTrigger asChild>
        <Button variant="unstyled" size="none" type="button" aria-label="清空对话" title="清空对话" disabled={disabled}>
          <Trash2 size={16} />
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogTitle>清空对话</AlertDialogTitle>
        <AlertDialogDescription>此操作会永久删除当前应用的聊天记录和聊天附件，清空后无法恢复。</AlertDialogDescription>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex justify-end gap-2">
          <AlertDialogCancel asChild><Button type="button" variant="outline" disabled={pending}>取消</Button></AlertDialogCancel>
          <AlertDialogAction asChild>
            <Button type="button" variant="destructive" disabled={disabled || pending} onClick={event => {
              event.preventDefault();
              void confirm();
            }}>{pending ? "正在清空…" : "永久清空"}</Button>
          </AlertDialogAction>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
