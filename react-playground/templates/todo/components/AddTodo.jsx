import { useState } from 'react';

export default function AddTodo({ onAdd }) {
  const [text, setText] = useState('');

  function submit() {
    const value = text.trim();
    if (!value) return;
    onAdd(value);
    setText('');
  }

  return (
    <div className="add-todo">
      <input
        value={text}
        placeholder="要做点什么？"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && submit()}
      />
      <button onClick={submit}>添加</button>
    </div>
  );
}
