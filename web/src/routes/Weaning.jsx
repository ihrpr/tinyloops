import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, NeedsSignIn } from '../api.js';
import { Chrome } from '../components/Chrome.jsx';
import { ReauthBanner } from '../components/ReauthBanner.jsx';

// Weaning: a first-foods chart — every food with a row of tick boxes, one
// per time it was eaten, plus the common allergens. Read-only: meals are
// logged as Solids on the Log tab. The server computes every label.
export function Weaning() {
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [needsReauth, setNeedsReauth] = useState(false);

  const load = useCallback(async () => {
    setLoadError('');
    try {
      setData(await api('/api/weaning'));
      setNeedsReauth(false);
    } catch (err) {
      if (err instanceof NeedsSignIn) return setNeedsReauth(true);
      setLoadError(err.message);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  if (!data) {
    return (
      <Chrome>
        {needsReauth && <ReauthBanner />}
        {loadError && (
          <div className="card">
            <p className="status error">Weaning chart failed to load: {loadError}</p>
            <button className="secondary" onClick={load}>Try again</button>
          </div>
        )}
      </Chrome>
    );
  }

  return (
    <Chrome>
      {needsReauth && <ReauthBanner />}
      <div id="weaningView">
        {data.meals === 0 ? (
          <div className="card">
            <h2>Start the first-foods chart</h2>
            <p className="muted">
              {data.enabled
                ? <>Log a meal with <b>Solids</b> on the <Link to="/">Log</Link> tab
                  — pick the foods from the chips — and each one gets ticked off here.</>
                : <>Turn on <b>Solids</b> in the Log tab’s settings, then log each meal
                  with the foods eaten — they’ll be ticked off here.</>}
            </p>
          </div>
        ) : (
          <div className="view-summary">
            <div className="wn-headline">{data.headline}</div>
            <div className="muted">{data.sub}</div>
          </div>
        )}

        <section>
          <h2>Allergens <span className="wn-count">{data.allergensDone}/{data.allergens.length}</span></h2>
          <ul className="wn-allergens">
            {data.allergens.map((a) => (
              <li key={a.label} className={a.count ? 'done' : ''} title={a.detail}>
                <span aria-hidden="true">{a.emoji}</span>
                <span className="wn-al-name">{a.label}</span>
                <span className="wn-al-n">{a.count ? `${a.count}×` : '–'}</span>
              </li>
            ))}
          </ul>
        </section>

        <div className="rhythm-legend wn-legend">
          <span><i className="wn-box taste" /> a taste</span>
          <span><i className="wn-box some" /> some</span>
          <span><i className="wn-box lots" /> lots</span>
          <span>· one box each time it’s eaten</span>
        </div>

        <div className="wn-groups">
          {data.groups.map((g) => (
            <section key={g.key} className="card wn-group">
              <h3>{g.label} <span className="wn-count">{g.tried}/{g.total}</span></h3>
              <ul className="wn-foods">
                {g.foods.map((f) => <FoodRow key={f.name.toLowerCase()} f={f} tries={data.tries} />)}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </Chrome>
  );
}

function FoodRow({ f, tries }) {
  const boxes = Array.from({ length: tries }, (_, i) => f.ticks[i]);
  return (
    <li className={'wn-food' + (f.count ? ' tried' : '')} title={f.detail || 'not tried yet'}>
      <span className="wn-emoji" aria-hidden="true">{f.emoji}</span>
      <span className="wn-name">
        {f.name}
        {f.allergen && <span className="wn-al-dot" title="Common allergen" aria-label="common allergen" />}
      </span>
      <span className="wn-boxes" aria-label={`eaten ${f.count} time${f.count === 1 ? '' : 's'}`}>
        {boxes.map((t, i) => (
          <i key={i} className={'wn-box' + (t ? ' ' + t.amount : '')} title={t?.title} />
        ))}
        <span className="wn-more">{f.more ? `+${f.more}` : ''}</span>
      </span>
    </li>
  );
}
