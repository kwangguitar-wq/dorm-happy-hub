-- Allow tenants to correct or cancel only their own pending payment submissions.
-- Reviewed payment records remain immutable to tenants.
begin;

alter table public.payments drop constraint if exists payments_status_check;
alter table public.payments add constraint payments_status_check
  check (status in ('pending','approved','rejected','cancelled'));

drop policy if exists "payments_tenant_update_own_pending" on public.payments;
create policy "payments_tenant_update_own_pending"
on public.payments for update to authenticated
using (tenant_user_id = auth.uid() and status = 'pending')
with check (tenant_user_id = auth.uid() and status in ('pending','cancelled'));

drop policy if exists "slips_tenant_delete_own" on storage.objects;
create policy "slips_tenant_delete_own"
on storage.objects for delete to authenticated
using (bucket_id = 'slips' and (storage.foldername(name))[1] = auth.uid()::text);

commit;
