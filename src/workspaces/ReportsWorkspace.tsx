import { FileText } from 'lucide-react';
import type { Report } from '../types';
import { MarkdownDoc } from '../components/markdown/MarkdownDoc';
import { Button } from '../components/ui/primitives';

export function ReportsWorkspace({
  reports,
  selectedId,
  onSelect,
}: {
  reports: Report[];
  selectedId: string;
  onSelect: (id: string) => void;
}) {
  const selected = reports.find((report) => report.id === selectedId) ?? reports[0];

  if (!selected) {
    return (
      <div className="reports">
        <div className="empty" style={{ padding: 16 }}>
          No reports in this session yet.
        </div>
      </div>
    );
  }

  return (
    <div className="reports">
      <div className="report-list">
        <div className="toolbar" style={{ padding: '10px 12px' }}>
          <span className="eyebrow">Artifacts · {reports.length}</span>
        </div>
        {reports.map((report) => (
          <button
            key={report.id}
            type="button"
            className={`report-item ${report.id === selectedId ? 'is-active' : ''}`}
            onClick={() => onSelect(report.id)}
          >
            <span className="report-item__top">
              <FileText size={13} style={{ color: 'var(--text-muted)', flex: 'none' }} />
              <span className="report-item__title">{report.title}</span>
            </span>
            <span className="report-item__meta">
              <span>{report.type}</span>
              <span>·</span>
              <span>{report.updated}</span>
            </span>
          </button>
        ))}
      </div>

      <div className="report-preview">
        <div className="report-preview__head">
          <span className="report-preview__title">{selected.title}</span>
          <Button size="sm" variant="primary">
            Export
          </Button>
          <Button size="sm">Copy</Button>
        </div>
        <div style={{ minHeight: 0, overflow: 'auto' }}>
          {selected.content ? (
            <MarkdownDoc content={selected.content} />
          ) : (
            <div className="empty" style={{ padding: 16 }}>
              No preview available.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
