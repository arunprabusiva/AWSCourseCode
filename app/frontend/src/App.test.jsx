import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";

afterEach(cleanup);
import App from "./App.jsx";

let tasks;
beforeEach(() => {
  tasks = [];
  globalThis.fetch = vi.fn(async (url, options = {}) => {
    const json = (status, body) => ({ ok: status < 400, status, json: async () => body });
    if (url.endsWith("/api/info")) return json(200, { environment: "test", version: "1.0.0", host: "web-1", storage: "memory" });
    if (url.endsWith("/api/tasks") && options.method === "POST") {
      const task = { id: String(tasks.length + 1), title: JSON.parse(options.body).title, done: false };
      tasks.push(task);
      return json(201, task);
    }
    if (url.endsWith("/api/tasks")) return json(200, tasks);
    return json(404, { error: "Not found" });
  });
});

describe("App", () => {
  it("shows which server answered", async () => {
    render(<App />);
    expect(await screen.findByText("web-1")).toBeTruthy();
  });

  it("adds a task", async () => {
    render(<App />);
    fireEvent.change(screen.getByLabelText("New task"), { target: { value: "Book the venue" } });
    fireEvent.click(screen.getByText("Add"));
    await waitFor(() => expect(screen.getByText("Book the venue")).toBeTruthy());
  });
});
