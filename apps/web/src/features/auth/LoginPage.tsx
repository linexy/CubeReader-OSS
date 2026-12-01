import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { libraryService } from '../../app/services';
import { Button, Notice } from '../../components/ui';
import { useUiStore } from '../../stores/uiStore';
import { LoginForm } from './LoginForm';
import { loginReturnPath } from './navigation';

export function LoginPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const connection = useUiStore((s) => s.connection);
  const message = useUiStore((s) => s.connectionMessage);
  const returnTo = loginReturnPath(params.get('returnTo'), window.location.origin);
  if (connection === 'online') return <Navigate to={returnTo} replace />;
  return (
    <section className="login-page" aria-labelledby="login-title">
      <header className="login-brand">
        <img src="/app-icon-41187403e0-192.png" alt="" width={96} height={96} />
        <h1 id="login-title" lang="en">
          CubeReader
        </h1>
      </header>
      <LoginForm onSuccess={() => navigate(returnTo, { replace: true })} />
      {(connection === 'offline' || connection === 'error') && (
        <div className="mt-5">
          <Notice>
            {message ?? '暂时无法连接书库。'}
            <Button
              variant="secondary"
              className="mt-3"
              onClick={() => void libraryService.refresh()}
            >
              重试连接
            </Button>
          </Notice>
        </div>
      )}
    </section>
  );
}
