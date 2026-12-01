import { useCallback, useEffect, useState } from 'react';
import {
  api,
  type Absence,
  type AbsenceImpactReport,
  type AbsenceReason,
  type AuthUser,
  type Bootstrap,
} from '../api';
import { Badge, EmptyState, Notice, ScorePill, Spinner, StatusBadge } from '../components/ui';
import { hours as formatHours, stampLabel, timeRange, toDateKey } from '../lib/format';
import { useToast } from '../lib/toast';

const REASONS: Array<{ value: AbsenceReason; label: string }> = [
  { value: 'sick', label: 'Sick leave' },
  { value: 'vacation', label: 'Holiday' },
  { value: 'training', label: 'Training' },
  { value: 'other', label: 'Other' },
];

/**
 * The main workflow, as one screen.
 *
 * Report an absence on the left; the impact report comes back on the right:
 * which visits lost their cleaner, who can cover each one, and which ones
 * nobody can take. Shifts that could not be touched (already finished, already
 * in the past) are listed separately with the reason, rather than quietly
 * rewritten.
 */
export function AbsencePage({
  currentUser,
  bootstrap,
  refreshKey,
  onOpenShift,
  onChanged,
}: {
  currentUser: AuthUser;
  bootstrap: Bootstrap | null;
  refreshKey: number;
  onOpenShift: (shiftId: number) => void;
  onChanged: () => void;
}) {
  const toast = useToast();
  const isSupervisor = currentUser.role === 'supervisor';

  const cleaners = (bootstrap?.staff ?? []).filter((person) => person.role === 'cleaner');
  const today = toDateKey(new Date());

  const [userId, setUserId] = useState(0);
  const [reason, setReason] = useState<AbsenceReason>('sick');
  const [startsAt, setStartsAt] = useState(`${today}T00:00`);
  const [endsAt, setEndsAt] = useState(`${today}T23:59`);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [blockingError, setBlockingError] = useState<string | null>(null);
  const [report, setReport] = useState<AbsenceImpactReport | null>(null);

  const [absences, setAbsences] = useState<Absence[]>([]);
  const [loadingList, setLoadingList] = useState(true);

  useEffect(() => {
    if (userId === 0 && cleaners.length > 0 && isSupervisor) {
      setUserId(cleaners[0]!.id);
    }
    if (!isSupervisor) {
      setUserId(currentUser.id);
    }
  }, [cleaners, userId, isSupervisor, currentUser.id]);

  const loadAbsences = useCallback(async () => {
    setLoadingList(true);
    try {
      setAbsences(await api.listAbsences('active'));
    } catch (error) {
      toast.error(error, 'Could not load absences');
    } finally {
      setLoadingList(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void loadAbsences();
  }, [loadAbsences, refreshKey]);

  async function submit(): Promise<void> {
    setBusy(true);
    setFieldErrors({});
    setBlockingError(null);
    try {
      const result = await api.reportAbsence({
        user_id: userId,
        reason,
        starts_at: startsAt,
        ends_at: endsAt,
        note: note.trim() === '' ? null : note.trim(),
      });
      setReport(result);
      setNote('');
      toast.success(
        'Absence recorded',
        `${result.summary.released_count} visit(s) released, ${formatHours(result.summary.hours_at_risk)} at risk.`,
      );
      await loadAbsences();
      onChanged();
    } catch (error) {
      const apiError = toast.error(error);
      if (apiError?.code === 'VALIDATION_FAILED') {
        setFieldErrors((apiError.details.fields ?? {}) as Record<string, string>);
      } else if (apiError !== null) {
        setBlockingError(apiError.message);
      }
    } finally {
      setBusy(false);
    }
  }

  async function cancelAbsence(absence: Absence): Promise<void> {
    setBusy(true);
    try {
      const result = await api.cancelAbsence(absence.id);
      toast.success(
        'Absence cancelled',
        result.still_unstaffed.length > 0
          ? `${result.still_unstaffed.length} of the released visit(s) are still unstaffed.`
          : 'All the released visits have since been covered.',
      );
      if (report?.absence.id === absence.id) setReport(null);
      await loadAbsences();
      onChanged();
    } catch (error) {
      toast.error(error);
    } finally {
      setBusy(false);
    }
  }

  function applyPreset(kind: 'today' | 'rest-of-week' | 'tomorrow'): void {
    const now = new Date();
    if (kind === 'today') {
      setStartsAt(`${toDateKey(now)}T00:00`);
      setEndsAt(`${toDateKey(now)}T23:59`);
      return;
    }
    if (kind === 'tomorrow') {
      const tomorrow = new Date(now);
      tomorrow.setDate(tomorrow.getDate() + 1);
      setStartsAt(`${toDateKey(tomorrow)}T00:00`);
      setEndsAt(`${toDateKey(tomorrow)}T23:59`);
      return;
    }
    const friday = new Date(now);
    const isoDay = friday.getDay() === 0 ? 7 : friday.getDay();
    friday.setDate(friday.getDate() + Math.max(0, 5 - isoDay));
    setStartsAt(`${toDateKey(now)}T00:00`);
    setEndsAt(`${toDateKey(friday)}T23:59`);
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Absences and re-staffing</h1>
          <p>
            Reporting an absence releases every affected visit in one step and immediately tells you who can
            cover each one. Nothing is sent anywhere — messages go to the demo Outbox.
          </p>
        </div>
      </div>

      <div className="grid-halves">
        {/* ------------------------------------------------ report form */}
        <div className="card">
          <div className="card-head">
            <h3>Report an absence</h3>
          </div>
          <div className="card-body">
            {blockingError !== null && (
              <div style={{ marginBottom: '0.8rem' }}>
                <Notice tone="danger" title="Not recorded">
                  {blockingError}
                </Notice>
              </div>
            )}

            <div className="field">
              <label htmlFor="absence-user">Who is away?</label>
              <select
                id="absence-user"
                value={userId}
                disabled={!isSupervisor}
                onChange={(event) => setUserId(Number(event.target.value))}
              >
                {!isSupervisor && <option value={currentUser.id}>{currentUser.full_name} (you)</option>}
                {isSupervisor &&
                  cleaners.map((person) => (
                    <option key={person.id} value={person.id}>
                      {person.full_name} — {person.weekly_max_hours} h/week
                    </option>
                  ))}
              </select>
              {!isSupervisor && (
                <p className="field-hint">As a cleaner you can only report your own absence.</p>
              )}
            </div>

            <div className="field">
              <label htmlFor="absence-reason">Reason</label>
              <select
                id="absence-reason"
                value={reason}
                onChange={(event) => setReason(event.target.value as AbsenceReason)}
              >
                {REASONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label>Quick ranges</label>
              <div className="inline-sm">
                <button type="button" className="tiny" onClick={() => applyPreset('today')}>
                  Today
                </button>
                <button type="button" className="tiny" onClick={() => applyPreset('tomorrow')}>
                  Tomorrow
                </button>
                <button type="button" className="tiny" onClick={() => applyPreset('rest-of-week')}>
                  Rest of the week
                </button>
              </div>
            </div>

            <div className="field">
              <label htmlFor="absence-start">From</label>
              <input
                id="absence-start"
                type="datetime-local"
                value={startsAt}
                aria-invalid={fieldErrors.starts_at !== undefined}
                onChange={(event) => setStartsAt(event.target.value)}
              />
              {fieldErrors.starts_at !== undefined && <div className="field-error">{fieldErrors.starts_at}</div>}
            </div>

            <div className="field">
              <label htmlFor="absence-end">Until</label>
              <input
                id="absence-end"
                type="datetime-local"
                value={endsAt}
                aria-invalid={fieldErrors.ends_at !== undefined}
                onChange={(event) => setEndsAt(event.target.value)}
              />
              {fieldErrors.ends_at !== undefined && <div className="field-error">{fieldErrors.ends_at}</div>}
            </div>

            <div className="field">
              <label htmlFor="absence-note">Note (optional)</label>
              <input
                id="absence-note"
                value={note}
                onChange={(event) => setNote(event.target.value)}
                placeholder="Called in at 06:10 with flu"
              />
            </div>

            <button
              type="button"
              className="primary"
              style={{ width: '100%' }}
              disabled={busy || userId === 0}
              onClick={() => void submit()}
            >
              {busy ? <Spinner label="Working" /> : 'Report absence and re-staff'}
            </button>
          </div>
        </div>

        {/* ---------------------------------------------- impact report */}
        <div className="card">
          <div className="card-head">
            <h3>Impact</h3>
            {report !== null && (
              <>
                <span className="spacer" />
                <button type="button" className="subtle tiny" onClick={() => setReport(null)}>
                  Clear
                </button>
              </>
            )}
          </div>
          <div className="card-body">
            {report === null ? (
              <EmptyState>
                Report an absence to see which visits it breaks and who can cover them.
              </EmptyState>
            ) : (
              <div className="stack">
                <div className="kpi-row" style={{ marginBottom: 0 }}>
                  <div className="kpi">
                    <div className="kpi-label">Released</div>
                    <div className="kpi-value">{report.summary.released_count}</div>
                    <div className="kpi-note">visits need a new cleaner</div>
                  </div>
                  <div className={`kpi ${report.summary.uncoverable_count > 0 ? 'alert' : 'good'}`}>
                    <div className="kpi-label">No cover</div>
                    <div className="kpi-value">{report.summary.uncoverable_count}</div>
                    <div className="kpi-note">nobody at all available</div>
                  </div>
                  <div className="kpi">
                    <div className="kpi-label">Hours at risk</div>
                    <div className="kpi-value">{report.summary.hours_at_risk.toFixed(1)}</div>
                    <div className="kpi-note">{report.summary.skipped_count} left untouched</div>
                  </div>
                </div>

                {report.summary.released_count === 0 && (
                  <Notice tone="ok" title="Nothing to re-staff">
                    {report.absence.user_name} had no upcoming visits in that window.
                  </Notice>
                )}

                {report.released.map((entry) => {
                  const best = entry.top_candidates[0] ?? entry.fallback_candidates[0] ?? null;
                  const uncoverable = entry.available_count === 0 && entry.override_count === 0;

                  return (
                    <div className="row" key={entry.shift.id}>
                      <div className="row-head">
                        <strong>{entry.shift.site.name}</strong>
                        <span className="tiny-text faint">
                          {stampLabel(entry.shift.starts_at)} · {timeRange(entry.shift.starts_at, entry.shift.ends_at)}
                        </span>
                        <span className="spacer" />
                        {uncoverable ? (
                          <Badge tone="danger">No cover found</Badge>
                        ) : entry.available_count > 0 ? (
                          <Badge tone="ok">{entry.available_count} free</Badge>
                        ) : (
                          <Badge tone="warn">{entry.override_count} with override</Badge>
                        )}
                      </div>

                      {entry.was_in_progress && (
                        <p className="tiny-text" style={{ color: 'var(--warn)', margin: '0.3rem 0 0' }}>
                          The cleaner had already checked in — the visit was interrupted mid-shift.
                        </p>
                      )}

                      {entry.shift.site.required_skills.length > 0 && (
                        <div className="inline-sm" style={{ marginTop: '0.3rem' }}>
                          {entry.shift.site.required_skills.map((skill) => (
                            <Badge key={skill.code} tone="info">
                              {skill.name}
                            </Badge>
                          ))}
                        </div>
                      )}

                      {best !== null && (
                        <div className="inline-sm" style={{ marginTop: '0.4rem' }}>
                          <ScorePill score={best.score} />
                          <span className="small">
                            Best option: <strong>{best.full_name}</strong>
                            {entry.available_count === 0 && (
                              <span className="faint"> (needs an override)</span>
                            )}
                          </span>
                        </div>
                      )}

                      {best !== null && best.reasons.length > 0 && (
                        <ul className="row-reasons">
                          {best.reasons.slice(0, 3).map((item, index) => (
                            <li key={index}>{item}</li>
                          ))}
                        </ul>
                      )}

                      {uncoverable && (
                        <p className="tiny-text" style={{ margin: '0.35rem 0 0', color: 'var(--danger)' }}>
                          Everyone qualified is booked or away. Move the visit or cancel it and tell the customer.
                        </p>
                      )}

                      <div className="inline" style={{ marginTop: '0.5rem' }}>
                        <button type="button" className="primary tiny" onClick={() => onOpenShift(entry.shift.id)}>
                          Staff this visit
                        </button>
                      </div>
                    </div>
                  );
                })}

                {report.skipped.length > 0 && (
                  <div>
                    <h4 style={{ color: 'var(--text-faint)', textTransform: 'uppercase', letterSpacing: '0.06em', fontSize: '0.72rem', marginBottom: '0.4rem' }}>
                      Left untouched
                    </h4>
                    <div className="list">
                      {report.skipped.map((entry) => (
                        <div className="row blocked" key={entry.shift.id}>
                          <div className="row-head">
                            <strong>{entry.shift.site.name}</strong>
                            <StatusBadge status={entry.shift.status} />
                            <span className="spacer" />
                            <span className="tiny-text faint">{stampLabel(entry.shift.starts_at)}</span>
                          </div>
                          <p className="tiny-text muted" style={{ margin: '0.25rem 0 0' }}>
                            {entry.reason}
                          </p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ------------------------------------------------ current absences */}
      <div className="card" style={{ marginTop: '0.9rem' }}>
        <div className="card-head">
          <h3>Active absences</h3>
          {loadingList && (
            <>
              <span className="spacer" />
              <Spinner label="" />
            </>
          )}
        </div>
        <div className="card-body">
          {absences.length === 0 ? (
            <EmptyState>Nobody is recorded as away.</EmptyState>
          ) : (
            <div className="list">
              {absences.map((absence) => (
                <div className="row" key={absence.id}>
                  <div className="row-head">
                    <strong>{absence.user_name}</strong>
                    <Badge tone={absence.reason === 'sick' ? 'danger' : 'info'}>{absence.reason}</Badge>
                    {absence.is_current === true && <Badge tone="warn">away right now</Badge>}
                    <span className="spacer" />
                    <span className="tiny-text faint nowrap">
                      {absence.starts_at.slice(5, 16)} → {absence.ends_at.slice(5, 16)}
                    </span>
                    <button
                      type="button"
                      className="tiny"
                      disabled={busy}
                      onClick={() => void cancelAbsence(absence)}
                    >
                      Cancel
                    </button>
                  </div>
                  {absence.note !== null && (
                    <p className="tiny-text muted" style={{ margin: '0.25rem 0 0' }}>
                      {absence.note}
                      {absence.created_by_name !== null && (
                        <span className="faint"> — recorded by {absence.created_by_name}</span>
                      )}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
          <p className="field-hint" style={{ marginTop: '0.6rem' }}>
            Cancelling an absence does not put the original cleaner back automatically — by then a substitute
            is usually booked. The response tells you which visits are still open.
          </p>
        </div>
      </div>
    </div>
  );
}
