"use client";

import { useState } from "react";
import { Check, ChevronDown, Search, UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Input } from "@/components/ui/input";

export type UserPickerAccount = { id: string; name: string; displayName?: string | null };

type UserPickerProps = {
  users: UserPickerAccount[] | null;
  label?: string;
  disabled?: boolean;
  onOpen?: () => void;
  presentation?: "dialog" | "dropdown";
  triggerLabel?: string;
  shortcut?: string;
} & (
  | { value: string; onValueChange: (id: string) => void }
  | { multiple?: boolean; onConfirm: (ids: string[]) => Promise<boolean> }
);

export function UserPicker(props: UserPickerProps) {
  const { users, label = "选择用户", disabled, onOpen, presentation = "dialog", triggerLabel, shortcut } = props;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [checked, setChecked] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const confirming = "onConfirm" in props;
  const selected = "value" in props ? users?.find(user => user.id === props.value) : undefined;
  const selectedIds = confirming ? checked : selected ? [selected.id] : [];

  async function confirm() {
    if (!("onConfirm" in props) || submitting || !checked.length) return;
    setSubmitting(true);
    try {
      if (await props.onConfirm(checked)) setOpen(false);
    } finally {
      setSubmitting(false);
    }
  }

  const search = query.trim().toLowerCase();
  const results = (users ?? []).filter(user =>
    user.name.toLowerCase().includes(search) || user.displayName?.toLowerCase().includes(search) || user.id.toLowerCase().includes(search),
  );

  function changeOpen(next: boolean) {
    if (submitting) return;
    setOpen(next);
    if (next) {
      setQuery("");
      setChecked([]);
      onOpen?.();
    }
  }
  const dropdown = presentation === "dropdown";
  const currentLabel = selected ? (selected.displayName || selected.name) : dropdown && "value" in props ? props.value || label : label;
  const trigger = <Button type="button" variant="outline" aria-label={triggerLabel} aria-keyshortcuts={shortcut}
    disabled={disabled || (!onOpen && !users?.length)}
    className={dropdown ? "h-11 min-w-0 justify-start gap-1.5 px-3 text-xs font-normal sm:h-8 sm:px-2" : "max-w-full"}>
    <UserRound aria-hidden="true" />
    <span className="truncate">{currentLabel}</span>
    {dropdown && <ChevronDown aria-hidden="true" className="ml-auto opacity-60" />}
  </Button>;
  const controls = <>
      <div className="relative">
        <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input aria-label="搜索用户" placeholder="搜索用户" style={{ paddingInlineStart: "2.25rem" }} value={query} onChange={event => setQuery(event.target.value)} />
      </div>
      <div className="min-h-0 overflow-y-auto overscroll-contain">
        {users === null ? <p role="status" className="py-6 text-center text-sm text-muted-foreground">正在加载用户…</p> :
        results.length === 0 ? <p role="status" className="py-6 text-center text-sm text-muted-foreground">没有找到匹配的用户</p> :
          <ul className="space-y-1">{results.map(user => <li key={user.id}>
            <Button type="button" variant="ghost" disabled={submitting} aria-pressed={selectedIds.includes(user.id)} className="h-auto w-full justify-between gap-3 px-3 py-2 text-left" onClick={() => {
              if ("onValueChange" in props) {
                props.onValueChange(user.id);
                setOpen(false);
              } else {
                setChecked(current => current.includes(user.id)
                  ? current.filter(id => id !== user.id)
                  : props.multiple ? [...current, user.id] : [user.id]);
              }
            }}>
              <span className="min-w-0">
                <span className="block truncate">{user.displayName || user.name}</span>
                {user.displayName && user.displayName !== user.name && <span className="block truncate text-xs text-muted-foreground">@{user.name}</span>}
              </span>
              {selectedIds.includes(user.id) && <Check aria-hidden="true" />}
            </Button>
          </li>)}</ul>}
      </div>
      {confirming && <div className="flex shrink-0 justify-end gap-2 border-t pt-3">
        <Button variant="outline" disabled={submitting} onClick={() => setOpen(false)}>取消</Button>
        <Button disabled={submitting || !checked.length} onClick={() => void confirm()}>{submitting ? "添加中…" : `添加（${checked.length}）`}</Button>
      </div>}
  </>;
  if (dropdown) return <Popover open={open} onOpenChange={changeOpen}>
    <PopoverTrigger asChild>{trigger}</PopoverTrigger>
    <PopoverContent aria-label={triggerLabel || label} align="start" sideOffset={4}
      className="flex max-h-[min(23rem,var(--radix-popover-content-available-height))] w-[min(19rem,calc(100vw-24px))] flex-col gap-2 p-2">
      {controls}
    </PopoverContent>
  </Popover>;
  return <Dialog open={open} onOpenChange={changeOpen}>
    <DialogTrigger asChild>{trigger}</DialogTrigger>
    <DialogContent closeLabel="关闭" className="flex max-h-[85dvh] max-w-md flex-col gap-3">
      <div className="space-y-1 pr-8">
        <DialogTitle>{label}</DialogTitle>
        <DialogDescription>按用户名、显示名称或用户 ID 搜索。</DialogDescription>
      </div>
      {controls}
    </DialogContent>
  </Dialog>;
}
