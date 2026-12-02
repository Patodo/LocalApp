"use client";

import { useState } from "react";
import { Check, Search, UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

export type UserPickerAccount = { id: string; name: string; displayName?: string | null };

type UserPickerProps = {
  users: UserPickerAccount[] | null;
  label?: string;
  disabled?: boolean;
  onOpen?: () => void;
} & (
  | { value: string; onValueChange: (id: string) => void }
  | { multiple?: boolean; onConfirm: (ids: string[]) => Promise<boolean> }
);

export function UserPicker(props: UserPickerProps) {
  const { users, label = "选择用户", disabled, onOpen } = props;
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

  return <Dialog open={open} onOpenChange={next => {
    if (submitting) return;
    setOpen(next);
    if (next) {
      setQuery("");
      setChecked([]);
      onOpen?.();
    }
  }}>
    <DialogTrigger asChild>
      <Button type="button" variant="outline" disabled={disabled || (!onOpen && !users?.length)} className="max-w-full">
        <UserRound aria-hidden="true" />
        <span className="truncate">{selected ? (selected.displayName || selected.name) : label}</span>
      </Button>
    </DialogTrigger>
    <DialogContent closeLabel="关闭" className="flex max-h-[85dvh] max-w-md flex-col gap-3">
      <div className="space-y-1 pr-8">
        <DialogTitle>{label}</DialogTitle>
        <DialogDescription>按用户名、显示名称或用户 ID 搜索。</DialogDescription>
      </div>
      <div className="relative">
        <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input aria-label="搜索用户" placeholder="搜索用户" className="pl-9" value={query} onChange={event => setQuery(event.target.value)} />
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
    </DialogContent>
  </Dialog>;
}
