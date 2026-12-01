import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, type AuthUser, type Bootstrap, type Coverage, type Shift } from '../api';
import { Badge, EmptyState, Meter, Modal, Notice, Spinner, StatusBadge } from '../components/ui';
import {
  dayMonth,
  hours as formatHours,
  percent,
  parseStamp,
  timeRange,
  toDateKey,
  weekdayShort,
} from '../lib/format';
import { useToast } from '../lib/toast';

const DAY_MS = 86_400_000;

function mondayOf(date: Date): Date {
  const copy = new Date(date);
  copy.setHours(0, 0, 0, 0);
  const isoDay = copy.getDay() === 0 ? 7 : copy.getDay();
  copy.setDate(copy.getDate() - (isoDay - 1));
  return copy;
}

function addDays(date: Date, days: number): Date {
  const copy = new Date(date);
  copy.setDate(copy.getDate() + days);
  return copy;
}

/** Tomorrow, skipped to Monday on a weekend - the engineered scenario day. */
function showcaseDay(): Date {
  let day = addDays(new Date(), 1);
  day.setHours(0, 0, 0, 0);
  while (day.getDay() === 0 || day.getDay() === 6) {
    day = addDays(day, 1);
  }
  return day;
}

/**
 * The planner's home screen: how the week looks, what is broken, and a way in
 * to every shift.
 */
export function PlannerPage({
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

  const [weekStart, setWeekStart] = useState<Date>(() => mondayOf(new Date()));
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [coverage, setCoverage] = useState<Coverage | null>(null);
  const [loading, setLoading] = useState(true);
  const [siteFilter, setSiteFilter] = useState(0);
  const [staffFilter, setStaffFilter] = useState(0);
  const [onlyAttention, setOnlyAttention] = useState(false);
  const [showNewShift, setShowNewShift] = useState(false);

  const weekEnd = useMemo(() => addDays(weekStart, 7), [weekStart]);
  const todayKey = toDateKey(new Date());
  const showcaseKey = toDateKey(showcaseDay());

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const from = toDateKey(weekStart);
      const to = toDateKey(weekEnd);

      const [shiftResult, coverageResult] = await Promise.all([
        api.listShifts({
          from,
          to,
          ...(siteFilter > 0 ? { siteId: siteFilter } : {}),
          ...(staffFilter > 0 ? { userId: staffFilter } : {}),
          ...(onlyAttention ? { needsAttention: true } : {}),
        }),
        api.coverage(from, to).catch(() => null),
      ]);

      setShifts(shiftResult.shifts);
      setCoverage(coverageResult);
    } catch (error) {
      toast.error(error, 'Could not load the week');
    } finally {
      setLoading(false);
    }
    // toast is stable for the life of the provider
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [weekStart, weekEnd, siteFilter, staffFilter, onlyAttention]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const byDay = useMemo(() => {
    const map = new Map<string, Shift[]>();
    for (let index = 0; index < 7; index++) {
      map.set(toDateKey(addDays(weekStart, index)), []);
    }
    for (const shift of shifts) {
      const key = shift.starts_at.slice(0, 10);
      map.get(key)?.push(shift);
    }
    return map;
  }, [shifts, weekStart]);

  const attention = useMemo(
    () =>
      shifts
        .filter((shift) => shift.needs_attention || shift.status === 'unassigned')
        .filter((shift) => shift.status !== 'cancelled')
        .sort((a, b) => a.starts_at.localeCompare(b.starts_at)),
    [shifts],
  );

  const weekLabel = `${dayMonth(weekStart)} – ${dayMonth(addDays(weekStart, 6))}${weekStart.getFullYear() !== new Date().getFullYear() ? ` ${weekStart.getFullYear()}` : ''}`;
  const isThisWeek = toDateKey(weekStart) === toDateKey(mondayOf(new Date()));

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Week plan</h1>
          <p>
            Every cleaning visit for the week. Red means nobody is going. Click a visit to staff it, move it or
            cancel it.
          </p>
        </div>
        {currentUser.role === 'supervisor' && (
          <div className="page-head-actions">
            <button type="button" className="primary" onClick={() => setShowNewShift(true)}>
              + New visit
            </button>
          </div>
        )}
      </div>

      {coverage !== null && (
        <div className="kpi-row">
          <div className={`kpi ${coverage.totals.coverage_rate !== null && coverage.totals.coverage_rate >= 0.99 ? 'good' : ''}`}>
            <div className="kpi-label">Coverage</div>
            <div className="kpi-value">{percent(coverage.totals.coverage_rate)}</div>
            <div className="kpi-note">
              {coverage.totals.staffed} of {coverage.totals.plannable} visits staffed
            </div>
          </div>
          <div className={`kpi ${coverage.totals.open_future > 0 ? 'alert' : 'good'}`}>
            <div className="kpi-label">Needs a cleaner</div>
            <div className="kpi-value">{coverage.totals.open_future}</div>
            <div className="kpi-note">upcoming visits with nobody assigned</div>
          </div>
          <div className={`kpi ${coverage.totals.needs_attention > 0 ? 'alert' : ''}`}>
            <div className="kpi-label">Flagged</div>
            <div className="kpi-value">{coverage.totals.needs_attention}</div>
            <div className="kpi-note">visits the planner should look at</div>
          </div>
          <div className="kpi">
            <div className="kpi-label">Planned hours</div>
            <div className="kpi-value">{coverage.totals.planned_hours.toFixed(0)}</div>
            <div className="kpi-note">{coverage.totals.shifts} visits this week</div>
          </div>
          <div className={`kpi ${coverage.totals.overdue > 0 ? 'alert' : ''}`}>
            <div className="kpi-label">Overdue</div>
            <div className="kpi-value">{coverage.totals.overdue}</div>
            <div className="kpi-note">past their end time, never started</div>
          </div>
        </div>
      )}

      <div className="board-toolbar">
        <button type="button" onClick={() => setWeekStart(addDays(weekStart, -7))} aria-label="Previous week">
          ←
        </button>
        <span className="week-label">{weekLabel}</span>
        <button type="button" onClick={() => setWeekStart(addDays(weekStart, 7))} aria-label="Next week">
          →
        </button>
        {!isThisWeek && (
          <button type="button" className="subtle" onClick={() => setWeekStart(mondayOf(new Date()))}>
            This week
          </button>
        )}

        <span className="grow" />

        {currentUser.role === 'supervisor' && bootstrap !== null && (
          <>
            <select
              aria-label="Filter by site"
              value={siteFilter}
              onChange={(event) => setSiteFilter(Number(event.target.value))}
            >
              <option value={0}>All sites</option>
              {bootstrap.sites.map((site) => (
                <option key={site.id} value={site.id}>
                  {site.name}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter by cleaner"
              value={staffFilter}
              onChange={(event) => setStaffFilter(Number(event.target.value))}
            >
              <option value={0}>All staff</option>
              {bootstrap.staff
                .filter((person) => person.role === 'cleaner')
                .map((person) => (
                  <option key={person.id} value={person.id}>
                    {person.full_name}
                  </option>
                ))}
            </select>
          </>
        )}

        <label className="checkbox" style={{ marginBottom: 0 }}>
          <input
            type="checkbox"
            checked={onlyAttention}
            onChange={(event) => setOnlyAttention(event.target.checked)}
          />
          <span>Only flagged</span>
        </label>

        {loading && <Spinner label="" />}
      </div>

      {attention.length > 0 && (
        <div style={{ marginBottom: '0.9rem' }}>
          <Notice tone="warn" title={`${attention.length} visit${attention.length === 1 ? '' : 's'} need attention`}>
            <ul>
              {attention.slice(0, 6).map((shift) => (
                <li key={shift.id}>
                  <button
                    type="button"
                    className="subtle tiny"
                    style={{ padding: 0, textDecoration: 'underline' }}
                    onClick={() => onOpenShift(shift.id)}
                  >
                    {shift.site.name}
                  </button>{' '}
                  <span className="faint">
                    {weekdayShort(parseStamp(shift.starts_at) ?? new Date())} {timeRange(shift.starts_at, shift.ends_at)}
                  </span>{' '}
                  — {describeProblem(shift)}
                </li>
              ))}
              {attention.length > 6 && <li className="faint">…and {attention.length - 6} more</li>}
            </ul>
          </Notice>
        </div>
      )}

      <div className="board">
        {Array.from({ length: 7 }, (_, index) => {
          const day = addDays(weekStart, index);
          const key = toDateKey(day);
          const dayShifts = byDay.get(key) ?? [];
          const classes = [
            'day',
            key === todayKey ? 'is-today' : '',
            key === showcaseKey ? 'is-showcase' : '',
          ]
            .filter(Boolean)
            .join(' ');

          return (
            <div className={classes} key={key}>
              <div className="day-head">
                <span className="dow">{weekdayShort(day)}</span>
                <span className="dom">{dayMonth(day)}</span>
                {key === todayKey && <span className="today-pill">today</span>}
                <span className="count">{dayShifts.length}</span>
              </div>
              <div className="day-body">
                {dayShifts.length === 0 ? (
                  <div className="day-empty">No visits</div>
                ) : (
                  dayShifts.map((shift) => (
                    <button
                      type="button"
                      key={shift.id}
                      className={`shift s-${shift.status} ${shift.needs_attention ? 'attention' : ''}`}
                      onClick={() => onOpenShift(shift.id)}
                    >
                      <div className="shift-time">{timeRange(shift.starts_at, shift.ends_at)}</div>
                      <div className="shift-site">{shift.site.name}</div>
                      <div className={`shift-who ${shift.assignee === null ? 'open' : ''}`}>
                        {shift.assignee?.full_name ?? 'Needs a cleaner'}
                      </div>
                      <div className="shift-tags">
                        {shift.status !== 'assigned' && <StatusBadge status={shift.status} />}
                        {shift.skill_override && <Badge tone="warn">override</Badge>}
                        {shift.hours_override && <Badge tone="warn">hours</Badge>}
                        {shift.timing.is_overdue && <Badge tone="danger">overdue</Badge>}
                        {shift.task_summary.total > 0 && shift.status === 'in_progress' && (
                          <Badge tone="info">
                            {shift.task_summary.done}/{shift.task_summary.total}
                          </Badge>
                        )}
                      </div>
                    </button>
                  ))
                )}
              </div>
            </div>
          );
        })}
      </div>

      {coverage !== null && coverage.workload.length > 0 && (
        <div className="grid-halves" style={{ marginTop: '1rem' }}>
          <div className="card">
            <div className="card-head">
              <h3>Hours per cleaner</h3>
              <span className="spacer" />
              <span className="tiny-text faint">against contract limit</span>
            </div>
            <div className="card-body table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th>Cleaner</th>
                    <th className="num">Visits</th>
                    <th className="num">Hours</th>
                    <th>Load</th>
                  </tr>
                </thead>
                <tbody>
                  {coverage.workload.map((row) => (
                    <tr key={row.user_id}>
                      <td>
                        {row.full_name}
                        {row.over_limit && (
                          <>
                            {' '}
                            <Badge tone="danger">over limit</Badge>
                          </>
                        )}
                      </td>
                      <td className="num">{row.shift_count}</td>
                      <td className="num">
                        {row.hours.toFixed(1)} / {row.limit_hours.toFixed(0)}
                      </td>
                      <td>
                        <Meter value={row.utilisation} over={row.over_limit} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="card">
            <div className="card-head">
              <h3>Away this week</h3>
            </div>
            <div className="card-body">
              {coverage.absences_in_range.length === 0 ? (
                <EmptyState>Everybody is available.</EmptyState>
              ) : (
                <div className="list">
                  {coverage.absences_in_range.map((absence) => (
                    <div className="row" key={absence.id}>
                      <div className="row-head">
                        <strong>{absence.full_name}</strong>
                        <Badge tone={absence.reason === 'sick' ? 'danger' : 'info'}>{absence.reason}</Badge>
                        <span className="spacer" />
                        <span className="tiny-text faint">
                          {absence.starts_at.slice(5, 16)} → {absence.ends_at.slice(5, 16)}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {showNewShift && bootstrap !== null && (
        <NewShiftDialog
          bootstrap={bootstrap}
          defaultDate={toDateKey(showcaseDay())}
          onClose={() => setShowNewShift(false)}
          onCreated={(shiftId) => {
            setShowNewShift(false);
            onChanged();
            void load();
            onOpenShift(shiftId);
          }}
        />
      )}
    </div>
  );
}

function describeProblem(shift: Shift): string {
  if (shift.status === 'unassigned') {
    return shift.timing.is_overdue ? 'nobody went' : 'nobody assigned yet';
  }
  if (shift.status === 'missed') return 'recorded as missed';
  if (shift.status === 'completed' && shift.task_summary.done < shift.task_summary.total) {
    return `finished with ${shift.task_summary.total - shift.task_summary.done} task(s) undone`;
  }
  if (shift.skill_override) return 'assigned without the required training';
  if (shift.hours_override) return 'assigned over contract hours';
  return 'flagged';
}

/** Create a visit. Conflicts come back from the API and are shown inline. */
function NewShiftDialog({
  bootstrap,
  defaultDate,
  onClose,
  onCreated,
}: {
  bootstrap: Bootstrap;
  defaultDate: string;
  onClose: () => void;
  onCreated: (shiftId: number) => void;
}) {
  const toast = useToast();
  const [siteId, setSiteId] = useState(bootstrap.sites[0]?.id ?? 0);
  const [startsAt, setStartsAt] = useState(`${defaultDate}T09:00`);
  const [endsAt, setEndsAt] = useState(`${defaultDate}T12:00`);
  const [instructions, setInstructions] = useState('');
  const [busy, setBusy] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [conflict, setConflict] = useState<string | null>(null);

  async function submit(): Promise<void> {
    setBusy(true);
    setFieldErrors({});
    setConflict(null);
    try {
      const result = await api.createShift({
        site_id: siteId,
        starts_at: startsAt,
        ends_at: endsAt,
        instructions: instructions.trim() === '' ? null : instructions.trim(),
      });
      toast.success('Visit created', 'It starts unstaffed — pick a cleaner next.');
      onCreated(result.shift.id);
    } catch (error) {
      const apiError = toast.error(error);
      if (apiError?.code === 'VALIDATION_FAILED') {
        setFieldErrors((apiError.details.fields ?? {}) as Record<string, string>);
      } else if (apiError !== null) {
        setConflict(apiError.message);
      }
    } finally {
      setBusy(false);
    }
  }

  const site = bootstrap.sites.find((candidate) => candidate.id === siteId);

  return (
    <Modal
      title="New cleaning visit"
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="primary" disabled={busy} onClick={() => void submit()}>
            Create visit
          </button>
        </>
      }
    >
      {conflict !== null && (
        <div style={{ marginBottom: '0.7rem' }}>
          <Notice tone="danger" title="Cannot create this visit">
            {conflict}
          </Notice>
        </div>
      )}

      <div className="field">
        <label htmlFor="new-site">Customer site</label>
        <select id="new-site" value={siteId} onChange={(event) => setSiteId(Number(event.target.value))}>
          {bootstrap.sites.map((option) => (
            <option key={option.id} value={option.id}>
              {option.name} — {option.city}
            </option>
          ))}
        </select>
        {site !== undefined && site.required_skills.length > 0 && (
          <p className="field-hint">
            Requires: {site.required_skills.map((skill) => skill.name).join(', ')}
          </p>
        )}
      </div>

      <div className="field">
        <label htmlFor="new-start">Starts</label>
        <input
          id="new-start"
          type="datetime-local"
          value={startsAt}
          aria-invalid={fieldErrors.starts_at !== undefined}
          onChange={(event) => setStartsAt(event.target.value)}
        />
        {fieldErrors.starts_at !== undefined && <div className="field-error">{fieldErrors.starts_at}</div>}
      </div>

      <div className="field">
        <label htmlFor="new-end">Ends</label>
        <input
          id="new-end"
          type="datetime-local"
          value={endsAt}
          aria-invalid={fieldErrors.ends_at !== undefined}
          onChange={(event) => setEndsAt(event.target.value)}
        />
        {fieldErrors.ends_at !== undefined && <div className="field-error">{fieldErrors.ends_at}</div>}
      </div>

      <div className="field">
        <label htmlFor="new-instructions">Instructions (optional)</label>
        <input
          id="new-instructions"
          value={instructions}
          onChange={(event) => setInstructions(event.target.value)}
          placeholder="Deep clean after the renovation"
        />
      </div>

      <p className="field-hint">
        The site's usual checklist is copied onto the new visit. Visits must be 15 minutes to 12 hours long, and
        two visits cannot overlap at the same site.
      </p>
      <p className="field-hint">Duration preview: {previewDuration(startsAt, endsAt)}</p>
    </Modal>
  );
}

function previewDuration(startsAt: string, endsAt: string): string {
  const from = parseStamp(startsAt);
  const to = parseStamp(endsAt);
  if (!from || !to) return '-';
  const diff = (to.getTime() - from.getTime()) / DAY_MS;
  if (diff <= 0) return 'end is before the start';
  return formatHours(Number(((to.getTime() - from.getTime()) / 3_600_000).toFixed(2)));
}
