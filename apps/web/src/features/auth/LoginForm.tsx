import { useEffect, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Eye, EyeOff } from 'lucide-react';
import { libraryService } from '../../app/services';
import { Button, errorMessage, Notice } from '../../components/ui';
import { setPendingWork } from '../../pwa/pendingWork';
import { useUiStore } from '../../stores/uiStore';

export function LoginForm({ onSuccess }: { onSuccess?: () => void }) {
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const updating = useUiStore((s) => s.updatePreparing);
  const login = useMutation({
    mutationFn: () => libraryService.login(password),
    onSuccess: () => {
      setPassword('');
      setShowPassword(false);
      onSuccess?.();
    },
  });
  useEffect(() => {
    setPendingWork('login', Boolean(password) || login.isPending);
    return () => setPendingWork('login', false);
  }, [password, login.isPending]);
  return (
    <form
      className="login-form"
      onSubmit={(event) => {
        event.preventDefault();
        login.mutate();
      }}
    >
      <div className="login-password-field">
        <input
          id="password"
          className="login-password"
          type={showPassword ? 'text' : 'password'}
          aria-label="书库访问密码"
          placeholder="输入访问密码"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          autoComplete="current-password"
          autoCapitalize="none"
          spellCheck={false}
          enterKeyHint="go"
          required
          disabled={login.isPending || updating}
        />
        <button
          type="button"
          className="login-password-toggle"
          aria-label={showPassword ? '隐藏密码' : '显示密码'}
          aria-pressed={showPassword}
          aria-controls="password"
          disabled={login.isPending || updating}
          onClick={() => setShowPassword((visible) => !visible)}
        >
          {showPassword ? (
            <EyeOff size={20} aria-hidden="true" />
          ) : (
            <Eye size={20} aria-hidden="true" />
          )}
        </button>
      </div>
      {login.error && <Notice tone="error">{errorMessage(login.error)}</Notice>}
      <Button className="login-submit" type="submit" disabled={login.isPending || updating}>
        {login.isPending ? '正在登录…' : '登录书库'}
      </Button>
    </form>
  );
}
