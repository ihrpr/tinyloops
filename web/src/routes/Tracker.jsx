import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, localNowIso, DEMO } from '../api.js';
import { useHome } from '../useHome.js';
import { useDay } from '../useDay.js';
import { useToast } from '../components/Toast.jsx';
import { Chrome } from '../components/Chrome.jsx';
import { OpenTimers } from '../components/OpenTimers.jsx';
import { QuickLog } from '../components/QuickLog.jsx';
import { DaySummary } from '../components/DaySummary.jsx';
import { EntryList, UpNext } from '../components/EntryList.jsx';
import { EditModal } from '../components/EditModal.jsx';
import { SettingsModal } from '../components/SettingsModal.jsx';
import { ShareModal } from '../components/ShareModal.jsx';
import { ReauthBanner } from '../components/ReauthBanner.jsx';
import { SlidersIcon, TypeIcon } from '../components/icons.jsx';

export function Tracker() {
  const { home, status, needsReauth, load, run } = useHome();
  const dayState = useDay(home);
  const showToast = useToast();
  const [editing, setEditing] = useState(null);   // raw event or null
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);

  const err = (msg) => showToast(msg, { error: true });

  if (!home) {
    return (
      <Chrome today>
        {needsReauth ? <ReauthBanner />
          : <p className={'status' + (status.startsWith('Failed') ? ' error' : '')}>{status}</p>}
      </Chrome>
    );
  }

  const demoBlock = () => showToast('Demo mode — changes are not saved.');

  // every write goes through here: an edit can touch any day, so drop the
  // day cache and let the selected day refetch alongside the fresh home
  const runWrite = async (fn, onError) => {
    const resp = await run(fn, onError);
    if (resp) dayState.invalidate();
    return resp;
  };

  const stop = (id) => DEMO ? demoBlock()
    : runWrite(() => api(`/api/events/${id}/stop`, { method: 'POST', body: {} }), err);

  async function signOut() {
    if (!DEMO) { try { await api('/auth/logout', { method: 'POST' }); } catch { /* signed out anyway */ } }
    location.href = '/signin';
  }
  async function switchSheet() {
    if (DEMO) return demoBlock();
    // leaving a sheet ends every membership that runs through this account
    const warning = home.role === 'owner'
      ? 'Switching sheets stops sharing this tracker: everyone you invited loses access. Continue?'
      : 'You will leave this shared tracker and need a new invite to rejoin. Continue?';
    if (!confirm(warning)) return;
    try { await api('/api/sheet', { method: 'DELETE' }); location.href = '/connect'; }
    catch (e) { err(e.message); }
  }

  const wrappedRun = DEMO ? (() => { demoBlock(); return Promise.resolve(null); }) : runWrite;

  /** Save a new entry; the toast can take it back. False when it wasn't saved. */
  const log = async (body, message) => {
    const resp = await wrappedRun(() => api('/api/events', { method: 'POST', body }), err);
    if (!resp) return false;
    showToast(message, { undo: async () => {
      const gone = await wrappedRun(() => api(`/api/events/${resp.id}`, { method: 'DELETE' }), err);
      if (gone) showToast('Entry removed.');
    } });
    return true;
  };

  const { day, today } = dayState;
  const { summary } = home;

  return (
    <Chrome today dock={(
      <QuickLog home={home} onLog={log} onError={err}>
        <OpenTimers open={home.open} onEdit={setEditing} onStop={stop} />
      </QuickLog>
    )}>
      {needsReauth && <ReauthBanner />}

      <header className="day-head">
        <div className="day-title">
          <h1>{summary.empty ? 'Today' : day ? `${day.name}${day.mood ? ` ${day.mood}` : ''}` : '…'}</h1>
          <p>{day?.long || home.topDate}</p>
          {/* invisible overlay: tapping the day opens the OS date picker.
              Mobile opens it from any tap; desktop only opens it from the
              (invisible) calendar icon, hence the explicit showPicker() */}
          {!summary.empty && (
            <input type="date" aria-label="Pick a day"
              value={day ? day.date : today.date}
              min={summary.firstDate} max={today.date}
              onClick={(e) => { try { e.target.showPicker?.(); } catch { /* keeps focus; arrows still work */ } }}
              onChange={(e) => { if (e.target.value) dayState.go(e.target.value); }} />
          )}
        </div>
        <button className="icon-btn" aria-label="Previous day" disabled={!day?.prev}
          onClick={dayState.prev}><TypeIcon k="prev" /></button>
        <button className="icon-btn" aria-label="Next day" disabled={summary.empty || (day ? !day.next : false)}
          onClick={dayState.next}><TypeIcon k="next" /></button>
        <button className="icon-btn" aria-label="Settings"
          onClick={() => setSettingsOpen(true)}><SlidersIcon /></button>
      </header>

      {/* one column on a phone, side by side on a laptop */}
      <div className="day-cols">
        <div>
          <DaySummary home={home} day={day} error={dayState.error}
            onEditNursing={() => setSettingsOpen(true)} />
          <UpNext next={day?.upNext}
            onStart={(side) => log({ type: 'sleep', side, start: localNowIso(), notes: '' },
              `${side ? 'Night sleep' : 'Nap'} started ✓`)} />
        </div>
        <div>
          {day && <h2>Entries</h2>}
          <EntryList day={day} onEdit={setEditing} />
        </div>
      </div>

      <div className="footer-actions">
        <button className="linkish"
          onClick={() => { dayState.invalidate(); load(); }}>Refresh</button>
        {home.sheetUrl && !DEMO && (
          <a className="linkish" href={home.sheetUrl} target="_blank" rel="noopener">Data ↗</a>
        )}
        {/* guests joined someone else's sheet: sharing and sheet management
            belong to the Google-signed-in family members */}
        {!home.guest && (
          <>
            {/* caregivers who joined by link only log; inviting is for the
                owner and partners (the server enforces this too) */}
            {home.role !== 'caregiver' && (
              <button className="linkish" onClick={() => setShareOpen(true)}>Invite caregiver</button>
            )}
            <button className="linkish" onClick={switchSheet}>Switch sheet</button>
          </>
        )}
        <button className="linkish" onClick={signOut}>Sign out</button>
      </div>
      <p className="legal-links">
        <Link to="/privacy">Privacy</Link> · <Link to="/terms">Terms</Link>
      </p>

      {editing && (
        <EditModal raw={editing} types={home.types} run={wrappedRun}
          onError={err} onClose={() => setEditing(null)} onToast={(m) => showToast(m)} />
      )}
      {settingsOpen && (
        <SettingsModal home={home} run={wrappedRun}
          onError={err} onClose={() => setSettingsOpen(false)} />
      )}
      {shareOpen && <ShareModal role={home.role} onClose={() => setShareOpen(false)} />}
    </Chrome>
  );
}
