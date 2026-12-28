import { createClient } from '@/lib/supabase/server';

export async function POST(req: Request) {
  const client = await createClient();
  const {data: {user}} = await client.auth.getUser();
  const headers = {'Cache-Control':'private, no-store'};
  if (!user || req.headers.get('X-CrysTrack-Offline-Owner') !== user.id) {
    return new Response(null,{status:403,headers});
  }
  const {data,error} = await client.rpc('owner_capture_key');
  if (error || data?.owner !== user.id) return new Response(null,{status:503,headers});
  return Response.json(data,{headers});
}
