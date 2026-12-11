import { useState } from 'react';
import AddTodo from './components/AddTodo';
import TodoItem from './components/TodoItem';

const FILTERS = { all: '全部', active: '进行中', done: '已完成' };

let nextId = 4;

export default function App() {
  const [todos, setTodos] = useState([
    { id: 1, text: '学习 React 基础', done: true },
    { id: 2, text: '用 ReactForge 写一个 TodoList', done: false },
    { id: 3, text: '发布我的第一个全栈应用', done: false },
  ]);
  const [filter, setFilter] = useState('all');

  function addTodo(text) {
    setTodos((list) => [...list, { id: nextId++, text, done: false }]);
    console.log('新增待办:', text);
  }

  function toggleTodo(id) {
    setTodos((list) => list.map((t) => (t.id === id ? { ...t, done: !t.done } : t)));
  }

  function removeTodo(id) {
    setTodos((list) => list.filter((t) => t.id !== id));
  }

  const visible = todos.filter((t) =>
    filter === 'all' ? true : filter === 'active' ? !t.done : t.done
  );
  const doneCount = todos.filter((t) => t.done).length;

  return (
    <div className="app">
      <div className="card">
        <h1>📝 待办清单</h1>
        <AddTodo onAdd={addTodo} />

        <div className="filters">
          {Object.entries(FILTERS).map(([key, label]) => (
            <button
              key={key}
              className={filter === key ? 'active' : ''}
              onClick={() => setFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>

        <ul className="list">
          {visible.length === 0 && <li className="empty">暂无事项 ✨</li>}
          {visible.map((t) => (
            <TodoItem key={t.id} todo={t} onToggle={toggleTodo} onRemove={removeTodo} />
          ))}
        </ul>

        <footer className="footer">
          共 {todos.length} 项 · 已完成 {doneCount} 项
        </footer>
      </div>
    </div>
  );
}
