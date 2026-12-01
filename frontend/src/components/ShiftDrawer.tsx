import { useCallback, useEffect, useState } from 'react';
import {
  ApiError,
  api,
  type AuditEntry,
  type AuthUser,
  type Candidate,
  type CandidateBuckets,
  type Finding,
  type Shift,
} from '../api';
import {
  actionLabel,
  errorTitle,
  hours as formatHours,
  overrideLabel,
  relativeTime,
  stampLabel,
  timeRange,
  toInputvalue,
  parseStamp,
} from '../lib/format';
import { useToast } from '../lib/toast';
import { Badge, FindingList, Meter, Modal, Notice, ScorePill, Spinner, StatusBadge } from './ui';

interface OverrideRequest {
  candidate: Candidate;
  requires: string[];
  conflicts: Finding[];
}

/**
 * Everything you can do to one shift.
 *
 * The interesting behaviour is the assignment flow: the UI pre-sorts
 * candidates using the server's own ranking, but the server re-checks on
 * write. When it refuses, the refusal is not a dead end - an OVERRIDE_REQUIRED
 * turns into a confirmation dialog that names the rule being broken, and a
 * VERSION_CONFLICT reloads the shift and explains what changed.
 */
export function ShiftDrawer({
  shiftId,
  currentUser,
  onClose,
  onChanged,
}: {
  shiftId: number;
  currentUser: AuthUser;
  onClose: () => void;
  onChanged: () => void;
}) {
  const toast = useToast();
  const isSupervisor = currentUser.role === 'supervisor';

  const [shift, setShift] = useState<Shift | null>(null);
  const [candidates, setCandidates] = useState<CandidateBuckets | null>(null);
  const [history, setHistory] = useState<AuditEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [staleWarning, setStaleWarning] = useState<string | null>(null);

  const [overrideRequest, setOverrideRequest] = useState<OverrideRequest | null>(null);
  const [acceptedOverrides, setAcceptedOverrides] = useState<Record<string, boolean>>({});
  const [forceRequest, setForceRequest] = useState<Candidate | null>(null);
  const [showCancel, setShowCancel] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [showReschedule, setShowReschedule] = useState(false);
  const [rescheduleFrom, setRescheduleFrom] = useState('');
  const [rescheduleTo, setRescheduleTo] = useState('');
  const [checkoutNote, setCheckoutNote] = useState('');
  const [outstandingPrompt, setOutstandingPrompt] = useState<string[] | null>(null);

  const reload = useCallback(
    async (showSpinner = false) => {
      if (showSpinner) setLoading(true);
      try {
        const fresh = await api.getShift(shiftId);
        setShift(fresh);
        setLoadError(null);

        if (isSupervisor) {
          const [buckets, audit] = await Promise.all([
            api.candidates(shiftId).then((result) => result.candidates),
            api.shiftActivity(shiftId).catch(() => [] as AuditEntry[]),
          ]);
          setCandidates(buckets);
          setHistory(audit);
        }
      } catch (error) {
        const apiError = error instanceof ApiError ? error : null;
        setLoadError(apiError?.message ?? 'Could not load this shift.');
      } finally {
        setLoading(false);
      }
    },
    [shiftId, isSupervisor],
  );

  useEffect(() => {
    void reload(true);
  }, [reload]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && overrideRequest === null && !showCancel && !showReschedule && forceRequest === null) {
        onClose();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose, overrideRequest, showCancel, showReschedule, forceRequest]);

  function showWarnings(warnings: Finding[]): void {
    for (const warning of warnings) {
      toast.warn(errorTitle(warning.code), warning.message);
    }
  }

  /** Shared post-write handling: refresh, notify the parent board, surface warnings. */
  async function afterWrite(message: string, warnings: Finding[]): Promise<void> {
    toast.success(message);
    showWarnings(warnings);
    setStaleWarning(null);
    await reload();
    onChanged();
  }

  async function attemptAssign(
    candidate: Candidate,
    overrides: { skill?: boolean; hours?: boolean },
    force = false,
  ): Promise<void> {
    if (shift === null) return;
    setBusy(true);
    try {
      const result = await api.assignShift(shift.id, {
        user_id: candidate.user_id,
        version: shift.version,
        override_skill: overrides.skill === true,
        override_hours: overrides.hours === true,
        force,
      });
      setOverrideRequest(null);
      setForceRequest(null);
      setAcceptedOverrides({});
      await afterWrite(`${candidate.full_name} is now on this shift`, result.warnings);
    } catch (error) {
      const apiError = toast.error(error);
      if (apiError === null) return;

      if (apiError.code === 'OVERRIDE_REQUIRED') {
        // Not a dead end: ask the supervisor to accept the specific rule.
        setOverrideRequest({
          candidate,
          requires: apiError.requiredOverrides,
          conflicts: apiError.conflicts,
        });
        setAcceptedOverrides({});
      } else if (apiError.code === 'SHIFT_IN_PROGRESS') {
        setForceRequest(candidate);
      } else if (apiError.isVersionConflict) {
        setStaleWarning(
          `This shift changed while the panel was open (your copy was version ${apiError.details.your_version}, ` +
            `the current one is ${apiError.details.current_version}). The panel has been refreshed - check it and try again.`,
        );
        await reload();
        onChanged();
      } else {
        await reload();
      }
    } finally {
      setBusy(false);
    }
  }

  async function doUnassign(): Promise<void> {
    if (shift === null) return;
    setBusy(true);
    try {
      const result = await api.unassignShift(shift.id, { version: shift.version, reason: 'Removed by planner' });
      await afterWrite('Cleaner removed - shift is open again', result.warnings);
    } catch (error) {
      toast.error(error);
      await reload();
    } finally {
      setBusy(false);
    }
  }

  async function doCancel(): Promise<void> {
    if (shift === null) return;
    setBusy(true);
    try {
      const result = await api.cancelShift(shift.id, { version: shift.version, reason: cancelReason.trim() });
      setShowCancel(false);
      setCancelReason('');
      await afterWrite('Visit cancelled and the customer notified', result.warnings);
    } catch (error) {
      toast.error(error);
    } finally {
      setBusy(false);
    }
  }

  async function doReschedule(): Promise<void> {
    if (shift === null) return;
    setBusy(true);
    try {
      const result = await api.rescheduleShift(shift.id, {
        version: shift.version,
        starts_at: rescheduleFrom,
        ends_at: rescheduleTo,
      });
      setShowReschedule(false);
      await afterWrite('Visit moved', result.warnings);
    } catch (error) {
      const apiError = toast.error(error);
      if (apiError?.code === 'OVERRIDE_REQUIRED') {
        toast.warn(
          'Move the cleaner too',
          'The person on this shift does not fit the new time. Remove them first, then move the visit.',
        );
      }
    } finally {
      setBusy(false);
    }
  }

  async function doCheckIn(): Promise<void> {
    if (shift === null) return;
    setBusy(true);
    try {
      const result = await api.checkIn(shift.id, shift.version);
      await afterWrite('Checked in', result.warnings);
    } catch (error) {
      toast.error(error);
      await reload();
    } finally {
      setBusy(false);
    }
  }

  async function doCheckOut(note?: string): Promise<void> {
    if (shift === null) return;
    setBusy(true);
    try {
      const result = await api.checkOut(shift.id, shift.version, note);
      setOutstandingPrompt(null);
      setCheckoutNote('');
      await afterWrite('Checked out - shift completed', result.warnings);
    } catch (error) {
      const apiError = toast.error(error);
      if (apiError?.code === 'TASKS_INCOMPLETE') {
        const outstanding = Array.isArray(apiError.details.outstanding)
          ? (apiError.details.outstanding as Array<{ label: string }>).map((task) => task.label)
          : [];
        setOutstandingPrompt(outstanding);
      } else {
        await reload();
      }
    } finally {
      setBusy(false);
    }
  }

  async function toggleTask(taskId: number, isDone: boolean): Promise<void> {
    if (shift === null) return;
    setBusy(true);
    try {
      const updated = await api.setTaskDone(shift.id, taskId, isDone);
      setShift(updated);
      onChanged();
    } catch (error) {
      toast.error(error);
      await reload();
    } finally {
      setBusy(false);
    }
  }

  function openReschedule(): void {
    if (shift === null) return;
    const from = parseStamp(shift.starts_at);
    const to = parseStamp(shift.ends_at);
    if (from && to) {
      setRescheduleFrom(toInputvalue(from));
      setRescheduleTo(toInputvalue(to));
    }
    setShowReschedule(true);
  }

  const canActAsWorker =
    shift !== null && (isSupervisor || shift.assignee?.id === currentUser.id);

  return (
    <div className="scrim" role="presentation" onClick={onClose}>
      <aside
        className="drawer"
        role="dialog"
        aria-modal="true"
        aria-label="Shift details"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="drawer-head">
          <div>
            {shift !== null ? (
              <>
                <h3>{shift.site.name}</h3>
                <div className="small muted">
                  {stampLabel(shift.starts_at)} · {timeRange(shift.starts_at, shift.ends_at)} ·{' '}
                  {formatHours(shift.duration_hours)}
                </div>
              </>
            ) : (
              <h3>Shift #{shiftId}</h3>
            )}
          </div>
          <span className="spacer" />
          {busy && <Spinner label="" />}
          <button type="button" className="subtle" onClick={onClose} aria-label="Close panel">
            ✕
          </button>
        </div>

        <div className="drawer-body">
          {loading && <Spinner label="Loading shift" />}

          {loadError !== null && (
            <Notice tone="danger" title="Could not load this shift">
              {loadError}
            </Notice>
          )}

          {staleWarning !== null && (
            <Notice tone="warn" title="Refreshed">
              {staleWarning}
            </Notice>
          )}

          {shift !== null && (
            <>
              <div className="inline">
                <StatusBadge status={shift.status} />
                {shift.needs_attention && <Badge tone="danger">Needs attention</Badge>}
                {shift.timing.is_overdue && <Badge tone="danger">Overdue</Badge>}
                {shift.skill_override && <Badge tone="warn">Training override</Badge>}
                {shift.hours_override && <Badge tone="warn">Hours override</Badge>}
                {shift.timing.was_late && <Badge tone="warn">Late start</Badge>}
                <span className="right tiny-text faint">v{shift.version}</span>
              </div>

              {/* ---------------------------------------------- details */}
              <section className="drawer-section">
                <h4>Visit</h4>
                <dl className="kv">
                  <dt>Cleaner</dt>
                  <dd>
                    {shift.assignee !== null ? (
                      <>
                        {shift.assignee.full_name}
                        {shift.assignee.phone !== null && (
                          <span className="faint"> · {shift.assignee.phone}</span>
                        )}
                      </>
                    ) : (
                      <span style={{ color: 'var(--danger)', fontWeight: 650 }}>Nobody assigned</span>
                    )}
                  </dd>

                  <dt>Address</dt>
                  <dd>
                    {shift.site.address}, {shift.site.city}{' '}
                    <span className="faint">({shift.site.travel_zone} zone)</span>
                  </dd>

                  {shift.site.required_skills.length > 0 && (
                    <>
                      <dt>Requires</dt>
                      <dd className="inline-sm">
                        {shift.site.required_skills.map((skill) => (
                          <Badge key={skill.code} tone="info">
                            {skill.name}
                          </Badge>
                        ))}
                      </dd>
                    </>
                  )}

                  {shift.site.access_info !== null && (
                    <>
                      <dt>Access</dt>
                      <dd>{shift.site.access_info}</dd>
                    </>
                  )}

                  {shift.site.contact_name !== null && (
                    <>
                      <dt>Site contact</dt>
                      <dd>
                        {shift.site.contact_name}
                        {shift.site.contact_phone !== null && (
                          <span className="faint"> · {shift.site.contact_phone}</span>
                        )}
                      </dd>
                    </>
                  )}

                  {shift.instructions !== null && (
                    <>
                      <dt>Instructions</dt>
                      <dd>{shift.instructions}</dd>
                    </>
                  )}

                  {shift.checked_in_at !== null && (
                    <>
                      <dt>Checked in</dt>
                      <dd>
                        {shift.checked_in_at.slice(11, 16)}
                        {shift.timing.late_minutes !== null && shift.timing.late_minutes > 0 && (
                          <span className="faint"> ({shift.timing.late_minutes} min late)</span>
                        )}
                      </dd>
                    </>
                  )}
                  {shift.checked_out_at !== null && (
                    <>
                      <dt>Checked out</dt>
                      <dd>{shift.checked_out_at.slice(11, 16)}</dd>
                    </>
                  )}
                  {shift.completion_note !== null && (
                    <>
                      <dt>Note</dt>
                      <dd>{shift.completion_note}</dd>
                    </>
                  )}
                  {shift.cancel_reason !== null && (
                    <>
                      <dt>Cancelled</dt>
                      <dd>{shift.cancel_reason}</dd>
                    </>
                  )}
                </dl>
              </section>

              {/* --------------------------------------------- checklist */}
              {shift.tasks.length > 0 && (
                <section className="drawer-section">
                  <h4>
                    Checklist ({shift.task_summary.done}/{shift.task_summary.total})
                  </h4>
                  <div className="tasklist">
                    {shift.tasks.map((task) => {
                      const editable =
                        canActAsWorker && (shift.status === 'in_progress' || shift.status === 'assigned');
                      return (
                        <label key={task.id} className={`checkbox ${task.is_done ? 'done' : ''}`}>
                          <input
                            type="checkbox"
                            checked={task.is_done}
                            disabled={!editable || busy}
                            onChange={(event) => void toggleTask(task.id, event.target.checked)}
                          />
                          <span>{task.label}</span>
                        </label>
                      );
                    })}
                  </div>
                  {!canActAsWorker && (
                    <p className="field-hint">Only the assigned cleaner or a supervisor can tick these off.</p>
                  )}
                </section>
              )}

              {/* ------------------------------------------ worker actions */}
              {canActAsWorker && (shift.status === 'assigned' || shift.status === 'in_progress') && (
                <section className="drawer-section">
                  <h4>On site</h4>
                  <div className="inline">
                    {shift.status === 'assigned' && (
                      <button type="button" className="primary" disabled={busy} onClick={() => void doCheckIn()}>
                        Check in
                      </button>
                    )}
                    {shift.status === 'in_progress' && (
                      <button type="button" className="primary" disabled={busy} onClick={() => void doCheckOut()}>
                        Check out
                      </button>
                    )}
                  </div>
                </section>
              )}

              {/* ------------------------------------------- re-staffing */}
              {isSupervisor && (
                <>
                  <section className="drawer-section">
                    <h4>Planner actions</h4>
                    <div className="inline">
                      {shift.assignee !== null &&
                        ['unassigned', 'assigned', 'in_progress'].includes(shift.status) && (
                          <button type="button" disabled={busy} onClick={() => void doUnassign()}>
                            Remove cleaner
                          </button>
                        )}
                      {['unassigned', 'assigned'].includes(shift.status) && (
                        <button type="button" disabled={busy} onClick={openReschedule}>
                          Move visit
                        </button>
                      )}
                      {shift.status !== 'cancelled' && shift.status !== 'completed' && (
                        <button type="button" className="danger" disabled={busy} onClick={() => setShowCancel(true)}>
                          Cancel visit
                        </button>
                      )}
                    </div>
                  </section>

                  {['unassigned', 'assigned', 'in_progress'].includes(shift.status) && (
                    <section className="drawer-section">
                      <h4>
                        {shift.assignee === null ? 'Who can cover this?' : 'Swap to someone else'}
                      </h4>

                      {candidates === null ? (
                        <Spinner label="Checking availability" />
                      ) : (
                        <CandidateSection
                          buckets={candidates}
                          busy={busy}
                          onPick={(candidate, overrides) => void attemptAssign(candidate, overrides)}
                        />
                      )}
                    </section>
                  )}

                  {history.length > 0 && (
                    <section className="drawer-section">
                      <h4>History</h4>
                      <div className="timeline">
                        {history.map((entry) => (
                          <div className="timeline-item" key={entry.id}>
                            <span className="timeline-dot" aria-hidden="true" />
                            <div>
                              <div>
                                <strong>{actionLabel(entry.action)}</strong> — {entry.summary}
                              </div>
                              <div className="timeline-meta">
                                {entry.actor_label ?? 'system'} · {relativeTime(entry.created_at)}
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </aside>

      {/* ------------------------------------------------------ dialogs */}

      {overrideRequest !== null && (
        <Modal
          title="This assignment breaks a rule"
          onClose={() => setOverrideRequest(null)}
          footer={
            <>
              <button type="button" onClick={() => setOverrideRequest(null)}>
                Pick someone else
              </button>
              <button
                type="button"
                className="primary"
                disabled={busy || overrideRequest.requires.some((flag) => acceptedOverrides[flag] !== true)}
                onClick={() =>
                  void attemptAssign(overrideRequest.candidate, {
                    skill: acceptedOverrides.override_skill === true,
                    hours: acceptedOverrides.override_hours === true,
                  })
                }
              >
                Assign anyway
              </button>
            </>
          }
        >
          <p>
            Putting <strong>{overrideRequest.candidate.full_name}</strong> on this shift would break the
            following. Confirm each one to go ahead; the decision is recorded in the audit trail.
          </p>
          <FindingList findings={overrideRequest.conflicts} />
          <div style={{ marginTop: '0.8rem' }}>
            {overrideRequest.requires.map((flag) => (
              <label className="checkbox" key={flag}>
                <input
                  type="checkbox"
                  checked={acceptedOverrides[flag] === true}
                  onChange={(event) =>
                    setAcceptedOverrides((current) => ({ ...current, [flag]: event.target.checked }))
                  }
                />
                <span>{overrideLabel(flag)}</span>
              </label>
            ))}
          </div>
        </Modal>
      )}

      {forceRequest !== null && (
        <Modal
          title="The cleaner has already started"
          onClose={() => setForceRequest(null)}
          footer={
            <>
              <button type="button" onClick={() => setForceRequest(null)}>
                Leave it alone
              </button>
              <button
                type="button"
                className="danger"
                disabled={busy}
                onClick={() => void attemptAssign(forceRequest, { skill: true, hours: true }, true)}
              >
                Reassign and discard the check-in
              </button>
            </>
          }
        >
          <p>
            {shift?.assignee?.full_name ?? 'The current cleaner'} has already checked in. Handing the shift
            to <strong>{forceRequest.full_name}</strong> will discard that check-in.
          </p>
        </Modal>
      )}

      {showCancel && (
        <Modal
          title="Cancel this visit"
          onClose={() => setShowCancel(false)}
          footer={
            <>
              <button type="button" onClick={() => setShowCancel(false)}>
                Keep the visit
              </button>
              <button
                type="button"
                className="danger"
                disabled={busy || cancelReason.trim().length < 3}
                onClick={() => void doCancel()}
              >
                Cancel visit
              </button>
            </>
          }
        >
          <div className="field">
            <label htmlFor="cancel-reason">Why is it cancelled?</label>
            <textarea
              id="cancel-reason"
              value={cancelReason}
              onChange={(event) => setCancelReason(event.target.value)}
              placeholder="Customer closed the office for a public holiday"
            />
            <p className="field-hint">
              The reason goes to the site contact in the (simulated) outbox and into the audit trail.
            </p>
          </div>
        </Modal>
      )}

      {showReschedule && (
        <Modal
          title="Move this visit"
          onClose={() => setShowReschedule(false)}
          footer={
            <>
              <button type="button" onClick={() => setShowReschedule(false)}>
                Keep the current time
              </button>
              <button type="button" className="primary" disabled={busy} onClick={() => void doReschedule()}>
                Move visit
              </button>
            </>
          }
        >
          <div className="field">
            <label htmlFor="resched-from">Starts</label>
            <input
              id="resched-from"
              type="datetime-local"
              value={rescheduleFrom}
              onChange={(event) => setRescheduleFrom(event.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="resched-to">Ends</label>
            <input
              id="resched-to"
              type="datetime-local"
              value={rescheduleTo}
              onChange={(event) => setRescheduleTo(event.target.value)}
            />
          </div>
          <p className="field-hint">
            The cleaner already on the shift is re-checked against the new time; if they no longer fit, remove
            them first.
          </p>
        </Modal>
      )}

      {outstandingPrompt !== null && (
        <Modal
          title="Checklist is not finished"
          onClose={() => setOutstandingPrompt(null)}
          footer={
            <>
              <button type="button" onClick={() => setOutstandingPrompt(null)}>
                Go back and tick them off
              </button>
              <button
                type="button"
                className="primary"
                disabled={busy || checkoutNote.trim() === ''}
                onClick={() => void doCheckOut(checkoutNote)}
              >
                Check out with a note
              </button>
            </>
          }
        >
          <p>These are still open:</p>
          <ul>
            {outstandingPrompt.map((label) => (
              <li key={label}>{label}</li>
            ))}
          </ul>
          <div className="field" style={{ marginTop: '0.7rem' }}>
            <label htmlFor="checkout-note">What stopped you?</label>
            <textarea
              id="checkout-note"
              value={checkoutNote}
              onChange={(event) => setCheckoutNote(event.target.value)}
              placeholder="Water shut off in the building, washrooms could not be cleaned."
            />
            <p className="field-hint">
              The shift is completed but flagged for the planner, with your note attached.
            </p>
          </div>
        </Modal>
      )}
    </div>
  );
}

/** The three candidate buckets, each explaining itself. */
function CandidateSection({
  buckets,
  busy,
  onPick,
}: {
  buckets: CandidateBuckets;
  busy: boolean;
  onPick: (candidate: Candidate, overrides: { skill?: boolean; hours?: boolean }) => void;
}) {
  const [showBlocked, setShowBlocked] = useState(false);

  const nothingAtAll =
    buckets.available.length === 0 && buckets.needs_override.length === 0;

  return (
    <div className="stack">
      {nothingAtAll && (
        <Notice tone="danger" title="Nobody can take this shift">
          Every cleaner is either booked, away or not an active employee. The realistic options are to move the
          visit, or cancel it and tell the customer.
        </Notice>
      )}

      {buckets.available.length > 0 && (
        <div>
          <div className="small muted" style={{ marginBottom: '0.35rem' }}>
            Free and fully qualified — best match first
          </div>
          <div className="list">
            {buckets.available.map((candidate) => (
              <CandidateRow
                key={candidate.user_id}
                candidate={candidate}
                busy={busy}
                actionLabel="Assign"
                onPick={() => onPick(candidate, {})}
              />
            ))}
          </div>
        </div>
      )}

      {buckets.needs_override.length > 0 && (
        <div>
          <div className="small muted" style={{ marginBottom: '0.35rem' }}>
            Free, but breaks a rule — needs your explicit approval
          </div>
          <div className="list">
            {buckets.needs_override.map((candidate) => (
              <CandidateRow
                key={candidate.user_id}
                candidate={candidate}
                busy={busy}
                actionLabel="Assign with override"
                onPick={() => onPick(candidate, {})}
              />
            ))}
          </div>
        </div>
      )}

      {buckets.blocked.length > 0 && (
        <div>
          <button type="button" className="subtle tiny" onClick={() => setShowBlocked((value) => !value)}>
            {showBlocked ? 'Hide' : 'Show'} {buckets.blocked.length} unavailable
          </button>
          {showBlocked && (
            <div className="list" style={{ marginTop: '0.4rem' }}>
              {buckets.blocked.map((candidate) => (
                <div className="row blocked" key={candidate.user_id}>
                  <div className="row-head">
                    <strong>{candidate.full_name}</strong>
                    <span className="spacer" />
                    <Badge tone="danger">Unavailable</Badge>
                  </div>
                  <FindingList findings={candidate.blockers} />
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function CandidateRow({
  candidate,
  busy,
  actionLabel: label,
  onPick,
}: {
  candidate: Candidate;
  busy: boolean;
  actionLabel: string;
  onPick: () => void;
}) {
  const utilisation =
    candidate.week_limit_hours > 0 ? candidate.week_hours / candidate.week_limit_hours : null;

  return (
    <div className="row">
      <div className="row-head">
        <ScorePill score={candidate.score} />
        <strong>{candidate.full_name}</strong>
        {candidate.visits_last_60d > 0 && <Badge tone="ok">Knows the site</Badge>}
        <span className="spacer" />
        <button type="button" className="primary tiny" disabled={busy} onClick={onPick}>
          {label}
        </button>
      </div>

      <div className="inline-sm tiny-text faint" style={{ marginTop: '0.3rem' }}>
        <Meter value={utilisation} over={candidate.week_hours > candidate.week_limit_hours} />
        <span className="nowrap">
          {candidate.week_hours.toFixed(1)} / {candidate.week_limit_hours.toFixed(0)} h this week
        </span>
        {candidate.home_city !== null && <span>· {candidate.home_city}</span>}
      </div>

      <ul className="row-reasons">
        {candidate.reasons.map((reason, index) => (
          <li key={index}>{reason}</li>
        ))}
      </ul>
    </div>
  );
}
