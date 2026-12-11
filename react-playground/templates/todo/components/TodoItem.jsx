export default function TodoItem({ todo, onToggle, onRemove }) {
  return (
    <li className={'todo-item' + (todo.done ? ' done' : '')}>
      <label>
        <input type="checkbox" checked={todo.done} onChange={() => onToggle(todo.id)} />
        <span className="text">{todo.text}</span>
      </label>
      <button className="remove" onClick={() => onRemove(todo.id)} title="删除">✕</button>
    </li>
  );
}
