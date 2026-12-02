// The console's router (D948): React Router 7's BrowserRouter with `useTransitions={false}`, so a navigation draws the
// next page at once, as React Router 6 did here, instead of inside `React.startTransition` (v7's default). The
// session banner reads its state with `useSyncExternalStore` (session.tsx), whose updates can't be transitions (the
// case React Router's "React Transitions" page gives for opting out). main.tsx and the web tests both use this one, so
// the tests run the router the way it ships.
import type { ReactNode } from 'react';
import { BrowserRouter } from 'react-router';

export function ConsoleRouter({ children }: { children?: ReactNode }) {
  return <BrowserRouter useTransitions={false}>{children}</BrowserRouter>;
}
