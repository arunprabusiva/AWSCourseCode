import { useEffect, useState } from "react";
import { api } from "./api.js";

export default function App() {
  const [tasks, setTasks] = useState([]);
  const [info, setInfo] = useState(null);
  const [title, setTitle] = useState("");
  const [error, setError] = useState("");

  async function refresh() {
    try {
      const [list, about] = await Promise.all([api.list(), api.info()]);
      setTasks(list);
      setInfo(about);
      setError("");
    } catch (e) {
      setError(`Cannot reach the API: ${e.message}`);
    }
  }

  useEffect(() => {
    refresh();
  }, []);

  async function act(fn) {
    try {
      await fn();
      await refresh();
    } catch (e) {
      setError(e.message);
    }
  }

  function add(event) {
    event.preventDefault();
    const text = title.trim();
    if (!text) return;
    setTitle("");
    act(() => api.create(text));
  }

  const open = tasks.filter((t) => !t.done).length;

  return (
    <main className="page">
      <header>
        <h1>Thendral Tasks</h1>
        <p className="muted">{open} open · {tasks.length} in total</p>
      </header>

      <form onSubmit={add} className="add">
        <label htmlFor="title" className="sr-only">New task</label>
        <input id="title" value={title} onChange={(e) => setTitle(e.target.value)}
          placeholder="What needs doing?" maxLength={200} />
        <button type="submit">Add</button>
      </form>

      {error && <p role="alert" className="error">{error}</p>}

      <ul className="tasks">
        {tasks.map((task) => (
          <li key={task.id} className={task.done ? "done" : ""}>
            <label>
              <input type="checkbox" checked={task.done}
                onChange={() => act(() => api.update(task.id, { done: !task.done }))} />
              <span>{task.title}</span>
            </label>
            <button type="button" className="link" aria-label={`Delete ${task.title}`}
              onClick={() => act(() => api.remove(task.id))}>Delete</button>
          </li>
        ))}
        {!tasks.length && !error && <li className="muted empty">No tasks yet. Add the first one.</li>}
      </ul>

      {info && (
        <footer className="muted">
          {info.environment} · version {info.version} · answered by <code>{info.host}</code> · storage: {info.storage}
        </footer>
      )}
    </main>
  );
}
