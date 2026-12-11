import { useState } from 'react';
import Counter from './components/Counter';
import StatCard from './components/StatCard';

export default function App() {
  const [total, setTotal] = useState(0);
  const [clicks, setClicks] = useState(0);

  function handleChange(delta) {
    setTotal((t) => t + delta);
    setClicks((c) => c + 1);
    console.log('计数变化:', delta > 0 ? '+' + delta : delta);
  }

  return (
    <div className="app">
      <h1>组件拆分示例</h1>
      <p className="subtitle">App / Counter / StatCard 三个组件，多文件协作</p>

      <div className="stats">
        <StatCard label="当前总数" value={total} color="#61dafb" />
        <StatCard label="操作次数" value={clicks} color="#f7df1e" />
      </div>

      <Counter step={1} onChange={handleChange} />
      <Counter step={5} onChange={handleChange} />
    </div>
  );
}
