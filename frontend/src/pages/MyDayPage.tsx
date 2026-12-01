import { useCallback, useEffect, useState } from 'react';
import { api, type AuthUser, type Shift } from '../api';
import { Badge, EmptyState, Notice, Spinner, StatusBadge } from '../components/ui';
import { fullDate, hours as formatHours, timeRange, toDateKey } from '../lib/format';
import { useToast } from '../lib/toast';

function addDays(date: Date, days: number): Date {
  const copy = new Date(date);
  copy.setDate(copy.getDate() + days);
  return copy;
}

/**
 * The cleaner's view: what they are doing today, in order, with check-in,
 * the checklist and check-out. A supervisor can open it too, to see what a
 * day looks like from the other side.
 */
export function MyDayPage({
  currentUser,
  refreshKey,
  onOpenShift,
}: {
  currentUser: AuthUser;
  refreshKey: number;
  onOpenShift: (shiftId: number) => void;
}) {
  const toast = useToast();
  const [day, setDay] = useState<Date>(() => new Date());
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const from = toDateKey(day);
      const to = toDateKey(addDays(day, 1));
      const result = await api.listShifts({
        from,
        to,
        ...(currentUser.role === 'supervisor' ? { userId: currentUser.id } : {}),
      });
      setShifts(result.shifts);
    } catch (error) {
      toast.error(error, 'Could not load your day');
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [day, currentUser.id, currentUser.role]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const isToday = toDateKey(day) === toDateKey(new Date());
  const plannedHours = shifts
    .filter((shift) => shift.status !== 'cancelled')
    .reduce((total, shift) => total + shift.duration_hours, 0);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>My day</h1>
          <p>
            {currentUser.role === 'supervisor'
              ? 'Supervisors rarely have their own visits — this is the view your cleaners get on their phone.'
              : 'Your visits for the day. Check in when you arrive, tick off the checklist, check out when you leave.'}
          </p>
        </div>
        <div className="page-head-actions">
          <button type="button" onClick={() => setDay(addDays(day, -1))} aria-label="Previous day">
            ←
          </button>
          {!isToday && (
            <button type="button" className="subtle" onClick={() => setDay(new Date())}>
              Today
            </button>
          )}
          <button type="button" onClick={() => setDay(addDays(day, 1))} aria-label="Next day">
            →
          </button>
        </div>
      </div>

      <div className="inline" style={{ marginBottom: '0.8rem' }}>
        <h2>{fullDate(day)}</h2>
        {isToday && <Badge tone="accent">today</Badge>}
        <span className="spacer" />
        {loading && <Spinner label="" />}
      </div>

      {shifts.length === 0 ? (
        <div className="card">
          <div className="card-body">
            <EmptyState>
              {loading ? 'Loading…' : 'No visits booked for this day.'}
            </EmptyState>
          </div>
        </div>
      ) : (
        <>
          <div className="kpi-row">
            <div className="kpi">
              <div className="kpi-label">Visits</div>
              <div className="kpi-value">{shifts.length}</div>
              <div className="kpi-note">{formatHours(Number(plannedHours.toFixed(2)))} planned</div>
            </div>
            <div className="kpi good">
              <div className="kpi-label">Done</div>
              <div className="kpi-value">{shifts.filter((shift) => shift.status === 'completed').length}</div>
              <div className="kpi-note">checked out</div>
            </div>
            <div className="kpi">
              <div className="kpi-label">Remaining</div>
              <div className="kpi-value">
                {shifts.filter((shift) => shift.status === 'assigned' || shift.status === 'in_progress').length}
              </div>
              <div className="kpi-note">still to do</div>
            </div>
          </div>

          <div className="stack">
            {shifts.map((shift) => (
              <div className="card" key={shift.id}>
                <div className="card-head">
                  <div>
                    <h3>{shift.site.name}</h3>
                    <div className="small muted">
                      {timeRange(shift.starts_at, shift.ends_at)} · {shift.site.address}, {shift.site.city}
                    </div>
                  </div>
                  <span className="spacer" />
                  <StatusBadge status={shift.status} />
                  {shift.timing.is_starting_soon && <Badge tone="warn">starts within the hour</Badge>}
                  {shift.timing.was_late && <Badge tone="warn">late start</Badge>}
                </div>
                <div className="card-body">
                  {shift.instructions !== null && (
                    <div style={{ marginBottom: '0.6rem' }}>
                      <Notice tone="info" title="Instructions for this visit">
                        {shift.instructions}
                      </Notice>
                    </div>
                  )}

                  {shift.site.access_info !== null && (
                    <p className="small muted" style={{ marginBottom: '0.5rem' }}>
                      <strong>Access:</strong> {shift.site.access_info}
                    </p>
                  )}

                  <div className="inline">
                    <span className="small muted">
                      Checklist {shift.task_summary.done}/{shift.task_summary.total}
                    </span>
                    <span className="spacer" />
                    <button type="button" className="primary" onClick={() => onOpenShift(shift.id)}>
                      {shift.status === 'assigned'
                        ? 'Open and check in'
                        : shift.status === 'in_progress'
                          ? 'Open checklist'
                          : 'Open'}
                    </button>
                  </div>

                  {shift.completion_note !== null && (
                    <p className="small muted" style={{ marginTop: '0.6rem', marginBottom: 0 }}>
                      <strong>Note:</strong> {shift.completion_note}
                    </p>
                  )}
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
