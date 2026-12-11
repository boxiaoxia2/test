import { useState } from 'react';

export default function App() {
  const [count, setCount] = useState(0);

  return (
    <div className="app">
      <div className="logo">⚛</div>
      <h1>欢迎使用 ReactForge</h1>
      <p className="tip">
        编辑左侧 <code>App.jsx</code>，保存后预览会自动刷新
      </p>
      <button className="counter" onClick={() => setCount(count + 1)}>
        点击计数：{count}
      </button>
      <p className="hint">支持 JSX / TSX、多文件导入、CSS、npm 包</p>
    </div>
  );
}
