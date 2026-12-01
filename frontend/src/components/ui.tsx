/** Small shared presentational pieces used across the pages. */

import { useEffect, useRef, type ReactNode } from 'react';
import type { Finding, ShiftStatus } from '../api';
import { STATUS_LABEL, errorTitle } from '../lib/format';

export function Badge({
  tone = 'neutral',
  children,
  title,
}: {
  tone?: 'neutral' | 'ok' | 'warn' | 'danger' | 'info' | 'accent';
  children: ReactNode;
  title?: string;
}) {
  return (
    <span className={`badge ${tone === 'neutral' ? '' : tone}`} title={title}>
      {children}
    </span>
  );
}

const STATUS_TONE: Record<ShiftStatus, 'neutral' | 'ok' | 'warn' | 'danger' | 'info' | 'accent'> = {
  unassigned: 'danger',
  assigned: 'accent',
  in_progress: 'warn',
  completed: 'ok',
  missed: 'danger',
  cancelled: 'neutral',
};

export function StatusBadge({ status }: { status: ShiftStatus }) {
  return <Badge tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Badge>;
}

export function ScorePill({ score }: { score: number }) {
  const cls = score >= 75 ? '' : score >= 50 ? 'mid' : 'low';
  return (
    <span className={`score-pill ${cls}`} title={`Suitability score ${score} of 100`}>
      {score}
    </span>
  );
}

export function Notice({
  tone = 'info',
  title,
  children,
}: {
  tone?: 'info' | 'warn' | 'danger' | 'ok';
  title?: string;
  children?: ReactNode;
}) {
  return (
    <div className={`notice ${tone}`} role={tone === 'danger' ? 'alert' : 'status'}>
      {title !== undefined && <strong>{title}</strong>}
      {children}
    </div>
  );
}

/** Renders the findings the API returned, grouped by how badly they bite. */
export function FindingList({ findings }: { findings: Finding[] }) {
  if (findings.length === 0) return null;
  return (
    <ul className="row-reasons">
      {findings.map((finding, index) => (
        <li key={`${finding.code}-${index}`}>
          <Badge tone={finding.severity === 'hard' ? 'danger' : finding.severity === 'soft' ? 'warn' : 'info'}>
            {errorTitle(finding.code)}
          </Badge>{' '}
          {finding.message}
        </li>
      ))}
    </ul>
  );
}

export function Spinner({ label }: { label?: string }) {
  return (
    <span className="inline-sm muted small">
      <span className="spinner" aria-hidden="true" />
      {label ?? 'Loading'}
    </span>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

/** Utilisation meter used in the workload table. */
export function Meter({ value, over }: { value: number | null; over: boolean }) {
  const pct = value === null ? 0 : Math.min(100, Math.round(value * 100));
  const cls = over ? 'over' : pct >= 85 ? 'high' : '';
  return (
    <span className={`meter ${cls}`} title={`${pct}% of contract hours`}>
      <span style={{ width: `${pct}%` }} />
    </span>
  );
}

/**
 * Modal with a focus trap entry point and Escape-to-close. Deliberately
 * small: enough to be usable with a keyboard, not a whole dialog library.
 */
export function Modal({
  title,
  onClose,
  footer,
  children,
}: {
  title: string;
  onClose: () => void;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    bodyRef.current?.querySelector<HTMLElement>('input, textarea, select, button')?.focus();
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="modal-scrim" onClick={onClose} role="presentation">
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal-head">
          <h3>{title}</h3>
          <span className="spacer" />
          <button type="button" className="subtle" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <div className="modal-body" ref={bodyRef}>
          {children}
        </div>
        {footer !== undefined && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}
