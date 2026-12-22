-- Einmalig im zentralen Supabase-Projekt ausführen (SQL Editor).
-- Erlaubt angemeldeten Nutzern, ihr eigenes Konto zu löschen. Die Server rufen die Funktion
-- mit dem Zugangsschlüssel der Person auf (POST /rest/v1/rpc/delete_own_account).
create or replace function public.delete_own_account()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Nicht angemeldet';
  end if;
  delete from auth.users where id = auth.uid();
end;
$$;

revoke all on function public.delete_own_account() from public, anon;
grant execute on function public.delete_own_account() to authenticated;
