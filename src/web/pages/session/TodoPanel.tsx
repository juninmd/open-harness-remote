import { Icon } from "../../app/Icon";
import { todoProgress, type Todo, type TodoStatus } from "./todos";

const MARK: Record<TodoStatus, string> = {
  pending: "○",
  in_progress: "●",
  completed: "✓",
  cancelled: "✕",
};

const LABEL: Record<TodoStatus, string> = {
  pending: "Pendente",
  in_progress: "Em andamento",
  completed: "Concluída",
  cancelled: "Cancelada",
};

/** The agent's own plan for the turn, as it keeps ticking items off. */
export function TodoPanel({ todos }: { todos: Todo[] }) {
  if (!todos.length) return null;
  const { done, total, percent } = todoProgress(todos);
  return (
    <details id="todo-panel" className="todo-panel" open={done < total}>
      <summary className="todo-summary">
        <Icon name="list-checks" />
        <span className="todo-title">Plano do agente</span>
        <span className="todo-count">{`${done}/${total} concluídas`}</span>
        <span className="todo-meter" aria-hidden="true"><span style={{ width: `${percent}%` }} /></span>
        <Icon name="chevron-down" className="icon todo-chevron" />
      </summary>
      <ul className="todo-list" aria-label="Itens do plano">
        {todos.map((todo, index) => (
          <li key={index} data-status={todo.status}>
            <span className="todo-mark" role="img" aria-label={LABEL[todo.status]}>{MARK[todo.status]}</span>
            <span className="todo-content">{todo.content}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}
