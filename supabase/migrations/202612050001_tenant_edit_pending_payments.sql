-- Allow tenants to correct only their own payment submissions while still pending.
-- Approved/rejected payment records remain immutable to tenants.
begin;

drop policy if exists "payments_tenant_update_own_pending" on public.payments;
create policy "payments_tenant_update_own_pending"
on public.payments for update to authenticated
using (tenant_user_id = auth.uid() and status = 'pending')
with check (tenant_user_id = auth.uid() and status = 'pending');

-- Allow tenants to remove only their own old slip when replacing it.
drop policy if exists "slips_tenant_delete_own" on storage.objects;
create policy "slips_tenant_delete_own"
on storage.objects for delete to authenticated
using (bucket_id = 'slips' and (storage.foldername(name))[1] = auth.uid()::text);

commit;
