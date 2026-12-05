begin;

alter table public.bills
  add column if not exists deleted_at timestamptz,
  add column if not exists deleted_by uuid references auth.users(id) on delete set null;

create index if not exists bills_active_room_month_idx
  on public.bills (room_id, bill_month desc)
  where deleted_at is null;

create or replace function public.soft_delete_bill(_bill_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not public.current_user_is_owner() then
    raise exception 'Only the owner can delete bills';
  end if;

  update public.bills
  set deleted_at = now(),
      deleted_by = auth.uid()
  where id = _bill_id
    and deleted_at is null;

  if not found then
    raise exception 'Bill not found or already deleted';
  end if;
end;
$$;

revoke all on function public.soft_delete_bill(uuid) from public;
grant execute on function public.soft_delete_bill(uuid) to authenticated;

drop policy if exists "bills_tenant_read_own" on public.bills;
create policy "bills_tenant_read_own" on public.bills for select to authenticated
  using (tenant_user_id = auth.uid() and deleted_at is null);

commit;
