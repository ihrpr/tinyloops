import { useLayoutEffect, useRef } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { Mark, TypeIcon } from './icons.jsx';

const item = ({ isActive }) => 'nav-item' + (isActive ? ' on' : '');
const BABY = [['/growth', 'Growth'], ['/milestones', 'Milestones'], ['/weaning', 'Weaning']];

// The frame around every tracker view. On a phone the navigation sits at the
// bottom, under the log buttons; on a laptop both run across the top. `today` marks the Today view, which has
// its own header; `dock` is its log buttons.
export function Chrome({ today, dock, children }) {
  const { pathname } = useLocation();
  const baby = BABY.some(([to]) => to === pathname);
  // the bottom block grows with every running timer: the page and the toasts
  // leave as much room as it takes (nothing on a laptop, where it's elsewhere)
  const bottom = useRef(null);
  useLayoutEffect(() => {
    const root = document.documentElement;
    const seen = new window.ResizeObserver(() =>
      root.style.setProperty('--bottom-h', `${bottom.current?.offsetHeight || 0}px`));
    seen.observe(bottom.current);
    return () => { seen.disconnect(); root.style.removeProperty('--bottom-h'); };
  }, []);

  return (
    <section id="view-app" className={today ? 'today' : ''}>
      <div className="page">
        {!today && (
          <div className="topbar">
            <div className="brand">
              <span className="brand-mark"><Mark size={28} color="#f3f1e2" /></span>
              <h1>tinyloops</h1>
            </div>
          </div>
        )}
        {baby && (
          <div className="tabs">
            {BABY.map(([to, label]) => (
              <NavLink key={to} to={to} className={({ isActive }) => 'tab' + (isActive ? ' on' : '')}>{label}</NavLink>
            ))}
          </div>
        )}
        {children}
      </div>
      <div className="bottom" ref={bottom}>
        {dock}
        <nav className="nav" aria-label="Main">
          <div className="nav-row">
            <span className="nav-brand" aria-hidden="true">
              <span className="brand-mark"><Mark size={22} color="#f3f1e2" /></span>tinyloops
            </span>
            <NavLink to="/" end className={item}><TypeIcon k="today" />Today</NavLink>
            <NavLink to="/stats" className={item}><TypeIcon k="chart" />Patterns</NavLink>
            <NavLink to="/growth" className={() => item({ isActive: baby })}
              aria-current={baby ? 'page' : undefined}><TypeIcon k="baby" />Baby</NavLink>
          </div>
        </nav>
      </div>
    </section>
  );
}
