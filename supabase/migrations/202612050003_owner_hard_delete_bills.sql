begin;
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

  delete from public.bills
  where id = _bill_id;

  if not found then
    raise exception 'Bill not found';
  end if;
  -- payments.bill_id references bills(id) ON DELETE CASCADE,
  -- so payment history rows are permanently removed with the bill.
end;
$$;
revoke all on function public.soft_delete_bill(uuid) from public;
grant execute on function public.soft_delete_bill(uuid) to authenticated;
commit;
