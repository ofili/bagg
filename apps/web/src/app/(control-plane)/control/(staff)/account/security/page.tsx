import { redirect } from 'next/navigation';

export default function ControlPlaneAccountSecurityRedirectPage() {
  redirect('/control/settings');
}
