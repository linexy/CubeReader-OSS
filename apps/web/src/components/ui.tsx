import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { CircleAlert } from 'lucide-react';

export function Button({
  className = '',
  variant = 'primary',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'danger' }) {
  const variants = {
    primary: 'button-primary',
    secondary: 'button-secondary',
    danger: 'button-danger',
  };
  return <button {...props} className={`${variants[variant]} ${className}`} />;
}
export function Brand() {
  return (
    <span className="flex items-center gap-2.5">
      <img src="/app-icon-41187403e0-192.png" alt="" className="size-9 shrink-0" />
      <span lang="en" className="font-serif text-[21px] font-semibold tracking-tight">
        CubeReader
      </span>
    </span>
  );
}
export function Notice({
  children,
  tone = 'default',
}: {
  children: ReactNode;
  tone?: 'default' | 'error';
}) {
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={`flex gap-3 rounded-lg px-4 py-3 text-sm leading-7 ${tone === 'error' ? 'bg-danger/8 text-danger' : 'bg-shelf/75 text-ink'}`}
    >
      {tone === 'error' && <CircleAlert size={18} className="mt-1 shrink-0" />}
      <div className="min-w-0">{children}</div>
    </div>
  );
}
export function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
  return bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MiB`
    : `${Math.max(1, Math.round(bytes / 1024))} KiB`;
}
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '操作未完成，请重试';
}
