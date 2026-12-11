export default function Counter({ step, onChange }) {
  return (
    <div className="counter-card">
      <span className="step-label">步长 {step}</span>
      <div className="btn-group">
        <button onClick={() => onChange(-step)}>−{step}</button>
        <button onClick={() => onChange(step)}>＋{step}</button>
      </div>
    </div>
  );
}
