-- v0.17 (Ethan): no AI cap by default. Daily limits are optional; 0 = unlimited.
-- Existing installs still on the old defaults (30 per user, 500 global) become unlimited; any other admin-set value stays.
update app_settings set value = jsonb_set(value, '{dailyPerUser}', '0'::jsonb)
 where key = 'ai' and jsonb_typeof(value) = 'object' and value->'dailyPerUser' = '30'::jsonb;
update app_settings set value = jsonb_set(value, '{dailyGlobal}', '0'::jsonb)
 where key = 'ai' and jsonb_typeof(value) = 'object' and value->'dailyGlobal' = '500'::jsonb;
