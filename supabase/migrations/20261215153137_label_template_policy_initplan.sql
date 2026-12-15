-- Cache the signed-in user once per statement; authorization is unchanged.
alter policy "Staff create label template versions" on public.label_templates
with check ((select otr_portal_internal.portal_role()) in ('staff','admin')
  and created_by=(select auth.uid()));
