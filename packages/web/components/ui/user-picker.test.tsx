import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { UserPicker } from "./user-picker";

it("searches names and usernames and returns the selected ID", async () => {
  const onValueChange = vi.fn();
  render(<UserPicker value="" onValueChange={onValueChange} users={[
    { id: "a", name: "alice", displayName: "章三" },
    { id: "b", name: "bob", displayName: "李四" },
  ]} />);
  fireEvent.click(screen.getByRole("button", { name: "选择用户" }));
  const search = await screen.findByRole("textbox", { name: "搜索用户" });
  expect(search).toHaveFocus();
  fireEvent.change(search, { target: { value: "章" } });
  expect(screen.getByRole("button", { name: /章三/ })).toBeVisible();
  expect(screen.queryByRole("button", { name: /李四/ })).toBeNull();
  fireEvent.change(search, { target: { value: "unknown" } });
  expect(screen.getByRole("status")).toHaveTextContent("没有找到匹配的用户");
  fireEvent.change(search, { target: { value: " BOB " } });
  fireEvent.click(screen.getByRole("button", { name: /李四/ }));
  expect(onValueChange).toHaveBeenCalledWith("b");
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("keeps group selections across searches and submits them together", async () => {
  const onConfirm = vi.fn(async () => true);
  render(<UserPicker multiple onConfirm={onConfirm} users={[
    { id: "a", name: "alice" },
    { id: "b", name: "bob" },
  ]} />);
  fireEvent.click(screen.getByRole("button", { name: "选择用户" }));
  const search = await screen.findByRole("textbox", { name: "搜索用户" });
  fireEvent.click(screen.getByRole("button", { name: "alice" }));
  fireEvent.change(search, { target: { value: "bob" } });
  fireEvent.click(screen.getByRole("button", { name: "bob" }));
  fireEvent.click(screen.getByRole("button", { name: "添加（2）" }));
  expect(onConfirm).toHaveBeenCalledWith(["a", "b"]);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});
