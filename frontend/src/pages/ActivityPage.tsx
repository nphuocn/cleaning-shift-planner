import { useCallback, useEffect, useState } from 'react';
import { api, type AuditEntry, type OutboxMessage } from '../api';
import { Badge, EmptyState, Notice, Spinner } from '../components/ui';
import { actionLabel, relativeTime, stampLabel } from '../lib/format';
import { useToast } from '../lib/toast';

/**
 * Audit trail and simulated outbox side by side.
 *
 * The outbox is the honest part of the demo: a real deployment would send
 * these as SMS or push. Here they are only recorded, so the workflow can be
 * inspected end to end without touching an external system.
 */
export function ActivityPage({
  refreshKey,
  onOpenShift,
}: {
  refreshKey: number;
  onOpenShift: (shiftId: number) => void;
}) {
  const toast = useToast();
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [outbox, setOutbox] = useState<OutboxMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const result = await api.activity(120);
      setAudit(result.audit);
      setOutbox(result.notifications);
    } catch (error) {
      toast.error(error, 'Could not load the activity log');
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const needle = filter.trim().toLowerCase();
  const visibleAudit =
    needle === ''
      ? audit
      : audit.filter(
          (entry) =>
            entry.summary.toLowerCase().includes(needle) ||
            entry.action.toLowerCase().includes(needle) ||
            (entry.actor_label ?? '').toLowerCase().includes(needle),
        );

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Activity</h1>
          <p>
            Every change is recorded with who made it and why — including overrides, so a rule that was
            knowingly broken can always be traced back to a person.
          </p>
        </div>
        <div className="page-head-actions">
          <button type="button" onClick={() => void load()} disabled={loading}>
            Refresh
          </button>
        </div>
      </div>

      <div className="grid-halves">
        <div className="card">
          <div className="card-head">
            <h3>Audit trail</h3>
            <span className="spacer" />
            <input
              style={{ width: '180px' }}
              placeholder="Filter…"
              aria-label="Filter the audit trail"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
            {loading && <Spinner label="" />}
          </div>
          <div className="card-body">
            {visibleAudit.length === 0 ? (
              <EmptyState>{loading ? 'Loading…' : 'Nothing recorded yet.'}</EmptyState>
            ) : (
              <div className="timeline">
                {visibleAudit.map((entry) => (
                  <div className="timeline-item" key={entry.id}>
                    <span className="timeline-dot" aria-hidden="true" />
                    <div>
                      <div className="inline-sm">
                        <strong>{actionLabel(entry.action)}</strong>
                        {entry.entity_type === 'shift' && entry.entity_id !== null && (
                          <button
                            type="button"
                            className="subtle tiny"
                            onClick={() => onOpenShift(entry.entity_id as number)}
                          >
                            open visit
                          </button>
                        )}
                        {Array.isArray(entry.payload?.overrides) &&
                          (entry.payload.overrides as string[]).length > 0 && (
                            <Badge tone="warn">override</Badge>
                          )}
                      </div>
                      <div>{entry.summary}</div>
                      <div className="timeline-meta">
                        {entry.actor_label ?? 'system'} · {relativeTime(entry.created_at)} ·{' '}
                        {stampLabel(entry.created_at)}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="card">
          <div className="card-head">
            <h3>Outbox (simulated)</h3>
            <span className="spacer" />
            <Badge tone="warn">nothing is actually sent</Badge>
          </div>
          <div className="card-body">
            <div style={{ marginBottom: '0.7rem' }}>
              <Notice tone="warn" title="Demo environment">
                A production build would hand these to an SMS or push gateway. In this demo they are only
                written to the database and shown here — no phone number or e-mail address is ever contacted.
              </Notice>
            </div>

            {outbox.length === 0 ? (
              <EmptyState>{loading ? 'Loading…' : 'No messages queued.'}</EmptyState>
            ) : (
              <div className="list">
                {outbox.map((message) => (
                  <div className="row" key={message.id}>
                    <div className="row-head">
                      <Badge tone={message.channel === 'sms' ? 'accent' : message.channel === 'email' ? 'info' : 'warn'}>
                        {message.channel}
                      </Badge>
                      <strong>{message.subject}</strong>
                      <span className="spacer" />
                      <span className="tiny-text faint nowrap">{relativeTime(message.created_at)}</span>
                    </div>
                    <p className="small" style={{ margin: '0.3rem 0 0' }}>
                      {message.body}
                    </p>
                    <div className="inline-sm tiny-text faint" style={{ marginTop: '0.25rem' }}>
                      <span>to {message.recipient_label}</span>
                      {message.shift_id !== null && (
                        <button
                          type="button"
                          className="subtle tiny"
                          onClick={() => onOpenShift(message.shift_id as number)}
                        >
                          open visit
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
