// The SPA's last resort (D952): a page that throws while it draws shows one plain card instead of a blank page. The
// error's own text is never shown (it can carry an answer's data or a value from the address); React reports it to
// the browser's developer tools only.
import { Component, type ReactNode } from 'react';
import { AuthCard } from './pages/SignIn.tsx';

/** A test seam: what "Reload the page" does. */
export const reload = { page: (): void => window.location.reload() };

export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <AuthCard title="Something went wrong">
        <p className="lede">Reload the page. If it happens again, contact Journear.</p>
        <button type="button" className="jp-btn jp-btn-primary jp-btn-lg block" onClick={() => reload.page()}>
          Reload the page
        </button>
      </AuthCard>
    );
  }
}
