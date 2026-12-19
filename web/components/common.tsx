import type { ReactNode } from 'react';
import { type LucideIcon } from 'lucide-react';

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <section className={'card ' + className}>{children}</section>;
}
export function EmptyState({ icon, title, detail, action }: { icon: ReactNode; title: string; detail: string; action?: ReactNode }) {
  return <div className="empty-state">{icon}<strong>{title}</strong><p>{detail}</p>{action}</div>;
}
export function SectionTitle({ title, aside, icon: Icon }: { title: string; aside?: ReactNode; icon?: LucideIcon }) {
  return <div className="section-title"><h3>{Icon&&<span className="workspace-section-icon"><Icon size={17} aria-hidden="true"/></span>}{title}</h3>{aside}</div>;
}
export function WorkspaceMetric({ label, value, icon: Icon, tone, className = '' }: {
  label: string; value: ReactNode; icon: LucideIcon; tone?: 'planned' | 'missed' | 'deadline' | 'overdue'; className?: string;
}) {
  return <div className={'workspace-metric '+className} data-tone={tone}>
    <span className="workspace-metric-icon"><Icon size={21} aria-hidden="true"/></span>
    <div className="workspace-metric-copy"><strong>{value}</strong><span className="workspace-metric-label">{label}</span></div>
  </div>;
}
export function Badge({ children, tone = 'muted' }: { children: ReactNode; tone?: 'muted' | 'good' | 'warning' | 'danger' }) {
  return <span className={'badge ' + tone}>{children}</span>;
}
export function FormRow({ label, children }: { label: string; children: ReactNode }) {
  return <label className="form-row"><span>{label}</span>{children}</label>;
}
