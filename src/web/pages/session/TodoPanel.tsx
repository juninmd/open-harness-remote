import { TaskPlan } from "@juninmd/sonido";
import type { PlanStatus } from "@juninmd/sonido";
import { todoProgress, type Todo, type TodoStatus } from "./todos";

const STATUS: Record<TodoStatus, PlanStatus> = {
  pending: "pending",
  in_progress: "running",
  completed: "done",
  cancelled: "pending",
};

/** The agent's own plan for the turn, as it keeps ticking items off. */
export function TodoPanel({ todos, defaultOpen = false }: { todos: Todo[]; defaultOpen?: boolean }) {
  if (!todos.length) return null;
  const { done, total } = todoProgress(todos);
  const tasks = todos.map((todo, index) => ({ id: `todo-${index}`, title: todo.content, status: STATUS[todo.status] }));
  return (
    <div id="todo-panel" className="todo-panel">
      <TaskPlan title="Plano do agente" tasks={tasks} defaultOpen={defaultOpen} />
      <span className="sr-only">{`${done}/${total} concluídas`}</span>
    </div>
  );
}
