import { redirect } from 'next/navigation';

// Plan hub cut 2026-12-13; Tasks/Calendar are the doors.
export default function Page() {
  redirect('/tasks');
}
