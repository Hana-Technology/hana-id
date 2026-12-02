// An unknown page inside an organisation: say so and offer the way back (top-level unknown paths go to Home). A
// malformed id in the address gets the same words from CheckIds (route-ids.tsx), before any page or request.
import { NoPageWords, useIds } from '../route-ids.tsx';
import { Empty } from '../ui.tsx';

export function NotFound() {
  const { org } = useIds('org');
  return (
    <Empty title="There’s no page here">
      <NoPageWords org={org} />
    </Empty>
  );
}
