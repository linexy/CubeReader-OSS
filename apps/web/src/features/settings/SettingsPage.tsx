import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import { useUiStore } from '../../stores/uiStore';
import { loginHref } from '../auth/navigation';
import { ReadingStats } from './ReadingStats';
export function SettingsPage() {
  const connection = useUiStore((s) => s.connection);
  return (
    <div className="personal-page mx-auto max-w-2xl">
      <ReadingStats />
      <Link to="/notebook" className="personal-notes-link">
        <span>全部笔记</span>
        <ChevronRight size={20} />
      </Link>
      <div className="personal-footer flex items-center justify-between text-sm text-muted">
        <Link className="inline-flex min-h-11 items-center" to="/settings/device">
          设备与连接
        </Link>
        {connection === 'auth-required' && (
          <Link
            className="inline-flex min-h-11 items-center text-accent"
            to={loginHref('/settings')}
          >
            登录书库
          </Link>
        )}
      </div>
    </div>
  );
}
