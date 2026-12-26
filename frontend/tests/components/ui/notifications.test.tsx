import { expect, test } from "vitest";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  cleanup,
} from "@testing-library/react";
import { Notifications, useNotifications } from "@/ui/notifications";
function Trigger() {
  const notify = useNotifications();
  return (
    <>
      <button
        onClick={() => {
          notify("保存完成", "success");
          notify("保存完成", "success");
          notify("操作失败", "error");
        }}
      >
        发送
      </button>
    </>
  );
}
// 全局通知串行展示，重复消息不入队，关闭后展示下一条。
test("notification queue deduplicates and advances on close", async () => {
  render(
    <Notifications>
      <Trigger />
    </Notifications>,
  );
  fireEvent.click(screen.getByText("发送"));
  expect(await screen.findByText("保存完成")).toBeVisible();
  expect(screen.queryByText("操作失败")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "关闭" }));
  expect(await screen.findByText("操作失败")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "关闭" }));
  await waitFor(() =>
    expect(screen.queryByRole("alert")).not.toBeInTheDocument(),
  );
  cleanup();
});
