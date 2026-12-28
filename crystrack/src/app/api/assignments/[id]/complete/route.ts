import { mutateAssignment } from '@/lib/assignment-api';
export async function PATCH(request: Request, props: { params: Promise<{ id: string }> }) {
  return mutateAssignment(request, new URL(request.url).searchParams.get('action')==='reopen' ? 'reopen' : 'complete', (await props.params).id);
}
