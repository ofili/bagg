import { redirect } from 'next/navigation';

export default function LegacyControlPlaneAnalyticsPage(): never {
  redirect('/control/analytics');
}