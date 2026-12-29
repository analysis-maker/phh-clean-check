-- FixCheck TEST- seed. Apply only after 20261229_fixcheck.sql, and only if Ian asks.
-- All names, emails and codes are TEST-prefixed. Tradie codes here are fixtures, not live logins.
-- Nothing in this file sends email or Slack.

insert into public.fixcheck_properties (property_key, property_id, property_name, suburb, address, area, rules, test)
values
  ('testfixcheckhouse', 'TEST-P1', 'TEST-FixCheck House', 'Callala Beach', '1 TEST St, Callala Beach', 'Callala Beach', '{"lockbox":"never-broadcast"}'::jsonb, true),
  ('testoptouthouse', 'TEST-P2', 'TEST-OptOut House', 'Culburra Beach', '2 TEST St, Culburra Beach', 'Culburra Beach', '{}'::jsonb, true),
  ('testreviewhouse', 'TEST-P3', 'TEST-Review House', 'Currarong', '3 TEST St, Currarong', 'Currarong', '{}'::jsonb, true)
on conflict (property_key) do nothing;

insert into public.fixcheck_contractors (id, name, email, phone, trades, areas, exclude_areas, active, strike_count, test)
values
  ('11111111-1111-4111-8111-111111111111', 'TEST-Plumber Callala', 'test-plumber@example.test', null, array['plumbing'], array['Callala Beach', 'Callala Bay'], array['Currarong'], true, 0, true),
  ('22222222-2222-4222-8222-222222222222', 'TEST-Electrician Coast', 'test-elec@example.test', null, array['electrical'], array['Callala Beach', 'Culburra Beach', 'Currarong'], array[]::text[], true, 1, true),
  ('33333333-3333-4333-8333-333333333333', 'TEST-Handyman South', 'test-handy@example.test', null, array['handyman', 'carpentry/building'], array['Callala Beach'], array[]::text[], true, 2, true),
  ('44444444-4444-4444-8444-444444444444', 'TEST-Plumber No Area', 'test-plumber-noarea@example.test', null, array['Plumber'], array[]::text[], array[]::text[], true, 0, true)
on conflict (id) do nothing;

insert into public.fixcheck_tradie_codes (code, contractor_id, tradie_name, active)
values
  ('900001', '11111111-1111-4111-8111-111111111111', 'TEST-Plumber Callala', true),
  ('900002', '22222222-2222-4222-8222-222222222222', 'TEST-Electrician Coast', true),
  ('900003', '33333333-3333-4333-8333-333333333333', 'TEST-Handyman South', true),
  ('900004', '44444444-4444-4444-8444-444444444444', 'TEST-Plumber No Area', true)
on conflict (code) do nothing;
