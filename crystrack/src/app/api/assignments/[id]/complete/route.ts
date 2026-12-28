import { mutateAssignment } from '@/lib/assignment-api';

export async function PATCH(request: Request, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  const action = new URL(request.url).searchParams.get('action') ?? 'complete';
  if (action === 'reopen') return mutateAssignment(request, 'reopen', id);
  if (action !== 'complete') return Response.json({ error: 'Unknown assignment action.' }, { status: 400 });
  return mutateAssignment(request, 'complete', id);
}
