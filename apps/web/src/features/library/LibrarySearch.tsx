import { Search } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useUiStore } from '../../stores/uiStore';

export function LibrarySearch() {
  const search = useUiStore((s) => s.librarySearch);
  const navigate = useNavigate();
  const location = useLocation();
  return (
    <form
      role="search"
      className="library-search"
      onSubmit={(event) => {
        event.preventDefault();
        if (location.pathname !== '/') void navigate('/');
      }}
    >
      <Search
        size={19}
        strokeWidth={1.8}
        className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-muted"
        aria-hidden="true"
      />
      <input
        type="search"
        aria-label="搜索书名或作者"
        placeholder="搜索"
        value={search}
        onChange={(event) => useUiStore.setState({ librarySearch: event.target.value })}
        className="min-h-11 w-full min-w-0 rounded-full border-0 bg-shelf py-2 pl-11 pr-4 text-base text-ink placeholder:text-muted md:min-h-9 md:py-1.5 md:text-sm"
      />
    </form>
  );
}
