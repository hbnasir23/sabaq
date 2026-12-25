import { useMemo } from 'react';

// Hand-drawn pen marks as inline SVG. Small deterministic wobble so repeated marks
// don't look stamped by a machine.

let seed = 7;
const rnd = () => {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647 - 0.5;
};

export function Tick({ big }) {
  const s = big ? 30 : 22;
  const d = useMemo(() => {
    const j = () => rnd() * 1.6;
    return `M${3 + j()} ${13 + j()} Q ${7} ${16 + j()} ${9 + j()} ${20} Q ${13} ${11} ${21 + j()} ${3 + j()}`;
  }, []);
  return (
    <svg className="pen tick" width={s} height={s} viewBox="0 0 24 24" aria-label="right" role="img">
      <path d={d} />
    </svg>
  );
}

export function Cross({ big }) {
  const s = big ? 28 : 20;
  const [a, b] = useMemo(() => {
    const j = () => rnd() * 1.4;
    return [`M${4 + j()} ${4 + j()} Q 12 ${11 + j()} ${20 + j()} ${20 + j()}`, `M${20 + j()} ${4 + j()} Q ${12 + j()} 12 ${4 + j()} ${21 + j()}`];
  }, []);
  return (
    <svg className="pen cross" width={s} height={s} viewBox="0 0 24 24" aria-label="wrong" role="img">
      <path d={a} />
      <path d={b} />
    </svg>
  );
}

// A loose red-pen loop around its children. The stroke overshoots its start like a real circle.
export function Circled({ children, w, h, thin }) {
  const rx = w / 2 - 4;
  const ry = h / 2 - 4;
  const cx = w / 2;
  const cy = h / 2;
  const t = (a, k = 1) => `${cx + Math.cos(a) * rx * k} ${cy + Math.sin(a) * ry * k}`;
  const d = `M ${t(-2.6, 1.04)} C ${t(-1.6, 1.25)} ${t(-0.2, 1.12)} ${t(0.15, 1)} S ${t(1.9, 1.15)} ${t(2.6, 1.02)} S ${t(3.9, 0.92)} ${t(-1.75, 1.08)}`;
  return (
    <span className="circled" style={{ width: w, height: h }}>
      <svg className={`pen loop${thin ? ' thin' : ''}`} width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
        <path d={d} />
      </svg>
      <span className="circled-in">{children}</span>
    </span>
  );
}

// Tally marks: groups of four strokes struck through by a fifth.
export function Tally({ n, tone = 'blue' }) {
  const groups = useMemo(() => drawTally(n, tone), [n, tone]);
  if (!n) return <span className="pencil">none</span>;
  return <span className="tally-wrap" role="img" aria-label={`${n}`}>{groups}<span className={`hand tally-n ${tone}`}>{n}</span></span>;
}

function drawTally(n, tone) {
  const groups = [];
  for (let g = 0; g < Math.ceil(n / 5); g++) {
    const count = Math.min(5, n - g * 5);
    const lines = [];
    for (let k = 0; k < Math.min(4, count); k++) {
      const x = 5 + k * 7 + rnd() * 1.5;
      lines.push(<path key={k} d={`M${x} ${4 + rnd() * 2} L${x + rnd() * 2} ${26 + rnd() * 2}`} />);
    }
    if (count === 5) lines.push(<path key="s" d={`M1 ${22 + rnd() * 2} L${31 + rnd() * 2} ${7 + rnd() * 2}`} />);
    groups.push(
      <svg key={g} className={`pen tally ${tone}`} width="34" height="30" viewBox="0 0 34 30" aria-hidden="true">{lines}</svg>,
    );
  }
  return groups;
}

export function Underline({ children }) {
  return (
    <span className="uline">
      {children}
      <svg className="pen" viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true">
        <path d="M2 5 Q 30 2 55 4.5 T 98 3" />
      </svg>
    </span>
  );
}
