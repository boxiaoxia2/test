import { useEffect, useState } from 'react';

export default function App() {
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  async function loadUsers() {
    setLoading(true);
    setError(null);
    console.log('开始请求用户列表…');
    try {
      const res = await fetch('https://jsonplaceholder.typicode.com/users');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      setUsers(data);
      console.log('请求成功，共 ' + data.length + ' 个用户', data.slice(0, 2));
    } catch (e) {
      setError(e.message);
      console.error('请求失败:', e.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadUsers();
  }, []);

  return (
    <div className="app">
      <header>
        <h1>👥 用户列表</h1>
        <button onClick={loadUsers} disabled={loading}>
          {loading ? '加载中…' : '重新加载'}
        </button>
      </header>

      {loading && <div className="state">⏳ 正在加载数据…</div>}
      {error && <div className="state error">❌ 出错了：{error}</div>}

      {!loading && !error && (
        <ul className="user-list">
          {users.map((u) => (
            <li key={u.id} className="user-card">
              <div className="avatar">{u.name.charAt(0)}</div>
              <div>
                <div className="name">{u.name}</div>
                <div className="meta">{u.email}</div>
                <div className="meta">{u.company.name}</div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
